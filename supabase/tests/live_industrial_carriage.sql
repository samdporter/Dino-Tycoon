begin;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); w uuid:=gen_random_uuid();
  o uuid; e uuid; d uuid; parks jsonb; carrier jsonb; rev bigint:=0; fee integer:=29; cost integer:=5;
begin
 insert into auth.users(id) values(a),(b),(c),(outsider);
 insert into public.live_worlds(id,owner_id,name,invite_digest) values(w,a,'Industrial fixture',repeat('e',64));
 insert into public.live_members(world_id,user_id,park_name) values(w,a,'Seller'),(w,b,'Buyer'),(w,c,'Carrier');
 carrier:='{"v":2,"s":{"money":1000,"objects":[{"id":1,"type":"live_freight_depot"}],"finance":{"today":{"other":0}},"liveIndustry":{"fleet":0}}}';
 insert into public.live_checkpoints(world_id,user_id,checkpoint) values(w,a,'{"v":2,"s":{"money":1000}}'),(w,b,'{"v":2,"s":{"money":1000}}'),(w,c,carrier);
 insert into public.live_sale_offers(world_id,seller_id,animal_id,species,animal_name,price,status,closed_at,asset_kind,asset_metadata)
 values(w,a,1,'morrison','Amber',250,'shipping',now(),'amber','{"site":"morrison","grade":2,"day":1,"degraded":false}') returning id into o;
 insert into public.live_sale_offers(world_id,seller_id,animal_id,species,animal_name,price,status,closed_at,asset_kind,asset_metadata)
 values(w,a,2,'dryosaurus','Egg',250,'shipping',now(),'egg','{"species":"dryosaurus","lineageId":"fixture:2","genomeQ":85,"traits":[],"chance":0.8}') returning id into e;
 insert into public.live_sale_offers(world_id,seller_id,animal_id,species,animal_name,price,status,closed_at,asset_kind)
 values(w,a,3,'dryosaurus','Dinosaur',250,'shipping',now(),'dinosaur') returning id into d;
 insert into public.live_shipments(id,world_id,seller_id,buyer_id,kind,cargo,price,fee,km,arrives_at)
 values(o,w,a,b,'amber','{}',250,fee,280,now()+interval '5 minutes'),
 (e,w,a,b,'egg','{}',250,78,280,now()+interval '5 minutes'),
 (d,w,a,b,'dinosaur','{}',250,156,280,now()+interval '5 minutes');
 select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=w;
 assert not public.live_take_industrial_carriage(w,c,o,rev,0,1,cost,parks);
 parks:=jsonb_set(parks,array[c::text,'s','liveIndustry','fleet'],'1');
 assert public.live_commit_world(w,rev,0,parks);rev:=rev+1;
 assert not public.live_take_industrial_carriage(w,c,o,rev,0,2,cost,parks);
 assert not public.live_take_industrial_carriage(w,c,o,rev,0,1,cost-1,parks);
 assert not public.live_take_industrial_carriage(w,c,e,rev,0,1,15,parks);
 assert not public.live_take_industrial_carriage(w,c,d,rev,0,1,31,parks);
 assert not public.live_take_industrial_carriage(w,b,o,rev,0,1,cost,parks);
 assert not public.live_take_industrial_carriage(w,outsider,o,rev,0,1,cost,parks);
 assert not public.live_take_industrial_carriage(w,c,o,rev-1,0,1,cost,parks);
 assert public.live_take_industrial_carriage(w,c,o,rev,0,1,cost,parks);rev:=rev+1;
 assert (select carrier_id from public.live_shipments where id=o)=c;
 assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id=w and user_id=c)=995;
 assert (select (checkpoint->'s'->'finance'->'today'->>'other')::numeric from public.live_checkpoints where world_id=w and user_id=c)=-5;
 select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=w;
 assert not public.live_take_industrial_carriage(w,c,o,rev,0,1,cost,parks);
 parks:=jsonb_set(parks,array[c::text,'s','objects'],'[{"id":1,"type":"live_freight_depot"},{"id":2,"type":"live_cold_store"},{"id":3,"type":"live_livestock_terminal"}]');
 assert public.live_commit_world(w,rev,0,parks);rev:=rev+1;
 assert not public.live_take_industrial_carriage(w,c,e,rev,0,1,15,parks);
 update public.live_shipments set dispatched_at=now()-interval '1 hour',arrives_at=now()-interval '1 minute' where id=o;
 assert public.live_pay_carriage(w,c,o,rev,0,parks);rev:=rev+1;
 select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=w;
 assert (parks->c::text->'s'->>'money')::numeric=1009;
 assert not public.live_pay_carriage(w,c,o,rev,0,parks);
 assert public.live_take_industrial_carriage(w,c,e,rev,0,1,15,parks);rev:=rev+1;
 select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=w;
 assert not public.live_take_industrial_carriage(w,c,d,rev,0,1,31,parks);
 parks:=jsonb_set(parks,array[c::text,'s','liveIndustry','fleet'],'2');
 assert public.live_commit_world(w,rev,0,parks);rev:=rev+1;
 assert public.live_take_industrial_carriage(w,c,d,rev,0,2,31,parks);
 assert not has_function_privilege('authenticated','public.live_take_industrial_carriage(uuid,uuid,uuid,bigint,bigint,integer,integer,jsonb)','execute');
end $$;
rollback;
