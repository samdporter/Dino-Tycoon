const { test } = require('node:test');
const assert = require('node:assert/strict');
const { location, distance, freightQuote } = require('../server/live/geography.cjs');
const {
  ASSET_KINDS,
  SPEED_TIERS,
  validateServiceTerms,
  quoteService,
  independentOperatingCost,
  carrierReliability,
  compareCarrierQuotes
} = require('../server/live/freight-services.cjs');

const worldId = '10000000-0000-4000-8000-000000000001';
const fromId = '20000000-0000-4000-8000-000000000001';
const toId = '30000000-0000-4000-8000-000000000001';

test('validateServiceTerms checks numeric ranges and operational capacity per asset kind', () => {
  assert.deepEqual(ASSET_KINDS, ['amber', 'egg', 'dinosaur', 'commodity']);
  assert.deepEqual(SPEED_TIERS, ['standard', 'express']);

  const basicInd = { capacity: 2, canCarryEgg: false, canCarryDinosaur: false };
  assert.deepEqual(validateServiceTerms({
    assetKind: 'commodity', speedTier: 'standard', baseCharge: 12, ratePer100Km: 8, active: true
  }, basicInd), {
    assetKind: 'commodity', speedTier: 'standard', baseCharge: 12, ratePer100Km: 8, active: true
  });

  // Special cargo requires cold store / livestock terminal to activate.
  assert.throws(() => validateServiceTerms({
    assetKind: 'egg', speedTier: 'express', baseCharge: 30, ratePer100Km: 15, active: true
  }, basicInd), { status: 409 });
  assert.throws(() => validateServiceTerms({
    assetKind: 'dinosaur', speedTier: 'standard', baseCharge: 50, ratePer100Km: 25, active: true
  }, basicInd), { status: 409 });

  // Deactivating is permitted even when capacity is 0.
  assert.equal(validateServiceTerms({
    assetKind: 'dinosaur', speedTier: 'standard', baseCharge: 50, ratePer100Km: 25, active: false
  }, { capacity: 0, canCarryEgg: false, canCarryDinosaur: false }).active, false);

  assert.throws(() => validateServiceTerms({
    assetKind: 'amber', speedTier: 'standard', baseCharge: 0, ratePer100Km: 10, active: false
  }, basicInd), { status: 400 });
  assert.throws(() => validateServiceTerms({
    assetKind: 'amber', speedTier: 'warp', baseCharge: 10, ratePer100Km: 10, active: false
  }, basicInd), { status: 400 });
});

test('quoteService and independentOperatingCost return exact integers and cost is independent of pricing', () => {
  const std = { base_charge: 15, rate_per_100km: 12, speed_tier: 'standard' };
  const exp = { base_charge: 15, rate_per_100km: 12, speed_tier: 'express' };
  assert.deepEqual(quoteService(std, 280), {
    quotedFee: 15 + Math.ceil((12 * 280) / 100), // 15 + 34 = 49
    deliveryMinutes: 2 + Math.ceil(280 / 100)    // 5
  });
  assert.deepEqual(quoteService(exp, 280), {
    quotedFee: 49,
    deliveryMinutes: 1 + Math.ceil(280 / 180)    // 3
  });

  // Operating cost is strictly independent of carrier's base_charge / rate_per_100km.
  assert.equal(independentOperatingCost('amber', 280, 'standard'), 6 + Math.ceil(280 / 80) * 2); // 6 + 4*2 = 14
  assert.equal(independentOperatingCost('commodity', 280, 'standard'), 8 + Math.ceil(280 / 80) * 2); // 16
  assert.equal(independentOperatingCost('egg', 280, 'standard'), 14 + Math.ceil(280 / 80) * 3); // 26
  assert.equal(independentOperatingCost('dinosaur', 280, 'express'), 40 + Math.ceil(40 * 0.4)); // 40 + 16 = 56
});

test('carrierReliability uses Laplace smoothing over resolved carrier shipments', () => {
  assert.equal(carrierReliability([], 'c1'), 0.5);
  const now = Date.parse('2026-12-06T12:00:00Z');
  const shipments = [
    { carrier_id: 'c1', carrier_paid_at: '2026-12-06T10:00:00Z' },
    { carrier_id: 'c1', arrives_at: '2026-12-06T11:00:00Z' },
    { carrier_id: 'c1', status: 'failed' },
    { carrier_id: 'c1', arrives_at: '2026-12-06T15:00:00Z' }, // in transit, unresolved
    { carrier_id: 'c2', carrier_paid_at: '2026-12-06T10:00:00Z' }
  ];
  // s = 2, n = 3 -> (2 + 1) / (3 + 2) = 0.6
  assert.equal(carrierReliability(shipments, 'c1', now), 0.6);
});

test('compareCarrierQuotes sorts available carriers by price/speed and provides NPC fallback', () => {
  const km = distance(location(worldId, fromId), location(worldId, toId));
  assert.equal(km, 280);
  const parks = new Map([
    [fromId, { name: 'Shipper' }],
    [toId, { name: 'Consignee' }],
    ['c-fast', { name: 'Express Haulers' }],
    ['c-cheap', { name: 'Budget Haulers' }],
    ['c-busy', { name: 'Full Fleet' }],
    ['c-off', { name: 'Inactive' }]
  ]);
  const industryById = new Map([
    ['c-fast', { capacity: 3, canCarryEgg: true, canCarryDinosaur: false }],
    ['c-cheap', { capacity: 2, canCarryEgg: true, canCarryDinosaur: false }],
    ['c-busy', { capacity: 1, canCarryEgg: true, canCarryDinosaur: false }],
    ['c-off', { capacity: 2, canCarryEgg: true, canCarryDinosaur: false }]
  ]);
  const activeCountsById = new Map([['c-fast', 1], ['c-cheap', 0], ['c-busy', 1]]);
  const services = [
    { id: 's1', carrier_id: 'c-fast', asset_kind: 'egg', speed_tier: 'express', base_charge: 20, rate_per_100km: 15, active: true },
    { id: 's2', carrier_id: 'c-cheap', asset_kind: 'egg', speed_tier: 'standard', base_charge: 15, rate_per_100km: 10, active: true },
    { id: 's3', carrier_id: 'c-busy', asset_kind: 'egg', speed_tier: 'standard', base_charge: 5, rate_per_100km: 5, active: true },
    { id: 's4', carrier_id: 'c-off', asset_kind: 'egg', speed_tier: 'standard', base_charge: 5, rate_per_100km: 5, active: false },
    { id: 's5', carrier_id: fromId, asset_kind: 'egg', speed_tier: 'standard', base_charge: 5, rate_per_100km: 5, active: true }
  ];
  const shipments = [
    { carrier_id: 'c-fast', carrier_paid_at: '2026-12-06T10:00:00Z' }
  ];

  const comparison = compareCarrierQuotes({
    services, shipments, parks, worldId, fromMemberId: fromId, toMemberId: toId,
    assetKind: 'egg', industryById, activeCountsById
  });

  assert.equal(comparison.km, 280);
  assert.equal(comparison.quotes.length, 2);
  assert.equal(comparison.quotes[0].carrierId, 'c-cheap');
  assert.equal(comparison.quotes[0].price, 15 + 28); // 43
  assert.equal(comparison.quotes[0].availableVehicles, 2);
  assert.equal(comparison.quotes[0].operatingCost, 26);
  assert.equal(comparison.quotes[1].carrierId, 'c-fast');
  assert.equal(comparison.quotes[1].price, 20 + 42); // 62
  assert.equal(comparison.quotes[1].deliveryMinutes, 3);
  assert.equal(comparison.quotes[1].availableVehicles, 2);
  assert.equal(comparison.quotes[1].reliability, Number((2 / 3).toFixed(4)));
  assert.equal(comparison.quotes[1].operatingCost, 26 + Math.ceil(26 * 0.4));
  assert.equal(comparison.npcFallback.price, freightQuote(worldId, fromId, toId, 'egg').fee);
  assert.equal(comparison.npcFallback.isNpc, true);
});

test('compareCarrierQuotes uses explicit km for Exchange withdrawals (fromMemberId === toMemberId) and all cargo kinds', () => {
  const parks = new Map([
    [fromId, { name: 'Owner Park' }],
    ['c-1', { name: 'Third Party Freight' }]
  ]);
  const services = [
    { id: 'svc-self', carrier_id: fromId, asset_kind: 'commodity', speed_tier: 'standard', base_charge: 10, rate_per_100km: 5, active: true },
    { id: 'svc-3p', carrier_id: 'c-1', asset_kind: 'commodity', speed_tier: 'express', base_charge: 12, rate_per_100km: 10, active: true }
  ];

  const comm = compareCarrierQuotes({
    services,
    shipments: [],
    parks,
    worldId,
    fromMemberId: fromId,
    toMemberId: fromId,
    assetKind: 'commodity',
    km: 180
  });
  assert.equal(comm.km, 180);
  assert.equal(comm.npcFallback.price, 25 + Math.ceil(180 / 15)); // 37
  assert.equal(comm.npcFallback.deliveryMinutes, 2 + Math.ceil(180 / 100)); // 4
  assert.equal(comm.quotes.length, 1);
  assert.equal(comm.quotes[0].carrierId, 'c-1');
  assert.equal(comm.quotes[0].price, 12 + Math.ceil((10 * 180) / 100)); // 30

  assert.equal(compareCarrierQuotes({
    services: [], parks, worldId, fromMemberId: fromId, toMemberId: fromId, assetKind: 'amber', km: 180
  }).npcFallback.price, 15 + Math.ceil(180 / 20)); // 24
  assert.equal(compareCarrierQuotes({
    services: [], parks, worldId, fromMemberId: fromId, toMemberId: fromId, assetKind: 'egg', km: 180
  }).npcFallback.price, 30 + Math.ceil(180 / 12)); // 45
  assert.equal(compareCarrierQuotes({
    services: [], parks, worldId, fromMemberId: fromId, toMemberId: fromId, assetKind: 'dinosaur', km: 180
  }).npcFallback.price, 55 + Math.ceil(180 / 8)); // 78
});
