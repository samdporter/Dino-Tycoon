import {
  money, el, badge, siteName, populateSiteSelect,
  renderSamplePicker, jumpToPanel, captureDraftControls
} from './commerce-helpers.mjs';

function sampleMatchesBid(sample, bid) {
  return Boolean(sample) && (!bid.site || sample.site === bid.site) &&
    Number(sample.grade) >= Number(bid.minGrade) && (bid.allowDegraded || !sample.degraded) && !sample.reserved;
}

export function createExchangePanel({ run, getWorld, api, applySnapshot, status, openShipments, refreshShipments, confirm }) {
  const $ = id => document.getElementById(id);
  const panel = $('exchange-panel');
  let snapshot = null;
  let book = null;
  let sessionFills = [];

  function populateSites() {
    populateSiteSelect($('exchange-po-site'), snapshot, { value: '', label: 'Any dig site' });
    populateSiteSelect($('exchange-site-view'), snapshot, { value: 'overall', label: 'All dig sites' });
  }

  function updateOrderPreview() {
    const qty = Math.max(1, Math.min(20, Math.floor(Number($('exchange-po-qty').value) || 0)));
    const maxUnitPrice = Math.max(1, Math.floor(Number($('exchange-po-price').value) || 0));
    const maxFreight = Math.max(1, Math.floor(Number($('exchange-po-freight').value) || 0));
    const itemSubtotal = qty * maxUnitPrice;
    const feePerUnit = Math.floor((maxUnitPrice * 2 + 99) / 100);
    const maxBrokerage = qty * feePerUnit;
    const maxFreightTotal = qty * maxFreight;
    const totalEscrow = itemSubtotal + maxBrokerage + maxFreightTotal;
    $('exchange-po-preview').textContent =
      'Item subtotal: ' + money(itemSubtotal) +
      ' · Max brokerage fee (2%): ' + money(maxBrokerage) +
      ' · Max freight: ' + money(maxFreightTotal) +
      ' · Total escrow required: ' + money(totalEscrow);
  }

  function renderSummary() {
    const root = $('exchange-summary');
    root.replaceChildren();
    if (!book) {
      root.append(el('p', 'Open or refresh the exchange to view market prices.', 'notice'));
      return;
    }
    const key = $('exchange-site-view').value || 'overall';
    const stats = key === 'overall' ? book.overall : (book.bySite?.[key] || book.overall);
    if (!stats) return;

    const badges = el('div', null, 'badge-row');
    if (stats.sampleSize === 0) badges.append(badge('No trades yet', 'empty'));
    if (stats.stale) badges.append(badge('Stale', 'stale'));
    if (!stats.stale && stats.sampleSize > 0) badges.append(badge('Active market', 'success'));
    root.append(badges);

    const grid = el('div', null, 'economy-grid');
    const metric = (label, value) => {
      const card = el('div', null, 'metric-card');
      card.append(el('span', label), el('strong', value));
      grid.append(card);
    };
    metric('Best Bid', stats.bestBid !== null && stats.bestBid !== undefined ? money(stats.bestBid) : '—');
    metric('Best Ask', stats.bestAsk !== null && stats.bestAsk !== undefined ? money(stats.bestAsk) : '—');
    metric('Spread %', stats.spreadPct !== null && stats.spreadPct !== undefined ? stats.spreadPct + '%' : '—');
    metric('Recent Volume', String(stats.recentVolume ?? 0));
    metric('Median Price', stats.sampleSize > 0 && stats.medianPrice !== null ? money(stats.medianPrice) : 'No trades yet');
    metric('VWAP Price', stats.sampleSize > 0 && stats.vwapPrice !== null ? money(stats.vwapPrice) : 'No trades yet');
    metric('Sample Size', String(stats.sampleSize ?? 0));
    root.append(grid);
  }

  function renderBids() {
    const list = $('exchange-bids');
    const restoreDrafts = captureDraftControls(list);
    list.replaceChildren();
    const bids = book?.bids || [];
    if (!bids.length) {
      list.append(el('li', book ? 'No open purchase orders.' : 'Refresh the Exchange to view purchase orders.'));
      return;
    }
    const availableSamples = book?.mySamples ?? snapshot?.ownPark?.s?.research?.samples ?? [];

    for (const bid of bids) {
      const li = document.createElement('li');
      li.dataset.draftKey = 'bid:' + bid.id + ':' + bid.remainingQuantity + ':' + bid.expired;
      const header = el('div', null, 'badge-row');
      header.append(el('strong', bid.buyer + ' · ' + siteName(bid.site, snapshot) + ' · Grade ' + bid.minGrade + '+'));
      if (bid.expired) header.append(badge('Expired', 'danger'));
      else if (bid.filledQuantity > 0) header.append(badge('Partial ' + bid.filledQuantity + '/' + bid.quantity, 'warning'));
      else header.append(badge('Open', 'success'));
      if (bid.mine) header.append(badge('Your PO'));

      const detail = el('p',
        'Qty: ' + bid.filledQuantity + '/' + bid.quantity + ' filled (' + bid.remainingQuantity + ' left)' +
        ' · Max price: ' + money(bid.maxUnitPrice) + '/unit' +
        ' · Max freight: ' + money(bid.maxFreightPerUnit) + '/unit' +
        (bid.allowDegraded ? ' · Degraded ok' : ' · Pristine only') +
        (bid.expiresAt ? ' · Expires ' + new Date(bid.expiresAt).toLocaleString() : '')
      );
      li.append(header, detail);

      if (bid.freightEstimate) {
        li.append(el('p', 'Your freight estimate: ' + money(bid.freightEstimate.fee) + '/unit (' + bid.freightEstimate.km + ' km)'));
      }

      if (bid.canFill) {
        const controls = el('div', null, 'inline-controls');
        const pickerWrap = el('div', null, 'tag-grid');
        const boxes = renderSamplePicker(pickerWrap, availableSamples, {
          site: bid.site,
          minGrade: bid.minGrade,
          allowDegraded: bid.allowDegraded
        }, snapshot);

        const priceLabel = el('label', 'Fill unit price (£)');
        const priceInput = document.createElement('input');
        priceInput.type = 'number';
        priceInput.min = '1';
        priceInput.max = String(bid.maxUnitPrice);
        priceInput.step = '1';
        priceInput.value = String(bid.maxUnitPrice);
        priceLabel.append(priceInput);

        const fillBtn = el('button', 'Fulfil');
        fillBtn.type = 'button';
        fillBtn.disabled = boxes.length === 0;
        fillBtn.addEventListener('click',event => run(async () => {
          const world = getWorld();
          if (!world) return;
          const sampleIds = boxes.filter(b => b.checked).map(b => Number(b.value));
          const unitPrice = Math.floor(Number(priceInput.value));
          if (!sampleIds.length) { status('Select at least one matching amber sample to fulfil.', true); return; }
          if (sampleIds.length > bid.remainingQuantity) {
            status('Selected more samples than remaining order quantity (' + bid.remainingQuantity + ').', true);
            return;
          }
          if (!Number.isSafeInteger(unitPrice) || unitPrice < 1 || unitPrice > bid.maxUnitPrice) {
            status('Unit price must be between £1 and ' + money(bid.maxUnitPrice) + '.', true);
            return;
          }
          const subtotal = sampleIds.length * unitPrice;
          const brokerage = Math.floor((subtotal * 2 + 50) / 100);
          const freightPerUnit = Number(bid.freightEstimate?.fee);
          const freightEstimate = Number.isSafeInteger(freightPerUnit) && freightPerUnit >= 0
            ? freightPerUnit * sampleIds.length : null;
          const selected = sampleIds.map(id => '#' + id).join(', ');
          const freight = freightEstimate == null ? 'route freight' : 'estimated freight of ' + money(freightEstimate);
          const breakdown = 'Sell ' + sampleIds.length + ' amber ' + (sampleIds.length === 1 ? 'sample' : 'samples') +
            ' (' + selected + ') at ' + money(unitPrice) + ' each? You receive ' + money(subtotal) +
            '. The buyer pays ' + money(brokerage) + ' brokerage and ' + freight + ' from funds held in escrow.';
          const approve = confirm ? await confirm(breakdown) :
            (typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(breakdown) : true);
          if (!approve || getWorld() !== world) return;
          const result = await api.exchangeCommand(world, {
            type: 'fillOrder',
            orderId: bid.id,
            sampleIds,
            unitPrice
          });
          if (getWorld() !== world) return;
          if (result?.ownPark) applySnapshot?.(result);
          if (Array.isArray(result?.shipmentIds) && result.shipmentIds.length) {
            sessionFills.unshift({
              id: result.fillId || ('fill-' + Date.now()),
              orderId: bid.id,
              buyer: bid.buyer,
              seller: snapshot?.parkName || 'Your park',
              site: bid.site,
              quantity: sampleIds.length,
              unitPrice,
              subtotal: sampleIds.length * unitPrice,
              shipmentIds: result.shipmentIds,
              createdAt: new Date().toISOString()
            });
          }
          status('Purchase order fulfilled. Cargo dispatched.');
          await refresh();
          await refreshShipments?.();
        }, event));

        li.append(pickerWrap);
        controls.append(priceLabel, fillBtn);
        li.append(controls);
      }

      if (bid.mine && !bid.expired) {
        const cancelBtn = el('button', 'Cancel', 'secondary');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click',event => run(async () => {
          const world = getWorld();
          if (!world) return;
          const result = await api.exchangeCommand(world, { type: 'cancelOrder', orderId: bid.id });
          if (result?.ownPark) applySnapshot?.(result);
          status('Purchase order cancelled and remaining escrow refunded.');
          await refresh();
        }, event));
        li.append(cancelBtn);
      }
      list.append(li);
    }
    restoreDrafts();
  }

  function renderAsks() {
    const list = $('exchange-asks');
    list.replaceChildren();
    const asks = book?.asks || [];
    if (!asks.length) {
      list.append(el('li', 'No open amber sell offers.'));
      return;
    }
    for (const ask of asks) {
      const li = document.createElement('li');
      li.append(
        el('strong', siteName(ask.site, snapshot) + ' · Grade ' + ask.grade + (ask.degraded ? ' · Degraded' : '')),
        el('p', ask.seller + ' · ' + money(ask.price) + (ask.freightEstimate ? ' · Freight ' + money(ask.freightEstimate.fee) + ' (' + ask.freightEstimate.km + ' km)' : ''))
      );
      list.append(li);
    }
  }

  function renderFills() {
    const list = $('exchange-fills');
    list.replaceChildren();
    const serverFills = book?.recentFills || book?.fills || [];
    const seen = new Set(serverFills.map(f => f.id).filter(Boolean));
    const fills = [...serverFills, ...sessionFills.filter(f => !seen.has(f.id))];
    if (!fills.length) {
      list.append(el('li', 'No completed fills yet.'));
      return;
    }
    for (const fill of fills) {
      const li = document.createElement('li');
      const qty = fill.quantity ?? 1;
      const unitPrice = fill.unitPrice ?? fill.unit_price ?? 0;
      const subtotal = fill.subtotal ?? (qty * unitPrice);
      li.append(
        el('strong', (fill.seller || 'Seller') + ' → ' + (fill.buyer || 'Buyer') + ' · ' + siteName(fill.site, snapshot)),
        el('p',
          qty + ' unit(s) @ ' + money(unitPrice) + ' = ' + money(subtotal) +
          (fill.commercialFee ? ' · Fee ' + money(fill.commercialFee) : '') +
          (fill.freightFee ? ' · Freight ' + money(fill.freightFee) : '') +
          (fill.createdAt ? ' · ' + new Date(fill.createdAt).toLocaleString() : '')
        )
      );
      const shipmentIds = fill.shipmentIds || fill.shipment_ids || [];
      if (shipmentIds.length) {
        const links = el('div', null, 'badge-row');
        for (const shId of shipmentIds) {
          const btn = el('button', 'Shipment ' + String(shId).slice(0, 8), 'secondary');
          btn.type = 'button';
          btn.addEventListener('click',event => run(async () => {
            if (openShipments) await openShipments();
            else {
              jumpToPanel('shipments-panel');
              await refreshShipments?.();
            }
          }, event));
          links.append(btn);
        }
        li.append(links);
      }
      list.append(li);
    }
  }

  function render() {
    populateSites();
    renderSummary();
    renderBids();
    renderAsks();
    renderFills();
  }

  async function refresh() {
    const world = getWorld();
    if (!world) return;
    try {
      const next = await api.exchange(world);
      if (getWorld() !== world) return;
      book = next;
      render();
    } catch (error) {
      if (getWorld() !== world) return;
      book = null;
      render();
      throw error;
    }
  }

  function reviewBid(orderId, sampleId) {
    const bid = book?.bids?.find(item => String(item.id) === String(orderId));
    const sample = (book?.mySamples ?? snapshot?.ownPark?.s?.research?.samples ?? [])
      .find(item => String(item.id) === String(sampleId));
    if (!bid || !bid.canFill || bid.expired || !sample || !sampleMatchesBid(sample, bid)) return false;
    const item = $('exchange-bids').querySelector('[data-draft-key="bid:' + bid.id + ':' + bid.remainingQuantity + ':' + bid.expired + '"]');
    if (!item) return false;
    const checkbox = [...item.querySelectorAll('input[type="checkbox"]')]
      .find(input => String(input.value) === String(sampleId));
    const price = item.querySelector('input[type="number"]');
    if (!checkbox || !price) return false;
    for (const input of item.querySelectorAll('input[type="checkbox"]')) input.checked = input === checkbox;
    price.value = String(bid.maxUnitPrice);
    item.scrollIntoView?.({ block: 'nearest' });
    checkbox.focus();
    return true;
  }

  $('exchange-site-view').addEventListener('change', renderSummary);
  for (const id of ['exchange-po-qty', 'exchange-po-price', 'exchange-po-freight']) {
    $(id).addEventListener('input', updateOrderPreview);
  }
  $('refresh-exchange').addEventListener('click',event => run(refresh, event));
  $('exchange-po-form').addEventListener('submit', event => {
    event.preventDefault();
    const world = getWorld();
    if (!world) return;
    const payload = {
      type: 'createOrder',
      site: $('exchange-po-site').value || null,
      minGrade: Number($('exchange-po-grade').value),
      allowDegraded: $('exchange-po-degraded').checked,
      quantity: Number($('exchange-po-qty').value),
      maxUnitPrice: Number($('exchange-po-price').value),
      maxFreightPerUnit: Number($('exchange-po-freight').value),
      expiresHours: Number($('exchange-po-expiry').value)
    };
    run(async () => {
      const result = await api.exchangeCommand(world, payload);
      if (result?.ownPark) applySnapshot?.(result);
      status('Purchase order placed and escrow reserved.');
      await refresh();
    }, event);
  });

  populateSites();
  updateOrderPreview();

  return {
    update(value) {
      snapshot = value;
      populateSites();
      if (!value) {
        book = null;
        sessionFills = [];
        $('exchange-po-form').reset();
        updateOrderPreview();
        render();
      } else if (book) {
        render();
      }
    },
    refresh,
    reviewBid,
    open() {
      jumpToPanel('exchange-panel');
      return refresh();
    },
    clear() {
      book = null;
      sessionFills = [];
      panel.open = false;
      render();
    }
  };
}
