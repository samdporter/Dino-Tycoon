const GRADE_MULTIPLIER = Object.freeze({ 1: 1, 2: 2.2, 3: 4.5 });
const SAMPLE_LIMIT = 2;
const RECEIPT_LIMIT = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function cycleAt(now) {
  const startsAtMs = Math.floor(now / DAY_MS) * DAY_MS;
  return {
    dayKey: new Date(startsAtMs).toISOString().slice(0, 10),
    startsAt: new Date(startsAtMs).toISOString(),
    expiresAt: new Date(startsAtMs + DAY_MS).toISOString()
  };
}

function payout(sample, sites, multiplier) {
  const site = sites.find(entry => entry.id === sample.site);
  const grade = GRADE_MULTIPLIER[sample.grade];
  if (!site || !Number.isFinite(site.basePrice) || !grade || sample.degraded) return null;
  return Math.min(1600, Math.round(site.basePrice * grade * multiplier));
}

function buildBoard({ state, samples, sites, now, lockedIds = [] }) {
  const cycle = cycleAt(now);
  const prior = state && state.dayKey === cycle.dayKey ? state : null;
  const samplesSold = prior?.samplesSold || 0;
  const locked = new Set(lockedIds.map(Number));
  const inventory = samples.map(sample => ({
    id: sample.id, site: sample.site, grade: sample.grade, day: sample.day,
    degraded: Boolean(sample.degraded), reserved: locked.has(Number(sample.id)),
    ...(locked.has(Number(sample.id)) ? { reason: 'Reserved by another Live trade or contract' } : {})
  }));
  const eligible = inventory.filter(sample => !sample.reserved && !sample.degraded && GRADE_MULTIPLIER[sample.grade]);
  const quickQuotes = eligible.map(sample => ({
    sampleId: sample.id, site: sample.site, grade: sample.grade,
    payout: payout(sample, sites, 0.9)
  })).filter(quote => quote.payout !== null);
  const bySite = new Map();
  for (const sample of eligible) {
    if (!bySite.has(sample.site)) bySite.set(sample.site, []);
    bySite.get(sample.site).push(sample);
  }
  const pairSites = new Set([...bySite].filter(([, group]) =>
    group.length >= 2 && group.some(sample => sample.grade >= 2)).map(([site]) => site));
  const pairCandidates = eligible.filter(sample => pairSites.has(sample.site));
  const pairQuotes = pairCandidates.map(sample => ({
    sampleId: sample.id, site: sample.site, grade: sample.grade,
    payout: payout(sample, sites, 1.15)
  })).filter(quote => quote.payout !== null);
  const pairCanFill = pairSites.size > 0;
  const remaining = Math.max(0, SAMPLE_LIMIT - samplesSold);
  const quickId = `${cycle.dayKey}:quick`;
  const pairId = `${cycle.dayKey}:matched-pair`;
  const receipts = Array.isArray(state?.receipts) ? state.receipts.slice(-RECEIPT_LIMIT) : [];
  return {
    serverNow: new Date(now).toISOString(),
    cycle: { startsAt: cycle.startsAt, expiresAt: cycle.expiresAt, sampleLimit: SAMPLE_LIMIT, samplesSold },
    offers: [
      {
        id: quickId, slot: 'quick', title: 'Quick museum pickup', buyer: 'Live Museum Service',
        description: 'One fresh Grade 1+ sample. Immediate payment at 90% of the posted reference value.',
        requiredSamples: 1, minimumGrade: 1, allowDegraded: false, sameSite: false,
        remaining: Math.min(remaining, 1), available: remaining >= 1 && quickQuotes.length > 0,
        eligibleSampleIds: quickQuotes.map(quote => quote.sampleId), quotes: quickQuotes
      },
      {
        id: pairId, slot: 'pair', title: 'Matched-site research order', buyer: 'Live Museum Service',
        description: 'Two fresh samples from the same site, including one Grade 2+. Immediate payment at 115% of reference, capped at £1,600 per sample.',
        requiredSamples: 2, minimumGrade: 1, requiresGrade2: true, allowDegraded: false, sameSite: true,
        remaining: Math.min(remaining, 2), available: remaining >= 2 && pairCanFill,
        eligibleSampleIds: pairCanFill ? pairQuotes.map(quote => quote.sampleId) : [], quotes: pairCanFill ? pairQuotes : []
      }
    ],
    inventory,
    receipts
  };
}

function validateSelection(board, offerId, sampleIds) {
  if (!Array.isArray(sampleIds) || sampleIds.some(id => !Number.isSafeInteger(id) || id < 1) ||
      new Set(sampleIds).size !== sampleIds.length) return null;
  const offer = board.offers.find(entry => entry.id === offerId);
  if (!offer || !offer.available || sampleIds.length !== offer.requiredSamples ||
      sampleIds.some(id => !offer.eligibleSampleIds.includes(id))) return null;
  if (offer.slot === 'pair') {
    const selected = sampleIds.map(id => offer.quotes.find(quote => quote.sampleId === id));
    if (selected[0].site !== selected[1].site || !selected.some(sample => sample.grade >= 2)) return null;
  }
  return sampleIds.map(id => {
    const quote = offer.quotes.find(entry => entry.sampleId === id);
    return { id, site: quote.site, grade: quote.grade, payout: quote.payout };
  });
}

module.exports = { SAMPLE_LIMIT, RECEIPT_LIMIT, cycleAt, payout, buildBoard, validateSelection };
