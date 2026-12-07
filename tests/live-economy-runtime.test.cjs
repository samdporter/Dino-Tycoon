const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Readable, Writable } = require('node:stream');
const { createPark } = require('../server/live/park.cjs');
const { createRuntime } = require('../server/live/runtime.cjs');
const { createLobby } = require('../server/live/lobby.cjs');
const { createServer } = require('../server/live/http.cjs');
const { freightQuote } = require('../server/live/geography.cjs');
const { exchangeFee, maxFeePerUnit } = require('../server/live/exchange.cjs');
const { directFee } = require('../server/live/proposals.cjs');
const { maxDirectFeePerUnit } = require('../server/live/supply-agreements.cjs');

const WORLD_ID = '10000000-0000-4000-8000-000000000001';
const BUYER_ID = '20000000-0000-4000-8000-000000000001'; // Genetics Co
const SELLER_ID = '30000000-0000-4000-8000-000000000001'; // Excavation Co
const FREIGHT_ID = '40000000-0000-4000-8000-000000000001'; // Freight Co
const OUTSIDER_ID = '50000000-0000-4000-8000-000000000001';

function placeConnectedBuilding(park, objectType, isOnline) {
  for (let j = 48; j < 56; j++) {
    for (let i = 20; i < 36; i++) {
      for (const rotation of [0, 1, 2, 3]) {
        const r = park.command({ type: 'placeObject', object: objectType, i, j, rotation });
        if (r.ok) {
          if (isOnline(park.industry())) return park;
          park.command({ type: 'bulldoze', i, j });
        }
      }
    }
  }
  throw new Error(`Could not place connected ${objectType}`);
}

function buildConnectedPark(seed, { money = 5000, samples = [], depot = false, office = false } = {}) {
  const park = createPark({ seed });
  const cp = JSON.parse(park.checkpoint());
  cp.s.money = 50000;
  cp.s.research.samples = samples;
  let working = createPark({ save: JSON.stringify(cp) });
  if (depot) {
    working = placeConnectedBuilding(working, 'live_freight_depot', ind => ind.counts.depots.online > 0);
    const v = working.command({ type: 'buyFreightVehicle' });
    assert.equal(v.ok, true);
  }
  if (office) {
    working = placeConnectedBuilding(working, 'live_trade_office', ind => ind.canAdvertise);
    assert.equal(working.command({ type: 'advertiseIndustry', enabled: true }).ok, true);
  }
  const out = JSON.parse(working.checkpoint());
  out.s.money = money;
  return out;
}

/**
 * In-memory store faithfully mirroring SQL RPC contracts in 20261206223000_live_player_economy.sql.
 */
function createEconomyStore(members, initialNow = Date.parse('2026-12-06T12:00:00Z')) {
  let wallMs = initialNow;
  const row = {
    id: WORLD_ID,
    name: 'Economy World',
    revision: 0,
    ticks: 0,
    members: members.map(m => ({ id: m.id, name: m.name, checkpoint: structuredClone(m.checkpoint) }))
  };
  const purchaseOrders = [];
  const orderFills = [];
  const proposals = [];
  const supplyAgreements = [];
  const supplyObligations = [];
  const reservations = [];
  const shipments = [];
  const economicEvents = [];
  const saleOffers = [];

  const nowIso = () => new Date(wallMs).toISOString();
  const isMember = id => row.members.some(m => m.id === id);
  const checkpointOf = id => row.members.find(m => m.id === id)?.checkpoint;
  const moneyOf = cp => cp?.s?.money;

  function commitParks(revision, ticks, parks) {
    if (revision !== row.revision || Object.keys(parks).length !== row.members.length) return false;
    row.revision++;
    row.ticks = ticks;
    for (const m of row.members) m.checkpoint = structuredClone(parks[m.id]);
    return true;
  }

  function nextEconomyDeadline() {
    const dates = [];
    for (const po of purchaseOrders) if (po.status === 'open') dates.push(po.expires_at);
    for (const pr of proposals) if (pr.status === 'open') dates.push(pr.expires_at);
    for (const ob of supplyObligations) if (['funding_required', 'funded'].includes(ob.status)) dates.push(ob.grace_until);
    if (!dates.length) return null;
    dates.sort((a, b) => Date.parse(a) - Date.parse(b));
    return dates[0];
  }

  function adjustCash(cp, delta) {
    const next = structuredClone(cp);
    next.s.money += delta;
    return next;
  }

  function isSampleAvailable(sellerId, sid, ignoreSourceKind = null, ignoreSourceId = null) {
    return !reservations.some(r =>
      r.owner_id === sellerId && r.asset_kind === 'amber' && r.asset_id === sid && r.status === 'active' &&
      !(r.source_kind === ignoreSourceKind && r.source_id === ignoreSourceId)
    );
  }

  const store = {
    advanceWallMs(ms) { wallMs += ms; },
    removeMember(memberId) { row.members = row.members.filter(m => m.id !== memberId); },
    get wallMs() { return wallMs; },
    get state() {
      return { row, purchaseOrders, orderFills, proposals, supplyAgreements, supplyObligations, reservations, shipments, economicEvents, saleOffers };
    },
    async authenticate(token) {
      if (!token || token === 'invalid') throw Object.assign(new Error('Unauthorized'), { status: 401 });
      return token;
    },
    async loadWorld(id) {
      if (id !== row.id) return null;
      return {
        ...structuredClone(row),
        economic_now: nowIso(),
        next_economy_deadline: nextEconomyDeadline()
      };
    },
    async commitWorld(id, revision, ticks, parks) {
      return id === row.id && commitParks(revision, ticks, parks);
    },
    async listOffers() { return structuredClone(saleOffers); },
    async createAmberOffer(worldId, sellerId, revision, sampleId, price) {
      if (!isMember(sellerId) || revision !== row.revision) return null;
      const id = randomUUID();
      saleOffers.unshift({
        id, world_id: worldId, seller_id: sellerId, animal_id: sampleId,
        species: 'morrison', animal_name: 'Amber', price, asset_kind: 'amber', status: 'open', asset_metadata: {}
      });
      return id;
    },
    async listPurchaseOrders() { return structuredClone(purchaseOrders); },
    async listOrderFills() { return structuredClone(orderFills); },
    async getPurchaseOrder(worldId, orderId) {
      return structuredClone(purchaseOrders.find(o => o.world_id === worldId && o.id === orderId) || null);
    },
    async createPurchaseOrder(worldId, buyerId, revision, ticks, parks, terms) {
      if (!isMember(buyerId)) return null;
      if (terms.idempotencyKey) {
        const existing = purchaseOrders.find(o => o.world_id === worldId && o.buyer_id === buyerId && o.idempotency_key === terms.idempotencyKey);
        if (existing) return existing.id;
      }
      const oldMoney = moneyOf(checkpointOf(buyerId));
      const newMoney = moneyOf(parks[buyerId]);
      const feePerUnit = maxFeePerUnit(terms.maxUnitPrice);
      const escrowTotal = terms.quantity * (terms.maxUnitPrice + terms.maxFreightPerUnit + feePerUnit);
      if (Math.abs(newMoney - (oldMoney - escrowTotal)) > 1e-6) return null;
      if (!commitParks(revision, ticks, parks)) return null;
      const orderId = randomUUID();
      purchaseOrders.unshift({
        id: orderId, world_id: worldId, buyer_id: buyerId, asset_kind: 'amber',
        site: terms.site, min_grade: terms.minGrade, allow_degraded: terms.allowDegraded,
        quantity: terms.quantity, filled_quantity: 0,
        max_unit_price: terms.maxUnitPrice, max_freight_per_unit: terms.maxFreightPerUnit, max_fee_per_unit: feePerUnit,
        escrow_total: escrowTotal, escrow_remaining: escrowTotal,
        status: 'open',
        expires_at: new Date(wallMs + terms.expiresHours * 3600000).toISOString(),
        created_at: nowIso(), closed_at: null, idempotency_key: terms.idempotencyKey ?? null
      });
      economicEvents.unshift({
        id: randomUUID(), world_id: worldId, event_type: 'po_escrow_lock', actor_id: buyerId,
        source_kind: 'purchase_order', source_id: orderId, amount: escrowTotal, flow_type: 'escrow_lock', created_at: nowIso()
      });
      return orderId;
    },
    async fillPurchaseOrder(worldId, sellerId, orderId, revision, ticks, parks, sampleIds, unitPrice, idempotencyKey) {
      if (!isMember(sellerId)) return null;
      if (idempotencyKey) {
        const existing = orderFills.find(f => f.world_id === worldId && f.seller_id === sellerId && f.idempotency_key === idempotencyKey);
        if (existing) return { fillId: existing.id, shipmentIds: existing.shipment_ids, buyerRefund: existing.buyer_refund };
      }
      const order = purchaseOrders.find(o => o.id === orderId && o.world_id === worldId && o.status === 'open' && Date.parse(o.expires_at) > wallMs);
      if (!order || sellerId === order.buyer_id) return null;
      const qty = sampleIds.length;
      if (qty < 1 || qty > order.quantity - order.filled_quantity) return null;
      const q = freightQuote(worldId, sellerId, order.buyer_id, 'amber');
      if (!q || q.fee > order.max_freight_per_unit || unitPrice > order.max_unit_price) return null;
      const oldSeller = checkpointOf(sellerId);
      const oldBuyer = checkpointOf(order.buyer_id);
      const sampleMeta = [];
      for (const sid of sampleIds) {
        if (!isSampleAvailable(sellerId, sid)) return null;
        const smp = oldSeller.s.research.samples.find(s => s.id === sid);
        if (!smp || parks[sellerId].s.research.samples.some(s => s.id === sid)) return null;
        sampleMeta.push({ site: smp.site, grade: smp.grade, day: smp.day, degraded: Boolean(smp.degraded), sampleId: sid });
      }
      const subtotal = qty * unitPrice;
      const freightTotal = qty * q.fee;
      const commercialFee = exchangeFee(subtotal);
      const releasedEscrow = qty * (order.max_unit_price + order.max_freight_per_unit + order.max_fee_per_unit);
      const buyerRefund = releasedEscrow - (subtotal + freightTotal + commercialFee);
      if (buyerRefund < 0 || releasedEscrow > order.escrow_remaining) return null;
      if (Math.abs(moneyOf(parks[sellerId]) - (moneyOf(oldSeller) + subtotal)) > 1e-6) return null;
      if (Math.abs(moneyOf(parks[order.buyer_id]) - (moneyOf(oldBuyer) + buyerRefund)) > 1e-6) return null;
      if (!commitParks(revision, ticks, parks)) return null;

      const fillId = randomUUID();
      const arrivesAt = new Date(wallMs + (2 + Math.ceil(q.km / 100)) * 60000).toISOString();
      const shipmentIds = sampleMeta.map(meta => {
        const shId = randomUUID();
        shipments.push({
          id: shId, world_id: worldId, seller_id: sellerId, buyer_id: order.buyer_id,
          kind: 'amber', cargo: { site: meta.site, grade: meta.grade, day: meta.day, degraded: meta.degraded },
          price: unitPrice, fee: q.fee, km: q.km, arrives_at: arrivesAt,
          collected_at: null, carrier_id: null, carrier_paid_at: null,
          source_kind: 'order_fill', source_id: fillId
        });
        return shId;
      });
      orderFills.unshift({
        id: fillId, order_id: order.id, world_id: worldId, buyer_id: order.buyer_id, seller_id: sellerId,
        quantity: qty, unit_price: unitPrice, subtotal, freight_fee: freightTotal, commercial_fee: commercialFee,
        buyer_refund: buyerRefund, shipment_ids: shipmentIds, sample_metadata: sampleMeta,
        idempotency_key: idempotencyKey ?? null, created_at: nowIso()
      });
      order.filled_quantity += qty;
      order.escrow_remaining -= releasedEscrow;
      if (order.filled_quantity === order.quantity) {
        order.status = 'filled';
        order.closed_at = nowIso();
      }
      economicEvents.unshift(
        { id: randomUUID(), world_id: worldId, event_type: 'po_fill', actor_id: order.buyer_id, counterparty_id: sellerId, source_kind: 'order_fill', source_id: fillId, quantity: qty, unit_price: unitPrice, amount: subtotal, flow_type: 'transfer', created_at: nowIso() },
        { id: randomUUID(), world_id: worldId, event_type: 'commercial_fee', actor_id: order.buyer_id, source_kind: 'order_fill', source_id: fillId, amount: commercialFee, flow_type: 'sink', created_at: nowIso() },
        { id: randomUUID(), world_id: worldId, event_type: 'freight_fee', actor_id: order.buyer_id, source_kind: 'order_fill', source_id: fillId, amount: freightTotal, flow_type: 'sink', created_at: nowIso() }
      );
      return { fillId, shipmentIds, buyerRefund };
    },
    async cancelPurchaseOrder(worldId, buyerId, orderId, revision, ticks, parks) {
      const order = purchaseOrders.find(o => o.id === orderId && o.world_id === worldId && o.buyer_id === buyerId && o.status === 'open');
      if (!order) return false;
      const oldMoney = moneyOf(checkpointOf(buyerId));
      if (Math.abs(moneyOf(parks[buyerId]) - (oldMoney + order.escrow_remaining)) > 1e-6) return false;
      if (!commitParks(revision, ticks, parks)) return false;
      const refund = order.escrow_remaining;
      order.status = 'cancelled';
      order.escrow_remaining = 0;
      order.closed_at = nowIso();
      economicEvents.unshift({
        id: randomUUID(), world_id: worldId, event_type: 'po_cancel_refund', actor_id: buyerId,
        source_kind: 'purchase_order', source_id: order.id, amount: refund, flow_type: 'escrow_release', created_at: nowIso()
      });
      return true;
    },
    async listProposals(worldId, actorId) {
      return structuredClone(proposals.filter(p => p.world_id === worldId && (p.proposer_id === actorId || p.recipient_id === actorId)));
    },
    async getProposal(worldId, actorId, proposalId) {
      return structuredClone(proposals.find(p => p.world_id === worldId && p.id === proposalId && (p.proposer_id === actorId || p.recipient_id === actorId)) || null);
    },
    async createProposal(worldId, proposerId, revision, ticks, parks, payload) {
      if (payload.idempotencyKey) {
        const existing = proposals.find(p => p.world_id === worldId && p.proposer_id === proposerId && p.idempotency_key === payload.idempotencyKey);
        if (existing) return existing.id;
      }
      const q = freightQuote(worldId, payload.sellerId, payload.buyerId, 'amber');
      const subtotal = payload.quantity * payload.unitPrice;
      const commercialFee = directFee(subtotal);
      let escrowAmount = 0;
      if (proposerId === payload.buyerId) {
        escrowAmount = subtotal + payload.quantity * q.fee + commercialFee;
        const oldMoney = moneyOf(checkpointOf(payload.buyerId));
        if (Math.abs(moneyOf(parks[payload.buyerId]) - (oldMoney - escrowAmount)) > 1e-6) return null;
        if (!commitParks(revision, ticks, parks)) return null;
      }
      const id = randomUUID();
      proposals.unshift({
        id, world_id: worldId, thread_id: id, parent_id: null, version: 1,
        proposer_id: proposerId, recipient_id: payload.recipientId, buyer_id: payload.buyerId, seller_id: payload.sellerId,
        site: payload.site, min_grade: payload.minGrade, allow_degraded: payload.allowDegraded,
        quantity: payload.quantity, unit_price: payload.unitPrice, freight_per_unit: q.fee, commercial_fee: commercialFee,
        escrow_amount: escrowAmount, reserved_sample_ids: payload.sampleIds || [], shipment_ids: [],
        note: payload.note || '', status: 'open',
        expires_at: new Date(wallMs + payload.expiresHours * 3600000).toISOString(),
        created_at: nowIso(), resolved_at: null, idempotency_key: payload.idempotencyKey ?? null
      });
      if (proposerId === payload.sellerId) {
        for (const sid of payload.sampleIds) {
          reservations.push({ id: randomUUID(), world_id: worldId, owner_id: proposerId, asset_kind: 'amber', asset_id: sid, source_kind: 'proposal', source_id: id, status: 'active' });
        }
      }
      return id;
    },
    async respondProposal(worldId, actorId, proposalId, action, revision, ticks, parks, payload = {}) {
      const p = proposals.find(pr => pr.id === proposalId && pr.world_id === worldId && pr.status === 'open' && Date.parse(pr.expires_at) > wallMs);
      if (!p) return null;
      if (action === 'cancel' || action === 'reject') {
        if (action === 'cancel' && actorId !== p.proposer_id) return null;
        if (action === 'reject' && actorId !== p.recipient_id) return null;
        if (p.escrow_amount > 0) {
          const oldMoney = moneyOf(checkpointOf(p.buyer_id));
          if (Math.abs(moneyOf(parks[p.buyer_id]) - (oldMoney + p.escrow_amount)) > 1e-6) return null;
          if (!commitParks(revision, ticks, parks)) return null;
        } else {
          reservations.filter(r => r.source_kind === 'proposal' && r.source_id === p.id && r.status === 'active')
            .forEach(r => { r.status = 'released'; });
        }
        p.status = action === 'cancel' ? 'cancelled' : 'rejected';
        p.resolved_at = nowIso();
        return { proposalId: p.id, status: p.status };
      }
      if (actorId !== p.recipient_id) return null;
      if (action === 'accept') {
        const sampleIds = p.proposer_id === p.seller_id ? p.reserved_sample_ids : payload.sampleIds;
        const oldSeller = checkpointOf(p.seller_id);
        const subtotal = p.quantity * p.unit_price;
        if (Math.abs(moneyOf(parks[p.seller_id]) - (moneyOf(oldSeller) + subtotal)) > 1e-6) return null;
        if (!commitParks(revision, ticks, parks)) return null;
        reservations.filter(r => r.source_kind === 'proposal' && r.source_id === p.id && r.status === 'active')
          .forEach(r => { r.status = 'consumed'; });
        const q = freightQuote(worldId, p.seller_id, p.buyer_id, 'amber');
        const arrivesAt = new Date(wallMs + (2 + Math.ceil(q.km / 100)) * 60000).toISOString();
        const shipmentIds = sampleIds.map(sid => {
          const smp = oldSeller.s.research.samples.find(s => s.id === sid);
          const shId = randomUUID();
          shipments.push({
            id: shId, world_id: worldId, seller_id: p.seller_id, buyer_id: p.buyer_id, kind: 'amber',
            cargo: { site: smp.site, grade: smp.grade, day: smp.day, degraded: Boolean(smp.degraded) },
            price: p.unit_price, fee: p.freight_per_unit, km: q.km, arrives_at: arrivesAt,
            collected_at: null, carrier_id: null, carrier_paid_at: null,
            source_kind: 'proposal', source_id: p.id
          });
          return shId;
        });
        p.status = 'fulfilled';
        p.shipment_ids = shipmentIds;
        p.resolved_at = nowIso();
        economicEvents.unshift(
          { id: randomUUID(), world_id: worldId, event_type: 'proposal_accept', actor_id: p.buyer_id, counterparty_id: p.seller_id, source_kind: 'proposal', source_id: p.id, amount: subtotal, flow_type: 'transfer', created_at: nowIso() }
        );
        return { proposalId: p.id, status: 'fulfilled', shipmentIds };
      }
      if (action === 'counter') {
        const q = freightQuote(worldId, p.seller_id, p.buyer_id, 'amber');
        const qty = payload.quantity ?? p.quantity;
        const unitPrice = payload.unitPrice ?? p.unit_price;
        const subtotal = qty * unitPrice;
        const commercialFee = directFee(subtotal);
        let escrowAmount = 0;
        if (actorId === p.buyer_id) {
          escrowAmount = subtotal + qty * q.fee + commercialFee;
          const oldMoney = moneyOf(checkpointOf(p.buyer_id));
          if (Math.abs(moneyOf(parks[p.buyer_id]) - (oldMoney - escrowAmount)) > 1e-6) return null;
          if (!commitParks(revision, ticks, parks)) return null;
        } else if (p.escrow_amount > 0) {
          const oldMoney = moneyOf(checkpointOf(p.buyer_id));
          if (Math.abs(moneyOf(parks[p.buyer_id]) - (oldMoney + p.escrow_amount)) > 1e-6) return null;
          if (!commitParks(revision, ticks, parks)) return null;
        }
        reservations.filter(r => r.source_kind === 'proposal' && r.source_id === p.id && r.status === 'active')
          .forEach(r => { r.status = 'released'; });
        p.status = 'superseded';
        p.resolved_at = nowIso();
        const newId = randomUUID();
        proposals.unshift({
          id: newId, world_id: worldId, thread_id: p.thread_id, parent_id: p.id, version: p.version + 1,
          proposer_id: actorId, recipient_id: p.proposer_id, buyer_id: p.buyer_id, seller_id: p.seller_id,
          site: payload.site === undefined ? p.site : (payload.site || null),
          min_grade: payload.minGrade ?? p.min_grade,
          allow_degraded: payload.allowDegraded ?? p.allow_degraded,
          quantity: qty, unit_price: unitPrice, freight_per_unit: q.fee, commercial_fee: commercialFee,
          escrow_amount: escrowAmount, reserved_sample_ids: payload.sampleIds || [], shipment_ids: [],
          note: payload.note || '', status: 'open',
          expires_at: new Date(wallMs + (payload.expiresHours ?? 24) * 3600000).toISOString(),
          created_at: nowIso(), resolved_at: null, idempotency_key: payload.idempotencyKey ?? null
        });
        if (actorId === p.seller_id) {
          for (const sid of payload.sampleIds || []) {
            reservations.push({ id: randomUUID(), world_id: worldId, owner_id: actorId, asset_kind: 'amber', asset_id: sid, source_kind: 'proposal', source_id: newId, status: 'active' });
          }
        }
        return { proposalId: newId, parentId: p.id, status: 'open' };
      }
      return null;
    },
    async listSupplyAgreements(worldId, actorId) {
      return structuredClone(supplyAgreements.filter(a => a.world_id === worldId && (a.buyer_id === actorId || a.seller_id === actorId)));
    },
    async listSupplyObligations(worldId, actorId) {
      return structuredClone(supplyObligations.filter(o => o.world_id === worldId && (o.buyer_id === actorId || o.seller_id === actorId)));
    },
    async listWorldObligationsForReputation(worldId) {
      return structuredClone(supplyObligations.filter(o => o.world_id === worldId).map(o => ({
        buyer_id: o.buyer_id, seller_id: o.seller_id, status: o.status,
        quantity_delivered: o.quantity_delivered, unit_price: o.unit_price,
        resolved_at: o.resolved_at, due_at: o.due_at
      })));
    },
    async supplyAction(worldId, actorId, action, revision, ticks, parks, payload = {}) {
      if (action === 'propose') {
        const agId = randomUUID();
        supplyAgreements.unshift({
          id: agId, world_id: worldId, proposer_id: actorId, buyer_id: payload.buyerId, seller_id: payload.sellerId,
          asset_kind: 'amber', site: payload.site ?? null, min_grade: payload.minGrade, allow_degraded: payload.allowDegraded,
          quantity_per_delivery: payload.quantityPerDelivery, unit_price: payload.unitPrice,
          interval_hours: payload.intervalHours, grace_hours: payload.graceHours, total_deliveries: payload.totalDeliveries,
          completed_deliveries: 0, allow_partial: payload.allowPartial, status: 'proposed',
          created_at: nowIso(), activated_at: null, closed_at: null, idempotency_key: payload.idempotencyKey ?? null
        });
        return { agreementId: agId, status: 'proposed' };
      }
      if (action === 'accept') {
        const ag = supplyAgreements.find(a => a.id === payload.agreementId && a.status === 'proposed');
        if (!ag || ag.proposer_id === actorId) return null;
        const q = freightQuote(worldId, ag.seller_id, ag.buyer_id, 'amber');
        const feePerUnit = maxDirectFeePerUnit(ag.unit_price);
        const escrowRequired = ag.quantity_per_delivery * (ag.unit_price + q.fee + feePerUnit);
        const dueAt = new Date(wallMs + ag.interval_hours * 3600000).toISOString();
        const graceUntil = new Date(Date.parse(dueAt) + ag.grace_hours * 3600000).toISOString();
        ag.status = 'active';
        ag.activated_at = nowIso();
        const obId = randomUUID();
        supplyObligations.push({
          id: obId, agreement_id: ag.id, world_id: worldId, buyer_id: ag.buyer_id, seller_id: ag.seller_id,
          period_number: 1, quantity_required: ag.quantity_per_delivery, quantity_delivered: 0,
          unit_price: ag.unit_price, freight_per_unit: q.fee, fee_per_unit: feePerUnit,
          escrow_required: escrowRequired, escrow_funded: 0, shipment_ids: [],
          status: 'funding_required', due_at: dueAt, grace_until: graceUntil, resolved_at: null, created_at: nowIso()
        });
        return { agreementId: ag.id, obligationId: obId, periodNumber: 1, status: 'active' };
      }
      if (action === 'fund') {
        const ob = supplyObligations.find(o => o.id === payload.obligationId && o.status === 'funding_required' && o.buyer_id === actorId);
        if (!ob) return null;
        const oldMoney = moneyOf(checkpointOf(ob.buyer_id));
        if (Math.abs(moneyOf(parks[ob.buyer_id]) - (oldMoney - ob.escrow_required)) > 1e-6) return null;
        if (!commitParks(revision, ticks, parks)) return null;
        ob.escrow_funded = ob.escrow_required;
        ob.status = 'funded';
        economicEvents.unshift({
          id: randomUUID(), world_id: worldId, event_type: 'supply_escrow_lock', actor_id: ob.buyer_id, counterparty_id: ob.seller_id,
          source_kind: 'supply_obligation', source_id: ob.id, amount: ob.escrow_required, flow_type: 'escrow_lock', created_at: nowIso()
        });
        return { agreementId: ob.agreement_id, obligationId: ob.id, status: 'funded', escrowFunded: ob.escrow_required };
      }
      if (action === 'deliver') {
        const ob = supplyObligations.find(o => o.id === payload.obligationId && o.status === 'funded' && o.seller_id === actorId);
        const ag = ob && supplyAgreements.find(a => a.id === ob.agreement_id && a.status === 'active');
        if (!ob || !ag) return null;
        const qty = payload.sampleIds.length;
        const subtotal = qty * ob.unit_price;
        const freightTotal = qty * ob.freight_per_unit;
        const commercialFee = directFee(subtotal);
        const releasedEscrow = qty * (ob.unit_price + ob.freight_per_unit + ob.fee_per_unit);
        const buyerRefund = releasedEscrow - (subtotal + freightTotal + commercialFee);
        const oldSeller = checkpointOf(ob.seller_id);
        const oldBuyer = checkpointOf(ob.buyer_id);
        if (Math.abs(moneyOf(parks[ob.seller_id]) - (moneyOf(oldSeller) + subtotal)) > 1e-6) return null;
        if (Math.abs(moneyOf(parks[ob.buyer_id]) - (moneyOf(oldBuyer) + buyerRefund)) > 1e-6) return null;
        if (!commitParks(revision, ticks, parks)) return null;
        const q = freightQuote(worldId, ob.seller_id, ob.buyer_id, 'amber');
        const arrivesAt = new Date(wallMs + (2 + Math.ceil(q.km / 100)) * 60000).toISOString();
        const shipmentIds = payload.sampleIds.map(sid => {
          const smp = oldSeller.s.research.samples.find(s => s.id === sid);
          const shId = randomUUID();
          shipments.push({
            id: shId, world_id: worldId, seller_id: ob.seller_id, buyer_id: ob.buyer_id, kind: 'amber',
            cargo: { site: smp.site, grade: smp.grade, day: smp.day, degraded: Boolean(smp.degraded) },
            price: ob.unit_price, fee: ob.freight_per_unit, km: q.km, arrives_at: arrivesAt,
            collected_at: null, carrier_id: null, carrier_paid_at: null,
            source_kind: 'supply_obligation', source_id: ob.id
          });
          return shId;
        });
        ob.quantity_delivered += qty;
        ob.escrow_funded -= releasedEscrow;
        ob.shipment_ids.push(...shipmentIds);
        const fulfilled = ob.quantity_delivered === ob.quantity_required;
        let nextObligationId = null;
        if (fulfilled) {
          ob.status = 'fulfilled';
          ob.resolved_at = nowIso();
          ag.completed_deliveries += 1;
          if (ag.completed_deliveries >= ag.total_deliveries) {
            ag.status = 'completed';
            ag.closed_at = nowIso();
          } else {
            nextObligationId = randomUUID();
            const nextDue = new Date(Math.max(wallMs, Date.parse(ob.due_at)) + ag.interval_hours * 3600000).toISOString();
            supplyObligations.push({
              id: nextObligationId, agreement_id: ag.id, world_id: worldId, buyer_id: ag.buyer_id, seller_id: ag.seller_id,
              period_number: ob.period_number + 1, quantity_required: ag.quantity_per_delivery, quantity_delivered: 0,
              unit_price: ag.unit_price, freight_per_unit: ob.freight_per_unit, fee_per_unit: ob.fee_per_unit,
              escrow_required: ag.quantity_per_delivery * (ag.unit_price + ob.freight_per_unit + ob.fee_per_unit),
              escrow_funded: 0, shipment_ids: [], status: 'funding_required',
              due_at: nextDue, grace_until: new Date(Date.parse(nextDue) + ag.grace_hours * 3600000).toISOString(),
              resolved_at: null, created_at: nowIso()
            });
          }
        }
        economicEvents.unshift(
          { id: randomUUID(), world_id: worldId, event_type: 'supply_delivery', actor_id: ob.buyer_id, counterparty_id: ob.seller_id, source_kind: 'supply_obligation', source_id: ob.id, quantity: qty, unit_price: ob.unit_price, amount: subtotal, flow_type: 'transfer', created_at: nowIso() },
          { id: randomUUID(), world_id: worldId, event_type: 'commercial_fee', actor_id: ob.buyer_id, source_kind: 'supply_obligation', source_id: ob.id, amount: commercialFee, flow_type: 'sink', created_at: nowIso() },
          { id: randomUUID(), world_id: worldId, event_type: 'freight_fee', actor_id: ob.buyer_id, source_kind: 'supply_obligation', source_id: ob.id, amount: freightTotal, flow_type: 'sink', created_at: nowIso() }
        );
        return { agreementId: ag.id, obligationId: ob.id, status: ob.status, shipmentIds, buyerRefund, nextObligationId };
      }
      if (action === 'cancel') {
        const ag = supplyAgreements.find(a => a.id === payload.agreementId && ['proposed', 'active'].includes(a.status));
        if (!ag) return null;
        if (ag.status === 'active') {
          const ob = supplyObligations.find(o => o.agreement_id === ag.id && ['funding_required', 'funded'].includes(o.status));
          if (ob) {
            if (ob.status === 'funded' && ob.escrow_funded > 0) {
              if (!commitParks(revision, ticks, parks)) return null;
            }
            ob.status = 'cancelled';
            ob.escrow_funded = 0;
            ob.resolved_at = nowIso();
          }
        }
        ag.status = 'cancelled';
        ag.closed_at = nowIso();
        return { agreementId: ag.id, status: 'cancelled' };
      }
      return null;
    },
    async listEconomicEvents(worldId) {
      return structuredClone(economicEvents.filter(e => e.world_id === worldId));
    },
    async reconcileEconomy(worldId, actorId) {
      if (!isMember(actorId)) return -1;
      let changed = 0;
      const parks = Object.fromEntries(row.members.map(m => [m.id, structuredClone(m.checkpoint)]));
      for (const po of purchaseOrders) {
        if (po.world_id === worldId && po.status === 'open' && Date.parse(po.expires_at) <= wallMs) {
          if (po.escrow_remaining > 0) {
            parks[po.buyer_id] = adjustCash(parks[po.buyer_id], po.escrow_remaining);
            economicEvents.unshift({
              id: randomUUID(), world_id: worldId, event_type: 'po_expiry_refund', actor_id: po.buyer_id,
              source_kind: 'purchase_order', source_id: po.id, amount: po.escrow_remaining, flow_type: 'escrow_release', created_at: nowIso()
            });
          }
          po.status = 'expired';
          po.escrow_remaining = 0;
          po.closed_at = nowIso();
          changed++;
        }
      }
      for (const pr of proposals) {
        if (pr.world_id === worldId && pr.status === 'open' && Date.parse(pr.expires_at) <= wallMs) {
          if (pr.escrow_amount > 0) {
            parks[pr.buyer_id] = adjustCash(parks[pr.buyer_id], pr.escrow_amount);
          }
          pr.status = 'expired';
          pr.resolved_at = nowIso();
          changed++;
        }
      }
      for (const ob of supplyObligations) {
        if (ob.world_id === worldId && ['funding_required', 'funded'].includes(ob.status) && Date.parse(ob.grace_until) <= wallMs) {
          if (ob.status === 'funding_required') {
            ob.status = 'buyer_default';
          } else {
            if (ob.escrow_funded > 0) parks[ob.buyer_id] = adjustCash(parks[ob.buyer_id], ob.escrow_funded);
            ob.status = 'supplier_default';
            ob.escrow_funded = 0;
          }
          ob.resolved_at = nowIso();
          const ag = supplyAgreements.find(a => a.id === ob.agreement_id);
          if (ag && ag.status === 'active') { ag.status = 'defaulted'; ag.closed_at = nowIso(); }
          changed++;
        }
      }
      if (changed > 0) assert.ok(commitParks(row.revision, row.ticks, parks));
      return changed;
    },
    async listShipments(worldId) { return structuredClone(shipments.filter(s => s.world_id === worldId)); },
    async getShipment(worldId, buyerId, shipmentId) {
      return structuredClone(shipments.find(s => s.world_id === worldId && s.buyer_id === buyerId && s.id === shipmentId) || null);
    },
    async countActiveCarriage(worldId, actorId, now) {
      return shipments.filter(s => s.world_id === worldId && s.carrier_id === actorId && Date.parse(s.arrives_at) > Date.parse(now)).length;
    },
    async takeIndustrialCarriage(worldId, actorId, shipmentId, revision, ticks, capacity, cost, parks) {
      const sh = shipments.find(s => s.id === shipmentId && s.world_id === worldId && !s.carrier_id && Date.parse(s.arrives_at) > wallMs);
      if (!sh || !commitParks(revision, ticks, parks)) return false;
      sh.carrier_id = actorId;
      return true;
    },
    async payCarriage(worldId, actorId, shipmentId, revision, ticks, parks) {
      const sh = shipments.find(s => s.id === shipmentId && s.world_id === worldId && s.carrier_id === actorId && !s.carrier_paid_at && Date.parse(s.arrives_at) <= wallMs);
      if (!sh) return false;
      const updated = structuredClone(parks);
      updated[actorId] = adjustCash(updated[actorId], Math.floor(sh.fee / 2));
      if (!commitParks(revision, ticks, updated)) return false;
      sh.carrier_paid_at = nowIso();
      return true;
    },
    async collectShipment(worldId, buyerId, shipmentId, revision, ticks, parks) {
      const sh = shipments.find(s => s.id === shipmentId && s.world_id === worldId && s.buyer_id === buyerId && !s.collected_at && Date.parse(s.arrives_at) <= wallMs);
      if (!sh || !commitParks(revision, ticks, parks)) return false;
      sh.collected_at = nowIso();
      return true;
    }
  };
  return store;
}

test('3-player end-to-end recurring supply agreement -> freight carriage -> collection -> next period -> conservation', async () => {
  const buyerCp = buildConnectedPark(11, { money: 10000, office: true });
  const sellerCp = buildConnectedPark(12, {
    money: 2000,
    office: true,
    samples: [
      { id: 101, site: 'morrison', grade: 2, day: 1, degraded: false },
      { id: 102, site: 'morrison', grade: 3, day: 2, degraded: false },
      { id: 103, site: 'morrison', grade: 3, day: 3, degraded: false },
      { id: 104, site: 'morrison', grade: 2, day: 4, degraded: false }
    ]
  });
  const freightCp = buildConnectedPark(13, { money: 3000, depot: true, office: true });

  const store = createEconomyStore([
    { id: BUYER_ID, name: 'Genetics Co', checkpoint: buyerCp },
    { id: SELLER_ID, name: 'Excavation Co', checkpoint: sellerCp },
    { id: FREIGHT_ID, name: 'Freight Co', checkpoint: freightCp }
  ]);
  const runtime = createRuntime({ store, now: () => 0 });

  // Verify setTradeProfile flows through runtime.command and shows up in businessDirectory
  const prof = await runtime.command(SELLER_ID, WORLD_ID, {
    type: 'setTradeProfile',
    sellingTags: ['amber'],
    buyingTags: ['freight'],
    profile: 'Morrison Grade 2+ bulk supplier'
  });
  assert.equal(prof.result.ok, true);

  // 1. Genetics Co proposes recurring amber supply agreement
  const proposed = await runtime.supplyCommand(BUYER_ID, WORLD_ID, {
    type: 'propose',
    counterpartyId: SELLER_ID,
    direction: 'buy',
    site: 'morrison',
    minGrade: 2,
    quantityPerDelivery: 2,
    unitPrice: 200,
    intervalHours: 24,
    graceHours: 6,
    totalDeliveries: 3,
    allowPartial: false
  });
  assert.equal(proposed.status, 'proposed');

  // 2. Excavation Co accepts -> Period 1 obligation created
  const accepted = await runtime.supplyCommand(SELLER_ID, WORLD_ID, {
    type: 'accept',
    agreementId: proposed.agreementId
  });
  assert.equal(accepted.status, 'active');
  assert.equal(accepted.periodNumber, 1);

  const buyerStartMoney = (await runtime.snapshot(BUYER_ID, WORLD_ID)).ownPark.s.money;
  const sellerStartMoney = (await runtime.snapshot(SELLER_ID, WORLD_ID)).ownPark.s.money;
  const freightStartMoney = (await runtime.snapshot(FREIGHT_ID, WORLD_ID)).ownPark.s.money;

  // 3. Genetics Co funds Period 1 obligation
  const funded = await runtime.supplyCommand(BUYER_ID, WORLD_ID, {
    type: 'fund',
    obligationId: accepted.obligationId
  });
  assert.equal(funded.status, 'funded');
  const q = freightQuote(WORLD_ID, SELLER_ID, BUYER_ID, 'amber');
  const expectedEscrow = 2 * (200 + q.fee + maxDirectFeePerUnit(200));
  assert.equal(funded.ownPark.s.money, buyerStartMoney - expectedEscrow);

  // 4. Excavation Co delivers Period 1 from owned inventory
  const delivered = await runtime.supplyCommand(SELLER_ID, WORLD_ID, {
    type: 'deliver',
    obligationId: accepted.obligationId,
    sampleIds: [101, 102]
  });
  assert.equal(delivered.status, 'fulfilled');
  assert.equal(delivered.shipmentIds.length, 2);
  assert.ok(delivered.nextObligationId, 'Next period obligation should be generated');
  assert.equal(delivered.ownPark.s.research.samples.length, 2);
  assert.equal(delivered.ownPark.s.money, sellerStartMoney + 400);

  // Check supply view for Period 2 obligation and seller reputation
  const buyerSupply = await runtime.supply(BUYER_ID, WORLD_ID);
  assert.equal(buyerSupply.obligations.length, 2);
  assert.equal(buyerSupply.obligations[1].id, delivered.nextObligationId);
  assert.equal(buyerSupply.obligations[1].period_number, 2);
  assert.equal(buyerSupply.obligations[1].status, 'funding_required');

  // 5. Freight Co inspects shipments, carries both, waits for arrival, and collects carriage pay
  const freightJobs = await runtime.shipments(FREIGHT_ID, WORLD_ID);
  assert.equal(freightJobs.length, 2);
  assert.equal(freightJobs[0].sourceKind, 'supply_obligation');
  assert.equal(freightJobs[0].canCarry, true);
  // Note: Freight Co has 1 vehicle, so 1st carry succeeds and 2nd is blocked until arrival or more fleet
  const carried = await runtime.shipmentCommand(FREIGHT_ID, WORLD_ID, {
    type: 'carry',
    shipmentId: freightJobs[0].id,
    carriageCost: freightJobs[0].carriageCost
  });
  assert.equal(carried.shipmentId, freightJobs[0].id);

  // Advance wall clock past shipment arrival
  store.advanceWallMs(30 * 60000);
  const paid = await runtime.shipmentCommand(FREIGHT_ID, WORLD_ID, {
    type: 'pay',
    shipmentId: freightJobs[0].id
  });
  assert.equal(paid.ownPark.s.money, freightStartMoney + Math.floor(q.fee / 2));

  // 6. Genetics Co collects both shipments
  for (const shId of delivered.shipmentIds) {
    await runtime.shipmentCommand(BUYER_ID, WORLD_ID, { type: 'collect', shipmentId: shId });
  }
  const buyerAfter = await runtime.snapshot(BUYER_ID, WORLD_ID);
  assert.equal(buyerAfter.ownPark.s.research.samples.length, 2);

  // Conservation check: buyer spent = seller gained + commercial fee + freight fees
  const subtotal = 400;
  const commercialFee = directFee(subtotal);
  const freightTotal = 2 * q.fee;
  assert.equal(buyerStartMoney - buyerAfter.ownPark.s.money, subtotal + commercialFee + freightTotal);

  // Economy & directory reports include reputation and ledger totals
  const econ = await runtime.economy(BUYER_ID, WORLD_ID);
  assert.equal(econ.playerToPlayerValue, 400);
  assert.equal(econ.currencySinks, commercialFee + freightTotal);
  assert.equal(econ.contractCompletionRate.fulfilled, 1);
  assert.ok(econ.activity.length >= 2);
  const sellerDir = econ.directory.find(d => d.memberId === SELLER_ID);
  assert.deepEqual(sellerDir.sellingTags, ['amber']);
  assert.equal(sellerDir.profile, 'Morrison Grade 2+ bulk supplier');
  assert.equal(sellerDir.reputation.supplier.completedObligations, 1);
  assert.ok(sellerDir.reputation.supplier.reliability > 0.5);
});

test('purchase orders: partial fill by 2 sellers, overfill rejection, cancellation refund, expiry reconciliation, idempotency', async () => {
  const buyerCp = buildConnectedPark(21, { money: 5000 });
  const seller1Cp = buildConnectedPark(22, {
    money: 1000,
    samples: [
      { id: 201, site: 'gobi', grade: 2, day: 1, degraded: false },
      { id: 202, site: 'gobi', grade: 3, day: 2, degraded: false }
    ]
  });
  const seller2Cp = buildConnectedPark(23, {
    money: 1000,
    samples: [
      { id: 301, site: 'gobi', grade: 2, day: 1, degraded: false },
      { id: 302, site: 'gobi', grade: 2, day: 2, degraded: false }
    ]
  });
  const store = createEconomyStore([
    { id: BUYER_ID, name: 'Buyer', checkpoint: buyerCp },
    { id: SELLER_ID, name: 'Seller 1', checkpoint: seller1Cp },
    { id: FREIGHT_ID, name: 'Seller 2', checkpoint: seller2Cp }
  ]);
  const runtime = createRuntime({ store, now: () => 0 });

  const q1 = freightQuote(WORLD_ID, SELLER_ID, BUYER_ID, 'amber');
  const q2 = freightQuote(WORLD_ID, FREIGHT_ID, BUYER_ID, 'amber');
  const maxFreight = Math.max(q1.fee, q2.fee) + 10;

  // Create order with idempotency key
  const created = await runtime.exchangeCommand(BUYER_ID, WORLD_ID, {
    type: 'createOrder',
    site: 'gobi',
    minGrade: 2,
    quantity: 3,
    maxUnitPrice: 120,
    maxFreightPerUnit: maxFreight,
    expiresHours: 10,
    idempotencyKey: 'po-create-1'
  });
  const createdDup = await runtime.exchangeCommand(BUYER_ID, WORLD_ID, {
    type: 'createOrder',
    site: 'gobi',
    minGrade: 2,
    quantity: 3,
    maxUnitPrice: 120,
    maxFreightPerUnit: maxFreight,
    expiresHours: 10,
    idempotencyKey: 'po-create-1'
  });
  assert.equal(createdDup.orderId, created.orderId);
  assert.equal(store.state.purchaseOrders.length, 1);

  // Seller 1 fills 1 unit with idempotency key
  const fill1 = await runtime.exchangeCommand(SELLER_ID, WORLD_ID, {
    type: 'fillOrder',
    orderId: created.orderId,
    sampleIds: [201],
    unitPrice: 100,
    idempotencyKey: 'fill-1'
  });
  const fill1Dup = await runtime.exchangeCommand(SELLER_ID, WORLD_ID, {
    type: 'fillOrder',
    orderId: created.orderId,
    sampleIds: [201],
    unitPrice: 100,
    idempotencyKey: 'fill-1'
  });
  assert.equal(fill1Dup.fillId, fill1.fillId);
  assert.equal(store.state.orderFills.length, 1);

  // Seller 2 tries to overfill remaining 2 units with 3 (or 2 + 1) -> rejected
  await assert.rejects(
    runtime.exchangeCommand(FREIGHT_ID, WORLD_ID, {
      type: 'fillOrder',
      orderId: created.orderId,
      sampleIds: [301, 302, 301],
      unitPrice: 110
    }),
    { status: 400 }
  );

  // Seller 2 fills 1 unit -> 1 unit remains open
  const fill2 = await runtime.exchangeCommand(FREIGHT_ID, WORLD_ID, {
    type: 'fillOrder',
    orderId: created.orderId,
    sampleIds: [301],
    unitPrice: 110
  });
  assert.equal(fill2.shipmentIds.length, 1);

  const book = await runtime.exchange(SELLER_ID, WORLD_ID);
  assert.equal(book.bids[0].remainingQuantity, 1);
  assert.equal(book.overall.recentVolume, 2);
  assert.equal(book.bySite.gobi.recentVolume, 2);
  assert.deepEqual(book.mySamples.map(s => s.id), [202]);

  // Buyer cancels remaining 1 unit -> exact escrow refund
  const cancelled = await runtime.exchangeCommand(BUYER_ID, WORLD_ID, {
    type: 'cancelOrder',
    orderId: created.orderId
  });
  assert.equal(cancelled.cancelled, true);
  const totalCost1 = 100 + q1.fee + exchangeFee(100);
  const totalCost2 = 110 + q2.fee + exchangeFee(110);
  assert.equal(cancelled.ownPark.s.money, 5000 - totalCost1 - totalCost2);

  // Second order expires -> reconciled automatically on open()
  const buyerBalBeforeExp = cancelled.ownPark.s.money;
  const expOrder = await runtime.exchangeCommand(BUYER_ID, WORLD_ID, {
    type: 'createOrder',
    site: 'gobi',
    minGrade: 1,
    quantity: 1,
    maxUnitPrice: 80,
    maxFreightPerUnit: maxFreight,
    expiresHours: 2
  });
  assert.ok(expOrder.ownPark.s.money < buyerBalBeforeExp);

  store.advanceWallMs(3 * 3600000);
  const afterOpen = await runtime.snapshot(BUYER_ID, WORLD_ID);
  assert.equal(afterOpen.ownPark.s.money, buyerBalBeforeExp);
  assert.equal(store.state.purchaseOrders[0].status, 'expired');
});

test('proposals: counteroffer, supersede rejection, privacy scoping, and unauthorized rejection', async () => {
  const buyerCp = buildConnectedPark(31, { money: 4000 });
  const sellerCp = buildConnectedPark(32, {
    money: 1000,
    samples: [
      { id: 401, site: 'laramidia', grade: 3, day: 1, degraded: false },
      { id: 402, site: 'laramidia', grade: 2, day: 2, degraded: false }
    ]
  });
  const thirdCp = buildConnectedPark(33, { money: 1000 });
  const store = createEconomyStore([
    { id: BUYER_ID, name: 'Buyer', checkpoint: buyerCp },
    { id: SELLER_ID, name: 'Seller', checkpoint: sellerCp },
    { id: FREIGHT_ID, name: 'Third Party', checkpoint: thirdCp }
  ]);
  const runtime = createRuntime({ store, now: () => 0 });

  // Unauthorized access
  await assert.rejects(runtime.exchange('invalid', WORLD_ID), { status: 401 });
  await assert.rejects(runtime.proposals(OUTSIDER_ID, WORLD_ID), { status: 404 });

  // Buyer proposes a buy trade
  const p1 = await runtime.proposalCommand(BUYER_ID, WORLD_ID, {
    type: 'create',
    counterpartyId: SELLER_ID,
    direction: 'buy',
    site: 'laramidia',
    minGrade: 2,
    quantity: 1,
    unitPrice: 200,
    note: 'Offering 200'
  });

  // Third party cannot see the private proposal (INV-14 / INV-07)
  const thirdView = await runtime.proposals(FREIGHT_ID, WORLD_ID);
  assert.equal(thirdView.proposals.length, 0);
  await assert.rejects(
    runtime.proposalCommand(FREIGHT_ID, WORLD_ID, { type: 'accept', proposalId: p1.proposalId, sampleIds: [401] }),
    { status: 404 }
  );

  // Seller counters with sample reservation & higher price -> supersedes p1 and refunds buyer escrow
  const p2 = await runtime.proposalCommand(SELLER_ID, WORLD_ID, {
    type: 'counter',
    proposalId: p1.proposalId,
    unitPrice: 240,
    sampleIds: [401],
    note: 'Grade 3 sample worth 240'
  });
  assert.equal(p2.parentId, p1.proposalId);
  assert.equal(p2.status, 'open');

  // Reserved sample 401 should be excluded from seller's exchange mySamples
  const sellerEx = await runtime.exchange(SELLER_ID, WORLD_ID);
  assert.deepEqual(sellerEx.mySamples.map(s => s.id), [402]);

  // Superseded p1 cannot be accepted, countered, or cancelled
  await assert.rejects(
    runtime.proposalCommand(SELLER_ID, WORLD_ID, { type: 'accept', proposalId: p1.proposalId, sampleIds: [402] }),
    { status: 409 }
  );
  await assert.rejects(
    runtime.proposalCommand(BUYER_ID, WORLD_ID, { type: 'cancel', proposalId: p1.proposalId }),
    { status: 409 }
  );

  // Buyer accepts counteroffer p2 -> fulfills and creates shipment
  const accepted = await runtime.proposalCommand(BUYER_ID, WORLD_ID, {
    type: 'accept',
    proposalId: p2.proposalId
  });
  assert.equal(accepted.status, 'fulfilled');
  assert.equal(accepted.shipmentIds.length, 1);

  const q = freightQuote(WORLD_ID, SELLER_ID, BUYER_ID, 'amber');
  assert.equal(accepted.ownPark.s.money, 4000 - (240 + q.fee + directFee(240)));
});

test('lobby.mjs economy RPCs, http.cjs routes, and api.mjs client methods wire parameters accurately', async () => {
  const calls = [];
  const lobby = createLobby({
    url: 'https://test.example',
    publishableKey: 'sb_publishable_test',
    secretKey: 'sb_secret_test',
    fetchImpl: async (url, opts) => {
      calls.push({ path: url.pathname, search: url.searchParams, body: opts.body ? JSON.parse(opts.body) : null });
      return Response.json({ ok: true });
    }
  });

  await lobby.listPurchaseOrders(WORLD_ID);
  assert.equal(calls.at(-1).path, '/rest/v1/live_purchase_orders');
  assert.equal(calls.at(-1).search.get('world_id'), 'eq.' + WORLD_ID);
  assert.equal(calls.at(-1).search.get('order'), 'created_at.desc');
  assert.equal(calls.at(-1).search.get('limit'), '200');

  await lobby.listProposals(WORLD_ID, BUYER_ID);
  assert.equal(calls.at(-1).search.get('or'), `(proposer_id.eq.${BUYER_ID},recipient_id.eq.${BUYER_ID})`);

  await lobby.listWorldObligationsForReputation(WORLD_ID);
  assert.equal(calls.at(-1).search.get('select'), 'buyer_id,seller_id,status,quantity_delivered,unit_price,resolved_at,due_at');
  assert.equal(calls.at(-1).search.get('limit'), '500');

  await lobby.createPurchaseOrder(WORLD_ID, BUYER_ID, 3, 20, {}, {
    site: 'morrison', minGrade: 2, allowDegraded: false, quantity: 2,
    maxUnitPrice: 100, maxFreightPerUnit: 30, expiresHours: 48, idempotencyKey: 'k1'
  });
  assert.equal(calls.at(-1).path, '/rest/v1/rpc/live_create_purchase_order');
  assert.equal(calls.at(-1).body.p_max_freight_per_unit, 30);
  assert.equal(calls.at(-1).body.p_expires_hours, 48);

  await lobby.fillPurchaseOrder(WORLD_ID, SELLER_ID, WORLD_ID, 4, 21, {}, [11, 12], 95, 'k2');
  assert.equal(calls.at(-1).path, '/rest/v1/rpc/live_fill_purchase_order');
  assert.deepEqual(calls.at(-1).body.p_sample_ids, [11, 12]);
  assert.equal(calls.at(-1).body.p_unit_price, 95);

  await lobby.respondProposal(WORLD_ID, BUYER_ID, WORLD_ID, 'counter', 5, 22, null, { unitPrice: 120, site: undefined });
  assert.equal(calls.at(-1).path, '/rest/v1/rpc/live_respond_proposal');
  assert.equal(calls.at(-1).body.p_site, null);

  await lobby.supplyAction(WORLD_ID, BUYER_ID, 'propose', 6, 23, null, { buyerId: BUYER_ID, sellerId: SELLER_ID, quantityPerDelivery: 2 });
  assert.equal(calls.at(-1).path, '/rest/v1/rpc/live_supply_action');
  assert.equal(calls.at(-1).body.p_quantity_per_delivery, 2);

  await lobby.reconcileEconomy(WORLD_ID, BUYER_ID);
  assert.equal(calls.at(-1).path, '/rest/v1/rpc/live_reconcile_economy');

  // Test http.cjs route dispatch directly without binding a TCP port
  const httpCalls = [];
  const runtimeStub = {
    exchange: async (t, id) => { httpCalls.push(['exchange', t, id]); return { bids: [] }; },
    exchangeCommand: async (t, id, b) => { httpCalls.push(['exchangeCommand', t, id, b]); return { orderId: 'o1' }; },
    proposals: async (t, id) => { httpCalls.push(['proposals', t, id]); return { proposals: [] }; },
    proposalCommand: async (t, id, b) => { httpCalls.push(['proposalCommand', t, id, b]); return { proposalId: 'p1' }; },
    supply: async (t, id) => { httpCalls.push(['supply', t, id]); return { agreements: [] }; },
    supplyCommand: async (t, id, b) => { httpCalls.push(['supplyCommand', t, id, b]); return { agreementId: 'a1' }; },
    economy: async (t, id) => { httpCalls.push(['economy', t, id]); return { playerToPlayerValue: 0 }; }
  };
  const server = createServer({ lobby: {}, runtime: runtimeStub });

  async function invoke(method, url, body, auth = 'Bearer tok') {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = method;
    req.url = url;
    req.headers = { ...(auth ? { authorization: auth } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
    let status = 200;
    const chunks = [];
    const res = new Writable({ write(c, _e, cb) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)); cb(); } });
    res.setHeader = () => {};
    res.writeHead = code => { status = code; };
    await new Promise(resolve => {
      res.end = c => { if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)); resolve(); };
      server.emit('request', req, res);
    });
    return { status, json: chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null };
  }

  assert.equal((await invoke('GET', `/worlds/${WORLD_ID}/exchange`, null, null)).status, 401);
  assert.equal((await invoke('POST', `/worlds/${WORLD_ID}/economy`, { x: 1 })).status, 404);
  assert.deepEqual((await invoke('GET', `/worlds/${WORLD_ID}/exchange`)).json, { bids: [] });
  assert.deepEqual((await invoke('POST', `/worlds/${WORLD_ID}/exchange`, { type: 'createOrder' })).json, { orderId: 'o1' });
  assert.deepEqual((await invoke('GET', `/worlds/${WORLD_ID}/proposals`)).json, { proposals: [] });
  assert.deepEqual((await invoke('POST', `/worlds/${WORLD_ID}/proposals`, { type: 'create' })).json, { proposalId: 'p1' });
  assert.deepEqual((await invoke('GET', `/worlds/${WORLD_ID}/supply`)).json, { agreements: [] });
  assert.deepEqual((await invoke('POST', `/worlds/${WORLD_ID}/supply`, { type: 'propose' })).json, { agreementId: 'a1' });
  assert.deepEqual((await invoke('GET', `/worlds/${WORLD_ID}/economy`)).json, { playerToPlayerValue: 0 });
  assert.equal(httpCalls.length, 7);

  // Test src/live/api.mjs client methods
  const { createApi } = await import('../src/live/api.mjs');
  const apiCalls = [];
  const api = createApi(
    { supabaseUrl: 'https://supa.example', publishableKey: 'pub', lobbyUrl: 'https://lobby.example', simulationUrl: 'https://sim.example' },
    async (url, opts) => {
      apiCalls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
      if (url.includes('token?grant_type=password')) return Response.json({ access_token: 'jwt-1', user: { id: BUYER_ID } });
      return Response.json({ ok: true });
    }
  );
  await api.signIn('a@b.c', 'secret');
  await api.exchange(WORLD_ID);
  await api.exchangeCommand(WORLD_ID, { type: 'createOrder' });
  await api.proposals(WORLD_ID);
  await api.proposalCommand(WORLD_ID, { type: 'create' });
  await api.supply(WORLD_ID);
  await api.supplyCommand(WORLD_ID, { type: 'propose' });
  await api.economy(WORLD_ID);
  assert.equal(apiCalls.slice(1).map(c => c.method + ' ' + new URL(c.url).pathname).join(','),
    `GET /worlds/${WORLD_ID}/exchange,POST /worlds/${WORLD_ID}/exchange,GET /worlds/${WORLD_ID}/proposals,POST /worlds/${WORLD_ID}/proposals,GET /worlds/${WORLD_ID}/supply,POST /worlds/${WORLD_ID}/supply,GET /worlds/${WORLD_ID}/economy`);

  await lobby.listActiveAmberLocks(WORLD_ID, SELLER_ID);
  assert.equal(calls.at(-2).path, '/rest/v1/live_sale_offers');
  assert.equal(calls.at(-1).path, '/rest/v1/live_asset_reservations');

  await lobby.isAmberLocked(WORLD_ID, SELLER_ID, 42);
  assert.equal(calls.at(-2).search.get('animal_id'), 'eq.42');
  assert.equal(calls.at(-1).search.get('asset_id'), 'eq.42');

  await lobby.getSupplyAgreement(WORLD_ID, BUYER_ID, WORLD_ID);
  assert.equal(calls.at(-1).path, '/rest/v1/live_supply_agreements');
  assert.equal(calls.at(-1).search.get('id'), 'eq.' + WORLD_ID);

  await lobby.getSupplyObligation(WORLD_ID, BUYER_ID, WORLD_ID);
  assert.equal(calls.at(-1).path, '/rest/v1/live_supply_obligations');
  assert.equal(calls.at(-1).search.get('id'), 'eq.' + WORLD_ID);

  await lobby.getActiveSupplyObligation(WORLD_ID, WORLD_ID);
  assert.equal(calls.at(-1).path, '/rest/v1/live_supply_obligations');
  assert.equal(calls.at(-1).search.get('status'), 'in.(funding_required,funded)');

  await lobby.listWorldOpenProposalEscrow(WORLD_ID);
  assert.equal(calls.at(-1).path, '/rest/v1/live_commercial_proposals');
  assert.equal(calls.at(-1).search.get('select'), 'escrow_amount,status');

  await lobby.countWorldActiveAgreements(WORLD_ID);
  assert.equal(calls.at(-1).path, '/rest/v1/live_supply_agreements');
  assert.equal(calls.at(-1).search.get('select'), 'id,status');
});

test('researchExtract is rejected with 409 on listed or reserved amber samples', async () => {
  const buyerCp = buildConnectedPark(41, { money: 4000 });
  const sellerCp = buildConnectedPark(42, {
    money: 4000,
    samples: [
      { id: 501, site: 'morrison', grade: 2, day: 1, degraded: false },
      { id: 502, site: 'morrison', grade: 3, day: 2, degraded: false },
      { id: 503, site: 'morrison', grade: 2, day: 3, degraded: false }
    ]
  });
  const store = createEconomyStore([
    { id: BUYER_ID, name: 'Buyer', checkpoint: buyerCp },
    { id: SELLER_ID, name: 'Seller', checkpoint: sellerCp }
  ]);
  const runtime = createRuntime({ store, now: () => 0 });

  // List sample 501 on market
  await runtime.marketCommand(SELLER_ID, WORLD_ID, { type: 'listAmber', sampleId: 501, price: 150 });
  await assert.rejects(
    runtime.command(SELLER_ID, WORLD_ID, { type: 'researchExtract', sampleId: 501 }),
    { status: 409 }
  );

  // Reserve sample 502 in a seller-initiated proposal
  await runtime.proposalCommand(SELLER_ID, WORLD_ID, {
    type: 'create',
    counterpartyId: BUYER_ID,
    direction: 'sell',
    site: 'morrison',
    minGrade: 2,
    quantity: 1,
    unitPrice: 200,
    sampleIds: [502]
  });
  await assert.rejects(
    runtime.command(SELLER_ID, WORLD_ID, { type: 'researchExtract', sampleId: 502 }),
    { status: 409 }
  );

  // Unlocked sample 503 can still be extracted
  const extracted = await runtime.command(SELLER_ID, WORLD_ID, { type: 'researchExtract', sampleId: 503 });
  assert.equal(extracted.result.ok, true);

  // Also verify store.listActiveAmberLocks path is respected when provided
  store.listActiveAmberLocks = async () => [503];
  await assert.rejects(
    runtime.command(SELLER_ID, WORLD_ID, { type: 'researchExtract', sampleId: 503 }),
    { status: 409 }
  );
});

test('non-array sampleIds on proposalCommand accept returns 400 and proposals exposes member regions & mySamples', async () => {
  const buyerCp = buildConnectedPark(51, { money: 4000 });
  const sellerCp = buildConnectedPark(52, {
    money: 2000,
    samples: [
      { id: 601, site: 'gobi', grade: 2, day: 1, degraded: false },
      { id: 602, site: 'gobi', grade: 3, day: 2, degraded: false }
    ]
  });
  const store = createEconomyStore([
    { id: BUYER_ID, name: 'Buyer', checkpoint: buyerCp },
    { id: SELLER_ID, name: 'Seller', checkpoint: sellerCp }
  ]);
  const runtime = createRuntime({ store, now: () => 0 });

  const created = await runtime.proposalCommand(SELLER_ID, WORLD_ID, {
    type: 'create',
    counterpartyId: BUYER_ID,
    direction: 'sell',
    site: 'gobi',
    minGrade: 2,
    quantity: 1,
    unitPrice: 180,
    sampleIds: [601]
  });

  const sellerProposals = await runtime.proposals(SELLER_ID, WORLD_ID);
  assert.equal(sellerProposals.members.length, 1);
  assert.ok(sellerProposals.members[0].region);
  assert.deepEqual(sellerProposals.mySamples.map(s => s.id), [602]);

  await assert.rejects(
    runtime.proposalCommand(BUYER_ID, WORLD_ID, {
      type: 'accept',
      proposalId: created.proposalId,
      sampleIds: '601'
    }),
    { status: 400 }
  );
});

test('cancelling proposals and supply agreements succeeds when counterparty has departed w.parks', async () => {
  const buyerCp = buildConnectedPark(61, { money: 5000 });
  const sellerCp = buildConnectedPark(62, {
    money: 2000,
    samples: [{ id: 701, site: 'morrison', grade: 2, day: 1, degraded: false }]
  });
  const thirdCp = buildConnectedPark(63, { money: 2000 });
  const store = createEconomyStore([
    { id: BUYER_ID, name: 'Buyer', checkpoint: buyerCp },
    { id: SELLER_ID, name: 'Seller', checkpoint: sellerCp },
    { id: FREIGHT_ID, name: 'Observer', checkpoint: thirdCp }
  ]);
  const runtime = createRuntime({ store, now: () => 0 });

  // Buyer creates escrowed proposal + buyer creates supply agreement; seller creates 0-escrow proposal
  const buyerProp = await runtime.proposalCommand(BUYER_ID, WORLD_ID, {
    type: 'create',
    counterpartyId: SELLER_ID,
    direction: 'buy',
    site: 'morrison',
    minGrade: 2,
    quantity: 1,
    unitPrice: 150
  });
  const sellerProp = await runtime.proposalCommand(SELLER_ID, WORLD_ID, {
    type: 'create',
    counterpartyId: BUYER_ID,
    direction: 'sell',
    site: 'morrison',
    minGrade: 2,
    quantity: 1,
    unitPrice: 160,
    sampleIds: [701]
  });
  const agProposed = await runtime.supplyCommand(BUYER_ID, WORLD_ID, {
    type: 'propose',
    counterpartyId: SELLER_ID,
    direction: 'buy',
    site: 'morrison',
    minGrade: 2,
    quantityPerDelivery: 1,
    unitPrice: 150,
    intervalHours: 24,
    graceHours: 6,
    totalDeliveries: 2,
    allowPartial: false
  });
  const agActive = await runtime.supplyCommand(BUYER_ID, WORLD_ID, {
    type: 'propose',
    counterpartyId: SELLER_ID,
    direction: 'buy',
    site: 'morrison',
    minGrade: 2,
    quantityPerDelivery: 1,
    unitPrice: 150,
    intervalHours: 24,
    graceHours: 6,
    totalDeliveries: 2,
    allowPartial: false
  });
  const agAccepted = await runtime.supplyCommand(SELLER_ID, WORLD_ID, {
    type: 'accept',
    agreementId: agActive.agreementId
  });
  await runtime.supplyCommand(BUYER_ID, WORLD_ID, {
    type: 'fund',
    obligationId: agAccepted.obligationId
  });

  // Seller leaves the world
  store.removeMember(SELLER_ID);

  // Buyer can still cancel buyer-initiated escrowed proposal and get full refund
  const cancelledBuyerProp = await runtime.proposalCommand(BUYER_ID, WORLD_ID, {
    type: 'cancel',
    proposalId: buyerProp.proposalId
  });
  assert.equal(cancelledBuyerProp.status, 'cancelled');

  // Buyer can reject seller-initiated 0-escrow proposal even though seller departed
  const rejectedSellerProp = await runtime.proposalCommand(BUYER_ID, WORLD_ID, {
    type: 'reject',
    proposalId: sellerProp.proposalId
  });
  assert.equal(rejectedSellerProp.status, 'rejected');

  // Buyer can cancel both proposed and active (funded) supply agreements after seller departed
  const cancelledProposedAg = await runtime.supplyCommand(BUYER_ID, WORLD_ID, {
    type: 'cancel',
    agreementId: agProposed.agreementId
  });
  assert.equal(cancelledProposedAg.status, 'cancelled');

  const cancelledActiveAg = await runtime.supplyCommand(BUYER_ID, WORLD_ID, {
    type: 'cancel',
    agreementId: agActive.agreementId
  });
  assert.equal(cancelledActiveAg.status, 'cancelled');
  assert.equal(cancelledActiveAg.ownPark.s.money, 5000);
});
