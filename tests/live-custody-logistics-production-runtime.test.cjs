const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Readable, Writable } = require('node:stream');
const { createPark } = require('../server/live/park.cjs');
const { createRuntime } = require('../server/live/runtime.cjs');
const { createLobby } = require('../server/live/lobby.cjs');
const { createServer } = require('../server/live/http.cjs');
const { exchangeFee } = require('../server/live/exchange.cjs');
const { quoteService, independentOperatingCost } = require('../server/live/freight-services.cjs');

const WORLD_ID = '10000000-0000-4000-8000-000000000001';
const PLAYER_A = '20000000-0000-4000-8000-000000000001'; // Manufacturer
const PLAYER_B = '30000000-0000-4000-8000-000000000001'; // Wholesale Merchant
const PLAYER_C = '40000000-0000-4000-8000-000000000001'; // Genetics Lab
const PLAYER_D = '50000000-0000-4000-8000-000000000001'; // Express Freight Carrier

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

function buildParkState(seed, { money = 5000, commercialLab = false, depot = false } = {}) {
  let park = createPark({ seed });
  const cp = JSON.parse(park.checkpoint());
  cp.s.money = 50000;
  park = createPark({ save: JSON.stringify(cp) });
  if (commercialLab) {
    const lab = park.industry().facilities.find(f => f.type === 'research_lab');
    assert.ok(lab);
    const up = park.command({ type: 'upgradeCommercialFacility', objectId: lab.id });
    assert.equal(up.ok, true, up.msg);
  }
  if (depot) {
    park = placeConnectedBuilding(park, 'live_freight_depot', ind => ind.counts.depots.online > 0);
    const v = park.command({ type: 'buyFreightVehicle' });
    assert.equal(v.ok, true, v.msg);
  }
  const out = JSON.parse(park.checkpoint());
  out.s.money = money;
  return out;
}

/**
 * In-memory store faithfully mirroring SQL RPC contracts in 20261207083000_live_custody_logistics_production.sql.
 */
function createCustodyLogisticsStore(members, { preset = 'independent', initialNow = Date.parse('2026-12-07T08:00:00Z') } = {}) {
  let wallMs = initialNow;
  const row = {
    id: WORLD_ID,
    name: 'Industrial Valley',
    collaboration_preset: preset,
    revision: 0,
    ticks: 0,
    members: members.map(m => ({ id: m.id, name: m.name, checkpoint: structuredClone(m.checkpoint) }))
  };
  const warehouses = [];
  const inventoryLots = [];
  const carrierServices = [];
  const shipments = [];
  const productionJobs = [];
  const economicEvents = [];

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

  return {
    advanceWallMs(ms) { wallMs += ms; },
    removeMember(id) { row.members = row.members.filter(m => m.id !== id); row.revision++; },
    get wallMs() { return wallMs; },
    get state() {
      return { row, warehouses, inventoryLots, carrierServices, shipments, productionJobs, economicEvents };
    },
    async authenticate(token) {
      if (!token || token === 'invalid') throw Object.assign(new Error('Unauthorized'), { status: 401 });
      return token;
    },
    async loadWorld(id) {
      if (id !== row.id) return null;
      return { ...structuredClone(row), economic_now: nowIso() };
    },
    async commitWorld(id, revision, ticks, parks) {
      return id === row.id && commitParks(revision, ticks, parks);
    },

    // Warehousing & Custody (Batch D)
    async ensureExchangeWarehouse(worldId, actorId) {
      if (worldId !== row.id || !isMember(actorId)) return null;
      let ex = warehouses.find(w => w.world_id === worldId && w.custodian_id === null && w.warehouse_type === 'exchange');
      if (!ex) {
        ex = {
          id: randomUUID(), world_id: worldId, custodian_id: null,
          name: 'World Exchange Custody', warehouse_type: 'exchange',
          region: 'central', capacity: 200, handling_fee: 10, active: true, created_at: nowIso()
        };
        warehouses.push(ex);
      }
      return ex.id;
    },
    async listWarehouses(worldId) {
      return structuredClone(warehouses.filter(w => w.world_id === worldId && w.active));
    },
    async listInventoryLots(worldId) {
      return structuredClone(inventoryLots.filter(l => l.world_id === worldId && ['stored', 'listed'].includes(l.status)));
    },
    async getWarehouse(worldId, warehouseId) {
      return structuredClone(warehouses.find(w => w.world_id === worldId && w.id === warehouseId) || null);
    },
    async getInventoryLot(worldId, lotId) {
      return structuredClone(inventoryLots.find(l => l.world_id === worldId && l.id === lotId) || null);
    },
    async registerWarehouse(worldId, actorId, payload) {
      if (worldId !== row.id || !isMember(actorId)) return null;
      const wh = {
        id: randomUUID(), world_id: worldId, custodian_id: actorId,
        name: payload.name, warehouse_type: payload.warehouseType,
        region: payload.region, capacity: payload.capacity, handling_fee: payload.handlingFee,
        active: true, created_at: nowIso()
      };
      warehouses.push(wh);
      return wh.id;
    },
    async warehouseDeposit(worldId, actorId, warehouseId, revision, ticks, parks, payload) {
      if (worldId !== row.id || !isMember(actorId)) return null;
      const wh = warehouses.find(w => w.id === warehouseId && w.world_id === worldId && w.active);
      if (!wh) return null;
      const oldA = checkpointOf(actorId);
      const newA = parks[actorId];
      if (!oldA || !newA) return null;
      const qty = payload.assetKind === 'amber' ? 1 : payload.quantity;
      const used = inventoryLots
        .filter(l => l.warehouse_id === wh.id && ['stored', 'listed'].includes(l.status))
        .reduce((s, l) => s + l.quantity, 0);
      if (used + qty > wh.capacity) return null;
      if (Math.abs(moneyOf(newA) - (moneyOf(oldA) - wh.handling_fee)) > 1e-6) return null;
      let metadata;
      if (payload.assetKind === 'lab_reagents') {
        const oldComm = oldA.s?.liveCommodities?.lab_reagents ?? 0;
        const newComm = newA.s?.liveCommodities?.lab_reagents ?? 0;
        if (oldComm < qty || newComm !== oldComm - qty) return null;
        metadata = { commodity: 'lab_reagents' };
      } else {
        const smp = (oldA.s?.research?.samples || []).find(s => s.id === payload.sampleId);
        if (!smp || (newA.s?.research?.samples || []).some(s => s.id === payload.sampleId)) return null;
        metadata = { site: smp.site, grade: smp.grade, day: smp.day, degraded: Boolean(smp.degraded) };
      }
      if (!commitParks(revision, ticks, parks)) return null;
      const lotId = randomUUID();
      inventoryLots.unshift({
        id: lotId, world_id: worldId, warehouse_id: wh.id, owner_id: actorId,
        asset_kind: payload.assetKind, quantity: qty, metadata,
        status: 'stored', asking_unit_price: null, created_at: nowIso(), updated_at: nowIso()
      });
      if (wh.handling_fee > 0) {
        economicEvents.push({
          event_type: 'warehouse_handling_fee', actor_id: actorId, counterparty_id: wh.custodian_id,
          amount: wh.handling_fee, flow_type: wh.custodian_id ? 'transfer' : 'sink'
        });
      }
      return lotId;
    },
    async warehouseListLot(worldId, ownerId, lotId, askingUnitPrice) {
      const lot = inventoryLots.find(l => l.id === lotId && l.world_id === worldId && l.owner_id === ownerId && ['stored', 'listed'].includes(l.status));
      if (!lot) return false;
      if (askingUnitPrice === null) {
        lot.status = 'stored';
        lot.asking_unit_price = null;
      } else {
        lot.status = 'listed';
        lot.asking_unit_price = askingUnitPrice;
      }
      lot.updated_at = nowIso();
      return true;
    },
    async warehouseBuyLot(worldId, buyerId, lotId, quantity, revision, ticks, parks) {
      if (worldId !== row.id || !isMember(buyerId)) return null;
      const lot = inventoryLots.find(l => l.id === lotId && l.world_id === worldId && l.status === 'listed' && l.asking_unit_price !== null);
      if (!lot || lot.owner_id === buyerId || quantity < 1 || quantity > lot.quantity) return null;
      const subtotal = quantity * lot.asking_unit_price;
      const fee = exchangeFee(subtotal);
      const oldB = checkpointOf(buyerId);
      const oldS = checkpointOf(lot.owner_id);
      if (Math.abs(moneyOf(parks[buyerId]) - (moneyOf(oldB) - (subtotal + fee))) > 1e-6) return null;
      if (Math.abs(moneyOf(parks[lot.owner_id]) - (moneyOf(oldS) + subtotal)) > 1e-6) return null;
      if (!commitParks(revision, ticks, parks)) return null;
      const sellerId = lot.owner_id;
      let buyerLotId;
      if (quantity < lot.quantity) {
        lot.quantity -= quantity;
        lot.updated_at = nowIso();
        buyerLotId = randomUUID();
        inventoryLots.unshift({
          id: buyerLotId, world_id: worldId, warehouse_id: lot.warehouse_id, owner_id: buyerId,
          asset_kind: lot.asset_kind, quantity, metadata: structuredClone(lot.metadata),
          status: 'stored', asking_unit_price: null, created_at: nowIso(), updated_at: nowIso()
        });
      } else {
        lot.owner_id = buyerId;
        lot.status = 'stored';
        lot.asking_unit_price = null;
        lot.updated_at = nowIso();
        buyerLotId = lot.id;
      }
      economicEvents.push(
        { event_type: 'warehouse_trade', actor_id: buyerId, counterparty_id: sellerId, amount: subtotal, flow_type: 'transfer' },
        { event_type: 'commercial_fee', actor_id: buyerId, counterparty_id: null, amount: fee, flow_type: 'sink' }
      );
      return buyerLotId;
    },
    async warehouseWithdraw(worldId, ownerId, lotId, quantity, revision, ticks, parks, payload) {
      if (worldId !== row.id || !isMember(ownerId)) return null;
      const lot = inventoryLots.find(l => l.id === lotId && l.world_id === worldId && l.owner_id === ownerId && l.status === 'stored');
      if (!lot || quantity < 1 || quantity > lot.quantity) return null;
      const wh = warehouses.find(w => w.id === lot.warehouse_id && w.world_id === worldId);
      if (!wh) return null;
      const oldO = checkpointOf(ownerId);
      if (Math.abs(moneyOf(parks[ownerId]) - (moneyOf(oldO) - (wh.handling_fee + payload.freightFee))) > 1e-6) return null;

      let carrierId = null;
      let carrierPayout = null;
      let speedTier = 'standard';
      if (payload.carrierServiceId) {
        const svc = carrierServices.find(s => s.id === payload.carrierServiceId && s.world_id === worldId && s.active);
        if (!svc) return null;
        const oldC = checkpointOf(svc.carrier_id);
        if (Math.abs(moneyOf(parks[svc.carrier_id]) - (moneyOf(oldC) - payload.carrierCost)) > 1e-6) return null;
        carrierId = svc.carrier_id;
        carrierPayout = payload.freightFee;
        speedTier = svc.speed_tier;
      }

      if (!commitParks(revision, ticks, parks)) return null;
      if (quantity < lot.quantity) {
        lot.quantity -= quantity;
      } else {
        lot.status = 'withdrawn';
      }
      lot.updated_at = nowIso();

      const transitMins = speedTier === 'express'
        ? (1 + Math.ceil(payload.km / 180))
        : (2 + Math.ceil(payload.km / 100));
      const shId = randomUUID();
      shipments.push({
        id: shId, world_id: worldId,
        seller_id: wh.custodian_id ?? ownerId,
        buyer_id: ownerId,
        kind: lot.asset_kind === 'amber' ? 'amber' : 'commodity',
        cargo: lot.asset_kind === 'amber' ? structuredClone(lot.metadata) : { commodity: 'lab_reagents', quantity },
        price: 0, fee: payload.freightFee, km: payload.km,
        dispatched_at: nowIso(),
        arrives_at: new Date(wallMs + transitMins * 60000).toISOString(),
        collected_at: null,
        source_kind: 'warehouse_withdrawal', source_id: lot.id,
        carrier_id: carrierId, carrier_service_id: payload.carrierServiceId ?? null,
        carrier_payout: carrierPayout, carrier_speed_tier: speedTier,
        carrier_paid_at: null
      });
      economicEvents.push({
        event_type: 'freight_fee', actor_id: ownerId, amount: payload.freightFee, flow_type: 'sink'
      });
      if (wh.handling_fee > 0) {
        const creditCustodian = Boolean(wh.custodian_id && wh.custodian_id !== ownerId && isMember(wh.custodian_id));
        economicEvents.push({
          event_type: 'warehouse_handling_fee', actor_id: ownerId,
          counterparty_id: creditCustodian ? wh.custodian_id : null,
          amount: wh.handling_fee, flow_type: creditCustodian ? 'transfer' : 'sink'
        });
      }
      if (carrierId) {
        economicEvents.push({
          event_type: 'carrier_operating_cost', actor_id: carrierId, amount: payload.carrierCost, flow_type: 'sink'
        });
      }
      return shId;
    },

    // Competitive Carrier Services (Batch E)
    async listCarrierServices(worldId) {
      return structuredClone(carrierServices.filter(s => s.world_id === worldId));
    },
    async getCarrierService(worldId, serviceId) {
      return structuredClone(carrierServices.find(s => s.world_id === worldId && s.id === serviceId) || null);
    },
    async upsertCarrierService(worldId, carrierId, payload) {
      if (worldId !== row.id || !isMember(carrierId)) return null;
      let existing = carrierServices.find(s =>
        s.world_id === worldId && s.carrier_id === carrierId &&
        s.asset_kind === payload.assetKind && s.speed_tier === payload.speedTier
      );
      if (existing) {
        existing.base_charge = payload.baseCharge;
        existing.rate_per_100km = payload.ratePer100Km;
        existing.active = payload.active;
        existing.updated_at = nowIso();
        return existing.id;
      }
      const svc = {
        id: randomUUID(), world_id: worldId, carrier_id: carrierId,
        asset_kind: payload.assetKind, speed_tier: payload.speedTier,
        base_charge: payload.baseCharge, rate_per_100km: payload.ratePer100Km,
        active: payload.active, created_at: nowIso(), updated_at: nowIso()
      };
      carrierServices.unshift(svc);
      return svc.id;
    },
    async bookCarrierService(worldId, actorId, shipmentId, serviceId, revision, ticks, capacity, quotedFee, operatingCost, parks) {
      if (worldId !== row.id || !isMember(actorId)) return false;
      const sh = shipments.find(s => s.id === shipmentId && s.world_id === worldId && !s.carrier_id && !s.collected_at && Date.parse(s.arrives_at) > wallMs);
      const svc = carrierServices.find(s => s.id === serviceId && s.world_id === worldId && s.active);
      if (!sh || !svc || svc.asset_kind !== sh.kind) return false;
      const oldC = checkpointOf(svc.carrier_id);
      if (Math.abs(moneyOf(parks[svc.carrier_id]) - (moneyOf(oldC) - operatingCost)) > 1e-6) return false;
      const feeDelta = Math.max(0, quotedFee - sh.fee);
      if (feeDelta > 0) {
        const oldB = checkpointOf(sh.buyer_id);
        if (Math.abs(moneyOf(parks[sh.buyer_id]) - (moneyOf(oldB) - feeDelta)) > 1e-6) return false;
      }
      if (!commitParks(revision, ticks, parks)) return false;
      sh.carrier_id = svc.carrier_id;
      sh.carrier_service_id = svc.id;
      sh.carrier_payout = quotedFee;
      sh.carrier_speed_tier = svc.speed_tier;
      sh.fee = Math.max(sh.fee, quotedFee);
      economicEvents.push({
        event_type: 'carrier_operating_cost', actor_id: svc.carrier_id, amount: operatingCost, flow_type: 'sink'
      });
      if (feeDelta > 0) {
        economicEvents.push({
          event_type: 'express_freight_upgrade', actor_id: sh.buyer_id, amount: feeDelta, flow_type: 'sink'
        });
      }
      return true;
    },

    // Shipments (collection & carrier payout)
    async listShipments(worldId, actorId) {
      return structuredClone(shipments.filter(s => s.world_id === worldId));
    },
    async getShipment(worldId, buyerId, shipmentId) {
      return structuredClone(shipments.find(s => s.world_id === worldId && s.buyer_id === buyerId && s.id === shipmentId) || null);
    },
    async countActiveCarriage(worldId, actorId, nowStr) {
      const t = Date.parse(nowStr);
      return shipments.filter(s => s.world_id === worldId && s.carrier_id === actorId && Date.parse(s.arrives_at) > t).length;
    },
    async collectShipment(worldId, buyerId, shipmentId, revision, ticks, parks) {
      const sh = shipments.find(s => s.id === shipmentId && s.world_id === worldId && s.buyer_id === buyerId && !s.collected_at && Date.parse(s.arrives_at) <= wallMs);
      if (!sh) return false;
      if (sh.kind === 'commodity') {
        const oldStock = checkpointOf(buyerId).s?.liveCommodities?.[sh.cargo.commodity] ?? 0;
        const newStock = parks[buyerId].s?.liveCommodities?.[sh.cargo.commodity] ?? 0;
        if (newStock !== oldStock + sh.cargo.quantity) return false;
      }
      if (!commitParks(revision, ticks, parks)) return false;
      sh.collected_at = nowIso();
      return true;
    },
    async payCarriage(worldId, actorId, shipmentId, revision, ticks, parks) {
      const sh = shipments.find(s => s.id === shipmentId && s.world_id === worldId && s.carrier_id === actorId && !s.carrier_paid_at && Date.parse(s.arrives_at) <= wallMs);
      if (!sh) return false;
      const payout = sh.carrier_payout ?? Math.floor(sh.fee / 2);
      const nextParks = structuredClone(parks);
      nextParks[actorId].s.money += payout;
      if (!commitParks(revision, ticks, nextParks)) return false;
      sh.carrier_paid_at = nowIso();
      economicEvents.push({
        event_type: 'carrier_payout', actor_id: actorId, amount: payout, flow_type: 'faucet'
      });
      return true;
    },

    // Industrial Production (Batch F)
    async listProductionJobs(worldId, ownerId) {
      return structuredClone(productionJobs.filter(j => j.world_id === worldId && j.owner_id === ownerId));
    },
    async getProductionJob(worldId, ownerId, jobId) {
      return structuredClone(productionJobs.find(j => j.world_id === worldId && j.owner_id === ownerId && j.id === jobId) || null);
    },
    async startProductionJob(worldId, ownerId, revision, ticks, parks, payload) {
      if (worldId !== row.id || !isMember(ownerId)) return null;
      if (payload.idempotencyKey) {
        const existing = productionJobs.find(j =>
          j.world_id === worldId && j.owner_id === ownerId && j.idempotency_key === payload.idempotencyKey
        );
        if (existing) return existing.id;
      }
      const oldO = checkpointOf(ownerId);
      if (Math.abs(moneyOf(parks[ownerId]) - (moneyOf(oldO) - payload.inputCost)) > 1e-6) return null;
      if (productionJobs.some(j => j.world_id === worldId && j.owner_id === ownerId && j.facility_object_id === payload.facilityId && j.status === 'running')) {
        return null;
      }
      if (!commitParks(revision, ticks, parks)) return null;
      const jobId = randomUUID();
      productionJobs.unshift({
        id: jobId, world_id: worldId, owner_id: ownerId,
        recipe_id: payload.recipeId, facility_object_id: payload.facilityId,
        input_cost: payload.inputCost, output_commodity: payload.recipeId,
        output_quantity: payload.outputQuantity, status: 'running',
        started_at: nowIso(),
        completes_at: new Date(wallMs + payload.durationMinutes * 60000).toISOString(),
        completed_at: null,
        idempotency_key: payload.idempotencyKey ?? null
      });
      economicEvents.push({
        event_type: 'production_input_cost', actor_id: ownerId, amount: payload.inputCost, flow_type: 'sink'
      });
      return jobId;
    },
    async collectProductionJob(worldId, ownerId, jobId, revision, ticks, parks) {
      const job = productionJobs.find(j =>
        j.id === jobId && j.world_id === worldId && j.owner_id === ownerId &&
        j.status === 'running' && Date.parse(j.completes_at) <= wallMs
      );
      if (!job) return false;
      const oldO = checkpointOf(ownerId);
      const oldComm = oldO.s?.liveCommodities?.[job.output_commodity] ?? 0;
      const newComm = parks[ownerId].s?.liveCommodities?.[job.output_commodity] ?? 0;
      if (Math.abs(moneyOf(parks[ownerId]) - moneyOf(oldO)) > 1e-6) return false;
      if (newComm !== oldComm + job.output_quantity) return false;
      if (!commitParks(revision, ticks, parks)) return false;
      job.status = 'completed';
      job.completed_at = nowIso();
      return true;
    },
    async listEconomicEvents(worldId) {
      return structuredClone(economicEvents);
    }
  };
}

test('full 4-player vertical slice: production -> warehouse custody -> wholesale relist -> competitive freight -> reagent extraction', async () => {
  const members = [
    { id: PLAYER_A, name: 'Manufacturer A', checkpoint: buildParkState(17, { money: 5000, commercialLab: true }) },
    { id: PLAYER_B, name: 'Merchant B', checkpoint: buildParkState(18, { money: 5000 }) },
    { id: PLAYER_C, name: 'Genetics C', checkpoint: buildParkState(19, { money: 5000 }) },
    { id: PLAYER_D, name: 'Express Carrier D', checkpoint: buildParkState(20, { money: 5000, depot: true }) }
  ];
  const initialTotalMoney = 20000;
  let sinkTotal = 0;
  let faucetTotal = 0;

  const store = createCustodyLogisticsStore(members, { preset: 'independent' });
  const runtime = createRuntime({ store, now: () => 0, saveMs: 60000, idleMs: 300000 });

  // 1. Player A starts lab_reagents production on commercial research lab (independent preset -> 133 cost, 5 output)
  const prodViewA0 = await runtime.production(PLAYER_A, WORLD_ID);
  assert.equal(prodViewA0.preset, 'independent');
  const labFacility = prodViewA0.recipes[0].facilityQuotes[0];
  assert.equal(labFacility.specialized, true);
  assert.equal(labFacility.inputCost, 133);
  assert.equal(labFacility.outputQuantity, 5);

  const started = await runtime.productionCommand(PLAYER_A, WORLD_ID, {
    type: 'start',
    recipeId: 'lab_reagents',
    facilityId: labFacility.facilityId,
    idempotencyKey: 'prod-a-1'
  });
  assert.equal(started.quote.outputQuantity, 5);
  assert.equal(started.ownPark.s.money, 5000 - 133);
  sinkTotal += 133;

  // Idempotent retry returns the same job without double charging
  const startedDup = await runtime.productionCommand(PLAYER_A, WORLD_ID, {
    type: 'start',
    recipeId: 'lab_reagents',
    facilityId: labFacility.facilityId,
    idempotencyKey: 'prod-a-1'
  });
  assert.equal(startedDup.jobId, started.jobId);
  assert.equal(store.state.productionJobs.length, 1);
  assert.equal(startedDup.ownPark.s.money, 5000 - 133);

  // Premature collection rejected
  await assert.rejects(
    runtime.productionCommand(PLAYER_A, WORLD_ID, { type: 'collect', jobId: started.jobId }),
    { status: 409 }
  );

  // Advance clock 5 minutes -> ready & collect 5 units
  store.advanceWallMs(5 * 60000);
  const prodReadyA = await runtime.production(PLAYER_A, WORLD_ID);
  assert.equal(prodReadyA.jobs[0].readyToCollect, true);

  const collectedProd = await runtime.productionCommand(PLAYER_A, WORLD_ID, {
    type: 'collect',
    jobId: started.jobId
  });
  assert.equal(collectedProd.newStock, 5);
  assert.equal(collectedProd.ownPark.s.liveCommodities.lab_reagents, 5);

  // Double-collection rejected
  await assert.rejects(
    runtime.productionCommand(PLAYER_A, WORLD_ID, { type: 'collect', jobId: started.jobId }),
    { status: 409 }
  );

  // 2. Player A ensures Exchange Warehouse and deposits 5 lab_reagents, then lists at 40/unit
  const whViewA0 = await runtime.warehouses(PLAYER_A, WORLD_ID);
  const exchangeWh = whViewA0.warehouses.find(w => w.isExchange);
  assert.ok(exchangeWh);
  assert.equal(whViewA0.commodities.lab_reagents, 5);

  const deposited = await runtime.warehouseCommand(PLAYER_A, WORLD_ID, {
    type: 'deposit',
    warehouseId: exchangeWh.id,
    assetKind: 'lab_reagents',
    quantity: 5
  });
  assert.equal(deposited.ownPark.s.liveCommodities.lab_reagents, 0);
  assert.equal(deposited.ownPark.s.money, 5000 - 133 - exchangeWh.handlingFee);
  sinkTotal += exchangeWh.handlingFee;

  await runtime.warehouseCommand(PLAYER_A, WORLD_ID, {
    type: 'listLot',
    lotId: deposited.lotId,
    askingUnitPrice: 40
  });

  // 3. Player B (Merchant) buys 3 units in custody (ZERO physical shipment!)
  const boughtB = await runtime.warehouseCommand(PLAYER_B, WORLD_ID, {
    type: 'buyLot',
    lotId: deposited.lotId,
    quantity: 3
  });
  const feeB = exchangeFee(120);
  assert.equal(boughtB.subtotal, 120);
  assert.equal(boughtB.commercialFee, feeB);
  assert.equal(boughtB.ownPark.s.money, 5000 - 120 - feeB);
  assert.equal(boughtB.ownPark.s.liveCommodities?.lab_reagents ?? 0, 0);
  assert.equal(store.state.shipments.length, 0);
  sinkTotal += feeB;

  // Player B relists 3 units at 55/unit
  await runtime.warehouseCommand(PLAYER_B, WORLD_ID, {
    type: 'listLot',
    lotId: boughtB.lotId,
    askingUnitPrice: 55
  });

  // 4. Player D (Express Carrier) publishes an express commodity tariff
  const svcRes = await runtime.freightCommand(PLAYER_D, WORLD_ID, {
    type: 'upsertService',
    assetKind: 'commodity',
    speedTier: 'express',
    baseCharge: 12,
    ratePer100Km: 10,
    active: true
  });
  assert.ok(svcRes.serviceId);

  // 5. Player C (Genetics Lab) buys Player B's 3 units in custody (still ZERO physical shipment)
  const boughtC = await runtime.warehouseCommand(PLAYER_C, WORLD_ID, {
    type: 'buyLot',
    lotId: boughtB.lotId,
    quantity: 3
  });
  const feeC = exchangeFee(165);
  assert.equal(boughtC.subtotal, 165);
  assert.equal(boughtC.commercialFee, feeC);
  assert.equal(boughtC.ownPark.s.money, 5000 - 165 - feeC);
  assert.equal(store.state.shipments.length, 0);
  sinkTotal += feeC;

  // Verify warehouses view before withdrawal shows carrierServices and lot ownership
  const whViewC = await runtime.warehouses(PLAYER_C, WORLD_ID);
  assert.equal(whViewC.carrierServices.length, 1);
  assert.equal(whViewC.carrierServices[0].id, svcRes.serviceId);
  const lotC = whViewC.lots.find(l => l.id === boughtC.lotId);
  assert.equal(lotC.mine, true);
  assert.equal(lotC.canWithdraw, true);

  // 6. Player C withdraws 3 units booking Player D's express carrier service
  const withdrawnC = await runtime.warehouseCommand(PLAYER_C, WORLD_ID, {
    type: 'withdraw',
    lotId: boughtC.lotId,
    quantity: 3,
    carrierServiceId: svcRes.serviceId
  });
  assert.equal(store.state.shipments.length, 1);
  const shC = store.state.shipments[0];
  const expectedQuote = quoteService(store.state.carrierServices[0], withdrawnC.km);
  const expectedCarrierCost = independentOperatingCost('commodity', withdrawnC.km, 'express');
  assert.equal(withdrawnC.freightFee, expectedQuote.quotedFee);
  assert.equal(shC.carrier_id, PLAYER_D);
  assert.equal(shC.carrier_payout, expectedQuote.quotedFee);
  assert.equal(withdrawnC.ownPark.s.money, 5000 - 165 - feeC - exchangeWh.handlingFee - expectedQuote.quotedFee);
  sinkTotal += exchangeWh.handlingFee + expectedQuote.quotedFee + expectedCarrierCost;

  // Verify Player D paid independent operating cost immediately
  const snapDBefore = await runtime.snapshot(PLAYER_D, WORLD_ID);
  assert.equal(snapDBefore.ownPark.s.money, 5000 - expectedCarrierCost);

  // Also test Player A unlisting & withdrawing 1 unit without a carrier -> visible in freightServices activeShipments for competitive quoting
  await runtime.warehouseCommand(PLAYER_A, WORLD_ID, {
    type: 'listLot',
    lotId: deposited.lotId,
    askingUnitPrice: null
  });
  const withdrawnA = await runtime.warehouseCommand(PLAYER_A, WORLD_ID, {
    type: 'withdraw',
    lotId: deposited.lotId,
    quantity: 1
  });
  const npcFeeA = 25 + Math.ceil(withdrawnA.km / 15);
  assert.equal(withdrawnA.freightFee, npcFeeA);
  sinkTotal += exchangeWh.handlingFee + npcFeeA;

  const freightBoardD = await runtime.freightServices(PLAYER_D, WORLD_ID);
  assert.equal(freightBoardD.myServices.length, 1);
  assert.equal(freightBoardD.activeShipments.length, 1);
  assert.equal(freightBoardD.activeShipments[0].id, withdrawnA.shipmentId);
  assert.equal(freightBoardD.activeShipments[0].from, 'World Exchange');
  assert.ok(freightBoardD.activeShipments[0].comparison);
  assert.equal(freightBoardD.activeShipments[0].comparison.km, withdrawnA.km);
  assert.equal(freightBoardD.activeShipments[0].comparison.npcFallback.price, npcFeeA);

  // Player A tries booking Player D while Player D's single vehicle is busy -> 409
  await assert.rejects(
    runtime.freightCommand(PLAYER_A, WORLD_ID, {
      type: 'bookService',
      shipmentId: withdrawnA.shipmentId,
      serviceId: svcRes.serviceId
    }),
    { status: 409 }
  );

  // Player D buys a 2nd freight vehicle (cost 250), then Player A books Player D onto the unassigned withdrawal shipment
  const boughtVeh = await runtime.command(PLAYER_D, WORLD_ID, { type: 'buyFreightVehicle' });
  assert.equal(boughtVeh.result.ok, true);
  sinkTotal += 250;

  const freightBoardDReady = await runtime.freightServices(PLAYER_D, WORLD_ID);
  assert.equal(
    freightBoardDReady.activeShipments[0].comparison.quotes[0].price,
    quoteService(store.state.carrierServices[0], withdrawnA.km).quotedFee
  );

  const bookedA = await runtime.freightCommand(PLAYER_A, WORLD_ID, {
    type: 'bookService',
    shipmentId: withdrawnA.shipmentId,
    serviceId: svcRes.serviceId
  });
  assert.equal(bookedA.shipmentId, withdrawnA.shipmentId);
  const feeDeltaA = Math.max(0, bookedA.quotedFee - npcFeeA);
  sinkTotal += bookedA.operatingCost + feeDeltaA;

  // Player D registers a private general warehouse backed by their freight depot
  const regWh = await runtime.warehouseCommand(PLAYER_D, WORLD_ID, {
    type: 'register',
    name: 'Express Vault',
    warehouseType: 'general',
    handlingFee: 15,
    capacity: 16
  });
  assert.ok(regWh.warehouseId);
  const whWithPrivate = await runtime.warehouses(PLAYER_D, WORLD_ID);
  assert.ok(whWithPrivate.warehouses.some(w => w.id === regWh.warehouseId && w.mine && w.name === 'Express Vault'));

  // Advance wall clock past express arrival -> Player D collects carriage payout, Player C collects 3 lab_reagents
  store.advanceWallMs(10 * 60000);
  const paidD = await runtime.shipmentCommand(PLAYER_D, WORLD_ID, {
    type: 'pay',
    shipmentId: withdrawnC.shipmentId
  });
  assert.equal(paidD.ownPark.s.money, 5000 - expectedCarrierCost + expectedQuote.quotedFee - 250 - bookedA.operatingCost);
  faucetTotal += expectedQuote.quotedFee;

  const collectedC = await runtime.shipmentCommand(PLAYER_C, WORLD_ID, {
    type: 'collect',
    shipmentId: withdrawnC.shipmentId
  });
  assert.equal(collectedC.ownPark.s.liveCommodities.lab_reagents, 3);

  // Verify carrier reliability metric updated after both shipments arrived (2/2 -> (2+1)/(2+2) = 0.75)
  const freightBoardAfter = await runtime.freightServices(PLAYER_D, WORLD_ID);
  assert.equal(freightBoardAfter.reliability[PLAYER_D], Number(((2 + 1) / (2 + 2)).toFixed(4)));

  // 7. Player C runs researchExtract with { useReagent: true } -> 50% cash cost & consumes 1 reagent
  const moneyBeforeExtract = collectedC.ownPark.s.money;
  const sample = collectedC.ownPark.s.research.samples[0];
  assert.ok(sample);
  const basePark = createPark({ save: JSON.stringify(collectedC.ownPark) });
  const baseExtract = basePark.command({ type: 'researchExtract', sampleId: sample.id });
  assert.equal(baseExtract.ok, true);

  const reagentExtract = await runtime.command(PLAYER_C, WORLD_ID, {
    type: 'researchExtract',
    sampleId: sample.id,
    useReagent: true
  });
  assert.equal(reagentExtract.result.ok, true);
  assert.equal(reagentExtract.result.cost, Math.floor(baseExtract.cost / 2));
  assert.equal(reagentExtract.ownPark.s.money, moneyBeforeExtract - reagentExtract.result.cost);
  assert.equal(reagentExtract.ownPark.s.liveCommodities.lab_reagents, 2);
  sinkTotal += reagentExtract.result.cost;

  // 8. Verify exact currency conservation & exact commodity conservation
  const [finalA, finalB, finalC, finalD] = await Promise.all([
    runtime.snapshot(PLAYER_A, WORLD_ID),
    runtime.snapshot(PLAYER_B, WORLD_ID),
    runtime.snapshot(PLAYER_C, WORLD_ID),
    runtime.snapshot(PLAYER_D, WORLD_ID)
  ]);

  // Player A earned 120 from B; Player B paid 120+feeB and earned 165 from C
  assert.equal(finalA.ownPark.s.money, 5000 - 133 - exchangeWh.handlingFee + 120 - exchangeWh.handlingFee - npcFeeA - feeDeltaA);
  assert.equal(finalB.ownPark.s.money, 5000 - 120 - feeB + 165);
  assert.equal(finalC.ownPark.s.money, 5000 - 165 - feeC - exchangeWh.handlingFee - expectedQuote.quotedFee - reagentExtract.result.cost);
  assert.equal(finalD.ownPark.s.money, 5000 - expectedCarrierCost + expectedQuote.quotedFee - 250 - bookedA.operatingCost);

  const finalTotalMoney = finalA.ownPark.s.money + finalB.ownPark.s.money + finalC.ownPark.s.money + finalD.ownPark.s.money;
  assert.equal(finalTotalMoney - initialTotalMoney, faucetTotal - sinkTotal);

  // Commodity conservation: 5 produced = 1 remaining in warehouse custody + 1 in transit (A's withdrawal) + 2 in C's stock + 1 consumed
  const whEnd = await runtime.warehouses(PLAYER_A, WORLD_ID);
  const inCustody = whEnd.lots.filter(l => l.assetKind === 'lab_reagents').reduce((s, l) => s + l.quantity, 0);
  const inTransit = store.state.shipments.filter(s => !s.collected_at && s.kind === 'commodity').reduce((s, x) => s + x.cargo.quantity, 0);
  const inParks = (finalA.ownPark.s.liveCommodities?.lab_reagents ?? 0)
    + (finalB.ownPark.s.liveCommodities?.lab_reagents ?? 0)
    + (finalC.ownPark.s.liveCommodities?.lab_reagents ?? 0)
    + (finalD.ownPark.s.liveCommodities?.lab_reagents ?? 0);
  assert.equal(inCustody, 1);
  assert.equal(inTransit, 1);
  assert.equal(inParks, 2);
  assert.equal(inCustody + inTransit + inParks + 1, 5);
});

test('http.cjs, api.mjs, and lobby.mjs wire Batch D, E, and F routes and RPCs', async () => {
  // 1. lobby.mjs unit checks for all 18 new methods
  const lobbyCalls = [];
  const lobby = createLobby({
    url: 'https://test.example',
    publishableKey: 'sb_publishable_test',
    secretKey: 'sb_secret_test',
    fetchImpl: async (url, opts) => {
      const parsed = new URL(url);
      lobbyCalls.push({ path: parsed.pathname, search: parsed.searchParams, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
      return Response.json([]);
    }
  });

  await lobby.ensureExchangeWarehouse(WORLD_ID, PLAYER_A);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_ensure_exchange_warehouse');
  assert.deepEqual(lobbyCalls.at(-1).body, { p_world: WORLD_ID, p_actor: PLAYER_A });

  await lobby.listWarehouses(WORLD_ID);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/live_warehouses');
  assert.equal(lobbyCalls.at(-1).search.get('active'), 'eq.true');

  await lobby.listInventoryLots(WORLD_ID);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/live_inventory_lots');
  assert.equal(lobbyCalls.at(-1).search.get('status'), 'in.(stored,listed)');

  await lobby.getWarehouse(WORLD_ID, PLAYER_A);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/live_warehouses');
  assert.equal(lobbyCalls.at(-1).search.get('id'), 'eq.' + PLAYER_A);

  await lobby.getInventoryLot(WORLD_ID, PLAYER_A);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/live_inventory_lots');
  assert.equal(lobbyCalls.at(-1).search.get('id'), 'eq.' + PLAYER_A);

  await lobby.registerWarehouse(WORLD_ID, PLAYER_A, {
    name: 'North Depot', warehouseType: 'general', region: 'northwest', capacity: 16, handlingFee: 12
  });
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_register_warehouse');
  assert.equal(lobbyCalls.at(-1).body.p_type, 'general');
  assert.equal(lobbyCalls.at(-1).body.p_handling_fee, 12);

  await lobby.warehouseDeposit(WORLD_ID, PLAYER_A, PLAYER_B, 3, 10, {}, {
    assetKind: 'lab_reagents', sampleId: null, quantity: 5
  });
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_warehouse_deposit');
  assert.equal(lobbyCalls.at(-1).body.p_asset_kind, 'lab_reagents');
  assert.equal(lobbyCalls.at(-1).body.p_quantity, 5);

  await lobby.warehouseListLot(WORLD_ID, PLAYER_A, PLAYER_B, 42);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_warehouse_list_lot');
  assert.equal(lobbyCalls.at(-1).body.p_asking_unit_price, 42);

  await lobby.warehouseBuyLot(WORLD_ID, PLAYER_B, PLAYER_C, 3, 4, 11, {});
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_warehouse_buy_lot');
  assert.equal(lobbyCalls.at(-1).body.p_quantity, 3);

  await lobby.warehouseWithdraw(WORLD_ID, PLAYER_C, PLAYER_B, 3, 5, 12, {}, {
    freightFee: 45, km: 220, carrierServiceId: PLAYER_D, carrierCost: 14
  });
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_warehouse_withdraw');
  assert.equal(lobbyCalls.at(-1).body.p_freight_fee, 45);
  assert.equal(lobbyCalls.at(-1).body.p_carrier_service, PLAYER_D);
  assert.equal(lobbyCalls.at(-1).body.p_carrier_cost, 14);

  await lobby.listCarrierServices(WORLD_ID);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/live_carrier_services');

  await lobby.getCarrierService(WORLD_ID, PLAYER_D);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/live_carrier_services');
  assert.equal(lobbyCalls.at(-1).search.get('id'), 'eq.' + PLAYER_D);

  await lobby.upsertCarrierService(WORLD_ID, PLAYER_D, {
    assetKind: 'commodity', speedTier: 'express', baseCharge: 12, ratePer100Km: 10, active: true
  });
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_upsert_carrier_service');
  assert.equal(lobbyCalls.at(-1).body.p_speed_tier, 'express');

  await lobby.bookCarrierService(WORLD_ID, PLAYER_C, PLAYER_A, PLAYER_D, 6, 13, 2, 34, 14, {});
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_book_carrier_service');
  assert.equal(lobbyCalls.at(-1).body.p_quoted_fee, 34);
  assert.equal(lobbyCalls.at(-1).body.p_operating_cost, 14);

  await lobby.listProductionJobs(WORLD_ID, PLAYER_A);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/live_production_jobs');
  assert.equal(lobbyCalls.at(-1).search.get('owner_id'), 'eq.' + PLAYER_A);

  await lobby.getProductionJob(WORLD_ID, PLAYER_A, PLAYER_B);
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/live_production_jobs');
  assert.equal(lobbyCalls.at(-1).search.get('id'), 'eq.' + PLAYER_B);

  await lobby.startProductionJob(WORLD_ID, PLAYER_A, 7, 14, {}, {
    recipeId: 'lab_reagents', facilityId: 63, inputCost: 133, outputQuantity: 5, durationMinutes: 5, idempotencyKey: 'k1'
  });
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_start_production_job');
  assert.equal(lobbyCalls.at(-1).body.p_facility_object_id, 63);
  assert.equal(lobbyCalls.at(-1).body.p_idempotency_key, 'k1');

  await lobby.collectProductionJob(WORLD_ID, PLAYER_A, PLAYER_B, 8, 15, {});
  assert.equal(lobbyCalls.at(-1).path, '/rest/v1/rpc/live_collect_production_job');
  assert.equal(lobbyCalls.at(-1).body.p_job, PLAYER_B);

  // 2. http.cjs route dispatch checks
  const httpCalls = [];
  const runtimeStub = {
    warehouses: async (t, id) => { httpCalls.push(['warehouses', t, id]); return { warehouses: [] }; },
    warehouseCommand: async (t, id, b) => { httpCalls.push(['warehouseCommand', t, id, b]); return { lotId: 'l1' }; },
    freightServices: async (t, id) => { httpCalls.push(['freightServices', t, id]); return { services: [] }; },
    freightCommand: async (t, id, b) => { httpCalls.push(['freightCommand', t, id, b]); return { serviceId: 's1' }; },
    production: async (t, id) => { httpCalls.push(['production', t, id]); return { jobs: [] }; },
    productionCommand: async (t, id, b) => { httpCalls.push(['productionCommand', t, id, b]); return { jobId: 'j1' }; }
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

  assert.equal((await invoke('GET', `/worlds/${WORLD_ID}/warehouses`, null, null)).status, 401);
  assert.equal((await invoke('GET', `/worlds/${WORLD_ID}/freight`, null, null)).status, 401);
  assert.equal((await invoke('GET', `/worlds/${WORLD_ID}/production`, null, null)).status, 401);
  assert.deepEqual((await invoke('GET', `/worlds/${WORLD_ID}/warehouses`)).json, { warehouses: [] });
  assert.deepEqual((await invoke('POST', `/worlds/${WORLD_ID}/warehouses`, { type: 'deposit' })).json, { lotId: 'l1' });
  assert.deepEqual((await invoke('GET', `/worlds/${WORLD_ID}/freight`)).json, { services: [] });
  assert.deepEqual((await invoke('POST', `/worlds/${WORLD_ID}/freight`, { type: 'upsertService' })).json, { serviceId: 's1' });
  assert.deepEqual((await invoke('GET', `/worlds/${WORLD_ID}/production`)).json, { jobs: [] });
  assert.deepEqual((await invoke('POST', `/worlds/${WORLD_ID}/production`, { type: 'start' })).json, { jobId: 'j1' });
  assert.equal(httpCalls.length, 6);

  // 3. src/live/api.mjs client methods
  const { createApi } = await import('../src/live/api.mjs');
  const apiCalls = [];
  const api = createApi(
    { supabaseUrl: 'https://supa.example', publishableKey: 'pub', lobbyUrl: 'https://lobby.example', simulationUrl: 'https://sim.example' },
    async (url, opts) => {
      apiCalls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
      if (url.includes('token?grant_type=password')) return Response.json({ access_token: 'jwt-1', user: { id: PLAYER_A } });
      return Response.json({ ok: true });
    }
  );
  await api.signIn('a@b.c', 'secret');
  await api.warehouses(WORLD_ID);
  await api.warehouseCommand(WORLD_ID, { type: 'deposit' });
  await api.freightServices(WORLD_ID);
  await api.freightCommand(WORLD_ID, { type: 'upsertService' });
  await api.production(WORLD_ID);
  await api.productionCommand(WORLD_ID, { type: 'start' });
  assert.equal(
    apiCalls.slice(1).map(c => c.method + ' ' + new URL(c.url).pathname).join(','),
    `GET /worlds/${WORLD_ID}/warehouses,POST /worlds/${WORLD_ID}/warehouses,GET /worlds/${WORLD_ID}/freight,POST /worlds/${WORLD_ID}/freight,GET /worlds/${WORLD_ID}/production,POST /worlds/${WORLD_ID}/production`
  );
});

test('runtime.warehouses hides other players stored lots while keeping accurate capacity, and departed custodian allows withdrawal', async () => {
  const members = [
    { id: PLAYER_A, name: 'Owner A', checkpoint: buildParkState(21, { money: 3000 }) },
    { id: PLAYER_B, name: 'Custodian B', checkpoint: buildParkState(22, { money: 3000, depot: true }) },
    { id: PLAYER_C, name: 'Observer C', checkpoint: buildParkState(23, { money: 3000 }) }
  ];
  const store = createCustodyLogisticsStore(members, { preset: 'cooperative' });
  const runtime = createRuntime({ store, now: () => 0, saveMs: 60000, idleMs: 300000 });

  // Custodian B registers a private warehouse
  const reg = await runtime.warehouseCommand(PLAYER_B, WORLD_ID, {
    type: 'register',
    name: 'B Vault',
    warehouseType: 'general',
    handlingFee: 15,
    capacity: 16
  });

  // Owner A deposits an amber sample (unlisted, status = 'stored') and Custodian B deposits & lists a sample
  const sampleA = (await runtime.snapshot(PLAYER_A, WORLD_ID)).ownPark.s.research.samples[0];
  const depA = await runtime.warehouseCommand(PLAYER_A, WORLD_ID, {
    type: 'deposit',
    warehouseId: reg.warehouseId,
    assetKind: 'amber',
    sampleId: sampleA.id
  });
  const sampleB = (await runtime.snapshot(PLAYER_B, WORLD_ID)).ownPark.s.research.samples[0];
  const depB = await runtime.warehouseCommand(PLAYER_B, WORLD_ID, {
    type: 'deposit',
    warehouseId: reg.warehouseId,
    assetKind: 'amber',
    sampleId: sampleB.id
  });
  await runtime.warehouseCommand(PLAYER_B, WORLD_ID, {
    type: 'listLot',
    lotId: depB.lotId,
    askingUnitPrice: 80
  });

  // Observer C sees usedCapacity = 2, sees B's listed lot, and does NOT see A's stored lot!
  const whViewC = await runtime.warehouses(PLAYER_C, WORLD_ID);
  const bVaultC = whViewC.warehouses.find(w => w.id === reg.warehouseId);
  assert.equal(bVaultC.usedCapacity, 2);
  assert.equal(bVaultC.availableCapacity, 14);
  assert.ok(whViewC.lots.some(l => l.id === depB.lotId));
  assert.ok(!whViewC.lots.some(l => l.id === depA.lotId));

  // Owner A still sees their own stored lot
  const whViewA = await runtime.warehouses(PLAYER_A, WORLD_ID);
  assert.ok(whViewA.lots.some(l => l.id === depA.lotId && l.mine && l.status === 'stored'));

  // Custodian B departs the world -> Owner A can still withdraw cleanly without 409!
  store.removeMember(PLAYER_B);
  const moneyBeforeWithdraw = (await runtime.snapshot(PLAYER_A, WORLD_ID)).ownPark.s.money;
  const withdrawn = await runtime.warehouseCommand(PLAYER_A, WORLD_ID, {
    type: 'withdraw',
    lotId: depA.lotId,
    quantity: 1
  });
  assert.ok(withdrawn.shipmentId);
  assert.equal(withdrawn.ownPark.s.money, moneyBeforeWithdraw - 15 - withdrawn.freightFee);
  assert.equal(store.state.economicEvents.at(-1).event_type, 'warehouse_handling_fee');
  assert.equal(store.state.economicEvents.at(-1).flow_type, 'sink');
});
