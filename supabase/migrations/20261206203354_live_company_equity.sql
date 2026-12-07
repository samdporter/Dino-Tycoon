-- Park-backed companies; all mutations serialize on the existing world lock.
create table public.live_companies (
 id uuid primary key default gen_random_uuid(), world_id uuid not null, operator_id uuid not null,
 name text not null check(char_length(name) between 1 and 80),
 description text not null default '' check(char_length(description)<=500),
 disclose_cash boolean not null default false,
 unique(world_id,operator_id), unique(id,world_id),
 foreign key(world_id,operator_id) references public.live_members(world_id,user_id)
);
create table public.live_company_shares (
 company_id uuid not null, world_id uuid not null, holder_id uuid not null,
 shares integer not null check(shares between 1 and 1000000),
 primary key(company_id,holder_id),
 foreign key(company_id,world_id) references public.live_companies(id,world_id),
 foreign key(world_id,holder_id) references public.live_members(world_id,user_id)
);
create table public.live_company_proposals (
 id uuid primary key default gen_random_uuid(), company_id uuid not null references public.live_companies(id),
 kind text not null check(kind in ('issue','dividend')),
 quantity integer not null check(quantity between 1 and 1000000),
 price integer not null check(price between 1 and 1000000),
 electorate integer not null check(electorate between 1 and 1000000),
 votes jsonb not null default '{}',
 status text not null default 'voting' check(status in ('voting','offered','sold','paid','cancelled','rejected')),
 deadline_at timestamptz not null default (now()+interval '24 hours'),
 created_at timestamptz not null default now(), buyer_id uuid
);
create unique index live_company_one_pending on public.live_company_proposals(company_id)
 where status in ('voting','offered');
create table public.live_company_ledger (
 id bigint generated always as identity primary key, company_id uuid not null references public.live_companies(id),
 proposal_id uuid not null references public.live_company_proposals(id),
 holder_id uuid not null, kind text not null check(kind in ('investment','dividend')),
 amount integer not null check(amount>0), shares integer not null check(shares>0),
 created_at timestamptz not null default now(), unique(proposal_id,holder_id)
);
alter table public.live_companies enable row level security;
alter table public.live_company_shares enable row level security;
alter table public.live_company_proposals enable row level security;
alter table public.live_company_ledger enable row level security;
revoke all on public.live_companies,public.live_company_shares,public.live_company_proposals,public.live_company_ledger from public,anon,authenticated;
grant select,insert,update,delete on public.live_companies,public.live_company_shares,public.live_company_proposals,public.live_company_ledger to service_role;
grant usage,select on sequence public.live_company_ledger_id_seq to service_role;

create function public.live_company_view(p_world uuid,p_actor uuid) returns jsonb
language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(t) order by t.name,t.id),'[]'::jsonb) from (
 select c.id,c.name,c.description,c.operator_id=p_actor as mine,
 m.park_name as operator,
 (select sum(s.shares) from public.live_company_shares s where s.company_id=c.id) as "totalShares",
 coalesce((select s.shares from public.live_company_shares s where s.company_id=c.id and s.holder_id=p_actor),0) as "myShares",
 case when c.disclose_cash or c.operator_id=p_actor then (cp.checkpoint->'s'->>'money')::numeric end as cash,
 c.disclose_cash as "discloseCash",
 (select coalesce(jsonb_agg(jsonb_build_object('holder',hm.park_name,'shares',s.shares) order by s.shares desc,hm.park_name),'[]')
 from public.live_company_shares s join public.live_members hm on hm.world_id=s.world_id and hm.user_id=s.holder_id where s.company_id=c.id) as holders,
 (select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc),'[]') from (
 select p.id,p.kind,p.quantity,p.price,p.electorate,p.status,p.deadline_at,p.created_at,
 p.votes->p_actor::text as voted
 from public.live_company_proposals p where p.company_id=c.id and
 ((p.status='offered' and p.deadline_at>now()) or exists(select 1 from public.live_company_shares s where s.company_id=c.id and s.holder_id=p_actor))
 order by p.created_at desc limit 30) q) as proposals,
 (select coalesce(jsonb_agg(to_jsonb(l) order by l.created_at desc),'[]') from (
 select e.kind,e.amount,e.shares,e.created_at from public.live_company_ledger e where e.company_id=c.id and e.holder_id=p_actor order by e.id desc limit 30) l) as receipts
 from public.live_companies c join public.live_members m on m.world_id=c.world_id and m.user_id=c.operator_id
 left join public.live_checkpoints cp on cp.world_id=c.world_id and cp.user_id=c.operator_id
 where c.world_id=p_world and exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor)
 ) t;
$$;

create function public.live_company_action(p_world uuid,p_actor uuid,p_revision bigint,p_action text,
 p_company uuid default null,p_proposal uuid default null,p_name text default null,p_description text default null,
 p_disclose boolean default null,p_quantity integer default null,p_price integer default null,p_yes boolean default null)
returns uuid language plpgsql set search_path='' as $$
declare w public.live_worlds%rowtype; c public.live_companies%rowtype; p public.live_company_proposals%rowtype;
 parks jsonb; total integer; own integer; yes_shares integer; no_shares integer; cost integer; r record;
 owner_key text; actor_key text:=p_actor::text; cash numeric; changed boolean:=false;
begin
 select * into w from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return null; end if;
 if p_action='found' then
   if p_name is null or char_length(btrim(p_name)) not between 1 and 80 or coalesce(char_length(p_description),0)>500
   or exists(select 1 from public.live_companies where world_id=p_world and operator_id=p_actor) then return null; end if;
   insert into public.live_companies(world_id,operator_id,name,description,disclose_cash)
   values(p_world,p_actor,btrim(p_name),coalesce(p_description,''),coalesce(p_disclose,false)) returning * into c;
   insert into public.live_company_shares values(c.id,p_world,p_actor,1000);
   return c.id;
 end if;
 select * into c from public.live_companies where id=p_company and world_id=p_world;
 if not found then return null; end if;
 owner_key:=c.operator_id::text;
 select sum(shares)::integer,coalesce(sum(shares) filter(where holder_id=p_actor),0)::integer into total,own
 from public.live_company_shares where company_id=c.id;
 if p_action='profile' then
   if c.operator_id<>p_actor or p_name is null or char_length(btrim(p_name)) not between 1 and 80 or coalesce(char_length(p_description),0)>500 or p_disclose is null then return null; end if;
   update public.live_companies set name=btrim(p_name),description=coalesce(p_description,''),disclose_cash=p_disclose where id=c.id;
   return c.id;
 end if;
 -- Expired offers and votes never execute. Close them before a new proposal.
 if p_action in ('issue','dividend') then
   if c.operator_id<>p_actor or own=0 or p_price is null or p_price not between 1 and 1000000 then return null; end if;
   if p_action='issue' and (p_quantity is null or p_quantity<1 or p_quantity>1000000-total) then return null; end if;
   if p_action='dividend' then p_quantity:=total; end if;
   if p_quantity::bigint*p_price>1000000 then return null; end if;
   update public.live_company_proposals set status='cancelled' where company_id=c.id and status in ('voting','offered') and deadline_at<=clock_timestamp();
   if exists(select 1 from public.live_company_proposals where company_id=c.id and status in ('voting','offered')) then return null; end if;
   insert into public.live_company_proposals(company_id,kind,quantity,price,electorate,votes)
   values(c.id,p_action,p_quantity,p_price,total,jsonb_build_object(actor_key,true)) returning * into p;
 elsif p_action in ('vote','buy','cancel') then
   select * into p from public.live_company_proposals where id=p_proposal and company_id=c.id;
   if not found or p.status not in ('voting','offered') or p.deadline_at<=clock_timestamp() then return null; end if;
   if p_action='cancel' then
     if c.operator_id<>p_actor then return null; end if;
     update public.live_company_proposals set status='cancelled' where id=p.id;
     return p.id;
   elsif p_action='vote' then
     if p.status<>'voting' or own=0 or p_yes is null or p.votes ? actor_key then return null; end if;
     p.votes:=p.votes||jsonb_build_object(actor_key,p_yes);
   elsif p.status<>'offered' or p.kind<>'issue' or p_actor=c.operator_id or
     p_quantity is distinct from p.quantity or p_price is distinct from p.price then return null;
   end if;
 else return null;
 end if;
 if total<>p.electorate then raise exception 'Share register changed during proposal'; end if;
 if p_action<>'buy' then
   select coalesce(sum(shares) filter(where p.votes->>holder_id::text='true'),0),
          coalesce(sum(shares) filter(where p.votes->>holder_id::text='false'),0)
   into yes_shares,no_shares from public.live_company_shares where company_id=c.id;
   update public.live_company_proposals set votes=p.votes where id=p.id;
   if yes_shares*2<=total then
     if no_shares*2>=total then update public.live_company_proposals set status='rejected' where id=p.id; end if;
     return p.id;
   end if;
   if p.kind='issue' then
     update public.live_company_proposals set status='offered',deadline_at=clock_timestamp()+interval '24 hours' where id=p.id;
     return p.id;
   end if;
 end if;
 select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=p_world;
 cost:=p.quantity*p.price;
 if p_action='buy' then
   cash:=(parks->actor_key->'s'->>'money')::numeric;
   if cash is null or cash<cost or parks->owner_key->'s'->>'money' is null or
      exists(select 1 from public.live_loans where world_id=p_world and borrower_id=p_actor and status='defaulted') or
      exists(select 1 from public.live_research_contracts where world_id=p_world and provider_id=p_actor and penalty_due>penalty_paid) then return null; end if;
   parks:=jsonb_set(parks,array[actor_key,'s','money'],to_jsonb(cash-cost));
   parks:=jsonb_set(parks,array[owner_key,'s','money'],to_jsonb((parks->owner_key->'s'->>'money')::numeric+cost));
   insert into public.live_company_shares values(c.id,p_world,p_actor,p.quantity)
   on conflict(company_id,holder_id) do update set shares=live_company_shares.shares+excluded.shares;
   insert into public.live_company_ledger(company_id,proposal_id,holder_id,kind,amount,shares) values(c.id,p.id,p_actor,'investment',cost,p.quantity);
   update public.live_company_proposals set status='sold',buyer_id=p_actor where id=p.id;
 else
   cash:=(parks->owner_key->'s'->>'money')::numeric;
   if cash is null or cash<cost or exists(select 1 from public.live_loans where world_id=p_world and borrower_id=c.operator_id and status='defaulted')
   or exists(select 1 from public.live_research_contracts where world_id=p_world and provider_id=c.operator_id and penalty_due>penalty_paid) then
     update public.live_company_proposals set status='cancelled' where id=p.id;
     return p.id;
   end if;
   parks:=jsonb_set(parks,array[owner_key,'s','money'],to_jsonb(cash-cost));
   for r in select holder_id,shares from public.live_company_shares where company_id=c.id loop
     if parks->r.holder_id::text->'s'->>'money' is null then raise exception 'Missing shareholder checkpoint'; end if;
     parks:=jsonb_set(parks,array[r.holder_id::text,'s','money'],to_jsonb((parks->r.holder_id::text->'s'->>'money')::numeric+r.shares*p.price));
     insert into public.live_company_ledger(company_id,proposal_id,holder_id,kind,amount,shares) values(c.id,p.id,r.holder_id,'dividend',r.shares*p.price,r.shares);
   end loop;
   update public.live_company_proposals set status='paid' where id=p.id;
 end if;
 if not public.live_commit_world(p_world,w.revision,w.ticks,parks) then raise exception 'Company checkpoint conflict'; end if;
 return p.id;
end $$;
revoke all on function public.live_company_view(uuid,uuid), public.live_company_action(uuid,uuid,bigint,text,uuid,uuid,text,text,boolean,integer,integer,boolean) from public,anon,authenticated;
grant execute on function public.live_company_view(uuid,uuid),public.live_company_action(uuid,uuid,bigint,text,uuid,uuid,text,text,boolean,integer,integer,boolean) to service_role;
