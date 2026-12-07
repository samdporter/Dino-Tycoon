-- Dino Live: private worlds, membership and authoritative checkpoints.
-- All writes and reads go through the trusted game server.
create table public.live_worlds (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  invite_digest text not null unique check (invite_digest ~ '^[0-9a-f]{64}$'),
  max_players integer not null default 20 check (max_players between 2 and 20),
  ticks bigint not null default 0 check (ticks >= 0),
  created_at timestamptz not null default now()
);

create table public.live_members (
  world_id uuid not null references public.live_worlds(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  park_name text not null check (char_length(btrim(park_name)) between 1 and 60),
  joined_at timestamptz not null default now(),
  primary key (world_id, user_id)
);
create index live_members_user_idx on public.live_members(user_id);

create table public.live_checkpoints (
  world_id uuid not null,
  user_id uuid not null,
  revision bigint not null default 0 check (revision >= 0),
  checkpoint jsonb not null check (
    jsonb_typeof(checkpoint) = 'object' and
    checkpoint ? 'v' and checkpoint ? 's' and
    checkpoint->'v' = '2'::jsonb and jsonb_typeof(checkpoint->'s') = 'object'
  ),
  saved_at timestamptz not null default now(),
  primary key (world_id, user_id),
  foreign key (world_id, user_id) references public.live_members(world_id, user_id) on delete cascade
);

alter table public.live_worlds enable row level security;
alter table public.live_members enable row level security;
alter table public.live_checkpoints enable row level security;

revoke all on public.live_worlds, public.live_members, public.live_checkpoints from public, anon, authenticated;
grant select, insert, update, delete on public.live_worlds, public.live_members, public.live_checkpoints to service_role;

-- Atomic world creation. The caller has already verified the user's access token.
create function public.live_create_world(p_actor uuid, p_name text, p_park_name text, p_invite_digest text, p_max_players integer default 20)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_world uuid;
begin
  insert into public.live_worlds(owner_id, name, invite_digest, max_players)
    values (p_actor, btrim(p_name), p_invite_digest, p_max_players) returning id into v_world;
  insert into public.live_members(world_id, user_id, park_name)
    values (v_world, p_actor, btrim(p_park_name));
  return v_world;
end;
$$;

-- Serialize joins on the world row to prevent exceeding capacity concurrently.
create function public.live_join_world(p_actor uuid, p_invite_digest text, p_park_name text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_world public.live_worlds%rowtype;
begin
  select * into v_world from public.live_worlds where invite_digest = p_invite_digest for update;
  if not found then raise exception 'Invalid invitation' using errcode = 'P0002'; end if;
  if exists (select 1 from public.live_members where world_id = v_world.id and user_id = p_actor) then
    return v_world.id;
  end if;
  if (select count(*) from public.live_members where world_id = v_world.id) >= v_world.max_players then
    raise exception 'World is full' using errcode = 'P0001';
  end if;
  insert into public.live_members(world_id, user_id, park_name)
    values (v_world.id, p_actor, btrim(p_park_name));
  return v_world.id;
end;
$$;

revoke all on function public.live_create_world(uuid,text,text,text,integer) from public, anon, authenticated;
revoke all on function public.live_join_world(uuid,text,text) from public, anon, authenticated;
grant execute on function public.live_create_world(uuid,text,text,text,integer) to service_role;
grant execute on function public.live_join_world(uuid,text,text) to service_role;
