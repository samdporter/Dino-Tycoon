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
const { directFee } = require('./proposals.cjs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FULFILLED_STATUSES = new Set(['fulfilled', 'completed']);
const SELLER_DEFAULT_STATUSES = new Set(['defaulted_seller', 'supplier_default']);
const BUYER_DEFAULT_STATUSES = new Set(['defaulted_buyer', 'buyer_default']);

/** Ceiling 0.5% fee per unit so partial deliveries never underflow obligation escrow. */
function maxDirectFeePerUnit(unitPrice) {
  return Math.floor((unitPrice * 5 + 999) / 1000);
}

function validateAgreementTerms(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new LobbyError(400, 'Invalid supply agreement terms');
  }
  if (typeof input.counterpartyId !== 'string' || !UUID_RE.test(input.counterpartyId)) {
    throw new LobbyError(400, 'Invalid counterparty ID');
  }
  if (!['buy', 'sell'].includes(input.direction)) {
    throw new LobbyError(400, 'Agreement direction must be buy or sell');
  }
  const site = validateSite(input.site);
  if (!isInt(input.minGrade, 1, 3)) throw new LobbyError(400, 'Minimum grade must be 1, 2, or 3');
  const allowDegraded = input.allowDegraded === undefined ? false : input.allowDegraded;
  if (typeof allowDegraded !== 'boolean') throw new LobbyError(400, 'Invalid degraded sample flag');
  if (!isInt(input.quantityPerDelivery, 1, 10)) throw new LobbyError(400, 'Quantity per delivery must be between 1 and 10');
  if (!isInt(input.unitPrice, 1, 100000)) throw new LobbyError(400, 'Unit price must be between 1 and 100000');

  const intervalHours = input.intervalHours === undefined ? 48 : input.intervalHours;
  if (!isInt(intervalHours, 1, 168)) throw new LobbyError(400, 'Delivery interval must be between 1 and 168 hours');
  const graceHours = input.graceHours === undefined ? 6 : input.graceHours;
  if (!isInt(graceHours, 1, 48)) throw new LobbyError(400, 'Grace period must be between 1 and 48 hours');
  if (!isInt(input.totalDeliveries, 2, 24)) throw new LobbyError(400, 'Total deliveries must be between 2 and 24');
  const allowPartial = input.allowPartial === undefined ? false : input.allowPartial;
  if (typeof allowPartial !== 'boolean') throw new LobbyError(400, 'Invalid allowPartial flag');
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  return {
    counterpartyId: input.counterpartyId,
    direction: input.direction,
    site,
    minGrade: input.minGrade,
    allowDegraded,
    quantityPerDelivery: input.quantityPerDelivery,
    unitPrice: input.unitPrice,
    intervalHours,
    graceHours,
    totalDeliveries: input.totalDeliveries,
    allowPartial,
    idempotencyKey
  };
}

function obligationEscrow({ quantity, unitPrice, freightPerUnit }) {
  if (!isInt(quantity, 1, 100) || !isInt(unitPrice, 1, 100000) || !isInt(freightPerUnit, 1, 100000)) {
    throw new LobbyError(400, 'Invalid obligation escrow parameters');
  }
  const feePerUnit = maxDirectFeePerUnit(unitPrice);
  const escrowRequired = quantity * (unitPrice + freightPerUnit + feePerUnit);
  return { feePerUnit, escrowRequired };
}

function stageFundObligation({ buyer, amount, makePark = createPark }) {
  if (!buyer || !Number.isSafeInteger(amount) || amount < 1) {
    throw new LobbyError(400, 'Invalid obligation funding request');
  }
  const staged = makePark({ save: buyer.checkpoint() });
  const res = reserveEscrowAmount(staged, amount);
  if (!res.ok) throw new LobbyError(409, 'Insufficient funds to escrow supply obligation');
  return { buyer: staged };
}

function stageDeliverObligation({ seller, buyer, obligation, spec, sampleIds, allowPartial = false, makePark = createPark }) {
  if (!seller || !buyer || !obligation || !spec) throw new LobbyError(400, 'Invalid delivery request');
  if (seller === buyer) throw new LobbyError(409, 'Seller and buyer must differ');
  validateUniquePositiveIds(sampleIds, 'sampleIds');

  const remaining = (obligation.quantity ?? 0) - (obligation.delivered_quantity ?? 0);
  if (remaining < 1 || sampleIds.length > remaining) {
    throw new LobbyError(409, 'Sample count exceeds remaining obligation quantity');
  }
  if (!allowPartial && sampleIds.length !== remaining) {
    throw new LobbyError(409, 'Partial delivery is not allowed for this supply agreement');
  }

  const a = makePark({ save: seller.checkpoint() });
  const b = makePark({ save: buyer.checkpoint() });
  const samples = [];

  for (const sid of sampleIds) {
    const rel = a.releaseAmber(sid, obligation.unit_price);
    if (!rel.ok) throw new LobbyError(409, rel.msg);
    if (!sampleMatchesSpec(rel.sample, spec)) {
      throw new LobbyError(409, 'Amber sample does not match supply agreement specification');
    }
    samples.push(rel.sample);
  }

  const qty = sampleIds.length;
  const subtotal = qty * obligation.unit_price;
  const freightTotal = qty * obligation.freight_per_unit;
  const commercialFee = directFee(subtotal);
  const feeUnit = Number.isSafeInteger(obligation.fee_per_unit)
    ? obligation.fee_per_unit
    : maxDirectFeePerUnit(obligation.unit_price);
  const releasedEscrow = qty * (obligation.unit_price + obligation.freight_per_unit + feeUnit);
  const buyerRefund = releasedEscrow - (subtotal + freightTotal + commercialFee);

  if (buyerRefund < 0) throw new LobbyError(500, 'Obligation escrow underflow');
  if (buyerRefund > 0) {
    const credit = creditEscrowAmount(b, buyerRefund);
    if (!credit.ok) throw new LobbyError(409, credit.msg);
  }

  return { seller: a, buyer: b, samples, subtotal, freightTotal, commercialFee, buyerRefund };
}

function emptyRoleStats() {
  return {
    completedObligations: 0,
    lateDeliveries: 0,
    completedTradeValue: 0,
    resolvedCount: 0,
    successfulCount: 0,
    reliability: 0.5
  };
}

function finalizeRole(s, n) {
  return {
    resolvedCount: n,
    successfulCount: s,
    reliability: Number(((s + 1) / (n + 2)).toFixed(4))
  };
}

function computeReputation(obligations = [], fills = [], memberIds) {
  const ids = new Set(memberIds || []);
  if (!memberIds) {
    for (const ob of obligations) {
      if (ob.seller_id) ids.add(ob.seller_id);
      if (ob.buyer_id) ids.add(ob.buyer_id);
    }
    for (const f of fills) {
      if (f.seller_id) ids.add(f.seller_id);
      if (f.buyer_id) ids.add(f.buyer_id);
    }
  }

  const map = new Map();
  const ensure = id => {
    if (!map.has(id)) {
      map.set(id, {
        supplier: { ...emptyRoleStats(), supplierDefaults: 0 },
        buyer: { ...emptyRoleStats(), buyerDefaults: 0 }
      });
    }
    return map.get(id);
  };
  for (const id of ids) ensure(id);

  // Track obligation IDs already represented in fills so trade value is never double-counted.
  const fillObligationIds = new Set();
  for (const f of fills) {
    if (f.obligation_id) fillObligationIds.add(f.obligation_id);
    const val = f.subtotal ?? f.amount ?? ((f.quantity ?? 1) * (f.unit_price ?? f.price ?? 0));
    if (Number.isFinite(val) && val > 0) {
      if (f.seller_id && (!memberIds || ids.has(f.seller_id))) {
        ensure(f.seller_id).supplier.completedTradeValue += val;
      }
      if (f.buyer_id && (!memberIds || ids.has(f.buyer_id))) {
        ensure(f.buyer_id).buyer.completedTradeValue += val;
      }
    }
  }

  for (const ob of obligations) {
    const sellerRep = ob.seller_id && (!memberIds || ids.has(ob.seller_id)) ? ensure(ob.seller_id).supplier : null;
    const buyerRep = ob.buyer_id && (!memberIds || ids.has(ob.buyer_id)) ? ensure(ob.buyer_id).buyer : null;

    if (FULFILLED_STATUSES.has(ob.status)) {
      if (sellerRep) {
        sellerRep.completedObligations++;
        // Only seller submission after due_at counts as late; freight transit time is never penalized.
        const deliveredTs = ob.fulfilled_at ? Date.parse(ob.fulfilled_at) : (ob.delivered_at ? Date.parse(ob.delivered_at) : NaN);
        const dueTs = ob.due_at ? Date.parse(ob.due_at) : NaN;
        if (ob.late === true || (Number.isFinite(deliveredTs) && Number.isFinite(dueTs) && deliveredTs > dueTs)) {
          sellerRep.lateDeliveries++;
        }
      }
      if (buyerRep) buyerRep.completedObligations++;

      if (!ob.id || !fillObligationIds.has(ob.id)) {
        const qty = ob.delivered_quantity ?? ob.quantity ?? 0;
        const val = ob.subtotal ?? (qty * (ob.unit_price ?? 0));
        if (Number.isFinite(val) && val > 0) {
          if (sellerRep) sellerRep.completedTradeValue += val;
          if (buyerRep) buyerRep.completedTradeValue += val;
        }
      }
    } else if (SELLER_DEFAULT_STATUSES.has(ob.status) || (ob.status === 'defaulted' && (ob.defaulted_by === 'seller' || ob.default_party === 'seller'))) {
      if (sellerRep) sellerRep.supplierDefaults++;
    } else if (BUYER_DEFAULT_STATUSES.has(ob.status) || (ob.status === 'defaulted' && (ob.defaulted_by === 'buyer' || ob.default_party === 'buyer'))) {
      if (buyerRep) buyerRep.buyerDefaults++;
    }
  }

  for (const [id, entry] of map) {
    const sn = entry.supplier.completedObligations + entry.supplier.supplierDefaults;
    const ss = entry.supplier.completedObligations;
    const bn = entry.buyer.completedObligations + entry.buyer.buyerDefaults;
    const bs = entry.buyer.completedObligations;

    const supplier = { ...entry.supplier, ...finalizeRole(ss, sn) };
    const buyer = { ...entry.buyer, ...finalizeRole(bs, bn) };
    map.set(id, {
      supplier,
      buyer,
      completedObligations: supplier.completedObligations + buyer.completedObligations,
      supplierDefaults: supplier.supplierDefaults,
      buyerDefaults: buyer.buyerDefaults,
      lateDeliveries: supplier.lateDeliveries,
      completedTradeValue: supplier.completedTradeValue + buyer.completedTradeValue
    });
  }

  return map;
}

module.exports = {
  directFee,
  maxDirectFeePerUnit,
  validateAgreementTerms,
  obligationEscrow,
  stageFundObligation,
  stageDeliverObligation,
  computeReputation
};
