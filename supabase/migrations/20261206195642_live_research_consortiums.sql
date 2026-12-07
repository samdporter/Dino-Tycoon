-- Research organisations, membership invitations, treasury and deliberate sharing.
create table public.live_consortiums (
 id uuid primary key default gen_random_uuid(), world_id uuid not null,
 founder_id uuid not null, name text not null check(char_length(btrim(name)) between 1 and 60),
 treasury bigint not null default 0 check(treasury>=0), created_at timestamptz not null default now(),
 unique(world_id,id), unique(world_id,name),
 foreign key(world_id,founder_id) references public.live_members(world_id,user_id)
);
create table public.live_consortium_members (
 world_id uuid not null, consortium_id uuid not null, user_id uuid not null,
 joined_at timestamptz not null default now(),
 primary key(consortium_id,user_id), unique(world_id,user_id),
 foreign key(world_id,consortium_id) references public.live_consortiums(world_id,id),
 foreign key(world_id,user_id) references public.live_members(world_id,user_id)
);
create table public.live_consortium_invites (
 world_id uuid not null, consortium_id uuid not null, user_id uuid not null,
 created_at timestamptz not null default now(), primary key(consortium_id,user_id),
 foreign key(world_id,consortium_id) references public.live_consortiums(world_id,id),
 foreign key(world_id,user_id) references public.live_members(world_id,user_id)
);
create table public.live_consortium_genomes (
 consortium_id uuid not null references public.live_consortiums(id), species text not null,
 quality numeric not null check(quality between 50 and 100), contributor_id uuid not null,
 published_at timestamptz not null default now(), primary key(consortium_id,species)
);
create table public.live_consortium_ledger (
 id bigint generated always as identity primary key, consortium_id uuid not null references public.live_consortiums(id),
 actor_id uuid not null, recipient_id uuid, kind text not null check(kind in ('contribution','grant')),
 amount integer not null check(amount between 1 and 1000000), created_at timestamptz not null default now()
);
alter table public.live_consortiums enable row level security;
alter table public.live_consortium_members enable row level security;
alter table public.live_consortium_invites enable row level security;
alter table public.live_consortium_genomes enable row level security;
alter table public.live_consortium_ledger enable row level security;
revoke all on public.live_consortiums,public.live_consortium_members,public.live_consortium_invites,public.live_consortium_genomes,public.live_consortium_ledger from public,anon,authenticated;
grant select,insert,update on public.live_consortiums,public.live_consortium_genomes to service_role;
grant select,insert,delete on public.live_consortium_members,public.live_consortium_invites to service_role;
grant select,insert on public.live_consortium_ledger to service_role;
grant usage on sequence public.live_consortium_ledger_id_seq to service_role;

-- Only members see treasury, library and ledger. Invited players see name and founder.
create function public.live_consortium_view(p_world uuid,p_actor uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
  'organisations', coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'founder',f.park_name,
     'isFounder',c.founder_id=p_actor,'treasury',c.treasury,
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

-- All actions serialize on the world row. Monetary transfers and genome imports
-- commit the checkpoint and organisation changes in a single transaction.
create function public.live_consortium_action(p_world uuid,p_actor uuid,p_revision bigint,p_action text,p_group uuid default null,p_name text default null,p_target uuid default null,p_amount integer default null,p_species text default null,p_parks jsonb default null)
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
   if c.founder_id<>p_actor or c.treasury<p_amount or not exists(select 1 from public.live_consortium_members where consortium_id=c.id and user_id=p_target) then return null; end if;
   key:=p_target::text;
   if parks->key is null then return null; end if;
   parks:=jsonb_set(parks,array[key],public.live_adjust_contract_cash(parks->key,p_amount));
   update public.live_consortiums set treasury=treasury-p_amount where id=c.id;
   insert into public.live_consortium_ledger(consortium_id,actor_id,recipient_id,kind,amount) values(c.id,p_actor,p_target,'grant',p_amount);
 end if;
 if not public.live_commit_world(p_world,w.revision,w.ticks,parks) then raise exception 'Consortium checkpoint conflict'; end if;
 return c.id;
end $$;
revoke all on function public.live_consortium_view(uuid,uuid) from public,anon,authenticated;
revoke all on function public.live_consortium_action(uuid,uuid,bigint,text,uuid,text,uuid,integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.live_consortium_view(uuid,uuid) to service_role;
grant execute on function public.live_consortium_action(uuid,uuid,bigint,text,uuid,text,uuid,integer,text,jsonb) to service_role;
