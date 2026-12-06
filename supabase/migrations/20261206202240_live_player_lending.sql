-- Player-funded, fixed-term credit. All cash movements use world checkpoints.
create table public.live_loans (
 id uuid primary key default gen_random_uuid(),world_id uuid not null,lender_id uuid not null,borrower_id uuid,
 principal integer not null check(principal between 1 and 1000000),
 rate_bps integer not null check(rate_bps between 0 and 5000),
 interest integer generated always as (ceil(principal::numeric*rate_bps/10000)::integer) stored,
 term_minutes integer not null check(term_minutes between 15 and 43200),
 repaid integer not null default 0 check(repaid>=0),
 status text not null default 'offered' check(status in ('offered','active','repaid','defaulted','cancelled','expired')),
 deadline_at timestamptz not null default(now()+interval '24 hours'),
 created_at timestamptz not null default now(),accepted_at timestamptz,defaulted_at timestamptz,closed_at timestamptz,
 foreign key(world_id,lender_id) references public.live_members(world_id,user_id),
 foreign key(world_id,borrower_id) references public.live_members(world_id,user_id),
 check(borrower_id is null or borrower_id<>lender_id),
 check(repaid<=principal+interest),
 check((status in ('active','repaid','defaulted'))=(borrower_id is not null)),
 check((status='repaid')=(repaid=principal+interest)),
 check((status in ('repaid','cancelled','expired'))=(closed_at is not null))
);
create index live_loans_due on public.live_loans(world_id,deadline_at) where status in ('offered','active');
create index live_loans_parties on public.live_loans(world_id,lender_id,borrower_id);
alter table public.live_loans enable row level security;
revoke all on public.live_loans from public,anon,authenticated;
grant select,insert,update on public.live_loans to service_role;

create function public.live_loan_view(p_world uuid,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at desc,t.id),'[]'::jsonb) from (
 select l.id,l.principal,l.rate_bps as "rateBps",l.interest,l.term_minutes as "termMinutes",l.repaid,l.status,
 l.deadline_at as "deadlineAt",l.defaulted_at as "defaultedAt",l.created_at,
 a.park_name lender,b.park_name borrower,l.lender_id=p_actor as mine,coalesce(l.borrower_id=p_actor,false) as borrowed
 from public.live_loans l join public.live_members a on a.world_id=l.world_id and a.user_id=l.lender_id
 left join public.live_members b on b.world_id=l.world_id and b.user_id=l.borrower_id
 where l.world_id=p_world and (l.status='offered' or l.lender_id=p_actor or l.borrower_id=p_actor)
 and exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor)
 order by (l.status in ('offered','active','defaulted')) desc,l.created_at desc,l.id limit 500
 ) t;
$$;

-- Offer funding, acceptance, cancellation and voluntary repayment use one lock.
create function public.live_loan_action(p_world uuid,p_actor uuid,p_revision bigint,p_action text,p_loan uuid default null,p_principal integer default null,p_rate integer default null,p_minutes integer default null,p_amount integer default null)
returns uuid language plpgsql security invoker set search_path='' as $$
declare w public.live_worlds%rowtype; l public.live_loans%rowtype; parks jsonb; k text; other text; amount integer; balance numeric; gid uuid;
begin
 select * into w from public.live_worlds where id=p_world and revision=p_revision for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return null; end if;
 select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=p_world;
 k:=p_actor::text; balance:=(parks->k->'s'->>'money')::numeric;
 if balance is null then return null; end if;
 if p_action='offer' then
   if p_principal is null or p_principal not between 1 and 1000000 or p_rate is null or p_rate not between 0 and 5000 or p_minutes is null or p_minutes not between 15 and 43200 or balance<p_principal then return null; end if;
   if (select count(*) from public.live_loans where world_id=p_world and lender_id=p_actor and status in ('offered','active','defaulted'))>=10 then return null; end if;
   if exists(select 1 from public.live_loans where world_id=p_world and borrower_id=p_actor and status='defaulted') then return null; end if;
   parks:=jsonb_set(parks,array[k],public.live_adjust_contract_cash(parks->k,-p_principal));
   insert into public.live_loans(world_id,lender_id,principal,rate_bps,term_minutes) values(p_world,p_actor,p_principal,p_rate,p_minutes) returning id into gid;
 else
   select * into l from public.live_loans where world_id=p_world and id=p_loan;
   if not found then return null; end if;
   gid:=l.id;
   if p_action='accept' then
     if l.status<>'offered' or l.deadline_at<=clock_timestamp() or l.lender_id=p_actor or p_principal is distinct from l.principal or p_rate is distinct from l.rate_bps or p_minutes is distinct from l.term_minutes then return null; end if;
     if exists(select 1 from public.live_loans where world_id=p_world and borrower_id=p_actor and status='defaulted') or exists(select 1 from public.live_research_contracts where world_id=p_world and provider_id=p_actor and penalty_due>penalty_paid) then return null; end if;
     if (select count(*) from public.live_loans where world_id=p_world and borrower_id=p_actor and status='active')>=5 then return null; end if;
     parks:=jsonb_set(parks,array[k],public.live_adjust_contract_cash(parks->k,l.principal));
     update public.live_loans set status='active',borrower_id=p_actor,accepted_at=clock_timestamp(),deadline_at=clock_timestamp()+make_interval(mins=>l.term_minutes) where id=l.id;
   elsif p_action='cancel' then
     if l.status<>'offered' or l.lender_id<>p_actor then return null; end if;
     parks:=jsonb_set(parks,array[k],public.live_adjust_contract_cash(parks->k,l.principal));
     update public.live_loans set status='cancelled',closed_at=clock_timestamp() where id=l.id;
   elsif p_action='repay' then
     if l.status not in ('active','defaulted') or l.borrower_id is distinct from p_actor or p_amount is null or p_amount<=0 or p_amount>l.principal+l.interest-l.repaid or balance<p_amount then return null; end if;
     other:=l.lender_id::text;
     if parks->other is null then return null; end if;
     parks:=jsonb_set(parks,array[k],public.live_adjust_contract_cash(parks->k,-p_amount));
     parks:=jsonb_set(parks,array[other],public.live_adjust_contract_cash(parks->other,p_amount));
     update public.live_loans set repaid=repaid+p_amount,status=case when repaid+p_amount=principal+interest then 'repaid' else status end,
       closed_at=case when repaid+p_amount=principal+interest then clock_timestamp() else null end where id=l.id;
   else return null;
   end if;
 end if;
 if not public.live_commit_world(p_world,w.revision,w.ticks,parks) then raise exception 'Loan checkpoint conflict'; end if;
 return gid;
end $$;

-- Offline expiry: settle only once at maturity, any unpaid amount becomes debt.
create function public.live_reconcile_loans(p_world uuid,p_actor uuid) returns integer
language plpgsql security invoker set search_path='' as $$
declare w public.live_worlds%rowtype;l public.live_loans%rowtype;parks jsonb;k text;other text;amount integer;changed integer:=0;t timestamptz:=clock_timestamp();
begin
 select * into w from public.live_worlds where id=p_world for update;
 if not found or not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return -1; end if;
 select jsonb_object_agg(user_id::text,checkpoint) into parks from public.live_checkpoints where world_id=p_world;
 for l in select * from public.live_loans where world_id=p_world and status in ('offered','active') and deadline_at<=t order by deadline_at,id for update
 loop
   other:=l.lender_id::text;
   if l.status='offered' then
     parks:=jsonb_set(parks,array[other],public.live_adjust_contract_cash(parks->other,l.principal));
     update public.live_loans set status='expired',closed_at=t where id=l.id;
   else
     k:=l.borrower_id::text;
     amount:=least(l.principal+l.interest-l.repaid,greatest(0,floor((parks->k->'s'->>'money')::numeric)))::integer;
     if amount>0 then
       parks:=jsonb_set(parks,array[k],public.live_adjust_contract_cash(parks->k,-amount));
       parks:=jsonb_set(parks,array[other],public.live_adjust_contract_cash(parks->other,amount));
     end if;
     update public.live_loans set repaid=repaid+amount,status=case when repaid+amount=principal+interest then 'repaid' else 'defaulted' end,
       closed_at=case when repaid+amount=principal+interest then t else null end,
       defaulted_at=case when repaid+amount<principal+interest then t else null end where id=l.id;
   end if;
   changed:=changed+1;
 end loop;
 if changed>0 and not public.live_commit_world(p_world,w.revision,w.ticks,parks) then raise exception 'Loan reconciliation conflict'; end if;
 return changed;
end $$;
create or replace function public.live_load_world(p_world uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', w.id, 'name', w.name, 'ticks', w.ticks, 'revision', w.revision,
    'economic_now', statement_timestamp(),
    'next_contract_deadline', (select min(c.deadline_at) from public.live_research_contracts c where c.world_id=w.id and c.status in ('open','claimed')),
    'next_loan_deadline',(select min(l.deadline_at) from public.live_loans l where l.world_id=w.id and l.status in ('offered','active')),
    'commercial', coalesce((select jsonb_object_agg(m.user_id::text,jsonb_build_object(
      'delivered', (select count(*) from public.live_research_contracts c where c.world_id=w.id and c.provider_id=m.user_id and c.status='delivered'),
      'defaults', (select count(*) from public.live_research_contracts c where c.world_id=w.id and c.provider_id=m.user_id and c.status='defaulted'),
      'loanDebt',(select coalesce(sum(l.principal+l.interest-l.repaid),0) from public.live_loans l where l.world_id=w.id and l.borrower_id=m.user_id and l.status='defaulted'),
      'loanDefaults',(select count(*) from public.live_loans l where l.world_id=w.id and l.borrower_id=m.user_id and l.defaulted_at is not null),
      'debt', (select coalesce(sum(c.penalty_due-c.penalty_paid),0) from public.live_research_contracts c where c.world_id=w.id and c.provider_id=m.user_id)
    )) from public.live_members m where m.world_id=w.id),'{}'::jsonb),
    'members', coalesce((select jsonb_agg(jsonb_build_object(
      'id', m.user_id, 'name', m.park_name, 'checkpoint', c.checkpoint
    ) order by m.user_id)
    from public.live_members m left join public.live_checkpoints c
      on c.world_id=m.world_id and c.user_id=m.user_id
    where m.world_id=w.id), '[]'::jsonb))
  from public.live_worlds w where w.id=p_world;
$$;
create or replace function public.live_transition_contract(p_world uuid,p_actor uuid,p_contract uuid,p_action text,p_revision bigint,p_ticks bigint,p_parks jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare c public.live_research_contracts%rowtype; customer jsonb; provider jsonb; next_customer jsonb; next_provider jsonb; delta numeric; q numeric;
begin
  perform 1 from public.live_worlds where id=p_world and revision=p_revision and ticks=p_ticks for update;
  if not found then return false; end if;
  if not exists(select 1 from public.live_members where world_id=p_world and user_id=p_actor) then return false; end if;
  select * into c from public.live_research_contracts where id=p_contract and world_id=p_world for update;
  if not found or c.status not in ('open','claimed') then return false; end if;
  if p_action='claim' then
    if c.status<>'open' or c.customer_id=p_actor or clock_timestamp()>=c.deadline_at then return false; end if;
    if (select count(*) from public.live_research_contracts where world_id=p_world and provider_id=p_actor and status='claimed')>=10 then return false; end if;
    if exists(select 1 from public.live_research_contracts where world_id=p_world and provider_id=p_actor and penalty_due>penalty_paid) or exists(select 1 from public.live_loans where world_id=p_world and borrower_id=p_actor and status='defaulted') then return false; end if;
    update public.live_research_contracts set status='claimed',provider_id=p_actor where id=c.id;
    return true;
  end if;
  select checkpoint->'s' into customer from public.live_checkpoints where world_id=p_world and user_id=c.customer_id;
  next_customer:=p_parks->c.customer_id::text->'s';
  if p_action='refund' then
    if p_actor<>c.customer_id or c.status<>'open' or clock_timestamp()>=c.deadline_at then return false; end if;
    delta:=(next_customer->>'money')::numeric-(customer->>'money')::numeric;
    if delta is null or abs(delta-c.reward)>0.000001 then return false; end if;
    if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
    update public.live_research_contracts set status='refunded',closed_at=now() where id=c.id;
    return true;
  end if;
  if p_action is distinct from 'deliver' or c.status<>'claimed' or c.provider_id is distinct from p_actor or clock_timestamp()>=c.deadline_at then return false; end if;
  select checkpoint->'s' into provider from public.live_checkpoints where world_id=p_world and user_id=c.provider_id;
  next_provider:=p_parks->c.provider_id::text->'s';
  q:=(provider->'research'->'genomes'->>c.species)::numeric;
  if q is null or q<c.target then return false; end if;
  if (next_provider->'research'->'genomes'->>c.species)::numeric is distinct from q then return false; end if;
  q:=(customer->'research'->'genomes'->>c.species)::numeric;
  if q is null or (next_customer->'research'->'genomes'->>c.species)::numeric is distinct from greatest(q,c.target) then return false; end if;
  if (next_customer->>'money')::numeric is distinct from (customer->>'money')::numeric then return false; end if;
  delta:=(next_provider->>'money')::numeric-(provider->>'money')::numeric;
  if delta is null or abs(delta-c.reward)>0.000001 then return false; end if;
  if not public.live_commit_world(p_world,p_revision,p_ticks,p_parks) then return false; end if;
  update public.live_research_contracts set status='delivered',closed_at=now() where id=c.id;
  return true;
end $$;
revoke all on function public.live_loan_view(uuid,uuid),public.live_loan_action(uuid,uuid,bigint,text,uuid,integer,integer,integer,integer),public.live_reconcile_loans(uuid,uuid) from public,anon,authenticated;
grant execute on function public.live_loan_view(uuid,uuid),public.live_loan_action(uuid,uuid,bigint,text,uuid,integer,integer,integer,integer),public.live_reconcile_loans(uuid,uuid) to service_role;
