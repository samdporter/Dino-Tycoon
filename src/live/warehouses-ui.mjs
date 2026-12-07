import { money, el, badge, formatSampleLabel } from './commerce-helpers.mjs';

const WAREHOUSE_TYPE_LABELS = {
  exchange: 'World Exchange',
  amber_repo: 'Amber repository',
  general: 'General warehouse',
  cold_chain: 'Cold-chain warehouse'
};

function exchangeFee(subtotal) {
  return Math.floor((subtotal * 2 + 50) / 100);
}

function custodianName(entry) {
  if (entry?.isExchange || entry?.warehouseType === 'exchange' || entry?.custodian === 'Exchange' || (!entry?.custodianId && !entry?.custodian)) {
    return 'World Exchange';
  }
  return entry.custodian || 'Player custodian';
}

function formatLotTitle(lot, snapshot) {
  if (lot.assetKind === 'amber') {
    const meta = lot.metadata || {};
    if (meta.id || meta.site) {
      return formatSampleLabel({
        id: meta.id ?? meta.sampleId ?? lot.id,
        site: meta.site || 'unknown',
        grade: meta.grade ?? 1,
        degraded: Boolean(meta.degraded)
      }, snapshot);
    }
    return 'Amber sample';
  }
  const qty = lot.quantity ?? 1;
  return 'Laboratory reagents × ' + qty;
}

/**
 * Creates the Warehouses & Custody panel controller.
 */
export function createWarehousesPanel({
  root,
  api,
  onUpdate,
  onShipmentCreated,
  run: runProp,
  getWorld: getWorldProp,
  status: statusProp
} = {}) {
  const panel = root || document.getElementById('warehouses-panel');
  const run = runProp || (fn => fn());
  const status = statusProp || (() => {});
  let worldId = null;
  const getWorld = getWorldProp || (() => worldId);

  let snapshot = null;
  let data = null;

  let body = panel.querySelector('[data-panel-body]');
  if (!body) {
    body = el('div', null, 'panel-body');
    body.dataset.panelBody = 'true';
    panel.append(body);
  }
  body.replaceChildren();

  const intro = el('p', 'Deposit amber or laboratory reagents into World Exchange or player-operated custody warehouses, trade in custody without shipping, or withdraw with competitive freight.', 'notice');
  const refreshBtn = el('button', 'Refresh warehouses', 'secondary');
  refreshBtn.type = 'button';

  // Warehouses list
  const warehousesHeading = el('h4', 'World & player warehouses');
  const warehousesList = el('ul', null, 'commerce-list');

  // Register warehouse form
  const regSection = el('section', null, 'commerce-subsection');
  regSection.append(el('h4', 'Register player warehouse'));
  const regForm = document.createElement('form');

  const regNameLabel = el('label', 'Warehouse name');
  const regNameInput = document.createElement('input');
  regNameInput.name = 'name';
  regNameInput.maxLength = 60;
  regNameInput.minLength = 2;
  regNameInput.required = true;
  regNameInput.placeholder = 'e.g. Morrison Cold Hub';
  regNameLabel.append(regNameInput);

  const regTypeLabel = el('label', 'Warehouse type');
  const regTypeSelect = document.createElement('select');
  regTypeSelect.name = 'warehouseType';
  for (const [val, label] of [['amber_repo', 'Amber repository'], ['general', 'General warehouse'], ['cold_chain', 'Cold-chain warehouse']]) {
    regTypeSelect.add(new Option(label, val));
  }
  regTypeLabel.append(regTypeSelect);

  const regCapLabel = el('label', 'Capacity');
  const regCapInput = document.createElement('input');
  regCapInput.name = 'capacity';
  regCapInput.type = 'number';
  regCapInput.min = '1';
  regCapInput.max = '200';
  regCapInput.step = '1';
  regCapInput.value = '16';
  regCapInput.required = true;
  regCapLabel.append(regCapInput);

  const regFeeLabel = el('label', 'Handling fee (£)');
  const regFeeInput = document.createElement('input');
  regFeeInput.name = 'handlingFee';
  regFeeInput.type = 'number';
  regFeeInput.min = '0';
  regFeeInput.max = '500';
  regFeeInput.step = '1';
  regFeeInput.value = '10';
  regFeeInput.required = true;
  regFeeLabel.append(regFeeInput);

  const regSubmit = el('button', 'Register warehouse');
  regSubmit.type = 'submit';
  regForm.append(regNameLabel, regTypeLabel, regCapLabel, regFeeLabel, regSubmit);
  regSection.append(regForm);

  // Deposit form
  const depositSection = el('section', null, 'commerce-subsection');
  depositSection.append(el('h4', 'Deposit to custody'));
  const depositForm = document.createElement('form');

  const depWhLabel = el('label', 'Target warehouse');
  const depWhSelect = document.createElement('select');
  depWhSelect.name = 'warehouseId';
  depWhSelect.required = true;
  depWhLabel.append(depWhSelect);

  const depKindLabel = el('label', 'Asset kind');
  const depKindSelect = document.createElement('select');
  depKindSelect.name = 'assetKind';
  depKindSelect.add(new Option('Amber sample', 'amber'));
  depKindSelect.add(new Option('Laboratory reagents', 'lab_reagents'));
  depKindLabel.append(depKindSelect);

  const depSampleLabel = el('label', 'Select amber sample');
  const depSampleSelect = document.createElement('select');
  depSampleSelect.name = 'sampleId';
  depSampleLabel.append(depSampleSelect);

  const depQtyLabel = el('label', 'Quantity');
  const depQtyInput = document.createElement('input');
  depQtyInput.name = 'quantity';
  depQtyInput.type = 'number';
  depQtyInput.min = '1';
  depQtyInput.max = '1000';
  depQtyInput.step = '1';
  depQtyInput.value = '1';
  depQtyLabel.append(depQtyInput);

  const depStockNote = el('p', '', 'notice');
  const depSubmit = el('button', 'Deposit to custody');
  depSubmit.type = 'submit';
  depositForm.append(depWhLabel, depKindLabel, depSampleLabel, depQtyLabel, depStockNote, depSubmit);
  depositSection.append(depositForm);

  // Custody inventory lots
  const lotsHeading = el('h4', 'Custody inventory lots');
  const lotsList = el('ul', null, 'commerce-list');

  body.append(intro, refreshBtn, warehousesHeading, warehousesList, regSection, depositSection, lotsHeading, lotsList);

  function syncDepositFields() {
    const kind = depKindSelect.value;
    const isAmber = kind === 'amber';
    depSampleLabel.hidden = !isAmber;
    depQtyLabel.hidden = isAmber;
    depSampleSelect.required = isAmber;
    depQtyInput.required = !isAmber;

    const samples = data?.mySamples ?? snapshot?.ownPark?.s?.research?.samples ?? [];
    const prevSample = depSampleSelect.value;
    depSampleSelect.replaceChildren();
    if (!samples.length) {
      const opt = new Option('No amber samples available', '');
      opt.disabled = true;
      depSampleSelect.add(opt);
    } else {
      for (const s of samples) {
        depSampleSelect.add(new Option(formatSampleLabel(s, snapshot), String(s.id)));
      }
      if ([...depSampleSelect.options].some(o => o.value === prevSample)) {
        depSampleSelect.value = prevSample;
      }
    }

    const stock = Number(data?.commodities?.lab_reagents ?? snapshot?.ownPark?.s?.liveCommodities?.lab_reagents ?? 0);
    depStockNote.textContent = isAmber
      ? 'Available amber samples: ' + samples.length
      : 'Available lab_reagents stock: ' + stock;
    if (!isAmber && stock > 0) {
      depQtyInput.max = String(stock);
    } else {
      depQtyInput.max = '1000';
    }
  }

  function renderWarehouses() {
    warehousesList.replaceChildren();
    const list = data?.warehouses || [];
    const prevWh = depWhSelect.value;
    depWhSelect.replaceChildren();
    const activeWarehouses = list.filter(w => w.active !== false);
    if (!activeWarehouses.length) {
      const opt = new Option('No active warehouses', '');
      opt.disabled = true;
      depWhSelect.add(opt);
    } else {
      for (const w of activeWarehouses) {
        const cust = custodianName(w);
        const used = w.usedCapacity ?? 0;
        const cap = w.capacity ?? 0;
        depWhSelect.add(new Option(w.name + ' (' + cust + ' · ' + used + '/' + cap + ')', w.id));
      }
      if ([...depWhSelect.options].some(o => o.value === prevWh)) depWhSelect.value = prevWh;
    }

    if (!list.length) {
      warehousesList.append(el('li', 'No warehouses loaded yet. Open or refresh to view warehouses.'));
      return;
    }
    for (const w of list) {
      const li = document.createElement('li');
      const header = el('div', null, 'badge-row');
      const wType = w.warehouseType || w.warehouse_type || 'general';
      const cust = custodianName(w);
      header.append(
        el('strong', w.name),
        badge(WAREHOUSE_TYPE_LABELS[wType] || wType),
        badge(cust, w.isExchange ? 'success' : '')
      );
      if (w.mine) header.append(badge('Your warehouse', 'success'));
      const region = w.location?.region || w.region || 'central';
      const used = w.usedCapacity ?? w.used_capacity ?? 0;
      const cap = w.capacity ?? 0;
      const fee = w.handlingFee ?? w.handling_fee ?? 0;
      const detail = el('p',
        'Region: ' + region +
        ' · Capacity: ' + used + ' / ' + cap +
        ' · Handling fee: ' + money(fee)
      );
      li.append(header, detail);
      warehousesList.append(li);
    }
  }

  function matchingCarriersForLot(lot) {
    const targetKind = lot.assetKind === 'amber' ? 'amber' : 'commodity';
    return (data?.carrierServices || []).filter(svc => {
      if (svc.active === false) return false;
      if (svc.assetKind !== targetKind) return false;
      if (lot.ownerId && svc.carrierId === lot.ownerId) return false;
      if (lot.custodianId && svc.carrierId === lot.custodianId) return false;
      return true;
    });
  }

  function renderLots() {
    lotsList.replaceChildren();
    const lots = data?.lots || [];
    if (!lots.length) {
      lotsList.append(el('li', 'No custody inventory lots yet.'));
      return;
    }
    for (const lot of lots) {
      const li = document.createElement('li');
      const header = el('div', null, 'badge-row');
      header.append(el('strong', formatLotTitle(lot, snapshot)));
      if (lot.forSale) {
        header.append(badge('Listed @ ' + money(lot.unitPrice) + '/unit', 'warning'));
      } else {
        header.append(badge(lot.status === 'stored' ? 'Stored' : (lot.status || 'Stored'), 'empty'));
      }
      if (lot.mine) header.append(badge('Yours', 'success'));

      const ownerLine = el('p', 'Owner: ' + (lot.owner || 'Owner'));
      const custodianLine = el('p', 'Custodian: ' + (lot.custodian === 'Exchange' ? 'World Exchange' : (lot.custodian || 'World Exchange')));
      const locName = lot.location?.warehouseName || lot.warehouseName || 'Warehouse';
      const locRegion = lot.location?.region ? ' (' + lot.location.region + ')' : '';
      const locationLine = el('p', 'Location: ' + locName + locRegion);

      li.append(header, ownerLine, custodianLine, locationLine);

      if (lot.mine && !lot.forSale && (lot.status === 'stored' || lot.canWithdraw)) {
        // List for sale inline
        const listControls = el('div', null, 'inline-controls');
        const priceLabel = el('label', 'Asking unit price (£)');
        const priceInput = document.createElement('input');
        priceInput.type = 'number';
        priceInput.min = '1';
        priceInput.max = '100000';
        priceInput.step = '1';
        priceInput.value = '100';
        priceLabel.append(priceInput);

        const listBtn = el('button', 'List for sale');
        listBtn.type = 'button';
        listBtn.addEventListener('click',event => run(async () => {
          const world = getWorld();
          if (!world) return;
          const askingUnitPrice = Math.floor(Number(priceInput.value));
          if (!Number.isSafeInteger(askingUnitPrice) || askingUnitPrice < 1 || askingUnitPrice > 100000) {
            status('Asking unit price must be an integer between £1 and £100,000.', true);
            return;
          }
          const result = await api.warehouseCommand(world, {
            type: 'listLot',
            lotId: lot.id,
            askingUnitPrice
          });
          onUpdate?.(result);
          status('Inventory lot listed for sale in custody.');
          await refresh(world);
        }, event));
        listControls.append(priceLabel, listBtn);
        li.append(listControls);

        // Withdraw inline
        const withdrawControls = el('div', null, 'inline-controls');
        let qtyInput = null;
        if (lot.assetKind !== 'amber') {
          const qtyLabel = el('label', 'Withdraw quantity');
          qtyInput = document.createElement('input');
          qtyInput.type = 'number';
          qtyInput.min = '1';
          qtyInput.max = String(lot.quantity ?? 1);
          qtyInput.step = '1';
          qtyInput.value = String(lot.quantity ?? 1);
          qtyLabel.append(qtyInput);
          withdrawControls.append(qtyLabel);
        }

        const carrierLabel = el('label', 'Carrier service');
        const carrierSelect = document.createElement('select');
        carrierSelect.add(new Option('NPC freight (standard)', ''));
        for (const svc of matchingCarriersForLot(lot)) {
          const tier = svc.speedTier === 'express' ? 'Express' : 'Standard';
          carrierSelect.add(new Option(
            svc.carrierName + ' · ' + tier + ' · ' + money(svc.baseCharge) + ' + ' + money(svc.ratePer100Km) + '/100km',
            svc.id
          ));
        }
        carrierLabel.append(carrierSelect);

        const withdrawBtn = el('button', 'Withdraw', 'secondary');
        withdrawBtn.type = 'button';
        withdrawBtn.addEventListener('click',event => run(async () => {
          const world = getWorld();
          if (!world) return;
          const quantity = lot.assetKind === 'amber' ? 1 : Math.floor(Number(qtyInput?.value));
          if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > (lot.quantity ?? 1)) {
            status('Invalid withdrawal quantity.', true);
            return;
          }
          const payload = {
            type: 'withdraw',
            lotId: lot.id,
            quantity,
            ...(carrierSelect.value ? { carrierServiceId: carrierSelect.value } : {})
          };
          const result = await api.warehouseCommand(world, payload);
          onUpdate?.(result);
          status('Custody withdrawal dispatched.');
          await refresh(world);
          await onShipmentCreated?.(result);
        }, event));
        withdrawControls.append(carrierLabel, withdrawBtn);
        li.append(withdrawControls);
      } else if (lot.mine && lot.forSale) {
        const unlistBtn = el('button', 'Unlist', 'secondary');
        unlistBtn.type = 'button';
        unlistBtn.addEventListener('click',event => run(async () => {
          const world = getWorld();
          if (!world) return;
          const result = await api.warehouseCommand(world, {
            type: 'listLot',
            lotId: lot.id,
            askingUnitPrice: null
          });
          onUpdate?.(result);
          status('Lot removed from sale.');
          await refresh(world);
        }, event));
        li.append(unlistBtn);
      } else if (!lot.mine && lot.forSale && lot.canBuy !== false) {
        const buyWrap = el('div', null, 'inline-controls');
        let buyQtyInput = null;
        if (lot.assetKind !== 'amber') {
          const qtyLabel = el('label', 'Buy quantity');
          buyQtyInput = document.createElement('input');
          buyQtyInput.type = 'number';
          buyQtyInput.min = '1';
          buyQtyInput.max = String(lot.quantity ?? 1);
          buyQtyInput.step = '1';
          buyQtyInput.value = '1';
          qtyLabel.append(buyQtyInput);
          buyWrap.append(qtyLabel);
        }

        const costPreview = el('p', '', 'notice');
        const updateBuyPreview = () => {
          const qty = lot.assetKind === 'amber' ? 1 : Math.max(1, Math.min(lot.quantity ?? 1, Math.floor(Number(buyQtyInput?.value) || 1)));
          const subtotal = qty * (lot.unitPrice ?? 0);
          const fee = exchangeFee(subtotal);
          costPreview.textContent = 'Item subtotal: ' + money(subtotal) + ' · 2% fee: ' + money(fee) + ' · Total cost: ' + money(subtotal + fee);
        };
        updateBuyPreview();
        buyQtyInput?.addEventListener('input', updateBuyPreview);

        const buyBtn = el('button', 'Buy in custody (no shipping)');
        buyBtn.type = 'button';
        buyBtn.addEventListener('click',event => run(async () => {
          const world = getWorld();
          if (!world) return;
          const quantity = lot.assetKind === 'amber' ? 1 : Math.floor(Number(buyQtyInput?.value));
          if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > (lot.quantity ?? 1)) {
            status('Invalid purchase quantity.', true);
            return;
          }
          const result = await api.warehouseCommand(world, {
            type: 'buyLot',
            lotId: lot.id,
            quantity
          });
          onUpdate?.(result);
          status('Custody lot purchased without shipping.');
          await refresh(world);
        }, event));
        buyWrap.append(buyBtn);
        li.append(costPreview, buyWrap);
      }

      lotsList.append(li);
    }
  }

  function render() {
    renderWarehouses();
    syncDepositFields();
    renderLots();
  }

  async function refresh(explicitWorldId) {
    const world = explicitWorldId || getWorld();
    if (!world) return;
    worldId = world;
    const next = await api.warehouses(world);
    if ((explicitWorldId || getWorld()) !== world) return;
    data = next;
    render();
  }

  depKindSelect.addEventListener('change', syncDepositFields);
  refreshBtn.addEventListener('click',event => run(() => refresh(), event));

  regForm.addEventListener('submit', event => {
    event.preventDefault();
    const world = getWorld();
    if (!world) return;
    const payload = {
      type: 'register',
      name: regNameInput.value.trim(),
      warehouseType: regTypeSelect.value,
      capacity: Math.floor(Number(regCapInput.value)),
      handlingFee: Math.floor(Number(regFeeInput.value))
    };
    run(async () => {
      const result = await api.warehouseCommand(world, payload);
      onUpdate?.(result);
      regNameInput.value = '';
      status('Warehouse registered.');
      await refresh(world);
    }, event);
  });

  depositForm.addEventListener('submit', event => {
    event.preventDefault();
    const world = getWorld();
    if (!world) return;
    const warehouseId = depWhSelect.value;
    if (!warehouseId) {
      status('Select an active warehouse first.', true);
      return;
    }
    const assetKind = depKindSelect.value;
    const payload = { type: 'deposit', warehouseId, assetKind };
    if (assetKind === 'amber') {
      const sampleId = Number(depSampleSelect.value);
      if (!Number.isSafeInteger(sampleId) || sampleId < 1) {
        status('Select an amber sample to deposit.', true);
        return;
      }
      payload.sampleId = sampleId;
    } else {
      const quantity = Math.floor(Number(depQtyInput.value));
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        status('Enter a valid quantity to deposit.', true);
        return;
      }
      payload.quantity = quantity;
    }
    run(async () => {
      const result = await api.warehouseCommand(world, payload);
      onUpdate?.(result);
      status('Deposited into warehouse custody.');
      await refresh(world);
    }, event);
  });

  render();

  return {
    update(value) {
      snapshot = value || null;
      if (value?.worldId) worldId = value.worldId;
      if (!value) {
        worldId = null;
        data = null;
        regForm.reset();
        depositForm.reset();
      }
      render();
    },
    refresh,
    clear() {
      data = null;
      if ('open' in panel) panel.open = false;
      render();
    }
  };
}
