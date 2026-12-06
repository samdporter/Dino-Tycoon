-- Member governance: one member, one vote; strict majority of the electorate.
create table public.live_consortium_proposals (
 id uuid primary key default gen_random_uuid(),
 consortium_id uuid not null references public.live_consortiums(id),
 proposer_id uuid not null, target_id uuid not null,
 kind text not null check(kind in ('grant','leader')),
 amount integer check(amount between 1 and 1000000),
 status text not null default 'open' check(status in ('open','approved','rejected','cancelled','expired')),
 electorate integer not null check(electorate between 2 and 20),
 deadline_at timestamptz not null default (now()+interval '24 hours'),
 created_at timestamptz not null default now(),
 closed_at timestamptz,
 check((kind='grant')=(amount is not null)),
 check((status='open')=(closed_at is null))
);
create table public.live_consortium_votes (
 proposal_id uuid not null references public.live_consortium_proposals(id),
 voter_id uuid not null, approve boolean not null,
 created_at timestamptz not null default now(), primary key(proposal_id,voter_id)
);
create index live_proposals_group on public.live_consortium_proposals(consortium_id,status,created_at desc);
alter table public.live_consortium_proposals enable row level security;
alter table public.live_consortium_votes enable row level security;
revoke all on public.live_consortium_proposals,public.live_consortium_votes from public,anon,authenticated;
grant select,insert,update on public.live_consortium_proposals to service_role;
grant select,insert on public.live_consortium_votes to service_role;

-- Membership changes invalidate pending votes, preventing electorate manipulation.
create function public.live_cancel_membership_votes() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 update public.live_consortium_proposals set status='cancelled',closed_at=clock_timestamp()
 where consortium_id=case when tg_op='DELETE' then old.consortium_id else new.consortium_id end and status='open';
 return null;
end $$;
create trigger live_membership_votes after insert or delete on public.live_consortium_members
 for each row execute function public.live_cancel_membership_votes();

create function public.live_governance_view(p_group uuid,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at desc,t.id),'[]'::jsonb) from (
 select p.id,p.kind,p.amount,p.target_id as "targetId",r.park_name as target,
 a.park_name as proposer,
 case when p.status='open' and p.deadline_at<=statement_timestamp() then 'expired' else p.status end as status,
 p.deadline_at as "deadlineAt",p.electorate,p.created_at,
 (select count(*) from public.live_consortium_votes v where v.proposal_id=p.id and v.approve) as yes,
 (select count(*) from public.live_consortium_votes v where v.proposal_id=p.id and not v.approve) as no,
 (select v.approve from public.live_consortium_votes v where v.proposal_id=p.id and v.voter_id=p_actor) as "myVote"
 from public.live_consortium_proposals p join public.live_consortiums c on c.id=p.consortium_id
 join public.live_members a on a.world_id=c.world_id and a.user_id=p.proposer_id
 join public.live_members r on r.world_id=c.world_id and r.user_id=p.target_id
 where p.consortium_id=p_group and exists(select 1 from public.live_consortium_members m where m.consortium_id=p_group and m.user_id=p_actor)
 order by (p.status='open' and p.deadline_at>statement_timestamp()) desc,p.created_at desc,p.id limit 50
 ) t;
$$;

create or replace function public.live_consortium_action(p_world uuid,p_actor uuid,p_revision bigint,p_action text,p_group uuid default null,p_name text default null,p_target uuid default null,p_amount integer default null,p_species text default null,p_parks jsonb default null)
returns uuid language plpgsql security invoker set search_path='' as $$
declare w public.live_worlds%rowtype; c public.live_consortiums%rowtype; gid uuid; q numeric; oldq numeric; parks jsonb; key text; balance numeric;
begin
 select * into w from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return null; end if;
 if p_action='create' then
   if p_name is null or char_length(btrim(p_name)) not between 1 and 60 or exists(select 1 from public.live_consortium_members where world_id=p_world and user_id=p_actor) then return null; end if;
   insert into public.live_consortiums(world_id,founder_id,name) values(p_world,p_actor,btrim(p_name)) on conflict(world_id,name) do nothing returning id into gid;
   if gid is null then return null; end if;
   insert into public.live_consortium_members(world_id,consortium_id,user_id) values(p_world,gid,p_actor);
   delete from public.live_consortium_invites where world_id=p_world and user_id=p_actor;
   return gid;
 end if;
 select * into c from public.live_consortiums where world_id=p_world and id=p_group;
 if not found then return null; end if;
 if p_action='join' or p_action='decline' then
   if not exists(select 1 from public.live_consortium_invites where consortium_id=c.id and user_id=p_actor) then return null; end if;
   if p_action='join' then
     if exists(select 1 from public.live_consortium_members where world_id=p_world and user_id=p_actor) then return null; end if;
     insert into public.live_consortium_members(world_id,consortium_id,user_id) values(p_world,c.id,p_actor);
     delete from public.live_consortium_invites where world_id=p_world and user_id=p_actor;
   else delete from public.live_consortium_invites where consortium_id=c.id and user_id=p_actor;
   end if;
   return c.id;
 end if;
 if not exists(select 1 from public.live_consortium_members where consortium_id=c.id and user_id=p_actor) then return null; end if;
 if p_action='invite' then
   if c.founder_id<>p_actor or p_target is null or p_target=p_actor or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_target) or exists(select 1 from public.live_consortium_members where world_id=p_world and user_id=p_target) then return null; end if;
   insert into public.live_consortium_invites(world_id,consortium_id,user_id) values(p_world,c.id,p_target) on conflict do nothing;
   return c.id;
 end if;
 if p_action='leave' then
   if c.founder_id=p_actor then return null; end if;
   delete from public.live_consortium_members where consortium_id=c.id and user_id=p_actor;
   return c.id;
 end if;
 if p_action='publish' then
   select (checkpoint->'s'->'research'->'genomes'->>p_species)::numeric into q from public.live_checkpoints where world_id=p_world and user_id=p_actor;
   if q is null or q<50 or q>100 then return null; end if;
   insert into public.live_consortium_genomes(consortium_id,species,quality,contributor_id) values(c.id,p_species,q,p_actor)
     on conflict(consortium_id,species) do update set quality=excluded.quality,contributor_id=excluded.contributor_id,published_at=now()
     where public.live_consortium_genomes.quality<excluded.quality;
   if not found then return null; end if;
   return c.id;
 end if;
 if p_action='import' then
   select quality into q from public.live_consortium_genomes where consortium_id=c.id and species=p_species;
   select (checkpoint->'s'->'research'->'genomes'->>p_species)::numeric into oldq from public.live_checkpoints where world_id=p_world and user_id=p_actor;
   if q is null or oldq is null or oldq>=q or (p_parks->p_actor::text->'s'->'research'->'genomes'->>p_species)::numeric is distinct from q then return null; end if;
   if not public.live_commit_world(p_world,w.revision,w.ticks,p_parks) then return null; end if;
   return c.id;
 end if;
 if p_action not in ('contribute','grant') or p_amount is null or p_amount not between 1 and 1000000 then return null; end if;
 select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=p_world;
 if p_action='contribute' then
   key:=p_actor::text; balance:=(parks->key->'s'->>'money')::numeric;
   if balance is null or balance<p_amount then return null; end if;
   parks:=jsonb_set(parks,array[key],public.live_adjust_contract_cash(parks->key,-p_amount));
   update public.live_consortiums set treasury=treasury+p_amount where id=c.id;
   insert into public.live_consortium_ledger(consortium_id,actor_id,kind,amount) values(c.id,p_actor,'contribution',p_amount);
 else
   if (select count(*) from public.live_consortium_members where consortium_id=c.id)>1 or c.founder_id<>p_actor or c.treasury<p_amount or not exists(select 1 from public.live_consortium_members where consortium_id=c.id and user_id=p_target) then return null; end if;
   key:=p_target::text;
   if parks->key is null then return null; end if;
   parks:=jsonb_set(parks,array[key],public.live_adjust_contract_cash(parks->key,p_amount));
   update public.live_consortiums set treasury=treasury-p_amount where id=c.id;
   insert into public.live_consortium_ledger(consortium_id,actor_id,recipient_id,kind,amount) values(c.id,p_actor,p_target,'grant',p_amount);
 end if;
 if not public.live_commit_world(p_world,w.revision,w.ticks,parks) then raise exception 'Consortium checkpoint conflict'; end if;
 return c.id;
end $$;
create or replace function public.live_consortium_view(p_world uuid,p_actor uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
  'organisations', coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'founder',f.park_name,
     'isFounder',c.founder_id=p_actor,'treasury',c.treasury,'leaderId',c.founder_id,'proposals',public.live_governance_view(c.id,p_actor),
     'members',(select jsonb_agg(jsonb_build_object('id',m.user_id,'name',p.park_name) order by p.park_name,m.user_id)
       from public.live_consortium_members m join public.live_members p on p.world_id=m.world_id and p.user_id=m.user_id where m.consortium_id=c.id),
     'genomes',coalesce((select jsonb_agg(jsonb_build_object('species',g.species,'quality',g.quality,'contributor',p.park_name) order by g.species)
       from public.live_consortium_genomes g join public.live_members p on p.world_id=c.world_id and p.user_id=g.contributor_id where g.consortium_id=c.id),'[]'::jsonb),
     'ledger',coalesce((select jsonb_agg(to_jsonb(l) order by l.id desc) from (select e.id,e.kind,e.amount,p.park_name actor,r.park_name recipient,e.created_at
       from public.live_consortium_ledger e join public.live_members p on p.world_id=c.world_id and p.user_id=e.actor_id
       left join public.live_members r on r.world_id=c.world_id and r.user_id=e.recipient_id where e.consortium_id=c.id order by e.id desc limit 30) l),'[]'::jsonb)
   )) from public.live_consortiums c join public.live_members f on f.world_id=c.world_id and f.user_id=c.founder_id
   where c.world_id=p_world and exists(select 1 from public.live_consortium_members m where m.consortium_id=c.id and m.user_id=p_actor)),'[]'::jsonb),
  'invitations',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'founder',f.park_name))
   from public.live_consortium_invites i join public.live_consortiums c on c.id=i.consortium_id
   join public.live_members f on f.world_id=c.world_id and f.user_id=c.founder_id where i.world_id=p_world and i.user_id=p_actor),'[]'::jsonb),
  'availableMembers',coalesce((select jsonb_agg(jsonb_build_object('id',m.user_id,'name',m.park_name) order by m.park_name,m.user_id)
    from public.live_members m where m.world_id=p_world and m.user_id<>p_actor
    and not exists(select 1 from public.live_consortium_members cm where cm.world_id=p_world and cm.user_id=m.user_id)),'[]'::jsonb)
 ) where exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor);
$$;

create function public.live_governance_action(p_world uuid,p_actor uuid,p_revision bigint,p_group uuid,p_action text,p_proposal uuid default null,p_target uuid default null,p_amount integer default null,p_vote boolean default null)
returns uuid language plpgsql security invoker set search_path='' as $$
declare w public.live_worlds%rowtype; c public.live_consortiums%rowtype; p public.live_consortium_proposals%rowtype;
 n integer; yes_count integer; no_count integer; needed integer; parks jsonb; key text;
begin
 select * into w from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found then return null; end if;
 select * into c from public.live_consortiums where id=p_group and world_id=p_world;
 if not found or not exists(select 1 from public.live_consortium_members where consortium_id=c.id and user_id=p_actor) then return null; end if;
 update public.live_consortium_proposals set status='expired',closed_at=clock_timestamp()
 where consortium_id=c.id and status='open' and deadline_at<=clock_timestamp();
 select count(*) into n from public.live_consortium_members where consortium_id=c.id;
 if p_action in ('proposeGrant','proposeLeader') then
   if n<2 or p_target is null or not exists(select 1 from public.live_consortium_members where consortium_id=c.id and user_id=p_target) then return null; end if;
   if p_action='proposeGrant' and (p_amount is null or p_amount not between 1 and 1000000 or p_amount>c.treasury) then return null; end if;
   if p_action='proposeLeader' and (p_target=c.founder_id or p_amount is not null) then return null; end if;
   if (select count(*) from public.live_consortium_proposals where consortium_id=c.id and status='open')>=10 then return null; end if;
   insert into public.live_consortium_proposals(consortium_id,proposer_id,target_id,kind,amount,electorate)
   values(c.id,p_actor,p_target,case when p_action='proposeGrant' then 'grant' else 'leader' end,p_amount,n) returning * into p;
   return p.id;
 end if;
 if p_action is distinct from 'vote' or p_vote is null then return null; end if;
 select * into p from public.live_consortium_proposals where id=p_proposal and consortium_id=c.id and status='open';
 if not found or p.electorate<>n or p.deadline_at<=clock_timestamp() then return null; end if;
 insert into public.live_consortium_votes(proposal_id,voter_id,approve) values(p.id,p_actor,p_vote) on conflict do nothing;
 if not found then return null; end if;
 select count(*) filter(where approve),count(*) filter(where not approve) into yes_count,no_count from public.live_consortium_votes where proposal_id=p.id;
 needed:=p.electorate/2+1;
 if no_count>p.electorate-needed or (p.kind='leader' and exists(select 1 from public.live_consortium_votes where proposal_id=p.id and voter_id=p.target_id and not approve)) then
   update public.live_consortium_proposals set status='rejected',closed_at=clock_timestamp() where id=p.id;
 elsif yes_count>=needed and (p.kind='grant' or exists(select 1 from public.live_consortium_votes where proposal_id=p.id and voter_id=p.target_id and approve)) then
   if p.kind='grant' then
     if c.treasury<p.amount then
       update public.live_consortium_proposals set status='cancelled',closed_at=clock_timestamp() where id=p.id;
       return p.id;
     end if;
     select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=p_world;
     key:=p.target_id::text;
     if parks->key is null then raise exception 'Missing grant checkpoint'; end if;
     parks:=jsonb_set(parks,array[key],public.live_adjust_contract_cash(parks->key,p.amount));
     update public.live_consortiums set treasury=treasury-p.amount where id=c.id;
     insert into public.live_consortium_ledger(consortium_id,actor_id,recipient_id,kind,amount) values(c.id,p.proposer_id,p.target_id,'grant',p.amount);
     if not public.live_commit_world(p_world,w.revision,w.ticks,parks) then raise exception 'Governance checkpoint conflict'; end if;
   else
     update public.live_consortiums set founder_id=p.target_id where id=c.id;
   end if;
   update public.live_consortium_proposals set status='approved',closed_at=clock_timestamp() where id=p.id;
 end if;
 return p.id;
end $$;
revoke all on function public.live_cancel_membership_votes() from public,anon,authenticated;
revoke all on function public.live_governance_view(uuid,uuid) from public,anon,authenticated;
revoke all on function public.live_governance_action(uuid,uuid,bigint,uuid,text,uuid,uuid,integer,boolean) from public,anon,authenticated;
grant execute on function public.live_cancel_membership_votes() to service_role;
grant execute on function public.live_governance_view(uuid,uuid) to service_role;
grant execute on function public.live_governance_action(uuid,uuid,bigint,uuid,text,uuid,uuid,integer,boolean) to service_role;
