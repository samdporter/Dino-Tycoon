const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const {
  directFee,
  validateProposalTerms,
  stageCreateProposal,
  stageAcceptProposal,
  stageRefundProposal,
  proposalView
} = require('../server/live/proposals.cjs');

const state = p => JSON.parse(p.checkpoint()).s;
const buyerId = '20000000-0000-4000-8000-000000000001';
const sellerId = '30000000-0000-4000-8000-000000000001';

function parkWithSamples({ money = 5000, samples = [] } = {}) {
  const save = JSON.parse(createPark({ seed: 17 }).checkpoint());
  save.s.money = money;
  save.s.research.samples = samples;
  return createPark({ save: JSON.stringify(save) });
}

test('directFee uses 0.5% half-up integer math and validateProposalTerms checks direction rules', () => {
  assert.equal(directFee(99), 0);
  assert.equal(directFee(100), 1);
  assert.equal(directFee(1000), 5);

  const sellTerms = validateProposalTerms({
    counterpartyId: buyerId,
    direction: 'sell',
    site: 'gobi',
    minGrade: 2,
    quantity: 2,
    unitPrice: 200,
    sampleIds: [11, 12],
    note: '  Fresh Gobi amber  '
  });
  assert.equal(sellTerms.note, 'Fresh Gobi amber');
  assert.deepEqual(sellTerms.sampleIds, [11, 12]);

  assert.throws(() => validateProposalTerms({
    counterpartyId: buyerId,
    direction: 'sell',
    minGrade: 2,
    quantity: 2,
    unitPrice: 200,
    sampleIds: [11]
  }), { status: 400 });

  assert.throws(() => validateProposalTerms({
    counterpartyId: buyerId,
    direction: 'buy',
    minGrade: 2,
    quantity: 1,
    unitPrice: 200,
    sampleIds: [11]
  }), { status: 400 });
});

test('buyer-initiated proposal escrows on create, accepts with sample release, and refunds cleanly on cancel', () => {
  const terms = validateProposalTerms({
    counterpartyId: sellerId,
    direction: 'buy',
    site: 'morrison',
    minGrade: 2,
    quantity: 2,
    unitPrice: 250
  });
  const buyer = parkWithSamples({ money: 2000 });
  const seller = parkWithSamples({
    money: 400,
    samples: [
      { id: 1, site: 'morrison', grade: 2, day: 1, degraded: false },
      { id: 2, site: 'morrison', grade: 3, day: 2, degraded: false }
    ]
  });

  const created = stageCreateProposal({ proposer: buyer, buyerId, sellerId, terms, freightPerUnit: 29 });
  assert.equal(created.commercialFee, 3); // 500 * 0.5% = 2.5 -> 3
  assert.equal(created.escrowAmount, 500 + 58 + 3);
  assert.equal(state(created.proposer).money, 2000 - 561);
  assert.equal(state(buyer).money, 2000);

  const proposalRow = {
    id: 'prop-1',
    thread_id: 'prop-1',
    version: 1,
    buyer_id: buyerId,
    seller_id: sellerId,
    proposer_id: buyerId,
    site: terms.site,
    min_grade: terms.minGrade,
    allow_degraded: terms.allowDegraded,
    quantity: terms.quantity,
    unit_price: terms.unitPrice,
    freight_per_unit: 29,
    commercial_fee: created.commercialFee,
    escrow_amount: created.escrowAmount,
    status: 'open'
  };

  const accepted = stageAcceptProposal({ seller, buyer: created.proposer, proposal: proposalRow, sampleIds: [1, 2] });
  assert.equal(accepted.samples.length, 2);
  assert.equal(state(accepted.seller).money, 400 + 500);
  assert.equal(state(accepted.seller).research.samples.length, 0);
  assert.equal(state(accepted.buyer).money, 2000 - 561);

  const refunded = stageRefundProposal({ buyer: created.proposer, escrowAmount: created.escrowAmount });
  assert.equal(state(refunded.buyer).money, 2000);
});

test('seller-initiated proposal dry-checks samples without mutating checkpoint and debits buyer on accept', () => {
  const seller = parkWithSamples({
    money: 500,
    samples: [
      { id: 7, site: 'laramidia', grade: 3, day: 4, degraded: false }
    ]
  });
  const buyer = parkWithSamples({ money: 1000 });
  const terms = validateProposalTerms({
    counterpartyId: buyerId,
    direction: 'sell',
    site: 'laramidia',
    minGrade: 2,
    quantity: 1,
    unitPrice: 300,
    sampleIds: [7]
  });

  const created = stageCreateProposal({ proposer: seller, buyerId, sellerId, terms, freightPerUnit: 30 });
  assert.equal(created.escrowAmount, 0);
  assert.equal(created.commercialFee, 2); // 300 * 0.5% = 1.5 -> 2
  assert.equal(state(created.proposer).research.samples.length, 1);
  assert.equal(state(created.proposer).money, 500);

  const proposalRow = {
    id: 'prop-2',
    buyer_id: buyerId,
    seller_id: sellerId,
    proposer_id: sellerId,
    site: 'laramidia',
    min_grade: 2,
    allow_degraded: false,
    quantity: 1,
    unit_price: 300,
    freight_per_unit: 30,
    commercial_fee: 2,
    escrow_amount: 0,
    sample_ids: [7],
    status: 'open'
  };

  const accepted = stageAcceptProposal({ seller: created.proposer, buyer, proposal: proposalRow });
  assert.equal(state(accepted.seller).money, 800);
  assert.equal(state(accepted.buyer).money, 1000 - 332);

  const parks = new Map([[buyerId, { name: 'Buyer' }], [sellerId, { name: 'Seller' }]]);
  const buyerView = proposalView(proposalRow, parks, buyerId);
  assert.equal(buyerView.canAccept, true);
  assert.equal(buyerView.canCounter, true);
  assert.equal(buyerView.canReject, true);
  assert.equal(buyerView.canCancel, false);
  assert.equal(buyerView.totalCost, 332);

  const sellerView = proposalView(proposalRow, parks, sellerId);
  assert.equal(sellerView.canAccept, false);
  assert.equal(sellerView.canCancel, true);
});
