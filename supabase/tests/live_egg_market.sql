begin;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); o uuid; e jsonb; p jsonb;
begin
 insert into auth.users(id) values(a),(b);
 insert into public.live_worlds(id,owner_id,name,invite_digest) values(w,a,'Egg fixture',repeat('a',64));
 insert into public.live_members(world_id,user_id,park_name) values(w,a,'Breeder'),(w,b,'Buyer');
 e:='{"id":42,"species":"dryosaurus","lineageId":"test:42","genomeQ":85,"traits":["vivid"],"chance":0.8,"t":6,"total":12,"guaranteed":false,"paid":500}'::jsonb;
 insert into public.live_checkpoints(world_id,user_id,checkpoint) values
 (w,a,jsonb_build_object('v',2,'s',jsonb_build_object('money',1000,'research',jsonb_build_object('eggs',jsonb_build_array(e))))),
 (w,b,'{"v":2,"s":{"money":1000,"research":{"eggs":[]}}}'::jsonb);
 assert public.live_create_egg_sale(w,b,0,42,250) is null;
 assert public.live_create_egg_sale(w,a,0,42,0) is null;
 o:=public.live_create_egg_sale(w,a,0,42,250);
 assert o is not null;
 assert public.live_create_egg_sale(w,a,0,42,250) is null;
 assert (select asset_metadata from public.live_sale_offers where id=o)=public.live_egg_metadata(e);
 select jsonb_object_agg(user_id::text,checkpoint) into p from public.live_checkpoints where world_id=w;
 p:=jsonb_set(p,array[a::text,'s','research','eggs'],'[]'::jsonb);
 p:=jsonb_set(p,array[a::text,'s','money'],'1250'::jsonb);
 p:=jsonb_set(p,array[b::text,'s','money'],'750'::jsonb);
 p:=jsonb_set(p,array[b::text,'s','research','eggs'],jsonb_build_array(e||'{"id":43,"paid":0,"t":5}'::jsonb));
 assert not public.live_accept_egg_sale(w,b,o,1,0,p,43);
 assert not public.live_accept_egg_sale(w,a,o,0,0,p,43);
 assert not public.live_accept_egg_sale(w,b,o,0,0,jsonb_set(p,array[b::text,'s','research','eggs','0','genomeQ'],'99'::jsonb),43);
 assert not public.live_accept_egg_sale(w,b,o,0,0,jsonb_set(p,array[b::text,'s','research','eggs','0','paid'],'250'::jsonb),43);
 assert not public.live_accept_egg_sale(w,b,o,0,0,jsonb_set(p,array[b::text,'s','research','eggs','0','t'],'7'::jsonb),43);
 assert not public.live_accept_egg_sale(w,b,o,0,0,jsonb_set(p,array[a::text,'s','research','eggs'],jsonb_build_array(e)),43);
 assert public.live_accept_egg_sale(w,b,o,0,0,p,43);
 assert not public.live_accept_egg_sale(w,b,o,1,0,p,43);
 assert (select status from public.live_sale_offers where id=o)='sold';
 assert (select sum((checkpoint->'s'->>'money')::numeric) from public.live_checkpoints where world_id=w)=2000;
 assert not has_function_privilege('authenticated','public.live_create_egg_sale(uuid,uuid,bigint,bigint,integer)','execute');
 assert not has_function_privilege('anon','public.live_accept_egg_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint)','execute');
end $$;
rollback;
