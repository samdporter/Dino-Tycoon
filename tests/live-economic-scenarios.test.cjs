const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const { DIG_SITES, freightQuote } = require('../server/live/geography.cjs');
const { quote: shipmentQuote, stageCollection, shipmentView } = require('../server/live/shipments.cjs');
const {
  exchangeFee,
  validateOrderTerms,
  stageCreateOrder,
  stageFillOrder,
  stageCancelOrder,
  orderBookView
} = require('../server/live/exchange.cjs');
const {
  directFee,
  validateProposalTerms,
  stageCreateProposal,
  stageAcceptProposal,
  stageRefundProposal,
  proposalView
} = require('../server/live/proposals.cjs');
const {
  validateAgreementTerms,
  obligationEscrow,
  stageFundObligation,
  stageDeliverObligation,
  computeReputation
} = require('../server/live/supply-agreements.cjs');
const { summarizeEconomy } = require('../server/live/economy-ledger.cjs');

const BASE_SAVE = createPark({ seed: 42 }).checkpoint();
const BASE_TS = Date.parse('2026-12-06T12:00:00Z');
const HOUR_MS = 60 * 60 * 1000;

const playerUuid = index => `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const worldUuid = index => `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const parkState = park => JSON.parse(park.checkpoint()).s;

/**
 * Deterministic in-memory world harness exercising the real server modules
 * (exchange, proposals, supply-agreements, shipments, geography, economy-ledger, park).
 */
class SimWorld {
  constructor(worldId, players) {
    this.worldId = worldId;
    this.now = BASE_TS;
    this.seq = 0;
    this.parks = new Map();
    this.orders = [];
    this.sellOffers = [];
    this.fills = [];
    this.proposals = [];
    this.agreements = [];
    this.obligations = [];
    this.shipments = [];
    this.events = [];
    this.reservations = new Map(); // `${sellerId}:${sampleId}` -> sourceId
    this.initialMoney = 0;
    this.initialSamples = 0;

    for (const spec of players) {
      const save = JSON.parse(BASE_SAVE);
      save.s.liveIdentity = spec.id;
      save.s.money = spec.money;
      save.s.research.samples = spec.samples.map(s => ({ ...s }));
      if (spec.cryoLevel) {
        save.s.research.equipment = { ...(save.s.research.equipment || {}), cryo_store: spec.cryoLevel };
      }
      const park = createPark({ save: JSON.stringify(save), identity: spec.id });
      this.parks.set(spec.id, { id: spec.id, name: spec.name, role: spec.role, park });
      this.initialMoney += spec.money;
      this.initialSamples += spec.samples.length;
    }
  }

  nextId(prefix) {
    this.seq += 1;
    return `${prefix}-${String(this.seq).padStart(6, '0')}`;
  }

  isoNow(offsetMs = 0) {
    return new Date(this.now + offsetMs).toISOString();
  }

  advanceTime(ms) {
    this.now += ms;
  }

  parkOf(playerId) {
    const entry = this.parks.get(playerId);
    assert.ok(entry, `Missing player ${playerId}`);
    return entry.park;
  }

  moneyOf(playerId) {
    return parkState(this.parkOf(playerId)).money;
  }

  samplesOf(playerId) {
    return parkState(this.parkOf(playerId)).research.samples;
  }

  unreservedSamplesOf(playerId, filterFn = () => true) {
    const listedIds = new Set(
      this.sellOffers.filter(o => o.seller_id === playerId && o.status === 'open').map(o => o.animal_id)
    );
    return this.samplesOf(playerId).filter(
      s => !this.reservations.has(`${playerId}:${s.id}`) && !listedIds.has(s.id) && filterFn(s)
    );
  }

  recordEvent(ev) {
    this.events.push({
      id: this.nextId('ev'),
      created_at: this.isoNow(),
      ...ev
    });
  }

  createSellAsk(sellerId, sampleId, price) {
    assert.ok(!this.reservations.has(`${sellerId}:${sampleId}`), 'Cannot list reserved sample');
    const sample = this.samplesOf(sellerId).find(s => s.id === sampleId);
    assert.ok(sample, `Missing sample ${sampleId} for ask`);
    const offer = {
      id: this.nextId('ask'),
      seller_id: sellerId,
      animal_id: sampleId,
      asset_kind: 'amber',
      price,
      status: 'open',
      asset_metadata: {
        site: sample.site,
        grade: sample.grade,
        day: sample.day,
        degraded: Boolean(sample.degraded)
      },
      created_at: this.isoNow()
    };
    this.sellOffers.push(offer);
    return offer;
  }

  createOrder(buyerId, input) {
    const terms = validateOrderTerms(input);
    const { buyer: staged } = stageCreateOrder({ buyer: this.parkOf(buyerId), terms });
    this.parks.get(buyerId).park = staged;

    const order = {
      id: this.nextId('po'),
      buyer_id: buyerId,
      site: terms.site,
      min_grade: terms.minGrade,
      allow_degraded: terms.allowDegraded,
      quantity: terms.quantity,
      filled_quantity: 0,
      max_unit_price: terms.maxUnitPrice,
      max_freight_per_unit: terms.maxFreightPerUnit,
      max_fee_per_unit: terms.maxFeePerUnit,
      escrow_total: terms.escrowTotal,
      escrow_remaining: terms.escrowTotal,
      status: 'open',
      expires_at: this.isoNow(terms.expiresHours * HOUR_MS),
      created_at: this.isoNow()
    };
    this.orders.push(order);
    this.recordEvent({
      event_type: 'po_escrow_lock',
      actor_id: buyerId,
      buyer_id: buyerId,
      amount: terms.escrowTotal,
      flow_type: 'escrow_lock'
    });
    return order;
  }

  fillOrder(sellerId, orderId, sampleIds, unitPrice) {
    const order = this.orders.find(o => o.id === orderId);
    assert.ok(order && order.status === 'open', `Order ${orderId} is not open`);
    assert.ok(Date.parse(order.expires_at) > this.now, `Order ${orderId} is expired`);
    for (const sid of sampleIds) {
      assert.ok(!this.reservations.has(`${sellerId}:${sid}`), 'Reserved sample cannot fill PO');
    }

    const q = shipmentQuote(this.worldId, sellerId, order.buyer_id, 'amber');
    assert.ok(q, 'Missing freight quote');
    const result = stageFillOrder({
      seller: this.parkOf(sellerId),
      buyer: this.parkOf(order.buyer_id),
      order,
      sampleIds,
      unitPrice,
      freightPerUnit: q.fee
    });

    this.parks.get(sellerId).park = result.seller;
    this.parks.get(order.buyer_id).park = result.buyer;

    const qty = sampleIds.length;
    const releasedEscrow = qty * (order.max_unit_price + order.max_freight_per_unit + order.max_fee_per_unit);
    order.filled_quantity += qty;
    order.escrow_remaining -= releasedEscrow;
    if (order.filled_quantity === order.quantity) order.status = 'filled';

    const fillId = this.nextId('fill');
    const arrivesAt = this.isoNow(q.deliveryMinutes * 60 * 1000);
    const shipmentIds = [];
    for (const sample of result.samples) {
      const sh = {
        id: this.nextId('sh'),
        seller_id: sellerId,
        buyer_id: order.buyer_id,
        kind: 'amber',
        cargo: sample,
        price: unitPrice,
        fee: q.fee,
        km: q.km,
        dispatched_at: this.isoNow(),
        arrives_at: arrivesAt,
        collected_at: null,
        carrier_id: null,
        carrier_paid_at: null,
        source_kind: 'order_fill',
        source_id: fillId
      };
      this.shipments.push(sh);
      shipmentIds.push(sh.id);
    }

    const fill = {
      id: fillId,
      order_id: order.id,
      buyer_id: order.buyer_id,
      seller_id: sellerId,
      quantity: qty,
      unit_price: unitPrice,
      subtotal: result.subtotal,
      freight_fee: result.freightTotal,
      commercial_fee: result.commercialFee,
      buyer_refund: result.buyerRefund,
      site: result.samples[0].site,
      shipment_ids: shipmentIds,
      created_at: this.isoNow()
    };
    this.fills.push(fill);

    this.recordEvent({
      event_type: 'po_fill',
      actor_id: order.buyer_id,
      counterparty_id: sellerId,
      buyer_id: order.buyer_id,
      seller_id: sellerId,
      amount: result.subtotal,
      flow_type: 'transfer'
    });
    this.recordEvent({
      event_type: 'commercial_fee',
      actor_id: order.buyer_id,
      buyer_id: order.buyer_id,
      amount: result.commercialFee,
      flow_type: 'sink'
    });
    this.recordEvent({
      event_type: 'freight_fee',
      actor_id: order.buyer_id,
      buyer_id: order.buyer_id,
      amount: result.freightTotal,
      flow_type: 'sink'
    });
    if (result.buyerRefund > 0) {
      this.recordEvent({
        event_type: 'po_escrow_refund',
        actor_id: order.buyer_id,
        buyer_id: order.buyer_id,
        amount: result.buyerRefund,
        flow_type: 'escrow_release'
      });
    }
    return fill;
  }

  cancelOrder(buyerId, orderId) {
    const order = this.orders.find(o => o.id === orderId && o.buyer_id === buyerId && o.status === 'open');
    assert.ok(order, `Cannot cancel order ${orderId}`);
    const { buyer: staged, refund } = stageCancelOrder({ buyer: this.parkOf(buyerId), order });
    this.parks.get(buyerId).park = staged;
    order.status = 'cancelled';
    order.escrow_remaining = 0;
    this.recordEvent({
      event_type: 'po_cancel_refund',
      actor_id: buyerId,
      buyer_id: buyerId,
      amount: refund,
      flow_type: 'escrow_release'
    });
    return refund;
  }

  createProposal(proposerId, input) {
    const terms = validateProposalTerms(input);
    const buyerId = terms.direction === 'buy' ? proposerId : terms.counterpartyId;
    const sellerId = terms.direction === 'sell' ? proposerId : terms.counterpartyId;
    if (terms.direction === 'sell') {
      for (const sid of terms.sampleIds) {
        assert.ok(!this.reservations.has(`${sellerId}:${sid}`), 'Sample already reserved');
      }
    }
    const q = shipmentQuote(this.worldId, sellerId, buyerId, 'amber');
    assert.ok(q, 'Missing freight quote for proposal');

    const { proposer: staged, escrowAmount, commercialFee, freightPerUnit } = stageCreateProposal({
      proposer: this.parkOf(proposerId),
      buyerId,
      sellerId,
      terms,
      freightPerUnit: q.fee
    });
    this.parks.get(proposerId).park = staged;

    const propId = this.nextId('prop');
    const prop = {
      id: propId,
      thread_id: propId,
      parent_id: null,
      version: 1,
      proposer_id: proposerId,
      recipient_id: terms.counterpartyId,
      buyer_id: buyerId,
      seller_id: sellerId,
      direction: terms.direction,
      site: terms.site,
      min_grade: terms.minGrade,
      allow_degraded: terms.allowDegraded,
      quantity: terms.quantity,
      unit_price: terms.unitPrice,
      freight_per_unit: freightPerUnit,
      commercial_fee: commercialFee,
      escrow_amount: escrowAmount,
      sample_ids: [...terms.sampleIds],
      note: terms.note,
      status: 'open',
      expires_at: this.isoNow(terms.expiresHours * HOUR_MS),
      created_at: this.isoNow()
    };
    this.proposals.push(prop);

    if (terms.direction === 'sell') {
      for (const sid of terms.sampleIds) {
        this.reservations.set(`${sellerId}:${sid}`, propId);
      }
    } else {
      this.recordEvent({
        event_type: 'proposal_escrow_lock',
        actor_id: buyerId,
        counterparty_id: sellerId,
        buyer_id: buyerId,
        seller_id: sellerId,
        amount: escrowAmount,
        flow_type: 'escrow_lock'
      });
    }
    return prop;
  }

  acceptProposal(actorId, proposalId, sampleIds) {
    const prop = this.proposals.find(p => p.id === proposalId && p.status === 'open');
    assert.ok(prop && prop.recipient_id === actorId, `Cannot accept proposal ${proposalId}`);
    assert.ok(Date.parse(prop.expires_at) > this.now, `Proposal ${proposalId} expired`);

    const chosenIds = prop.direction === 'sell' ? prop.sample_ids : sampleIds;
    const res = stageAcceptProposal({
      seller: this.parkOf(prop.seller_id),
      buyer: this.parkOf(prop.buyer_id),
      proposal: prop,
      sampleIds: chosenIds
    });
    this.parks.get(prop.seller_id).park = res.seller;
    this.parks.get(prop.buyer_id).park = res.buyer;

    for (const sid of chosenIds) {
      if (this.reservations.get(`${prop.seller_id}:${sid}`) === prop.id) {
        this.reservations.delete(`${prop.seller_id}:${sid}`);
      }
    }
    prop.status = 'fulfilled';

    const q = shipmentQuote(this.worldId, prop.seller_id, prop.buyer_id, 'amber');
    const arrivesAt = this.isoNow(q.deliveryMinutes * 60 * 1000);
    const shipmentIds = [];
    for (const sample of res.samples) {
      const sh = {
        id: this.nextId('sh'),
        seller_id: prop.seller_id,
        buyer_id: prop.buyer_id,
        kind: 'amber',
        cargo: sample,
        price: prop.unit_price,
        fee: prop.freight_per_unit,
        km: q.km,
        dispatched_at: this.isoNow(),
        arrives_at: arrivesAt,
        collected_at: null,
        source_kind: 'proposal',
        source_id: prop.id
      };
      this.shipments.push(sh);
      shipmentIds.push(sh.id);
    }

    this.fills.push({
      id: this.nextId('pfill'),
      proposal_id: prop.id,
      buyer_id: prop.buyer_id,
      seller_id: prop.seller_id,
      quantity: prop.quantity,
      unit_price: prop.unit_price,
      subtotal: res.subtotal,
      site: res.samples[0].site,
      created_at: this.isoNow()
    });

    this.recordEvent({
      event_type: 'proposal_fill',
      actor_id: prop.buyer_id,
      counterparty_id: prop.seller_id,
      buyer_id: prop.buyer_id,
      seller_id: prop.seller_id,
      amount: res.subtotal,
      flow_type: 'transfer'
    });
    this.recordEvent({
      event_type: 'commercial_fee',
      actor_id: prop.buyer_id,
      buyer_id: prop.buyer_id,
      amount: res.commercialFee,
      flow_type: 'sink'
    });
    this.recordEvent({
      event_type: 'freight_fee',
      actor_id: prop.buyer_id,
      buyer_id: prop.buyer_id,
      amount: res.freightTotal,
      flow_type: 'sink'
    });
    return shipmentIds;
  }

  rejectProposal(actorId, proposalId) {
    const prop = this.proposals.find(p => p.id === proposalId && p.status === 'open');
    assert.ok(prop && prop.recipient_id === actorId, `Cannot reject proposal ${proposalId}`);
    if (prop.escrow_amount > 0) {
      const { buyer: staged, refund } = stageRefundProposal({
        buyer: this.parkOf(prop.buyer_id),
        escrowAmount: prop.escrow_amount
      });
      this.parks.get(prop.buyer_id).park = staged;
      this.recordEvent({
        event_type: 'proposal_escrow_refund',
        actor_id: prop.buyer_id,
        counterparty_id: prop.seller_id,
        buyer_id: prop.buyer_id,
        seller_id: prop.seller_id,
        amount: refund,
        flow_type: 'escrow_release'
      });
    } else {
      for (const sid of prop.sample_ids) {
        if (this.reservations.get(`${prop.seller_id}:${sid}`) === prop.id) {
          this.reservations.delete(`${prop.seller_id}:${sid}`);
        }
      }
    }
    prop.status = 'rejected';
  }

  proposeAgreement(proposerId, input) {
    const terms = validateAgreementTerms(input);
    const buyerId = terms.direction === 'buy' ? proposerId : terms.counterpartyId;
    const sellerId = terms.direction === 'sell' ? proposerId : terms.counterpartyId;
    const ag = {
      id: this.nextId('ag'),
      proposer_id: proposerId,
      buyer_id: buyerId,
      seller_id: sellerId,
      site: terms.site,
      min_grade: terms.minGrade,
      allow_degraded: terms.allowDegraded,
      quantity_per_delivery: terms.quantityPerDelivery,
      unit_price: terms.unitPrice,
      interval_hours: terms.intervalHours,
      grace_hours: terms.graceHours,
      total_deliveries: terms.totalDeliveries,
      completed_deliveries: 0,
      allow_partial: terms.allowPartial,
      status: 'proposed',
      created_at: this.isoNow()
    };
    this.agreements.push(ag);
    return ag;
  }

  acceptAgreement(actorId, agreementId) {
    const ag = this.agreements.find(a => a.id === agreementId && a.status === 'proposed');
    assert.ok(ag && ag.proposer_id !== actorId && (actorId === ag.buyer_id || actorId === ag.seller_id));
    const q = freightQuote(this.worldId, ag.seller_id, ag.buyer_id, 'amber');
    const { feePerUnit, escrowRequired } = obligationEscrow({
      quantity: ag.quantity_per_delivery,
      unitPrice: ag.unit_price,
      freightPerUnit: q.fee
    });
    ag.status = 'active';
    const dueMs = ag.interval_hours * HOUR_MS;
    const ob = {
      id: this.nextId('ob'),
      agreement_id: ag.id,
      buyer_id: ag.buyer_id,
      seller_id: ag.seller_id,
      period_number: 1,
      quantity: ag.quantity_per_delivery,
      delivered_quantity: 0,
      unit_price: ag.unit_price,
      freight_per_unit: q.fee,
      fee_per_unit: feePerUnit,
      escrow_required: escrowRequired,
      escrow_remaining: 0,
      status: 'funding_required',
      due_at: this.isoNow(dueMs),
      grace_until: this.isoNow(dueMs + ag.grace_hours * HOUR_MS),
      fulfilled_at: null,
      subtotal: 0
    };
    this.obligations.push(ob);
    return ob;
  }

  fundObligation(buyerId, obligationId) {
    const ob = this.obligations.find(o => o.id === obligationId && o.status === 'funding_required');
    assert.ok(ob && ob.buyer_id === buyerId);
    assert.ok(Date.parse(ob.grace_until) > this.now, 'Obligation grace expired');
    const { buyer: staged } = stageFundObligation({
      buyer: this.parkOf(buyerId),
      amount: ob.escrow_required
    });
    this.parks.get(buyerId).park = staged;
    ob.status = 'funded';
    ob.escrow_remaining = ob.escrow_required;
    this.recordEvent({
      event_type: 'supply_escrow_lock',
      actor_id: buyerId,
      counterparty_id: ob.seller_id,
      buyer_id: buyerId,
      seller_id: ob.seller_id,
      amount: ob.escrow_required,
      flow_type: 'escrow_lock'
    });
    return ob;
  }

  deliverObligation(sellerId, obligationId, sampleIds) {
    const ob = this.obligations.find(o => o.id === obligationId && o.status === 'funded');
    assert.ok(ob && ob.seller_id === sellerId);
    assert.ok(Date.parse(ob.grace_until) > this.now, 'Obligation grace expired');
    const ag = this.agreements.find(a => a.id === ob.agreement_id && a.status === 'active');
    assert.ok(ag);
    for (const sid of sampleIds) {
      assert.ok(!this.reservations.has(`${sellerId}:${sid}`), 'Reserved sample cannot deliver obligation');
    }

    const res = stageDeliverObligation({
      seller: this.parkOf(sellerId),
      buyer: this.parkOf(ob.buyer_id),
      obligation: ob,
      spec: { site: ag.site, minGrade: ag.min_grade, allowDegraded: ag.allow_degraded },
      sampleIds,
      allowPartial: ag.allow_partial
    });
    this.parks.get(sellerId).park = res.seller;
    this.parks.get(ob.buyer_id).park = res.buyer;

    const qty = sampleIds.length;
    const releasedEscrow = qty * (ob.unit_price + ob.freight_per_unit + ob.fee_per_unit);
    ob.delivered_quantity += qty;
    ob.escrow_remaining -= releasedEscrow;
    ob.subtotal += res.subtotal;

    const q = shipmentQuote(this.worldId, sellerId, ob.buyer_id, 'amber');
    const arrivesAt = this.isoNow(q.deliveryMinutes * 60 * 1000);
    const shipmentIds = [];
    for (const sample of res.samples) {
      const sh = {
        id: this.nextId('sh'),
        seller_id: sellerId,
        buyer_id: ob.buyer_id,
        kind: 'amber',
        cargo: sample,
        price: ob.unit_price,
        fee: ob.freight_per_unit,
        km: q.km,
        dispatched_at: this.isoNow(),
        arrives_at: arrivesAt,
        collected_at: null,
        source_kind: 'supply_obligation',
        source_id: ob.id
      };
      this.shipments.push(sh);
      shipmentIds.push(sh.id);
    }

    this.fills.push({
      id: this.nextId('sfill'),
      obligation_id: ob.id,
      buyer_id: ob.buyer_id,
      seller_id: sellerId,
      quantity: qty,
      unit_price: ob.unit_price,
      subtotal: res.subtotal,
      site: res.samples[0].site,
      created_at: this.isoNow()
    });

    this.recordEvent({
      event_type: 'supply_fill',
      actor_id: ob.buyer_id,
      counterparty_id: sellerId,
      buyer_id: ob.buyer_id,
      seller_id: sellerId,
      amount: res.subtotal,
      flow_type: 'transfer'
    });
    this.recordEvent({
      event_type: 'commercial_fee',
      actor_id: ob.buyer_id,
      buyer_id: ob.buyer_id,
      amount: res.commercialFee,
      flow_type: 'sink'
    });
    this.recordEvent({
      event_type: 'freight_fee',
      actor_id: ob.buyer_id,
      buyer_id: ob.buyer_id,
      amount: res.freightTotal,
      flow_type: 'sink'
    });
    if (res.buyerRefund > 0) {
      this.recordEvent({
        event_type: 'supply_escrow_refund',
        actor_id: ob.buyer_id,
        buyer_id: ob.buyer_id,
        amount: res.buyerRefund,
        flow_type: 'escrow_release'
      });
    }

    let nextOb = null;
    if (ob.delivered_quantity === ob.quantity) {
      ob.status = 'fulfilled';
      ob.fulfilled_at = this.isoNow();
      ag.completed_deliveries += 1;
      if (ag.completed_deliveries >= ag.total_deliveries) {
        ag.status = 'completed';
      } else {
        const nextDueMs = Math.max(this.now, Date.parse(ob.due_at)) + ag.interval_hours * HOUR_MS;
        nextOb = {
          id: this.nextId('ob'),
          agreement_id: ag.id,
          buyer_id: ag.buyer_id,
          seller_id: ag.seller_id,
          period_number: ob.period_number + 1,
          quantity: ag.quantity_per_delivery,
          delivered_quantity: 0,
          unit_price: ag.unit_price,
          freight_per_unit: ob.freight_per_unit,
          fee_per_unit: ob.fee_per_unit,
          escrow_required: ag.quantity_per_delivery * (ag.unit_price + ob.freight_per_unit + ob.fee_per_unit),
          escrow_remaining: 0,
          status: 'funding_required',
          due_at: new Date(nextDueMs).toISOString(),
          grace_until: new Date(nextDueMs + ag.grace_hours * HOUR_MS).toISOString(),
          fulfilled_at: null,
          subtotal: 0
        };
        this.obligations.push(nextOb);
      }
    }
    return { shipmentIds, nextObligation: nextOb };
  }

  collectShipment(buyerId, shipmentId) {
    const sh = this.shipments.find(s => s.id === shipmentId && s.buyer_id === buyerId && !s.collected_at);
    assert.ok(sh, `Missing shipment ${shipmentId}`);
    assert.ok(Date.parse(sh.arrives_at) <= this.now, `Shipment ${shipmentId} has not arrived yet`);
    const { buyer: staged } = stageCollection({
      buyer: this.parkOf(buyerId),
      shipment: sh,
      input: {}
    });
    this.parks.get(buyerId).park = staged;
    sh.collected_at = this.isoNow();
  }

  reconcile() {
    let changed = 0;
    for (const o of this.orders) {
      if (o.status === 'open' && Date.parse(o.expires_at) <= this.now) {
        if (o.escrow_remaining > 0) {
          const refund = o.escrow_remaining;
          const { buyer: staged } = stageCancelOrder({ buyer: this.parkOf(o.buyer_id), order: o });
          this.parks.get(o.buyer_id).park = staged;
          o.escrow_remaining = 0;
          this.recordEvent({
            event_type: 'po_expiry_refund',
            actor_id: o.buyer_id,
            buyer_id: o.buyer_id,
            amount: refund,
            flow_type: 'escrow_release'
          });
        }
        o.status = 'expired';
        changed += 1;
      }
    }

    for (const p of this.proposals) {
      if (p.status === 'open' && Date.parse(p.expires_at) <= this.now) {
        if (p.escrow_amount > 0) {
          const { buyer: staged, refund } = stageRefundProposal({
            buyer: this.parkOf(p.buyer_id),
            escrowAmount: p.escrow_amount
          });
          this.parks.get(p.buyer_id).park = staged;
          this.recordEvent({
            event_type: 'proposal_expiry_refund',
            actor_id: p.buyer_id,
            counterparty_id: p.seller_id,
            buyer_id: p.buyer_id,
            seller_id: p.seller_id,
            amount: refund,
            flow_type: 'escrow_release'
          });
        } else {
          for (const sid of p.sample_ids) {
            if (this.reservations.get(`${p.seller_id}:${sid}`) === p.id) {
              this.reservations.delete(`${p.seller_id}:${sid}`);
            }
          }
        }
        p.status = 'expired';
        changed += 1;
      }
    }

    for (const ob of this.obligations) {
      if ((ob.status === 'funding_required' || ob.status === 'funded') && Date.parse(ob.grace_until) <= this.now) {
        const ag = this.agreements.find(a => a.id === ob.agreement_id);
        if (ob.status === 'funding_required') {
          ob.status = 'buyer_default';
          if (ag && ag.status === 'active') ag.status = 'defaulted';
          this.recordEvent({
            event_type: 'supply_buyer_default',
            actor_id: ob.buyer_id,
            counterparty_id: ob.seller_id,
            buyer_id: ob.buyer_id,
            seller_id: ob.seller_id,
            amount: 0,
            flow_type: 'transfer'
          });
        } else {
          if (ob.escrow_remaining > 0) {
            const refund = ob.escrow_remaining;
            const { buyer: staged } = stageRefundProposal({
              buyer: this.parkOf(ob.buyer_id),
              escrowAmount: refund
            });
            this.parks.get(ob.buyer_id).park = staged;
            ob.escrow_remaining = 0;
            this.recordEvent({
              event_type: 'supply_default_refund',
              actor_id: ob.buyer_id,
              counterparty_id: ob.seller_id,
              buyer_id: ob.buyer_id,
              seller_id: ob.seller_id,
              amount: refund,
              flow_type: 'escrow_release'
            });
          }
          ob.status = 'supplier_default';
          if (ag && ag.status === 'active') ag.status = 'defaulted';
        }
        changed += 1;
      }
    }
    return changed;
  }

  economyReport() {
    return summarizeEconomy({
      events: this.events,
      orders: this.orders,
      fills: this.fills,
      agreements: this.agreements,
      obligations: this.obligations,
      proposals: this.proposals,
      parks: this.parks
    });
  }

  reputation() {
    return computeReputation(this.obligations, this.fills, [...this.parks.keys()]);
  }

  assertConservation() {
    let totalCash = 0;
    let samplesInParks = 0;
    for (const [id, entry] of this.parks) {
      const s = parkState(entry.park);
      assert.ok(Number.isSafeInteger(s.money) && s.money >= 0, `Invalid/negative balance for ${id}: ${s.money}`);
      totalCash += s.money;
      samplesInParks += s.research.samples.length;
      const sampleIdSet = new Set(s.research.samples.map(x => x.id));
      assert.equal(sampleIdSet.size, s.research.samples.length, `Duplicate sample IDs in park ${id}`);
    }

    const totalEscrow =
      this.orders.filter(o => o.status === 'open').reduce((sum, o) => sum + o.escrow_remaining, 0) +
      this.proposals.filter(p => p.status === 'open').reduce((sum, p) => sum + p.escrow_amount, 0) +
      this.obligations.filter(ob => ob.status === 'funded').reduce((sum, ob) => sum + ob.escrow_remaining, 0);

    const totalSinks = this.events.filter(e => e.flow_type === 'sink').reduce((sum, e) => sum + e.amount, 0);
    const totalFaucets = this.events.filter(e => e.flow_type === 'faucet').reduce((sum, e) => sum + e.amount, 0);

    // Exact currency conservation: deltaM = (cash + escrow) - initialMoney = faucets - sinks = -S
    assert.equal(totalCash + totalEscrow + totalSinks - totalFaucets, this.initialMoney);
    assert.equal((totalCash + totalEscrow) - this.initialMoney, totalFaucets - totalSinks);

    const samplesInTransit = this.shipments.filter(s => !s.collected_at).length;
    assert.equal(samplesInParks + samplesInTransit, this.initialSamples);

    const report = this.economyReport();
    assert.equal(report.currencySinks, totalSinks);
    assert.equal(report.escrowLocked, totalEscrow);
    return { totalCash, totalEscrow, totalSinks, samplesInParks, samplesInTransit, report };
  }
}

test('2-player cooperative loop (excavator + genetics lab) conserves assets and currency across POs, proposals, and supply agreements', () => {
  const excavatorId = playerUuid(1);
  const labId = playerUuid(2);
  const world = new SimWorld(worldUuid(2), [
    {
      id: excavatorId,
      name: 'Excavator Dig Co',
      role: 'excavator',
      money: 1000,
      samples: [
        { id: 1, site: 'morrison', grade: 2, day: 1, degraded: false },
        { id: 2, site: 'morrison', grade: 3, day: 2, degraded: false },
        { id: 3, site: 'morrison', grade: 2, day: 3, degraded: false },
        { id: 4, site: 'gobi', grade: 3, day: 4, degraded: false },
        { id: 5, site: 'morrison', grade: 2, day: 5, degraded: false },
        { id: 6, site: 'morrison', grade: 2, day: 6, degraded: false }
      ]
    },
    {
      id: labId,
      name: 'Genetics Lab',
      role: 'genetics',
      money: 5000,
      samples: []
    }
  ]);

  // 1. PO partial fill + remainder cancellation
  const po = world.createOrder(labId, {
    site: 'morrison',
    minGrade: 2,
    allowDegraded: false,
    quantity: 3,
    maxUnitPrice: 150,
    maxFreightPerUnit: 120,
    expiresHours: 24
  });
  const fill = world.fillOrder(excavatorId, po.id, [1, 2], 120);
  assert.equal(fill.subtotal, 240);
  world.cancelOrder(labId, po.id);
  assert.equal(po.status, 'cancelled');
  world.assertConservation();

  // 2. Direct proposals: seller-initiated (accepted) and buyer-initiated (rejected)
  const sellProp = world.createProposal(excavatorId, {
    counterpartyId: labId,
    direction: 'sell',
    site: 'morrison',
    minGrade: 2,
    quantity: 1,
    unitPrice: 130,
    sampleIds: [3]
  });
  assert.equal(proposalView(sellProp, world.parks, labId, world.now).canAccept, true);
  world.acceptProposal(labId, sellProp.id);

  const buyProp = world.createProposal(labId, {
    counterpartyId: excavatorId,
    direction: 'buy',
    site: 'gobi',
    minGrade: 3,
    quantity: 1,
    unitPrice: 180
  });
  world.rejectProposal(excavatorId, buyProp.id);
  assert.equal(buyProp.status, 'rejected');
  world.assertConservation();

  // 3. Recurring supply agreement (2 periods)
  const ag = world.proposeAgreement(labId, {
    counterpartyId: excavatorId,
    direction: 'buy',
    site: 'morrison',
    minGrade: 2,
    quantityPerDelivery: 1,
    unitPrice: 110,
    intervalHours: 24,
    graceHours: 6,
    totalDeliveries: 2
  });
  const ob1 = world.acceptAgreement(excavatorId, ag.id);
  world.fundObligation(labId, ob1.id);
  const del1 = world.deliverObligation(excavatorId, ob1.id, [5]);
  assert.ok(del1.nextObligation);
  world.fundObligation(labId, del1.nextObligation.id);
  world.deliverObligation(excavatorId, del1.nextObligation.id, [6]);
  assert.equal(ag.status, 'completed');

  // Advance clock and collect all shipments
  world.advanceTime(60 * 60 * 1000);
  for (const sh of world.shipments) {
    assert.equal(shipmentView(sh, world.parks, labId, world.now).canCollect, true);
    world.collectShipment(labId, sh.id);
  }

  const stateSummary = world.assertConservation();
  assert.equal(stateSummary.samplesInTransit, 0);
  assert.equal(world.samplesOf(excavatorId).length, 1); // sample #4 (gobi) never sold
  assert.equal(world.samplesOf(labId).length, 5); // 2 PO + 1 proposal + 2 supply deliveries
  assert.ok(stateSummary.totalSinks > 0);
  assert.equal(stateSummary.report.playerToPlayerValue, 240 + 130 + 220);

  const rep = world.reputation();
  assert.ok(rep.get(excavatorId).supplier.reliability > 0.5);
  assert.ok(rep.get(labId).buyer.reliability > 0.5);
});

test('4-player specialized chain verifies price discovery, HHI concentration, and fee-bound arbitrage prevention', () => {
  const excavatorId = playerUuid(1);
  const geneticsId = playerUuid(2);
  const breederId = playerUuid(3);
  const freightId = playerUuid(4);

  const world = new SimWorld(worldUuid(4), [
    {
      id: excavatorId,
      name: 'Excavator',
      role: 'excavator',
      money: 1500,
      samples: [
        { id: 1, site: 'morrison', grade: 2, day: 1, degraded: false },
        { id: 2, site: 'morrison', grade: 2, day: 2, degraded: false },
        { id: 3, site: 'morrison', grade: 3, day: 3, degraded: false },
        { id: 4, site: 'morrison', grade: 2, day: 4, degraded: false },
        { id: 5, site: 'morrison', grade: 3, day: 5, degraded: false }
      ]
    },
    { id: geneticsId, name: 'Genetics', role: 'genetics', money: 4000, samples: [] },
    { id: breederId, name: 'Breeder', role: 'breeder', money: 4000, samples: [] },
    {
      id: freightId,
      name: 'Freight Hub',
      role: 'freight',
      money: 2000,
      samples: [{ id: 11, site: 'morrison', grade: 2, day: 1, degraded: false }]
    }
  ]);

  // Excavator sells to Genetics at 100, 120, 140 across fills
  const po1 = world.createOrder(geneticsId, {
    site: 'morrison',
    minGrade: 2,
    quantity: 3,
    maxUnitPrice: 150,
    maxFreightPerUnit: 120,
    expiresHours: 24
  });
  world.fillOrder(excavatorId, po1.id, [1], 100);
  world.fillOrder(excavatorId, po1.id, [2], 120);
  world.fillOrder(excavatorId, po1.id, [3], 140);

  // Open bid from Breeder (135) and open ask from Excavator (160)
  world.createOrder(breederId, {
    site: 'morrison',
    minGrade: 2,
    quantity: 2,
    maxUnitPrice: 135,
    maxFreightPerUnit: 120,
    expiresHours: 24
  });
  world.createSellAsk(excavatorId, 5, 160);

  const book = orderBookView({
    orders: world.orders,
    sellOffers: world.sellOffers,
    fills: world.fills,
    parks: world.parks,
    actor: geneticsId,
    worldId: world.worldId,
    now: world.now
  });
  assert.equal(book.bySite.morrison.bestBid, 135);
  assert.equal(book.bySite.morrison.bestAsk, 160);
  assert.equal(book.bySite.morrison.sampleSize, 3);
  assert.equal(book.bySite.morrison.recentVolume, 3);
  assert.equal(book.bySite.morrison.medianPrice, 120);
  assert.equal(book.bySite.morrison.vwapPrice, 120);
  assert.equal(book.bySite.morrison.stale, false);

  // Single supplier -> HHI is 1.0
  assert.equal(world.economyReport().supplierHHI, 1);

  // Round-trip arbitrage test: Genetics collects sample #1 (bought at 100 + freight + fee),
  // then sells it to Breeder at the exact same unit price 100 via Breeder's PO.
  // Net cash of (Genetics + Breeder) strictly decreases by fees & freight -> no arbitrage!
  world.advanceTime(60 * 60 * 1000);
  world.collectShipment(geneticsId, world.shipments[0].id);
  const geneticsNewSample = world.samplesOf(geneticsId)[0];
  const poBreeder = world.orders.find(o => o.buyer_id === breederId);

  const geneticsBefore = world.moneyOf(geneticsId);
  const freightQuoteGB = freightQuote(world.worldId, geneticsId, breederId, 'amber');
  const roundTripFill = world.fillOrder(geneticsId, poBreeder.id, [geneticsNewSample.id], 100);
  assert.equal(roundTripFill.subtotal, 100);
  assert.equal(world.moneyOf(geneticsId), geneticsBefore + 100);

  // Genetics paid (100 + freight(Excavator->Genetics) + exchangeFee(100)) initially and only got 100 back -> net loss > 0
  const initialCost = 100 + freightQuote(world.worldId, excavatorId, geneticsId, 'amber').fee + exchangeFee(100);
  assert.ok(100 - initialCost < 0, 'Zero-margin flip must lose money to freight and exchange fees');

  // Profitable specialization: Freight Hub sells at 160 when Excavator sells at 100, and HHI drops below 1.0
  const poProfit = world.createOrder(breederId, {
    site: 'morrison',
    minGrade: 2,
    quantity: 1,
    maxUnitPrice: 200,
    maxFreightPerUnit: 120,
    expiresHours: 24
  });
  const freightBefore = world.moneyOf(freightId);
  world.fillOrder(freightId, poProfit.id, [11], 160);
  assert.equal(world.moneyOf(freightId) - freightBefore, 160);

  const report = world.economyReport();
  assert.ok(report.supplierHHI < 1 && report.supplierHHI > 0.4, `Expected diversified HHI, got ${report.supplierHHI}`);
  assert.ok(freightQuoteGB.fee >= 15);
  world.assertConservation();
});

test('8-player stress scenarios: defaults, stale low-liquidity discovery, HHI concentration, and transport shortage', () => {
  const mkPlayers = () =>
    Array.from({ length: 8 }, (_, i) => ({
      id: playerUuid(i + 1),
      name: `Park ${i + 1}`,
      role: i < 4 ? 'supplier' : 'buyer',
      money: i === 7 ? 50 : 8000, // Park 8 is near-insolvent
      samples:
        i < 4
          ? Array.from({ length: 6 }, (__, k) => ({
              id: (i + 1) * 100 + k + 1,
              site: DIG_SITES[k % DIG_SITES.length].id,
              grade: 2 + (k % 2),
              day: k + 1,
              degraded: false
            }))
          : []
    }));

  // 1. Inactive supplier -> overdue funded obligation triggers supplier_default and refunds buyer escrow cleanly
  {
    const w = new SimWorld(worldUuid(81), mkPlayers());
    const [s1, , , , b1] = [...w.parks.keys()];
    const buyerInitial = w.moneyOf(b1);
    const ag = w.proposeAgreement(b1, {
      counterpartyId: s1,
      direction: 'buy',
      site: 'morrison',
      minGrade: 2,
      quantityPerDelivery: 2,
      unitPrice: 120,
      intervalHours: 12,
      graceHours: 2,
      totalDeliveries: 2
    });
    const ob = w.acceptAgreement(s1, ag.id);
    w.fundObligation(b1, ob.id);
    assert.equal(w.moneyOf(b1), buyerInitial - ob.escrow_required);

    // Supplier fails to deliver before grace_until
    w.advanceTime(15 * HOUR_MS);
    assert.equal(w.reconcile(), 1);
    assert.equal(ob.status, 'supplier_default');
    assert.equal(ag.status, 'defaulted');
    assert.equal(w.moneyOf(b1), buyerInitial);
    const rep = w.reputation();
    assert.equal(rep.get(s1).supplierDefaults, 1);
    assert.ok(rep.get(s1).supplier.reliability < 0.5);
    w.assertConservation();
  }

  // 2. Buyer insolvency -> unfunded obligation triggers buyer_default (distinct from supplier_default)
  {
    const w = new SimWorld(worldUuid(82), mkPlayers());
    const [s1, , , , , , , brokeBuyer] = [...w.parks.keys()];
    const ag = w.proposeAgreement(s1, {
      counterpartyId: brokeBuyer,
      direction: 'sell',
      site: 'morrison',
      minGrade: 2,
      quantityPerDelivery: 2,
      unitPrice: 150,
      intervalHours: 12,
      graceHours: 2,
      totalDeliveries: 2
    });
    const ob = w.acceptAgreement(brokeBuyer, ag.id);
    // Buyer only has 50 -> cannot fund
    assert.throws(() => w.fundObligation(brokeBuyer, ob.id), { status: 409 });

    w.advanceTime(15 * HOUR_MS);
    assert.equal(w.reconcile(), 1);
    assert.equal(ob.status, 'buyer_default');
    assert.equal(ag.status, 'defaulted');
    const rep = w.reputation();
    assert.equal(rep.get(brokeBuyer).buyerDefaults, 1);
    assert.equal(rep.get(s1).supplierDefaults, 0);
    w.assertConservation();
  }

  // 3. Overproduction / low liquidity -> stale price discovery flagged and partial fills conserve escrow
  {
    const w = new SimWorld(worldUuid(83), mkPlayers());
    const [s1, s2, , , b1] = [...w.parks.keys()];
    const emptyBook = orderBookView({ orders: [], sellOffers: [], fills: [], parks: w.parks, now: w.now });
    assert.equal(emptyBook.overall.stale, true);
    assert.equal(emptyBook.overall.sampleSize, 0);

    const po = w.createOrder(b1, {
      site: 'morrison',
      minGrade: 2,
      quantity: 4,
      maxUnitPrice: 200,
      maxFreightPerUnit: 120,
      expiresHours: 48
    });
    w.fillOrder(s1, po.id, [101], 100);
    // Oversupplied asks on market
    w.createSellAsk(s2, 201, 95);
    w.createSellAsk(s2, 202, 90);

    // Advance > 24 hours without trades -> stale: true, while PO remains open until 48h
    w.advanceTime(26 * HOUR_MS);
    const staleBook = orderBookView({
      orders: w.orders,
      sellOffers: w.sellOffers,
      fills: w.fills,
      parks: w.parks,
      actor: s2,
      worldId: w.worldId,
      now: w.now
    });
    assert.equal(staleBook.bySite.morrison.stale, true);
    assert.equal(staleBook.bySite.morrison.sampleSize, 1);
    assert.equal(staleBook.bySite.morrison.bestAsk, 95);
    assert.equal(staleBook.overall.bestAsk, 90);

    // Expire the partially filled PO and verify remaining 3 units of escrow refund cleanly
    w.advanceTime(24 * HOUR_MS);
    assert.equal(w.reconcile(), 1);
    assert.equal(po.status, 'expired');
    assert.equal(po.escrow_remaining, 0);
    w.assertConservation();
  }

  // 4. Concentrated production -> HHI approaches 1.0 when one supplier dominates, drops when diversified
  {
    const w = new SimWorld(worldUuid(84), mkPlayers());
    const [s1, s2, s3, s4, b1, b2] = [...w.parks.keys()];
    const poDom = w.createOrder(b1, {
      minGrade: 2,
      quantity: 5,
      maxUnitPrice: 200,
      maxFreightPerUnit: 120,
      expiresHours: 24
    });
    w.fillOrder(s1, poDom.id, [101, 102, 103, 104, 105], 150);
    assert.equal(w.economyReport().supplierHHI, 1.0);

    // Diversify across s2, s3, s4 with equal volumes
    const poDiv1 = w.createOrder(b2, { minGrade: 2, quantity: 6, maxUnitPrice: 200, maxFreightPerUnit: 120, expiresHours: 24 });
    w.fillOrder(s2, poDiv1.id, [201, 202, 203, 204, 205], 150);
    const poDiv2 = w.createOrder(b1, { minGrade: 2, quantity: 10, maxUnitPrice: 200, maxFreightPerUnit: 120, expiresHours: 24 });
    w.fillOrder(s3, poDiv2.id, [301, 302, 303, 304, 305], 150);
    w.fillOrder(s4, poDiv2.id, [401, 402, 403, 404, 405], 150);
    assert.equal(w.economyReport().supplierHHI, 0.25);
    w.assertConservation();
  }

  // 5. Transport shortage -> freight quotes exceeding maxFreightPerUnit cannot fill POs
  {
    const w = new SimWorld(worldUuid(85), mkPlayers());
    const [s1, , , , b1] = [...w.parks.keys()];
    const q = freightQuote(w.worldId, s1, b1, 'amber');
    assert.ok(q.fee > 1);
    const tightPo = w.createOrder(b1, {
      site: 'morrison',
      minGrade: 2,
      quantity: 1,
      maxUnitPrice: 150,
      maxFreightPerUnit: q.fee - 1,
      expiresHours: 24
    });
    const view = orderBookView({
      orders: w.orders,
      fills: w.fills,
      parks: w.parks,
      actor: s1,
      worldId: w.worldId,
      now: w.now
    });
    assert.equal(view.bids[0].canFill, false);
    assert.throws(() => w.fillOrder(s1, tightPo.id, [101], 120), { status: 400 });
    w.cancelOrder(b1, tightPo.id);
    w.assertConservation();
  }
});

test('20-player high-volume market simulation maintains exact currency & sample conservation in bounded time', () => {
  const startedAt = Date.now();
  const players = Array.from({ length: 20 }, (_, i) => {
    const isSeller = i < 10;
    const samples = isSeller
      ? Array.from({ length: 12 }, (__, k) => ({
          id: (i + 1) * 100 + k + 1,
          site: DIG_SITES[(i + k) % DIG_SITES.length].id,
          grade: 1 + ((i + k) % 3),
          day: k + 1,
          degraded: (k % 7) === 6
        }))
      : [];
    return {
      id: playerUuid(i + 1),
      name: `Player ${i + 1}`,
      role: isSeller ? 'excavator' : 'lab',
      money: isSeller ? 2000 : 12000,
      samples,
      cryoLevel: 3
    };
  });

  const world = new SimWorld(worldUuid(20), players);
  const sellers = players.slice(0, 10).map(p => p.id);
  const buyers = players.slice(10, 20).map(p => p.id);

  // 1. Post 20 POs across all 10 buyers (2 per buyer)
  const createdOrders = [];
  for (let i = 0; i < 20; i++) {
    const buyerId = buyers[i % buyers.length];
    const po = world.createOrder(buyerId, {
      site: null,
      minGrade: 1,
      allowDegraded: true,
      quantity: 3,
      maxUnitPrice: 140 + (i % 4) * 15,
      maxFreightPerUnit: 120,
      expiresHours: 48
    });
    createdOrders.push(po);
  }

  // 2. Partial & full fills across all 10 sellers
  for (let i = 0; i < 16; i++) {
    const po = createdOrders[i];
    const sellerA = sellers[i % sellers.length];
    const sellerB = sellers[(i + 3) % sellers.length];

    const availA = world.unreservedSamplesOf(sellerA);
    if (availA.length >= 2) {
      world.fillOrder(sellerA, po.id, [availA[0].id, availA[1].id], 110 + (i % 3) * 10);
    }
    const availB = world.unreservedSamplesOf(sellerB);
    if (po.status === 'open' && availB.length >= 1) {
      world.fillOrder(sellerB, po.id, [availB[0].id], 125);
    }
  }

  // Cancel 2 open POs, let 2 open POs expire
  world.cancelOrder(createdOrders[16].buyer_id, createdOrders[16].id);
  world.cancelOrder(createdOrders[17].buyer_id, createdOrders[17].id);

  // 3. Direct proposals (mix of sell & buy, accepts & rejects)
  for (let i = 0; i < 8; i++) {
    const sellerId = sellers[(i + 2) % sellers.length];
    const buyerId = buyers[(i + 4) % buyers.length];
    const avail = world.unreservedSamplesOf(sellerId);
    assert.ok(avail.length >= 1, `Seller ${sellerId} ran out of samples`);
    if (i % 2 === 0) {
      const prop = world.createProposal(sellerId, {
        counterpartyId: buyerId,
        direction: 'sell',
        minGrade: 1,
        allowDegraded: true,
        quantity: 1,
        unitPrice: 130 + i * 5,
        sampleIds: [avail[0].id]
      });
      if (i < 6) world.acceptProposal(buyerId, prop.id);
      else world.rejectProposal(buyerId, prop.id);
    } else {
      const prop = world.createProposal(buyerId, {
        counterpartyId: sellerId,
        direction: 'buy',
        minGrade: 1,
        allowDegraded: true,
        quantity: 1,
        unitPrice: 135 + i * 5
      });
      if (i < 6) world.acceptProposal(sellerId, prop.id, [avail[0].id]);
      else world.rejectProposal(sellerId, prop.id);
    }
  }

  // 4. Recurring supply agreements (5 agreements: 4 delivered through 2 periods, 1 defaults)
  const pendingObligations = [];
  for (let i = 0; i < 5; i++) {
    const sellerId = sellers[(i + 5) % sellers.length];
    const buyerId = buyers[(i + 1) % buyers.length];
    const ag = world.proposeAgreement(buyerId, {
      counterpartyId: sellerId,
      direction: 'buy',
      minGrade: 1,
      allowDegraded: true,
      quantityPerDelivery: 1,
      unitPrice: 115 + i * 5,
      intervalHours: 24,
      graceHours: 6,
      totalDeliveries: 2
    });
    const ob1 = world.acceptAgreement(sellerId, ag.id);
    world.fundObligation(buyerId, ob1.id);
    if (i < 4) {
      const avail1 = world.unreservedSamplesOf(sellerId);
      const { nextObligation: ob2 } = world.deliverObligation(sellerId, ob1.id, [avail1[0].id]);
      world.fundObligation(buyerId, ob2.id);
      const avail2 = world.unreservedSamplesOf(sellerId);
      world.deliverObligation(sellerId, ob2.id, [avail2[0].id]);
      assert.equal(ag.status, 'completed');
    } else {
      pendingObligations.push({ ag, ob1 });
    }
  }

  // Snapshot live orderBookView while fills are fresh (within 24h)
  const freshBook = orderBookView({
    orders: world.orders,
    sellOffers: world.sellOffers,
    fills: world.fills,
    parks: world.parks,
    actor: buyers[0],
    worldId: world.worldId,
    now: world.now
  });
  assert.equal(freshBook.overall.stale, false);
  assert.ok(freshBook.overall.sampleSize >= 30);
  assert.ok(freshBook.overall.vwapPrice >= 100);

  // 5. Advance past PO expiry (48h) and overdue supply grace (30h), reconcile & collect shipments
  world.advanceTime(50 * HOUR_MS);
  const reconciled = world.reconcile();
  assert.ok(reconciled >= 3); // 2 expired POs + 1 defaulted supply obligation
  assert.equal(pendingObligations[0].ob1.status, 'supplier_default');
  assert.equal(pendingObligations[0].ag.status, 'defaulted');

  // Collect all dispatched shipments
  for (const sh of world.shipments) {
    world.collectShipment(sh.buyer_id, sh.id);
  }

  const { report, samplesInTransit } = world.assertConservation();
  assert.equal(samplesInTransit, 0);
  assert.ok(report.playerToPlayerValue > 4000, `Expected high P2P volume, got ${report.playerToPlayerValue}`);
  assert.ok(report.distinctCounterparties >= 15, `Expected broad network, got ${report.distinctCounterparties}`);
  assert.ok(report.currencySinks > 500);
  assert.equal(report.escrowLocked, 0);
  assert.ok(report.orderFulfilmentRate.rate > 0 && report.orderFulfilmentRate.rate < 1);
  assert.ok(report.contractCompletionRate.rate > 0 && report.contractCompletionRate.rate < 1);
  assert.ok(report.supplierHHI > 0 && report.supplierHHI < 0.25, `Expected competitive HHI, got ${report.supplierHHI}`);

  const rep = world.reputation();
  assert.equal(rep.size, 20);

  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs < 30000, `20-player simulation exceeded 30s budget: ${elapsedMs}ms`);
});
