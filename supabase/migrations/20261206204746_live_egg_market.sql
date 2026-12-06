-- Eggs use the existing market and receipt ledger.
alter table public.live_sale_offers
  drop constraint live_sale_offers_asset_kind_check,
  drop constraint live_sale_asset_metadata,
  add constraint live_sale_offers_asset_kind_check check(asset_kind in ('dinosaur','amber','genome','egg')),
  add constraint live_sale_asset_metadata check (
    (asset_kind='dinosaur' and asset_metadata is null) or
    (asset_kind='amber' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object' and asset_metadata ?& array['site','grade','day','degraded']) or
    (asset_kind='genome' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object' and asset_metadata ? 'quality' and jsonb_typeof(asset_metadata->'quality')='number' and (asset_metadata->>'quality')::numeric between 50 and 100) or
    (asset_kind='egg' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object' and
      asset_metadata ?& array['species','lineageId','genomeQ','traits','chance'] and
      jsonb_typeof(asset_metadata->'lineageId')='string' and jsonb_typeof(asset_metadata->'traits')='array' and
      jsonb_typeof(asset_metadata->'genomeQ')='number' and (asset_metadata->>'genomeQ')::numeric between 50 and 100 and
      jsonb_typeof(asset_metadata->'chance')='number' and (asset_metadata->>'chance')::numeric >0 and (asset_metadata->>'chance')::numeric <=1)
  );
create function public.live_egg_metadata(p_egg jsonb) returns jsonb
language sql immutable set search_path='' as $$
 select jsonb_build_object('species',p_egg->'species','lineageId',p_egg->'lineageId',
 'genomeQ',p_egg->'genomeQ','traits',p_egg->'traits','chance',p_egg->'chance');
$$;

create function public.live_create_egg_sale(p_world uuid,p_seller uuid,p_revision bigint,p_egg bigint,p_price integer)
returns uuid language plpgsql set search_path='' as $$
declare e jsonb; offer_id uuid;
begin
 if p_price is null or p_price not between 1 and 1000000 then return null; end if;
 perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found then return null; end if;
 select a into e from public.live_checkpoints c,
 lateral jsonb_array_elements(c.checkpoint->'s'->'research'->'eggs') a
 where c.world_id=p_world and c.user_id=p_seller and a->>'id'=p_egg::text;
 if e is null or e->>'lineageId' is null or jsonb_typeof(e->'genomeQ') is distinct from 'number'
 or jsonb_typeof(e->'traits') is distinct from 'array' or e->'guaranteed' is distinct from 'false'::jsonb
 or coalesce((e->>'waiting')::boolean,false) or coalesce((e->>'t')::numeric,0)<=0 then return null; end if;
 if (select count(*) from public.live_sale_offers where world_id=p_world and seller_id=p_seller and status='open')>=20 then return null; end if;
 insert into public.live_sale_offers(world_id,seller_id,animal_id,species,animal_name,price,asset_kind,asset_metadata)
 values(p_world,p_seller,p_egg,e->>'species','Egg · '||(e->>'species'),p_price,'egg',public.live_egg_metadata(e))
 on conflict(world_id,seller_id,animal_id) where status='open' do nothing returning id into offer_id;
 return offer_id;
end $$;

create function public.live_accept_egg_sale(p_world uuid,p_buyer uuid,p_offer uuid,p_revision bigint,p_ticks bigint,p_parks jsonb,p_new_egg bigint)
returns boolean language plpgsql set search_path='' as $$
declare o public.live_sale_offers%rowtype; source_egg jsonb; received jsonb;
begin
 perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found then return false; end if;
 select * into o from public.live_sale_offers where id=p_offer and world_id=p_world and status='open' and asset_kind='egg' for update;
 if not found or o.seller_id=p_buyer or p_new_egg is null or p_new_egg<=0 then return false; end if;
 if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then return false; end if;
 select a into source_egg from public.live_checkpoints c,
 lateral jsonb_array_elements(c.checkpoint->'s'->'research'->'eggs') a
 where c.world_id=p_world and c.user_id=o.seller_id and a->>'id'=o.animal_id::text;
 if source_egg is null or public.live_egg_metadata(source_egg) is distinct from o.asset_metadata then return false; end if;
 if exists(select 1 from jsonb_array_elements(p_parks->o.seller_id::text->'s'->'research'->'eggs') a
 where a->>'id'=o.animal_id::text or a->>'lineageId'=source_egg->>'lineageId') then return false; end if;
 select a into received from jsonb_array_elements(p_parks->p_buyer::text->'s'->'research'->'eggs') a where a->>'id'=p_new_egg::text;
 if received is null or public.live_egg_metadata(received) is distinct from o.asset_metadata
 or received->'paid' is distinct from '0'::jsonb or received->'guaranteed' is distinct from 'false'::jsonb
 or received->'total' is distinct from source_egg->'total' or coalesce((received->>'t')::numeric,0)<=0
 or (received->>'t')::numeric>(source_egg->>'t')::numeric then return false; end if;
 if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
 update public.live_sale_offers set status='sold',buyer_id=p_buyer,new_animal_id=p_new_egg,closed_at=now() where id=o.id;
 return true;
end $$;
revoke all on function public.live_egg_metadata(jsonb),public.live_create_egg_sale(uuid,uuid,bigint,bigint,integer),public.live_accept_egg_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.live_egg_metadata(jsonb),public.live_create_egg_sale(uuid,uuid,bigint,bigint,integer),public.live_accept_egg_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint) to service_role;
