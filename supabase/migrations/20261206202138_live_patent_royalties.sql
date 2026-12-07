-- Fixed per-incubation royalties and exclusive third-party licences.
alter table public.live_trait_patents add column royalty integer not null default 0 check(royalty between 0 and 100000), add column exclusive boolean not null default false;
alter table public.live_trait_licences add column royalty integer not null default 0 check(royalty between 0 and 100000);
create table public.live_royalty_receipts (
 world_id uuid not null, patent_id uuid not null, buyer_id uuid not null, egg_id bigint not null check(egg_id>0),
 amount integer not null check(amount between 1 and 100000), paid_at timestamptz not null default now(),
 primary key(patent_id,buyer_id,egg_id),
 foreign key(world_id,patent_id) references public.live_trait_patents(world_id,id),
 foreign key(world_id,buyer_id) references public.live_members(world_id,user_id),
 foreign key(patent_id,buyer_id) references public.live_trait_licences(patent_id,buyer_id)
);
alter table public.live_royalty_receipts enable row level security;
revoke all on public.live_royalty_receipts from public,anon,authenticated;
grant select,insert on public.live_royalty_receipts to service_role;
create or replace function public.live_patent_view(p_world uuid,p_actor uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'species',p.species,'trait',p.trait,'price',p.price,
   'royalty',p.royalty,'exclusive',p.exclusive,'closed',p.exclusive and exists(select 1 from public.live_trait_licences l where l.patent_id=p.id),'ownedRoyalty',(select l.royalty from public.live_trait_licences l where l.patent_id=p.id and l.buyer_id=p_actor),'royaltiesReceived',case when p.owner_id=p_actor then (select coalesce(sum(r.amount),0) from public.live_royalty_receipts r where r.patent_id=p.id) else null end,'owner',m.park_name,'mine',p.owner_id=p_actor,'licensed',exists(select 1 from public.live_trait_licences l where l.patent_id=p.id and l.buyer_id=p_actor),
   'sales',case when p.owner_id=p_actor then (select count(*) from public.live_trait_licences l where l.patent_id=p.id) else null end
 ) order by p.species,p.trait),'[]'::jsonb)
 from public.live_trait_patents p join public.live_members m on m.world_id=p.world_id and m.user_id=p.owner_id
 where p.world_id=p_world and exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor);
$$;
drop function public.live_patent_action(uuid,uuid,bigint,text,uuid,text,text,integer,jsonb);
create function public.live_patent_action(p_world uuid,p_actor uuid,p_revision bigint,p_action text,p_patent uuid default null,p_species text default null,p_trait text default null,p_price integer default null,p_parks jsonb default null,p_royalty integer default 0,p_exclusive boolean default false)
returns uuid language plpgsql security invoker set search_path='' as $$
declare w public.live_worlds%rowtype; p public.live_trait_patents%rowtype; gid uuid;
 old_buyer jsonb; old_owner jsonb; new_buyer jsonb; new_owner jsonb; old_traits jsonb; new_traits jsonb;
begin
 select * into w from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return null; end if;
 if p_royalty is null or p_royalty not between 0 and 100000 or p_exclusive is null then return null; end if;
 if p_action='register' then
   if p_price is null or p_price not between 1 and 1000000 or p_species is null or p_trait is null then return null; end if;
   if not exists(select 1 from public.live_checkpoints c where c.world_id=p_world and c.user_id=p_actor and
     (c.checkpoint->'s'->'research'->'traits'->p_species) ? p_trait) then return null; end if;
   insert into public.live_trait_patents(world_id,owner_id,species,trait,price,royalty,exclusive) values(p_world,p_actor,p_species,p_trait,p_price,p_royalty,p_exclusive)
     on conflict(world_id,species,trait) do nothing returning id into gid;
   if gid is null then return null; end if;
   -- Invalidate cached revisions so concurrent splice requests cannot miss a new patent.
   update public.live_worlds set revision=revision+1 where id=p_world;
   return gid;
 end if;
 select * into p from public.live_trait_patents where world_id=p_world and id=p_patent;
 if not found then return null; end if;
 if p_action in ('price','terms') then
   if p.owner_id<>p_actor or p_price is null or p_price not between 1 and 1000000 then return null; end if;
   if p_action='terms' then
     if exists(select 1 from public.live_trait_licences where patent_id=p.id) and p_exclusive is distinct from p.exclusive then return null; end if;
     update public.live_trait_patents set price=p_price,royalty=p_royalty,exclusive=p_exclusive where id=p.id;
   else update public.live_trait_patents set price=p_price where id=p.id;
   end if;
   update public.live_worlds set revision=revision+1 where id=p_world;
   return p.id;
 end if;
 if p_action is distinct from 'buy' or p.owner_id=p_actor or p_price is distinct from p.price or p_royalty is distinct from p.royalty or p_exclusive is distinct from p.exclusive or
   (p.exclusive and exists(select 1 from public.live_trait_licences where patent_id=p.id)) or
   exists(select 1 from public.live_trait_licences where patent_id=p.id and buyer_id=p_actor) then return null; end if;
 select checkpoint->'s' into old_buyer from public.live_checkpoints where world_id=p_world and user_id=p_actor;
 select checkpoint->'s' into old_owner from public.live_checkpoints where world_id=p_world and user_id=p.owner_id;
 new_buyer:=p_parks->p_actor::text->'s'; new_owner:=p_parks->p.owner_id::text->'s';
 old_traits:=old_buyer->'research'->'traits'->p.species; new_traits:=new_buyer->'research'->'traits'->p.species;
 if old_traits is null or jsonb_typeof(old_traits)<>'array' or old_traits ? p.trait or
    new_traits is distinct from (old_traits||jsonb_build_array(p.trait)) or
    coalesce((old_buyer->'research'->'genomes'->>p.species)::numeric,0)<80 or
    coalesce((old_buyer->>'money')::numeric,0)<p.price or
    exists(select 1 from jsonb_array_elements(coalesce(old_buyer->'research'->'jobs','[]'::jsonb)) j where j->>'kind'='splice' and j->>'species'=p.species and j->>'trait'=p.trait) or
    not coalesce((old_owner->'research'->'traits'->p.species) ? p.trait,false) or
    new_owner->'research'->'traits' is distinct from old_owner->'research'->'traits' or
    new_buyer->'research'->'genomes' is distinct from old_buyer->'research'->'genomes' or
    abs((new_buyer->>'money')::numeric-((old_buyer->>'money')::numeric-p.price)) is null or
    abs((new_buyer->>'money')::numeric-((old_buyer->>'money')::numeric-p.price))>0.000001 or
    abs((new_owner->>'money')::numeric-((old_owner->>'money')::numeric+p.price)) is null or
    abs((new_owner->>'money')::numeric-((old_owner->>'money')::numeric+p.price))>0.000001 then return null; end if;
 if not public.live_commit_world(p_world,w.revision,w.ticks,p_parks) then return null; end if;
 insert into public.live_trait_licences(world_id,patent_id,buyer_id,price,royalty) values(p_world,p.id,p_actor,p.price,p.royalty);
 return p.id;
end $$;
revoke all on function public.live_patent_action(uuid,uuid,bigint,text,uuid,text,text,integer,jsonb,integer,boolean) from public,anon,authenticated;
grant execute on function public.live_patent_action(uuid,uuid,bigint,text,uuid,text,text,integer,jsonb,integer,boolean) to service_role;

-- Charge royalties only on successful player-initiated incubation; not natural births.
create function public.live_commit_incubation(p_world uuid,p_actor uuid,p_revision bigint,p_ticks bigint,p_species text,p_egg bigint,p_parks jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare w public.live_worlds%rowtype; r record; total bigint; k text; parks jsonb:=p_parks; before_state jsonb;
begin
 select * into w from public.live_worlds where id=p_world and revision=p_revision and ticks=p_ticks for update;
 if not found then return false; end if;
 select checkpoint->'s' into before_state from public.live_checkpoints where world_id=p_world and user_id=p_actor;
 if before_state is null or p_egg is null or p_egg<=0 then return false; end if;
 k:=p_actor::text;
 if exists(select 1 from jsonb_array_elements(before_state->'research'->'eggs') e where e->>'id'=p_egg::text) or
 not exists(select 1 from jsonb_array_elements(parks->k->'s'->'research'->'eggs') e where e->>'id'=p_egg::text and e->>'species'=p_species)
 then return false; end if;
 select coalesce(sum(l.royalty),0) into total from public.live_trait_licences l join public.live_trait_patents p on p.id=l.patent_id
 where l.world_id=p_world and l.buyer_id=p_actor and p.species=p_species and l.royalty>0;
 if (parks->k->'s'->>'money')::numeric is null or (parks->k->'s'->>'money')::numeric<total then return false; end if;
 for r in select p.id,p.owner_id,l.royalty from public.live_trait_licences l join public.live_trait_patents p on p.id=l.patent_id
 where l.world_id=p_world and l.buyer_id=p_actor and p.species=p_species and l.royalty>0 order by p.id
 loop
   if parks->r.owner_id::text is null then return false; end if;
   parks:=jsonb_set(parks,array[k],public.live_adjust_contract_cash(parks->k,-r.royalty));
   parks:=jsonb_set(parks,array[r.owner_id::text],public.live_adjust_contract_cash(parks->r.owner_id::text,r.royalty));
   insert into public.live_royalty_receipts(world_id,patent_id,buyer_id,egg_id,amount) values(p_world,r.id,p_actor,p_egg,r.royalty);
 end loop;
 if not public.live_commit_world(p_world,p_revision,p_ticks,parks) then raise exception 'Incubation checkpoint conflict'; end if;
 return true;
end $$;
revoke all on function public.live_commit_incubation(uuid,uuid,bigint,bigint,text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.live_commit_incubation(uuid,uuid,bigint,bigint,text,bigint,jsonb) to service_role;
