-- Real-world contract deadlines and durable default compensation.
alter table public.live_research_contracts add column deadline_at timestamptz,
  add column penalty_due integer not null default 0 check(penalty_due>=0),
  add column penalty_paid integer not null default 0 check(penalty_paid>=0 and penalty_paid<=penalty_due),
  add column default_reason text check(default_reason in ('expired','abandoned'));
-- Preserve existing remaining time when migrating from paused-world deadlines.
update public.live_research_contracts c set deadline_at=clock_timestamp()+make_interval(secs=>greatest(0,c.deadline_ticks-w.ticks)/20.0)
from public.live_worlds w where w.id=c.world_id;
alter table public.live_research_contracts alter column deadline_at set not null,
  drop constraint live_research_contracts_status_check,
  drop constraint live_research_contracts_check1,
  drop constraint live_research_contracts_check2,
  add constraint live_research_contracts_status_check check(status in ('open','claimed','delivered','refunded','defaulted')),
  add constraint live_research_contracts_provider_check check(status not in ('claimed','delivered','defaulted') or provider_id is not null),
  add constraint live_research_contracts_closed_check check((status in ('delivered','refunded','defaulted'))=(closed_at is not null)),
  add constraint live_research_contracts_default_check check((status='defaulted')=(default_reason is not null) and (status='defaulted' or penalty_due=0));
create index live_contracts_expiry on public.live_research_contracts(world_id,deadline_at) where status in ('open','claimed');

create or replace function public.live_create_contract(p_world uuid,p_actor uuid,p_revision bigint,p_ticks bigint,p_species text,p_target integer,p_reward integer,p_minutes integer,p_parks jsonb)
returns uuid language plpgsql security invoker set search_path='' as $$
declare old_state jsonb; new_state jsonb; v_id uuid; q numeric;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision and ticks=p_ticks for update;
  if not found then return null; end if;
  if p_target is null or p_target not between 50 and 100 or p_reward is null or p_reward not between 1 and 1000000 or p_minutes is null or p_minutes not between 15 and 10080 then return null; end if;
  select checkpoint->'s' into old_state from public.live_checkpoints where world_id=p_world and user_id=p_actor;
  new_state:=p_parks->p_actor::text->'s';
  q:=(old_state->'research'->'genomes'->>p_species)::numeric;
  if q is null or q>=p_target or (old_state->>'money')::numeric<p_reward or
    abs((new_state->>'money')::numeric-((old_state->>'money')::numeric-p_reward)) is null or
    abs((new_state->>'money')::numeric-((old_state->>'money')::numeric-p_reward))>0.000001 then return null; end if;
  if (select count(*) from public.live_research_contracts where world_id=p_world and customer_id=p_actor and status in ('open','claimed'))>=10 then return null; end if;
  if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return null; end if;
  insert into public.live_research_contracts(world_id,customer_id,species,target,reward,deadline_at)
    values(p_world,p_actor,p_species,p_target,p_reward,clock_timestamp()+make_interval(mins=>p_minutes))
    returning id into v_id;
  return v_id;
end $$;

create or replace function public.live_transition_contract(p_world uuid,p_actor uuid,p_contract uuid,p_action text,p_revision bigint,p_ticks bigint,p_parks jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare c public.live_research_contracts%rowtype; customer jsonb; provider jsonb; next_customer jsonb; next_provider jsonb; delta numeric; q numeric;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision and ticks=p_ticks for update;
  if not found then return false; end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return false; end if;
  select * into c from public.live_research_contracts where id=p_contract and world_id=p_world for update;
  if not found or c.status not in ('open','claimed') then return false; end if;
  if p_action='claim' then
    if c.status<>'open' or c.customer_id=p_actor or clock_timestamp()>=c.deadline_at then return false; end if;
    if (select count(*) from public.live_research_contracts where world_id=p_world and provider_id=p_actor and status='claimed')>=10 then return false; end if;
    if exists(select 1 from public.live_research_contracts where world_id=p_world and provider_id=p_actor and penalty_due>penalty_paid) then return false; end if;
    update public.live_research_contracts set status='claimed',provider_id=p_actor where id=c.id;
    return true;
  end if;
  select checkpoint->'s' into customer from public.live_checkpoints where world_id=p_world and user_id=c.customer_id;
  next_customer:=p_parks->c.customer_id::text->'s';
  if p_action='refund' then
    if p_actor<>c.customer_id or c.status<>'open' or clock_timestamp()>=c.deadline_at then return false; end if;
    delta:=(next_customer->>'money')::numeric-(customer->>'money')::numeric;
    if delta is null or abs(delta-c.reward)>0.000001 then return false; end if;
    if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
    update public.live_research_contracts set status='refunded',closed_at=now() where id=c.id;
    return true;
  end if;
  if p_action is distinct from 'deliver' or c.status<>'claimed' or c.provider_id is distinct from p_actor or clock_timestamp()>=c.deadline_at then return false; end if;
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

alter table public.live_research_contracts drop column deadline_ticks;

create or replace function public.live_load_world(p_world uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', w.id, 'name', w.name, 'ticks', w.ticks, 'revision', w.revision,
    'economic_now', statement_timestamp(),
    'next_contract_deadline', (select min(c.deadline_at) from public.live_research_contracts c where c.world_id=w.id and c.status in ('open','claimed')),
    'commercial', coalesce((select jsonb_object_agg(m.user_id::text,jsonb_build_object(
      'delivered', (select count(*) from public.live_research_contracts c where c.world_id=w.id and c.provider_id=m.user_id and c.status='delivered'),
      'defaults', (select count(*) from public.live_research_contracts c where c.world_id=w.id and c.provider_id=m.user_id and c.status='defaulted'),
      'debt', (select coalesce(sum(c.penalty_due-c.penalty_paid),0) from public.live_research_contracts c where c.world_id=w.id and c.provider_id=m.user_id)
    )) from public.live_members m where m.world_id=w.id),'{}'::jsonb),
    'members', coalesce((select jsonb_agg(jsonb_build_object(
      'id', m.user_id, 'name', m.park_name, 'checkpoint', c.checkpoint
    ) order by m.user_id)
    from public.live_members m left join public.live_checkpoints c
      on c.world_id=m.world_id and c.user_id=m.user_id
    where m.world_id=w.id), '[]'::jsonb))
  from public.live_worlds w where w.id=p_world;
$$;

-- Apply a game-currency adjustment to a trusted checkpoint; retain finance history.
create function public.live_adjust_contract_cash(p_checkpoint jsonb,p_delta integer)
returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare result jsonb;
begin
  result:=jsonb_set(p_checkpoint,'{s,money}',to_jsonb((p_checkpoint->'s'->>'money')::numeric+p_delta));
  if jsonb_typeof(result->'s'->'finance'->'today')='object' then
    result:=jsonb_set(result,'{s,finance,today,research}',to_jsonb(coalesce((result->'s'->'finance'->'today'->>'research')::numeric,0)+p_delta));
  end if;
  return result;
end $$;

-- All expired obligations are resolved once, in deadline order. Optional abandonment
-- or debt repayment is authorized by the provider. No client-supplied clock or cash.
create function public.live_reconcile_contracts(p_world uuid,p_actor uuid,p_contract uuid default null,p_action text default null)
returns integer language plpgsql security invoker set search_path='' as $$
declare w public.live_worlds%rowtype; c public.live_research_contracts%rowtype;
  parks jsonb; t timestamptz; due integer; paid integer; changed integer:=0;
  customer_key text; provider_key text;
begin
  select * into w from public.live_worlds where id=p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return -1; end if;
  t:=clock_timestamp();
  if p_action is not null then
    if p_action not in ('abandon','repay') or p_contract is null then return -1; end if;
    if not exists(select 1 from public.live_research_contracts where id=p_contract and world_id=p_world and provider_id=p_actor and
      ((p_action='abandon' and status='claimed') or (p_action='repay' and status='defaulted' and penalty_paid<penalty_due))) then return -1; end if;
  end if;
  select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=p_world;
  for c in select * from public.live_research_contracts where world_id=p_world and
    ((status in ('open','claimed') and deadline_at<=t) or (p_action='abandon' and id=p_contract and status='claimed') or
     (p_action='repay' and id=p_contract and status='defaulted')) order by deadline_at,id for update
  loop
    customer_key:=c.customer_id::text; provider_key:=c.provider_id::text;
    if c.status='defaulted' then
      due:=c.penalty_due-c.penalty_paid;
    else
      parks:=jsonb_set(parks,array[customer_key],public.live_adjust_contract_cash(parks->customer_key,c.reward));
      due:=case when c.status='claimed' then greatest(1,ceil(c.reward/10.0)::integer) else 0 end;
    end if;
    paid:=0;
    if due>0 then
      paid:=least(due,greatest(0,floor((parks->provider_key->'s'->>'money')::numeric)))::integer;
      if paid>0 then
        parks:=jsonb_set(parks,array[provider_key],public.live_adjust_contract_cash(parks->provider_key,-paid));
        parks:=jsonb_set(parks,array[customer_key],public.live_adjust_contract_cash(parks->customer_key,paid));
      end if;
    end if;
    if c.status='defaulted' then
      if paid=0 then continue; end if;
      update public.live_research_contracts set penalty_paid=penalty_paid+paid where id=c.id;
    else
      update public.live_research_contracts set status=case when due>0 then 'defaulted' else 'refunded' end,
        closed_at=t,penalty_due=due,penalty_paid=paid,
        default_reason=case when due=0 then null when c.deadline_at<=t then 'expired' else 'abandoned' end where id=c.id;
    end if;
    changed:=changed+1;
  end loop;
  if changed>0 then
    if not public.live_commit_world(p_world,w.revision,w.ticks,parks) then raise exception 'Contract reconciliation conflict'; end if;
  end if;
  return changed;
end $$;
revoke all on function public.live_adjust_contract_cash(jsonb,integer) from public,anon,authenticated;
revoke all on function public.live_reconcile_contracts(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.live_adjust_contract_cash(jsonb,integer) to service_role;
grant execute on function public.live_reconcile_contracts(uuid,uuid,uuid,text) to service_role;
