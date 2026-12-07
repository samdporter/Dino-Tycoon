create or replace function public.live_commit_incubation(p_world uuid,p_actor uuid,p_revision bigint,p_ticks bigint,p_species text,p_egg bigint,p_parks jsonb)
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
   if parks->r.owner_id::text is null then raise exception 'Missing royalty recipient checkpoint'; end if;
   parks:=jsonb_set(parks,array[k],public.live_adjust_contract_cash(parks->k,-r.royalty));
   parks:=jsonb_set(parks,array[r.owner_id::text],public.live_adjust_contract_cash(parks->r.owner_id::text,r.royalty));
   insert into public.live_royalty_receipts(world_id,patent_id,buyer_id,egg_id,amount) values(p_world,r.id,p_actor,p_egg,r.royalty);
 end loop;
 if not public.live_commit_world(p_world,p_revision,p_ticks,parks) then raise exception 'Incubation checkpoint conflict'; end if;
 return true;
end $$;