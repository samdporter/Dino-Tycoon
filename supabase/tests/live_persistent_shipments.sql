begin;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); o uuid; e jsonb; p jsonb; q jsonb; fee integer;
begin
 insert into auth.users(id) values(a),(b),(c),(outsider);
 insert into public.live_worlds(id,owner_id,name,invite_digest) values(w,a,'Shipping fixture',repeat('c',64));
 insert into public.live_members(world_id,user_id,park_name) values(w,a,'Seller'),(w,b,'Buyer'),(w,c,'Carrier');
 e:='{"id":42,"site":"morrison","grade":2,"day":1,"degraded":false}'::jsonb;
 insert into public.live_checkpoints(world_id,user_id,checkpoint) values
 (w,a,jsonb_build_object('v',2,'s',jsonb_build_object('money',1000,'research',jsonb_build_object('samples',jsonb_build_array(e))))),
 (w,b,'{"v":2,"s":{"money":1000,"research":{"samples":[]}}}'),(w,c,'{"v":2,"s":{"money":1000}}');
 o:=public.live_create_amber_sale(w,a,0,42,250);
 assert o is not null;
 q:=public.live_freight_quote(w,a,b,'amber'); fee:=(q->>'fee')::int;
 select jsonb_object_agg(user_id::text,checkpoint) into p from public.live_checkpoints where world_id=w;
 p:=jsonb_set(p,array[a::text,'s','research','samples'],'[]');
 p:=jsonb_set(p,array[a::text,'s','money'],'1250');
 p:=jsonb_set(p,array[b::text,'s','money'],to_jsonb(750-fee));
 assert not public.live_dispatch_shipment(w,b,o,0,0,p,e-'id',fee-1);
 assert not public.live_dispatch_shipment(w,b,o,0,0,p,(e-'id')||'{"grade":3}',fee);
 assert not public.live_dispatch_shipment(w,b,o,0,0,jsonb_set(p,array[b::text,'s','money'],'750'),e-'id',fee);
 assert public.live_dispatch_shipment(w,b,o,0,0,p,e-'id',fee);
 assert not public.live_dispatch_shipment(w,b,o,1,0,p,e-'id',fee);
 assert (select status from public.live_sale_offers where id=o)='shipping';
 assert not public.live_take_carriage(w,b,o);
 assert not public.live_take_carriage(w,outsider,o);
 assert public.live_take_carriage(w,c,o);
 assert not public.live_take_carriage(w,c,o);
 assert not public.live_pay_carriage(w,c,o,1,0,p);
 p:=jsonb_set(p,array[b::text,'s','research','samples'],jsonb_build_array(e||'{"id":43}'));
 assert not public.live_collect_shipment(w,b,o,1,0,p,43);
 update public.live_shipments set dispatched_at=now()-interval '1 hour',arrives_at=now()-interval '1 minute' where id=o;
 assert not public.live_collect_shipment(w,c,o,1,0,p,43);
 assert not public.live_collect_shipment(w,b,o,1,0,jsonb_set(p,array[b::text,'s','research','samples','0','grade'],'3'),43);
 assert public.live_collect_shipment(w,b,o,1,0,p,43);
 assert not public.live_collect_shipment(w,b,o,2,0,p,43);
 assert (select status from public.live_sale_offers where id=o)='sold';
 assert public.live_pay_carriage(w,c,o,2,0,p);
 assert not public.live_pay_carriage(w,c,o,3,0,p);
 assert (select sum((checkpoint->'s'->>'money')::numeric) from public.live_checkpoints where world_id=w)=3000-fee+fee/2;
 assert not has_table_privilege('authenticated','public.live_shipments','select');
 assert not has_function_privilege('anon','public.live_collect_shipment(uuid,uuid,uuid,bigint,bigint,jsonb,bigint)','execute');
end $$;
rollback;
