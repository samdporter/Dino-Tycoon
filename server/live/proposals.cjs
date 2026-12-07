const { LobbyError } = require('./lobby.cjs');
const { createPark } = require('./park.cjs');
const {
  sampleMatchesSpec,
  reserveEscrowAmount,
  creditEscrowAmount,
  validateSite,
  validateIdempotencyKey,
  validateUniquePositiveIds,
  isInt
} = require('./exchange.cjs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 0.5% commercial fee for direct proposals, half-up in integer currency units. */
function directFee(subtotal) {
  return Math.floor((subtotal * 5 + 500) / 1000);
}

function validateProposalTerms(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new LobbyError(400, 'Invalid proposal terms');
  }
  if (typeof input.counterpartyId !== 'string' || !UUID_RE.test(input.counterpartyId)) {
    throw new LobbyError(400, 'Invalid counterparty ID');
  }
  if (!['buy', 'sell'].includes(input.direction)) {
    throw new LobbyError(400, 'Proposal direction must be buy or sell');
  }
  const site = validateSite(input.site);
  if (!isInt(input.minGrade, 1, 3)) throw new LobbyError(400, 'Minimum grade must be 1, 2, or 3');
  const allowDegraded = input.allowDegraded === undefined ? false : input.allowDegraded;
  if (typeof allowDegraded !== 'boolean') throw new LobbyError(400, 'Invalid degraded sample flag');
  if (!isInt(input.quantity, 1, 20)) throw new LobbyError(400, 'Quantity must be between 1 and 20');
  if (!isInt(input.unitPrice, 1, 100000)) throw new LobbyError(400, 'Unit price must be between 1 and 100000');
  const expiresHours = input.expiresHours === undefined ? 48 : input.expiresHours;
  if (!isInt(expiresHours, 1, 168)) throw new LobbyError(400, 'Expiry must be between 1 and 168 hours');

  let sampleIds = [];
  if (input.direction === 'sell') {
    validateUniquePositiveIds(input.sampleIds, 'sampleIds');
    if (input.sampleIds.length !== input.quantity) {
      throw new LobbyError(400, 'Sell proposal must select exactly one sample per unit');
    }
    sampleIds = [...input.sampleIds];
  } else if (input.sampleIds !== undefined && input.sampleIds !== null) {
    if (!Array.isArray(input.sampleIds) || input.sampleIds.length > 0) {
      throw new LobbyError(400, 'Buy proposal must not preselect seller samples');
    }
  }

  let note = '';
  if (input.note !== undefined && input.note !== null) {
    if (typeof input.note !== 'string') throw new LobbyError(400, 'Invalid proposal note');
    note = input.note.trim();
    if (note.length > 160) throw new LobbyError(400, 'Proposal note must be 160 characters or fewer');
  }

  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return {
    counterpartyId: input.counterpartyId,
    direction: input.direction,
    site,
    minGrade: input.minGrade,
    allowDegraded,
    quantity: input.quantity,
    unitPrice: input.unitPrice,
    expiresHours,
    sampleIds,
    note,
    idempotencyKey
  };
}

function stageCreateProposal({ proposer, buyerId, sellerId, terms, freightPerUnit, makePark = createPark }) {
  if (!proposer || !terms || !buyerId || !sellerId) {
    throw new LobbyError(400, 'Invalid proposal request');
  }
  if (buyerId === sellerId) throw new LobbyError(409, 'Cannot propose a trade with yourself');
  if (!Number.isSafeInteger(freightPerUnit) || freightPerUnit < 1) {
    throw new LobbyError(400, 'Invalid freight rate');
  }

  const subtotal = terms.quantity * terms.unitPrice;
  const commercialFee = directFee(subtotal);
  const freightTotal = terms.quantity * freightPerUnit;
  const staged = makePark({ save: proposer.checkpoint() });

  if (terms.direction === 'buy') {
    const escrowAmount = subtotal + freightTotal + commercialFee;
    const res = reserveEscrowAmount(staged, escrowAmount);
    if (!res.ok) throw new LobbyError(409, 'Insufficient funds to escrow proposal');
    return { proposer: staged, escrowAmount, commercialFee, freightPerUnit };
  }

  // Dry-check seller samples on a separate clone so staged checkpoint stays unmodified;
  // actual reservation is recorded in live_asset_reservations by the DB commit.
  const dry = makePark({ save: proposer.checkpoint() });
  const spec = { site: terms.site, minGrade: terms.minGrade, allowDegraded: terms.allowDegraded };
  for (const sid of terms.sampleIds) {
    const rel = dry.releaseAmber(sid, terms.unitPrice);
    if (!rel.ok) throw new LobbyError(409, rel.msg);
    if (!sampleMatchesSpec(rel.sample, spec)) {
      throw new LobbyError(409, 'Selected amber sample does not match proposal specification');
    }
  }

  return { proposer: staged, escrowAmount: 0, commercialFee, freightPerUnit };
}

function stageAcceptProposal({ seller, buyer, proposal, sampleIds, makePark = createPark }) {
  if (!seller || !buyer || !proposal) throw new LobbyError(400, 'Invalid proposal acceptance');
  if (seller === buyer) throw new LobbyError(409, 'Seller and buyer must differ');

  const ids = sampleIds ?? proposal.sample_ids;
  validateUniquePositiveIds(ids, 'sampleIds');
  if (ids.length !== proposal.quantity) {
    throw new LobbyError(409, 'Selected sample count must match proposal quantity');
  }

  const a = makePark({ save: seller.checkpoint() });
  const b = makePark({ save: buyer.checkpoint() });
  const spec = { site: proposal.site || null, minGrade: proposal.min_grade, allowDegraded: Boolean(proposal.allow_degraded) };
  const samples = [];

  for (const sid of ids) {
    const rel = a.releaseAmber(sid, proposal.unit_price);
    if (!rel.ok) throw new LobbyError(409, rel.msg);
    if (!sampleMatchesSpec(rel.sample, spec)) {
      throw new LobbyError(409, 'Amber sample does not match proposal specification');
    }
    samples.push(rel.sample);
  }

  const subtotal = proposal.quantity * proposal.unit_price;
  const freightTotal = proposal.quantity * proposal.freight_per_unit;
  const commercialFee = Number.isSafeInteger(proposal.commercial_fee)
    ? proposal.commercial_fee
    : directFee(subtotal);
  const totalCost = subtotal + freightTotal + commercialFee;
  const escrowed = proposal.escrow_amount ?? 0;

  if (escrowed === 0) {
    const res = reserveEscrowAmount(b, totalCost);
    if (!res.ok) throw new LobbyError(409, 'Insufficient funds to accept proposal');
  } else {
    if (escrowed < totalCost) throw new LobbyError(409, 'Escrow does not cover proposal total cost');
    const refund = escrowed - totalCost;
    if (refund > 0) {
      const credit = creditEscrowAmount(b, refund);
      if (!credit.ok) throw new LobbyError(409, credit.msg);
    }
  }

  return { seller: a, buyer: b, samples, subtotal, freightTotal, commercialFee };
}

function stageRefundProposal({ buyer, escrowAmount, makePark = createPark }) {
  if (!buyer || !Number.isSafeInteger(escrowAmount) || escrowAmount < 0) {
    throw new LobbyError(400, 'Invalid proposal refund');
  }
  const b = makePark({ save: buyer.checkpoint() });
  if (escrowAmount > 0) {
    const credit = creditEscrowAmount(b, escrowAmount);
    if (!credit.ok) throw new LobbyError(409, credit.msg);
  }
  return { buyer: b, refund: escrowAmount };
}

function proposalView(row, parks = new Map(), actor = null, now = Date.now()) {
  const nameOf = id => (parks instanceof Map ? parks.get(id)?.name : parks?.[id]?.name) || 'Former member';
  const direction = row.direction || (row.proposer_id === row.buyer_id ? 'buy' : 'sell');
  const subtotal = row.quantity * row.unit_price;
  const freightTotal = row.quantity * row.freight_per_unit;
  const commercialFee = Number.isSafeInteger(row.commercial_fee) ? row.commercial_fee : directFee(subtotal);
  const totalCost = subtotal + freightTotal + commercialFee;
  const isOpen = ['open', 'pending'].includes(row.status);
  const notExpired = !row.expires_at || Date.parse(row.expires_at) > now;
  const isProposer = row.proposer_id === actor;
  const isCounterparty = (actor === row.buyer_id || actor === row.seller_id) && !isProposer;

  return {
    id: row.id,
    threadId: row.thread_id || row.id,
    version: row.version ?? 1,
    direction,
    buyer: nameOf(row.buyer_id),
    seller: nameOf(row.seller_id),
    proposer: nameOf(row.proposer_id),
    mine: isProposer,
    role: actor === row.buyer_id ? 'buyer' : actor === row.seller_id ? 'seller' : 'observer',
    spec: {
      site: row.site || null,
      minGrade: row.min_grade,
      allowDegraded: Boolean(row.allow_degraded)
    },
    quantity: row.quantity,
    unitPrice: row.unit_price,
    freightPerUnit: row.freight_per_unit ?? null,
    freightTotal,
    commercialFee,
    totalCost,
    shipmentIds: Array.isArray(row.shipment_ids) ? row.shipment_ids : [],
    note: row.note || '',
    status: row.status,
    expiresAt: row.expires_at || null,
    canAccept: isOpen && notExpired && isCounterparty,
    canCounter: isOpen && notExpired && isCounterparty,
    canReject: isOpen && notExpired && isCounterparty,
    canCancel: isOpen && isProposer
  };
}

module.exports = {
  directFee,
  validateProposalTerms,
  stageCreateProposal,
  stageAcceptProposal,
  stageRefundProposal,
  proposalView
};
