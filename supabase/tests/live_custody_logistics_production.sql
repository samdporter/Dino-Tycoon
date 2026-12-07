begin;
do $$
declare
  producer uuid := gen_random_uuid();
  buyer uuid := gen_random_uuid();
  custodian uuid := gen_random_uuid();
  carrier uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  w uuid := gen_random_uuid();
  rev bigint := 0;
  parks jsonb;

  -- Production job variables
  v_job1 uuid;
  v_job1_dup uuid;
  v_job2 uuid;
  v_producer_money numeric;

  -- Warehouse & lot variables
  v_wh_ex uuid;
  v_wh_ex2 uuid;
  v_wh_cust uuid;
  v_offer_listed uuid;
  v_prop_reserved uuid;
  v_lot_amber uuid;
  v_lot_reag uuid;
  v_buyer_lot uuid;
  v_ship_count_before bigint;

  -- Withdrawal & shipment variables
  v_sh_wd uuid;
  v_sh_wd2 uuid;
  v_sh_dino uuid := gen_random_uuid();
  v_sh_egg uuid := gen_random_uuid();
  v_prev_arrives_at timestamptz;

  -- Carrier service variables
  v_svc_comm_exp uuid;
  v_svc_comm_exp2 uuid;
  v_svc_egg uuid;
  v_svc_dino uuid;
  v_comm_fee integer;
  v_comm_cost integer;
  v_dino_fee integer;
  v_dino_cost integer;
  v_egg_fee integer;
  v_egg_cost integer;

  -- Balances & conservation tracking
  v_initial_money constant numeric := 7000;
  v_buyer_money numeric;
  v_cust_money numeric;
  v_carrier_money numeric;

  v_tbl text;
  v_fn text;
begin
  -- 1. RLS & privilege lockdown on all new Batch D-F tables, RPCs, and helpers.
  foreach v_tbl in array array[
    'public.live_warehouses',
    'public.live_inventory_lots',
    'public.live_carrier_services',
    'public.live_production_jobs'
  ] loop
    assert (select relrowsecurity from pg_class where oid = v_tbl::regclass);
    assert not has_table_privilege('authenticated', v_tbl, 'select');
    assert not has_table_privilege('authenticated', v_tbl, 'insert');
    assert not has_table_privilege('authenticated', v_tbl, 'update');
    assert not has_table_privilege('authenticated', v_tbl, 'delete');
    assert not has_table_privilege('anon', v_tbl, 'select');
    assert not has_table_privilege('anon', v_tbl, 'insert');
    assert not has_table_privilege('anon', v_tbl, 'update');
    assert not has_table_privilege('anon', v_tbl, 'delete');
  end loop;

  foreach v_fn in array array[
    'public.live_collect_shipment(uuid,uuid,uuid,bigint,bigint,jsonb,bigint)',
    'public.live_pay_carriage(uuid,uuid,uuid,bigint,bigint,jsonb)',
    'public.live_ensure_exchange_warehouse(uuid,uuid)',
    'public.live_register_warehouse(uuid,uuid,text,text,text,integer,integer)',
    'public.live_warehouse_deposit(uuid,uuid,uuid,bigint,bigint,jsonb,text,bigint,integer)',
    'public.live_warehouse_list_lot(uuid,uuid,uuid,integer)',
    'public.live_warehouse_buy_lot(uuid,uuid,uuid,integer,bigint,bigint,jsonb)',
    'public.live_warehouse_withdraw(uuid,uuid,uuid,integer,bigint,bigint,jsonb,integer,integer,uuid,integer)',
    'public.live_carrier_quote_fee(integer,integer,integer)',
    'public.live_carrier_transit_mins(integer,text)',
    'public.live_carrier_operating_cost(text,integer,text)',
    'public.live_upsert_carrier_service(uuid,uuid,text,text,integer,integer,boolean)',
    'public.live_book_carrier_service(uuid,uuid,uuid,uuid,bigint,bigint,integer,integer,integer,jsonb)',
    'public.live_start_production_job(uuid,uuid,bigint,bigint,jsonb,text,bigint,integer,integer,integer,text)',
    'public.live_collect_production_job(uuid,uuid,uuid,bigint,bigint,jsonb)'
  ] loop
    assert not has_function_privilege('authenticated', v_fn, 'execute');
    assert not has_function_privilege('anon', v_fn, 'execute');
  end loop;

  -- 2. World & member setup (4 members + 1 outsider; total initial money = 7000).
  insert into auth.users(id) values (producer), (buyer), (custodian), (carrier), (outsider);
  insert into public.live_worlds(id, owner_id, name, invite_digest)
    values (w, producer, 'Custody logistics production fixture', repeat('f', 64));
  insert into public.live_members(world_id, user_id, park_name) values
    (w, producer, 'Producer Lab'),
    (w, buyer, 'Buyer Park'),
    (w, custodian, 'Cold Storage Co'),
    (w, carrier, 'Express Freight');

  insert into public.live_checkpoints(world_id, user_id, checkpoint) values
    (
      w, producer,
      '{
        "v":2,
        "s":{
          "money":2000,
          "objects":[
            {"id":10,"type":"research_lab"},
            {"id":11,"type":"live_cold_store"},
            {"id":12,"type":"live_freight_depot"}
          ],
          "research":{
            "samples":[
              {"id":101,"site":"morrison","grade":2,"day":1,"degraded":false},
              {"id":102,"site":"morrison","grade":2,"day":2,"degraded":false},
              {"id":103,"site":"morrison","grade":2,"day":3,"degraded":false}
            ]
          },
          "liveCommodities":{}
        }
      }'::jsonb
    ),
    (
      w, buyer,
      '{"v":2,"s":{"money":3000,"objects":[{"id":20,"type":"research_lab"}],"research":{"samples":[]},"finance":{"today":{"other":0}},"liveCommodities":{}}}'::jsonb
    ),
    (
      w, custodian,
      '{"v":2,"s":{"money":1000,"objects":[],"research":{"samples":[]}}}'::jsonb
    ),
    (
      w, carrier,
      '{"v":2,"s":{"money":1000,"objects":[{"id":1,"type":"live_freight_depot"}],"finance":{"today":{"other":0}},"liveIndustry":{"fleet":1}}}'::jsonb
    );

  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;

  assert (public.live_load_world(w)->>'collaboration_preset') = 'cooperative';

  -- 3. Batch F — Production Jobs.
  -- Reject non-member
  assert public.live_start_production_job(
    w, outsider, rev, 0, parks, 'lab_reagents', 10, 140, 4, 5, 'prod-outsider'
  ) is null;
  -- Reject stale revision
  assert public.live_start_production_job(
    w, producer, rev + 1, 0, jsonb_set(parks, array[producer::text, 's', 'money'], '1860'::jsonb),
    'lab_reagents', 10, 140, 4, 5, 'prod-stale'
  ) is null;
  -- Reject missing facility and invalid facility type
  assert public.live_start_production_job(
    w, producer, rev, 0, jsonb_set(parks, array[producer::text, 's', 'money'], '1860'::jsonb),
    'lab_reagents', 999, 140, 4, 5, 'prod-missing-fac'
  ) is null;
  assert public.live_start_production_job(
    w, producer, rev, 0, jsonb_set(parks, array[producer::text, 's', 'money'], '1860'::jsonb),
    'lab_reagents', 12, 140, 4, 5, 'prod-wrong-fac'
  ) is null;
  -- Reject tampered recipe cost / quantity / duration on unupgraded research_lab
  assert public.live_start_production_job(
    w, producer, rev, 0, jsonb_set(parks, array[producer::text, 's', 'money'], '1860'::jsonb),
    'lab_reagents', 10, 140, 10, 5, 'prod-tampered-qty'
  ) is null;
  assert public.live_start_production_job(
    w, producer, rev, 0, jsonb_set(parks, array[producer::text, 's', 'money'], '1881'::jsonb),
    'lab_reagents', 10, 119, 6, 5, 'prod-tampered-unupgraded'
  ) is null;
  -- Reject insufficient funds
  assert public.live_start_production_job(
    w, producer, rev, 0, jsonb_set(parks, array[producer::text, 's', 'money'], '-3000'::jsonb),
    'lab_reagents', 10, 140, 4, 5, 'prod-too-poor'
  ) is null;
  assert (select revision from public.live_worlds where id = w) = rev;

  -- Start production job on unupgraded research_lab (id=10): input_cost=140, output=4 lab_reagents
  parks := jsonb_set(parks, array[producer::text, 's', 'money'], to_jsonb(2000 - 140));
  v_job1 := public.live_start_production_job(
    w, producer, rev, 0, parks, 'lab_reagents', 10, 140, 4, 5, 'prod-1'
  );
  assert v_job1 is not null;
  rev := rev + 1;
  assert (select status from public.live_production_jobs where id = v_job1) = 'running';
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = producer) = 1860;

  -- Idempotency key returns same ID without double-charging or advancing revision
  v_job1_dup := public.live_start_production_job(
    w, producer, rev, 0, parks, 'lab_reagents', 10, 140, 4, 5, 'prod-1'
  );
  assert v_job1_dup = v_job1;
  assert (select revision from public.live_worlds where id = w) = rev;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = producer) = 1860;

  -- Reject duplicate running job on same facility
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  assert public.live_start_production_job(
    w, producer, rev, 0, jsonb_set(parks, array[producer::text, 's', 'money'], to_jsonb(1860 - 140)),
    'lab_reagents', 10, 140, 4, 5, 'prod-dup-fac'
  ) is null;

  -- Collect rejects before completes_at
  assert not public.live_collect_production_job(
    w, producer, v_job1, rev, 0,
    jsonb_set(parks, array[producer::text, 's', 'liveCommodities', 'lab_reagents'], '4'::jsonb)
  );

  -- Advance completes_at into the past and collect atomically
  update public.live_production_jobs set completes_at = now() - interval '1 minute' where id = v_job1;
  parks := jsonb_set(parks, array[producer::text, 's', 'liveCommodities', 'lab_reagents'], '4'::jsonb);
  assert public.live_collect_production_job(w, producer, v_job1, rev, 0, parks);
  rev := rev + 1;
  assert (select status from public.live_production_jobs where id = v_job1) = 'completed';
  assert (select completed_at from public.live_production_jobs where id = v_job1) is not null;
  assert (select (checkpoint->'s'->'liveCommodities'->>'lab_reagents')::integer from public.live_checkpoints where world_id = w and user_id = producer) = 4;

  -- Reject second collection on same job
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  assert not public.live_collect_production_job(
    w, producer, v_job1, rev, 0,
    jsonb_set(parks, array[producer::text, 's', 'liveCommodities', 'lab_reagents'], '8'::jsonb)
  );

  -- Start & collect specialized production job on live_cold_store (id=11, cooperative preset -> cost=119, output=6)
  parks := jsonb_set(parks, array[producer::text, 's', 'money'], to_jsonb(1860 - 119));
  v_job2 := public.live_start_production_job(
    w, producer, rev, 0, parks, 'lab_reagents', 11, 119, 6, 5, 'prod-2'
  );
  assert v_job2 is not null;
  rev := rev + 1;
  update public.live_production_jobs set completes_at = now() - interval '1 minute' where id = v_job2;
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  parks := jsonb_set(parks, array[producer::text, 's', 'liveCommodities', 'lab_reagents'], '10'::jsonb);
  assert public.live_collect_production_job(w, producer, v_job2, rev, 0, parks);
  rev := rev + 1;
  assert (select (checkpoint->'s'->'liveCommodities'->>'lab_reagents')::integer from public.live_checkpoints where world_id = w and user_id = producer) = 10;

  -- 4. Batch D — Warehouses & Custody.
  -- live_ensure_exchange_warehouse rejects outsider and is idempotent for members
  assert public.live_ensure_exchange_warehouse(w, outsider) is null;
  v_wh_ex := public.live_ensure_exchange_warehouse(w, producer);
  assert v_wh_ex is not null;
  v_wh_ex2 := public.live_ensure_exchange_warehouse(w, buyer);
  assert v_wh_ex2 = v_wh_ex;
  assert (select count(*) from public.live_warehouses where world_id = w and warehouse_type = 'exchange') = 1;

  -- live_register_warehouse rejects without industrial storage
  assert public.live_register_warehouse(w, custodian, 'Cold Vault', 'cold_chain', 'northeast', 8, 15) is null;

  -- Give custodian 1 live_cold_store (max capacity = 24)
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  parks := jsonb_set(parks, array[custodian::text, 's', 'objects'], '[{"id":30,"type":"live_cold_store"}]'::jsonb);
  assert public.live_commit_world(w, rev, 0, parks);
  rev := rev + 1;

  -- Reject excessive capacity (> 24 for 1 cold store) and invalid type
  assert public.live_register_warehouse(w, custodian, 'Oversized Vault', 'cold_chain', 'northeast', 25, 15) is null;
  assert public.live_register_warehouse(w, custodian, 'Fake Exchange', 'exchange', 'northeast', 8, 15) is null;

  -- Succeeds with live_cold_store (capacity=8, handling_fee=15)
  v_wh_cust := public.live_register_warehouse(w, custodian, 'Cold Vault', 'cold_chain', 'northeast', 8, 15);
  assert v_wh_cust is not null;

  -- List sample 102 and reserve sample 103; both must be rejected by live_warehouse_deposit
  v_offer_listed := public.live_create_amber_sale(w, producer, rev, 102, 100);
  assert v_offer_listed is not null;
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_prop_reserved := public.live_create_proposal(
    w, producer, buyer, buyer, producer, rev, 0, parks,
    'morrison', 2, false, 1, 120, array[103]::bigint[], 24, 'Reserve 103', 'prop-res-103'
  );
  assert v_prop_reserved is not null;

  v_producer_money := (parks->producer::text->'s'->>'money')::numeric;
  assert public.live_warehouse_deposit(
    w, producer, v_wh_ex, rev, 0,
    jsonb_set(
      jsonb_set(parks, array[producer::text, 's', 'money'], to_jsonb(v_producer_money - 10)),
      array[producer::text, 's', 'research', 'samples'],
      (select jsonb_agg(x) from jsonb_array_elements(parks->producer::text->'s'->'research'->'samples') x where (x->>'id')::bigint <> 102)
    ),
    'amber', 102, 1
  ) is null;

  assert public.live_warehouse_deposit(
    w, producer, v_wh_ex, rev, 0,
    jsonb_set(
      jsonb_set(parks, array[producer::text, 's', 'money'], to_jsonb(v_producer_money - 10)),
      array[producer::text, 's', 'research', 'samples'],
      (select jsonb_agg(x) from jsonb_array_elements(parks->producer::text->'s'->'research'->'samples') x where (x->>'id')::bigint <> 103)
    ),
    'amber', 103, 1
  ) is null;

  -- Deposit clean amber sample 101 into exchange warehouse (handling_fee=10 sink)
  parks := jsonb_set(parks, array[producer::text, 's', 'money'], to_jsonb(v_producer_money - 10));
  parks := jsonb_set(
    parks,
    array[producer::text, 's', 'research', 'samples'],
    (select jsonb_agg(x) from jsonb_array_elements(parks->producer::text->'s'->'research'->'samples') x where (x->>'id')::bigint <> 101)
  );
  v_lot_amber := public.live_warehouse_deposit(w, producer, v_wh_ex, rev, 0, parks, 'amber', 101, 1);
  assert v_lot_amber is not null;
  rev := rev + 1;
  assert (select asset_kind from public.live_inventory_lots where id = v_lot_amber) = 'amber';
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = producer) = 1731;

  -- Deposit 6 lab_reagents into custodian warehouse (handling_fee=15 transferred to custodian)
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_producer_money := (parks->producer::text->'s'->>'money')::numeric;
  v_cust_money := (parks->custodian::text->'s'->>'money')::numeric;
  parks := jsonb_set(parks, array[producer::text, 's', 'money'], to_jsonb(v_producer_money - 15));
  parks := jsonb_set(parks, array[producer::text, 's', 'liveCommodities', 'lab_reagents'], '4'::jsonb);
  parks := jsonb_set(parks, array[custodian::text, 's', 'money'], to_jsonb(v_cust_money + 15));
  v_lot_reag := public.live_warehouse_deposit(w, producer, v_wh_cust, rev, 0, parks, 'lab_reagents', null, 6);
  assert v_lot_reag is not null;
  rev := rev + 1;
  assert (select quantity from public.live_inventory_lots where id = v_lot_reag) = 6;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = custodian) = 1015;

  -- Respects warehouse capacity: 6 used of 8, depositing 4 more (6 + 4 = 10 > 8) is rejected
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_producer_money := (parks->producer::text->'s'->>'money')::numeric;
  v_cust_money := (parks->custodian::text->'s'->>'money')::numeric;
  assert public.live_warehouse_deposit(
    w, producer, v_wh_cust, rev, 0,
    jsonb_set(
      jsonb_set(
        jsonb_set(parks, array[producer::text, 's', 'money'], to_jsonb(v_producer_money - 15)),
        array[producer::text, 's', 'liveCommodities', 'lab_reagents'], '0'::jsonb
      ),
      array[custodian::text, 's', 'money'], to_jsonb(v_cust_money + 15)
    ),
    'lab_reagents', null, 4
  ) is null;

  -- List lot: rejects non-owner, succeeds for owner at asking_unit_price=50
  assert not public.live_warehouse_list_lot(w, buyer, v_lot_reag, 50);
  assert not public.live_warehouse_list_lot(w, producer, v_lot_reag, 0);
  assert public.live_warehouse_list_lot(w, producer, v_lot_reag, 50);
  assert (select status from public.live_inventory_lots where id = v_lot_reag) = 'listed';
  assert (select asking_unit_price from public.live_inventory_lots where id = v_lot_reag) = 50;

  -- Buy partial lot in custody: qty=4 * 50 = 200 subtotal, 2% commercial_fee = (200*2 + 50)/100 = 4, total=204, ZERO shipment created
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  select count(*) into v_ship_count_before from public.live_shipments where world_id = w;
  v_buyer_money := (parks->buyer::text->'s'->>'money')::numeric;
  v_producer_money := (parks->producer::text->'s'->>'money')::numeric;

  -- Self-buy and over-quantity buy rejected
  assert public.live_warehouse_buy_lot(w, producer, v_lot_reag, 1, rev, 0, parks) is null;
  assert public.live_warehouse_buy_lot(w, buyer, v_lot_reag, 7, rev, 0, parks) is null;

  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money - 204));
  parks := jsonb_set(parks, array[producer::text, 's', 'money'], to_jsonb(v_producer_money + 200));
  v_buyer_lot := public.live_warehouse_buy_lot(w, buyer, v_lot_reag, 4, rev, 0, parks);
  assert v_buyer_lot is not null;
  assert v_buyer_lot <> v_lot_reag;
  rev := rev + 1;

  assert (select count(*) from public.live_shipments where world_id = w) = v_ship_count_before;
  assert (select quantity from public.live_inventory_lots where id = v_lot_reag) = 2;
  assert (select status from public.live_inventory_lots where id = v_lot_reag) = 'listed';
  assert (select quantity from public.live_inventory_lots where id = v_buyer_lot) = 4;
  assert (select owner_id from public.live_inventory_lots where id = v_buyer_lot) = buyer;
  assert (select status from public.live_inventory_lots where id = v_buyer_lot) = 'stored';
  assert (select asking_unit_price from public.live_inventory_lots where id = v_buyer_lot) is null;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = buyer) = 2796;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = producer) = 1916;

  -- Withdraw 3 lab_reagents from v_buyer_lot -> dispatches commodity shipment (km=180, NPC freight_fee=25+(180+14)/15=37, handling_fee=15)
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_buyer_money := (parks->buyer::text->'s'->>'money')::numeric;
  v_cust_money := (parks->custodian::text->'s'->>'money')::numeric;
  -- Reject mismatched NPC freight fee (25 != 37) and out-of-range km (2001)
  assert public.live_warehouse_withdraw(
    w, buyer, v_buyer_lot, 3, rev, 0,
    jsonb_set(
      jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money - 40)),
      array[custodian::text, 's', 'money'], to_jsonb(v_cust_money + 15)
    ),
    25, 180
  ) is null;
  assert public.live_warehouse_withdraw(
    w, buyer, v_buyer_lot, 3, rev, 0,
    jsonb_set(
      jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money - 174)),
      array[custodian::text, 's', 'money'], to_jsonb(v_cust_money + 15)
    ),
    159, 2001
  ) is null;

  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money - (15 + 37)));
  parks := jsonb_set(parks, array[custodian::text, 's', 'money'], to_jsonb(v_cust_money + 15));
  v_sh_wd := public.live_warehouse_withdraw(w, buyer, v_buyer_lot, 3, rev, 0, parks, 37, 180);
  assert v_sh_wd is not null;
  rev := rev + 1;
  assert (select quantity from public.live_inventory_lots where id = v_buyer_lot) = 1;
  assert (select kind from public.live_shipments where id = v_sh_wd) = 'commodity';
  assert (select source_kind from public.live_shipments where id = v_sh_wd) = 'warehouse_withdrawal';
  assert (select source_id from public.live_shipments where id = v_sh_wd) = v_buyer_lot;
  assert (select cargo from public.live_shipments where id = v_sh_wd) = '{"commodity":"lab_reagents","quantity":3}'::jsonb;
  assert not exists (select 1 from public.live_sale_offers where id = v_sh_wd);

  -- 5. Batch E — Competitive Carrier Services.
  -- Exact integer formulas
  assert public.live_carrier_quote_fee(20, 15, 180) = 47;
  assert public.live_carrier_quote_fee(15, 12, 280) = 49;
  assert public.live_carrier_transit_mins(180, 'standard') = 4;
  assert public.live_carrier_transit_mins(180, 'express') = 2;
  assert public.live_carrier_transit_mins(280, 'express') = 3;
  assert public.live_carrier_operating_cost('amber', 280, 'standard') = 14;
  assert public.live_carrier_operating_cost('commodity', 180, 'express') = 20;
  assert public.live_carrier_operating_cost('egg', 280, 'standard') = 26;
  assert public.live_carrier_operating_cost('dinosaur', 280, 'express') = 56;

  -- Upsert rejects outsider and missing special cargo premises
  assert public.live_upsert_carrier_service(w, outsider, 'commodity', 'express', 15, 12, true) is null;
  assert public.live_upsert_carrier_service(w, carrier, 'egg', 'standard', 20, 10, true) is null;
  assert public.live_upsert_carrier_service(w, carrier, 'dinosaur', 'express', 30, 15, true) is null;

  -- Create and update carrier tariff for commodity/express
  v_svc_comm_exp := public.live_upsert_carrier_service(w, carrier, 'commodity', 'express', 15, 12, true);
  assert v_svc_comm_exp is not null;
  v_svc_comm_exp2 := public.live_upsert_carrier_service(w, carrier, 'commodity', 'express', 20, 15, true);
  assert v_svc_comm_exp2 = v_svc_comm_exp;
  assert (select base_charge from public.live_carrier_services where id = v_svc_comm_exp) = 20;
  assert (select rate_per_100km from public.live_carrier_services where id = v_svc_comm_exp) = 15;

  -- Add cold store & livestock terminal temporarily to register egg & dinosaur tariffs
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  parks := jsonb_set(
    parks, array[carrier::text, 's', 'objects'],
    '[{"id":1,"type":"live_freight_depot"},{"id":2,"type":"live_cold_store"},{"id":3,"type":"live_livestock_terminal"}]'::jsonb
  );
  assert public.live_commit_world(w, rev, 0, parks);
  rev := rev + 1;

  v_svc_egg := public.live_upsert_carrier_service(w, carrier, 'egg', 'standard', 20, 10, true);
  v_svc_dino := public.live_upsert_carrier_service(w, carrier, 'dinosaur', 'express', 30, 15, true);
  assert v_svc_egg is not null and v_svc_dino is not null;

  -- Remove livestock terminal before booking to verify live_book_carrier_service enforces special cargo premises
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  parks := jsonb_set(
    parks, array[carrier::text, 's', 'objects'],
    '[{"id":1,"type":"live_freight_depot"},{"id":2,"type":"live_cold_store"}]'::jsonb
  );
  assert public.live_commit_world(w, rev, 0, parks);
  rev := rev + 1;

  insert into public.live_shipments(id, world_id, seller_id, buyer_id, kind, cargo, price, fee, km, arrives_at) values
    (v_sh_dino, w, producer, buyer, 'dinosaur', '{"species":"dryosaurus"}'::jsonb, 250, 156, 280, now() + interval '5 minutes'),
    (v_sh_egg, w, producer, buyer, 'egg', '{"species":"dryosaurus"}'::jsonb, 250, 78, 280, now() + interval '5 minutes');

  v_dino_fee := public.live_carrier_quote_fee(30, 15, 280);
  v_dino_cost := public.live_carrier_operating_cost('dinosaur', 280, 'express');
  assert not public.live_book_carrier_service(
    w, carrier, v_sh_dino, v_svc_dino, rev, 0, 1, v_dino_fee, v_dino_cost, parks
  );

  -- Book express carrier service on withdrawal shipment v_sh_wd
  v_comm_fee := public.live_carrier_quote_fee(20, 15, 180);  -- 47
  v_comm_cost := public.live_carrier_operating_cost('commodity', 180, 'express'); -- 20
  assert v_comm_fee = 47 and v_comm_cost = 20;

  -- Reject excessive capacity (2 > fleet=1), mismatched cost, carrier booking upgrade fee delta, and outsider
  assert not public.live_book_carrier_service(w, buyer, v_sh_wd, v_svc_comm_exp, rev, 0, 2, v_comm_fee, v_comm_cost, parks);
  assert not public.live_book_carrier_service(w, buyer, v_sh_wd, v_svc_comm_exp, rev, 0, 1, v_comm_fee, v_comm_cost - 1, parks);
  assert not public.live_book_carrier_service(w, carrier, v_sh_wd, v_svc_comm_exp, rev, 0, 1, v_comm_fee, v_comm_cost, parks);
  assert not public.live_book_carrier_service(w, outsider, v_sh_wd, v_svc_comm_exp, rev, 0, 1, v_comm_fee, v_comm_cost, parks);

  select arrives_at into v_prev_arrives_at from public.live_shipments where id = v_sh_wd;
  v_buyer_money := (parks->buyer::text->'s'->>'money')::numeric;
  v_carrier_money := (parks->carrier::text->'s'->>'money')::numeric;

  assert public.live_book_carrier_service(
    w, buyer, v_sh_wd, v_svc_comm_exp, rev, 0, 1, v_comm_fee, v_comm_cost, parks
  );
  rev := rev + 1;

  assert (select carrier_id from public.live_shipments where id = v_sh_wd) = carrier;
  assert (select carrier_service_id from public.live_shipments where id = v_sh_wd) = v_svc_comm_exp;
  assert (select carrier_payout from public.live_shipments where id = v_sh_wd) = 47;
  assert (select carrier_speed_tier from public.live_shipments where id = v_sh_wd) = 'express';
  assert (select arrives_at < v_prev_arrives_at from public.live_shipments where id = v_sh_wd);
  assert (select arrives_at = dispatched_at + interval '2 minutes' from public.live_shipments where id = v_sh_wd);
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = carrier) = v_carrier_money - 20;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = buyer) = v_buyer_money - 10;

  -- Fleet capacity (1) now full: booking v_sh_egg must be rejected
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_egg_fee := public.live_carrier_quote_fee(20, 10, 280);
  v_egg_cost := public.live_carrier_operating_cost('egg', 280, 'standard');
  assert not public.live_book_carrier_service(w, carrier, v_sh_egg, v_svc_egg, rev, 0, 1, v_egg_fee, v_egg_cost, parks);

  -- Cannot collect withdrawal shipment before arrival
  assert not public.live_collect_shipment(
    w, buyer, v_sh_wd, rev, 0,
    jsonb_set(parks, array[buyer::text, 's', 'liveCommodities', 'lab_reagents'], '3'::jsonb),
    null
  );

  -- Mark arrived: live_pay_carriage pays carrier_payout (47, NOT fee/2 = 23)
  update public.live_shipments
    set dispatched_at = now() - interval '1 hour', arrives_at = now() - interval '1 minute'
    where id = v_sh_wd;

  assert public.live_pay_carriage(w, carrier, v_sh_wd, rev, 0, parks);
  rev := rev + 1;
  assert (select carrier_paid_at from public.live_shipments where id = v_sh_wd) is not null;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = carrier) = (v_carrier_money - 20) + 47;
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  assert not public.live_pay_carriage(w, carrier, v_sh_wd, rev, 0, parks);

  -- Collect commodity shipment -> credits buyer s.liveCommodities.lab_reagents without touching live_sale_offers
  parks := jsonb_set(parks, array[buyer::text, 's', 'liveCommodities', 'lab_reagents'], '3'::jsonb);
  assert public.live_collect_shipment(w, buyer, v_sh_wd, rev, 0, parks, null);
  rev := rev + 1;
  assert (select collected_at from public.live_shipments where id = v_sh_wd) is not null;
  assert (select (checkpoint->'s'->'liveCommodities'->>'lab_reagents')::integer from public.live_checkpoints where world_id = w and user_id = buyer) = 3;
  assert not exists (select 1 from public.live_sale_offers where id = v_sh_wd);
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  assert not public.live_collect_shipment(
    w, buyer, v_sh_wd, rev, 0,
    jsonb_set(parks, array[buyer::text, 's', 'liveCommodities', 'lab_reagents'], '6'::jsonb),
    null
  );

  -- Full-lot withdrawal with carrier service marks remaining lot 'withdrawn'
  v_buyer_money := (parks->buyer::text->'s'->>'money')::numeric;
  v_cust_money := (parks->custodian::text->'s'->>'money')::numeric;
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money - (15 + v_comm_fee)));
  parks := jsonb_set(parks, array[custodian::text, 's', 'money'], to_jsonb(v_cust_money + 15));
  v_sh_wd2 := public.live_warehouse_withdraw(
    w, buyer, v_buyer_lot, 1, rev, 0, parks, v_comm_fee, 180, v_svc_comm_exp, v_comm_cost
  );
  assert v_sh_wd2 is not null;
  rev := rev + 1;
  assert (select status from public.live_inventory_lots where id = v_buyer_lot) = 'withdrawn';
  assert (select carrier_payout from public.live_shipments where id = v_sh_wd2) = 47;

  -- 6. Exact currency conservation across the entire multi-player flow:
  -- sum(balances) + sum(sinks) - sum(faucets) = initial_money.
  assert (
    (select coalesce(sum((checkpoint->'s'->>'money')::numeric), 0) from public.live_checkpoints where world_id = w)
    + (select coalesce(sum(case when flow_type = 'sink' then amount when flow_type = 'faucet' then -amount else 0 end), 0)
       from public.live_economic_events where world_id = w)
  ) = v_initial_money;

  assert not exists (
    select 1 from public.live_checkpoints
    where world_id = w and (checkpoint->'s'->>'money')::numeric < 0
  );
end $$;
rollback;
