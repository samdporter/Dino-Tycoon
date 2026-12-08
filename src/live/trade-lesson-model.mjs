import { eligibleSamples, previewProcurementFill } from './procurement-ui.mjs';

const arr = value => Array.isArray(value) ? value : [];
const idKey = id => String(id);
const finite = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const inventoryOf = (snapshot, board) => Array.isArray(board?.inventory)
  ? board.inventory
  : arr(snapshot?.ownPark?.s?.research?.samples);

function procurementOffers(board, inventory) {
  const offers = arr(board?.offers).filter(o => o && typeof o === 'object');
  const bestFor = (slot, excluded = new Set()) => {
    let best = null;
    for (const offer of offers.filter(o => o.slot === slot)) {
      const candidates = eligibleSamples(offer, inventory)
        .filter(s => s && s.id != null && !s.reserved && !s.degraded)
        .filter(s => !excluded.has(idKey(s.id)))
        .filter(s => Number(s.grade) >= Number(offer.minimumGrade ?? 1));
      const picks = [];
      if (slot === 'quick') {
        for (const s of candidates) {
          const preview = previewProcurementFill(offer, [s.id], inventory);
          if (preview.valid) picks.push({ ids: [s.id], payout: preview.total });
        }
      } else {
        for (let i = 0; i < candidates.length; i++) for (let j = i + 1; j < candidates.length; j++) {
          const ids = [candidates[i].id, candidates[j].id];
          const preview = previewProcurementFill(offer, ids, inventory);
          if (preview.valid) picks.push({ ids, payout: preview.total });
        }
      }
      for (const pick of picks) if (!best || pick.payout > best.payout) best = { offer, ...pick };
    }
    return best;
  };
  const pair = bestFor('pair');
  const pairIds = new Set((pair?.ids || []).map(idKey));
  const quick = bestFor('quick', pairIds) || (pair && bestFor('quick'));
  const out = [];
  for (const best of [quick, pair]) if (best) out.push({ offerId: best.offer.id, sampleIds: best.ids,
    payout: best.payout, title: best.offer.title || null, buyer: best.offer.buyer || null });
  return out;
}

function playerOrder(exchange) {
  const samples = arr(exchange?.mySamples);
  const boardReserved = new Set(arr(exchange?.boardInventory).filter(s => s?.reserved).map(s => idKey(s.id)));
  const bids = arr(exchange?.bids).filter(b => b && b.canFill === true && b.mine !== true && b.expired !== true &&
    Number(b.remainingQuantity) > 0 && typeof b.id === 'string' && b.id.length && b.buyer);
  const choices = [];
  for (const bid of bids) {
    for (const sample of samples) {
      if (!sample || sample.id == null || sample.reserved || sample.locked || sample.expired || boardReserved.has(idKey(sample.id)) || sample.degraded && !bid.allowDegraded) continue;
      if (bid.site && sample.site !== bid.site) continue;
      if (Number(sample.grade) < Number(bid.minGrade)) continue;
      const price = finite(bid.maxUnitPrice), freight = finite(bid.freightEstimate?.fee);
      if (price === null || price < 1 || freight === null || freight < 0) continue;
      choices.push({ orderId: bid.id, sampleId: sample.id, payout: price, buyer: bid.buyer,
        freight, _freightKm: finite(bid.freightEstimate?.km), _id: idKey(sample.id) });
    }
  }
  choices.sort((a,b) => b.payout-a.payout || a.freight-b.freight || a.orderId.localeCompare(b.orderId) || a._id.localeCompare(b._id));
  if (!choices.length) return null;
  const { _freightKm, _id, ...best } = choices[0];
  if (_freightKm !== null) best.freightKm = _freightKm;
  return best;
}

function sellerReceipt(board, exchange) {
  const museum = arr(board?.receipts).map(r => r && ({ payout: finite(r.payout), count: arr(r.sampleIds || r.samples).length,
    buyer: 'Live Museum Service', source: 'museum', at: r.completedAt || r.at || null }))
    .filter(r => r && r.payout !== null && r.count > 0);
  const fills = arr(exchange?.recentFills).filter(f => f?.role === 'seller' || f?.sellerRole === 'seller')
    .map(f => ({ payout: finite(f.subtotal ?? (finite(f.unitPrice) != null ? finite(f.unitPrice) * Number(f.quantity || 1) : null)),
      count: finite(f.quantity), buyer: f.buyer || null, source: 'exchange', at: f.createdAt || null }))
    .filter(r => r && r.payout !== null && r.count !== null && r.count > 0);
  return [...museum, ...fills].sort((a,b) => Date.parse(b.at || 0) - Date.parse(a.at || 0))[0] || null;
}

function expeditionQuote(snapshot) {
  const sites = arr(snapshot?.research?.sites);
  const choices = [];
  for (const site of sites) {
    const q = site?.expedition;
    if (!site || site.unlocked === false || !q || q.locked === true || q.unlocked === false) continue;
    const cost = finite(q.cost);
    if (cost === null || cost < 0) continue;
    choices.push({ siteId: site.id, name: site.name || String(site.id || 'Dig site'), cost,
      cashCost: finite(q.cashCost), minDays: finite(q.minDays), maxDays: finite(q.maxDays),
      local: q.local === true, canStart: q.canStart !== false, reason: q.why || q.reason || null });
  }
  const usable = choices.filter(q => q.canStart);
  const pool = usable.length ? usable : choices;
  pool.sort((a,b) => Number(b.local)-Number(a.local) || a.cost-b.cost || String(a.siteId).localeCompare(String(b.siteId)));
  return pool[0] || null;
}

export function buildTradeLesson(snapshot, board, exchange) {
  const inventory = inventoryOf(snapshot, board);
  return {
    stock: inventory.filter(s => s && s.id != null).map(s => ({ ...s })),
    museum: procurementOffers(board, inventory),
    player: playerOrder({ ...exchange, boardInventory: inventory }),
    receipt: sellerReceipt(board, exchange),
    expedition: expeditionQuote(snapshot)
  };
}
