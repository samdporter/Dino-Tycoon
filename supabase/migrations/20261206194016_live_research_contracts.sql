-- Funded research requests. All operations are server-only.
create table public.live_research_contracts (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null,
  customer_id uuid not null,
  provider_id uuid,
  species text not null check (char_length(species) between 1 and 100),
  target integer not null check (target between 50 and 100),
  reward integer not null check (reward between 1 and 1000000),
  status text not null default 'open' check (status in ('open','claimed','delivered','refunded')),
  deadline_ticks bigint not null check (deadline_ticks>0),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  foreign key(world_id,customer_id) references public.live_members(world_id,user_id),
  foreign key(world_id,provider_id) references public.live_members(world_id,user_id),
  check (provider_id is null or provider_id<>customer_id),
  check (status not in ('claimed','delivered') or provider_id is not null),
  check ((status in ('delivered','refunded'))=(closed_at is not null))
);
create index live_contracts_world_status on public.live_research_contracts(world_id,status,created_at desc);
create index live_contracts_customer on public.live_research_contracts(world_id,customer_id);
create index live_contracts_provider on public.live_research_contracts(world_id,provider_id);
alter table public.live_research_contracts enable row level security;
revoke all on public.live_research_contracts from public,anon,authenticated;
grant select,insert,update on public.live_research_contracts to service_role;

-- The runtime flushes pending simulation ticks before staging each operation.
create function public.live_create_contract(p_world uuid,p_actor uuid,p_revision bigint,p_ticks bigint,p_species text,p_target integer,p_reward integer,p_minutes integer,p_parks jsonb)
returns uuid language plpgsql security invoker set search_path='' as $$
declare old_state jsonb; new_state jsonb; v_id uuid; q numeric;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision and ticks=p_ticks for update;
  if not found then return null; end if;
  if p_target is null or p_target not between 50 and 100 or p_reward is null or p_reward not between 1 and 1000000 or p_minutes is null or p_minutes not between 15 and 240 then return null; end if;
  select checkpoint->'s' into old_state from public.live_checkpoints where world_id=p_world and user_id=p_actor;
  new_state:=p_parks->p_actor::text->'s';
  q:=(old_state->'research'->'genomes'->>p_species)::numeric;
  if q is null or q>=p_target or (old_state->>'money')::numeric<p_reward or
    abs((new_state->>'money')::numeric-((old_state->>'money')::numeric-p_reward)) is null or
    abs((new_state->>'money')::numeric-((old_state->>'money')::numeric-p_reward))>0.000001 then return null; end if;
  if (select count(*) from public.live_research_contracts where world_id=p_world and customer_id=p_actor and status in ('open','claimed'))>=10 then return null; end if;
  if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return null; end if;
  insert into public.live_research_contracts(world_id,customer_id,species,target,reward,deadline_ticks)
    values(p_world,p_actor,p_species,p_target,p_reward,p_ticks+p_minutes*1200)
    returning id into v_id;
  return v_id;
end $$;

create function public.live_transition_contract(p_world uuid,p_actor uuid,p_contract uuid,p_action text,p_revision bigint,p_ticks bigint,p_parks jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare c public.live_research_contracts%rowtype; customer jsonb; provider jsonb; next_customer jsonb; next_provider jsonb; delta numeric; q numeric;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision and ticks=p_ticks for update;
  if not found then return false; end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return false; end if;
  select * into c from public.live_research_contracts where id=p_contract and world_id=p_world for update;
  if not found or c.status not in ('open','claimed') then return false; end if;
  if p_action='claim' then
    if c.status<>'open' or c.customer_id=p_actor or p_ticks>=c.deadline_ticks then return false; end if;
    if (select count(*) from public.live_research_contracts where world_id=p_world and provider_id=p_actor and status='claimed')>=10 then return false; end if;
    update public.live_research_contracts set status='claimed',provider_id=p_actor where id=c.id;
    return true;
  end if;
  select checkpoint->'s' into customer from public.live_checkpoints where world_id=p_world and user_id=c.customer_id;
  next_customer:=p_parks->c.customer_id::text->'s';
  if p_action='refund' then
    if not ((p_actor=c.customer_id and (c.status='open' or p_ticks>=c.deadline_ticks)) or
            (c.status='claimed' and p_actor=c.provider_id)) then return false; end if;
    delta:=(next_customer->>'money')::numeric-(customer->>'money')::numeric;
    if delta is null or abs(delta-c.reward)>0.000001 then return false; end if;
    if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
    update public.live_research_contracts set status='refunded',closed_at=now() where id=c.id;
    return true;
  end if;
  if p_action is distinct from 'deliver' or c.status<>'claimed' or c.provider_id is distinct from p_actor or p_ticks>=c.deadline_ticks then return false; end if;
  select checkpoint->'s' into provider from public.live_checkpoints where world_id=p_world and user_id=c.provider_id;
  next_provider:=p_parks->c.provider_id::text->'s';
  q:=(provider->'research'->'genomes'->>c.species)::numeric;
  if q is null or q<c.target then return false; end if;
  if (next_provider->'research'->'genomes'->>c.species)::numeric is distinct from q then return false; end if;
  q:=(customer->'research'->'genomes'->>c.species)::numeric;
  if q is null or (next_customer->'research'->'genomes'->>c.species)::numeric is distinct from greatest(q,c.target) then return false; end if;
  if (next_customer->>'money')::numeric is distinct from (customer->>'money')::numeric then return false; end if;
  delta:=(next_provider->>'money')::numeric-(provider->>'money')::numeric;
  if delta is null or abs(delta-c.reward)>0.000001 then return false; end if;
  if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
  update public.live_research_contracts set status='delivered',closed_at=now() where id=c.id;
  return true;
end $$;

revoke all on function public.live_create_contract(uuid,uuid,bigint,bigint,text,integer,integer,integer,jsonb) from public,anon,authenticated;
revoke all on function public.live_transition_contract(uuid,uuid,uuid,text,bigint,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.live_create_contract(uuid,uuid,bigint,bigint,text,integer,integer,integer,jsonb) to service_role;
grant execute on function public.live_transition_contract(uuid,uuid,uuid,text,bigint,bigint,jsonb) to service_role;
