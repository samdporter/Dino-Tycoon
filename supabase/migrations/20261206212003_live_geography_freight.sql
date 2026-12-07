alter table public.live_sale_offers
  add column freight_fee integer not null default 0 check (freight_fee >= 0),
  add column freight_km integer check (freight_km >= 0);

create function public.live_freight_quote(p_world uuid,p_seller uuid,p_buyer uuid,p_kind text)
returns jsonb language sql immutable strict set search_path='' as $$
  with h as (
    select decode(md5('geo-v1:'||p_world::text||':'||p_seller::text),'hex') a,
           decode(md5('geo-v1:'||p_world::text||':'||p_buyer::text),'hex') b
  ), d as (
    select greatest(1,abs((get_byte(a,0)*256+get_byte(a,1))%1000-(get_byte(b,0)*256+get_byte(b,1))%1000)
      +abs((get_byte(a,2)*256+get_byte(a,3))%1000-(get_byte(b,2)*256+get_byte(b,3))%1000)) km from h
  )
  select case when p_kind in ('dinosaur','egg','amber') and p_seller<>p_buyer then
    jsonb_build_object('km',km,'fee',case p_kind when 'dinosaur' then 100+2*((km+9)/10)
      when 'egg' then 50+(km+9)/10 else 15+(km+19)/20 end) end from d
$$;

create function public.live_accept_freighted_sale(p_world uuid,p_buyer uuid,p_offer uuid,
  p_revision bigint,p_ticks bigint,p_parks jsonb,p_new_asset bigint,p_fee integer)
returns boolean language plpgsql set search_path='' as $$
declare o public.live_sale_offers%rowtype; q jsonb; balance numeric; accepted boolean;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return false; end if;
  select * into o from public.live_sale_offers where id=p_offer and world_id=p_world and status='open' for update;
  if not found or o.seller_id=p_buyer or o.asset_kind not in ('dinosaur','egg','amber') then return false; end if;
  q:=public.live_freight_quote(p_world,o.seller_id,p_buyer,o.asset_kind);
  if q is null or p_fee is distinct from (q->>'fee')::integer then return false; end if;
  balance:=(p_parks->p_buyer::text->'s'->>'money')::numeric;
  if balance is null or balance::text in ('NaN','Infinity','-Infinity') or balance<p_fee then return false; end if;
  p_parks:=jsonb_set(p_parks,array[p_buyer::text,'s','money'],to_jsonb(balance-p_fee),false);
  case o.asset_kind
    when 'dinosaur' then accepted:=public.live_accept_sale(p_world,p_buyer,p_offer,p_revision,p_ticks,p_parks,p_new_asset);
    when 'egg' then accepted:=public.live_accept_egg_sale(p_world,p_buyer,p_offer,p_revision,p_ticks,p_parks,p_new_asset);
    when 'amber' then accepted:=public.live_accept_amber_sale(p_world,p_buyer,p_offer,p_revision,p_ticks,p_parks,p_new_asset);
  end case;
  if not accepted then return false; end if;
  update public.live_sale_offers set freight_fee=p_fee,freight_km=(q->>'km')::integer where id=o.id;
  return true;
end $$;

revoke all on function public.live_freight_quote(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.live_freight_quote(uuid,uuid,uuid,text) to service_role;
revoke all on function public.live_accept_freighted_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint,integer) from public,anon,authenticated;
grant execute on function public.live_accept_freighted_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint,integer) to service_role;
