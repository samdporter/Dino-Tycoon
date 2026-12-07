const { LobbyError } = require('./lobby.cjs');
const { isInt } = require('./exchange.cjs');
const { location, distance, freightQuote } = require('./geography.cjs');

const ASSET_KINDS = ['amber', 'egg', 'dinosaur', 'commodity'];
const SPEED_TIERS = ['standard', 'express'];

function validateServiceTerms(input, industryView) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new LobbyError(400, 'Invalid freight service terms');
  }
  if (typeof input.assetKind !== 'string' || !ASSET_KINDS.includes(input.assetKind)) {
    throw new LobbyError(400, 'Invalid freight asset kind');
  }
  if (typeof input.speedTier !== 'string' || !SPEED_TIERS.includes(input.speedTier)) {
    throw new LobbyError(400, 'Invalid freight speed tier');
  }
  if (!isInt(input.baseCharge, 1, 5000)) {
    throw new LobbyError(400, 'Base charge must be between 1 and 5000');
  }
  if (!isInt(input.ratePer100Km, 0, 2000)) {
    throw new LobbyError(400, 'Rate per 100km must be between 0 and 2000');
  }
  if (typeof input.active !== 'boolean') {
    throw new LobbyError(400, 'Active flag must be a boolean');
  }

  if (input.active) {
    if (!(industryView?.capacity > 0)) {
      throw new LobbyError(409, 'A connected freight depot and vehicle are required to activate freight service');
    }
    if (input.assetKind === 'egg' && !industryView?.canCarryEgg) {
      throw new LobbyError(409, 'A connected, powered cold-chain warehouse is required for egg freight');
    }
    if (input.assetKind === 'dinosaur' && !industryView?.canCarryDinosaur) {
      throw new LobbyError(409, 'A connected livestock terminal is required for dinosaur freight');
    }
  }

  return {
    assetKind: input.assetKind,
    speedTier: input.speedTier,
    baseCharge: input.baseCharge,
    ratePer100Km: input.ratePer100Km,
    active: input.active
  };
}

function quoteService(service, km) {
  if (!service || !Number.isFinite(km) || km < 0) {
    throw new LobbyError(400, 'Invalid freight quote request');
  }
  const baseCharge = service.base_charge ?? service.baseCharge;
  const ratePer100Km = service.rate_per_100km ?? service.ratePer100Km;
  const speedTier = service.speed_tier ?? service.speedTier;
  if (!Number.isSafeInteger(baseCharge) || !Number.isSafeInteger(ratePer100Km) || !SPEED_TIERS.includes(speedTier)) {
    throw new LobbyError(400, 'Invalid freight service terms');
  }
  const quotedFee = baseCharge + Math.ceil((ratePer100Km * km) / 100);
  const deliveryMinutes = speedTier === 'express' ? (1 + Math.ceil(km / 180)) : (2 + Math.ceil(km / 100));
  return { quotedFee, deliveryMinutes };
}

function independentOperatingCost(assetKind, km, speedTier = 'standard') {
  if (!ASSET_KINDS.includes(assetKind) || !SPEED_TIERS.includes(speedTier) || !Number.isFinite(km) || km < 0) {
    throw new LobbyError(400, 'Invalid operating cost parameters');
  }
  const baseByKind = { amber: 6, commodity: 8, egg: 14, dinosaur: 24 };
  const distRate = assetKind === 'dinosaur' ? 4 : assetKind === 'egg' ? 3 : 2;
  const raw = baseByKind[assetKind] + Math.ceil(km / 80) * distRate;
  const expressSurcharge = speedTier === 'express' ? Math.ceil(raw * 0.4) : 0;
  return raw + expressSurcharge;
}

const FAILED_STATUSES = new Set(['failed', 'cancelled', 'defaulted']);
const DELIVERED_STATUSES = new Set(['paid', 'arrived', 'delivered', 'collected', 'completed']);

function carrierReliability(shipments = [], carrierId, now = Date.now()) {
  if (!carrierId) return 0.5;
  let s = 0;
  let n = 0;
  for (const sh of shipments || []) {
    const cid = sh.carrier_id ?? sh.carrierId;
    if (cid !== carrierId) continue;
    const isFailed = Boolean(sh.failed || sh.carrier_failed_at || FAILED_STATUSES.has(sh.status));
    if (isFailed) {
      n++;
      continue;
    }
    const arrivesMs = sh.arrives_at ? Date.parse(sh.arrives_at) : NaN;
    const arrived = sh.arrived === true || (Number.isFinite(arrivesMs) && arrivesMs <= now);
    const isSuccess = Boolean(
      sh.carrier_paid_at || sh.carrierPaidAt ||
      sh.collected_at || sh.collectedAt ||
      DELIVERED_STATUSES.has(sh.status) ||
      arrived
    );
    if (isSuccess) {
      s++;
      n++;
    }
  }
  return Number(((s + 1) / (n + 2)).toFixed(4));
}

function npcFallbackFee(worldId, fromMemberId, toMemberId, assetKind, km, hasExplicitKm = false) {
  if (hasExplicitKm) {
    if (assetKind === 'amber') return 15 + Math.ceil(km / 20);
    if (assetKind === 'commodity') return 25 + Math.ceil(km / 15);
    if (assetKind === 'egg') return 30 + Math.ceil(km / 12);
    if (assetKind === 'dinosaur') return 55 + Math.ceil(km / 8);
  }
  if (fromMemberId === toMemberId) return 0;
  const q = freightQuote(worldId, fromMemberId, toMemberId, assetKind);
  if (q) return q.fee;
  return 25 + Math.ceil(km / 15);
}

function mapLookup(collection, key) {
  if (!collection) return undefined;
  return collection instanceof Map ? collection.get(key) : collection[key];
}

function compareCarrierQuotes({
  services = [],
  shipments = [],
  parks = new Map(),
  worldId,
  fromMemberId,
  toMemberId,
  assetKind,
  km,
  industryById,
  activeCountsById,
  now = Date.now()
} = {}) {
  if (!ASSET_KINDS.includes(assetKind)) {
    throw new LobbyError(400, 'Invalid freight asset kind');
  }
  const hasExplicitKm = Number.isFinite(km) && km > 0;
  const effectiveKm = hasExplicitKm
    ? km
    : (fromMemberId === toMemberId
        ? 0
        : distance(location(worldId, fromMemberId), location(worldId, toMemberId)));

  const nameOf = id => mapLookup(parks, id)?.name || 'Former member';
  const quotes = [];

  for (const service of services || []) {
    if (service.active === false) continue;
    const kind = service.asset_kind ?? service.assetKind;
    if (kind !== assetKind) continue;
    const carrierId = service.carrier_id ?? service.carrierId;
    if (!carrierId || carrierId === fromMemberId || carrierId === toMemberId) continue;

    let availableVehicles = null;
    if (industryById) {
      const ind = mapLookup(industryById, carrierId);
      if (!ind || !(ind.capacity > 0)) continue;
      if (assetKind === 'egg' && !ind.canCarryEgg) continue;
      if (assetKind === 'dinosaur' && !ind.canCarryDinosaur) continue;
      const active = mapLookup(activeCountsById, carrierId) ?? 0;
      availableVehicles = Math.max(0, ind.capacity - active);
      if (availableVehicles <= 0) continue;
    }

    const q = quoteService(service, effectiveKm);
    const speedTier = service.speed_tier ?? service.speedTier;
    quotes.push({
      serviceId: service.id ?? null,
      carrierId,
      carrierName: nameOf(carrierId),
      price: q.quotedFee,
      deliveryMinutes: q.deliveryMinutes,
      speedTier,
      availableVehicles,
      reliability: carrierReliability(shipments, carrierId, now),
      operatingCost: independentOperatingCost(assetKind, effectiveKm, speedTier)
    });
  }

  quotes.sort((a, b) => a.price - b.price || a.deliveryMinutes - b.deliveryMinutes || b.reliability - a.reliability);

  const npcFallback = {
    carrierId: null,
    carrierName: 'NPC Freight',
    isNpc: true,
    price: npcFallbackFee(worldId, fromMemberId, toMemberId, assetKind, effectiveKm, hasExplicitKm),
    deliveryMinutes: 2 + Math.ceil(effectiveKm / 100),
    speedTier: 'standard',
    availableVehicles: null,
    reliability: null,
    operatingCost: null
  };

  return { km: effectiveKm, assetKind, quotes, npcFallback };
}

module.exports = {
  ASSET_KINDS,
  SPEED_TIERS,
  validateServiceTerms,
  quoteService,
  independentOperatingCost,
  carrierReliability,
  compareCarrierQuotes
};
