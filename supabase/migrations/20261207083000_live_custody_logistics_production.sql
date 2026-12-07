-- Dino Live Batch D-F: Warehousing & Custody, Competitive Logistics,
-- and Industrial Production (Laboratory Reagents).

-- 1. World collaboration preset & shipment extensions.
alter table public.live_worlds
  add column if not exists collaboration_preset text not null default 'cooperative'
    check (collaboration_preset in ('independent', 'cooperative', 'industrial'));

do $$
declare
  c record;
begin
  for c in
    select conname, pg_get_constraintdef(oid) as def
    from pg_constraint
    where conrelid = 'public.live_shipments'::regclass and contype = 'c'
  loop
    if c.conname in ('live_shipments_kind_check', 'live_shipments_source_kind_check', 'live_shipments_price_check')
       or (c.def ~* 'buyer_id\s*<>\s*seller_id' and c.def !~* 'carrier_id') then
      execute format('alter table public.live_shipments drop constraint %I', c.conname);
    end if;
  end loop;
end $$;

alter table public.live_shipments
  add constraint live_shipments_kind_check
    check (kind in ('amber', 'egg', 'dinosaur', 'commodity')),
  add constraint live_shipments_source_kind_check
    check (source_kind in ('sale_offer', 'order_fill', 'proposal', 'supply_obligation', 'warehouse_withdrawal')),
  add constraint live_shipments_buyer_seller_check
    check (source_kind = 'warehouse_withdrawal' or buyer_id <> seller_id),
  add constraint live_shipments_price_check
    check (price >= 0 and (source_kind = 'warehouse_withdrawal' or price > 0)),
  add column if not exists carrier_service_id uuid,
  add column if not exists carrier_payout integer
    check (carrier_payout is null or carrier_payout >= 0),
  add column if not exists carrier_speed_tier text not null default 'standard'
    check (carrier_speed_tier in ('standard', 'express'));

create or replace function public.live_dispatch_shipment(
  p_world uuid,
  p_buyer uuid,
  p_offer uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb,
  p_cargo jsonb,
  p_fee integer
)
returns boolean language plpgsql set search_path = '' as $$
declare
  o public.live_sale_offers%rowtype;
  q jsonb;
  source jsonb;
  old_b jsonb;
  old_s jsonb;
  k text;
begin
  perform 1 from public.live_worlds where id = p_world and revision = p_revision for update;
  if not found then return false; end if;
  select * into o from public.live_sale_offers where id = p_offer and world_id = p_world and status = 'open' for update;
  if not found or o.seller_id = p_buyer or o.asset_kind not in ('amber', 'egg', 'dinosaur') then return false; end if;
  if not exists(select 1 from public.live_members where world_id = p_world and user_id = p_buyer) then return false; end if;
  q := public.live_freight_quote(p_world, o.seller_id, p_buyer, o.asset_kind);
  if p_fee is distinct from (q->>'fee')::integer or jsonb_typeof(p_cargo) is distinct from 'object' then return false; end if;
  select checkpoint into old_b from public.live_checkpoints where world_id = p_world and user_id = p_buyer;
  select checkpoint into old_s from public.live_checkpoints where world_id = p_world and user_id = o.seller_id;
  source := public.live_cargo_at(old_s, o.asset_kind, o.animal_id);
  if source is null or public.live_cargo_at(p_parks->o.seller_id::text, o.asset_kind, o.animal_id) is not null then return false; end if;
  if o.asset_kind = 'amber' then
    if p_cargo is distinct from o.asset_metadata
       or p_cargo is distinct from jsonb_build_object('site', source->'site', 'grade', source->'grade', 'day', source->'day', 'degraded', coalesce(source->'degraded', 'false'::jsonb)) then
      return false;
    end if;
  elsif o.asset_kind = 'egg' then
    if public.live_egg_metadata(p_cargo) is distinct from o.asset_metadata
       or public.live_egg_metadata(source) is distinct from o.asset_metadata
       or source->'t' is distinct from p_cargo->'t'
       or source->'total' is distinct from p_cargo->'total'
       or coalesce(source->'cold', '0'::jsonb) is distinct from p_cargo->'cold'
       or coalesce(source->'ca', '0'::jsonb) is distinct from p_cargo->'ca' then
      return false;
    end if;
  else
    if p_cargo->>'species' is distinct from o.species
       or source->>'species' is distinct from o.species
       or p_cargo->>'lineageId' is null then
      return false;
    end if;
    foreach k in array array['species','name','sex','age','baby','genomeQ','health','hunger','thirst','energy','happiness','lineageId','parentIds','traits'] loop
      if source->k is distinct from p_cargo->k then return false; end if;
    end loop;
  end if;
  if (old_b->'s'->>'money')::numeric < o.price + p_fee
     or abs((p_parks->p_buyer::text->'s'->>'money')::numeric - ((old_b->'s'->>'money')::numeric - o.price - p_fee)) > 0.000001
     or abs((p_parks->o.seller_id::text->'s'->>'money')::numeric - ((old_s->'s'->>'money')::numeric + o.price)) > 0.000001
     or p_parks->p_buyer::text->'s'->>'money' is null
     or p_parks->o.seller_id::text->'s'->>'money' is null then
    return false;
  end if;
  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return false; end if;
  insert into public.live_shipments(id, world_id, seller_id, buyer_id, kind, cargo, price, fee, km, arrives_at)
  values(
    o.id, p_world, o.seller_id, p_buyer, o.asset_kind, p_cargo, o.price, p_fee, (q->>'km')::integer,
    now() + make_interval(mins => 2 + ((q->>'km')::integer + 99) / 100)
  );
  update public.live_sale_offers
    set status = 'shipping', closed_at = now(), freight_fee = p_fee, freight_km = (q->>'km')::integer
    where id = o.id;
  insert into public.live_economic_events(
    world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, unit_price, amount, flow_type
  ) values (
    p_world, 'freight_fee', p_buyer, null, 'sale_offer', o.id, o.asset_kind, 1, p_fee, p_fee, 'sink'
  );
  return true;
end $$;

create or replace function public.live_collect_shipment(
  p_world uuid,
  p_buyer uuid,
  p_shipment uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb,
  p_new_asset bigint default null
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  sh public.live_shipments%rowtype;
  received jsonb;
  old_b jsonb;
  new_b jsonb;
  old_money numeric;
  new_money numeric;
  v_commodity text;
  v_qty integer;
  old_comm numeric;
  new_comm numeric;
  k text;
begin
  perform 1 from public.live_worlds where id = p_world and revision = p_revision for update;
  if not found then return false; end if;

  select * into sh from public.live_shipments
    where id = p_shipment and world_id = p_world and buyer_id = p_buyer
      and collected_at is null and arrives_at <= now()
    for update;
  if not found then return false; end if;

  if not exists(select 1 from public.live_members where world_id = p_world and user_id = p_buyer) then
    return false;
  end if;

  select checkpoint into old_b from public.live_checkpoints where world_id = p_world and user_id = p_buyer;
  new_b := p_parks->p_buyer::text;
  if old_b is null or new_b is null then return false; end if;

  old_money := (old_b->'s'->>'money')::numeric;
  new_money := (new_b->'s'->>'money')::numeric;
  if old_money is null or new_money is null
     or old_money::text in ('NaN', 'Infinity', '-Infinity')
     or new_money::text in ('NaN', 'Infinity', '-Infinity')
     or new_money is distinct from old_money then
    return false;
  end if;

  if sh.kind = 'commodity' then
    v_commodity := sh.cargo->>'commodity';
    v_qty := (sh.cargo->>'quantity')::integer;
    if v_commodity is null or v_commodity = '' or v_qty is null or v_qty < 1 then
      return false;
    end if;
    old_comm := coalesce((old_b->'s'->'liveCommodities'->>v_commodity)::numeric, 0);
    new_comm := (new_b->'s'->'liveCommodities'->>v_commodity)::numeric;
    if new_comm is null
       or old_comm::text in ('NaN', 'Infinity', '-Infinity')
       or new_comm::text in ('NaN', 'Infinity', '-Infinity')
       or floor(new_comm) <> new_comm
       or new_comm <> old_comm + v_qty then
      return false;
    end if;
  else
    if p_new_asset is null or p_new_asset <= 0 then return false; end if;
    if public.live_cargo_at(old_b, sh.kind, p_new_asset) is not null then return false; end if;
    received := public.live_cargo_at(new_b, sh.kind, p_new_asset);
    if received is null then return false; end if;
    foreach k in array array(select jsonb_object_keys(sh.cargo)) loop
      if received->k is distinct from sh.cargo->k then return false; end if;
    end loop;
    if sh.kind = 'egg' and (received->'paid' is distinct from '0'::jsonb or received->'guaranteed' is distinct from 'false'::jsonb) then
      return false;
    end if;
  end if;

  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return false; end if;

  update public.live_shipments set collected_at = now() where id = sh.id;

  if sh.kind <> 'commodity' and sh.source_kind = 'sale_offer' then
    update public.live_sale_offers
      set status = 'sold', buyer_id = p_buyer, new_animal_id = p_new_asset, closed_at = now()
      where id = sh.id and status = 'shipping';
    if not found then raise exception 'Shipment listing inconsistent'; end if;
  end if;

  return true;
end $$;

create or replace function public.live_take_industrial_carriage(
  p_world uuid,
  p_actor uuid,
  p_shipment uuid,
  p_revision bigint,
  p_ticks bigint,
  p_capacity integer,
  p_cost integer,
  p_parks jsonb
)
returns boolean language plpgsql set search_path = '' as $$
declare
  sh public.live_shipments%rowtype;
  old_park jsonb;
  balance numeric;
  today numeric;
  vehicles integer;
  depot_count integer;
  active_count integer;
begin
  perform 1 from public.live_worlds where id = p_world and revision = p_revision for update;
  if not found or not exists(select 1 from public.live_members where world_id = p_world and user_id = p_actor) then return false; end if;
  select * into sh from public.live_shipments
    where id = p_shipment and world_id = p_world and carrier_id is null
      and p_actor not in (buyer_id, seller_id) and arrives_at > now() and collected_at is null
    for update;
  if not found or p_capacity is null or p_capacity not between 1 and 20 or p_cost is distinct from greatest(1, sh.fee / 5) then return false; end if;
  select checkpoint into old_park from public.live_checkpoints where world_id = p_world and user_id = p_actor;
  -- The simulation validates live road connectivity and power. Independently
  -- enforce persisted fleet inventory, physical premises and occupied slots.
  select count(*) into depot_count from jsonb_array_elements(old_park->'s'->'objects') o where o->>'type' = 'live_freight_depot';
  vehicles := coalesce((old_park->'s'->'liveIndustry'->>'fleet')::integer, 0);
  if p_capacity > least(20, vehicles, 2 * depot_count) then return false; end if;
  if sh.kind = 'egg' and not exists(select 1 from jsonb_array_elements(old_park->'s'->'objects') o where o->>'type' = 'live_cold_store') then return false; end if;
  if sh.kind = 'dinosaur' and not exists(select 1 from jsonb_array_elements(old_park->'s'->'objects') o where o->>'type' = 'live_livestock_terminal') then return false; end if;
  select count(*) into active_count from public.live_shipments where world_id = p_world and carrier_id = p_actor and arrives_at > now();
  if active_count >= p_capacity then return false; end if;
  balance := (old_park->'s'->>'money')::numeric;
  if balance is null or balance < p_cost or (p_parks->p_actor::text) is distinct from old_park then return false; end if;
  p_parks := jsonb_set(p_parks, array[p_actor::text, 's', 'money'], to_jsonb(balance - p_cost), false);
  today := (old_park->'s'->'finance'->'today'->>'other')::numeric;
  if today is not null then
    p_parks := jsonb_set(p_parks, array[p_actor::text, 's', 'finance', 'today', 'other'], to_jsonb(today - p_cost), false);
  end if;
  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return false; end if;
  update public.live_shipments set carrier_id = p_actor where id = sh.id;
  insert into public.live_economic_events(
    world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
  ) values (
    p_world, 'carrier_operating_cost', p_actor, 'shipment', sh.id,
    sh.kind, coalesce((sh.cargo->>'quantity')::integer, 1), p_cost, 'sink'
  );
  return true;
end $$;

create or replace function public.live_pay_carriage(
  p_world uuid,
  p_actor uuid,
  p_shipment uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  sh public.live_shipments%rowtype;
  v_payout integer;
  v_balance numeric;
  v_today numeric;
begin
  perform 1 from public.live_worlds where id = p_world and revision = p_revision for update;
  if not found or not exists(select 1 from public.live_members where world_id = p_world and user_id = p_actor) then
    return false;
  end if;

  select * into sh from public.live_shipments
    where id = p_shipment and world_id = p_world and carrier_id = p_actor
      and carrier_paid_at is null and arrives_at <= now()
    for update;
  if not found then return false; end if;

  v_payout := coalesce(sh.carrier_payout, sh.fee / 2);
  v_balance := (p_parks->p_actor::text->'s'->>'money')::numeric;
  if v_balance is null or v_balance::text in ('NaN', 'Infinity', '-Infinity') then
    return false;
  end if;

  p_parks := jsonb_set(p_parks, array[p_actor::text, 's', 'money'], to_jsonb(v_balance + v_payout), false);
  if jsonb_typeof(p_parks->p_actor::text->'s'->'finance'->'today') = 'object' then
    v_today := coalesce((p_parks->p_actor::text->'s'->'finance'->'today'->>'other')::numeric, 0);
    p_parks := jsonb_set(p_parks, array[p_actor::text, 's', 'finance', 'today', 'other'], to_jsonb(v_today + v_payout), false);
  end if;

  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return false; end if;

  update public.live_shipments set carrier_paid_at = now() where id = sh.id;

  insert into public.live_economic_events(
    world_id, event_type, actor_id, counterparty_id, source_kind, source_id,
    asset_kind, quantity, amount, flow_type, metadata
  ) values (
    p_world, 'carrier_payout', p_actor, sh.buyer_id, 'shipment', sh.id,
    sh.kind, coalesce((sh.cargo->>'quantity')::integer, 1), v_payout, 'faucet',
    jsonb_build_object(
      'sourceKind', sh.source_kind,
      'carrierServiceId', sh.carrier_service_id,
      'speedTier', sh.carrier_speed_tier
    )
  );

  return true;
end $$;

-- 2. Batch D — Warehousing & Custody Tables + RPCs.
create table public.live_warehouses (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  custodian_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  warehouse_type text not null check (warehouse_type in ('exchange', 'amber_repo', 'general', 'cold_chain')),
  region text not null check (region in ('northwest', 'northeast', 'southwest', 'southeast', 'central')),
  capacity integer not null check (capacity between 1 and 500),
  handling_fee integer not null default 10 check (handling_fee between 0 and 500),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index live_warehouses_exchange_uniq
  on public.live_warehouses(world_id)
  where custodian_id is null and warehouse_type = 'exchange';
create index live_warehouses_world_idx
  on public.live_warehouses(world_id, active, created_at);
alter table public.live_warehouses enable row level security;
revoke all on public.live_warehouses from public, anon, authenticated;
grant select, insert, update on public.live_warehouses to service_role;

create table public.live_inventory_lots (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  warehouse_id uuid not null references public.live_warehouses(id) on delete cascade,
  owner_id uuid not null,
  asset_kind text not null check (asset_kind in ('amber', 'lab_reagents')),
  quantity integer not null check (quantity >= 1),
  metadata jsonb not null default '{}'::jsonb,
  status text not null default 'stored' check (status in ('stored', 'listed', 'withdrawn')),
  asking_unit_price integer check (asking_unit_price is null or asking_unit_price between 1 and 100000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'listed') = (asking_unit_price is not null))
);
create index live_inventory_lots_warehouse_idx
  on public.live_inventory_lots(world_id, warehouse_id, status);
create index live_inventory_lots_owner_idx
  on public.live_inventory_lots(world_id, owner_id, status);
alter table public.live_inventory_lots enable row level security;
revoke all on public.live_inventory_lots from public, anon, authenticated;
grant select, insert, update on public.live_inventory_lots to service_role;

create function public.live_ensure_exchange_warehouse(
  p_world uuid,
  p_actor uuid
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_id uuid;
begin
  perform 1 from public.live_worlds where id = p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id = p_world and user_id = p_actor) then
    return null;
  end if;

  select id into v_id from public.live_warehouses
    where world_id = p_world and custodian_id is null and warehouse_type = 'exchange';
  if found then return v_id; end if;

  insert into public.live_warehouses(
    world_id, custodian_id, name, warehouse_type, region, capacity, handling_fee
  ) values (
    p_world, null, 'World Exchange Custody', 'exchange', 'central', 200, 10
  )
  on conflict (world_id) where custodian_id is null and warehouse_type = 'exchange' do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id from public.live_warehouses
      where world_id = p_world and custodian_id is null and warehouse_type = 'exchange';
  end if;

  return v_id;
end $$;

create function public.live_register_warehouse(
  p_world uuid,
  p_actor uuid,
  p_name text,
  p_type text,
  p_region text,
  p_capacity integer,
  p_handling_fee integer
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_name text;
  v_cp jsonb;
  v_cold_count integer;
  v_depot_count integer;
  v_existing_cap integer;
  v_max_cap integer;
  v_id uuid;
begin
  perform 1 from public.live_worlds where id = p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id = p_world and user_id = p_actor) then
    return null;
  end if;

  v_name := btrim(coalesce(p_name, ''));
  if char_length(v_name) not between 1 and 80
     or p_type is null or p_type not in ('amber_repo', 'general', 'cold_chain')
     or p_region is null or p_region not in ('northwest', 'northeast', 'southwest', 'southeast', 'central')
     or p_capacity is null or p_capacity not between 1 and 200
     or p_handling_fee is null or p_handling_fee not between 0 and 500 then
    return null;
  end if;

  select checkpoint into v_cp from public.live_checkpoints where world_id = p_world and user_id = p_actor;
  if v_cp is null then return null; end if;

  select
    count(*) filter (where o->>'type' = 'live_cold_store'),
    count(*) filter (where o->>'type' = 'live_freight_depot')
  into v_cold_count, v_depot_count
  from jsonb_array_elements(coalesce(v_cp->'s'->'objects', '[]'::jsonb)) o;

  if v_cold_count + v_depot_count < 1 then return null; end if;

  v_max_cap := least(200, 24 * v_cold_count + 16 * v_depot_count);
  select coalesce(sum(capacity), 0) into v_existing_cap
    from public.live_warehouses
    where world_id = p_world and custodian_id = p_actor and active = true;

  if v_existing_cap + p_capacity > v_max_cap then return null; end if;

  insert into public.live_warehouses(
    world_id, custodian_id, name, warehouse_type, region, capacity, handling_fee
  ) values (
    p_world, p_actor, v_name, p_type, p_region, p_capacity, p_handling_fee
  ) returning id into v_id;

  return v_id;
end $$;

create function public.live_warehouse_deposit(
  p_world uuid,
  p_actor uuid,
  p_warehouse uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb,
  p_asset_kind text,
  p_sample_id bigint,
  p_quantity integer
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  wh public.live_warehouses%rowtype;
  v_qty integer;
  v_used integer;
  old_a jsonb;
  new_a jsonb;
  old_c jsonb;
  new_c jsonb;
  old_a_money numeric;
  new_a_money numeric;
  old_c_money numeric;
  new_c_money numeric;
  v_samples jsonb;
  v_metadata jsonb;
  old_comm numeric;
  new_comm numeric;
  v_credit_custodian boolean;
  v_lot_id uuid;
begin
  select * into w from public.live_worlds where id = p_world for update;
  if not found or w.revision <> p_revision then return null; end if;
  if not exists(select 1 from public.live_members where world_id = p_world and user_id = p_actor) then
    return null;
  end if;

  select * into wh from public.live_warehouses
    where id = p_warehouse and world_id = p_world and active = true
    for update;
  if not found then return null; end if;

  v_credit_custodian := (wh.custodian_id is not null and wh.custodian_id <> p_actor);
  if v_credit_custodian and not exists(select 1 from public.live_members where world_id = p_world and user_id = wh.custodian_id) then
    return null;
  end if;

  if p_asset_kind = 'amber' then
    if p_sample_id is null or p_sample_id <= 0 or (p_quantity is not null and p_quantity <> 1) then
      return null;
    end if;
    v_qty := 1;
  elsif p_asset_kind = 'lab_reagents' then
    if p_quantity is null or p_quantity < 1 or p_quantity > 1000 then
      return null;
    end if;
    v_qty := p_quantity;
  else
    return null;
  end if;

  select coalesce(sum(quantity), 0) into v_used
    from public.live_inventory_lots
    where warehouse_id = wh.id and status in ('stored', 'listed');
  if v_used + v_qty > wh.capacity then return null; end if;

  select checkpoint into old_a from public.live_checkpoints where world_id = p_world and user_id = p_actor;
  new_a := p_parks->p_actor::text;
  if old_a is null or new_a is null then return null; end if;

  if p_asset_kind = 'amber' then
    v_samples := public.live_extract_valid_amber(
      p_world, p_actor, old_a, new_a, array[p_sample_id]::bigint[], null, 1, true, true
    );
    if v_samples is null then return null; end if;
    v_metadata := v_samples->0->'cargo';
  else
    old_comm := coalesce((old_a->'s'->'liveCommodities'->>'lab_reagents')::numeric, 0);
    new_comm := coalesce((new_a->'s'->'liveCommodities'->>'lab_reagents')::numeric, 0);
    if old_comm::text in ('NaN', 'Infinity', '-Infinity')
       or new_comm::text in ('NaN', 'Infinity', '-Infinity')
       or floor(new_comm) <> new_comm
       or old_comm < v_qty
       or new_comm <> old_comm - v_qty then
      return null;
    end if;
    v_metadata := jsonb_build_object('commodity', 'lab_reagents');
  end if;

  old_a_money := (old_a->'s'->>'money')::numeric;
  new_a_money := (new_a->'s'->>'money')::numeric;
  if old_a_money is null or new_a_money is null
     or old_a_money::text in ('NaN', 'Infinity', '-Infinity')
     or new_a_money::text in ('NaN', 'Infinity', '-Infinity')
     or old_a_money < wh.handling_fee
     or abs(new_a_money - (old_a_money - wh.handling_fee)) > 0.000001 then
    return null;
  end if;

  if v_credit_custodian then
    select checkpoint into old_c from public.live_checkpoints where world_id = p_world and user_id = wh.custodian_id;
    new_c := p_parks->wh.custodian_id::text;
    if old_c is null or new_c is null then return null; end if;
    old_c_money := (old_c->'s'->>'money')::numeric;
    new_c_money := (new_c->'s'->>'money')::numeric;
    if old_c_money is null or new_c_money is null
       or old_c_money::text in ('NaN', 'Infinity', '-Infinity')
       or new_c_money::text in ('NaN', 'Infinity', '-Infinity')
       or abs(new_c_money - (old_c_money + wh.handling_fee)) > 0.000001 then
      return null;
    end if;
  end if;

  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;

  insert into public.live_inventory_lots(
    world_id, warehouse_id, owner_id, asset_kind, quantity, metadata, status
  ) values (
    p_world, wh.id, p_actor, p_asset_kind, v_qty, v_metadata, 'stored'
  ) returning id into v_lot_id;

  insert into public.live_economic_events(
    world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
  ) values (
    p_world, 'warehouse_deposit', p_actor, wh.custodian_id, 'warehouse_lot', v_lot_id, p_asset_kind, v_qty, 0, 'transfer'
  );

  if wh.handling_fee > 0 then
    if v_credit_custodian then
      insert into public.live_economic_events(
        world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
      ) values (
        p_world, 'warehouse_handling_fee', p_actor, wh.custodian_id, 'warehouse_lot', v_lot_id, p_asset_kind, v_qty, wh.handling_fee, 'transfer'
      );
    else
      insert into public.live_economic_events(
        world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
      ) values (
        p_world, 'warehouse_handling_fee', p_actor, null, 'warehouse_lot', v_lot_id, p_asset_kind, v_qty, wh.handling_fee, 'sink'
      );
    end if;
  end if;

  return v_lot_id;
end $$;

create function public.live_warehouse_list_lot(
  p_world uuid,
  p_owner uuid,
  p_lot uuid,
  p_asking_unit_price integer
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  lot public.live_inventory_lots%rowtype;
begin
  perform 1 from public.live_worlds where id = p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id = p_world and user_id = p_owner) then
    return false;
  end if;

  select * into lot from public.live_inventory_lots
    where id = p_lot and world_id = p_world and owner_id = p_owner and status in ('stored', 'listed')
    for update;
  if not found then return false; end if;

  if p_asking_unit_price is null then
    update public.live_inventory_lots
      set status = 'stored', asking_unit_price = null, updated_at = now()
      where id = lot.id;
    return true;
  end if;

  if p_asking_unit_price not between 1 and 100000 then return false; end if;

  update public.live_inventory_lots
    set status = 'listed', asking_unit_price = p_asking_unit_price, updated_at = now()
    where id = lot.id;

  return true;
end $$;

create function public.live_warehouse_buy_lot(
  p_world uuid,
  p_buyer uuid,
  p_lot uuid,
  p_quantity integer,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  lot public.live_inventory_lots%rowtype;
  v_subtotal integer;
  v_commercial_fee integer;
  v_total_buyer integer;
  old_b jsonb;
  new_b jsonb;
  old_s jsonb;
  new_s jsonb;
  old_b_money numeric;
  new_b_money numeric;
  old_s_money numeric;
  new_s_money numeric;
  v_buyer_lot_id uuid;
begin
  select * into w from public.live_worlds where id = p_world for update;
  if not found or w.revision <> p_revision then return null; end if;
  if not exists(select 1 from public.live_members where world_id = p_world and user_id = p_buyer) then
    return null;
  end if;

  select * into lot from public.live_inventory_lots
    where id = p_lot and world_id = p_world and status = 'listed' and asking_unit_price is not null
    for update;
  if not found or lot.owner_id = p_buyer then return null; end if;
  if not exists(select 1 from public.live_members where world_id = p_world and user_id = lot.owner_id) then
    return null;
  end if;

  if p_quantity is null or p_quantity < 1 or p_quantity > lot.quantity then return null; end if;
  if lot.asset_kind = 'amber' and p_quantity <> 1 then return null; end if;

  v_subtotal := p_quantity * lot.asking_unit_price;
  v_commercial_fee := ((v_subtotal * 2 + 50) / 100);
  v_total_buyer := v_subtotal + v_commercial_fee;

  select checkpoint into old_b from public.live_checkpoints where world_id = p_world and user_id = p_buyer;
  select checkpoint into old_s from public.live_checkpoints where world_id = p_world and user_id = lot.owner_id;
  new_b := p_parks->p_buyer::text;
  new_s := p_parks->lot.owner_id::text;
  if old_b is null or new_b is null or old_s is null or new_s is null then return null; end if;

  old_b_money := (old_b->'s'->>'money')::numeric;
  new_b_money := (new_b->'s'->>'money')::numeric;
  old_s_money := (old_s->'s'->>'money')::numeric;
  new_s_money := (new_s->'s'->>'money')::numeric;
  if old_b_money is null or new_b_money is null or old_s_money is null or new_s_money is null
     or old_b_money::text in ('NaN', 'Infinity', '-Infinity')
     or new_b_money::text in ('NaN', 'Infinity', '-Infinity')
     or old_s_money::text in ('NaN', 'Infinity', '-Infinity')
     or new_s_money::text in ('NaN', 'Infinity', '-Infinity')
     or old_b_money < v_total_buyer
     or abs(new_b_money - (old_b_money - v_total_buyer)) > 0.000001
     or abs(new_s_money - (old_s_money + v_subtotal)) > 0.000001 then
    return null;
  end if;

  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;

  if p_quantity < lot.quantity then
    update public.live_inventory_lots
      set quantity = lot.quantity - p_quantity, updated_at = now()
      where id = lot.id;
    insert into public.live_inventory_lots(
      world_id, warehouse_id, owner_id, asset_kind, quantity, metadata, status, asking_unit_price
    ) values (
      p_world, lot.warehouse_id, p_buyer, lot.asset_kind, p_quantity, lot.metadata, 'stored', null
    ) returning id into v_buyer_lot_id;
  else
    update public.live_inventory_lots
      set owner_id = p_buyer, status = 'stored', asking_unit_price = null, updated_at = now()
      where id = lot.id;
    v_buyer_lot_id := lot.id;
  end if;

  insert into public.live_economic_events(
    world_id, event_type, actor_id, counterparty_id, source_kind, source_id,
    asset_kind, quantity, unit_price, amount, flow_type
  ) values
    (p_world, 'warehouse_trade', p_buyer, lot.owner_id, 'warehouse_lot', v_buyer_lot_id,
     lot.asset_kind, p_quantity, lot.asking_unit_price, v_subtotal, 'transfer'),
    (p_world, 'commercial_fee', p_buyer, null, 'warehouse_lot', v_buyer_lot_id,
     lot.asset_kind, p_quantity, null, v_commercial_fee, 'sink');

  return v_buyer_lot_id;
end $$;

-- 3. Batch E — Competitive Carrier Services Table + Helpers + RPCs.
create table public.live_carrier_services (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  carrier_id uuid not null,
  asset_kind text not null check (asset_kind in ('amber', 'egg', 'dinosaur', 'commodity')),
  speed_tier text not null default 'standard' check (speed_tier in ('standard', 'express')),
  base_charge integer not null check (base_charge between 1 and 5000),
  rate_per_100km integer not null check (rate_per_100km between 0 and 2000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (world_id, carrier_id, asset_kind, speed_tier)
);
create index live_carrier_services_world_idx
  on public.live_carrier_services(world_id, asset_kind, active);
alter table public.live_carrier_services enable row level security;
revoke all on public.live_carrier_services from public, anon, authenticated;
grant select, insert, update on public.live_carrier_services to service_role;

alter table public.live_shipments
  add constraint live_shipments_carrier_service_fkey
    foreign key (carrier_service_id) references public.live_carrier_services(id) on delete set null;

create function public.live_carrier_quote_fee(
  p_base_charge integer,
  p_rate_per_100km integer,
  p_km integer
)
returns integer language sql immutable strict set search_path = '' as $$
  select p_base_charge + ((p_rate_per_100km * p_km + 99) / 100);
$$;

create function public.live_carrier_transit_mins(
  p_km integer,
  p_speed_tier text
)
returns integer language sql immutable strict set search_path = '' as $$
  select case when p_speed_tier = 'express'
    then 1 + (p_km + 179) / 180
    else 2 + (p_km + 99) / 100
  end;
$$;

create function public.live_carrier_operating_cost(
  p_asset_kind text,
  p_km integer,
  p_speed_tier text
)
returns integer language plpgsql immutable strict set search_path = '' as $$
declare
  v_base integer;
  v_dist_rate integer;
  v_raw integer;
begin
  v_base := case p_asset_kind
    when 'amber' then 6
    when 'commodity' then 8
    when 'egg' then 14
    when 'dinosaur' then 24
    else null
  end;
  if v_base is null or p_km < 0 or p_speed_tier not in ('standard', 'express') then
    return null;
  end if;
  v_dist_rate := case p_asset_kind
    when 'dinosaur' then 4
    when 'egg' then 3
    else 2
  end;
  v_raw := v_base + ((p_km + 79) / 80) * v_dist_rate;
  return case when p_speed_tier = 'express'
    then v_raw + ((v_raw * 4 + 9) / 10)
    else v_raw
  end;
end $$;

create function public.live_upsert_carrier_service(
  p_world uuid,
  p_carrier uuid,
  p_asset_kind text,
  p_speed_tier text,
  p_base_charge integer,
  p_rate_per_100km integer,
  p_active boolean
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_cp jsonb;
  v_depot_count integer;
  v_cold_count integer;
  v_term_count integer;
  v_vehicles integer;
  v_id uuid;
begin
  perform 1 from public.live_worlds where id = p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id = p_world and user_id = p_carrier) then
    return null;
  end if;

  if p_asset_kind is null or p_asset_kind not in ('amber', 'egg', 'dinosaur', 'commodity')
     or p_speed_tier is null or p_speed_tier not in ('standard', 'express')
     or p_base_charge is null or p_base_charge not between 1 and 5000
     or p_rate_per_100km is null or p_rate_per_100km not between 0 and 2000
     or p_active is null then
    return null;
  end if;

  if p_active then
    select checkpoint into v_cp from public.live_checkpoints where world_id = p_world and user_id = p_carrier;
    if v_cp is null then return null; end if;

    select
      count(*) filter (where o->>'type' = 'live_freight_depot'),
      count(*) filter (where o->>'type' = 'live_cold_store'),
      count(*) filter (where o->>'type' = 'live_livestock_terminal')
    into v_depot_count, v_cold_count, v_term_count
    from jsonb_array_elements(coalesce(v_cp->'s'->'objects', '[]'::jsonb)) o;

    v_vehicles := coalesce((v_cp->'s'->'liveIndustry'->>'fleet')::integer, 0);
    if v_depot_count < 1 or v_vehicles < 1 then return null; end if;
    if p_asset_kind = 'egg' and v_cold_count < 1 then return null; end if;
    if p_asset_kind = 'dinosaur' and v_term_count < 1 then return null; end if;
  end if;

  insert into public.live_carrier_services(
    world_id, carrier_id, asset_kind, speed_tier, base_charge, rate_per_100km, active
  ) values (
    p_world, p_carrier, p_asset_kind, p_speed_tier, p_base_charge, p_rate_per_100km, p_active
  )
  on conflict (world_id, carrier_id, asset_kind, speed_tier) do update
    set base_charge = excluded.base_charge,
        rate_per_100km = excluded.rate_per_100km,
        active = excluded.active,
        updated_at = now()
  returning id into v_id;

  return v_id;
end $$;

create function public.live_book_carrier_service(
  p_world uuid,
  p_actor uuid,
  p_shipment uuid,
  p_service uuid,
  p_revision bigint,
  p_ticks bigint,
  p_capacity integer,
  p_quoted_fee integer,
  p_operating_cost integer,
  p_parks jsonb
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  sh public.live_shipments%rowtype;
  svc public.live_carrier_services%rowtype;
  old_c jsonb;
  new_c jsonb;
  old_b jsonb;
  new_b jsonb;
  c_balance numeric;
  new_c_money numeric;
  c_today numeric;
  old_b_money numeric;
  new_b_money numeric;
  b_today numeric;
  depot_count integer;
  vehicles integer;
  active_count integer;
  v_expected_fee integer;
  v_expected_cost integer;
  v_fee_delta integer;
  v_transit_mins integer;
  v_arrives_at timestamptz;
begin
  perform 1 from public.live_worlds where id = p_world and revision = p_revision for update;
  if not found or not exists(select 1 from public.live_members where world_id = p_world and user_id = p_actor) then
    return false;
  end if;

  select * into sh from public.live_shipments
    where id = p_shipment and world_id = p_world and carrier_id is null
      and arrives_at > now() and collected_at is null
    for update;
  if not found then return false; end if;

  select * into svc from public.live_carrier_services
    where id = p_service and world_id = p_world and active = true and asset_kind = sh.kind
    for update;
  if not found then return false; end if;

  if p_actor <> sh.buyer_id and p_actor <> svc.carrier_id then return false; end if;
  if svc.carrier_id = sh.buyer_id or svc.carrier_id = sh.seller_id then return false; end if;
  if not exists(select 1 from public.live_members where world_id = p_world and user_id = svc.carrier_id) then
    return false;
  end if;

  v_expected_fee := public.live_carrier_quote_fee(svc.base_charge, svc.rate_per_100km, sh.km);
  v_expected_cost := public.live_carrier_operating_cost(sh.kind, sh.km, svc.speed_tier);
  if p_quoted_fee is distinct from v_expected_fee
     or v_expected_cost is null
     or p_operating_cost is distinct from v_expected_cost then
    return false;
  end if;

  select checkpoint into old_c from public.live_checkpoints where world_id = p_world and user_id = svc.carrier_id;
  new_c := p_parks->svc.carrier_id::text;
  if old_c is null or new_c is null then return false; end if;

  select count(*) into depot_count
    from jsonb_array_elements(coalesce(old_c->'s'->'objects', '[]'::jsonb)) o
    where o->>'type' = 'live_freight_depot';
  vehicles := coalesce((old_c->'s'->'liveIndustry'->>'fleet')::integer, 0);
  if p_capacity is null or p_capacity not between 1 and 20
     or p_capacity > least(20, vehicles, 2 * depot_count) then
    return false;
  end if;
  if sh.kind = 'egg' and not exists(
    select 1 from jsonb_array_elements(coalesce(old_c->'s'->'objects', '[]'::jsonb)) o
    where o->>'type' = 'live_cold_store'
  ) then
    return false;
  end if;
  if sh.kind = 'dinosaur' and not exists(
    select 1 from jsonb_array_elements(coalesce(old_c->'s'->'objects', '[]'::jsonb)) o
    where o->>'type' = 'live_livestock_terminal'
  ) then
    return false;
  end if;

  select count(*) into active_count from public.live_shipments
    where world_id = p_world and carrier_id = svc.carrier_id and arrives_at > now();
  if active_count >= p_capacity then return false; end if;

  c_balance := (old_c->'s'->>'money')::numeric;
  new_c_money := (new_c->'s'->>'money')::numeric;
  if c_balance is null or new_c_money is null
     or c_balance::text in ('NaN', 'Infinity', '-Infinity')
     or new_c_money::text in ('NaN', 'Infinity', '-Infinity')
     or c_balance < p_operating_cost then
    return false;
  end if;

  if new_c is not distinct from old_c then
    p_parks := jsonb_set(p_parks, array[svc.carrier_id::text, 's', 'money'], to_jsonb(c_balance - p_operating_cost), false);
    if jsonb_typeof(old_c->'s'->'finance'->'today') = 'object' then
      c_today := coalesce((old_c->'s'->'finance'->'today'->>'other')::numeric, 0);
      p_parks := jsonb_set(p_parks, array[svc.carrier_id::text, 's', 'finance', 'today', 'other'], to_jsonb(c_today - p_operating_cost), false);
    end if;
  elsif abs(new_c_money - (c_balance - p_operating_cost)) > 0.000001 then
    return false;
  end if;

  v_fee_delta := greatest(0, p_quoted_fee - sh.fee);
  if v_fee_delta > 0 then
    if p_actor <> sh.buyer_id then return false; end if;
    select checkpoint into old_b from public.live_checkpoints where world_id = p_world and user_id = sh.buyer_id;
    new_b := p_parks->sh.buyer_id::text;
    if old_b is null or new_b is null then return false; end if;
    old_b_money := (old_b->'s'->>'money')::numeric;
    new_b_money := (new_b->'s'->>'money')::numeric;
    if old_b_money is null or new_b_money is null
       or old_b_money::text in ('NaN', 'Infinity', '-Infinity')
       or new_b_money::text in ('NaN', 'Infinity', '-Infinity')
       or old_b_money < v_fee_delta then
      return false;
    end if;

    if new_b is not distinct from old_b then
      p_parks := jsonb_set(p_parks, array[sh.buyer_id::text, 's', 'money'], to_jsonb(old_b_money - v_fee_delta), false);
      if jsonb_typeof(old_b->'s'->'finance'->'today') = 'object' then
        b_today := coalesce((old_b->'s'->'finance'->'today'->>'other')::numeric, 0);
        p_parks := jsonb_set(p_parks, array[sh.buyer_id::text, 's', 'finance', 'today', 'other'], to_jsonb(b_today - v_fee_delta), false);
      end if;
    elsif abs(new_b_money - (old_b_money - v_fee_delta)) > 0.000001 then
      return false;
    end if;
  end if;

  v_transit_mins := public.live_carrier_transit_mins(sh.km, svc.speed_tier);
  v_arrives_at := least(
    sh.arrives_at,
    greatest(now() + interval '1 second', sh.dispatched_at + make_interval(mins => v_transit_mins))
  );
  if v_arrives_at <= sh.dispatched_at then
    v_arrives_at := sh.dispatched_at + interval '1 second';
  end if;

  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return false; end if;

  update public.live_shipments
    set carrier_id = svc.carrier_id,
        carrier_service_id = svc.id,
        carrier_payout = p_quoted_fee,
        carrier_speed_tier = svc.speed_tier,
        fee = greatest(fee, p_quoted_fee),
        arrives_at = v_arrives_at
    where id = sh.id;

  insert into public.live_economic_events(
    world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
  ) values (
    p_world, 'carrier_operating_cost', svc.carrier_id, 'shipment', sh.id,
    sh.kind, coalesce((sh.cargo->>'quantity')::integer, 1), p_operating_cost, 'sink'
  );

  if v_fee_delta > 0 then
    insert into public.live_economic_events(
      world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
    ) values (
      p_world, 'express_freight_upgrade', sh.buyer_id, 'shipment', sh.id,
      sh.kind, coalesce((sh.cargo->>'quantity')::integer, 1), v_fee_delta, 'sink'
    );
  end if;

  return true;
end $$;

create function public.live_warehouse_withdraw(
  p_world uuid,
  p_owner uuid,
  p_lot uuid,
  p_quantity integer,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb,
  p_freight_fee integer,
  p_km integer,
  p_carrier_service uuid default null,
  p_carrier_cost integer default null
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  lot public.live_inventory_lots%rowtype;
  wh public.live_warehouses%rowtype;
  svc public.live_carrier_services%rowtype;
  v_sh_kind text;
  v_cargo jsonb;
  v_owner_cost integer;
  v_credit_custodian boolean;
  old_o jsonb;
  new_o jsonb;
  old_cust jsonb;
  new_cust jsonb;
  old_c jsonb;
  new_c jsonb;
  old_o_money numeric;
  new_o_money numeric;
  old_cust_money numeric;
  new_cust_money numeric;
  c_balance numeric;
  new_c_money numeric;
  c_today numeric;
  depot_count integer;
  vehicles integer;
  v_carrier_cap integer;
  active_count integer;
  v_expected_fee integer;
  v_expected_cost integer;
  v_carrier_id uuid := null;
  v_carrier_payout integer := null;
  v_speed_tier text := 'standard';
  v_transit_mins integer;
  v_arrives_at timestamptz;
  v_sh_id uuid;
begin
  select * into w from public.live_worlds where id = p_world for update;
  if not found or w.revision <> p_revision then return null; end if;
  if not exists(select 1 from public.live_members where world_id = p_world and user_id = p_owner) then
    return null;
  end if;

  select * into lot from public.live_inventory_lots
    where id = p_lot and world_id = p_world and owner_id = p_owner and status = 'stored'
    for update;
  if not found then return null; end if;

  select * into wh from public.live_warehouses
    where id = lot.warehouse_id and world_id = p_world
    for update;
  if not found then return null; end if;

  if p_quantity is null or p_quantity < 1 or p_quantity > lot.quantity then return null; end if;
  if lot.asset_kind = 'amber' and p_quantity <> 1 then return null; end if;
  if p_freight_fee is null or p_freight_fee not between 1 and 100000
     or p_km is null or p_km not between 1 and 2000 then
    return null;
  end if;

  if lot.asset_kind = 'amber' then
    v_sh_kind := 'amber';
    v_cargo := lot.metadata;
  else
    v_sh_kind := 'commodity';
    v_cargo := jsonb_build_object('commodity', 'lab_reagents', 'quantity', p_quantity);
  end if;

  v_credit_custodian := (
    wh.custodian_id is not null
    and wh.custodian_id <> p_owner
    and exists(select 1 from public.live_members where world_id = p_world and user_id = wh.custodian_id)
  );
  v_owner_cost := wh.handling_fee + p_freight_fee;

  select checkpoint into old_o from public.live_checkpoints where world_id = p_world and user_id = p_owner;
  new_o := p_parks->p_owner::text;
  if old_o is null or new_o is null then return null; end if;

  old_o_money := (old_o->'s'->>'money')::numeric;
  new_o_money := (new_o->'s'->>'money')::numeric;
  if old_o_money is null or new_o_money is null
     or old_o_money::text in ('NaN', 'Infinity', '-Infinity')
     or new_o_money::text in ('NaN', 'Infinity', '-Infinity')
     or old_o_money < v_owner_cost
     or abs(new_o_money - (old_o_money - v_owner_cost)) > 0.000001 then
    return null;
  end if;

  if v_credit_custodian then
    select checkpoint into old_cust from public.live_checkpoints where world_id = p_world and user_id = wh.custodian_id;
    new_cust := p_parks->wh.custodian_id::text;
    if old_cust is null or new_cust is null then return null; end if;
    old_cust_money := (old_cust->'s'->>'money')::numeric;
    new_cust_money := (new_cust->'s'->>'money')::numeric;
    if old_cust_money is null or new_cust_money is null
       or old_cust_money::text in ('NaN', 'Infinity', '-Infinity')
       or new_cust_money::text in ('NaN', 'Infinity', '-Infinity')
       or abs(new_cust_money - (old_cust_money + wh.handling_fee)) > 0.000001 then
      return null;
    end if;
  end if;

  v_transit_mins := public.live_carrier_transit_mins(p_km, 'standard');

  if p_carrier_service is not null then
    select * into svc from public.live_carrier_services
      where id = p_carrier_service and world_id = p_world and active = true and asset_kind = v_sh_kind
      for update;
    if not found then return null; end if;
    if svc.carrier_id = p_owner or (wh.custodian_id is not null and svc.carrier_id = wh.custodian_id) then
      return null;
    end if;
    if not exists(select 1 from public.live_members where world_id = p_world and user_id = svc.carrier_id) then
      return null;
    end if;

    v_expected_fee := public.live_carrier_quote_fee(svc.base_charge, svc.rate_per_100km, p_km);
    v_expected_cost := public.live_carrier_operating_cost(v_sh_kind, p_km, svc.speed_tier);
    if p_freight_fee is distinct from v_expected_fee
       or v_expected_cost is null
       or p_carrier_cost is distinct from v_expected_cost then
      return null;
    end if;

    select checkpoint into old_c from public.live_checkpoints where world_id = p_world and user_id = svc.carrier_id;
    new_c := p_parks->svc.carrier_id::text;
    if old_c is null or new_c is null then return null; end if;

    select count(*) into depot_count
      from jsonb_array_elements(coalesce(old_c->'s'->'objects', '[]'::jsonb)) o
      where o->>'type' = 'live_freight_depot';
    vehicles := coalesce((old_c->'s'->'liveIndustry'->>'fleet')::integer, 0);
    v_carrier_cap := least(20, vehicles, 2 * depot_count);
    if v_carrier_cap < 1 then return null; end if;

    select count(*) into active_count from public.live_shipments
      where world_id = p_world and carrier_id = svc.carrier_id and arrives_at > now();
    if active_count >= v_carrier_cap then return null; end if;

    c_balance := (old_c->'s'->>'money')::numeric;
    new_c_money := (new_c->'s'->>'money')::numeric;
    if c_balance is null or new_c_money is null
       or c_balance::text in ('NaN', 'Infinity', '-Infinity')
       or new_c_money::text in ('NaN', 'Infinity', '-Infinity')
       or c_balance < p_carrier_cost then
      return null;
    end if;

    if new_c is not distinct from old_c then
      p_parks := jsonb_set(p_parks, array[svc.carrier_id::text, 's', 'money'], to_jsonb(c_balance - p_carrier_cost), false);
      if jsonb_typeof(old_c->'s'->'finance'->'today') = 'object' then
        c_today := coalesce((old_c->'s'->'finance'->'today'->>'other')::numeric, 0);
        p_parks := jsonb_set(p_parks, array[svc.carrier_id::text, 's', 'finance', 'today', 'other'], to_jsonb(c_today - p_carrier_cost), false);
      end if;
    elsif abs(new_c_money - (c_balance - p_carrier_cost)) > 0.000001 then
      return null;
    end if;

    v_carrier_id := svc.carrier_id;
    v_carrier_payout := p_freight_fee;
    v_speed_tier := svc.speed_tier;
    v_transit_mins := public.live_carrier_transit_mins(p_km, svc.speed_tier);
  else
    v_expected_fee := case when v_sh_kind = 'amber'
      then 15 + (p_km + 19) / 20
      else 25 + (p_km + 14) / 15
    end;
    if p_freight_fee is distinct from v_expected_fee then
      return null;
    end if;
  end if;

  v_arrives_at := now() + make_interval(mins => v_transit_mins);

  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;

  if p_quantity < lot.quantity then
    update public.live_inventory_lots
      set quantity = lot.quantity - p_quantity, updated_at = now()
      where id = lot.id;
  else
    update public.live_inventory_lots
      set status = 'withdrawn', updated_at = now()
      where id = lot.id;
  end if;

  insert into public.live_shipments(
    world_id, seller_id, buyer_id, kind, cargo, price, fee, km, arrives_at,
    source_kind, source_id, carrier_id, carrier_service_id, carrier_payout, carrier_speed_tier
  ) values (
    p_world, coalesce(wh.custodian_id, p_owner), p_owner, v_sh_kind, v_cargo, 0, p_freight_fee, p_km, v_arrives_at,
    'warehouse_withdrawal', lot.id, v_carrier_id, p_carrier_service, v_carrier_payout, v_speed_tier
  ) returning id into v_sh_id;

  insert into public.live_economic_events(
    world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
  ) values
    (p_world, 'warehouse_withdrawal', p_owner, wh.custodian_id, 'warehouse_lot', lot.id, lot.asset_kind, p_quantity, 0, 'transfer'),
    (p_world, 'freight_fee', p_owner, null, 'warehouse_withdrawal', v_sh_id, v_sh_kind, p_quantity, p_freight_fee, 'sink');

  if wh.handling_fee > 0 then
    if v_credit_custodian then
      insert into public.live_economic_events(
        world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
      ) values (
        p_world, 'warehouse_handling_fee', p_owner, wh.custodian_id, 'warehouse_lot', lot.id, lot.asset_kind, p_quantity, wh.handling_fee, 'transfer'
      );
    else
      insert into public.live_economic_events(
        world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
      ) values (
        p_world, 'warehouse_handling_fee', p_owner, null, 'warehouse_lot', lot.id, lot.asset_kind, p_quantity, wh.handling_fee, 'sink'
      );
    end if;
  end if;

  if p_carrier_service is not null then
    insert into public.live_economic_events(
      world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
    ) values (
      p_world, 'carrier_operating_cost', v_carrier_id, 'shipment', v_sh_id, v_sh_kind, p_quantity, p_carrier_cost, 'sink'
    );
  end if;

  return v_sh_id;
end $$;

-- 4. Batch F — Industrial Production Jobs Table + RPCs.
create table public.live_production_jobs (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  owner_id uuid not null,
  recipe_id text not null check (recipe_id in ('lab_reagents')),
  facility_object_id bigint not null check (facility_object_id > 0),
  input_cost integer not null check (input_cost >= 1),
  output_commodity text not null check (output_commodity in ('lab_reagents')),
  output_quantity integer not null check (output_quantity between 1 and 50),
  status text not null default 'running' check (status in ('running', 'completed', 'cancelled')),
  started_at timestamptz not null default now(),
  completes_at timestamptz not null,
  completed_at timestamptz,
  idempotency_key text
);
create unique index live_production_jobs_idemp_uniq
  on public.live_production_jobs(world_id, owner_id, idempotency_key)
  where idempotency_key is not null;
create unique index live_production_jobs_facility_running_uniq
  on public.live_production_jobs(world_id, owner_id, facility_object_id)
  where status = 'running';
create index live_production_jobs_world_idx
  on public.live_production_jobs(world_id, owner_id, status, completes_at);
alter table public.live_production_jobs enable row level security;
revoke all on public.live_production_jobs from public, anon, authenticated;
grant select, insert, update on public.live_production_jobs to service_role;

create function public.live_start_production_job(
  p_world uuid,
  p_owner uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb,
  p_recipe_id text,
  p_facility_object_id bigint,
  p_input_cost integer,
  p_output_quantity integer,
  p_duration_minutes integer,
  p_idempotency_key text default null
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  v_existing uuid;
  old_o jsonb;
  new_o jsonb;
  v_facility jsonb;
  v_specialized boolean;
  v_expected_cost integer;
  v_expected_qty integer;
  old_money numeric;
  new_money numeric;
  v_job_id uuid;
begin
  select * into w from public.live_worlds where id = p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id = p_world and user_id = p_owner) then
    return null;
  end if;

  if p_idempotency_key is not null then
    select id into v_existing from public.live_production_jobs
      where world_id = p_world and owner_id = p_owner and idempotency_key = p_idempotency_key;
    if found then return v_existing; end if;
  end if;

  if w.revision <> p_revision then return null; end if;

  if p_recipe_id is null or p_recipe_id <> 'lab_reagents'
     or p_facility_object_id is null or p_facility_object_id <= 0
     or p_input_cost is null or p_input_cost < 1 or p_input_cost > 1000000
     or p_output_quantity is null or p_output_quantity not between 1 and 50
     or p_duration_minutes is null or p_duration_minutes not between 1 and 1440 then
    return null;
  end if;

  select checkpoint into old_o from public.live_checkpoints where world_id = p_world and user_id = p_owner;
  new_o := p_parks->p_owner::text;
  if old_o is null or new_o is null then return null; end if;

  select o into v_facility
    from jsonb_array_elements(coalesce(old_o->'s'->'objects', '[]'::jsonb)) o
    where o->>'id' = p_facility_object_id::text
      and o->>'type' in ('research_lab', 'live_cold_store')
    limit 1;
  if v_facility is null then
    return null;
  end if;

  if v_facility->>'type' = 'research_lab'
     and coalesce((old_o->'s'->'research'->>'labOffline')::numeric, 0) > 0 then
    return null;
  end if;

  v_specialized := (v_facility->>'type' = 'live_cold_store')
    or (jsonb_typeof(v_facility->'liveCommercial') = 'boolean' and (v_facility->>'liveCommercial')::boolean);

  if v_specialized then
    case w.collaboration_preset
      when 'independent' then
        v_expected_cost := 133;
        v_expected_qty := 5;
      when 'cooperative' then
        v_expected_cost := 119;
        v_expected_qty := 6;
      when 'industrial' then
        v_expected_cost := 105;
        v_expected_qty := 7;
      else
        return null;
    end case;
  else
    v_expected_cost := 140;
    v_expected_qty := 4;
  end if;

  if p_input_cost is distinct from v_expected_cost
     or p_output_quantity is distinct from v_expected_qty
     or p_duration_minutes is distinct from 5 then
    return null;
  end if;

  if exists (
    select 1 from public.live_production_jobs
    where world_id = p_world and owner_id = p_owner
      and facility_object_id = p_facility_object_id and status = 'running'
  ) then
    return null;
  end if;

  old_money := (old_o->'s'->>'money')::numeric;
  new_money := (new_o->'s'->>'money')::numeric;
  if old_money is null or new_money is null
     or old_money::text in ('NaN', 'Infinity', '-Infinity')
     or new_money::text in ('NaN', 'Infinity', '-Infinity')
     or old_money < p_input_cost
     or abs(new_money - (old_money - p_input_cost)) > 0.000001 then
    return null;
  end if;

  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;

  insert into public.live_production_jobs(
    world_id, owner_id, recipe_id, facility_object_id, input_cost,
    output_commodity, output_quantity, status, completes_at, idempotency_key
  ) values (
    p_world, p_owner, p_recipe_id, p_facility_object_id, p_input_cost,
    p_recipe_id, p_output_quantity, 'running', now() + make_interval(mins => p_duration_minutes), p_idempotency_key
  ) returning id into v_job_id;

  insert into public.live_economic_events(
    world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
  ) values (
    p_world, 'production_input_cost', p_owner, 'production_job', v_job_id,
    p_recipe_id, p_output_quantity, p_input_cost, 'sink'
  );

  return v_job_id;
end $$;

create function public.live_collect_production_job(
  p_world uuid,
  p_owner uuid,
  p_job uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  job public.live_production_jobs%rowtype;
  old_o jsonb;
  new_o jsonb;
  old_money numeric;
  new_money numeric;
  old_comm numeric;
  new_comm numeric;
begin
  perform 1 from public.live_worlds where id = p_world and revision = p_revision for update;
  if not found or not exists(select 1 from public.live_members where world_id = p_world and user_id = p_owner) then
    return false;
  end if;

  select * into job from public.live_production_jobs
    where id = p_job and world_id = p_world and owner_id = p_owner
      and status = 'running' and completes_at <= now()
    for update;
  if not found then return false; end if;

  select checkpoint into old_o from public.live_checkpoints where world_id = p_world and user_id = p_owner;
  new_o := p_parks->p_owner::text;
  if old_o is null or new_o is null then return false; end if;

  old_money := (old_o->'s'->>'money')::numeric;
  new_money := (new_o->'s'->>'money')::numeric;
  if old_money is null or new_money is null
     or old_money::text in ('NaN', 'Infinity', '-Infinity')
     or new_money::text in ('NaN', 'Infinity', '-Infinity')
     or abs(new_money - old_money) > 0.000001 then
    return false;
  end if;

  old_comm := coalesce((old_o->'s'->'liveCommodities'->>job.output_commodity)::numeric, 0);
  new_comm := (new_o->'s'->'liveCommodities'->>job.output_commodity)::numeric;
  if new_comm is null
     or old_comm::text in ('NaN', 'Infinity', '-Infinity')
     or new_comm::text in ('NaN', 'Infinity', '-Infinity')
     or floor(new_comm) <> new_comm
     or new_comm <> old_comm + job.output_quantity then
    return false;
  end if;

  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return false; end if;

  update public.live_production_jobs
    set status = 'completed', completed_at = now()
    where id = job.id;

  insert into public.live_economic_events(
    world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
  ) values (
    p_world, 'production_output', p_owner, 'production_job', job.id,
    job.output_commodity, job.output_quantity, 0, 'transfer'
  );

  return true;
end $$;

-- 5. Update live_load_world to expose collaboration_preset.
create or replace function public.live_load_world(p_world uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', w.id, 'name', w.name, 'ticks', w.ticks, 'revision', w.revision,
    'collaboration_preset', w.collaboration_preset,
    'economic_now', statement_timestamp(),
    'next_contract_deadline', (select min(c.deadline_at) from public.live_research_contracts c where c.world_id=w.id and c.status in ('open','claimed')),
    'next_loan_deadline',(select min(l.deadline_at) from public.live_loans l where l.world_id=w.id and l.status in ('offered','active')),
    'next_economy_deadline', (
      select min(d) from (
        select po.expires_at as d from public.live_purchase_orders po where po.world_id=w.id and po.status='open'
        union all
        select pr.expires_at as d from public.live_commercial_proposals pr where pr.world_id=w.id and pr.status='open'
        union all
        select ob.grace_until as d from public.live_supply_obligations ob where ob.world_id=w.id and ob.status in ('funding_required','funded')
      ) deadlines
    ),
    'commercial', coalesce((select jsonb_object_agg(m.user_id::text,jsonb_build_object(
      'delivered', (select count(*) from public.live_research_contracts c where c.world_id=w.id and c.provider_id=m.user_id and c.status='delivered'),
      'defaults', (select count(*) from public.live_research_contracts c where c.world_id=w.id and c.provider_id=m.user_id and c.status='defaulted'),
      'loanDebt',(select coalesce(sum(l.principal+l.interest-l.repaid),0) from public.live_loans l where l.world_id=w.id and l.borrower_id=m.user_id and l.status='defaulted'),
      'loanDefaults',(select count(*) from public.live_loans l where l.world_id=w.id and l.borrower_id=m.user_id and l.defaulted_at is not null),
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

-- 6. Function permissions (service_role only).
revoke all on function
  public.live_load_world(uuid),
  public.live_dispatch_shipment(uuid, uuid, uuid, bigint, bigint, jsonb, jsonb, integer),
  public.live_take_industrial_carriage(uuid, uuid, uuid, bigint, bigint, integer, integer, jsonb),
  public.live_collect_shipment(uuid, uuid, uuid, bigint, bigint, jsonb, bigint),
  public.live_pay_carriage(uuid, uuid, uuid, bigint, bigint, jsonb),
  public.live_ensure_exchange_warehouse(uuid, uuid),
  public.live_register_warehouse(uuid, uuid, text, text, text, integer, integer),
  public.live_warehouse_deposit(uuid, uuid, uuid, bigint, bigint, jsonb, text, bigint, integer),
  public.live_warehouse_list_lot(uuid, uuid, uuid, integer),
  public.live_warehouse_buy_lot(uuid, uuid, uuid, integer, bigint, bigint, jsonb),
  public.live_warehouse_withdraw(uuid, uuid, uuid, integer, bigint, bigint, jsonb, integer, integer, uuid, integer),
  public.live_carrier_quote_fee(integer, integer, integer),
  public.live_carrier_transit_mins(integer, text),
  public.live_carrier_operating_cost(text, integer, text),
  public.live_upsert_carrier_service(uuid, uuid, text, text, integer, integer, boolean),
  public.live_book_carrier_service(uuid, uuid, uuid, uuid, bigint, bigint, integer, integer, integer, jsonb),
  public.live_start_production_job(uuid, uuid, bigint, bigint, jsonb, text, bigint, integer, integer, integer, text),
  public.live_collect_production_job(uuid, uuid, uuid, bigint, bigint, jsonb)
from public, anon, authenticated;

grant execute on function
  public.live_load_world(uuid),
  public.live_dispatch_shipment(uuid, uuid, uuid, bigint, bigint, jsonb, jsonb, integer),
  public.live_take_industrial_carriage(uuid, uuid, uuid, bigint, bigint, integer, integer, jsonb),
  public.live_collect_shipment(uuid, uuid, uuid, bigint, bigint, jsonb, bigint),
  public.live_pay_carriage(uuid, uuid, uuid, bigint, bigint, jsonb),
  public.live_ensure_exchange_warehouse(uuid, uuid),
  public.live_register_warehouse(uuid, uuid, text, text, text, integer, integer),
  public.live_warehouse_deposit(uuid, uuid, uuid, bigint, bigint, jsonb, text, bigint, integer),
  public.live_warehouse_list_lot(uuid, uuid, uuid, integer),
  public.live_warehouse_buy_lot(uuid, uuid, uuid, integer, bigint, bigint, jsonb),
  public.live_warehouse_withdraw(uuid, uuid, uuid, integer, bigint, bigint, jsonb, integer, integer, uuid, integer),
  public.live_carrier_quote_fee(integer, integer, integer),
  public.live_carrier_transit_mins(integer, text),
  public.live_carrier_operating_cost(text, integer, text),
  public.live_upsert_carrier_service(uuid, uuid, text, text, integer, integer, boolean),
  public.live_book_carrier_service(uuid, uuid, uuid, uuid, bigint, bigint, integer, integer, integer, jsonb),
  public.live_start_production_job(uuid, uuid, bigint, bigint, jsonb, text, bigint, integer, integer, integer, text),
  public.live_collect_production_job(uuid, uuid, uuid, bigint, bigint, jsonb)
to service_role;
