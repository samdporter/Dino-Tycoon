const FILL_EVENT_TYPES = new Set(['po_fill', 'proposal_fill', 'supply_fill']);
const RESOLVED_ORDER_STATUSES = new Set(['filled', 'cancelled', 'expired']);
const FULFILLED_OBLIGATION_STATUSES = new Set(['fulfilled', 'completed']);
const RESOLVED_OBLIGATION_STATUSES = new Set([
  'fulfilled', 'completed', 'defaulted_seller', 'defaulted_buyer',
  'supplier_default', 'buyer_default', 'defaulted'
]);

function fillValue(row) {
  return row.subtotal ?? row.amount ?? ((row.quantity ?? 1) * (row.unit_price ?? row.price ?? 0));
}

function summarizeEconomy({ events = [], orders = [], fills = [], agreements = [], obligations = [], proposals = [], parks = new Map() } = {}) {
  const nameOf = id => (parks instanceof Map ? parks.get(id)?.name : parks?.[id]?.name) || 'Former member';

  let playerToPlayerValue = 0;
  let hasFillEvents = false;
  let currencySinks = 0;
  let currencyFaucets = 0;
  const pairs = new Set();

  for (const e of events) {
    const type = e.event_type ?? e.type;
    const amount = Number.isFinite(e.amount) ? e.amount : 0;
    if (FILL_EVENT_TYPES.has(type)) {
      hasFillEvents = true;
      playerToPlayerValue += amount;
      const buyer = e.buyer_id ?? e.actor_id;
      const seller = e.seller_id ?? e.counterparty_id;
      if (buyer && seller && buyer !== seller) pairs.add(`${buyer}:${seller}`);
    }
    if (e.flow_type === 'sink') currencySinks += amount;
    else if (e.flow_type === 'faucet') currencyFaucets += amount;
  }

  let totalTradedVolume = 0;
  const sellerVolumes = new Map();

  for (const f of fills) {
    const val = fillValue(f);
    if (f.buyer_id && f.seller_id && f.buyer_id !== f.seller_id) {
      pairs.add(`${f.buyer_id}:${f.seller_id}`);
    }
    if (!hasFillEvents) {
      playerToPlayerValue += val;
      if (f.seller_id && val > 0) {
        totalTradedVolume += val;
        sellerVolumes.set(f.seller_id, (sellerVolumes.get(f.seller_id) || 0) + val);
      }
    }
  }

  if (hasFillEvents) {
    for (const e of events) {
      const type = e.event_type ?? e.type;
      const seller = e.seller_id ?? e.counterparty_id;
      const amount = Number.isFinite(e.amount) ? e.amount : 0;
      if (FILL_EVENT_TYPES.has(type) && seller && amount > 0) {
        totalTradedVolume += amount;
        sellerVolumes.set(seller, (sellerVolumes.get(seller) || 0) + amount);
      }
    }
  }

  let escrowLocked = 0;
  let filledOrders = 0;
  let resolvedOrders = 0;
  for (const o of orders) {
    if (!o.status || ['open', 'partial', 'partially_filled'].includes(o.status)) {
      escrowLocked += o.escrow_remaining ?? 0;
    }
    if (RESOLVED_ORDER_STATUSES.has(o.status)) {
      resolvedOrders++;
      if (o.status === 'filled') filledOrders++;
    }
  }

  for (const p of proposals) {
    if (!p.status || ['open', 'pending'].includes(p.status)) {
      escrowLocked += p.escrow_amount ?? 0;
    }
  }

  let fulfilledObligations = 0;
  let resolvedObligations = 0;
  for (const ob of obligations) {
    if (ob.status === 'funded') {
      escrowLocked += ob.escrow_funded ?? ob.escrow_remaining ?? ob.escrow_required ?? ob.escrow_amount ?? 0;
    }
    if (RESOLVED_OBLIGATION_STATUSES.has(ob.status)) {
      resolvedObligations++;
      if (FULFILLED_OBLIGATION_STATUSES.has(ob.status)) fulfilledObligations++;
    }
  }

  let supplierHHI = null;
  if (totalTradedVolume > 0) {
    let sumSq = 0;
    for (const vol of sellerVolumes.values()) {
      const share = vol / totalTradedVolume;
      sumSq += share * share;
    }
    supplierHHI = Number(sumSq.toFixed(4));
  }

  const recentActivity = actor => {
    const relevant = actor
      ? events.filter(e => e.actor_id === actor || e.counterparty_id === actor || e.buyer_id === actor || e.seller_id === actor)
      : [...events];
    return relevant
      .slice()
      .sort((a, b) => (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0))
      .slice(0, 50)
      .map(e => {
        const type = e.event_type ?? e.type ?? 'trade';
        const amount = Number.isFinite(e.amount) ? e.amount : 0;
        const otherId = actor
          ? (e.actor_id === actor ? e.counterparty_id : e.buyer_id === actor ? e.seller_id : e.seller_id === actor ? e.buyer_id : e.actor_id)
          : (e.counterparty_id ?? e.seller_id ?? null);
        const counterparty = otherId ? nameOf(otherId) : 'Market';
        const role = !actor ? 'observer'
          : e.buyer_id === actor ? 'buyer'
          : e.seller_id === actor ? 'seller'
          : e.actor_id === actor ? 'initiator'
          : 'counterparty';
        return {
          id: e.id ?? null,
          type,
          flowType: e.flow_type || null,
          amount,
          counterparty,
          role,
          summary: `${type.replace(/_/g, ' ')} · $${amount} · ${counterparty}`,
          createdAt: e.created_at || null
        };
      });
  };

  return {
    playerToPlayerValue,
    distinctCounterparties: pairs.size,
    currencySinks,
    currencyFaucets,
    escrowLocked,
    activeAgreements: agreements.filter(a => !a.status || a.status === 'active').length,
    orderFulfilmentRate: {
      rate: resolvedOrders > 0 ? Number((filledOrders / resolvedOrders).toFixed(4)) : null,
      filled: filledOrders,
      sampleSize: resolvedOrders
    },
    contractCompletionRate: {
      rate: resolvedObligations > 0 ? Number((fulfilledObligations / resolvedObligations).toFixed(4)) : null,
      fulfilled: fulfilledObligations,
      sampleSize: resolvedObligations
    },
    supplierHHI,
    recentActivity
  };
}

module.exports = { summarizeEconomy };
