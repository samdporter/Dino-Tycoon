const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const { freightQuote } = require('../server/live/geography.cjs');
const {
  VALID_SITES,
  exchangeFee,
  maxFeePerUnit,
  escrowPerUnit,
  orderEscrow,
  validateOrderTerms,
  sampleMatchesSpec,
  stageCreateOrder,
  stageFillOrder,
  stageCancelOrder,
  orderBookView
} = require('../server/live/exchange.cjs');

const state = p => JSON.parse(p.checkpoint()).s;
const worldId = '10000000-0000-4000-8000-000000000001';
const buyerId = '20000000-0000-4000-8000-000000000001';
const sellerId = '30000000-0000-4000-8000-000000000001';

function parkWithSamples({ money = 5000, samples = [] } = {}) {
  const save = JSON.parse(createPark({ seed: 17 }).checkpoint());
  save.s.money = money;
  save.s.research.samples = samples;
  return createPark({ save: JSON.stringify(save) });
}

test('exchange fee math and VALID_SITES match DIG_SITES and integer division', () => {
  assert.deepEqual([...VALID_SITES].sort(), ['european', 'gobi', 'gondwana', 'laramidia', 'morrison', 'polar']);
  assert.equal(exchangeFee(0), 0);
  assert.equal(exchangeFee(24), 0);
  assert.equal(exchangeFee(25), 1);
  assert.equal(exchangeFee(250), 5);
  assert.equal(maxFeePerUnit(25), 1);
  assert.equal(maxFeePerUnit(50), 1);
  assert.equal(maxFeePerUnit(51), 2);
  assert.equal(escrowPerUnit(100, 30), 132);
  assert.equal(orderEscrow(3, 100, 30), 396);
});

test('validateOrderTerms normalizes defaults and rejects invalid fields with 400', () => {
  const terms = validateOrderTerms({
    site: '',
    minGrade: 2,
    quantity: 4,
    maxUnitPrice: 200,
    maxFreightPerUnit: 50,
    idempotencyKey: 'po-key-1'
  });
  assert.equal(terms.site, null);
  assert.equal(terms.allowDegraded, false);
  assert.equal(terms.expiresHours, 48);
  assert.equal(terms.maxFeePerUnit, 4);
  assert.equal(terms.escrowPerUnit, 254);
  assert.equal(terms.escrowTotal, 1016);

  for (const bad of [
    null,
    { minGrade: 2, quantity: 1, maxUnitPrice: 10, maxFreightPerUnit: 10, site: 'unknown' },
    { minGrade: 4, quantity: 1, maxUnitPrice: 10, maxFreightPerUnit: 10 },
    { minGrade: 1, quantity: 21, maxUnitPrice: 10, maxFreightPerUnit: 10 },
    { minGrade: 1, quantity: 1, maxUnitPrice: 0, maxFreightPerUnit: 10 },
    { minGrade: 1, quantity: 1, maxUnitPrice: 10, maxFreightPerUnit: 100001 },
    { minGrade: 1, quantity: 1, maxUnitPrice: 10, maxFreightPerUnit: 10, expiresHours: 169 },
    { minGrade: 1, quantity: 1, maxUnitPrice: 10, maxFreightPerUnit: 10, idempotencyKey: '   ' }
  ]) {
    assert.throws(() => validateOrderTerms(bad), { status: 400 });
  }
});

test('stageCreateOrder reserves integer escrow and supports large orders without mutating input', () => {
  const buyer = parkWithSamples({ money: 5000000 });
  const terms = validateOrderTerms({
    site: 'morrison',
    minGrade: 2,
    quantity: 20,
    maxUnitPrice: 100000,
    maxFreightPerUnit: 100000
  });
  assert.equal(terms.escrowTotal, 4040000);
  const { buyer: staged } = stageCreateOrder({ buyer, terms });
  assert.equal(state(staged).money, 5000000 - 4040000);
  assert.equal(state(buyer).money, 5000000);

  const poor = parkWithSamples({ money: 500 });
  assert.throws(() => stageCreateOrder({ buyer: poor, terms }), { status: 409 });
});

test('stageFillOrder releases matching samples, refunds excess escrow, and stageCancelOrder refunds remainder', () => {
  const terms = validateOrderTerms({
    site: 'morrison',
    minGrade: 2,
    allowDegraded: false,
    quantity: 3,
    maxUnitPrice: 100,
    maxFreightPerUnit: 35
  });
  const buyerInitial = parkWithSamples({ money: 1000 });
  const { buyer: escrowedBuyer } = stageCreateOrder({ buyer: buyerInitial, terms });
  assert.equal(state(escrowedBuyer).money, 1000 - terms.escrowTotal);

  const seller = parkWithSamples({
    money: 500,
    samples: [
      { id: 101, site: 'morrison', grade: 2, day: 1, degraded: false },
      { id: 102, site: 'morrison', grade: 3, day: 2, degraded: false },
      { id: 103, site: 'morrison', grade: 1, day: 3, degraded: false },
      { id: 104, site: 'morrison', grade: 2, day: 4, degraded: true }
    ]
  });

  const order = {
    site: terms.site,
    min_grade: terms.minGrade,
    allow_degraded: terms.allowDegraded,
    quantity: terms.quantity,
    filled_quantity: 0,
    max_unit_price: terms.maxUnitPrice,
    max_freight_per_unit: terms.maxFreightPerUnit,
    max_fee_per_unit: terms.maxFeePerUnit,
    escrow_remaining: terms.escrowTotal
  };

  // Reject wrong grade, degraded, or duplicate sample IDs
  assert.throws(() => stageFillOrder({ seller, buyer: escrowedBuyer, order, sampleIds: [103], unitPrice: 80, freightPerUnit: 29 }), { status: 409 });
  assert.throws(() => stageFillOrder({ seller, buyer: escrowedBuyer, order, sampleIds: [104], unitPrice: 80, freightPerUnit: 29 }), { status: 409 });
  assert.throws(() => stageFillOrder({ seller, buyer: escrowedBuyer, order, sampleIds: [101, 101], unitPrice: 80, freightPerUnit: 29 }), { status: 400 });
  assert.equal(state(seller).research.samples.length, 4);

  const fill = stageFillOrder({
    seller,
    buyer: escrowedBuyer,
    order,
    sampleIds: [101, 102],
    unitPrice: 80,
    freightPerUnit: 29
  });
  assert.equal(fill.samples.length, 2);
  assert.equal(fill.subtotal, 160);
  assert.equal(fill.freightTotal, 58);
  assert.equal(fill.commercialFee, 3);
  // Released escrow for 2 units = 2 * (100 + 35 + 2) = 274; cost = 160 + 58 + 3 = 221; refund = 53
  assert.equal(fill.buyerRefund, 53);
  assert.equal(state(fill.seller).money, 500 + 160);
  assert.equal(state(fill.seller).research.samples.length, 2);
  assert.equal(state(fill.buyer).money, (1000 - terms.escrowTotal) + 53);

  const remainingEscrow = terms.escrowTotal - (2 * terms.escrowPerUnit);
  const cancelled = stageCancelOrder({ buyer: fill.buyer, order: { escrow_remaining: remainingEscrow } });
  assert.equal(cancelled.refund, remainingEscrow);
  assert.equal(state(cancelled.buyer).money, 1000 - 221);
});

test('orderBookView projects bids, asks, freight enrichment, and honest price discovery', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const parks = new Map([[buyerId, { name: 'Buyer Park' }], [sellerId, { name: 'Seller Park' }]]);
  const quote = freightQuote(worldId, sellerId, buyerId, 'amber');

  const empty = orderBookView({ orders: [], sellOffers: [], fills: [], parks, actor: sellerId, worldId, now });
  assert.equal(empty.overall.medianPrice, null);
  assert.equal(empty.overall.vwapPrice, null);
  assert.equal(empty.overall.spreadPct, null);
  assert.equal(empty.overall.stale, true);

  const view = orderBookView({
    orders: [
      {
        id: 'po-1',
        buyer_id: buyerId,
        site: 'morrison',
        min_grade: 2,
        allow_degraded: false,
        quantity: 3,
        filled_quantity: 1,
        max_unit_price: 120,
        max_freight_per_unit: quote.fee,
        status: 'partial',
        expires_at: new Date(now + 3600000).toISOString()
      },
      {
        id: 'po-expired',
        buyer_id: buyerId,
        site: null,
        min_grade: 1,
        allow_degraded: false,
        quantity: 2,
        filled_quantity: 0,
        max_unit_price: 500,
        max_freight_per_unit: 500,
        status: 'open',
        expires_at: new Date(now - 1000).toISOString()
      }
    ],
    sellOffers: [
      {
        id: 'ask-1',
        seller_id: sellerId,
        price: 150,
        asset_kind: 'amber',
        asset_metadata: { site: 'morrison', grade: 2, day: 1, degraded: false }
      }
    ],
    fills: [
      { site: 'morrison', quantity: 2, unit_price: 100, created_at: new Date(now - 3600000).toISOString() },
      { site: 'morrison', quantity: 1, unit_price: 130, created_at: new Date(now - 1800000).toISOString() }
    ],
    parks,
    actor: sellerId,
    worldId,
    now
  });

  assert.equal(view.bids[0].canFill, true);
  assert.deepEqual(view.bids[0].freightEstimate, quote);
  assert.equal(view.bids.find(b => b.id === 'po-expired').canFill, false);
  assert.equal(view.bySite.morrison.bestBid, 120);
  assert.equal(view.bySite.morrison.bestAsk, 150);
  assert.equal(view.bySite.morrison.spreadPct, 20);
  assert.equal(view.bySite.morrison.recentVolume, 3);
  assert.equal(view.bySite.morrison.sampleSize, 2);
  assert.equal(view.bySite.morrison.medianPrice, 115);
  assert.equal(view.bySite.morrison.vwapPrice, 110);
  assert.equal(view.bySite.morrison.stale, false);
  assert.equal(sampleMatchesSpec({ site: 'morrison', grade: 2, degraded: false }, { site: null, minGrade: 2, allowDegraded: false }), true);
});
