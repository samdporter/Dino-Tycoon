create table public.live_shipments (
  id uuid primary key references public.live_sale_offers(id) on delete cascade,
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  seller_id uuid not null,
  buyer_id uuid not null,
  kind text not null check(kind in ('amber','egg','dinosaur')),
  cargo jsonb not null check(jsonb_typeof(cargo)='object'),
  price integer not null check(price>0),
  fee integer not null check(fee>0),
  km integer not null check(km>0),
  dispatched_at timestamptz not null default now(),
  arrives_at timestamptz not null,
  collected_at timestamptz,
  carrier_id uuid,
  carrier_paid_at timestamptz,
  check(buyer_id<>seller_id),
  check(carrier_id is null or (carrier_id<>buyer_id and carrier_id<>seller_id)),
  check(arrives_at>dispatched_at),
  check(collected_at is null or collected_at>=arrives_at),
  check(carrier_paid_at is null or (carrier_id is not null and carrier_paid_at>=arrives_at))
);
create index live_shipments_world_arrival on public.live_shipments(world_id,arrives_at);
alter table public.live_shipments enable row level security;
revoke all on public.live_shipments from public,anon,authenticated;
grant select,insert,update on public.live_shipments to service_role;

alter table public.live_sale_offers drop constraint live_sale_offers_status_check;
alter table public.live_sale_offers add constraint live_sale_offers_status_check check(status in ('open','cancelled','sold','shipping'));

create function public.live_cargo_at(p_park jsonb,p_kind text,p_id bigint)
returns jsonb language sql immutable set search_path='' as $$
 select a from jsonb_array_elements(case p_kind
   when 'amber' then p_park->'s'->'research'->'samples'
   when 'egg' then p_park->'s'->'research'->'eggs'
   when 'dinosaur' then p_park->'s'->'animals' end) a where a->>'id'=p_id::text limit 1
$$;

create function public.live_dispatch_shipment(p_world uuid,p_buyer uuid,p_offer uuid,p_revision bigint,p_ticks bigint,p_parks jsonb,p_cargo jsonb,p_fee integer)
returns boolean language plpgsql set search_path='' as $$
declare o public.live_sale_offers%rowtype; q jsonb; source jsonb; old_b jsonb; old_s jsonb; k text;
begin
 perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found then return false; end if;
 select * into o from public.live_sale_offers where id=p_offer and world_id=p_world and status='open' for update;
 if not found or o.seller_id=p_buyer or o.asset_kind not in ('amber','egg','dinosaur') then return false; end if;
 if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then return false; end if;
 q:=public.live_freight_quote(p_world,o.seller_id,p_buyer,o.asset_kind);
 if p_fee is distinct from (q->>'fee')::integer or jsonb_typeof(p_cargo) is distinct from 'object' then return false; end if;
 select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p_buyer;
 select checkpoint into old_s from public.live_checkpoints where world_id=p_world and user_id=o.seller_id;
 source:=public.live_cargo_at(old_s,o.asset_kind,o.animal_id);
 if source is null or public.live_cargo_at(p_parks->o.seller_id::text,o.asset_kind,o.animal_id) is not null then return false; end if;
 if o.asset_kind='amber' then
   if p_cargo is distinct from o.asset_metadata or p_cargo is distinct from jsonb_build_object('site',source->'site','grade',source->'grade','day',source->'day','degraded',coalesce(source->'degraded','false'::jsonb)) then return false; end if;
 elsif o.asset_kind='egg' then
   if public.live_egg_metadata(p_cargo) is distinct from o.asset_metadata or public.live_egg_metadata(source) is distinct from o.asset_metadata
      or source->'t' is distinct from p_cargo->'t' or source->'total' is distinct from p_cargo->'total'
      or coalesce(source->'cold','0'::jsonb) is distinct from p_cargo->'cold' or coalesce(source->'ca','0'::jsonb) is distinct from p_cargo->'ca' then return false; end if;
 else
   if p_cargo->>'species' is distinct from o.species or source->>'species' is distinct from o.species or p_cargo->>'lineageId' is null then return false; end if;
   foreach k in array array['species','name','sex','age','baby','genomeQ','health','hunger','thirst','energy','happiness','lineageId','parentIds','traits'] loop
     if source->k is distinct from p_cargo->k then return false; end if;
   end loop;
 end if;
 if (old_b->'s'->>'money')::numeric < o.price+p_fee
    or abs((p_parks->p_buyer::text->'s'->>'money')::numeric-((old_b->'s'->>'money')::numeric-o.price-p_fee))>0.000001
    or abs((p_parks->o.seller_id::text->'s'->>'money')::numeric-((old_s->'s'->>'money')::numeric+o.price))>0.000001
    or p_parks->p_buyer::text->'s'->>'money' is null or p_parks->o.seller_id::text->'s'->>'money' is null then return false; end if;
 if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
 insert into public.live_shipments(id,world_id,seller_id,buyer_id,kind,cargo,price,fee,km,arrives_at)
 values(o.id,p_world,o.seller_id,p_buyer,o.asset_kind,p_cargo,o.price,p_fee,(q->>'km')::integer,
 now()+make_interval(mins=>2+((q->>'km')::integer+99)/100));
 update public.live_sale_offers set status='shipping',closed_at=now(),freight_fee=p_fee,freight_km=(q->>'km')::integer where id=o.id;
 return true;
end $$;

create function public.live_collect_shipment(p_world uuid,p_buyer uuid,p_shipment uuid,p_revision bigint,p_ticks bigint,p_parks jsonb,p_new_asset bigint)
returns boolean language plpgsql set search_path='' as $$
declare sh public.live_shipments%rowtype; received jsonb; old_b jsonb; k text;
begin
 perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found then return false; end if;
 select * into sh from public.live_shipments where id=p_shipment and world_id=p_world and buyer_id=p_buyer and collected_at is null and arrives_at<=now() for update;
 if not found or p_new_asset is null or p_new_asset<=0 then return false; end if;
 if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then return false; end if;
 select checkpoint into old_b from public.live_checkpoints where world_id=p_world and user_id=p_buyer;
 if public.live_cargo_at(old_b,sh.kind,p_new_asset) is not null then return false; end if;
 received:=public.live_cargo_at(p_parks->p_buyer::text,sh.kind,p_new_asset);
 if received is null or (p_parks->p_buyer::text->'s'->>'money')::numeric is distinct from (old_b->'s'->>'money')::numeric then return false; end if;
 foreach k in array array(select jsonb_object_keys(sh.cargo)) loop
   if received->k is distinct from sh.cargo->k then return false; end if;
 end loop;
 if sh.kind='egg' and (received->'paid' is distinct from '0'::jsonb or received->'guaranteed' is distinct from 'false'::jsonb) then return false; end if;
 if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
 update public.live_shipments set collected_at=now() where id=sh.id;
 update public.live_sale_offers set status='sold',buyer_id=p_buyer,new_animal_id=p_new_asset,closed_at=now() where id=sh.id and status='shipping';
 if not found then raise exception 'Shipment listing inconsistent'; end if;
 return true;
end $$;

create function public.live_take_carriage(p_world uuid,p_actor uuid,p_shipment uuid)
returns boolean language plpgsql set search_path='' as $$
begin
 perform 1 from public.live_worlds where id=p_world for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return false; end if;
 if (select count(*) from public.live_shipments where world_id=p_world and carrier_id=p_actor and arrives_at>now())>=3 then return false; end if;
 update public.live_shipments set carrier_id=p_actor where id=p_shipment and world_id=p_world
   and carrier_id is null and p_actor not in (buyer_id,seller_id) and arrives_at>now() and collected_at is null;
 return found;
end $$;

create function public.live_pay_carriage(p_world uuid,p_actor uuid,p_shipment uuid,p_revision bigint,p_ticks bigint,p_parks jsonb)
returns boolean language plpgsql set search_path='' as $$
declare sh public.live_shipments%rowtype; balance numeric;
begin
 perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return false; end if;
 select * into sh from public.live_shipments where id=p_shipment and world_id=p_world and carrier_id=p_actor and carrier_paid_at is null and arrives_at<=now() for update;
 if not found then return false; end if;
 balance:=(p_parks->p_actor::text->'s'->>'money')::numeric;
 if balance is null then return false; end if;
 p_parks:=jsonb_set(p_parks,array[p_actor::text,'s','money'],to_jsonb(balance+sh.fee/2),false);
 if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
 update public.live_shipments set carrier_paid_at=now() where id=sh.id;
 return true;
end $$;

revoke all on function public.live_cargo_at(jsonb,text,bigint),public.live_dispatch_shipment(uuid,uuid,uuid,bigint,bigint,jsonb,jsonb,integer),public.live_collect_shipment(uuid,uuid,uuid,bigint,bigint,jsonb,bigint),public.live_take_carriage(uuid,uuid,uuid),public.live_pay_carriage(uuid,uuid,uuid,bigint,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.live_cargo_at(jsonb,text,bigint),public.live_dispatch_shipment(uuid,uuid,uuid,bigint,bigint,jsonb,jsonb,integer),public.live_collect_shipment(uuid,uuid,uuid,bigint,bigint,jsonb,bigint),public.live_take_carriage(uuid,uuid,uuid),public.live_pay_carriage(uuid,uuid,uuid,bigint,bigint,jsonb) to service_role;
