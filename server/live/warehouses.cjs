const { LobbyError } = require('./lobby.cjs');
const { createPark } = require('./park.cjs');
const { exchangeFee, reserveEscrowAmount, creditEscrowAmount, isInt } = require('./exchange.cjs');

const WAREHOUSE_TYPES = ['exchange', 'amber_repo', 'general', 'cold_chain'];
const REGISTERABLE_WAREHOUSE_TYPES = new Set(['amber_repo', 'general', 'cold_chain']);
const COMMODITY_KINDS = ['lab_reagents'];
const VALID_ASSET_KINDS = new Set(['amber', ...COMMODITY_KINDS]);

function validateRegisterWarehouse(input, industryView, parkRegion = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new LobbyError(400, 'Invalid warehouse registration');
  }
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 2 || name.length > 60) {
    throw new LobbyError(400, 'Warehouse name must be between 2 and 60 characters');
  }
  if (typeof input.warehouseType !== 'string' || !REGISTERABLE_WAREHOUSE_TYPES.has(input.warehouseType)) {
    throw new LobbyError(400, 'Invalid warehouse type');
  }
  if (!isInt(input.handlingFee, 0, 500)) {
    throw new LobbyError(400, 'Handling fee must be an integer between 0 and 500');
  }
  const coldOnline = industryView?.counts?.coldStores?.online ?? 0;
  const depotsOnline = industryView?.counts?.depots?.online ?? 0;
  const maxCap = Math.min(200, 24 * coldOnline + 16 * depotsOnline);
  if (maxCap <= 0) {
    throw new LobbyError(409, 'Build and connect a cold store or freight depot first');
  }
  if (!isInt(input.capacity, 1, maxCap)) {
    throw new LobbyError(400, `Warehouse capacity must be between 1 and ${maxCap}`);
  }
  return {
    name,
    warehouseType: input.warehouseType,
    handlingFee: input.handlingFee,
    capacity: input.capacity,
    region: parkRegion || null
  };
}

function shouldCreditCustodian(warehouse, custodianPark, subjectPark, subjectId) {
  if (!custodianPark || custodianPark === subjectPark) return false;
  const wType = warehouse?.warehouse_type ?? warehouse?.warehouseType;
  if (wType === 'exchange') return false;
  const hasExplicitNull = ('custodian_id' in (warehouse || {}) && warehouse.custodian_id === null)
    || ('custodianId' in (warehouse || {}) && warehouse.custodianId === null);
  if (hasExplicitNull) return false;
  const custodianId = warehouse?.custodian_id ?? warehouse?.custodianId ?? null;
  if (subjectId && custodianId && custodianId === subjectId) return false;
  return true;
}

function stageDeposit({ actorPark, custodianPark, warehouse, assetKind, sampleId, quantity, actorId, makePark = createPark }) {
  if (!actorPark || !warehouse) throw new LobbyError(400, 'Invalid warehouse deposit request');
  if (warehouse.active === false) throw new LobbyError(409, 'Warehouse is inactive');
  if (typeof assetKind !== 'string' || !VALID_ASSET_KINDS.has(assetKind)) {
    throw new LobbyError(400, 'Invalid warehouse asset kind');
  }

  let qty;
  if (assetKind === 'amber') {
    if (!Number.isSafeInteger(sampleId) || sampleId < 1) {
      throw new LobbyError(400, 'Invalid amber sample ID');
    }
    qty = quantity === undefined ? 1 : quantity;
    if (qty !== 1) throw new LobbyError(400, 'Amber deposit quantity must be 1');
  } else {
    qty = quantity;
    if (!isInt(qty, 1, 1000)) {
      throw new LobbyError(400, 'Commodity deposit quantity must be a positive integer');
    }
  }

  if (Number.isSafeInteger(warehouse.capacity)) {
    const used = Number.isSafeInteger(warehouse.used_capacity)
      ? warehouse.used_capacity
      : (Number.isSafeInteger(warehouse.usedCapacity) ? warehouse.usedCapacity : 0);
    if (used + qty > warehouse.capacity) {
      throw new LobbyError(409, 'Warehouse capacity exceeded');
    }
  }

  const handlingFee = warehouse.handling_fee ?? warehouse.handlingFee ?? 0;
  if (!Number.isSafeInteger(handlingFee) || handlingFee < 0) {
    throw new LobbyError(400, 'Invalid warehouse handling fee');
  }

  const actor = makePark({ save: actorPark.checkpoint() });
  const creditCustodian = shouldCreditCustodian(warehouse, custodianPark, actorPark, actorId);
  const custodian = creditCustodian ? makePark({ save: custodianPark.checkpoint() }) : null;

  if (handlingFee > 0) {
    const feeRes = reserveEscrowAmount(actor, handlingFee);
    if (!feeRes.ok) throw new LobbyError(409, 'Insufficient funds for warehouse handling fee');
    if (custodian) {
      const creditRes = creditEscrowAmount(custodian, handlingFee);
      if (!creditRes.ok) throw new LobbyError(409, creditRes.msg);
    }
  }

  let metadata;
  if (assetKind === 'amber') {
    const rel = actor.releaseAmberForCustody(sampleId);
    if (!rel.ok) throw new LobbyError(409, rel.msg);
    metadata = rel.sample;
  } else {
    const adj = actor.adjustCommodity(assetKind, -qty);
    if (!adj.ok) throw new LobbyError(409, adj.msg);
    metadata = { commodity: assetKind };
  }

  return { actor, custodian, metadata, quantity: qty };
}

function stageBuyWarehouseLot({ buyerPark, sellerPark, lot, quantity, buyerId, makePark = createPark }) {
  if (!buyerPark || !sellerPark || !lot) throw new LobbyError(400, 'Invalid warehouse lot purchase');
  const sellerId = lot.owner_id ?? lot.ownerId ?? null;
  if (buyerPark === sellerPark || (buyerId && sellerId && buyerId === sellerId)) {
    throw new LobbyError(409, 'Cannot buy your own warehouse lot');
  }

  const assetKind = lot.asset_kind ?? lot.assetKind;
  const available = lot.quantity ?? 1;
  const qty = assetKind === 'amber' ? (quantity === undefined ? 1 : quantity) : quantity;
  if (assetKind === 'amber' && qty !== 1) {
    throw new LobbyError(400, 'Amber lot purchase quantity must be 1');
  }
  if (!Number.isSafeInteger(qty) || qty < 1) {
    throw new LobbyError(400, 'Invalid purchase quantity');
  }
  if (qty > available) {
    throw new LobbyError(409, 'Requested quantity exceeds lot availability');
  }

  const unitPrice = lot.unit_price ?? lot.unitPrice ?? lot.price;
  if (!Number.isSafeInteger(unitPrice) || unitPrice < 1 || lot.for_sale === false || (lot.status && lot.status !== 'listed')) {
    throw new LobbyError(409, 'Warehouse lot is not listed for sale');
  }

  const subtotal = unitPrice * qty;
  const commercialFee = exchangeFee(subtotal);
  const buyer = makePark({ save: buyerPark.checkpoint() });
  const seller = makePark({ save: sellerPark.checkpoint() });

  const debit = reserveEscrowAmount(buyer, subtotal + commercialFee);
  if (!debit.ok) throw new LobbyError(409, 'Insufficient funds to purchase warehouse lot');
  const credit = creditEscrowAmount(seller, subtotal);
  if (!credit.ok) throw new LobbyError(409, credit.msg);

  return { buyer, seller, subtotal, commercialFee };
}

function stageWithdrawLot({ ownerPark, custodianPark, carrierPark, warehouse, lot, quantity, freightFee = 0, carrierCost = 0, ownerId, makePark = createPark }) {
  if (!ownerPark || !warehouse || !lot) throw new LobbyError(400, 'Invalid warehouse withdrawal request');

  const assetKind = lot.asset_kind ?? lot.assetKind;
  const available = lot.quantity ?? 1;
  const qty = assetKind === 'amber'
    ? (quantity === undefined ? 1 : quantity)
    : (quantity === undefined ? available : quantity);
  if (!Number.isSafeInteger(qty) || qty < 1 || (assetKind === 'amber' && qty !== 1)) {
    throw new LobbyError(400, 'Invalid withdrawal quantity');
  }
  if (qty > available) {
    throw new LobbyError(409, 'Requested withdrawal quantity exceeds lot balance');
  }

  const handlingFee = warehouse.handling_fee ?? warehouse.handlingFee ?? 0;
  if (!Number.isSafeInteger(handlingFee) || handlingFee < 0 ||
      !Number.isSafeInteger(freightFee) || freightFee < 0 ||
      !Number.isSafeInteger(carrierCost) || carrierCost < 0) {
    throw new LobbyError(400, 'Invalid withdrawal fee parameters');
  }

  const totalCost = handlingFee + freightFee;
  const owner = makePark({ save: ownerPark.checkpoint() });
  if (totalCost > 0) {
    const debit = reserveEscrowAmount(owner, totalCost);
    if (!debit.ok) throw new LobbyError(409, 'Insufficient funds for warehouse withdrawal and freight');
  }

  const lotOwnerId = ownerId ?? lot.owner_id ?? lot.ownerId ?? null;
  const creditCustodian = shouldCreditCustodian(warehouse, custodianPark, ownerPark, lotOwnerId);
  const custodian = creditCustodian ? makePark({ save: custodianPark.checkpoint() }) : null;
  if (custodian && handlingFee > 0) {
    const credit = creditEscrowAmount(custodian, handlingFee);
    if (!credit.ok) throw new LobbyError(409, credit.msg);
  }

  let carrier = null;
  if (carrierPark) {
    carrier = makePark({ save: carrierPark.checkpoint() });
    if (carrierCost > 0) {
      const cDebit = reserveEscrowAmount(carrier, carrierCost);
      if (!cDebit.ok) throw new LobbyError(409, 'Carrier has insufficient funds for operating costs');
    }
  }

  return { owner, custodian, carrier, totalCost };
}

function warehouseView(warehouses = [], lots = [], parks = new Map(), actor = null) {
  const nameOf = id => {
    if (!id) return 'Exchange';
    return (parks instanceof Map ? parks.get(id)?.name : parks?.[id]?.name) || 'Former member';
  };

  const warehouseById = new Map();
  const projectedWarehouses = (warehouses || []).map(w => {
    const custodianId = w.custodian_id ?? w.custodianId ?? null;
    const warehouseType = w.warehouse_type ?? w.warehouseType ?? 'general';
    const isExchange = warehouseType === 'exchange' || !custodianId;
    const custodian = isExchange ? 'Exchange' : nameOf(custodianId);
    const capacity = w.capacity ?? 0;
    const usedCapacity = w.used_capacity ?? w.usedCapacity ?? 0;
    const item = {
      id: w.id,
      name: w.name,
      warehouseType,
      isExchange,
      custodianId,
      custodian,
      location: {
        region: w.region ?? null,
        parkName: custodian
      },
      handlingFee: w.handling_fee ?? w.handlingFee ?? 0,
      capacity,
      usedCapacity,
      availableCapacity: Math.max(0, capacity - usedCapacity),
      mine: Boolean(actor && custodianId === actor),
      active: w.active !== false
    };
    warehouseById.set(w.id, item);
    return item;
  });

  const projectedLots = (lots || []).map(l => {
    const warehouseId = l.warehouse_id ?? l.warehouseId ?? null;
    const wh = warehouseById.get(warehouseId);
    const ownerId = l.owner_id ?? l.ownerId ?? null;
    const custodianId = l.custodian_id ?? l.custodianId ?? wh?.custodianId ?? null;
    const owner = nameOf(ownerId);
    const custodian = wh ? wh.custodian : (custodianId ? nameOf(custodianId) : 'Exchange');
    const unitPrice = l.unit_price ?? l.unitPrice ?? null;
    const quantity = l.quantity ?? 1;
    const forSale = Boolean(l.for_sale ?? l.forSale ?? (unitPrice !== null && unitPrice > 0 && (!l.status || l.status === 'listed')));
    return {
      id: l.id,
      warehouseId,
      warehouseName: wh?.name || l.warehouse_name || null,
      assetKind: l.asset_kind ?? l.assetKind,
      metadata: l.asset_metadata ?? l.metadata ?? {},
      quantity,
      ownerId,
      owner,
      custodianId,
      custodian,
      location: {
        warehouseId,
        warehouseName: wh?.name || l.warehouse_name || null,
        region: wh?.location?.region ?? l.region ?? null
      },
      unitPrice,
      forSale,
      status: l.status || (forSale ? 'listed' : 'stored'),
      mine: Boolean(actor && ownerId === actor),
      canBuy: Boolean(actor && forSale && ownerId !== actor && quantity > 0),
      canWithdraw: Boolean(actor && ownerId === actor && quantity > 0 && l.status !== 'withdrawing' && l.status !== 'withdrawn'),
      createdAt: l.created_at ?? null
    };
  });

  return { warehouses: projectedWarehouses, lots: projectedLots };
}

module.exports = {
  WAREHOUSE_TYPES,
  COMMODITY_KINDS,
  validateRegisterWarehouse,
  stageDeposit,
  stageBuyWarehouseLot,
  stageWithdrawLot,
  warehouseView
};
