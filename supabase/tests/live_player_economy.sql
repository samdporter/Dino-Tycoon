begin;
do $$
declare
  buyer uuid := gen_random_uuid();
  seller1 uuid := gen_random_uuid();
  seller2 uuid := gen_random_uuid();
  carrier uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  w uuid := gen_random_uuid();
  rev bigint := 0;
  parks jsonb;
  s1_samples jsonb;
  s2_samples jsonb;

  -- PO variables
  v_po1 uuid;
  v_po1_dup uuid;
  v_po2 uuid;
  v_offer uuid;
  v_q1 jsonb;
  v_q2 jsonb;
  v_f1 integer;
  v_f2 integer;
  v_comm1 integer;
  v_comm2 integer;
  v_refund1 integer;
  v_refund2 integer;
  v_fill1 jsonb;
  v_fill2 jsonb;
  v_sh1 uuid;
  v_cost integer;

  -- Proposal variables
  v_prop1 uuid;
  v_prop2_res jsonb;
  v_prop2 uuid;
  v_prop_acc_res jsonb;
  v_prop_rej uuid;
  v_prop_acc uuid;
  v_prop_escrow integer;
  v_prop_freight integer;

  -- Supply agreement variables
  v_ag1_res jsonb;
  v_ag1 uuid;
  v_ob1 uuid;
  v_ob2 uuid;
  v_ob1_escrow integer;
  v_ob1_freight integer;
  v_ob1_refund integer;
  v_ob1_deliver jsonb;
  v_ag2_res jsonb;
  v_ag2 uuid;
  v_ob2_p1 uuid;
  v_ob2_p1_escrow integer;
  v_buyer_money_before numeric;

  -- Conservation tracking
  v_initial_money constant numeric := 8000;

  v_tbl text;
  v_fn text;
begin
  -- 1. RLS & privilege lockdown on all new live_* tables and RPCs.
  foreach v_tbl in array array[
    'public.live_purchase_orders',
    'public.live_order_fills',
    'public.live_asset_reservations',
    'public.live_commercial_proposals',
    'public.live_supply_agreements',
    'public.live_supply_obligations',
    'public.live_economic_events'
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
    'public.live_extract_valid_amber(uuid,uuid,jsonb,jsonb,bigint[],text,integer,boolean,boolean,text,uuid)',
    'public.live_create_purchase_order(uuid,uuid,bigint,bigint,jsonb,text,integer,boolean,integer,integer,integer,integer,text)',
    'public.live_fill_purchase_order(uuid,uuid,uuid,bigint,bigint,jsonb,bigint[],integer,text)',
    'public.live_cancel_purchase_order(uuid,uuid,uuid,bigint,bigint,jsonb)',
    'public.live_create_proposal(uuid,uuid,uuid,uuid,uuid,bigint,bigint,jsonb,text,integer,boolean,integer,integer,bigint[],integer,text,text)',
    'public.live_respond_proposal(uuid,uuid,uuid,text,bigint,bigint,jsonb,bigint[],text,integer,boolean,integer,integer,integer,text,text)',
    'public.live_supply_action(uuid,uuid,text,bigint,bigint,jsonb,uuid,uuid,uuid,uuid,text,integer,boolean,integer,integer,integer,integer,integer,boolean,bigint[],text)',
    'public.live_reconcile_economy(uuid,uuid)'
  ] loop
    assert not has_function_privilege('authenticated', v_fn, 'execute');
    assert not has_function_privilege('anon', v_fn, 'execute');
  end loop;

  -- 2. World & member setup (4 members + 1 outsider; total initial money = 8000).
  insert into auth.users(id) values (buyer), (seller1), (seller2), (carrier), (outsider);
  insert into public.live_worlds(id, owner_id, name, invite_digest)
    values (w, buyer, 'Player economy fixture', repeat('a', 64));
  insert into public.live_members(world_id, user_id, park_name) values
    (w, buyer, 'Buyer Lab'),
    (w, seller1, 'Seller One'),
    (w, seller2, 'Seller Two'),
    (w, carrier, 'Freight Co');

  s1_samples := '[
    {"id":101,"site":"morrison","grade":2,"day":1,"degraded":false},
    {"id":102,"site":"morrison","grade":3,"day":2,"degraded":false},
    {"id":103,"site":"morrison","grade":2,"day":3,"degraded":false},
    {"id":104,"site":"morrison","grade":2,"day":4,"degraded":false},
    {"id":105,"site":"morrison","grade":2,"day":5,"degraded":false},
    {"id":106,"site":"morrison","grade":2,"day":6,"degraded":false}
  ]'::jsonb;
  s2_samples := '[
    {"id":201,"site":"morrison","grade":2,"day":1,"degraded":false},
    {"id":202,"site":"morrison","grade":2,"day":2,"degraded":false},
    {"id":203,"site":"morrison","grade":2,"day":3,"degraded":false}
  ]'::jsonb;

  insert into public.live_checkpoints(world_id, user_id, checkpoint) values
    (w, buyer, '{"v":2,"s":{"money":5000,"research":{"samples":[]},"finance":{"today":{"research":0}}}}'::jsonb),
    (w, seller1, jsonb_build_object('v', 2, 's', jsonb_build_object('money', 1000, 'research', jsonb_build_object('samples', s1_samples)))),
    (w, seller2, jsonb_build_object('v', 2, 's', jsonb_build_object('money', 1000, 'research', jsonb_build_object('samples', s2_samples)))),
    (w, carrier, '{"v":2,"s":{"money":1000,"objects":[{"id":1,"type":"live_freight_depot"}],"finance":{"today":{"other":0}},"liveIndustry":{"fleet":1}}}'::jsonb);

  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;

  -- 3. Purchase Order checks: insufficient funds, outsider, stale revision, creation & idempotency.
  -- Insufficient funds (20 * (1000 + 100 + 20) = 22400 > 5000)
  assert public.live_create_purchase_order(
    w, buyer, rev, 0, jsonb_set(parks, array[buyer::text, 's', 'money'], '0'::jsonb),
    'morrison', 2, false, 20, 1000, 100, 24, 'po-too-poor'
  ) is null;
  -- Outsider cannot create PO
  assert public.live_create_purchase_order(
    w, outsider, rev, 0, parks, 'morrison', 2, false, 1, 100, 120, 24, 'po-outsider'
  ) is null;
  -- Stale world revision is rejected
  assert public.live_create_purchase_order(
    w, buyer, rev + 1, 0, jsonb_set(parks, array[buyer::text, 's', 'money'], '4778'::jsonb),
    'morrison', 2, false, 1, 100, 120, 24, 'po-stale'
  ) is null;
  assert (select revision from public.live_worlds where id = w) = rev;

  -- Create PO1: qty=3, max_unit_price=100, max_freight_per_unit=120 -> max_fee=2, escrow=3*(100+120+2)=666
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(5000 - 666));
  v_po1 := public.live_create_purchase_order(
    w, buyer, rev, 0, parks, 'morrison', 2, false, 3, 100, 120, 24, 'po-1'
  );
  assert v_po1 is not null;
  rev := rev + 1;
  assert (select escrow_total from public.live_purchase_orders where id = v_po1) = 666;
  assert (select escrow_remaining from public.live_purchase_orders where id = v_po1) = 666;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = buyer) = 4334;

  -- Idempotency key returns same ID without double-charging or advancing revision
  v_po1_dup := public.live_create_purchase_order(
    w, buyer, rev, 0, parks, 'morrison', 2, false, 3, 100, 120, 24, 'po-1'
  );
  assert v_po1_dup = v_po1;
  assert (select revision from public.live_worlds where id = w) = rev;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = buyer) = 4334;

  -- 4. Listed sample cannot be used to fill a PO.
  v_offer := public.live_create_amber_sale(w, seller1, rev, 101, 80);
  assert v_offer is not null;
  v_q1 := public.live_freight_quote(w, seller1, buyer, 'amber');
  v_f1 := (v_q1->>'fee')::integer;
  v_comm1 := (80 * 2 + 50) / 100;
  v_refund1 := (100 + 120 + 2) - (80 + v_f1 + v_comm1);

  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  parks := jsonb_set(parks, array[seller1::text, 's', 'research', 'samples'],
    (select jsonb_agg(x) from jsonb_array_elements(s1_samples) x where (x->>'id')::bigint <> 101));
  parks := jsonb_set(parks, array[seller1::text, 's', 'money'], to_jsonb(1000 + 80));
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(4334 + v_refund1));
  assert public.live_fill_purchase_order(w, seller1, v_po1, rev, 0, parks, array[101]::bigint[], 80, 'fill-listed') is null;

  -- Outsider cannot fill PO
  assert public.live_fill_purchase_order(w, outsider, v_po1, rev, 0, parks, array[103]::bigint[], 80, 'fill-outsider') is null;

  -- 5. Two different sellers partially fulfil PO1; competing overfill is rejected.
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  s1_samples := (select jsonb_agg(x) from jsonb_array_elements(s1_samples) x where (x->>'id')::bigint <> 103);
  parks := jsonb_set(parks, array[seller1::text, 's', 'research', 'samples'], s1_samples);
  parks := jsonb_set(parks, array[seller1::text, 's', 'money'], to_jsonb(1000 + 80));
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(4334 + v_refund1));

  -- Stale revision fill rejected
  assert public.live_fill_purchase_order(w, seller1, v_po1, rev - 1, 0, parks, array[103]::bigint[], 80, 'fill-stale') is null;

  v_fill1 := public.live_fill_purchase_order(w, seller1, v_po1, rev, 0, parks, array[103]::bigint[], 80, 'fill-1');
  assert v_fill1 is not null;
  rev := rev + 1;
  assert (select filled_quantity from public.live_purchase_orders where id = v_po1) = 1;
  assert (select escrow_remaining from public.live_purchase_orders where id = v_po1) = 444;
  assert (select status from public.live_purchase_orders where id = v_po1) = 'open';

  -- Competing overfill (3 samples when only 2 remain) is rejected
  v_q2 := public.live_freight_quote(w, seller2, buyer, 'amber');
  v_f2 := (v_q2->>'fee')::integer;
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  parks := jsonb_set(parks, array[seller2::text, 's', 'research', 'samples'], '[]'::jsonb);
  parks := jsonb_set(parks, array[seller2::text, 's', 'money'], to_jsonb(1000 + 270));
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb((parks->buyer::text->'s'->>'money')::numeric + (666 - 270 - 3 * v_f2 - 5)));
  assert public.live_fill_purchase_order(w, seller2, v_po1, rev, 0, parks, array[201,202,203]::bigint[], 90, 'fill-over') is null;

  -- Seller2 partially fills 1 unit (sample 201) at unit_price=90
  v_comm2 := (90 * 2 + 50) / 100;
  v_refund2 := (100 + 120 + 2) - (90 + v_f2 + v_comm2);
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  s2_samples := (select jsonb_agg(x) from jsonb_array_elements(s2_samples) x where (x->>'id')::bigint <> 201);
  parks := jsonb_set(parks, array[seller2::text, 's', 'research', 'samples'], s2_samples);
  parks := jsonb_set(parks, array[seller2::text, 's', 'money'], to_jsonb(1000 + 90));
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb((parks->buyer::text->'s'->>'money')::numeric + v_refund2));

  v_fill2 := public.live_fill_purchase_order(w, seller2, v_po1, rev, 0, parks, array[201]::bigint[], 90, 'fill-2');
  assert v_fill2 is not null;
  rev := rev + 1;
  assert (select filled_quantity from public.live_purchase_orders where id = v_po1) = 2;
  assert (select escrow_remaining from public.live_purchase_orders where id = v_po1) = 222;
  assert (select status from public.live_purchase_orders where id = v_po1) = 'open';

  -- 6. Cancellation refunds ONLY unfilled escrow (222). Outsider cannot cancel.
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  assert not public.live_cancel_purchase_order(w, outsider, v_po1, rev, 0, parks);
  v_buyer_money_before := (parks->buyer::text->'s'->>'money')::numeric;
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money_before + 222));
  assert public.live_cancel_purchase_order(w, buyer, v_po1, rev, 0, parks);
  rev := rev + 1;
  assert (select status from public.live_purchase_orders where id = v_po1) = 'cancelled';
  assert (select escrow_remaining from public.live_purchase_orders where id = v_po1) = 0;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = buyer) = v_buyer_money_before + 222;
  assert not public.live_cancel_purchase_order(w, buyer, v_po1, rev, 0, parks);

  -- 7. Shipment from order_fill carried, paid, and collected without touching live_sale_offers.
  v_sh1 := (v_fill1->'shipmentIds'->>0)::uuid;
  assert (select source_kind from public.live_shipments where id = v_sh1) = 'order_fill';
  assert not exists (select 1 from public.live_sale_offers where id = v_sh1);

  v_cost := greatest(1, v_f1 / 5);
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  assert not public.live_take_industrial_carriage(w, outsider, v_sh1, rev, 0, 1, v_cost, parks);
  assert public.live_take_industrial_carriage(w, carrier, v_sh1, rev, 0, 1, v_cost, parks);
  rev := rev + 1;
  assert (select count(*) from public.live_economic_events
    where world_id = w and source_kind = 'shipment' and source_id = v_sh1
      and event_type = 'carrier_operating_cost' and flow_type = 'sink' and amount = v_cost) = 1;
  assert (select carrier_id from public.live_shipments where id = v_sh1) = carrier;

  update public.live_shipments
    set dispatched_at = now() - interval '1 hour', arrives_at = now() - interval '1 minute'
    where id = v_sh1;

  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  assert public.live_pay_carriage(w, carrier, v_sh1, rev, 0, parks);
  rev := rev + 1;
  assert (select count(*) from public.live_economic_events
    where world_id = w and source_kind = 'shipment' and source_id = v_sh1
      and event_type = 'carrier_payout' and flow_type = 'faucet' and amount = v_f1 / 2) = 1;

  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  parks := jsonb_set(parks, array[buyer::text, 's', 'research', 'samples'],
    '[{"id":901,"site":"morrison","grade":2,"day":3,"degraded":false}]'::jsonb);
  assert public.live_collect_shipment(w, buyer, v_sh1, rev, 0, parks, 901);
  rev := rev + 1;
  assert (select collected_at from public.live_shipments where id = v_sh1) is not null;
  assert not exists (select 1 from public.live_sale_offers where id = v_sh1);

  -- 8. Expiry via live_reconcile_economy refunds remaining escrow exactly once and marks PO 'expired'.
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_buyer_money_before := (parks->buyer::text->'s'->>'money')::numeric;
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money_before - 444));
  v_po2 := public.live_create_purchase_order(
    w, buyer, rev, 0, parks, 'morrison', 2, false, 2, 100, 120, 1, 'po-2'
  );
  assert v_po2 is not null;
  rev := rev + 1;

  update public.live_purchase_orders set expires_at = now() - interval '1 minute' where id = v_po2;
  assert public.live_reconcile_economy(w, outsider) = -1;
  assert public.live_reconcile_economy(w, buyer) = 1;
  rev := rev + 1;
  assert (select status from public.live_purchase_orders where id = v_po2) = 'expired';
  assert (select escrow_remaining from public.live_purchase_orders where id = v_po2) = 0;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = buyer) = v_buyer_money_before;
  assert public.live_reconcile_economy(w, buyer) = 0;

  -- 9. Direct proposals & counteroffers.
  -- 9a. Seller-initiated proposal reserves sample 104; reserved sample cannot be listed;
  -- counteroffer supersedes parent, releases reservation, creates version 2; superseded parent cannot be accepted.
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_prop1 := public.live_create_proposal(
    w, seller1, buyer, buyer, seller1, rev, 0, parks,
    'morrison', 2, false, 1, 120, array[104]::bigint[], 24, 'Sell 104', 'prop-s1'
  );
  assert v_prop1 is not null;
  assert (select status from public.live_asset_reservations
    where world_id = w and owner_id = seller1 and asset_id = 104 and source_kind = 'proposal' and source_id = v_prop1) = 'active';
  -- Reserved sample cannot be listed on sale offers
  assert public.live_create_amber_sale(w, seller1, rev, 104, 130) is null;
  -- Reserved sample cannot be used to fill a PO either
  assert public.live_extract_valid_amber(
    w, seller1, parks->seller1::text,
    jsonb_set(parks->seller1::text, '{s,research,samples}',
      (select jsonb_agg(x) from jsonb_array_elements(s1_samples) x where (x->>'id')::bigint <> 104)),
    array[104]::bigint[], 'morrison', 2, false, true
  ) is null;

  -- Buyer counters v_prop1 with unit_price=100
  v_prop_freight := v_f1;
  v_prop_escrow := 100 + v_prop_freight + ((100 * 5 + 500) / 1000);
  v_buyer_money_before := (parks->buyer::text->'s'->>'money')::numeric;
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money_before - v_prop_escrow));

  assert public.live_respond_proposal(
    w, outsider, v_prop1, 'counter', rev, 0, parks, null, null, null, null, 1, 100, 24, 'Outsider counter', 'prop-c-out'
  ) is null;

  v_prop2_res := public.live_respond_proposal(
    w, buyer, v_prop1, 'counter', rev, 0, parks, null, null, null, null, 1, 100, 24, 'Counter 100', 'prop-c1'
  );
  assert v_prop2_res is not null;
  rev := rev + 1;
  v_prop2 := (v_prop2_res->>'proposalId')::uuid;
  assert (select status from public.live_commercial_proposals where id = v_prop1) = 'superseded';
  assert (select version from public.live_commercial_proposals where id = v_prop2) = 2;
  assert (select parent_id from public.live_commercial_proposals where id = v_prop2) = v_prop1;
  assert (select status from public.live_asset_reservations
    where world_id = w and source_kind = 'proposal' and source_id = v_prop1 and asset_id = 104) = 'released';

  -- Superseded parent cannot be accepted
  assert public.live_respond_proposal(w, buyer, v_prop1, 'accept', rev, 0, parks) is null;

  -- Seller1 accepts counteroffer v_prop2 with sample 104
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  s1_samples := (select jsonb_agg(x) from jsonb_array_elements(s1_samples) x where (x->>'id')::bigint <> 104);
  parks := jsonb_set(parks, array[seller1::text, 's', 'research', 'samples'], s1_samples);
  parks := jsonb_set(parks, array[seller1::text, 's', 'money'], to_jsonb((parks->seller1::text->'s'->>'money')::numeric + 100));
  v_prop_acc_res := public.live_respond_proposal(w, seller1, v_prop2, 'accept', rev, 0, parks, array[104]::bigint[]);
  assert v_prop_acc_res->>'status' = 'fulfilled';
  rev := rev + 1;

  -- 9b. Buyer-initiated proposal locks escrow; reject refunds escrow; accept dispatches shipment atomically.
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_buyer_money_before := (parks->buyer::text->'s'->>'money')::numeric;
  v_prop_escrow := 110 + v_prop_freight + ((110 * 5 + 500) / 1000);
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money_before - v_prop_escrow));
  v_prop_rej := public.live_create_proposal(
    w, buyer, seller1, buyer, seller1, rev, 0, parks,
    'morrison', 2, false, 1, 110, null, 24, 'Buy reject', 'prop-b-rej'
  );
  assert v_prop_rej is not null;
  rev := rev + 1;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = buyer) = v_buyer_money_before - v_prop_escrow;

  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money_before));
  assert (public.live_respond_proposal(w, seller1, v_prop_rej, 'reject', rev, 0, parks)->>'status') = 'rejected';
  rev := rev + 1;
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = buyer) = v_buyer_money_before;

  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_buyer_money_before := (parks->buyer::text->'s'->>'money')::numeric;
  v_prop_escrow := 115 + v_prop_freight + ((115 * 5 + 500) / 1000);
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money_before - v_prop_escrow));
  v_prop_acc := public.live_create_proposal(
    w, buyer, seller1, buyer, seller1, rev, 0, parks,
    'morrison', 2, false, 1, 115, null, 24, 'Buy accept', 'prop-b-acc'
  );
  assert v_prop_acc is not null;
  rev := rev + 1;

  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  s1_samples := (select jsonb_agg(x) from jsonb_array_elements(s1_samples) x where (x->>'id')::bigint <> 105);
  parks := jsonb_set(parks, array[seller1::text, 's', 'research', 'samples'], s1_samples);
  parks := jsonb_set(parks, array[seller1::text, 's', 'money'], to_jsonb((parks->seller1::text->'s'->>'money')::numeric + 115));
  v_prop_acc_res := public.live_respond_proposal(w, seller1, v_prop_acc, 'accept', rev, 0, parks, array[105]::bigint[]);
  assert v_prop_acc_res->>'status' = 'fulfilled';
  rev := rev + 1;
  assert (select count(*) from public.live_shipments where world_id = w and source_kind = 'proposal' and source_id = v_prop_acc) = 1;

  -- 10. Recurring supply agreements.
  -- 10a. Propose -> accept generates Period 1 uniquely; delivering Period 1 dispatches shipment & generates Period 2 uniquely.
  assert public.live_supply_action(
    w, outsider, 'propose', rev, 0, null, null, null, buyer, seller1,
    'morrison', 2, false, 1, 100, 24, 6, 3, false, null, 'ag-outsider'
  ) is null;

  v_ag1_res := public.live_supply_action(
    w, buyer, 'propose', rev, 0, null, null, null, buyer, seller1,
    'morrison', 2, false, 1, 100, 24, 6, 3, false, null, 'ag-1'
  );
  assert v_ag1_res->>'status' = 'proposed';
  v_ag1 := (v_ag1_res->>'agreementId')::uuid;

  v_ag1_res := public.live_supply_action(w, seller1, 'accept', rev, 0, null, v_ag1);
  assert v_ag1_res->>'status' = 'active';
  assert (v_ag1_res->>'periodNumber')::integer = 1;
  v_ob1 := (v_ag1_res->>'obligationId')::uuid;
  assert (select count(*) from public.live_supply_obligations where agreement_id = v_ag1 and period_number = 1) = 1;

  select escrow_required, freight_per_unit into v_ob1_escrow, v_ob1_freight
    from public.live_supply_obligations where id = v_ob1;
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_buyer_money_before := (parks->buyer::text->'s'->>'money')::numeric;
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money_before - v_ob1_escrow));
  assert (public.live_supply_action(w, buyer, 'fund', rev, 0, parks, null, v_ob1)->>'status') = 'funded';
  rev := rev + 1;

  v_ob1_refund := v_ob1_escrow - (100 + v_ob1_freight + ((100 * 5 + 500) / 1000));
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  s1_samples := (select jsonb_agg(x) from jsonb_array_elements(s1_samples) x where (x->>'id')::bigint <> 106);
  parks := jsonb_set(parks, array[seller1::text, 's', 'research', 'samples'], s1_samples);
  parks := jsonb_set(parks, array[seller1::text, 's', 'money'], to_jsonb((parks->seller1::text->'s'->>'money')::numeric + 100));
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb((parks->buyer::text->'s'->>'money')::numeric + v_ob1_refund));

  v_ob1_deliver := public.live_supply_action(
    w, seller1, 'deliver', rev, 0, parks, null, v_ob1,
    null, null, null, 1, false, null, null, null, 6, null, false, array[106]::bigint[]
  );
  assert v_ob1_deliver->>'status' = 'fulfilled';
  rev := rev + 1;
  v_ob2 := (v_ob1_deliver->>'nextObligationId')::uuid;
  assert v_ob2 is not null;
  assert (select count(*) from public.live_shipments where world_id = w and source_kind = 'supply_obligation' and source_id = v_ob1) = 1;
  assert (select period_number from public.live_supply_obligations where id = v_ob2) = 2;
  assert (select status from public.live_supply_obligations where id = v_ob2) = 'funding_required';

  -- 10b. Overdue funding_required reconciles to buyer_default.
  update public.live_supply_obligations set grace_until = now() - interval '1 minute' where id = v_ob2;
  assert public.live_reconcile_economy(w, buyer) = 1;
  rev := rev + 1;
  assert (select status from public.live_supply_obligations where id = v_ob2) = 'buyer_default';
  assert (select status from public.live_supply_agreements where id = v_ag1) = 'defaulted';

  -- 10c. Overdue funded obligation reconciles to supplier_default and refunds buyer escrow.
  v_ag2_res := public.live_supply_action(
    w, buyer, 'propose', rev, 0, null, null, null, buyer, seller2,
    'morrison', 2, false, 1, 100, 24, 6, 2, false, null, 'ag-2'
  );
  v_ag2 := (v_ag2_res->>'agreementId')::uuid;
  v_ag2_res := public.live_supply_action(w, seller2, 'accept', rev, 0, null, v_ag2);
  v_ob2_p1 := (v_ag2_res->>'obligationId')::uuid;

  select escrow_required into v_ob2_p1_escrow from public.live_supply_obligations where id = v_ob2_p1;
  select jsonb_object_agg(user_id::text, checkpoint) into parks from public.live_checkpoints where world_id = w;
  v_buyer_money_before := (parks->buyer::text->'s'->>'money')::numeric;
  parks := jsonb_set(parks, array[buyer::text, 's', 'money'], to_jsonb(v_buyer_money_before - v_ob2_p1_escrow));
  assert (public.live_supply_action(w, buyer, 'fund', rev, 0, parks, null, v_ob2_p1)->>'status') = 'funded';
  rev := rev + 1;

  update public.live_supply_obligations set grace_until = now() - interval '1 minute' where id = v_ob2_p1;
  assert public.live_reconcile_economy(w, seller2) = 1;
  rev := rev + 1;
  assert (select status from public.live_supply_obligations where id = v_ob2_p1) = 'supplier_default';
  assert (select escrow_funded from public.live_supply_obligations where id = v_ob2_p1) = 0;
  assert (select status from public.live_supply_agreements where id = v_ag2) = 'defaulted';
  assert (select (checkpoint->'s'->>'money')::numeric from public.live_checkpoints where world_id = w and user_id = buyer) = v_buyer_money_before;

  -- 11. Exact currency conservation across all operations:
  -- The Batch D-F ledger includes carriage operating costs and payouts.
  -- sum(balances) + sum(open escrow) + sum(sinks) - sum(faucets) = initial_money.
  assert (
    (select coalesce(sum((checkpoint->'s'->>'money')::numeric), 0) from public.live_checkpoints where world_id = w)
    + (select coalesce(sum(escrow_remaining), 0) from public.live_purchase_orders where world_id = w and status = 'open')
    + (select coalesce(sum(escrow_amount), 0) from public.live_commercial_proposals where world_id = w and status = 'open')
    + (select coalesce(sum(escrow_funded), 0) from public.live_supply_obligations where world_id = w and status = 'funded')
    + (select coalesce(sum(case when flow_type = 'sink' then amount when flow_type = 'faucet' then -amount else 0 end), 0)
       from public.live_economic_events where world_id = w)
  ) = v_initial_money;

  assert not exists (
    select 1 from public.live_checkpoints
    where world_id = w and (checkpoint->'s'->>'money')::numeric < 0
  );
end $$;
rollback;
