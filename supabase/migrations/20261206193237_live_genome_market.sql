-- Non-exclusive genome snapshots use the existing marketplace and receipt ledger.
alter table public.live_sale_offers
  alter column animal_id drop not null,
  drop constraint live_sale_offers_asset_kind_check,
  drop constraint live_sale_asset_metadata,
  drop constraint live_sale_offers_check1,
  add constraint live_sale_offers_asset_kind_check check(asset_kind in ('dinosaur','amber','genome')),
  add constraint live_sale_asset_id check ((asset_kind='genome') = (animal_id is null)),
  add constraint live_sale_asset_metadata check (
    (asset_kind='dinosaur' and asset_metadata is null) or
    (asset_kind='amber' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object' and asset_metadata ?& array['site','grade','day','degraded']) or
    (asset_kind='genome' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object' and asset_metadata ? 'quality' and jsonb_typeof(asset_metadata->'quality')='number' and (asset_metadata->>'quality')::numeric between 50 and 100)
  ),
  add constraint live_sale_completion check (
    (status='sold' and buyer_id is not null and ((asset_kind='genome') = (new_animal_id is null)))
    or (status<>'sold' and buyer_id is null and new_animal_id is null)
  );
create unique index live_one_open_genome_per_species on public.live_sale_offers(world_id,seller_id,species) where status='open' and asset_kind='genome';

create function public.live_create_genome_sale(p_world uuid,p_seller uuid,p_revision bigint,p_species text,p_name text,p_price integer)
returns uuid language plpgsql security invoker set search_path='' as $$
declare q numeric; v_id uuid;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return null; end if;
  select (checkpoint->'s'->'research'->'genomes'->>p_species)::numeric into q
    from public.live_checkpoints where world_id=p_world and user_id=p_seller;
  if q is null or q<50 or q>100 then return null; end if;
  if (select count(*) from public.live_sale_offers where world_id=p_world and seller_id=p_seller and status='open')>=20 then return null; end if;
  insert into public.live_sale_offers(world_id,seller_id,species,animal_name,price,asset_kind,asset_metadata)
    values(p_world,p_seller,p_species,p_name,p_price,'genome',jsonb_build_object('quality',q))
    on conflict(world_id,seller_id,species) where status='open' and asset_kind='genome' do nothing
    returning id into v_id;
  return v_id;
end $$;

create function public.live_accept_genome_sale(p_world uuid,p_buyer uuid,p_offer uuid,p_revision bigint,p_ticks bigint,p_parks jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare o public.live_sale_offers%rowtype; q numeric; seller_q numeric; buyer_q numeric; old_buyer_q numeric;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return false; end if;
  select * into o from public.live_sale_offers where id=p_offer and world_id=p_world and status='open' and asset_kind='genome' for update;
  if not found or o.seller_id=p_buyer then return false; end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then return false; end if;
  q:=(o.asset_metadata->>'quality')::numeric;
  seller_q:=(p_parks->o.seller_id::text->'s'->'research'->'genomes'->>o.species)::numeric;
  buyer_q:=(p_parks->p_buyer::text->'s'->'research'->'genomes'->>o.species)::numeric;
  select (checkpoint->'s'->'research'->'genomes'->>o.species)::numeric into old_buyer_q from public.live_checkpoints where world_id=p_world and user_id=p_buyer;
  if seller_q is null or seller_q<q or buyer_q is distinct from q or old_buyer_q is null or old_buyer_q>=q then return false; end if;
  if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
  update public.live_sale_offers set status='sold',buyer_id=p_buyer,closed_at=now() where id=p_offer;
  return true;
end $$;
revoke all on function public.live_create_genome_sale(uuid,uuid,bigint,text,text,integer) from public,anon,authenticated;
revoke all on function public.live_accept_genome_sale(uuid,uuid,uuid,bigint,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.live_create_genome_sale(uuid,uuid,bigint,text,text,integer) to service_role;
grant execute on function public.live_accept_genome_sale(uuid,uuid,uuid,bigint,bigint,jsonb) to service_role;
