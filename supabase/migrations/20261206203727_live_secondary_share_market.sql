-- Secondary trades transfer existing shares; primary issues raise new capital.
create table public.live_share_offers (
 id uuid primary key default gen_random_uuid(), company_id uuid not null, world_id uuid not null,
 seller_id uuid not null, buyer_id uuid,
 quantity integer not null check(quantity between 1 and 1000000),
 price integer not null check(price between 1 and 1000000),
 status text not null default 'offered' check(status in ('offered','sold','cancelled')),
 created_at timestamptz not null default now(),
 deadline_at timestamptz not null default (now()+interval '24 hours'), closed_at timestamptz,
 check(quantity::bigint*price<=1000000), check(buyer_id is distinct from seller_id),
 foreign key(company_id,world_id) references public.live_companies(id,world_id),
 foreign key(world_id,seller_id) references public.live_members(world_id,user_id),
 foreign key(world_id,buyer_id) references public.live_members(world_id,user_id)
);
create unique index live_share_one_offer on public.live_share_offers(company_id,seller_id) where status='offered';
alter table public.live_share_offers enable row level security;
revoke all on public.live_share_offers from public,anon,authenticated;
grant select,insert,update,delete on public.live_share_offers to service_role;

create function public.live_share_action(p_world uuid,p_actor uuid,p_revision bigint,p_action text,
 p_company uuid,p_offer uuid default null,p_quantity integer default null,p_price integer default null)
returns uuid language plpgsql set search_path='' as $$
declare w public.live_worlds%rowtype; c public.live_companies%rowtype; o public.live_share_offers%rowtype;
 own integer; cost integer; parks jsonb; buyer_cash numeric; seller_cash numeric;
begin
 select * into w from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return null; end if;
 select * into c from public.live_companies where id=p_company and world_id=p_world;
 if not found then return null; end if;
 if p_action='listShares' then
   if p_quantity is null or p_price is null or p_quantity not between 1 and 1000000 or p_price not between 1 and 1000000 or p_quantity::bigint*p_price>1000000 then return null; end if;
   select shares into own from public.live_company_shares where company_id=c.id and holder_id=p_actor;
   if own is null or p_quantity>own or (c.operator_id=p_actor and p_quantity=own) then return null; end if;
   update public.live_share_offers set status='cancelled',closed_at=clock_timestamp()
     where company_id=c.id and seller_id=p_actor and status='offered' and deadline_at<=clock_timestamp();
   if exists(select 1 from public.live_share_offers where company_id=c.id and seller_id=p_actor and status='offered') then return null; end if;
   insert into public.live_share_offers(company_id,world_id,seller_id,quantity,price)
     values(c.id,p_world,p_actor,p_quantity,p_price) returning * into o;
   return o.id;
 end if;
 select * into o from public.live_share_offers where id=p_offer and company_id=c.id;
 if not found or o.status<>'offered' then return null; end if;
 if p_action='cancelShares' then
   if o.seller_id<>p_actor then return null; end if;
   update public.live_share_offers set status='cancelled',closed_at=clock_timestamp() where id=o.id;
   return o.id;
 end if;
 if p_action is distinct from 'buyShares' or o.deadline_at<=clock_timestamp() or o.seller_id=p_actor
 or p_quantity is distinct from o.quantity or p_price is distinct from o.price then return null; end if;
 -- No ownership changes during a live ballot or an approved primary issue.
 if exists(select 1 from public.live_company_proposals where company_id=c.id and status in ('voting','offered') and deadline_at>clock_timestamp()) then return null; end if;
 if exists(select 1 from public.live_loans where world_id=p_world and borrower_id=p_actor and status='defaulted')
 or exists(select 1 from public.live_research_contracts where world_id=p_world and provider_id=p_actor and penalty_due>penalty_paid) then return null; end if;
 select shares into own from public.live_company_shares where company_id=c.id and holder_id=o.seller_id;
 if own is null or own<o.quantity or (o.seller_id=c.operator_id and own=o.quantity) then return null; end if;
 select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=p_world;
 buyer_cash:=(parks->p_actor::text->'s'->>'money')::numeric;
 seller_cash:=(parks->o.seller_id::text->'s'->>'money')::numeric;
 cost:=o.quantity*o.price;
 if buyer_cash is null or seller_cash is null or buyer_cash<cost then return null; end if;
 parks:=jsonb_set(parks,array[p_actor::text,'s','money'],to_jsonb(buyer_cash-cost));
 parks:=jsonb_set(parks,array[o.seller_id::text,'s','money'],to_jsonb(seller_cash+cost));
 if own=o.quantity then
   delete from public.live_company_shares where company_id=c.id and holder_id=o.seller_id;
 else
   update public.live_company_shares set shares=shares-o.quantity where company_id=c.id and holder_id=o.seller_id;
 end if;
 insert into public.live_company_shares values(c.id,p_world,p_actor,o.quantity)
 on conflict(company_id,holder_id) do update set shares=live_company_shares.shares+excluded.shares;
 update public.live_share_offers set status='sold',buyer_id=p_actor,closed_at=clock_timestamp() where id=o.id;
 if not public.live_commit_world(p_world,w.revision,w.ticks,parks) then raise exception 'Share trade checkpoint conflict'; end if;
 return o.id;
end $$;

create function public.live_company_market_view(p_world uuid,p_actor uuid) returns jsonb
language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(company||jsonb_build_object('secondaryOffers',(
   select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc),'[]') from (
     select o.id,o.quantity,o.price,o.status,o.created_at,o.deadline_at,o.closed_at,
       m.park_name as seller,b.park_name as buyer,o.seller_id=p_actor as mine,
       coalesce(o.buyer_id=p_actor,false) as bought
     from public.live_share_offers o
     join public.live_members m on m.world_id=o.world_id and m.user_id=o.seller_id
     left join public.live_members b on b.world_id=o.world_id and b.user_id=o.buyer_id
     where o.company_id=(company->>'id')::uuid and o.world_id=p_world
     and ((o.status='offered' and o.deadline_at>now()) or o.seller_id=p_actor or o.buyer_id=p_actor)
     order by (o.status='offered' and o.deadline_at>now()) desc,o.created_at desc limit 50
   ) q
 )) order by company->>'name',company->>'id'),'[]')
 from jsonb_array_elements(public.live_company_view(p_world,p_actor)) as t(company);
$$;
revoke all on function public.live_share_action(uuid,uuid,bigint,text,uuid,uuid,integer,integer),
 public.live_company_market_view(uuid,uuid) from public,anon,authenticated;
grant execute on function public.live_share_action(uuid,uuid,bigint,text,uuid,uuid,integer,integer),
 public.live_company_market_view(uuid,uuid) to service_role;
