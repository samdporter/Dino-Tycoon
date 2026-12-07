const { LobbyError } = require('./lobby.cjs');
const { createPark } = require('./park.cjs');
const { DIG_SITES, freightQuote } = require('./geography.cjs');

const VALID_SITES = new Set(DIG_SITES.map(s => s.id));
const MAX_SIM_TRANSFER = 1000000;
const DAY_MS = 24 * 60 * 60 * 1000;

const isInt = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

function validateSite(site) {
  if (site === undefined || site === null || site === '') return null;
  if (typeof site === 'string' && VALID_SITES.has(site)) return site;
  throw new LobbyError(400, 'Invalid dig site');
}

function validateIdempotencyKey(key) {
  if (key === undefined || key === null) return null;
  if (typeof key !== 'string' || key.trim().length === 0 || key.length > 80) {
    throw new LobbyError(400, 'Invalid idempotency key');
  }
  return key;
}

function validateUniquePositiveIds(ids, label = 'sampleIds') {
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) {
    throw new LobbyError(400, `Invalid ${label}`);
  }
  if (new Set(ids).size !== ids.length) {
    throw new LobbyError(400, `Duplicate entries in ${label}`);
  }
  return ids;
}

/**
 * Chunk escrow operations to stay within Z.LiveTransfer's 1,000,000 per-call limit
 * while keeping single-call behaviour for standard amounts.
 */
function reserveEscrowAmount(park, amount) {
  let remaining = amount;
  while (remaining > 0) {
    const chunk = Math.min(remaining, MAX_SIM_TRANSFER);
    const result = park.reserveEscrow(chunk);
    if (!result.ok) return result;
    remaining -= chunk;
  }
  return { ok: true, spent: amount };
}

function creditEscrowAmount(park, amount) {
  let remaining = amount;
  while (remaining > 0) {
    const chunk = Math.min(remaining, MAX_SIM_TRANSFER);
    const result = park.creditEscrow(chunk);
    if (!result.ok) return result;
    remaining -= chunk;
  }
  return { ok: true, spent: 0 };
}

/** 2% commercial fee, half-up in integer currency units. */
function exchangeFee(subtotal) {
  return Math.floor((subtotal * 2 + 50) / 100);
}

/** Ceiling 2% fee per unit so partial fills never underflow escrowed funds. */
function maxFeePerUnit(maxUnitPrice) {
  return Math.floor((maxUnitPrice * 2 + 99) / 100);
}

function escrowPerUnit(maxUnitPrice, maxFreightPerUnit) {
  return maxUnitPrice + maxFreightPerUnit + maxFeePerUnit(maxUnitPrice);
}

function orderEscrow(quantity, maxUnitPrice, maxFreightPerUnit) {
  return quantity * escrowPerUnit(maxUnitPrice, maxFreightPerUnit);
}

function validateOrderTerms(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new LobbyError(400, 'Invalid purchase order terms');
  }
  const site = validateSite(input.site);
  if (!isInt(input.minGrade, 1, 3)) throw new LobbyError(400, 'Minimum grade must be 1, 2, or 3');
  const allowDegraded = input.allowDegraded === undefined ? false : input.allowDegraded;
  if (typeof allowDegraded !== 'boolean') throw new LobbyError(400, 'Invalid degraded sample flag');
  if (!isInt(input.quantity, 1, 20)) throw new LobbyError(400, 'Quantity must be between 1 and 20');
  if (!isInt(input.maxUnitPrice, 1, 100000)) throw new LobbyError(400, 'Max unit price must be between 1 and 100000');
  if (!isInt(input.maxFreightPerUnit, 1, 100000)) throw new LobbyError(400, 'Max freight per unit must be between 1 and 100000');
  const expiresHours = input.expiresHours === undefined ? 48 : input.expiresHours;
  if (!isInt(expiresHours, 1, 168)) throw new LobbyError(400, 'Expiry must be between 1 and 168 hours');
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);

  const feePerUnit = maxFeePerUnit(input.maxUnitPrice);
  const unitEscrow = escrowPerUnit(input.maxUnitPrice, input.maxFreightPerUnit);
  const escrowTotal = input.quantity * unitEscrow;

  return {
    site,
    minGrade: input.minGrade,
    allowDegraded,
    quantity: input.quantity,
    maxUnitPrice: input.maxUnitPrice,
    maxFreightPerUnit: input.maxFreightPerUnit,
    expiresHours,
    idempotencyKey,
    maxFeePerUnit: feePerUnit,
    escrowPerUnit: unitEscrow,
    escrowTotal
  };
}

function sampleMatchesSpec(sample, spec) {
  return Boolean(sample) &&
    (!spec.site || sample.site === spec.site) &&
    sample.grade >= spec.minGrade &&
    (spec.allowDegraded || !sample.degraded);
}

function stageCreateOrder({ buyer, terms, makePark = createPark }) {
  if (!buyer || !terms || !Number.isSafeInteger(terms.escrowTotal) || terms.escrowTotal < 1) {
    throw new LobbyError(400, 'Invalid purchase order');
  }
  const staged = makePark({ save: buyer.checkpoint() });
  const res = reserveEscrowAmount(staged, terms.escrowTotal);
  if (!res.ok) throw new LobbyError(409, 'Insufficient funds to escrow purchase order');
  return { buyer: staged };
}

function stageFillOrder({ seller, buyer, order, sampleIds, unitPrice, freightPerUnit, makePark = createPark }) {
  if (!seller || !buyer || !order) throw new LobbyError(400, 'Invalid fill request');
  if (seller === buyer) throw new LobbyError(409, 'Cannot fill your own purchase order');
  validateUniquePositiveIds(sampleIds, 'sampleIds');

  const remaining = (order.quantity ?? 0) - (order.filled_quantity ?? 0);
  if (remaining < 1 || sampleIds.length > remaining) {
    throw new LobbyError(409, 'Sample count exceeds remaining order quantity');
  }
  if (!isInt(unitPrice, 1, order.max_unit_price)) {
    throw new LobbyError(400, 'Unit price exceeds order maximum');
  }
  if (!isInt(freightPerUnit, 1, order.max_freight_per_unit)) {
    throw new LobbyError(400, 'Freight per unit exceeds order maximum');
  }

  const a = makePark({ save: seller.checkpoint() });
  const b = makePark({ save: buyer.checkpoint() });
  const spec = { site: order.site || null, minGrade: order.min_grade, allowDegraded: Boolean(order.allow_degraded) };
  const samples = [];

  for (const sid of sampleIds) {
    const release = a.releaseAmber(sid, unitPrice);
    if (!release.ok) throw new LobbyError(409, release.msg);
    if (!sampleMatchesSpec(release.sample, spec)) {
      throw new LobbyError(409, 'Amber sample does not match purchase order specification');
    }
    samples.push(release.sample);
  }

  const qty = sampleIds.length;
  const subtotal = qty * unitPrice;
  const freightTotal = qty * freightPerUnit;
  const commercialFee = exchangeFee(subtotal);
  const feeCapUnit = Number.isSafeInteger(order.max_fee_per_unit)
    ? order.max_fee_per_unit
    : maxFeePerUnit(order.max_unit_price);
  const releasedEscrow = qty * (order.max_unit_price + order.max_freight_per_unit + feeCapUnit);
  const buyerRefund = releasedEscrow - (subtotal + freightTotal + commercialFee);

  if (buyerRefund < 0) throw new LobbyError(500, 'Order escrow underflow');
  if (buyerRefund > 0) {
    const credit = creditEscrowAmount(b, buyerRefund);
    if (!credit.ok) throw new LobbyError(409, credit.msg);
  }

  return { seller: a, buyer: b, samples, subtotal, freightTotal, commercialFee, buyerRefund };
}

function stageCancelOrder({ buyer, order, makePark = createPark }) {
  if (!buyer || !order || !Number.isSafeInteger(order.escrow_remaining) || order.escrow_remaining < 0) {
    throw new LobbyError(400, 'Invalid purchase order cancellation');
  }
  const b = makePark({ save: buyer.checkpoint() });
  const refund = order.escrow_remaining;
  if (refund > 0) {
    const credit = creditEscrowAmount(b, refund);
    if (!credit.ok) throw new LobbyError(409, credit.msg);
  }
  return { buyer: b, refund };
}

function computeMarketStats(bids, asks, fills, now) {
  const activeBids = bids.filter(b => !b.expired);
  const bestBid = activeBids.length ? Math.max(...activeBids.map(b => b.maxUnitPrice)) : null;
  const bestAsk = asks.length ? Math.min(...asks.map(a => a.price)) : null;
  const spreadPct = bestBid !== null && bestAsk !== null
    ? Number((((bestAsk - bestBid) / bestAsk) * 100).toFixed(2))
    : null;

  if (!fills.length) {
    return {
      bestBid,
      bestAsk,
      spreadPct,
      recentVolume: 0,
      sampleSize: 0,
      medianPrice: null,
      vwapPrice: null,
      lastTradeAt: null,
      stale: true
    };
  }

  let recentVolume = 0;
  let totalValue = 0;
  let maxTs = null;
  const prices = [];

  for (const f of fills) {
    const qty = Number.isSafeInteger(f.quantity) && f.quantity > 0 ? f.quantity : 1;
    const price = f.unit_price ?? f.unitPrice ?? f.price;
    if (Number.isFinite(price)) {
      prices.push(price);
      recentVolume += qty;
      totalValue += qty * price;
    }
    const rawTs = f.created_at ?? f.filled_at ?? f.at;
    const ts = typeof rawTs === 'number' ? rawTs : (rawTs ? Date.parse(rawTs) : NaN);
    if (Number.isFinite(ts) && (maxTs === null || ts > maxTs)) maxTs = ts;
  }

  prices.sort((x, y) => x - y);
  const mid = Math.floor(prices.length / 2);
  const medianPrice = prices.length === 0
    ? null
    : prices.length % 2 === 1
      ? prices[mid]
      : Math.round((prices[mid - 1] + prices[mid]) / 2);
  const vwapPrice = recentVolume > 0 ? Math.round(totalValue / recentVolume) : null;
  const lastTradeAt = maxTs !== null ? new Date(maxTs).toISOString() : null;
  const stale = maxTs === null || (now - maxTs) > DAY_MS;

  return {
    bestBid,
    bestAsk,
    spreadPct,
    recentVolume,
    sampleSize: fills.length,
    medianPrice,
    vwapPrice,
    lastTradeAt,
    stale
  };
}

function orderBookView({ orders = [], sellOffers = [], fills = [], parks = new Map(), actor = null, worldId = null, now = Date.now() } = {}) {
  const nameOf = id => (parks instanceof Map ? parks.get(id)?.name : parks?.[id]?.name) || 'Former member';
  const bids = [];

  for (const o of orders) {
    const remaining = (o.quantity ?? 0) - (o.filled_quantity ?? 0);
    if (remaining <= 0) continue;
    if (o.status && !['open', 'partial', 'partially_filled'].includes(o.status)) continue;
    const expiresMs = o.expires_at ? Date.parse(o.expires_at) : null;
    const active = expiresMs === null || (Number.isFinite(expiresMs) && expiresMs > now);
    const freightEstimate = actor && worldId && o.buyer_id && o.buyer_id !== actor
      ? freightQuote(worldId, actor, o.buyer_id, 'amber')
      : null;
    const canFill = active && o.buyer_id !== actor && Boolean(freightEstimate && freightEstimate.fee <= o.max_freight_per_unit);

    bids.push({
      id: o.id,
      buyer: nameOf(o.buyer_id),
      mine: o.buyer_id === actor,
      site: o.site || null,
      minGrade: o.min_grade,
      allowDegraded: Boolean(o.allow_degraded),
      quantity: o.quantity,
      filledQuantity: o.filled_quantity || 0,
      remainingQuantity: remaining,
      maxUnitPrice: o.max_unit_price,
      maxFreightPerUnit: o.max_freight_per_unit,
      expiresAt: o.expires_at || null,
      createdAt: o.created_at || null,
      freightEstimate,
      canFill,
      expired: !active
    });
  }
  bids.sort((a, b) => Number(a.expired) - Number(b.expired) || b.maxUnitPrice - a.maxUnitPrice);

  const asks = [];
  for (const o of sellOffers) {
    if (o.asset_kind && o.asset_kind !== 'amber') continue;
    const site = o.asset_metadata?.site ?? o.site ?? null;
    const freightEstimate = actor && worldId && o.seller_id && o.seller_id !== actor
      ? freightQuote(worldId, o.seller_id, actor, 'amber')
      : null;
    asks.push({
      id: o.id,
      seller: nameOf(o.seller_id),
      mine: o.seller_id === actor,
      price: o.price,
      site,
      grade: o.asset_metadata?.grade ?? o.grade ?? null,
      day: o.asset_metadata?.day ?? o.day ?? null,
      degraded: Boolean(o.asset_metadata?.degraded ?? o.degraded),
      freightEstimate
    });
  }
  asks.sort((a, b) => a.price - b.price);

  const siteKeys = new Set(['any', ...VALID_SITES]);
  for (const b of bids) siteKeys.add(b.site || 'any');
  for (const a of asks) siteKeys.add(a.site || 'any');
  for (const f of fills) siteKeys.add(f.site ?? f.sample?.site ?? 'any');

  const bySite = {};
  for (const key of siteKeys) {
    const siteBids = bids.filter(b => (b.site || 'any') === key);
    const siteAsks = asks.filter(a => (a.site || 'any') === key);
    const siteFills = fills.filter(f => (f.site ?? f.sample?.site ?? 'any') === key);
    bySite[key] = computeMarketStats(siteBids, siteAsks, siteFills, now);
  }

  const recentFills = fills
    .filter(f => f && (f.id || f.shipment_ids || f.shipmentIds || f.buyer_id || f.seller_id))
    .slice(0, 20)
    .map(f => ({
      id: f.id || null,
      orderId: f.order_id || f.orderId || null,
      buyer: f.buyer_id ? nameOf(f.buyer_id) : (f.buyer || 'Market'),
      seller: f.seller_id ? nameOf(f.seller_id) : (f.seller || 'Market'),
      mine: Boolean(actor && (f.buyer_id === actor || f.seller_id === actor)),
      role: actor && f.buyer_id === actor ? 'buyer' : actor && f.seller_id === actor ? 'seller' : 'market',
      site: f.site ?? f.sample?.site ?? f.sample_metadata?.[0]?.site ?? null,
      quantity: f.quantity ?? 1,
      unitPrice: f.unit_price ?? f.unitPrice ?? f.price ?? 0,
      subtotal: f.subtotal ?? ((f.quantity ?? 1) * (f.unit_price ?? f.unitPrice ?? f.price ?? 0)),
      freightFee: f.freight_fee ?? f.freightFee ?? 0,
      commercialFee: f.commercial_fee ?? f.commercialFee ?? 0,
      shipmentIds: Array.isArray(f.shipment_ids) ? f.shipment_ids : (Array.isArray(f.shipmentIds) ? f.shipmentIds : []),
      createdAt: f.created_at ?? f.createdAt ?? null
    }));

  return {
    bids,
    asks,
    recentFills,
    overall: computeMarketStats(bids, asks, fills, now),
    bySite
  };
}

module.exports = {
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
  orderBookView,
  reserveEscrowAmount,
  creditEscrowAmount,
  validateSite,
  validateIdempotencyKey,
  validateUniquePositiveIds,
  isInt
};
