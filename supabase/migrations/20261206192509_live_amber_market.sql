-- Extend the existing marketplace without invalidating dinosaur offers.
-- Historical column names animal_id/new_animal_id/species/animal_name are
-- generic asset identifiers and display fields for amber listings.
alter table public.live_sale_offers
  add column asset_kind text not null default 'dinosaur' check (asset_kind in ('dinosaur','amber')),
  add column asset_metadata jsonb,
  add constraint live_sale_asset_metadata check (
    (asset_kind='dinosaur' and asset_metadata is null) or
    (asset_kind='amber' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object'
      and asset_metadata ?& array['site','grade','day','degraded'])
  );

create or replace function public.live_accept_sale(p_world uuid,p_buyer uuid,p_offer uuid,p_revision bigint,p_ticks bigint,p_parks jsonb,p_new_animal bigint)
returns boolean language plpgsql security invoker set search_path='' as $$
declare o public.live_sale_offers%rowtype;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return false; end if;
  select * into o from public.live_sale_offers where id=p_offer and world_id=p_world and status='open' and asset_kind='dinosaur' for update;
  if not found or o.seller_id=p_buyer or p_new_animal is null or p_new_animal<=0 then return false; end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then return false; end if;
  -- Check that the staged seller no longer has the listed ID and the staged
  -- buyer has the new ID and matching species. Simulation validation is server-side.
  if exists(select 1 from jsonb_array_elements(p_parks->o.seller_id::text->'s'->'animals') a where a->>'id'=o.animal_id::text)
     or not exists(select 1 from jsonb_array_elements(p_parks->p_buyer::text->'s'->'animals') a where a->>'id'=p_new_animal::text and a->>'species'=o.species)
  then return false; end if;
  if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
  update public.live_sale_offers set status='sold',buyer_id=p_buyer,new_animal_id=p_new_animal,closed_at=now() where id=p_offer;
  return true;
end $$;

create function public.live_create_amber_sale(p_world uuid,p_seller uuid,p_revision bigint,p_sample bigint,p_price integer)
returns uuid language plpgsql security invoker set search_path='' as $$
declare v_sample jsonb; v_id uuid; v_metadata jsonb;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return null; end if;
  select a into v_sample from public.live_checkpoints c,
    lateral jsonb_array_elements(c.checkpoint->'s'->'research'->'samples') a
    where c.world_id=p_world and c.user_id=p_seller and a->>'id'=p_sample::text;
  if v_sample is null then return null; end if;
  if (select count(*) from public.live_sale_offers where world_id=p_world and seller_id=p_seller and status='open') >= 20 then return null; end if;
  v_metadata:=jsonb_build_object('site',v_sample->'site','grade',v_sample->'grade','day',v_sample->'day','degraded',coalesce(v_sample->'degraded','false'::jsonb));
  insert into public.live_sale_offers(world_id,seller_id,animal_id,species,animal_name,price,asset_kind,asset_metadata)
    values(p_world,p_seller,p_sample,v_sample->>'site','Amber · grade '||(v_sample->>'grade'),p_price,'amber',v_metadata)
    on conflict (world_id,seller_id,animal_id) where status='open' do nothing
    returning id into v_id;
  return v_id;
end $$;

create function public.live_accept_amber_sale(p_world uuid,p_buyer uuid,p_offer uuid,p_revision bigint,p_ticks bigint,p_parks jsonb,p_new_sample bigint)
returns boolean language plpgsql security invoker set search_path='' as $$
declare o public.live_sale_offers%rowtype; v_sample jsonb;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return false; end if;
  select * into o from public.live_sale_offers where id=p_offer and world_id=p_world and status='open' and asset_kind='amber' for update;
  if not found or o.seller_id=p_buyer or p_new_sample is null or p_new_sample<=0 then return false; end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then return false; end if;
  if exists(select 1 from jsonb_array_elements(p_parks->o.seller_id::text->'s'->'research'->'samples') a where a->>'id'=o.animal_id::text) then return false; end if;
  select a into v_sample from jsonb_array_elements(p_parks->p_buyer::text->'s'->'research'->'samples') a where a->>'id'=p_new_sample::text;
  if v_sample is null or jsonb_build_object('site',v_sample->'site','grade',v_sample->'grade','day',v_sample->'day','degraded',coalesce(v_sample->'degraded','false'::jsonb)) is distinct from o.asset_metadata then return false; end if;
  if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
  update public.live_sale_offers set status='sold',buyer_id=p_buyer,new_animal_id=p_new_sample,closed_at=now() where id=p_offer;
  return true;
end $$;
revoke all on function public.live_create_amber_sale(uuid,uuid,bigint,bigint,integer) from public,anon,authenticated;
revoke all on function public.live_accept_amber_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.live_create_amber_sale(uuid,uuid,bigint,bigint,integer) to service_role;
grant execute on function public.live_accept_amber_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint) to service_role;
