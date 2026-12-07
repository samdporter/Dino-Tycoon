-- Dino Live Batch A-C: Purchase orders, bilateral proposals, supply agreements,
-- asset reservations, and economic ledger events.

-- 1. Extend live_shipments for non-listing shipment sources.
alter table public.live_shipments
  drop constraint live_shipments_id_fkey,
  alter column id set default gen_random_uuid(),
  add column source_kind text not null default 'sale_offer'
    check (source_kind in ('sale_offer','order_fill','proposal','supply_obligation')),
  add column source_id uuid;

create index live_shipments_source_idx
  on public.live_shipments(world_id, source_kind, source_id)
  where source_id is not null;

create or replace function public.live_collect_shipment(
  p_world uuid,
  p_buyer uuid,
  p_shipment uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb,
  p_new_asset bigint
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  sh public.live_shipments%rowtype;
  received jsonb;
  old_b jsonb;
  k text;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return false; end if;
  select * into sh from public.live_shipments
    where id=p_shipment and world_id=p_world and buyer_id=p_buyer and collected_at is null and arrives_at<=now()
    for update;
  if not found or p_new_asset is null or p_new_asset<=0 then return false; end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then return false; end if;
  select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p_buyer;
  if public.live_cargo_at(old_b,sh.kind,p_new_asset) is not null then return false; end if;
  received:=public.live_cargo_at(p_parks->p_buyer::text,sh.kind,p_new_asset);
  if received is null or (p_parks->p_buyer::text->'s'->>'money')::numeric is distinct from (old_b->'s'->>'money')::numeric then
    return false;
  end if;
  foreach k in array array(select jsonb_object_keys(sh.cargo)) loop
    if received->k is distinct from sh.cargo->k then return false; end if;
  end loop;
  if sh.kind='egg' and (received->'paid' is distinct from '0'::jsonb or received->'guaranteed' is distinct from 'false'::jsonb) then
    return false;
  end if;
  if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
  update public.live_shipments set collected_at=now() where id=sh.id;
  if sh.source_kind='sale_offer' then
    update public.live_sale_offers set status='sold',buyer_id=p_buyer,new_animal_id=p_new_asset,closed_at=now()
      where id=sh.id and status='shipping';
    if not found then raise exception 'Shipment listing inconsistent'; end if;
  end if;
  return true;
end $$;

-- 2. Tables (RLS enabled, zero policies, service_role only).
create table public.live_asset_reservations (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  owner_id uuid not null,
  asset_kind text not null check (asset_kind in ('amber')),
  asset_id bigint not null check (asset_id > 0),
  source_kind text not null check (source_kind in ('proposal','supply_obligation')),
  source_id uuid not null,
  status text not null default 'active' check (status in ('active','consumed','released')),
  created_at timestamptz not null default now(),
  released_at timestamptz
);
create unique index live_asset_reservations_active_uniq
  on public.live_asset_reservations(world_id, owner_id, asset_kind, asset_id)
  where status = 'active';
create index live_asset_reservations_source_idx
  on public.live_asset_reservations(world_id, source_kind, source_id)
  where status = 'active';
alter table public.live_asset_reservations enable row level security;
revoke all on public.live_asset_reservations from public, anon, authenticated;
grant select, insert, update on public.live_asset_reservations to service_role;

create or replace function public.live_create_amber_sale(
  p_world uuid,
  p_seller uuid,
  p_revision bigint,
  p_sample bigint,
  p_price integer
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_sample jsonb;
  v_id uuid;
  v_metadata jsonb;
begin
  if p_price is null or p_price not between 1 and 1000000 then return null; end if;
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return null; end if;
  if exists (
    select 1 from public.live_asset_reservations
    where world_id=p_world and owner_id=p_seller and asset_kind='amber' and asset_id=p_sample and status='active'
  ) then return null; end if;
  select a into v_sample from public.live_checkpoints c,
    lateral jsonb_array_elements(c.checkpoint->'s'->'research'->'samples') a
    where c.world_id=p_world and c.user_id=p_seller and a->>'id'=p_sample::text;
  if v_sample is null then return null; end if;
  if (select count(*) from public.live_sale_offers where world_id=p_world and seller_id=p_seller and status='open') >= 20 then
    return null;
  end if;
  v_metadata:=jsonb_build_object(
    'site',v_sample->'site',
    'grade',v_sample->'grade',
    'day',v_sample->'day',
    'degraded',coalesce(v_sample->'degraded','false'::jsonb)
  );
  insert into public.live_sale_offers(world_id,seller_id,animal_id,species,animal_name,price,asset_kind,asset_metadata)
    values(p_world,p_seller,p_sample,v_sample->>'site','Amber · grade '||(v_sample->>'grade'),p_price,'amber',v_metadata)
    on conflict (world_id,seller_id,animal_id) where status='open' do nothing
    returning id into v_id;
  return v_id;
end $$;

create table public.live_purchase_orders (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  buyer_id uuid not null,
  asset_kind text not null default 'amber' check (asset_kind = 'amber'),
  site text,
  min_grade integer not null default 1 check (min_grade between 1 and 3),
  allow_degraded boolean not null default false,
  quantity integer not null check (quantity between 1 and 20),
  filled_quantity integer not null default 0 check (filled_quantity >= 0 and filled_quantity <= quantity),
  max_unit_price integer not null check (max_unit_price between 1 and 100000),
  max_freight_per_unit integer not null check (max_freight_per_unit between 1 and 100000),
  max_fee_per_unit integer not null check (max_fee_per_unit >= 0),
  escrow_total integer not null check (escrow_total > 0),
  escrow_remaining integer not null check (escrow_remaining >= 0 and escrow_remaining <= escrow_total),
  status text not null default 'open' check (status in ('open','filled','cancelled','expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  idempotency_key text
);
create unique index live_purchase_orders_idemp_uniq
  on public.live_purchase_orders(world_id, buyer_id, idempotency_key)
  where idempotency_key is not null;
create index live_purchase_orders_open_idx
  on public.live_purchase_orders(world_id, expires_at)
  where status = 'open';
alter table public.live_purchase_orders enable row level security;
revoke all on public.live_purchase_orders from public, anon, authenticated;
grant select, insert, update on public.live_purchase_orders to service_role;

create table public.live_order_fills (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.live_purchase_orders(id) on delete cascade,
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  buyer_id uuid not null,
  seller_id uuid not null,
  quantity integer not null check (quantity >= 1),
  unit_price integer not null check (unit_price >= 1),
  subtotal integer not null check (subtotal = quantity * unit_price),
  freight_fee integer not null check (freight_fee >= 1),
  commercial_fee integer not null check (commercial_fee >= 0),
  buyer_refund integer not null default 0 check (buyer_refund >= 0),
  shipment_ids jsonb not null default '[]'::jsonb,
  sample_metadata jsonb not null default '[]'::jsonb,
  idempotency_key text,
  created_at timestamptz not null default now(),
  check (buyer_id <> seller_id)
);
create unique index live_order_fills_idemp_uniq
  on public.live_order_fills(world_id, seller_id, idempotency_key)
  where idempotency_key is not null;
create index live_order_fills_order_idx
  on public.live_order_fills(order_id, created_at desc);
alter table public.live_order_fills enable row level security;
revoke all on public.live_order_fills from public, anon, authenticated;
grant select, insert, update on public.live_order_fills to service_role;

create table public.live_commercial_proposals (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  thread_id uuid not null,
  parent_id uuid references public.live_commercial_proposals(id),
  version integer not null default 1 check (version >= 1),
  proposer_id uuid not null,
  recipient_id uuid not null,
  buyer_id uuid not null,
  seller_id uuid not null,
  asset_kind text not null default 'amber' check (asset_kind = 'amber'),
  site text,
  min_grade integer not null default 1 check (min_grade between 1 and 3),
  allow_degraded boolean not null default false,
  quantity integer not null check (quantity between 1 and 20),
  unit_price integer not null check (unit_price between 1 and 100000),
  freight_per_unit integer not null check (freight_per_unit >= 1),
  commercial_fee integer not null check (commercial_fee >= 0),
  escrow_amount integer not null default 0 check (escrow_amount >= 0),
  reserved_sample_ids jsonb not null default '[]'::jsonb,
  shipment_ids jsonb not null default '[]'::jsonb,
  note text not null default '',
  status text not null default 'open' check (status in ('open','fulfilled','rejected','superseded','cancelled','expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  idempotency_key text,
  check (
    proposer_id <> recipient_id and buyer_id <> seller_id and
    ((proposer_id = buyer_id and recipient_id = seller_id) or (proposer_id = seller_id and recipient_id = buyer_id))
  )
);
create unique index live_commercial_proposals_idemp_uniq
  on public.live_commercial_proposals(world_id, proposer_id, idempotency_key)
  where idempotency_key is not null;
create index live_commercial_proposals_open_idx
  on public.live_commercial_proposals(world_id, expires_at)
  where status = 'open';
create index live_commercial_proposals_thread_idx
  on public.live_commercial_proposals(world_id, thread_id, version);
alter table public.live_commercial_proposals enable row level security;
revoke all on public.live_commercial_proposals from public, anon, authenticated;
grant select, insert, update on public.live_commercial_proposals to service_role;

create table public.live_supply_agreements (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  proposer_id uuid not null,
  buyer_id uuid not null,
  seller_id uuid not null,
  asset_kind text not null default 'amber' check (asset_kind = 'amber'),
  site text,
  min_grade integer not null default 1 check (min_grade between 1 and 3),
  allow_degraded boolean not null default false,
  quantity_per_delivery integer not null check (quantity_per_delivery between 1 and 10),
  unit_price integer not null check (unit_price between 1 and 100000),
  interval_hours integer not null check (interval_hours between 1 and 168),
  grace_hours integer not null default 6 check (grace_hours between 1 and 48),
  total_deliveries integer not null check (total_deliveries between 2 and 24),
  completed_deliveries integer not null default 0 check (completed_deliveries >= 0 and completed_deliveries <= total_deliveries),
  allow_partial boolean not null default false,
  status text not null default 'proposed' check (status in ('proposed','active','completed','cancelled','defaulted')),
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  closed_at timestamptz,
  idempotency_key text,
  check (buyer_id <> seller_id and (proposer_id = buyer_id or proposer_id = seller_id))
);
create unique index live_supply_agreements_idemp_uniq
  on public.live_supply_agreements(world_id, proposer_id, idempotency_key)
  where idempotency_key is not null;
create index live_supply_agreements_world_idx
  on public.live_supply_agreements(world_id, status, created_at desc);
alter table public.live_supply_agreements enable row level security;
revoke all on public.live_supply_agreements from public, anon, authenticated;
grant select, insert, update on public.live_supply_agreements to service_role;

create table public.live_supply_obligations (
  id uuid primary key default gen_random_uuid(),
  agreement_id uuid not null references public.live_supply_agreements(id) on delete cascade,
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  buyer_id uuid not null,
  seller_id uuid not null,
  period_number integer not null check (period_number >= 1),
  quantity_required integer not null check (quantity_required >= 1),
  quantity_delivered integer not null default 0 check (quantity_delivered >= 0 and quantity_delivered <= quantity_required),
  unit_price integer not null check (unit_price >= 1),
  freight_per_unit integer not null check (freight_per_unit >= 1),
  fee_per_unit integer not null check (fee_per_unit >= 0),
  escrow_required integer not null check (escrow_required > 0),
  escrow_funded integer not null default 0 check (escrow_funded >= 0 and escrow_funded <= escrow_required),
  shipment_ids jsonb not null default '[]'::jsonb,
  status text not null check (status in ('funding_required','funded','fulfilled','buyer_default','supplier_default','cancelled')),
  due_at timestamptz not null,
  grace_until timestamptz not null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (agreement_id, period_number)
);
create index live_supply_obligations_due_idx
  on public.live_supply_obligations(world_id, grace_until)
  where status in ('funding_required','funded');
alter table public.live_supply_obligations enable row level security;
revoke all on public.live_supply_obligations from public, anon, authenticated;
grant select, insert, update on public.live_supply_obligations to service_role;

create table public.live_economic_events (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  event_type text not null,
  actor_id uuid,
  counterparty_id uuid,
  source_kind text,
  source_id uuid,
  asset_kind text,
  quantity integer,
  unit_price integer,
  amount integer not null,
  flow_type text not null check (flow_type in ('transfer','escrow_lock','escrow_release','sink','faucet')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index live_economic_events_world_idx
  on public.live_economic_events(world_id, created_at desc);
alter table public.live_economic_events enable row level security;
revoke all on public.live_economic_events from public, anon, authenticated;
grant select, insert on public.live_economic_events to service_role;

-- 3. Shared validation helper for amber sample transfers & reservations.
create function public.live_extract_valid_amber(
  p_world uuid,
  p_seller uuid,
  p_old_seller jsonb,
  p_new_seller jsonb,
  p_sample_ids bigint[],
  p_site text,
  p_min_grade integer,
  p_allow_degraded boolean,
  p_require_removed boolean,
  p_ignore_source_kind text default null,
  p_ignore_source_id uuid default null
)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_len integer;
  v_sid bigint;
  v_sample jsonb;
  v_grade integer;
  v_degraded boolean;
  v_cargo jsonb;
  v_out jsonb := '[]'::jsonb;
begin
  if p_old_seller is null or p_sample_ids is null or array_ndims(p_sample_ids) <> 1 then
    return null;
  end if;
  v_len := array_length(p_sample_ids, 1);
  if v_len is null or v_len < 1 then return null; end if;
  if exists(select 1 from unnest(p_sample_ids) sid where sid is null or sid <= 0) then
    return null;
  end if;
  if (select count(distinct sid) from unnest(p_sample_ids) sid) <> v_len then
    return null;
  end if;
  foreach v_sid in array p_sample_ids loop
    v_sample := public.live_cargo_at(p_old_seller, 'amber', v_sid);
    if v_sample is null or v_sample->'site' is null or v_sample->'grade' is null or v_sample->'day' is null then
      return null;
    end if;
    if p_require_removed and (p_new_seller is null or public.live_cargo_at(p_new_seller, 'amber', v_sid) is not null) then
      return null;
    end if;
    if exists(
      select 1 from public.live_sale_offers
      where world_id=p_world and seller_id=p_seller and asset_kind='amber' and animal_id=v_sid and status='open'
    ) then return null; end if;
    if exists(
      select 1 from public.live_asset_reservations
      where world_id=p_world and owner_id=p_seller and asset_kind='amber' and asset_id=v_sid and status='active'
        and not (source_kind is not distinct from p_ignore_source_kind and source_id is not distinct from p_ignore_source_id)
    ) then return null; end if;
    if p_site is not null and (v_sample->>'site') is distinct from p_site then
      return null;
    end if;
    v_grade := (v_sample->>'grade')::integer;
    if v_grade is null or v_grade < p_min_grade then return null; end if;
    v_degraded := coalesce((v_sample->>'degraded')::boolean, false);
    if not p_allow_degraded and v_degraded then return null; end if;
    v_cargo := jsonb_build_object(
      'site', v_sample->'site',
      'grade', v_sample->'grade',
      'day', v_sample->'day',
      'degraded', to_jsonb(v_degraded)
    );
    v_out := v_out || jsonb_build_array(jsonb_build_object('sampleId', v_sid, 'cargo', v_cargo));
  end loop;
  return v_out;
end $$;

-- 4. Purchase Order RPCs.
create function public.live_create_purchase_order(
  p_world uuid,
  p_buyer uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb,
  p_site text,
  p_min_grade integer,
  p_allow_degraded boolean,
  p_quantity integer,
  p_max_unit_price integer,
  p_max_freight_per_unit integer,
  p_expires_hours integer,
  p_idempotency_key text default null
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  v_existing uuid;
  v_site text;
  v_max_fee_per_unit integer;
  v_escrow_total integer;
  old_b jsonb;
  old_money numeric;
  new_money numeric;
  v_order_id uuid;
begin
  select * into w from public.live_worlds where id=p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then
    return null;
  end if;
  if p_idempotency_key is not null then
    select id into v_existing from public.live_purchase_orders
      where world_id=p_world and buyer_id=p_buyer and idempotency_key=p_idempotency_key;
    if found then return v_existing; end if;
  end if;
  if w.revision <> p_revision then return null; end if;
  v_site := nullif(btrim(p_site), '');
  if (v_site is not null and char_length(v_site) > 64)
     or p_min_grade is null or p_min_grade not between 1 and 3
     or p_allow_degraded is null
     or p_quantity is null or p_quantity not between 1 and 20
     or p_max_unit_price is null or p_max_unit_price not between 1 and 100000
     or p_max_freight_per_unit is null or p_max_freight_per_unit not between 1 and 100000
     or p_expires_hours is null or p_expires_hours not between 1 and 720 then
    return null;
  end if;
  v_max_fee_per_unit := (p_max_unit_price * 2 + 99) / 100;
  v_escrow_total := p_quantity * (p_max_unit_price + p_max_freight_per_unit + v_max_fee_per_unit);
  select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p_buyer;
  old_money := (old_b->'s'->>'money')::numeric;
  new_money := (p_parks->p_buyer::text->'s'->>'money')::numeric;
  if old_money is null or new_money is null
     or old_money::text in ('NaN','Infinity','-Infinity')
     or new_money::text in ('NaN','Infinity','-Infinity')
     or old_money < v_escrow_total
     or abs(new_money - (old_money - v_escrow_total)) > 0.000001 then
    return null;
  end if;
  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;
  insert into public.live_purchase_orders(
    world_id, buyer_id, site, min_grade, allow_degraded, quantity,
    max_unit_price, max_freight_per_unit, max_fee_per_unit,
    escrow_total, escrow_remaining, expires_at, idempotency_key
  ) values (
    p_world, p_buyer, v_site, p_min_grade, p_allow_degraded, p_quantity,
    p_max_unit_price, p_max_freight_per_unit, v_max_fee_per_unit,
    v_escrow_total, v_escrow_total, clock_timestamp() + make_interval(hours => p_expires_hours), p_idempotency_key
  ) returning id into v_order_id;
  insert into public.live_economic_events(
    world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, unit_price, amount, flow_type, metadata
  ) values (
    p_world, 'po_escrow_lock', p_buyer, 'purchase_order', v_order_id, 'amber',
    p_quantity, p_max_unit_price, v_escrow_total, 'escrow_lock',
    jsonb_build_object(
      'site', v_site, 'minGrade', p_min_grade, 'allowDegraded', p_allow_degraded,
      'maxFreightPerUnit', p_max_freight_per_unit, 'maxFeePerUnit', v_max_fee_per_unit
    )
  );
  return v_order_id;
end $$;

create function public.live_fill_purchase_order(
  p_world uuid,
  p_seller uuid,
  p_order uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb,
  p_sample_ids bigint[],
  p_unit_price integer,
  p_idempotency_key text default null
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  o public.live_purchase_orders%rowtype;
  v_existing jsonb;
  q jsonb;
  v_freight_fee integer;
  v_freight_km integer;
  old_s jsonb;
  old_b jsonb;
  new_s jsonb;
  new_b jsonb;
  old_s_money numeric;
  new_s_money numeric;
  old_b_money numeric;
  new_b_money numeric;
  v_samples jsonb;
  v_qty integer;
  v_subtotal integer;
  v_freight_total integer;
  v_commercial_fee integer;
  v_released_escrow integer;
  v_buyer_refund integer;
  v_fill_id uuid;
  v_item jsonb;
  v_sh_id uuid;
  v_shipment_ids jsonb := '[]'::jsonb;
  v_sample_meta jsonb := '[]'::jsonb;
  v_arrives_at timestamptz;
begin
  select * into w from public.live_worlds where id=p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_seller) then
    return null;
  end if;
  if p_idempotency_key is not null then
    select jsonb_build_object('fillId', id, 'shipmentIds', shipment_ids, 'buyerRefund', buyer_refund)
      into v_existing
      from public.live_order_fills
      where world_id=p_world and seller_id=p_seller and idempotency_key=p_idempotency_key;
    if found then return v_existing; end if;
  end if;
  if w.revision <> p_revision then return null; end if;
  select * into o from public.live_purchase_orders
    where id=p_order and world_id=p_world and status='open' and expires_at > clock_timestamp()
    for update;
  if not found or p_seller = o.buyer_id then return null; end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=o.buyer_id) then return null; end if;
  if p_unit_price is null or p_unit_price < 1 or p_unit_price > o.max_unit_price then return null; end if;
  v_qty := array_length(p_sample_ids, 1);
  if v_qty is null or v_qty < 1 or v_qty > (o.quantity - o.filled_quantity) then return null; end if;
  q := public.live_freight_quote(p_world, p_seller, o.buyer_id, 'amber');
  if q is null then return null; end if;
  v_freight_fee := (q->>'fee')::integer;
  v_freight_km := (q->>'km')::integer;
  if v_freight_fee > o.max_freight_per_unit then return null; end if;
  select checkpoint into old_s from public.live_checkpoints where world_id=p_world and user_id=p_seller;
  select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=o.buyer_id;
  new_s := p_parks->p_seller::text;
  new_b := p_parks->o.buyer_id::text;
  v_samples := public.live_extract_valid_amber(
    p_world, p_seller, old_s, new_s, p_sample_ids, o.site, o.min_grade, o.allow_degraded, true
  );
  if v_samples is null then return null; end if;
  v_subtotal := v_qty * p_unit_price;
  v_freight_total := v_qty * v_freight_fee;
  v_commercial_fee := (v_subtotal * 2 + 50) / 100;
  v_released_escrow := v_qty * (o.max_unit_price + o.max_freight_per_unit + o.max_fee_per_unit);
  v_buyer_refund := v_released_escrow - (v_subtotal + v_freight_total + v_commercial_fee);
  if v_buyer_refund < 0 or v_released_escrow > o.escrow_remaining then return null; end if;
  old_s_money := (old_s->'s'->>'money')::numeric;
  new_s_money := (new_s->'s'->>'money')::numeric;
  old_b_money := (old_b->'s'->>'money')::numeric;
  new_b_money := (new_b->'s'->>'money')::numeric;
  if old_s_money is null or new_s_money is null or old_b_money is null or new_b_money is null
     or old_s_money::text in ('NaN','Infinity','-Infinity') or new_s_money::text in ('NaN','Infinity','-Infinity')
     or old_b_money::text in ('NaN','Infinity','-Infinity') or new_b_money::text in ('NaN','Infinity','-Infinity')
     or abs(new_s_money - (old_s_money + v_subtotal)) > 0.000001
     or abs(new_b_money - (old_b_money + v_buyer_refund)) > 0.000001 then
    return null;
  end if;
  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;
  v_fill_id := gen_random_uuid();
  v_arrives_at := now() + make_interval(mins => 2 + (v_freight_km + 99) / 100);
  for v_item in select value from jsonb_array_elements(v_samples) loop
    insert into public.live_shipments(
      world_id, seller_id, buyer_id, kind, cargo, price, fee, km, arrives_at, source_kind, source_id
    ) values (
      p_world, p_seller, o.buyer_id, 'amber', v_item->'cargo', p_unit_price, v_freight_fee, v_freight_km,
      v_arrives_at, 'order_fill', v_fill_id
    ) returning id into v_sh_id;
    v_shipment_ids := v_shipment_ids || jsonb_build_array(v_sh_id);
    v_sample_meta := v_sample_meta || jsonb_build_array((v_item->'cargo') || jsonb_build_object('sampleId', v_item->'sampleId'));
  end loop;
  insert into public.live_order_fills(
    id, order_id, world_id, buyer_id, seller_id, quantity, unit_price, subtotal,
    freight_fee, commercial_fee, buyer_refund, shipment_ids, sample_metadata, idempotency_key
  ) values (
    v_fill_id, o.id, p_world, o.buyer_id, p_seller, v_qty, p_unit_price, v_subtotal,
    v_freight_total, v_commercial_fee, v_buyer_refund, v_shipment_ids, v_sample_meta, p_idempotency_key
  );
  update public.live_purchase_orders
  set filled_quantity = filled_quantity + v_qty,
      escrow_remaining = escrow_remaining - v_released_escrow,
      status = case when filled_quantity + v_qty = quantity then 'filled' else 'open' end,
      closed_at = case when filled_quantity + v_qty = quantity then now() else closed_at end
  where id = o.id;
  insert into public.live_economic_events(
    world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, unit_price, amount, flow_type
  ) values
    (p_world, 'po_fill', o.buyer_id, p_seller, 'order_fill', v_fill_id, 'amber', v_qty, p_unit_price, v_subtotal, 'transfer'),
    (p_world, 'commercial_fee', o.buyer_id, null, 'order_fill', v_fill_id, 'amber', v_qty, null, v_commercial_fee, 'sink'),
    (p_world, 'freight_fee', o.buyer_id, null, 'order_fill', v_fill_id, 'amber', v_qty, v_freight_fee, v_freight_total, 'sink');
  if v_buyer_refund > 0 then
    insert into public.live_economic_events(
      world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
    ) values (
      p_world, 'po_escrow_refund', o.buyer_id, 'order_fill', v_fill_id, 'amber', v_qty, v_buyer_refund, 'escrow_release'
    );
  end if;
  return jsonb_build_object('fillId', v_fill_id, 'shipmentIds', v_shipment_ids, 'buyerRefund', v_buyer_refund);
end $$;

create function public.live_cancel_purchase_order(
  p_world uuid,
  p_buyer uuid,
  p_order uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  o public.live_purchase_orders%rowtype;
  old_b jsonb;
  old_money numeric;
  new_money numeric;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then
    return false;
  end if;
  select * into o from public.live_purchase_orders
    where id=p_order and world_id=p_world and buyer_id=p_buyer and status='open'
    for update;
  if not found then return false; end if;
  select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p_buyer;
  old_money := (old_b->'s'->>'money')::numeric;
  new_money := (p_parks->p_buyer::text->'s'->>'money')::numeric;
  if old_money is null or new_money is null
     or old_money::text in ('NaN','Infinity','-Infinity')
     or new_money::text in ('NaN','Infinity','-Infinity')
     or abs(new_money - (old_money + o.escrow_remaining)) > 0.000001 then
    return false;
  end if;
  if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return false; end if;
  update public.live_purchase_orders
    set status='cancelled', escrow_remaining=0, closed_at=now()
    where id=o.id;
  insert into public.live_economic_events(
    world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
  ) values (
    p_world, 'po_cancel_refund', p_buyer, 'purchase_order', o.id, 'amber',
    o.quantity - o.filled_quantity, o.escrow_remaining, 'escrow_release'
  );
  return true;
end $$;

-- 5. Bilateral Proposal RPCs.
create function public.live_create_proposal(
  p_world uuid,
  p_proposer uuid,
  p_recipient uuid,
  p_buyer_id uuid,
  p_seller_id uuid,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb,
  p_site text,
  p_min_grade integer,
  p_allow_degraded boolean,
  p_quantity integer,
  p_unit_price integer,
  p_sample_ids bigint[] default null,
  p_expires_hours integer default 24,
  p_note text default '',
  p_idempotency_key text default null
)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  v_existing uuid;
  v_site text;
  v_note text;
  q jsonb;
  v_freight_per_unit integer;
  v_subtotal integer;
  v_commercial_fee integer;
  v_escrow_amount integer := 0;
  v_reserved_ids jsonb := '[]'::jsonb;
  old_b jsonb;
  old_s jsonb;
  old_money numeric;
  new_money numeric;
  v_samples jsonb;
  v_prop_id uuid;
  v_sid bigint;
begin
  select * into w from public.live_worlds where id=p_world for update;
  if not found then return null; end if;
  if p_idempotency_key is not null then
    select id into v_existing from public.live_commercial_proposals
      where world_id=p_world and proposer_id=p_proposer and idempotency_key=p_idempotency_key;
    if found then return v_existing; end if;
  end if;
  if w.revision <> p_revision then return null; end if;
  if p_proposer is null or p_recipient is null or p_buyer_id is null or p_seller_id is null
     or p_proposer = p_recipient or p_buyer_id = p_seller_id
     or not ((p_proposer = p_buyer_id and p_recipient = p_seller_id) or (p_proposer = p_seller_id and p_recipient = p_buyer_id)) then
    return null;
  end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer_id)
     or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_seller_id) then
    return null;
  end if;
  v_site := nullif(btrim(p_site), '');
  v_note := coalesce(p_note, '');
  if (v_site is not null and char_length(v_site) > 64)
     or char_length(v_note) > 500
     or p_min_grade is null or p_min_grade not between 1 and 3
     or p_allow_degraded is null
     or p_quantity is null or p_quantity not between 1 and 20
     or p_unit_price is null or p_unit_price not between 1 and 100000
     or p_expires_hours is null or p_expires_hours not between 1 and 720 then
    return null;
  end if;
  q := public.live_freight_quote(p_world, p_seller_id, p_buyer_id, 'amber');
  if q is null then return null; end if;
  v_freight_per_unit := (q->>'fee')::integer;
  v_subtotal := p_quantity * p_unit_price;
  v_commercial_fee := (v_subtotal * 5 + 500) / 1000;
  v_prop_id := gen_random_uuid();

  if p_proposer = p_buyer_id then
    if p_sample_ids is not null and coalesce(array_length(p_sample_ids, 1), 0) > 0 then
      return null;
    end if;
    v_escrow_amount := v_subtotal + (p_quantity * v_freight_per_unit) + v_commercial_fee;
    select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p_buyer_id;
    old_money := (old_b->'s'->>'money')::numeric;
    new_money := (p_parks->p_buyer_id::text->'s'->>'money')::numeric;
    if old_money is null or new_money is null
       or old_money::text in ('NaN','Infinity','-Infinity')
       or new_money::text in ('NaN','Infinity','-Infinity')
       or old_money < v_escrow_amount
       or abs(new_money - (old_money - v_escrow_amount)) > 0.000001 then
      return null;
    end if;
    if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;
  else
    if array_length(p_sample_ids, 1) is distinct from p_quantity then return null; end if;
    select checkpoint into old_s from public.live_checkpoints where world_id=p_world and user_id=p_seller_id;
    v_samples := public.live_extract_valid_amber(
      p_world, p_seller_id, old_s, null, p_sample_ids, v_site, p_min_grade, p_allow_degraded, false
    );
    if v_samples is null then return null; end if;
    v_reserved_ids := to_jsonb(p_sample_ids);
  end if;

  insert into public.live_commercial_proposals(
    id, world_id, thread_id, parent_id, version, proposer_id, recipient_id, buyer_id, seller_id,
    site, min_grade, allow_degraded, quantity, unit_price, freight_per_unit, commercial_fee,
    escrow_amount, reserved_sample_ids, note, expires_at, idempotency_key
  ) values (
    v_prop_id, p_world, v_prop_id, null, 1, p_proposer, p_recipient, p_buyer_id, p_seller_id,
    v_site, p_min_grade, p_allow_degraded, p_quantity, p_unit_price, v_freight_per_unit, v_commercial_fee,
    v_escrow_amount, v_reserved_ids, v_note, clock_timestamp() + make_interval(hours => p_expires_hours), p_idempotency_key
  );

  if p_proposer = p_seller_id then
    foreach v_sid in array p_sample_ids loop
      insert into public.live_asset_reservations(
        world_id, owner_id, asset_kind, asset_id, source_kind, source_id
      ) values (
        p_world, p_seller_id, 'amber', v_sid, 'proposal', v_prop_id
      );
    end loop;
  else
    insert into public.live_economic_events(
      world_id, event_type, actor_id, counterparty_id, source_kind, source_id,
      asset_kind, quantity, unit_price, amount, flow_type
    ) values (
      p_world, 'proposal_escrow_lock', p_buyer_id, p_seller_id, 'proposal', v_prop_id,
      'amber', p_quantity, p_unit_price, v_escrow_amount, 'escrow_lock'
    );
  end if;
  return v_prop_id;
end $$;

create function public.live_respond_proposal(
  p_world uuid,
  p_actor uuid,
  p_proposal uuid,
  p_action text,
  p_revision bigint,
  p_ticks bigint,
  p_parks jsonb default null,
  p_sample_ids bigint[] default null,
  p_site text default null,
  p_min_grade integer default null,
  p_allow_degraded boolean default null,
  p_quantity integer default null,
  p_unit_price integer default null,
  p_expires_hours integer default 24,
  p_note text default '',
  p_idempotency_key text default null
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  p public.live_commercial_proposals%rowtype;
  v_existing public.live_commercial_proposals%rowtype;
  old_s jsonb;
  old_b jsonb;
  new_s jsonb;
  new_b jsonb;
  old_s_money numeric;
  new_s_money numeric;
  old_b_money numeric;
  new_b_money numeric;
  v_sample_ids bigint[];
  v_samples jsonb;
  v_subtotal integer;
  v_freight_total integer;
  v_total_buyer_cost integer;
  v_freight_km integer;
  q jsonb;
  v_arrives_at timestamptz;
  v_item jsonb;
  v_sh_id uuid;
  v_shipment_ids jsonb := '[]'::jsonb;
  v_new_id uuid;
  v_site text;
  v_min_grade integer;
  v_allow_degraded boolean;
  v_quantity integer;
  v_unit_price integer;
  v_freight_per_unit integer;
  v_commercial_fee integer;
  v_escrow_amount integer := 0;
  v_reserved_ids jsonb := '[]'::jsonb;
  v_note text;
  v_sid bigint;
  v_need_commit boolean := false;
begin
  select * into w from public.live_worlds where id=p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then
    return null;
  end if;
  if p_action = 'counter' and p_idempotency_key is not null then
    select * into v_existing from public.live_commercial_proposals
      where world_id=p_world and proposer_id=p_actor and parent_id=p_proposal and idempotency_key=p_idempotency_key;
    if found then
      return jsonb_build_object('proposalId', v_existing.id, 'parentId', v_existing.parent_id, 'status', v_existing.status);
    end if;
  end if;
  if w.revision <> p_revision then return null; end if;
  select * into p from public.live_commercial_proposals
    where id=p_proposal and world_id=p_world and status='open' and expires_at > clock_timestamp()
    for update;
  if not found then return null; end if;

  if p_action in ('cancel', 'reject') then
    if p_action = 'cancel' and p_actor <> p.proposer_id then return null; end if;
    if p_action = 'reject' and p_actor <> p.recipient_id then return null; end if;
    if p.escrow_amount > 0 then
      select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p.buyer_id;
      old_b_money := (old_b->'s'->>'money')::numeric;
      new_b_money := (p_parks->p.buyer_id::text->'s'->>'money')::numeric;
      if old_b_money is null or new_b_money is null
         or old_b_money::text in ('NaN','Infinity','-Infinity')
         or new_b_money::text in ('NaN','Infinity','-Infinity')
         or abs(new_b_money - (old_b_money + p.escrow_amount)) > 0.000001 then
        return null;
      end if;
      if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;
      insert into public.live_economic_events(
        world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
      ) values (
        p_world, 'proposal_escrow_refund', p.buyer_id, p.seller_id, 'proposal', p.id, 'amber', p.quantity, p.escrow_amount, 'escrow_release'
      );
    else
      update public.live_asset_reservations
        set status='released', released_at=now()
        where world_id=p_world and source_kind='proposal' and source_id=p.id and status='active';
    end if;
    update public.live_commercial_proposals
      set status = case when p_action = 'cancel' then 'cancelled' else 'rejected' end,
          resolved_at = now()
      where id = p.id;
    return jsonb_build_object(
      'proposalId', p.id,
      'status', case when p_action = 'cancel' then 'cancelled' else 'rejected' end
    );
  end if;

  if p_actor <> p.recipient_id then return null; end if;

  if p_action = 'accept' then
    if not exists(select 1 from public.live_members where world_id=p_world and user_id=p.proposer_id) then
      return null;
    end if;
    select checkpoint into old_s from public.live_checkpoints where world_id=p_world and user_id=p.seller_id;
    select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p.buyer_id;
    new_s := p_parks->p.seller_id::text;
    new_b := p_parks->p.buyer_id::text;
    v_subtotal := p.quantity * p.unit_price;
    v_freight_total := p.quantity * p.freight_per_unit;
    v_total_buyer_cost := v_subtotal + v_freight_total + p.commercial_fee;

    if p.proposer_id = p.buyer_id then
      if array_length(p_sample_ids, 1) is distinct from p.quantity then return null; end if;
      v_sample_ids := p_sample_ids;
      v_samples := public.live_extract_valid_amber(
        p_world, p.seller_id, old_s, new_s, v_sample_ids, p.site, p.min_grade, p.allow_degraded, true
      );
    else
      select array_agg(elem::bigint order by ord) into v_sample_ids
        from jsonb_array_elements_text(p.reserved_sample_ids) with ordinality as t(elem, ord);
      if array_length(v_sample_ids, 1) is distinct from p.quantity then return null; end if;
      if p_sample_ids is not null and coalesce(array_length(p_sample_ids, 1), 0) > 0 then
        if (select array_agg(x order by x) from unnest(p_sample_ids) x)
           is distinct from
           (select array_agg(x order by x) from unnest(v_sample_ids) x) then
          return null;
        end if;
      end if;
      if (select count(*) from public.live_asset_reservations
            where world_id=p_world and owner_id=p.seller_id and asset_kind='amber'
              and source_kind='proposal' and source_id=p.id and status='active'
              and asset_id = any(v_sample_ids)) <> p.quantity then
        return null;
      end if;
      v_samples := public.live_extract_valid_amber(
        p_world, p.seller_id, old_s, new_s, v_sample_ids, p.site, p.min_grade, p.allow_degraded, true, 'proposal', p.id
      );
    end if;
    if v_samples is null then return null; end if;

    old_s_money := (old_s->'s'->>'money')::numeric;
    new_s_money := (new_s->'s'->>'money')::numeric;
    old_b_money := (old_b->'s'->>'money')::numeric;
    new_b_money := (new_b->'s'->>'money')::numeric;
    if old_s_money is null or new_s_money is null or old_b_money is null or new_b_money is null
       or old_s_money::text in ('NaN','Infinity','-Infinity') or new_s_money::text in ('NaN','Infinity','-Infinity')
       or old_b_money::text in ('NaN','Infinity','-Infinity') or new_b_money::text in ('NaN','Infinity','-Infinity')
       or abs(new_s_money - (old_s_money + v_subtotal)) > 0.000001 then
      return null;
    end if;
    if p.escrow_amount > 0 then
      if abs(new_b_money - old_b_money) > 0.000001 then return null; end if;
    else
      if old_b_money < v_total_buyer_cost or abs(new_b_money - (old_b_money - v_total_buyer_cost)) > 0.000001 then
        return null;
      end if;
    end if;
    q := public.live_freight_quote(p_world, p.seller_id, p.buyer_id, 'amber');
    if q is null then return null; end if;
    if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;
    if p.proposer_id = p.seller_id then
      update public.live_asset_reservations
        set status='consumed', released_at=now()
        where world_id=p_world and source_kind='proposal' and source_id=p.id and status='active';
    end if;
    v_freight_km := (q->>'km')::integer;
    v_arrives_at := now() + make_interval(mins => 2 + (v_freight_km + 99) / 100);
    for v_item in select value from jsonb_array_elements(v_samples) loop
      insert into public.live_shipments(
        world_id, seller_id, buyer_id, kind, cargo, price, fee, km, arrives_at, source_kind, source_id
      ) values (
        p_world, p.seller_id, p.buyer_id, 'amber', v_item->'cargo', p.unit_price, p.freight_per_unit, v_freight_km,
        v_arrives_at, 'proposal', p.id
      ) returning id into v_sh_id;
      v_shipment_ids := v_shipment_ids || jsonb_build_array(v_sh_id);
    end loop;
    update public.live_commercial_proposals
      set status='fulfilled', shipment_ids=v_shipment_ids, resolved_at=now()
      where id=p.id;
    insert into public.live_economic_events(
      world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, unit_price, amount, flow_type
    ) values
      (p_world, 'proposal_accept', p.buyer_id, p.seller_id, 'proposal', p.id, 'amber', p.quantity, p.unit_price, v_subtotal, 'transfer'),
      (p_world, 'commercial_fee', p.buyer_id, null, 'proposal', p.id, 'amber', p.quantity, null, p.commercial_fee, 'sink'),
      (p_world, 'freight_fee', p.buyer_id, null, 'proposal', p.id, 'amber', p.quantity, p.freight_per_unit, v_freight_total, 'sink');
    return jsonb_build_object('proposalId', p.id, 'status', 'fulfilled', 'shipmentIds', v_shipment_ids);
  end if;

  if p_action = 'counter' then
    if not exists(select 1 from public.live_members where world_id=p_world and user_id=p.proposer_id) then
      return null;
    end if;
    v_site := case when p_site is null then p.site else nullif(btrim(p_site), '') end;
    v_min_grade := coalesce(p_min_grade, p.min_grade);
    v_allow_degraded := coalesce(p_allow_degraded, p.allow_degraded);
    v_quantity := coalesce(p_quantity, p.quantity);
    v_unit_price := coalesce(p_unit_price, p.unit_price);
    v_note := coalesce(p_note, '');
    if (v_site is not null and char_length(v_site) > 64)
       or char_length(v_note) > 500
       or v_min_grade not between 1 and 3
       or v_quantity not between 1 and 20
       or v_unit_price not between 1 and 100000
       or p_expires_hours is null or p_expires_hours not between 1 and 720 then
      return null;
    end if;
    q := public.live_freight_quote(p_world, p.seller_id, p.buyer_id, 'amber');
    if q is null then return null; end if;
    v_freight_per_unit := (q->>'fee')::integer;
    v_subtotal := v_quantity * v_unit_price;
    v_commercial_fee := (v_subtotal * 5 + 500) / 1000;
    v_new_id := gen_random_uuid();

    if p_actor = p.buyer_id then
      if p_sample_ids is not null and coalesce(array_length(p_sample_ids, 1), 0) > 0 then
        return null;
      end if;
      v_escrow_amount := v_subtotal + (v_quantity * v_freight_per_unit) + v_commercial_fee;
      select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p.buyer_id;
      old_b_money := (old_b->'s'->>'money')::numeric;
      new_b_money := (p_parks->p.buyer_id::text->'s'->>'money')::numeric;
      if old_b_money is null or new_b_money is null
         or old_b_money::text in ('NaN','Infinity','-Infinity')
         or new_b_money::text in ('NaN','Infinity','-Infinity')
         or old_b_money < v_escrow_amount
         or abs(new_b_money - (old_b_money - v_escrow_amount)) > 0.000001 then
        return null;
      end if;
      v_need_commit := true;
    else
      if array_length(p_sample_ids, 1) is distinct from v_quantity then return null; end if;
      select checkpoint into old_s from public.live_checkpoints where world_id=p_world and user_id=p.seller_id;
      v_samples := public.live_extract_valid_amber(
        p_world, p.seller_id, old_s, null, p_sample_ids, v_site, v_min_grade, v_allow_degraded, false
      );
      if v_samples is null then return null; end if;
      v_reserved_ids := to_jsonb(p_sample_ids);
      if p.escrow_amount > 0 then
        select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p.buyer_id;
        old_b_money := (old_b->'s'->>'money')::numeric;
        new_b_money := (p_parks->p.buyer_id::text->'s'->>'money')::numeric;
        if old_b_money is null or new_b_money is null
           or old_b_money::text in ('NaN','Infinity','-Infinity')
           or new_b_money::text in ('NaN','Infinity','-Infinity')
           or abs(new_b_money - (old_b_money + p.escrow_amount)) > 0.000001 then
          return null;
        end if;
        v_need_commit := true;
      end if;
    end if;

    if v_need_commit then
      if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;
    end if;
    if p.proposer_id = p.seller_id then
      update public.live_asset_reservations
        set status='released', released_at=now()
        where world_id=p_world and source_kind='proposal' and source_id=p.id and status='active';
    end if;
    if p.escrow_amount > 0 then
      insert into public.live_economic_events(
        world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
      ) values (
        p_world, 'proposal_escrow_refund', p.buyer_id, p.seller_id, 'proposal', p.id, 'amber', p.quantity, p.escrow_amount, 'escrow_release'
      );
    end if;
    update public.live_commercial_proposals
      set status='superseded', resolved_at=now()
      where id=p.id;
    insert into public.live_commercial_proposals(
      id, world_id, thread_id, parent_id, version, proposer_id, recipient_id, buyer_id, seller_id,
      site, min_grade, allow_degraded, quantity, unit_price, freight_per_unit, commercial_fee,
      escrow_amount, reserved_sample_ids, note, expires_at, idempotency_key
    ) values (
      v_new_id, p_world, p.thread_id, p.id, p.version + 1, p_actor, p.proposer_id, p.buyer_id, p.seller_id,
      v_site, v_min_grade, v_allow_degraded, v_quantity, v_unit_price, v_freight_per_unit, v_commercial_fee,
      v_escrow_amount, v_reserved_ids, v_note, clock_timestamp() + make_interval(hours => p_expires_hours), p_idempotency_key
    );
    if p_actor = p.seller_id then
      foreach v_sid in array p_sample_ids loop
        insert into public.live_asset_reservations(
          world_id, owner_id, asset_kind, asset_id, source_kind, source_id
        ) values (
          p_world, p.seller_id, 'amber', v_sid, 'proposal', v_new_id
        );
      end loop;
    else
      insert into public.live_economic_events(
        world_id, event_type, actor_id, counterparty_id, source_kind, source_id,
        asset_kind, quantity, unit_price, amount, flow_type
      ) values (
        p_world, 'proposal_escrow_lock', p.buyer_id, p.seller_id, 'proposal', v_new_id,
        'amber', v_quantity, v_unit_price, v_escrow_amount, 'escrow_lock'
      );
    end if;
    return jsonb_build_object('proposalId', v_new_id, 'parentId', p.id, 'status', 'open');
  end if;

  return null;
end $$;

-- 6. Supply Agreements & Obligations RPC.
create function public.live_supply_action(
  p_world uuid,
  p_actor uuid,
  p_action text,
  p_revision bigint,
  p_ticks bigint default null,
  p_parks jsonb default null,
  p_agreement uuid default null,
  p_obligation uuid default null,
  p_buyer_id uuid default null,
  p_seller_id uuid default null,
  p_site text default null,
  p_min_grade integer default 1,
  p_allow_degraded boolean default false,
  p_quantity_per_delivery integer default null,
  p_unit_price integer default null,
  p_interval_hours integer default null,
  p_grace_hours integer default 6,
  p_total_deliveries integer default null,
  p_allow_partial boolean default false,
  p_sample_ids bigint[] default null,
  p_idempotency_key text default null
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  ag public.live_supply_agreements%rowtype;
  ob public.live_supply_obligations%rowtype;
  v_site text;
  v_grace integer;
  v_ag_id uuid;
  v_ob_id uuid;
  v_next_ob_id uuid;
  q jsonb;
  v_freight_per_unit integer;
  v_freight_km integer;
  v_fee_per_unit integer;
  v_escrow_required integer;
  v_due_at timestamptz;
  v_next_due timestamptz;
  old_b jsonb;
  old_s jsonb;
  new_b jsonb;
  new_s jsonb;
  old_b_money numeric;
  new_b_money numeric;
  old_s_money numeric;
  new_s_money numeric;
  v_samples jsonb;
  v_qty integer;
  v_remaining integer;
  v_subtotal integer;
  v_freight_total integer;
  v_commercial_fee integer;
  v_released_escrow integer;
  v_buyer_refund integer;
  v_arrives_at timestamptz;
  v_item jsonb;
  v_sh_id uuid;
  v_shipment_ids jsonb := '[]'::jsonb;
  v_new_delivered integer;
  v_fulfilled boolean;
  v_completed integer;
begin
  select * into w from public.live_worlds where id=p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then
    return null;
  end if;

  if p_action = 'propose' then
    if p_idempotency_key is not null then
      select * into ag from public.live_supply_agreements
        where world_id=p_world and proposer_id=p_actor and idempotency_key=p_idempotency_key;
      if found then
        return jsonb_build_object('agreementId', ag.id, 'status', ag.status);
      end if;
    end if;
    if w.revision <> p_revision then return null; end if;
    v_site := nullif(btrim(p_site), '');
    v_grace := coalesce(p_grace_hours, 6);
    if p_buyer_id is null or p_seller_id is null or p_buyer_id = p_seller_id
       or (p_actor <> p_buyer_id and p_actor <> p_seller_id)
       or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer_id)
       or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_seller_id)
       or (v_site is not null and char_length(v_site) > 64)
       or p_min_grade is null or p_min_grade not between 1 and 3
       or p_allow_degraded is null
       or p_quantity_per_delivery is null or p_quantity_per_delivery not between 1 and 10
       or p_unit_price is null or p_unit_price not between 1 and 100000
       or p_interval_hours is null or p_interval_hours not between 1 and 168
       or v_grace not between 1 and 48
       or p_total_deliveries is null or p_total_deliveries not between 2 and 24
       or p_allow_partial is null then
      return null;
    end if;
    insert into public.live_supply_agreements(
      world_id, proposer_id, buyer_id, seller_id, site, min_grade, allow_degraded,
      quantity_per_delivery, unit_price, interval_hours, grace_hours, total_deliveries,
      allow_partial, idempotency_key
    ) values (
      p_world, p_actor, p_buyer_id, p_seller_id, v_site, p_min_grade, p_allow_degraded,
      p_quantity_per_delivery, p_unit_price, p_interval_hours, v_grace, p_total_deliveries,
      p_allow_partial, p_idempotency_key
    ) returning id into v_ag_id;
    return jsonb_build_object('agreementId', v_ag_id, 'status', 'proposed');
  end if;

  if w.revision <> p_revision then return null; end if;

  if p_action = 'accept' then
    select * into ag from public.live_supply_agreements
      where id=p_agreement and world_id=p_world and status='proposed'
      for update;
    if not found or ag.proposer_id = p_actor or (p_actor <> ag.buyer_id and p_actor <> ag.seller_id) then
      return null;
    end if;
    if not exists(select 1 from public.live_members where world_id=p_world and user_id=ag.proposer_id) then
      return null;
    end if;
    q := public.live_freight_quote(p_world, ag.seller_id, ag.buyer_id, 'amber');
    if q is null then return null; end if;
    v_freight_per_unit := (q->>'fee')::integer;
    v_fee_per_unit := (ag.unit_price * 5 + 999) / 1000;
    v_escrow_required := ag.quantity_per_delivery * (ag.unit_price + v_freight_per_unit + v_fee_per_unit);
    v_due_at := clock_timestamp() + make_interval(hours => ag.interval_hours);
    update public.live_supply_agreements
      set status='active', activated_at=now()
      where id=ag.id;
    insert into public.live_supply_obligations(
      agreement_id, world_id, buyer_id, seller_id, period_number,
      quantity_required, unit_price, freight_per_unit, fee_per_unit,
      escrow_required, status, due_at, grace_until
    ) values (
      ag.id, p_world, ag.buyer_id, ag.seller_id, 1,
      ag.quantity_per_delivery, ag.unit_price, v_freight_per_unit, v_fee_per_unit,
      v_escrow_required, 'funding_required', v_due_at, v_due_at + make_interval(hours => ag.grace_hours)
    ) returning id into v_ob_id;
    return jsonb_build_object('agreementId', ag.id, 'obligationId', v_ob_id, 'periodNumber', 1, 'status', 'active');
  end if;

  if p_action = 'cancel' then
    select * into ag from public.live_supply_agreements
      where id=p_agreement and world_id=p_world and status in ('proposed','active')
      for update;
    if not found or (p_actor <> ag.buyer_id and p_actor <> ag.seller_id) then return null; end if;
    if ag.status = 'active' then
      select * into ob from public.live_supply_obligations
        where agreement_id=ag.id and status in ('funding_required','funded')
        order by period_number desc limit 1
        for update;
      if found then
        if ob.grace_until <= clock_timestamp() then return null; end if;
        if ob.status = 'funded' and ob.escrow_funded > 0 then
          select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=ag.buyer_id;
          old_b_money := (old_b->'s'->>'money')::numeric;
          new_b_money := (p_parks->ag.buyer_id::text->'s'->>'money')::numeric;
          if old_b_money is null or new_b_money is null
             or old_b_money::text in ('NaN','Infinity','-Infinity')
             or new_b_money::text in ('NaN','Infinity','-Infinity')
             or abs(new_b_money - (old_b_money + ob.escrow_funded)) > 0.000001 then
            return null;
          end if;
          if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;
          insert into public.live_economic_events(
            world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
          ) values (
            p_world, 'supply_cancel_refund', ag.buyer_id, ag.seller_id, 'supply_obligation', ob.id,
            'amber', ob.quantity_required - ob.quantity_delivered, ob.escrow_funded, 'escrow_release'
          );
        end if;
        update public.live_asset_reservations
          set status='released', released_at=now()
          where world_id=p_world and source_kind='supply_obligation' and source_id=ob.id and status='active';
        update public.live_supply_obligations
          set status='cancelled', escrow_funded=0, resolved_at=now()
          where id=ob.id;
      end if;
    end if;
    update public.live_supply_agreements set status='cancelled', closed_at=now() where id=ag.id;
    return jsonb_build_object('agreementId', ag.id, 'status', 'cancelled');
  end if;

  if p_action = 'fund' then
    select * into ob from public.live_supply_obligations
      where id=p_obligation and world_id=p_world and status='funding_required'
      for update;
    if not found or p_actor <> ob.buyer_id or clock_timestamp() >= ob.grace_until then return null; end if;
    select * into ag from public.live_supply_agreements where id=ob.agreement_id and status='active' for update;
    if not found then return null; end if;
    select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=ob.buyer_id;
    old_b_money := (old_b->'s'->>'money')::numeric;
    new_b_money := (p_parks->ob.buyer_id::text->'s'->>'money')::numeric;
    if old_b_money is null or new_b_money is null
       or old_b_money::text in ('NaN','Infinity','-Infinity')
       or new_b_money::text in ('NaN','Infinity','-Infinity')
       or old_b_money < ob.escrow_required
       or abs(new_b_money - (old_b_money - ob.escrow_required)) > 0.000001 then
      return null;
    end if;
    if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;
    update public.live_supply_obligations
      set escrow_funded=ob.escrow_required, status='funded'
      where id=ob.id;
    insert into public.live_economic_events(
      world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, unit_price, amount, flow_type
    ) values (
      p_world, 'supply_escrow_lock', ob.buyer_id, ob.seller_id, 'supply_obligation', ob.id,
      'amber', ob.quantity_required, ob.unit_price, ob.escrow_required, 'escrow_lock'
    );
    return jsonb_build_object('agreementId', ag.id, 'obligationId', ob.id, 'status', 'funded', 'escrowFunded', ob.escrow_required);
  end if;

  if p_action = 'deliver' then
    select * into ob from public.live_supply_obligations
      where id=p_obligation and world_id=p_world and status='funded'
      for update;
    if not found or p_actor <> ob.seller_id or clock_timestamp() >= ob.grace_until then return null; end if;
    select * into ag from public.live_supply_agreements where id=ob.agreement_id and status='active' for update;
    if not found then return null; end if;
    v_remaining := ob.quantity_required - ob.quantity_delivered;
    v_qty := array_length(p_sample_ids, 1);
    if v_qty is null or v_qty < 1 or v_qty > v_remaining then return null; end if;
    if not ag.allow_partial and v_qty <> v_remaining then return null; end if;
    select checkpoint into old_s from public.live_checkpoints where world_id=p_world and user_id=ob.seller_id;
    select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=ob.buyer_id;
    new_s := p_parks->ob.seller_id::text;
    new_b := p_parks->ob.buyer_id::text;
    v_samples := public.live_extract_valid_amber(
      p_world, ob.seller_id, old_s, new_s, p_sample_ids, ag.site, ag.min_grade, ag.allow_degraded, true, 'supply_obligation', ob.id
    );
    if v_samples is null then return null; end if;
    v_subtotal := v_qty * ob.unit_price;
    v_freight_total := v_qty * ob.freight_per_unit;
    v_commercial_fee := (v_subtotal * 5 + 500) / 1000;
    v_released_escrow := v_qty * (ob.unit_price + ob.freight_per_unit + ob.fee_per_unit);
    v_buyer_refund := v_released_escrow - (v_subtotal + v_freight_total + v_commercial_fee);
    if v_buyer_refund < 0 or v_released_escrow > ob.escrow_funded then return null; end if;
    old_s_money := (old_s->'s'->>'money')::numeric;
    new_s_money := (new_s->'s'->>'money')::numeric;
    old_b_money := (old_b->'s'->>'money')::numeric;
    new_b_money := (new_b->'s'->>'money')::numeric;
    if old_s_money is null or new_s_money is null or old_b_money is null or new_b_money is null
       or old_s_money::text in ('NaN','Infinity','-Infinity') or new_s_money::text in ('NaN','Infinity','-Infinity')
       or old_b_money::text in ('NaN','Infinity','-Infinity') or new_b_money::text in ('NaN','Infinity','-Infinity')
       or abs(new_s_money - (old_s_money + v_subtotal)) > 0.000001
       or abs(new_b_money - (old_b_money + v_buyer_refund)) > 0.000001 then
      return null;
    end if;
    q := public.live_freight_quote(p_world, ob.seller_id, ob.buyer_id, 'amber');
    if q is null then return null; end if;
    if not public.live_commit_world(p_world, p_revision, p_ticks, p_parks) then return null; end if;
    v_freight_km := (q->>'km')::integer;
    v_arrives_at := now() + make_interval(mins => 2 + (v_freight_km + 99) / 100);
    for v_item in select value from jsonb_array_elements(v_samples) loop
      insert into public.live_shipments(
        world_id, seller_id, buyer_id, kind, cargo, price, fee, km, arrives_at, source_kind, source_id
      ) values (
        p_world, ob.seller_id, ob.buyer_id, 'amber', v_item->'cargo', ob.unit_price, ob.freight_per_unit, v_freight_km,
        v_arrives_at, 'supply_obligation', ob.id
      ) returning id into v_sh_id;
      v_shipment_ids := v_shipment_ids || jsonb_build_array(v_sh_id);
    end loop;
    v_new_delivered := ob.quantity_delivered + v_qty;
    v_fulfilled := (v_new_delivered = ob.quantity_required);
    update public.live_supply_obligations
      set quantity_delivered = v_new_delivered,
          escrow_funded = escrow_funded - v_released_escrow,
          shipment_ids = shipment_ids || v_shipment_ids,
          status = case when v_fulfilled then 'fulfilled' else 'funded' end,
          resolved_at = case when v_fulfilled then now() else resolved_at end
      where id = ob.id;
    insert into public.live_economic_events(
      world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, unit_price, amount, flow_type
    ) values
      (p_world, 'supply_delivery', ob.buyer_id, ob.seller_id, 'supply_obligation', ob.id, 'amber', v_qty, ob.unit_price, v_subtotal, 'transfer'),
      (p_world, 'commercial_fee', ob.buyer_id, null, 'supply_obligation', ob.id, 'amber', v_qty, null, v_commercial_fee, 'sink'),
      (p_world, 'freight_fee', ob.buyer_id, null, 'supply_obligation', ob.id, 'amber', v_qty, ob.freight_per_unit, v_freight_total, 'sink');
    if v_buyer_refund > 0 then
      insert into public.live_economic_events(
        world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
      ) values (
        p_world, 'supply_escrow_refund', ob.buyer_id, 'supply_obligation', ob.id, 'amber', v_qty, v_buyer_refund, 'escrow_release'
      );
    end if;
    if v_fulfilled then
      v_completed := ag.completed_deliveries + 1;
      if v_completed >= ag.total_deliveries then
        update public.live_supply_agreements
          set completed_deliveries = v_completed, status = 'completed', closed_at = now()
          where id = ag.id;
      else
        update public.live_supply_agreements
          set completed_deliveries = v_completed
          where id = ag.id;
        v_next_due := greatest(clock_timestamp(), ob.due_at) + make_interval(hours => ag.interval_hours);
        insert into public.live_supply_obligations(
          agreement_id, world_id, buyer_id, seller_id, period_number,
          quantity_required, unit_price, freight_per_unit, fee_per_unit,
          escrow_required, status, due_at, grace_until
        ) values (
          ag.id, p_world, ag.buyer_id, ag.seller_id, ob.period_number + 1,
          ag.quantity_per_delivery, ag.unit_price, ob.freight_per_unit, ob.fee_per_unit,
          ag.quantity_per_delivery * (ag.unit_price + ob.freight_per_unit + ob.fee_per_unit),
          'funding_required', v_next_due, v_next_due + make_interval(hours => ag.grace_hours)
        )
        on conflict (agreement_id, period_number) do nothing
        returning id into v_next_ob_id;
      end if;
    end if;
    return jsonb_build_object(
      'agreementId', ag.id,
      'obligationId', ob.id,
      'status', case when v_fulfilled then 'fulfilled' else 'funded' end,
      'shipmentIds', v_shipment_ids,
      'buyerRefund', v_buyer_refund,
      'nextObligationId', v_next_ob_id
    );
  end if;

  return null;
end $$;

-- 7. Economy expiry & default reconciliation.
create function public.live_reconcile_economy(p_world uuid, p_actor uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  w public.live_worlds%rowtype;
  po public.live_purchase_orders%rowtype;
  pr public.live_commercial_proposals%rowtype;
  ob public.live_supply_obligations%rowtype;
  parks jsonb;
  buyer_key text;
  t timestamptz := clock_timestamp();
  changed integer := 0;
  cash_changed integer := 0;
begin
  select * into w from public.live_worlds where id=p_world for update;
  if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then
    return -1;
  end if;
  select jsonb_object_agg(c.user_id::text, c.checkpoint) into parks
    from public.live_checkpoints c
    join public.live_members m on m.world_id = c.world_id and m.user_id = c.user_id
    where c.world_id = p_world;

  for po in
    select * from public.live_purchase_orders
    where world_id=p_world and status='open' and expires_at <= t
    order by expires_at, id
    for update
  loop
    if po.escrow_remaining > 0 then
      buyer_key := po.buyer_id::text;
      if parks is null or parks->buyer_key is null then
        if not exists (select 1 from public.live_members where world_id=p_world and user_id=po.buyer_id) then
          insert into public.live_economic_events(
            world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
          ) values (
            p_world, 'member_departed_forfeit', po.buyer_id, 'purchase_order', po.id,
            'amber', po.quantity - po.filled_quantity, po.escrow_remaining, 'sink'
          );
        else
          raise exception 'Missing checkpoint for PO expiry refund';
        end if;
      else
        parks := jsonb_set(parks, array[buyer_key], public.live_adjust_contract_cash(parks->buyer_key, po.escrow_remaining));
        cash_changed := cash_changed + 1;
        insert into public.live_economic_events(
          world_id, event_type, actor_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
        ) values (
          p_world, 'po_expiry_refund', po.buyer_id, 'purchase_order', po.id,
          'amber', po.quantity - po.filled_quantity, po.escrow_remaining, 'escrow_release'
        );
      end if;
    end if;
    update public.live_purchase_orders
      set status='expired', escrow_remaining=0, closed_at=t
      where id=po.id;
    changed := changed + 1;
  end loop;

  for pr in
    select * from public.live_commercial_proposals
    where world_id=p_world and status='open' and expires_at <= t
    order by expires_at, id
    for update
  loop
    if pr.escrow_amount > 0 then
      buyer_key := pr.buyer_id::text;
      if parks is null or parks->buyer_key is null then
        if not exists (select 1 from public.live_members where world_id=p_world and user_id=pr.buyer_id) then
          insert into public.live_economic_events(
            world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
          ) values (
            p_world, 'member_departed_forfeit', pr.buyer_id, pr.seller_id, 'proposal', pr.id,
            'amber', pr.quantity, pr.escrow_amount, 'sink'
          );
        else
          raise exception 'Missing checkpoint for proposal expiry refund';
        end if;
      else
        parks := jsonb_set(parks, array[buyer_key], public.live_adjust_contract_cash(parks->buyer_key, pr.escrow_amount));
        cash_changed := cash_changed + 1;
        insert into public.live_economic_events(
          world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
        ) values (
          p_world, 'proposal_expiry_refund', pr.buyer_id, pr.seller_id, 'proposal', pr.id,
          'amber', pr.quantity, pr.escrow_amount, 'escrow_release'
        );
      end if;
    end if;
    update public.live_asset_reservations
      set status='released', released_at=t
      where world_id=p_world and source_kind='proposal' and source_id=pr.id and status='active';
    update public.live_commercial_proposals
      set status='expired', resolved_at=t
      where id=pr.id;
    changed := changed + 1;
  end loop;

  for ob in
    select * from public.live_supply_obligations
    where world_id=p_world and status in ('funding_required','funded') and grace_until <= t
    order by grace_until, id
    for update
  loop
    if ob.status = 'funding_required' then
      update public.live_supply_obligations
        set status='buyer_default', resolved_at=t
        where id=ob.id;
      update public.live_supply_agreements
        set status='defaulted', closed_at=t
        where id=ob.agreement_id and status='active';
      insert into public.live_economic_events(
        world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
      ) values (
        p_world, 'supply_buyer_default', ob.buyer_id, ob.seller_id, 'supply_obligation', ob.id,
        'amber', ob.quantity_required, 0, 'transfer'
      );
    else
      if ob.escrow_funded > 0 then
        buyer_key := ob.buyer_id::text;
        if parks is null or parks->buyer_key is null then
          if not exists (select 1 from public.live_members where world_id=p_world and user_id=ob.buyer_id) then
            insert into public.live_economic_events(
              world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
            ) values (
              p_world, 'member_departed_forfeit', ob.buyer_id, ob.seller_id, 'supply_obligation', ob.id,
              'amber', ob.quantity_required - ob.quantity_delivered, ob.escrow_funded, 'sink'
            );
          else
            raise exception 'Missing checkpoint for supply default refund';
          end if;
        else
          parks := jsonb_set(parks, array[buyer_key], public.live_adjust_contract_cash(parks->buyer_key, ob.escrow_funded));
          cash_changed := cash_changed + 1;
          insert into public.live_economic_events(
            world_id, event_type, actor_id, counterparty_id, source_kind, source_id, asset_kind, quantity, amount, flow_type
          ) values (
            p_world, 'supply_default_refund', ob.buyer_id, ob.seller_id, 'supply_obligation', ob.id,
            'amber', ob.quantity_required - ob.quantity_delivered, ob.escrow_funded, 'escrow_release'
          );
        end if;
      end if;
      update public.live_asset_reservations
        set status='released', released_at=t
        where world_id=p_world and source_kind='supply_obligation' and source_id=ob.id and status='active';
      update public.live_supply_obligations
        set status='supplier_default', escrow_funded=0, resolved_at=t
        where id=ob.id;
      update public.live_supply_agreements
        set status='defaulted', closed_at=t
        where id=ob.agreement_id and status='active';
    end if;
    changed := changed + 1;
  end loop;

  if changed > 0 then
    if cash_changed > 0 then
      if parks is not null and not exists (
        select 1 from public.live_members m where m.world_id=p_world and not (parks ? m.user_id::text)
      ) then
        if not public.live_commit_world(p_world, w.revision, w.ticks, parks) then
          raise exception 'Economy reconciliation conflict';
        end if;
      else
        update public.live_checkpoints c
          set checkpoint = parks->c.user_id::text,
              revision = w.revision + 1,
              saved_at = now()
          where c.world_id = p_world
            and parks ? c.user_id::text
            and c.checkpoint is distinct from (parks->c.user_id::text);
        update public.live_worlds set revision = w.revision + 1 where id = p_world;
      end if;
    else
      update public.live_worlds set revision = w.revision + 1 where id = p_world;
    end if;
  end if;
  return changed;
end $$;

-- 8. Update live_load_world to expose next_economy_deadline.
create or replace function public.live_load_world(p_world uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', w.id, 'name', w.name, 'ticks', w.ticks, 'revision', w.revision,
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

-- 9. Function permissions (service_role only).
revoke all on function
  public.live_extract_valid_amber(uuid,uuid,jsonb,jsonb,bigint[],text,integer,boolean,boolean,text,uuid),
  public.live_create_purchase_order(uuid,uuid,bigint,bigint,jsonb,text,integer,boolean,integer,integer,integer,integer,text),
  public.live_fill_purchase_order(uuid,uuid,uuid,bigint,bigint,jsonb,bigint[],integer,text),
  public.live_cancel_purchase_order(uuid,uuid,uuid,bigint,bigint,jsonb),
  public.live_create_proposal(uuid,uuid,uuid,uuid,uuid,bigint,bigint,jsonb,text,integer,boolean,integer,integer,bigint[],integer,text,text),
  public.live_respond_proposal(uuid,uuid,uuid,text,bigint,bigint,jsonb,bigint[],text,integer,boolean,integer,integer,integer,text,text),
  public.live_supply_action(uuid,uuid,text,bigint,bigint,jsonb,uuid,uuid,uuid,uuid,text,integer,boolean,integer,integer,integer,integer,integer,boolean,bigint[],text),
  public.live_reconcile_economy(uuid,uuid)
from public, anon, authenticated;

grant execute on function
  public.live_extract_valid_amber(uuid,uuid,jsonb,jsonb,bigint[],text,integer,boolean,boolean,text,uuid),
  public.live_create_purchase_order(uuid,uuid,bigint,bigint,jsonb,text,integer,boolean,integer,integer,integer,integer,text),
  public.live_fill_purchase_order(uuid,uuid,uuid,bigint,bigint,jsonb,bigint[],integer,text),
  public.live_cancel_purchase_order(uuid,uuid,uuid,bigint,bigint,jsonb),
  public.live_create_proposal(uuid,uuid,uuid,uuid,uuid,bigint,bigint,jsonb,text,integer,boolean,integer,integer,bigint[],integer,text,text),
  public.live_respond_proposal(uuid,uuid,uuid,text,bigint,bigint,jsonb,bigint[],text,integer,boolean,integer,integer,integer,text,text),
  public.live_supply_action(uuid,uuid,text,bigint,bigint,jsonb,uuid,uuid,uuid,uuid,text,integer,boolean,integer,integer,integer,integer,integer,boolean,bigint[],text),
  public.live_reconcile_economy(uuid,uuid)
to service_role;
