const { test } = require('node:test');
const assert = require('node:assert/strict');
const { eligibleSamples, previewProcurementFill, formatCycleWindow, quickSaleTradeoff } = require('../src/live/procurement-ui.mjs');

const offer = {
  id: 'quick', slot: 'quick', requiredSamples: 1, eligibleSampleIds: [11, 12], remaining: 1, available: true,
  quotes: [{ sampleId: 11, payout: 450 }, { sampleId: 12, payout: 700 }]
};
const inventory = [
  { id: 11, site: 'morrison', grade: 1, reserved: false },
  { id: 12, site: 'european', grade: 2, reserved: false },
  { id: 13, site: 'european', grade: 1, reserved: true, reason: 'Already listed' }
];

test('Commercial Desk offers only server-authorized unreserved inventory', () => {
  assert.deepEqual(eligibleSamples(offer, inventory).map(sample => sample.id), [11, 12]);
  assert.deepEqual(eligibleSamples({ ...offer, eligibleSampleIds: [13] }, inventory), []);
});

test('fill preview requires the exact offer quantity and uses server quotes only', () => {
  assert.deepEqual(previewProcurementFill(offer, [11]), {
    valid: true, total: 450, count: 1, sampleIds: [11]
  });
  assert.equal(previewProcurementFill(offer, []).valid, false);
  assert.equal(previewProcurementFill(offer, [11, 12]).valid, false);
  assert.equal(previewProcurementFill(offer, [99]).valid, false);
  assert.equal(previewProcurementFill({ ...offer, available: false }, [11]).valid, false);
});

test('offer cycle clearly reports real-time expiry from authoritative server time', () => {
  assert.equal(formatCycleWindow({
    serverNow: '2026-12-07T12:00:00.000Z', expiresAt: '2026-12-08T12:00:00.000Z'
  }), '24 hours left · Expires 8 Dec 2026, 12:00 UTC (real time)');
  assert.equal(formatCycleWindow({
    serverNow: '2026-12-08T12:00:00.000Z', expiresAt: '2026-12-07T12:00:00.000Z'
  }), 'Procurement window closed');
});

test('quick sale exposes the daily matched-pair tradeoff and flags pair-breaking inventory', () => {
  const pair = {
    id: 'pair', slot: 'pair', available: true, sameSite: true, requiresGrade2: true,
    minimumGrade: 1, eligibleSampleIds: [21, 22],
    quotes: [{ sampleId: 21, payout: 518 }, { sampleId: 22, payout: 805 }]
  };
  const pairInventory = [
    { id: 21, site: 'european', grade: 1, reserved: false },
    { id: 22, site: 'european', grade: 2, reserved: false },
    { id: 23, site: 'morrison', grade: 1, reserved: false }
  ];
  const board = { offers: [pair], inventory: pairInventory };
  assert.deepEqual(quickSaleTradeoff(offer, [21], board), {
    closesForDay: true, breaksPairStock: true, matchedPairNet: 1323
  });
  assert.deepEqual(quickSaleTradeoff(offer, [22], board), {
    closesForDay: true, breaksPairStock: true, matchedPairNet: 1323
  });
  const preservedPair = { ...board, inventory: [...pairInventory, { id: 24, site: 'european', grade: 1 }] };
  assert.deepEqual(quickSaleTradeoff(offer, [23], preservedPair), {
    closesForDay: true, breaksPairStock: false, matchedPairNet: 1323
  });
  assert.equal(quickSaleTradeoff(offer, [21, 22], board), null);
});

test('matched-pair preview enforces same-site and Grade 2+ rules before submission', () => {
  const pair = { ...offer, id: 'pair', slot: 'pair', requiredSamples: 2, remaining: 2, sameSite: true, requiresGrade2: true };
  assert.equal(previewProcurementFill(pair, [11, 12], inventory).valid, false);
  assert.match(previewProcurementFill(pair, [11, 12], inventory).reason, /same-site/);
  const validInventory = [
    { id: 31, site: 'european', grade: 1, reserved: false },
    { id: 32, site: 'european', grade: 2, reserved: false }
  ];
  const validPair = { ...pair, eligibleSampleIds: [31, 32], quotes: [
    { sampleId: 31, payout: 500 }, { sampleId: 32, payout: 900 }
  ] };
  assert.equal(previewProcurementFill(validPair, [31, 32], validInventory).valid, true);
});
