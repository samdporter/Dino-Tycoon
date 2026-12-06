-- Joint expeditions consume consortium treasury, not a member's private wallet.
create table public.live_joint_expeditions (
 id uuid primary key default gen_random_uuid(), world_id uuid not null, consortium_id uuid not null,
 operator_id uuid not null, site text not null check(char_length(site) between 1 and 100),
 budget integer not null check(budget between 1 and 1000000),
 electorate integer not null check(electorate between 1 and 20), votes jsonb not null default '{}',
 status text not null default 'voting' check(status in ('voting','approved','active','complete','cancelled','rejected')),
 deadline_at timestamptz not null default (now()+interval '24 hours'),
 created_at timestamptz not null default now(), launched_at timestamptz, cost integer check(cost between 1 and 1000000),
 job_id bigint, claimed integer not null default 0 check(claimed>=0),
 foreign key(world_id,consortium_id) references public.live_consortiums(world_id,id),
 foreign key(world_id,operator_id) references public.live_members(world_id,user_id)
);
create unique index live_joint_one_project on public.live_joint_expeditions(consortium_id)
 where status in ('voting','approved','active');
create table public.live_joint_expedition_claims (
 project_id uuid not null references public.live_joint_expeditions(id),
 sample_id bigint not null, recipient_id uuid not null, new_sample_id bigint not null,
 sample jsonb not null, created_at timestamptz not null default now(), primary key(project_id,sample_id)
);
alter table public.live_joint_expeditions enable row level security;
alter table public.live_joint_expedition_claims enable row level security;
revoke all on public.live_joint_expeditions,public.live_joint_expedition_claims from public,anon,authenticated;
grant select,insert,update on public.live_joint_expeditions to service_role;
grant select,insert on public.live_joint_expedition_claims to service_role;
alter table public.live_consortium_ledger drop constraint live_consortium_ledger_kind_check,
 add constraint live_consortium_ledger_kind_check check(kind in ('contribution','grant','expedition'));

create function public.live_cancel_joint_votes() returns trigger language plpgsql set search_path='' as $$
begin
 update public.live_joint_expeditions set status='cancelled'
 where consortium_id=case when tg_op='DELETE' then old.consortium_id else new.consortium_id end
 and status in ('voting','approved');
 return null;
end $$;
create trigger live_joint_membership_votes after insert or delete on public.live_consortium_members
 for each row execute function public.live_cancel_joint_votes();

create function public.live_joint_view(p_world uuid,p_actor uuid) returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at desc),'[]'::jsonb) from (
 select e.id,e.consortium_id as "groupId",e.site,e.budget,e.cost,e.status,e.created_at,e.claimed,e.electorate,
 e.deadline_at as "deadlineAt",e.operator_id=p_actor as mine,m.park_name as operator,
 e.votes->p_actor::text as "myVote",
 (select count(*) from jsonb_each(e.votes) v where v.value='true'::jsonb) as yes,
 (select count(*) from jsonb_each(e.votes) v where v.value='false'::jsonb) as no,
 coalesce(cp.checkpoint->'s'->'liveExpeditionFinds'->e.id::text,'[]'::jsonb) as samples,
 (select j->'t' from jsonb_array_elements(coalesce(cp.checkpoint->'s'->'research'->'jobs','[]')) j where j->>'sharedProject'=e.id::text limit 1) as "hoursRemaining"
 from public.live_joint_expeditions e
 join public.live_members m on m.world_id=e.world_id and m.user_id=e.operator_id
 left join public.live_checkpoints cp on cp.world_id=e.world_id and cp.user_id=e.operator_id
 where e.world_id=p_world and exists(select 1 from public.live_consortium_members cm where cm.consortium_id=e.consortium_id and cm.user_id=p_actor)
 order by (e.status in ('voting','approved','active')) desc,e.created_at desc limit 30
 ) t;
$$;

create function public.live_joint_action(p_world uuid,p_actor uuid,p_revision bigint,p_action text,p_group uuid,
 p_project uuid default null,p_site text default null,p_budget integer default null,p_vote boolean default null,
 p_ticks bigint default null,p_parks jsonb default null,p_job bigint default null,p_cost integer default null,
 p_sample bigint default null,p_capacity integer default null)
returns uuid language plpgsql set search_path='' as $$
declare w public.live_worlds%rowtype; c public.live_consortiums%rowtype; e public.live_joint_expeditions%rowtype;
 n integer; yes_count integer; no_count integer; parks jsonb; oldcp jsonb; newcp jsonb; source jsonb; remaining jsonb;
 k text:=p_actor::text; op text; sample jsonb; new_id bigint; job jsonb; items jsonb;
begin
 select * into w from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found then return null; end if;
 select * into c from public.live_consortiums where id=p_group and world_id=p_world;
 if not found or not exists(select 1 from public.live_consortium_members where consortium_id=c.id and user_id=p_actor) then return null; end if;
 update public.live_joint_expeditions set status='cancelled' where consortium_id=c.id and status in ('voting','approved') and deadline_at<=clock_timestamp();
 if p_action='proposeExpedition' then
   if p_site is null or char_length(p_site) not between 1 and 100 or p_budget is null or p_budget not between 1 and 1000000 or c.treasury<p_budget then return null; end if;
   if exists(select 1 from public.live_joint_expeditions where consortium_id=c.id and status in ('voting','approved','active')) then return null; end if;
   select count(*) into n from public.live_consortium_members where consortium_id=c.id;
   insert into public.live_joint_expeditions(world_id,consortium_id,operator_id,site,budget,electorate,votes,status)
   values(p_world,c.id,p_actor,p_site,p_budget,n,jsonb_build_object(k,true),case when n=1 then 'approved' else 'voting' end)
   returning * into e;
   return e.id;
 end if;
 select * into e from public.live_joint_expeditions where id=p_project and consortium_id=c.id;
 if not found then return null; end if;
 if p_action='voteExpedition' then
   if e.status<>'voting' or p_vote is null or e.votes?k then return null; end if;
   e.votes:=e.votes||jsonb_build_object(k,p_vote);
   select count(*) filter(where value='true'::jsonb),count(*) filter(where value='false'::jsonb)
   into yes_count,no_count from jsonb_each(e.votes);
   update public.live_joint_expeditions set votes=e.votes,
   status=case when yes_count*2>e.electorate then 'approved' when no_count*2>=e.electorate then 'rejected' else 'voting' end,
   deadline_at=case when yes_count*2>e.electorate then clock_timestamp()+interval '24 hours' else deadline_at end where id=e.id;
   return e.id;
 elsif p_action='cancelExpedition' then
   if e.operator_id<>p_actor or e.status not in ('voting','approved') then return null; end if;
   update public.live_joint_expeditions set status='cancelled' where id=e.id;
   return e.id;
 elsif p_action='launchExpedition' then
   if e.operator_id<>p_actor or e.status<>'approved' or p_cost is null or p_cost not between 1 and e.budget
   or c.treasury<p_cost or p_job is null or p_job<=0 or p_ticks is null then return null; end if;
   select checkpoint into oldcp from public.live_checkpoints where world_id=p_world and user_id=p_actor;
   newcp:=p_parks->k;
   select j into job from jsonb_array_elements(newcp->'s'->'research'->'jobs') j where j->>'id'=p_job::text;
   if oldcp is null or newcp is null or job is null or job->>'kind' is distinct from 'expedition'
   or job->>'sharedProject' is distinct from e.id::text or job->>'site' is distinct from e.site
   or (job->>'cost')::integer is distinct from p_cost
   or oldcp->'s'->'money' is distinct from newcp->'s'->'money'
   or oldcp->'s'->'research'->'funding' is distinct from newcp->'s'->'research'->'funding'
   or exists(select 1 from jsonb_array_elements(oldcp->'s'->'research'->'jobs') j where j->>'sharedProject'=e.id::text) then return null; end if;
   if not public.live_commit_world(p_world,w.revision,p_ticks,p_parks) then raise exception 'Expedition checkpoint conflict'; end if;
   update public.live_consortiums set treasury=treasury-p_cost where id=c.id;
   insert into public.live_consortium_ledger(consortium_id,actor_id,kind,amount) values(c.id,p_actor,'expedition',p_cost);
   update public.live_joint_expeditions set status='active',job_id=p_job,cost=p_cost,launched_at=clock_timestamp() where id=e.id;
   return e.id;
 elsif p_action='claimExpeditionSample' then
   if e.status<>'active' or p_sample is null or p_sample<=0 or p_capacity is null or p_capacity not between 1 and 10000 then return null; end if;
   op:=e.operator_id::text;
   select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=p_world;
   source:=parks->op->'s'->'liveExpeditionFinds'->e.id::text;
   if jsonb_typeof(source) is distinct from 'array' then return null; end if;
   select a into sample from jsonb_array_elements(source) a where a->>'id'=p_sample::text;
   if sample is null or sample->>'site' is distinct from e.site or (sample->>'grade')::integer not between 1 and 3 then return null; end if;
   items:=parks->k->'s'->'research'->'samples';
   new_id:=(parks->k->'s'->>'nextId')::bigint;
   if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items)>=p_capacity
   or new_id is null or new_id<=0 or new_id>=9007199254740991 then return null; end if;
   select coalesce(jsonb_agg(a),'[]'::jsonb) into remaining from jsonb_array_elements(source) a where a->>'id'<>p_sample::text;
   if jsonb_array_length(remaining)=0 then
     parks:=parks #- array[op,'s','liveExpeditionFinds',e.id::text];
   else
     parks:=jsonb_set(parks,array[op,'s','liveExpeditionFinds',e.id::text],remaining);
   end if;
   parks:=jsonb_set(parks,array[k,'s','research','samples'],items||jsonb_build_array(sample||jsonb_build_object('id',new_id)));
   parks:=jsonb_set(parks,array[k,'s','nextId'],to_jsonb(new_id+1));
   insert into public.live_joint_expedition_claims(project_id,sample_id,recipient_id,new_sample_id,sample)
   values(e.id,p_sample,p_actor,new_id,sample);
   update public.live_joint_expeditions set claimed=claimed+1,
    status=case when jsonb_array_length(remaining)=0 then 'complete' else 'active' end where id=e.id;
   if not public.live_commit_world(p_world,w.revision,w.ticks,parks) then raise exception 'Expedition sample checkpoint conflict'; end if;
   return e.id;
 end if;
 return null;
end $$;
revoke all on function public.live_cancel_joint_votes(),public.live_joint_view(uuid,uuid),
 public.live_joint_action(uuid,uuid,bigint,text,uuid,uuid,text,integer,boolean,bigint,jsonb,bigint,integer,bigint,integer) from public,anon,authenticated;
grant execute on function public.live_cancel_joint_votes(),public.live_joint_view(uuid,uuid),
 public.live_joint_action(uuid,uuid,bigint,text,uuid,uuid,text,integer,boolean,bigint,jsonb,bigint,integer,bigint,integer) to service_role;
