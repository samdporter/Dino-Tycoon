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
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); o uuid; e jsonb; d jsonb; cargo jsonb; p jsonb; fee integer; k text; source_path text[]; buyer_path text[]; asset_id bigint; rev bigint:=0;
begin
 insert into auth.users(id) values(a),(b);
 insert into public.live_worlds(id,owner_id,name,invite_digest) values(w,a,'Biological cargo fixture',repeat('d',64));
 insert into public.live_members(world_id,user_id,park_name) values(w,a,'Breeder'),(w,b,'Buyer');
 e:='{"id":42,"species":"dryosaurus","lineageId":"test:42","genomeQ":85,"traits":["vivid"],"chance":0.8,"t":6,"total":12,"cold":3,"ca":0.5,"guaranteed":false,"paid":500}'::jsonb;
 d:='{"id":44,"species":"dryosaurus","name":"Fern","sex":"f","age":5,"baby":false,"genomeQ":85,"traits":["vivid"],"health":98,"hunger":10,"thirst":20,"energy":90,"happiness":80,"lineageId":"test:44","parentIds":["test:1","test:2"]}'::jsonb;
 insert into public.live_checkpoints(world_id,user_id,checkpoint) values
 (w,a,jsonb_build_object('v',2,'s',jsonb_build_object('money',5000,'animals',jsonb_build_array(d),'research',jsonb_build_object('eggs',jsonb_build_array(e))))),
 (w,b,'{"v":2,"s":{"money":5000,"animals":[],"research":{"eggs":[]}}}');
 foreach k in array array['egg','dinosaur'] loop
   if k='egg' then
     o:=public.live_create_egg_sale(w,a,rev,42,250);
     cargo:=e-'id'-'paid'-'guaranteed'; asset_id:=43;
     source_path:=array[a::text,'s','research','eggs']; buyer_path:=array[b::text,'s','research','eggs'];
   else
     o:=public.live_create_sale(w,a,rev,44,'dryosaurus','Fern',250);
     cargo:=d-'id'; asset_id:=45;
     source_path:=array[a::text,'s','animals']; buyer_path:=array[b::text,'s','animals'];
   end if;
   assert o is not null;
   fee:=(public.live_freight_quote(w,a,b,k)->>'fee')::int;
   select jsonb_object_agg(user_id::text,checkpoint) into p from public.live_checkpoints where world_id=w;
   p:=jsonb_set(p,source_path,'[]');
   p:=jsonb_set(p,array[a::text,'s','money'],to_jsonb((p->a::text->'s'->>'money')::numeric+250));
   p:=jsonb_set(p,array[b::text,'s','money'],to_jsonb((p->b::text->'s'->>'money')::numeric-250-fee));
   assert not public.live_dispatch_shipment(w,b,o,rev,0,p,cargo||'{"genomeQ":99}',fee);
   assert public.live_dispatch_shipment(w,b,o,rev,0,p,cargo,fee);
   rev:=rev+1;
   assert not public.live_cancel_sale(w,a,o);
   update public.live_shipments set dispatched_at=now()-interval '1 hour',arrives_at=now()-interval '1 minute' where id=o;
   p:=jsonb_set(p,buyer_path,jsonb_build_array(cargo||jsonb_build_object('id',asset_id)||case when k='egg' then '{"paid":0,"guaranteed":false}'::jsonb else '{}'::jsonb end));
   assert not public.live_collect_shipment(w,b,o,rev,0,jsonb_set(p,buyer_path||array['0','genomeQ'],'99'),asset_id);
   assert public.live_collect_shipment(w,b,o,rev,0,p,asset_id);
   rev:=rev+1;
   assert not public.live_collect_shipment(w,b,o,rev,0,p,asset_id);
   assert (select status from public.live_sale_offers where id=o)='sold';
 end loop;
end $$;
rollback;
