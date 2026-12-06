begin;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); o uuid; e jsonb; p jsonb; q jsonb; fee integer;
begin
 assert public.live_freight_quote('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','amber')='{"km":280,"fee":29}'::jsonb;
 insert into auth.users(id) values(a),(b);
 insert into public.live_worlds(id,owner_id,name,invite_digest) values(w,a,'Freight fixture',repeat('b',64));
 insert into public.live_members(world_id,user_id,park_name) values(w,a,'Breeder'),(w,b,'Buyer');
 e:='{"id":42,"species":"dryosaurus","lineageId":"test:42","genomeQ":85,"traits":["vivid"],"chance":0.8,"t":6,"total":12,"guaranteed":false,"paid":500}'::jsonb;
 insert into public.live_checkpoints(world_id,user_id,checkpoint) values
 (w,a,jsonb_build_object('v',2,'s',jsonb_build_object('money',1000,'research',jsonb_build_object('eggs',jsonb_build_array(e))))),
 (w,b,'{"v":2,"s":{"money":1000,"research":{"eggs":[]}}}'::jsonb);
 q:=public.live_freight_quote(w,a,b,'egg'); fee:=(q->>'fee')::integer;
 assert fee=50+((q->>'km')::integer+9)/10;
 assert q=public.live_freight_quote(w,b,a,'egg');
 assert public.live_freight_quote(w,a,b,'genome') is null;
 o:=public.live_create_egg_sale(w,a,0,42,250);
 assert o is not null;
 select jsonb_object_agg(user_id::text,checkpoint) into p from public.live_checkpoints where world_id=w;
 p:=jsonb_set(p,array[a::text,'s','research','eggs'],'[]'::jsonb);
 p:=jsonb_set(p,array[a::text,'s','money'],'1250'::jsonb);
 p:=jsonb_set(p,array[b::text,'s','money'],'750'::jsonb);
 p:=jsonb_set(p,array[b::text,'s','research','eggs'],jsonb_build_array(e||'{"id":43,"paid":0,"t":5}'::jsonb));
 assert not public.live_accept_freighted_sale(w,b,o,0,0,p,43,fee-1);
 assert not public.live_accept_freighted_sale(w,b,o,1,0,p,43,fee);
 assert not public.live_accept_freighted_sale(w,b,o,0,0,jsonb_set(p,array[b::text,'s','money'],to_jsonb(fee-1)),43,fee);
 assert (select revision from public.live_worlds where id=w)=0;
 assert public.live_accept_freighted_sale(w,b,o,0,0,p,43,fee);
 assert not public.live_accept_freighted_sale(w,b,o,1,0,p,43,fee);
 assert (select freight_fee from public.live_sale_offers where id=o)=fee;
 assert (select freight_km from public.live_sale_offers where id=o)=(q->>'km')::integer;
 assert (select sum((checkpoint->'s'->>'money')::numeric) from public.live_checkpoints where world_id=w)=2000-fee;
 assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id=w and user_id=b)=750-fee;
 assert not has_function_privilege('authenticated','public.live_accept_freighted_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint,integer)','execute');
 assert not has_function_privilege('anon','public.live_freight_quote(uuid,uuid,uuid,text)','execute');
end $$;
rollback;
