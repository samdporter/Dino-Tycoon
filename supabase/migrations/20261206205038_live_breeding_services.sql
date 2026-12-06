-- One paid breeding service is a single-use market listing.
alter table public.live_sale_offers
  drop constraint live_sale_offers_asset_kind_check,
  drop constraint live_sale_asset_metadata,
  add constraint live_sale_offers_asset_kind_check check(asset_kind in ('dinosaur','amber','genome','egg','stud')),
  add constraint live_sale_asset_metadata check (
    (asset_kind='dinosaur' and asset_metadata is null) or
    (asset_kind='amber' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object' and asset_metadata ?& array['site','grade','day','degraded']) or
    (asset_kind='genome' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object' and asset_metadata ? 'quality' and jsonb_typeof(asset_metadata->'quality')='number' and (asset_metadata->>'quality')::numeric between 50 and 100) or
    (asset_kind='egg' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object' and
      asset_metadata ?& array['species','lineageId','genomeQ','traits','chance'] and
      jsonb_typeof(asset_metadata->'lineageId')='string' and jsonb_typeof(asset_metadata->'traits')='array' and
      jsonb_typeof(asset_metadata->'genomeQ')='number' and (asset_metadata->>'genomeQ')::numeric between 50 and 100 and
      jsonb_typeof(asset_metadata->'chance')='number' and (asset_metadata->>'chance')::numeric >0 and (asset_metadata->>'chance')::numeric <=1)
    or (asset_kind='stud' and asset_metadata is not null and jsonb_typeof(asset_metadata)='object'
      and asset_metadata ?& array['species','lineageId','genomeQ','name']
      and jsonb_typeof(asset_metadata->'lineageId')='string'
      and jsonb_typeof(asset_metadata->'genomeQ')='number' and (asset_metadata->>'genomeQ')::numeric between 0 and 100)
  );

create function public.live_create_stud_sale(p_world uuid,p_seller uuid,p_revision bigint,p_animal bigint,p_price integer,p_sire jsonb)
returns uuid language plpgsql set search_path='' as $$
declare a jsonb; offer_id uuid;
begin
 if p_price is null or p_price not between 1 and 1000000 then return null; end if;
 perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found then return null; end if;
 select x into a from public.live_checkpoints c,lateral jsonb_array_elements(c.checkpoint->'s'->'animals') x
 where c.world_id=p_world and c.user_id=p_seller and x->>'id'=p_animal::text;
 if a is null or a->>'sex' is distinct from 'm' or a->'baby' is distinct from 'false'::jsonb
 or a->>'lineageId' is null or a->'lineageId' is distinct from p_sire->'lineageId'
 or a->'species' is distinct from p_sire->'species' or a->'name' is distinct from p_sire->'name'
 or jsonb_typeof(p_sire->'genomeQ') is distinct from 'number'
 or (p_sire->>'genomeQ')::numeric not between 0 and 100 then return null; end if;
 if (select count(*) from public.live_sale_offers where world_id=p_world and seller_id=p_seller and status='open')>=20 then return null; end if;
 insert into public.live_sale_offers(world_id,seller_id,animal_id,species,animal_name,price,asset_kind,asset_metadata)
 values(p_world,p_seller,p_animal,a->>'species',left('Breeding service · '||(a->>'name'),100),p_price,'stud',
   jsonb_build_object('species',p_sire->'species','lineageId',p_sire->'lineageId','genomeQ',p_sire->'genomeQ','name',p_sire->'name'))
 on conflict(world_id,seller_id,animal_id) where status='open' do nothing returning id into offer_id;
 return offer_id;
end $$;

create function public.live_accept_stud_sale(p_world uuid,p_buyer uuid,p_offer uuid,p_revision bigint,p_ticks bigint,p_parks jsonb,p_female bigint)
returns boolean language plpgsql set search_path='' as $$
declare o public.live_sale_offers%rowtype; a jsonb; b jsonb; old_b jsonb; old_a jsonb; old_seller jsonb; old_buyer jsonb;
begin
 perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found then return false; end if;
 select * into o from public.live_sale_offers where id=p_offer and world_id=p_world and status='open' and asset_kind='stud' for update;
 if not found or o.seller_id=p_buyer or p_female is null or p_female<=0 then return false; end if;
 select checkpoint into old_seller from public.live_checkpoints where world_id=p_world and user_id=o.seller_id;
 select checkpoint into old_buyer from public.live_checkpoints where world_id=p_world and user_id=p_buyer;
 if old_seller is null or old_buyer is null then return false; end if;
 select x into old_a from jsonb_array_elements(old_seller->'s'->'animals') x where x->>'id'=o.animal_id::text;
 select x into old_b from jsonb_array_elements(old_buyer->'s'->'animals') x where x->>'id'=p_female::text;
 select x into a from jsonb_array_elements(p_parks->o.seller_id::text->'s'->'animals') x where x->>'id'=o.animal_id::text;
 select x into b from jsonb_array_elements(p_parks->p_buyer::text->'s'->'animals') x where x->>'id'=p_female::text;
 if old_a is null or old_b is null or a is null or b is null
 or old_a->>'sex' is distinct from 'm' or old_a->'lineageId' is distinct from o.asset_metadata->'lineageId'
 or old_a->'species' is distinct from o.asset_metadata->'species'
 or a->'lineageId' is distinct from old_a->'lineageId' or a->'genomeQ' is distinct from old_a->'genomeQ'
 or a->'species' is distinct from old_a->'species' or a->'sex' is distinct from old_a->'sex'
 or old_b->>'sex' is distinct from 'f' or old_b->'pregnant' is distinct from '0'::jsonb
 or old_b->>'lineageId' is null or b->'lineageId' is distinct from old_b->'lineageId'
 or old_b->'species' is distinct from o.asset_metadata->'species' or b->'species' is distinct from old_b->'species'
 or b->'pregnant' is distinct from '1'::jsonb
 or b->'liveSire' is distinct from (o.asset_metadata-'name') then return false; end if;
 -- JS currency uses floats; tolerate only negligible representation error.
 if (old_buyer->'s'->>'money')::numeric<o.price
 or abs((p_parks->o.seller_id::text->'s'->>'money')::numeric-(old_seller->'s'->>'money')::numeric-o.price)>0.000001
 or abs((p_parks->p_buyer::text->'s'->>'money')::numeric-(old_buyer->'s'->>'money')::numeric+o.price)>0.000001 then return false; end if;
 if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
 update public.live_sale_offers set status='sold',buyer_id=p_buyer,new_animal_id=p_female,closed_at=now() where id=o.id;
 return true;
end $$;
revoke all on function public.live_create_stud_sale(uuid,uuid,bigint,bigint,integer,jsonb),public.live_accept_stud_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.live_create_stud_sale(uuid,uuid,bigint,bigint,integer,jsonb),public.live_accept_stud_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint) to service_role;
