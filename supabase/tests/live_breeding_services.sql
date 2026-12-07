begin;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); o uuid; p jsonb; sire jsonb;
begin
 insert into auth.users(id) values(a),(b);
 insert into public.live_worlds(id,owner_id,name,invite_digest) values(w,a,'Breeding fixture',repeat('a',64));
 insert into public.live_members(world_id,user_id,park_name) values(w,a,'Breeder'),(w,b,'Buyer');
 insert into public.live_checkpoints(world_id,user_id,checkpoint) values
 (w,a,'{"v":2,"s":{"money":1000,"animals":[{"id":42,"species":"dryosaurus","name":"Fern","sex":"m","baby":false,"genomeQ":90,"lineageId":"male:42","pregnant":0}]}}'::jsonb),
 (w,b,'{"v":2,"s":{"money":1000,"animals":[{"id":7,"species":"dryosaurus","name":"Ivy","sex":"f","baby":false,"genomeQ":80,"lineageId":"female:7","pregnant":0}]}}'::jsonb);
 sire:='{"species":"dryosaurus","name":"Fern","lineageId":"male:42","genomeQ":90}'::jsonb;
 assert public.live_create_stud_sale(w,b,0,7,250,sire) is null;
 assert public.live_create_stud_sale(w,a,0,42,250,sire||'{"lineageId":"forged"}'::jsonb) is null;
 o:=public.live_create_stud_sale(w,a,0,42,250,sire);
 assert o is not null;
 assert public.live_create_stud_sale(w,a,0,42,250,sire) is null;
 select jsonb_object_agg(user_id::text,checkpoint) into p from public.live_checkpoints where world_id=w;
 p:=jsonb_set(p,array[a::text,'s','money'],'1250'::jsonb);
 p:=jsonb_set(p,array[b::text,'s','money'],'750'::jsonb);
 p:=jsonb_set(p,array[b::text,'s','animals','0','pregnant'],'1'::jsonb);
 p:=jsonb_set(p,array[b::text,'s','animals','0','liveSire'],sire-'name');
 assert not public.live_accept_stud_sale(w,b,o,1,0,p,7);
 assert not public.live_accept_stud_sale(w,a,o,0,0,p,7);
 assert not public.live_accept_stud_sale(w,b,o,0,0,jsonb_set(p,array[b::text,'s','money'],'1000'::jsonb),7);
 assert not public.live_accept_stud_sale(w,b,o,0,0,jsonb_set(p,array[a::text,'s','animals'],'[]'::jsonb),7);
 assert not public.live_accept_stud_sale(w,b,o,0,0,jsonb_set(p,array[b::text,'s','animals','0','liveSire','genomeQ'],'100'::jsonb),7);
 assert public.live_accept_stud_sale(w,b,o,0,0,p,7);
 assert not public.live_accept_stud_sale(w,b,o,1,0,p,7);
 assert (select status from public.live_sale_offers where id=o)='sold';
 assert (select sum((checkpoint->'s'->>'money')::numeric) from public.live_checkpoints where world_id=w)=2000;
 assert not has_function_privilege('anon','public.live_accept_stud_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint)','execute');
end $$;
rollback;
