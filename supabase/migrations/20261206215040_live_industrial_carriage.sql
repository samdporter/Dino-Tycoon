create function public.live_take_industrial_carriage(p_world uuid,p_actor uuid,p_shipment uuid,p_revision bigint,p_ticks bigint,p_capacity integer,p_cost integer,p_parks jsonb)
returns boolean language plpgsql set search_path='' as $$
declare sh public.live_shipments%rowtype; old_park jsonb; balance numeric; today numeric; vehicles integer; depot_count integer; active_count integer;
begin
 perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return false; end if;
 select * into sh from public.live_shipments where id=p_shipment and world_id=p_world and carrier_id is null
  and p_actor not in(buyer_id,seller_id) and arrives_at>now() and collected_at is null for update;
 if not found or p_capacity is null or p_capacity not between 1 and 20 or p_cost is distinct from greatest(1,sh.fee/5) then return false; end if;
 select checkpoint into old_park from public.live_checkpoints where world_id=p_world and user_id=p_actor;
 -- The simulation validates live road connectivity and power. Independently
 -- enforce persisted fleet inventory, physical premises and occupied slots.
 select count(*) into depot_count from jsonb_array_elements(old_park->'s'->'objects') o where o->>'type'='live_freight_depot';
 vehicles:=coalesce((old_park->'s'->'liveIndustry'->>'fleet')::integer,0);
 if p_capacity>least(20,vehicles,2*depot_count) then return false; end if;
 if sh.kind='egg' and not exists(select 1 from jsonb_array_elements(old_park->'s'->'objects') o where o->>'type'='live_cold_store') then return false; end if;
 if sh.kind='dinosaur' and not exists(select 1 from jsonb_array_elements(old_park->'s'->'objects') o where o->>'type'='live_livestock_terminal') then return false; end if;
 select count(*) into active_count from public.live_shipments where world_id=p_world and carrier_id=p_actor and arrives_at>now();
 if active_count>=p_capacity then return false; end if;
 balance:=(old_park->'s'->>'money')::numeric;
 if balance is null or balance<p_cost or (p_parks->p_actor::text) is distinct from old_park then return false; end if;
 p_parks:=jsonb_set(p_parks,array[p_actor::text,'s','money'],to_jsonb(balance-p_cost),false);
 today:=(old_park->'s'->'finance'->'today'->>'other')::numeric;
 if today is not null then
  p_parks:=jsonb_set(p_parks,array[p_actor::text,'s','finance','today','other'],to_jsonb(today-p_cost),false);
 end if;
 if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
 update public.live_shipments set carrier_id=p_actor where id=sh.id;
 return true;
end $$;
revoke all on function public.live_take_industrial_carriage(uuid,uuid,uuid,bigint,bigint,integer,integer,jsonb) from public,anon,authenticated;
grant execute on function public.live_take_industrial_carriage(uuid,uuid,uuid,bigint,bigint,integer,integer,jsonb) to service_role;
