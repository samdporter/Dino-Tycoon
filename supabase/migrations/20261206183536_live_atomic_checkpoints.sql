-- Atomic multi-park checkpoint commits. World revision protects against stale writers.
alter table public.live_worlds add column revision bigint not null default 0 check (revision >= 0);

create function public.live_load_world(p_world uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', w.id, 'name', w.name, 'ticks', w.ticks, 'revision', w.revision,
    'members', coalesce((select jsonb_agg(jsonb_build_object(
      'id', m.user_id, 'name', m.park_name, 'checkpoint', c.checkpoint
    ) order by m.user_id)
    from public.live_members m left join public.live_checkpoints c
      on c.world_id=m.world_id and c.user_id=m.user_id
    where m.world_id=w.id), '[]'::jsonb))
  from public.live_worlds w where w.id=p_world;
$$;

create function public.live_commit_world(p_world uuid, p_revision bigint, p_ticks bigint, p_parks jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare w public.live_worlds%rowtype;
begin
  select * into w from public.live_worlds where id=p_world for update;
  if not found or w.revision <> p_revision or p_ticks < w.ticks then return false; end if;
  if jsonb_typeof(p_parks) is distinct from 'object' then return false; end if;
  -- Joining uses the same world row lock. Do not commit an outdated membership set.
  if exists (select 1 from public.live_members m where m.world_id=p_world and not (p_parks ? m.user_id::text))
    or exists (select 1 from jsonb_object_keys(p_parks) k(id)
      where not exists (select 1 from public.live_members m where m.world_id=p_world and m.user_id::text=k.id)) then
    return false;
  end if;
  insert into public.live_checkpoints(world_id,user_id,revision,checkpoint,saved_at)
    select p_world, m.user_id, p_revision+1, p_parks->m.user_id::text, now()
    from public.live_members m where m.world_id=p_world
    on conflict(world_id,user_id) do update
      set revision=excluded.revision, checkpoint=excluded.checkpoint, saved_at=excluded.saved_at;
  update public.live_worlds set ticks=p_ticks, revision=p_revision+1 where id=p_world;
  return true;
end;
$$;

revoke all on function public.live_load_world(uuid) from public,anon,authenticated;
revoke all on function public.live_commit_world(uuid,bigint,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.live_load_world(uuid) to service_role;
grant execute on function public.live_commit_world(uuid,bigint,bigint,jsonb) to service_role;
