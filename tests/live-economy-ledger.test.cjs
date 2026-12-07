const { test } = require('node:test');
const assert = require('node:assert/strict');
const { summarizeEconomy } = require('../server/live/economy-ledger.cjs');

test('summarizeEconomy computes P2P value, sinks/faucets, escrow, rates, HHI, and activity', () => {
  const parks = new Map([['a', { name: 'Alpha' }], ['b', { name: 'Beta' }], ['c', { name: 'Gamma' }]]);
  const summary = summarizeEconomy({
    events: [
      { id: 'e1', event_type: 'po_fill', amount: 300, buyer_id: 'b', seller_id: 'a', created_at: '2026-12-06T12:00:00Z' },
      { id: 'e2', event_type: 'proposal_fill', amount: 100, buyer_id: 'c', seller_id: 'a', created_at: '2026-12-06T13:00:00Z' },
      { id: 'e3', event_type: 'commercial_fee', flow_type: 'sink', amount: 7, actor_id: 'b', created_at: '2026-12-06T12:00:00Z' },
      { id: 'e4', event_type: 'expedition_grant', flow_type: 'faucet', amount: 50, actor_id: 'a', created_at: '2026-12-06T11:00:00Z' }
    ],
    orders: [
      { status: 'open', escrow_remaining: 250 },
      { status: 'filled', escrow_remaining: 0 },
      { status: 'expired', escrow_remaining: 0 }
    ],
    proposals: [
      { status: 'open', escrow_amount: 120 }
    ],
    fills: [
      { buyer_id: 'b', seller_id: 'a', subtotal: 300 },
      { buyer_id: 'c', seller_id: 'a', subtotal: 100 }
    ],
    agreements: [{ status: 'active' }, { status: 'completed' }],
    obligations: [
      { status: 'funded', escrow_required: 180 },
      { status: 'fulfilled' },
      { status: 'defaulted_seller' }
    ],
    parks
  });

  assert.equal(summary.playerToPlayerValue, 400);
  assert.equal(summary.distinctCounterparties, 2);
  assert.equal(summary.currencySinks, 7);
  assert.equal(summary.currencyFaucets, 50);
  assert.equal(summary.escrowLocked, 250 + 120 + 180);
  assert.deepEqual(summary.orderFulfilmentRate, { rate: 0.5, filled: 1, sampleSize: 2 });
  assert.deepEqual(summary.contractCompletionRate, { rate: 0.5, fulfilled: 1, sampleSize: 2 });
  assert.equal(summary.supplierHHI, 1);

  const feedB = summary.recentActivity('b');
  assert.equal(feedB.length, 2);
  assert.equal(feedB[0].counterparty, 'Alpha');
  assert.equal(feedB[0].role, 'buyer');

  const empty = summarizeEconomy();
  assert.equal(empty.supplierHHI, null);
  assert.equal(empty.orderFulfilmentRate.rate, null);
  assert.equal(empty.contractCompletionRate.rate, null);
});

test('summarizeEconomy prioritizes escrow_funded on partial deliveries, includes open proposals, and aggregates all fill event types in HHI', () => {
  const summary = summarizeEconomy({
    events: [
      { id: 'e1', event_type: 'po_fill', amount: 200, buyer_id: 'b', seller_id: 's1', created_at: '2026-12-06T12:00:00Z' },
      { id: 'e2', event_type: 'proposal_fill', amount: 200, buyer_id: 'b', seller_id: 's2', created_at: '2026-12-06T12:05:00Z' },
      { id: 'e3', event_type: 'supply_fill', amount: 200, buyer_id: 'b', seller_id: 's3', created_at: '2026-12-06T12:10:00Z' }
    ],
    // PO fills table only reflects PO fills; proposal/supply fills must still count in supplierHHI.
    fills: [
      { buyer_id: 'b', seller_id: 's1', subtotal: 200 }
    ],
    proposals: [
      { status: 'open', escrow_amount: 150 },
      { status: 'superseded', escrow_amount: 999 },
      { status: 'fulfilled', escrow_amount: 888 }
    ],
    obligations: [
      { status: 'funded', escrow_required: 300, escrow_funded: 140 },
      { status: 'fulfilled', escrow_required: 300, escrow_funded: 0 }
    ]
  });

  assert.equal(summary.playerToPlayerValue, 600);
  assert.equal(summary.distinctCounterparties, 3);
  assert.equal(summary.escrowLocked, 150 + 140);
  assert.equal(summary.supplierHHI, 0.3333);
});
