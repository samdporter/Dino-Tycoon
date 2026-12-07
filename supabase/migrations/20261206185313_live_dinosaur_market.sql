-- Offers are world-local and visible only through the authenticated game server.
create table public.live_sale_offers (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null,
  seller_id uuid not null,
  animal_id bigint not null check (animal_id > 0),
  species text not null check (char_length(species) between 1 and 100),
  animal_name text not null check (char_length(animal_name) between 1 and 100),
  price integer not null check (price between 1 and 1000000),
  status text not null default 'open' check (status in ('open','cancelled','sold')),
  buyer_id uuid,
  new_animal_id bigint check (new_animal_id > 0),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  foreign key (world_id,seller_id) references public.live_members(world_id,user_id) on delete cascade,
  foreign key (world_id,buyer_id) references public.live_members(world_id,user_id) on delete cascade,
  check (buyer_id is null or buyer_id <> seller_id),
  check ((status='sold') = (buyer_id is not null and new_animal_id is not null)),
  check ((status='open') = (closed_at is null))
);
create unique index live_one_open_offer_per_animal on public.live_sale_offers(world_id,seller_id,animal_id) where status='open';
create index live_market_world_status on public.live_sale_offers(world_id,status,created_at desc);
alter table public.live_sale_offers enable row level security;
revoke all on public.live_sale_offers from public,anon,authenticated;
grant select,insert,update on public.live_sale_offers to service_role;

create function public.live_create_sale(p_world uuid,p_seller uuid,p_revision bigint,p_animal bigint,p_species text,p_name text,p_price integer)
returns uuid language plpgsql security invoker set search_path='' as $$
declare v_id uuid;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return null; end if;
  -- An offer must refer to an animal in the seller's last committed checkpoint.
  if not exists (
    select 1 from public.live_checkpoints c,
      lateral jsonb_array_elements(c.checkpoint->'s'->'animals') a
    where c.world_id=p_world and c.user_id=p_seller
      and a->>'id'=p_animal::text and a->>'species'=p_species and a->>'name'=p_name
  ) then return null; end if;
  if (select count(*) from public.live_sale_offers where world_id=p_world and seller_id=p_seller and status='open') >= 20 then return null; end if;
  insert into public.live_sale_offers(world_id,seller_id,animal_id,species,animal_name,price)
    values(p_world,p_seller,p_animal,p_species,p_name,p_price)
    on conflict (world_id,seller_id,animal_id) where status='open' do nothing
    returning id into v_id;
  return v_id;
end $$;

create function public.live_cancel_sale(p_world uuid,p_seller uuid,p_offer uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from public.live_worlds where id=p_world for update;
  update public.live_sale_offers set status='cancelled',closed_at=now()
    where id=p_offer and world_id=p_world and seller_id=p_seller and status='open';
  return found;
end $$;

-- This function is a single PostgreSQL transaction, including the existing
-- multi-park checkpoint commit. An offer can be accepted at most once.
create function public.live_accept_sale(p_world uuid,p_buyer uuid,p_offer uuid,p_revision bigint,p_ticks bigint,p_parks jsonb,p_new_animal bigint)
returns boolean language plpgsql security invoker set search_path='' as $$
declare o public.live_sale_offers%rowtype;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision for update;
  if not found then return false; end if;
  select * into o from public.live_sale_offers where id=p_offer and world_id=p_world and status='open' for update;
  if not found or o.seller_id=p_buyer or p_new_animal is null or p_new_animal<=0 then return false; end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_buyer) then return false; end if;
  -- Check that the staged seller no longer has the listed ID and the staged
  -- buyer has the new ID and matching species. Simulation validation is server-side.
  if exists(select 1 from jsonb_array_elements(p_parks->o.seller_id::text->'s'->'animals') a where a->>'id'=o.animal_id::text)
     or not exists(select 1 from jsonb_array_elements(p_parks->p_buyer::text->'s'->'animals') a where a->>'id'=p_new_animal::text and a->>'species'=o.species)
  then return false; end if;
  if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
  update public.live_sale_offers set status='sold',buyer_id=p_buyer,new_animal_id=p_new_animal,closed_at=now() where id=p_offer;
  return true;
end $$;
revoke all on function public.live_create_sale(uuid,uuid,bigint,bigint,text,text,integer) from public,anon,authenticated;
revoke all on function public.live_cancel_sale(uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.live_accept_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.live_create_sale(uuid,uuid,bigint,bigint,text,text,integer) to service_role;
grant execute on function public.live_cancel_sale(uuid,uuid,uuid) to service_role;
grant execute on function public.live_accept_sale(uuid,uuid,uuid,bigint,bigint,jsonb,bigint) to service_role;
