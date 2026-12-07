const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const { stageCollection } = require('../server/live/shipments.cjs');
const {
  WAREHOUSE_TYPES,
  COMMODITY_KINDS,
  validateRegisterWarehouse,
  stageDeposit,
  stageBuyWarehouseLot,
  stageWithdrawLot,
  warehouseView
} = require('../server/live/warehouses.cjs');

const state = p => JSON.parse(p.checkpoint()).s;
const sample = { site: 'morrison', grade: 2, day: 1, degraded: false };

function makeParkWith({ money = 2000, samples = [], reagents = 0 } = {}) {
  const raw = JSON.parse(createPark({ seed: 17 }).checkpoint());
  raw.s.money = money;
  raw.s.research.samples = samples;
  if (reagents > 0) raw.s.liveCommodities = { lab_reagents: reagents };
  return createPark({ save: JSON.stringify(raw) });
}

test('warehouse constants and registration validation enforce facility capacity', () => {
  assert.deepEqual(WAREHOUSE_TYPES, ['exchange', 'amber_repo', 'general', 'cold_chain']);
  assert.deepEqual(COMMODITY_KINDS, ['lab_reagents']);

  const noFacilities = { counts: { coldStores: { online: 0 }, depots: { online: 0 } } };
  assert.throws(() => validateRegisterWarehouse({
    name: 'North Vault', warehouseType: 'amber_repo', handlingFee: 15, capacity: 10
  }, noFacilities, 'northwest'), { status: 409 });

  const oneCold = { counts: { coldStores: { online: 1 }, depots: { online: 0 } } };
  assert.deepEqual(validateRegisterWarehouse({
    name: '  North Vault  ', warehouseType: 'cold_chain', handlingFee: 25, capacity: 24
  }, oneCold, 'northwest'), {
    name: 'North Vault',
    warehouseType: 'cold_chain',
    handlingFee: 25,
    capacity: 24,
    region: 'northwest'
  });

  // Capacity max is capped at 200 even with many facilities.
  const huge = { counts: { coldStores: { online: 8 }, depots: { online: 8 } } };
  assert.equal(validateRegisterWarehouse({
    name: 'Mega Hub', warehouseType: 'general', handlingFee: 0, capacity: 200
  }, huge, 'southeast').capacity, 200);
  assert.throws(() => validateRegisterWarehouse({
    name: 'Mega Hub', warehouseType: 'general', handlingFee: 0, capacity: 201
  }, huge, 'southeast'), { status: 400 });
  assert.throws(() => validateRegisterWarehouse({
    name: 'Exchange Clone', warehouseType: 'exchange', handlingFee: 10, capacity: 10
  }, oneCold, 'northwest'), { status: 400 });
  assert.throws(() => validateRegisterWarehouse({
    name: 'A', warehouseType: 'amber_repo', handlingFee: 10, capacity: 10
  }, oneCold, 'northwest'), { status: 400 });
  assert.throws(() => validateRegisterWarehouse({
    name: 'Bad Fee', warehouseType: 'amber_repo', handlingFee: 501, capacity: 10
  }, oneCold, 'northwest'), { status: 400 });
});

test('stageDeposit moves amber without cash credit and transfers handling fee to custodian', () => {
  const actorPark = makeParkWith({ money: 1000, samples: [{ id: 101, ...sample }] });
  const custodianPark = makeParkWith({ money: 500 });
  const warehouse = {
    id: 'wh-1', warehouse_type: 'amber_repo', custodian_id: 'cust-1',
    handling_fee: 20, capacity: 24, used_capacity: 0
  };

  const res = stageDeposit({
    actorPark,
    custodianPark,
    warehouse,
    assetKind: 'amber',
    sampleId: 101,
    actorId: 'actor-1'
  });

  assert.equal(state(res.actor).money, 980);
  assert.equal(state(res.actor).research.samples.length, 0);
  assert.equal(state(res.custodian).money, 520);
  assert.deepEqual(res.metadata, sample);
  assert.equal(res.quantity, 1);

  // Originals remain untouched.
  assert.equal(state(actorPark).money, 1000);
  assert.equal(state(actorPark).research.samples.length, 1);
  assert.equal(state(custodianPark).money, 500);

  // Self-owned warehouse deposit deducts handling fee without cloning a second custodian park.
  const selfRes = stageDeposit({
    actorPark,
    custodianPark: actorPark,
    warehouse: { ...warehouse, custodian_id: 'actor-1' },
    assetKind: 'amber',
    sampleId: 101,
    actorId: 'actor-1'
  });
  assert.equal(selfRes.custodian, null);
  assert.equal(state(selfRes.actor).money, 980);
});

test('stageDeposit handles lab_reagents stock, capacity checks, and exchange warehouses', () => {
  const actorPark = makeParkWith({ money: 1000, reagents: 5 });
  const warehouse = {
    id: 'wh-ex', warehouse_type: 'exchange', custodian_id: null,
    handling_fee: 10, capacity: 10, used_capacity: 7
  };

  const res = stageDeposit({
    actorPark,
    custodianPark: null,
    warehouse,
    assetKind: 'lab_reagents',
    quantity: 3,
    actorId: 'actor-1'
  });
  assert.equal(res.custodian, null);
  assert.equal(state(res.actor).money, 990);
  assert.equal(state(res.actor).liveCommodities.lab_reagents, 2);
  assert.deepEqual(res.metadata, { commodity: 'lab_reagents' });
  assert.equal(res.quantity, 3);

  assert.throws(() => stageDeposit({
    actorPark, warehouse, assetKind: 'lab_reagents', quantity: 4, actorId: 'actor-1'
  }), { status: 409 });

  assert.throws(() => stageDeposit({
    actorPark, warehouse: { ...warehouse, used_capacity: 0 }, assetKind: 'lab_reagents', quantity: 6, actorId: 'actor-1'
  }), { status: 409 });
});

test('stageBuyWarehouseLot transfers ownership with 2% fee and zero physical movement', () => {
  const buyerPark = makeParkWith({ money: 1000 });
  const sellerPark = makeParkWith({ money: 500 });
  const lot = {
    id: 'lot-1', asset_kind: 'lab_reagents', owner_id: 'seller-1',
    quantity: 10, unit_price: 25, for_sale: true, status: 'listed'
  };

  const res = stageBuyWarehouseLot({
    buyerPark, sellerPark, lot, quantity: 5, buyerId: 'buyer-1'
  });
  // subtotal = 125; 2% half-up = Math.floor((125*2 + 50)/100) = 3
  assert.equal(res.subtotal, 125);
  assert.equal(res.commercialFee, 3);
  assert.equal(state(res.buyer).money, 1000 - 128);
  assert.equal(state(res.seller).money, 500 + 125);
  // Zero physical movement!
  assert.equal(state(res.buyer).liveCommodities?.lab_reagents ?? 0, 0);
  assert.equal(state(res.seller).liveCommodities?.lab_reagents ?? 0, 0);

  assert.throws(() => stageBuyWarehouseLot({
    buyerPark: sellerPark, sellerPark, lot, quantity: 1, buyerId: 'seller-1'
  }), { status: 409 });

  assert.throws(() => stageBuyWarehouseLot({
    buyerPark, sellerPark, lot: { ...lot, status: 'withdrawn' }, quantity: 1, buyerId: 'buyer-1'
  }), { status: 409 });
});

test('stageWithdrawLot deducts fees/freight, credits custodian, and charges carrier operating cost', () => {
  const ownerPark = makeParkWith({ money: 1000 });
  const custodianPark = makeParkWith({ money: 400 });
  const carrierPark = makeParkWith({ money: 300 });
  const warehouse = { id: 'wh-1', warehouse_type: 'cold_chain', custodian_id: 'cust-1', handling_fee: 15 };
  const lot = { id: 'lot-1', asset_kind: 'lab_reagents', owner_id: 'owner-1', quantity: 4 };

  const res = stageWithdrawLot({
    ownerPark, custodianPark, carrierPark, warehouse, lot, quantity: 4, freightFee: 35, carrierCost: 12
  });
  assert.equal(res.totalCost, 50);
  assert.equal(state(res.owner).money, 950);
  assert.equal(state(res.custodian).money, 415);
  assert.equal(state(res.carrier).money, 288);

  // Insufficient carrier operating cost rejects cleanly.
  assert.throws(() => stageWithdrawLot({
    ownerPark, custodianPark, carrierPark, warehouse, lot, quantity: 4, freightFee: 35, carrierCost: 301
  }), { status: 409 });

  // Departed custodian (custodianPark: null) still lets lot owner withdraw cleanly (handling fee routed to sink).
  const departedRes = stageWithdrawLot({
    ownerPark, custodianPark: null, carrierPark: null, warehouse, lot, quantity: 4, freightFee: 35, carrierCost: 0
  });
  assert.equal(departedRes.totalCost, 50);
  assert.equal(state(departedRes.owner).money, 950);
  assert.equal(departedRes.custodian, null);
});

test('warehouseView separates owner, custodian, and location and commodity shipments collect into stock', () => {
  const parks = new Map([
    ['cust-1', { name: 'Fern Custody' }],
    ['owner-1', { name: 'Amber Baron' }],
    ['viewer-1', { name: 'Buyer Park' }]
  ]);
  const warehouses = [
    { id: 'wh-1', name: 'Fern Cold Vault', warehouse_type: 'cold_chain', custodian_id: 'cust-1', region: 'northwest', handling_fee: 15, capacity: 24, used_capacity: 4 },
    { id: 'wh-ex', name: 'Central Exchange', warehouse_type: 'exchange', custodian_id: null, region: null, handling_fee: 5, capacity: 200, used_capacity: 1 }
  ];
  const lots = [
    { id: 'lot-1', warehouse_id: 'wh-1', asset_kind: 'lab_reagents', asset_metadata: { commodity: 'lab_reagents' }, quantity: 4, owner_id: 'owner-1', unit_price: 22, status: 'listed' },
    { id: 'lot-2', warehouse_id: 'wh-ex', asset_kind: 'amber', asset_metadata: sample, quantity: 1, owner_id: 'viewer-1', unit_price: null, status: 'stored' }
  ];

  const view = warehouseView(warehouses, lots, parks, 'viewer-1');
  assert.equal(view.warehouses[0].availableCapacity, 20);
  assert.equal(view.warehouses[1].isExchange, true);
  assert.equal(view.lots[0].owner, 'Amber Baron');
  assert.equal(view.lots[0].custodian, 'Fern Custody');
  assert.equal(view.lots[0].location.region, 'northwest');
  assert.equal(view.lots[0].canBuy, true);
  assert.equal(view.lots[0].canWithdraw, false);
  assert.equal(view.lots[1].custodian, 'Exchange');
  assert.equal(view.lots[1].canBuy, false);
  assert.equal(view.lots[1].canWithdraw, true);

  // Commodity shipment collection deposits into liveCommodities.
  const buyer = makeParkWith({ money: 1000, reagents: 2 });
  const collected = stageCollection({
    buyer,
    shipment: { kind: 'commodity', cargo: { commodity: 'lab_reagents', quantity: 5 } },
    input: {}
  });
  assert.equal(collected.stock, 7);
  assert.equal(state(collected.buyer).liveCommodities.lab_reagents, 7);

  // Server-only LiveTransfer helpers must never be callable via command().
  assert.throws(() => buyer.command({ type: 'adjustCommodity', commodity: 'lab_reagents', delta: 10 }));
  assert.throws(() => buyer.command({ type: 'releaseAmberForCustody', sampleId: 1 }));
});
