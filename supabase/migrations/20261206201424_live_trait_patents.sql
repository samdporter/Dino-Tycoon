-- Species-specific genetic trait patents and permanent non-exclusive licences.
create table public.live_trait_patents (
 id uuid primary key default gen_random_uuid(), world_id uuid not null, owner_id uuid not null,
 species text not null check(char_length(species) between 1 and 100),
 trait text not null check(char_length(trait) between 1 and 100),
 price integer not null check(price between 1 and 1000000),
 registered_at timestamptz not null default now(),
 unique(world_id,species,trait),unique(world_id,id),
 foreign key(world_id,owner_id) references public.live_members(world_id,user_id)
);
create table public.live_trait_licences (
 world_id uuid not null, patent_id uuid not null, buyer_id uuid not null,
 price integer not null check(price between 1 and 1000000), purchased_at timestamptz not null default now(),
 primary key(patent_id,buyer_id),
 foreign key(world_id,patent_id) references public.live_trait_patents(world_id,id),
 foreign key(world_id,buyer_id) references public.live_members(world_id,user_id)
);
alter table public.live_trait_patents enable row level security;
alter table public.live_trait_licences enable row level security;
revoke all on public.live_trait_patents,public.live_trait_licences from public,anon,authenticated;
grant select,insert,update on public.live_trait_patents to service_role;
grant select,insert on public.live_trait_licences to service_role;
create function public.live_patent_view(p_world uuid,p_actor uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'species',p.species,'trait',p.trait,'price',p.price,
   'owner',m.park_name,'mine',p.owner_id=p_actor,'licensed',exists(select 1 from public.live_trait_licences l where l.patent_id=p.id and l.buyer_id=p_actor),
   'sales',case when p.owner_id=p_actor then (select count(*) from public.live_trait_licences l where l.patent_id=p.id) else null end
 ) order by p.species,p.trait),'[]'::jsonb)
 from public.live_trait_patents p join public.live_members m on m.world_id=p.world_id and m.user_id=p.owner_id
 where p.world_id=p_world and exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor);
$$;
create function public.live_patent_action(p_world uuid,p_actor uuid,p_revision bigint,p_action text,p_patent uuid default null,p_species text default null,p_trait text default null,p_price integer default null,p_parks jsonb default null)
returns uuid language plpgsql security invoker set search_path='' as $$
declare w public.live_worlds%rowtype; p public.live_trait_patents%rowtype; gid uuid;
 old_buyer jsonb; old_owner jsonb; new_buyer jsonb; new_owner jsonb; old_traits jsonb; new_traits jsonb;
begin
 select * into w from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return null; end if;
 if p_action='register' then
   if p_price is null or p_price not between 1 and 1000000 or p_species is null or p_trait is null then return null; end if;
   if not exists(select 1 from public.live_checkpoints c where c.world_id=p_world and c.user_id=p_actor and
     (c.checkpoint->'s'->'research'->'traits'->p_species) ? p_trait) then return null; end if;
   insert into public.live_trait_patents(world_id,owner_id,species,trait,price) values(p_world,p_actor,p_species,p_trait,p_price)
     on conflict(world_id,species,trait) do nothing returning id into gid;
   if gid is null then return null; end if;
   -- Invalidate cached revisions so concurrent splice requests cannot miss a new patent.
   update public.live_worlds set revision=revision+1 where id=p_world;
   return gid;
 end if;
 select * into p from public.live_trait_patents where world_id=p_world and id=p_patent;
 if not found then return null; end if;
 if p_action='price' then
   if p.owner_id<>p_actor or p_price is null or p_price not between 1 and 1000000 then return null; end if;
   update public.live_trait_patents set price=p_price where id=p.id;
   update public.live_worlds set revision=revision+1 where id=p_world;
   return p.id;
 end if;
 if p_action is distinct from 'buy' or p.owner_id=p_actor or p_price is distinct from p.price or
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
 insert into public.live_trait_licences(world_id,patent_id,buyer_id,price) values(p_world,p.id,p_actor,p.price);
 return p.id;
end $$;
revoke all on function public.live_patent_view(uuid,uuid) from public,anon,authenticated;
revoke all on function public.live_patent_action(uuid,uuid,bigint,text,uuid,text,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.live_patent_view(uuid,uuid) to service_role;
grant execute on function public.live_patent_action(uuid,uuid,bigint,text,uuid,text,text,integer,jsonb) to service_role;
