const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const {
  maxDirectFeePerUnit,
  validateAgreementTerms,
  obligationEscrow,
  stageFundObligation,
  stageDeliverObligation,
  computeReputation
} = require('../server/live/supply-agreements.cjs');

const state = p => JSON.parse(p.checkpoint()).s;
const counterpartyId = '20000000-0000-4000-8000-000000000001';

function parkWithSamples({ money = 5000, samples = [] } = {}) {
  const save = JSON.parse(createPark({ seed: 17 }).checkpoint());
  save.s.money = money;
  save.s.research.samples = samples;
  return createPark({ save: JSON.stringify(save) });
}

test('validateAgreementTerms and obligationEscrow compute ceiling fees accurately', () => {
  assert.equal(maxDirectFeePerUnit(100), 1);
  assert.equal(maxDirectFeePerUnit(200), 1);
  assert.equal(maxDirectFeePerUnit(201), 2);

  const terms = validateAgreementTerms({
    counterpartyId,
    direction: 'buy',
    site: 'european',
    minGrade: 2,
    quantityPerDelivery: 4,
    unitPrice: 150,
    totalDeliveries: 6
  });
  assert.equal(terms.intervalHours, 48);
  assert.equal(terms.graceHours, 6);
  assert.equal(terms.allowPartial, false);

  const esc = obligationEscrow({ quantity: 4, unitPrice: 150, freightPerUnit: 25 });
  assert.equal(esc.feePerUnit, 1);
  assert.equal(esc.escrowRequired, 4 * (150 + 25 + 1));

  assert.throws(() => validateAgreementTerms({
    counterpartyId,
    direction: 'buy',
    minGrade: 2,
    quantityPerDelivery: 11,
    unitPrice: 150,
    totalDeliveries: 6
  }), { status: 400 });
});

test('stageFundObligation and stageDeliverObligation enforce partial flags and refund fee surplus', () => {
  const buyer = parkWithSamples({ money: 2000 });
  const seller = parkWithSamples({
    money: 500,
    samples: [
      { id: 1, site: 'european', grade: 2, day: 1, degraded: false },
      { id: 2, site: 'european', grade: 3, day: 2, degraded: false }
    ]
  });

  const esc = obligationEscrow({ quantity: 2, unitPrice: 100, freightPerUnit: 25 });
  const { buyer: fundedBuyer } = stageFundObligation({ buyer, amount: esc.escrowRequired });
  assert.equal(state(fundedBuyer).money, 2000 - esc.escrowRequired);

  const obligation = {
    quantity: 2,
    delivered_quantity: 0,
    unit_price: 100,
    freight_per_unit: 25,
    fee_per_unit: esc.feePerUnit
  };
  const spec = { site: 'european', minGrade: 2, allowDegraded: false };

  // Partial delivery disallowed unless allowPartial = true
  assert.throws(() => stageDeliverObligation({
    seller, buyer: fundedBuyer, obligation, spec, sampleIds: [1], allowPartial: false
  }), { status: 409 });

  const delivered = stageDeliverObligation({
    seller, buyer: fundedBuyer, obligation, spec, sampleIds: [1, 2], allowPartial: false
  });
  // 2 * 100 = 200, directFee(200) = 1, freight = 50; escrowed fee was 2 * 1 = 2 -> refund 1
  assert.equal(delivered.commercialFee, 1);
  assert.equal(delivered.buyerRefund, 1);
  assert.equal(state(delivered.seller).money, 700);
  assert.equal(state(delivered.buyer).money, 2000 - 251);
});

test('computeReputation separates supplier and buyer roles and ignores freight transit delays', () => {
  const rep = computeReputation(
    [
      { id: 'o1', seller_id: 'a', buyer_id: 'b', status: 'fulfilled', quantity: 2, unit_price: 100, due_at: '2026-12-06T12:00:00Z', fulfilled_at: '2026-12-06T11:00:00Z' },
      { id: 'o2', seller_id: 'a', buyer_id: 'b', status: 'fulfilled', quantity: 2, unit_price: 100, due_at: '2026-12-07T12:00:00Z', fulfilled_at: '2026-12-07T13:00:00Z' },
      { id: 'o3', seller_id: 'a', buyer_id: 'c', status: 'defaulted_seller', quantity: 2, unit_price: 100 },
      { id: 'o4', seller_id: 'c', buyer_id: 'a', status: 'defaulted_buyer', quantity: 1, unit_price: 100 }
    ],
    [
      { seller_id: 'a', buyer_id: 'b', obligation_id: 'o1', subtotal: 200 },
      { seller_id: 'a', buyer_id: 'd', subtotal: 350 }
    ],
    ['a', 'b', 'c', 'd']
  );

  const a = rep.get('a');
  assert.equal(a.supplier.completedObligations, 2);
  assert.equal(a.supplier.supplierDefaults, 1);
  assert.equal(a.supplier.lateDeliveries, 1);
  assert.equal(a.supplier.resolvedCount, 3);
  assert.equal(a.supplier.successfulCount, 2);
  assert.equal(a.supplier.reliability, 0.6); // (2+1)/(3+2)
  assert.equal(a.supplier.completedTradeValue, 750); // 200 (o1) + 200 (o2) + 350 (fill)

  assert.equal(a.buyer.completedObligations, 0);
  assert.equal(a.buyer.buyerDefaults, 1);
  assert.equal(a.buyer.resolvedCount, 1);
  assert.equal(a.buyer.reliability, 0.3333); // (0+1)/(1+2)

  // Member with zero obligations starts at Bayesian prior 0.5
  assert.equal(rep.get('d').supplier.reliability, 0.5);
  assert.equal(rep.get('d').buyer.completedTradeValue, 350);
});
