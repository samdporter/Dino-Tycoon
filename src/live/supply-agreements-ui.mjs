import {
  money, el, badge, siteName, populateSiteSelect,
  renderSamplePicker, jumpToPanel, captureDraftControls
} from './commerce-helpers.mjs';

const OBLIGATION_BADGES = {
  funding_required: ['Funding required', 'warning'],
  funded: ['Funded', 'success'],
  fulfilled: ['Fulfilled', 'success'],
  completed: ['Fulfilled', 'success'],
  buyer_default: ['Buyer default', 'danger'],
  defaulted_buyer: ['Buyer default', 'danger'],
  supplier_default: ['Supplier default', 'danger'],
  defaulted_seller: ['Supplier default', 'danger'],
  cancelled: ['Cancelled', 'empty']
};

export function createSupplyAgreementsPanel({
  run, getWorld, api, applySnapshot, status,
  refreshShipments, openShipments, onDirectory
}) {
  const $ = id => document.getElementById(id);
  const panel = $('commerce-panel');
  let snapshot = null;
  let proposalsData = null;
  let supplyData = null;
  let proposalSampleBoxes = [];
  const customCounterparties = new Map();

  function populateSites() {
    populateSiteSelect($('proposal-site'), snapshot, { value: '', label: 'Any dig site' });
    populateSiteSelect($('supply-site'), snapshot, { value: '', label: 'Any dig site' });
  }

  function counterpartyList() {
    const map = new Map();
    const add = (id, name, extra = {}) => {
      if (!id) return;
      const existing = map.get(id) || {};
      map.set(id, { id, name: name || existing.name || id, ...existing, ...extra });
    };
    for (const [id, name] of customCounterparties.entries()) add(id, name);
    for (const m of proposalsData?.members || []) add(m.id, m.name, { freightEstimate: m.freightEstimate || null });
    for (const m of supplyData?.members || []) add(m.id, m.name, { freightEstimate: m.freightEstimate || null });
    for (const d of proposalsData?.directory || []) {
      add(d.memberId || d.id, d.name, {
        advertised: true,
        freightEstimate: d.freightEstimate || null,
        reputation: d.reputation || null
      });
    }
    return [...map.values()];
  }

  function populateCounterparties() {
    const entries = counterpartyList();
    for (const select of [$('proposal-counterparty'), $('supply-counterparty')]) {
      if (!select) continue;
      const prev = select.value;
      select.replaceChildren();
      if (!entries.length) {
        select.add(new Option('No other world members available', ''));
      } else {
        for (const entry of entries) {
          const label = entry.name + (entry.advertised ? ' (Directory)' : '');
          select.add(new Option(label, entry.id));
        }
      }
      if ([...select.options].some(o => o.value === prev)) select.value = prev;
    }
  }

  function availableSamples() {
    return proposalsData?.mySamples ?? supplyData?.mySamples ?? snapshot?.ownPark?.s?.research?.samples ?? [];
  }

  function updateProposalFormState() {
    const dir = $('proposal-direction').value;
    const wrap = $('proposal-samples-wrap');
    wrap.hidden = dir !== 'sell';
    if (dir === 'sell') {
      proposalSampleBoxes = renderSamplePicker($('proposal-samples'), availableSamples(), {
        site: $('proposal-site').value || null,
        minGrade: Number($('proposal-grade').value || 1),
        allowDegraded: $('proposal-degraded').checked
      }, snapshot);
    } else {
      $('proposal-samples').replaceChildren();
      proposalSampleBoxes = [];
    }

    const qty = Math.max(1, Math.min(20, Math.floor(Number($('proposal-qty').value) || 0)));
    const unitPrice = Math.max(1, Math.floor(Number($('proposal-price').value) || 0));
    const subtotal = qty * unitPrice;
    const fee = Math.floor((subtotal * 5 + 500) / 1000);
    const cpId = $('proposal-counterparty').value;
    const cp = counterpartyList().find(c => c.id === cpId);
    const freightPerUnit = cp?.freightEstimate?.fee;
    if (Number.isFinite(freightPerUnit)) {
      const freightEst = qty * freightPerUnit;
      $('proposal-preview').textContent =
        'Item price: ' + money(subtotal) +
        ' · Fee (0.5%): ' + money(fee) +
        ' · Freight est.: ' + money(freightEst) +
        ' · Total cost: ' + money(subtotal + fee + freightEst);
    } else {
      $('proposal-preview').textContent =
        'Item price: ' + money(subtotal) +
        ' · Fee (0.5%): ' + money(fee) +
        ' · Freight estimate: calculated on submit' +
        ' · Subtotal + fee: ' + money(subtotal + fee);
    }
  }

  function openShipmentLinks(shipmentIds, container) {
    if (!Array.isArray(shipmentIds) || !shipmentIds.length) return;
    const row = el('div', null, 'badge-row');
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
      row.append(btn);
    }
    container.append(row);
  }

  function renderProposals() {
    const list = $('proposal-list');
    const restoreDrafts = captureDraftControls(list);
    list.replaceChildren();
    const rows = proposalsData?.proposals || [];
    if (!rows.length) {
      list.append(el('li', 'No direct proposals yet.'));
      return;
    }
    const samples = availableSamples();

    for (const p of rows) {
      const li = document.createElement('li');
      li.dataset.draftKey = 'proposal:' + p.id + ':' + p.version + ':' + p.status;
      const header = el('div', null, 'badge-row');
      header.append(
        el('strong', (p.direction === 'buy' ? 'Buy' : 'Sell') + ' · ' + p.buyer + ' ← ' + p.seller),
        badge('v' + (p.version ?? 1)),
        badge(p.status, p.status === 'fulfilled' ? 'success' : p.status === 'open' ? 'warning' : 'empty')
      );
      const spec = p.spec || { site: null, minGrade: 1, allowDegraded: false };
      const detail = el('p',
        siteName(spec.site, snapshot) + ' · Grade ' + spec.minGrade + '+' +
        (spec.allowDegraded ? ' · Degraded ok' : '') +
        ' · Qty ' + p.quantity + ' @ ' + money(p.unitPrice) + '/unit' +
        ' · Fee ' + money(p.commercialFee) +
        ' · Freight ' + money(p.freightTotal) +
        ' · Total ' + money(p.totalCost) +
        ' · Proposer: ' + p.proposer +
        (p.expiresAt ? ' · Expires ' + new Date(p.expiresAt).toLocaleString() : '')
      );
      li.append(header, detail);
      if (p.note) li.append(el('p', 'Note: ' + p.note, 'notice'));
      openShipmentLinks(p.shipmentIds, li);

      let actionBoxes = [];
      if ((p.canAccept || p.canCounter) && p.role === 'seller') {
        const sampleWrap = el('div', null, 'tag-grid');
        actionBoxes = renderSamplePicker(sampleWrap, samples, spec, snapshot);
        li.append(sampleWrap);
      }

      if (p.canAccept || p.canCounter || p.canReject || p.canCancel) {
        const controls = el('div', null, 'inline-controls');

        if (p.canAccept) {
          const acceptBtn = el('button', 'Accept');
          acceptBtn.type = 'button';
          acceptBtn.addEventListener('click',event => run(async () => {
            const world = getWorld();
            if (!world) return;
            const payload = { type: 'accept', proposalId: p.id };
            if (p.role === 'seller') {
              const sampleIds = actionBoxes.filter(b => b.checked).map(b => Number(b.value));
              if (sampleIds.length !== p.quantity) {
                status('Select exactly ' + p.quantity + ' matching sample(s) to accept.', true);
                return;
              }
              payload.sampleIds = sampleIds;
            }
            const result = await api.proposalCommand(world, payload);
            if (result?.ownPark) applySnapshot?.(result);
            status('Proposal accepted. Shipment dispatched.');
            await refresh();
            await refreshShipments?.();
          }, event));
          controls.append(acceptBtn);
        }

        if (p.canCounter) {
          const priceLabel = el('label', 'Counter price (£)');
          const priceInput = document.createElement('input');
          priceInput.type = 'number';
          priceInput.min = '1';
          priceInput.max = '100000';
          priceInput.value = String(p.unitPrice);
          priceLabel.append(priceInput);

          const qtyLabel = el('label', 'Counter qty');
          const qtyInput = document.createElement('input');
          qtyInput.type = 'number';
          qtyInput.min = '1';
          qtyInput.max = '20';
          qtyInput.value = String(p.quantity);
          qtyLabel.append(qtyInput);

          const counterBtn = el('button', 'Counteroffer', 'secondary');
          counterBtn.type = 'button';
          counterBtn.addEventListener('click',event => run(async () => {
            const world = getWorld();
            if (!world) return;
            const unitPrice = Math.floor(Number(priceInput.value));
            const quantity = Math.floor(Number(qtyInput.value));
            const payload = { type: 'counter', proposalId: p.id, unitPrice, quantity };
            if (p.role === 'seller') {
              const sampleIds = actionBoxes.filter(b => b.checked).map(b => Number(b.value));
              if (sampleIds.length !== quantity) {
                status('Select ' + quantity + ' sample(s) matching your counteroffer quantity.', true);
                let error = controls.querySelector('.inline-error');
                if (!error) { error = el('p', '', 'inline-error'); error.setAttribute('role','alert'); controls.append(error); }
                error.textContent = 'Select ' + quantity + ' matching sample(s) above.';
                return;
              }
              payload.sampleIds = sampleIds;
            }
            const result = await api.proposalCommand(world, payload);
            if (result?.ownPark) applySnapshot?.(result);
            status('Counteroffer sent.');
            await refresh();
          }, event));
          controls.append(priceLabel, qtyLabel, counterBtn);
        }

        if (p.canReject) {
          const rejectBtn = el('button', 'Reject', 'secondary');
          rejectBtn.type = 'button';
          rejectBtn.addEventListener('click',event => run(async () => {
            const world = getWorld();
            if (!world) return;
            const result = await api.proposalCommand(world, { type: 'reject', proposalId: p.id });
            if (result?.ownPark) applySnapshot?.(result);
            status('Proposal rejected.');
            await refresh();
          }, event));
          controls.append(rejectBtn);
        }

        if (p.canCancel) {
          const cancelBtn = el('button', 'Cancel', 'secondary');
          cancelBtn.type = 'button';
          cancelBtn.addEventListener('click',event => run(async () => {
            const world = getWorld();
            if (!world) return;
            const result = await api.proposalCommand(world, { type: 'cancel', proposalId: p.id });
            if (result?.ownPark) applySnapshot?.(result);
            status('Proposal cancelled.');
            await refresh();
          }, event));
          controls.append(cancelBtn);
        }

        li.append(controls);
      }

      list.append(li);
    }
    restoreDrafts();
  }

  function renderObligationCard(ob, ag) {
    const required = ob.quantity_required ?? ob.quantity ?? 0;
    const delivered = ob.quantity_delivered ?? ob.delivered_quantity ?? 0;
    const card = el('div', null, 'obligation-card' +
      (ob.status === 'funding_required' ? ' needs-funding' : ob.status === 'funded' ? ' ready-delivery' : ''));
    card.dataset.draftKey = 'obligation:' + ob.id + ':' + ob.status + ':' + delivered;
    const [badgeText, variant] = OBLIGATION_BADGES[ob.status] || [ob.status, 'empty'];
    const row = el('div', null, 'badge-row');
    row.append(el('strong', 'Delivery #' + ob.period_number), badge(badgeText, variant));
    card.append(row);
    card.append(el('p',
      'Delivered ' + delivered + '/' + required +
      ' · Unit price ' + money(ob.unit_price) +
      ' · Escrow required ' + money(ob.escrow_required) +
      (ob.due_at ? ' · Due ' + new Date(ob.due_at).toLocaleString() : '') +
      (ob.grace_until ? ' · Grace until ' + new Date(ob.grace_until).toLocaleString() : '')
    ));

    openShipmentLinks(ob.shipment_ids || ob.shipmentIds, card);

    if (ob.canFund) {
      const fundBtn = el('button', 'Fund Next Delivery');
      fundBtn.type = 'button';
      fundBtn.addEventListener('click',event => run(async () => {
        const world = getWorld();
        if (!world) return;
        const result = await api.supplyCommand(world, { type: 'fund', obligationId: ob.id });
        if (result?.ownPark) applySnapshot?.(result);
        status('Next supply delivery funded.');
        await refresh();
      }, event));
      card.append(fundBtn);
    }

    if (ob.canDeliver) {
      const spec = {
        site: ag?.site || null,
        minGrade: ag?.min_grade ?? ag?.minGrade ?? 1,
        allowDegraded: Boolean(ag?.allow_degraded ?? ag?.allowDegraded)
      };
      const pickerWrap = el('div', null, 'tag-grid');
      const boxes = renderSamplePicker(pickerWrap, availableSamples(), spec, snapshot);
      const deliverBtn = el('button', 'Deliver');
      deliverBtn.type = 'button';
      deliverBtn.disabled = boxes.length === 0;
      deliverBtn.addEventListener('click',event => run(async () => {
        const world = getWorld();
        if (!world) return;
        const sampleIds = boxes.filter(b => b.checked).map(b => Number(b.value));
        const remaining = required - delivered;
        const allowPartial = Boolean(ag?.allow_partial ?? ag?.allowPartial);
        if (!sampleIds.length) { status('Select matching sample(s) to deliver.', true); return; }
        if (sampleIds.length > remaining || (!allowPartial && sampleIds.length !== remaining)) {
          status(allowPartial
            ? 'Select between 1 and ' + remaining + ' sample(s).'
            : 'Select exactly ' + remaining + ' sample(s) (partial deliveries disabled).', true);
          return;
        }
        const result = await api.supplyCommand(world, { type: 'deliver', obligationId: ob.id, sampleIds });
        if (result?.ownPark) applySnapshot?.(result);
        status('Supply delivery dispatched.');
        await refresh();
        await refreshShipments?.();
      }, event));
      card.append(pickerWrap, deliverBtn);
    }

    return card;
  }

  function renderSupply() {
    const repEl = $('supply-reputation');
    repEl.replaceChildren();
    const rep = supplyData?.reputation;
    if (rep) {
      const supR = Math.round((rep.supplier?.reliability ?? 0.5) * 100);
      const buyR = Math.round((rep.buyer?.reliability ?? 0.5) * 100);
      repEl.append(el('p',
        'Your commercial reputation: Supplier ' + supR + '% (n=' + (rep.supplier?.resolvedCount ?? 0) + ')' +
        ' · Buyer ' + buyR + '% (n=' + (rep.buyer?.resolvedCount ?? 0) + ')',
        'notice'
      ));
    }

    const list = $('supply-list');
    const restoreDrafts = captureDraftControls(list);
    list.replaceChildren();
    const agreements = supplyData?.agreements || [];
    const obligations = supplyData?.obligations || [];
    if (!agreements.length && !obligations.length) {
      list.append(el('li', 'No recurring supply agreements yet.'));
      return;
    }

    const obsByAgreement = new Map();
    for (const ob of obligations) {
      const key = ob.agreement_id || ob.agreementId || 'other';
      if (!obsByAgreement.has(key)) obsByAgreement.set(key, []);
      obsByAgreement.get(key).push(ob);
    }

    for (const ag of agreements) {
      const li = document.createElement('li');
      const minGrade = ag.min_grade ?? ag.minGrade ?? 1;
      const qty = ag.quantity_per_delivery ?? ag.quantityPerDelivery ?? 1;
      const unitPrice = ag.unit_price ?? ag.unitPrice ?? 0;
      const intervalH = ag.interval_hours ?? ag.intervalHours ?? 48;
      const graceH = ag.grace_hours ?? ag.graceHours ?? 6;
      const completed = ag.completed_deliveries ?? ag.completedDeliveries ?? 0;
      const total = ag.total_deliveries ?? ag.totalDeliveries ?? 0;
      const allowPartial = Boolean(ag.allow_partial ?? ag.allowPartial);

      const header = el('div', null, 'badge-row');
      header.append(
        el('strong', ag.buyer + ' ← ' + ag.seller + ' · ' + siteName(ag.site, snapshot)),
        badge(ag.status, ag.status === 'active' || ag.status === 'completed' ? 'success' : ag.status === 'defaulted' ? 'danger' : 'warning'),
        badge(completed + '/' + total + ' deliveries')
      );
      li.append(header, el('p',
        'Grade ' + minGrade + '+ · ' + qty + '/delivery @ ' + money(unitPrice) +
        ' · Every ' + intervalH + 'h · Grace ' + graceH + 'h · Partial: ' + (allowPartial ? 'Yes' : 'No')
      ));

      const controls = el('div', null, 'inline-controls');
      if (ag.canAccept) {
        const acceptBtn = el('button', 'Accept agreement');
        acceptBtn.type = 'button';
        acceptBtn.addEventListener('click',event => run(async () => {
          const world = getWorld();
          if (!world) return;
          const result = await api.supplyCommand(world, { type: 'accept', agreementId: ag.id });
          if (result?.ownPark) applySnapshot?.(result);
          status('Supply agreement activated.');
          await refresh();
        }, event));
        controls.append(acceptBtn);
      }
      if (ag.canCancel) {
        const cancelBtn = el('button', 'Cancel agreement', 'secondary');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click',event => run(async () => {
          const world = getWorld();
          if (!world) return;
          const result = await api.supplyCommand(world, { type: 'cancel', agreementId: ag.id });
          if (result?.ownPark) applySnapshot?.(result);
          status('Supply agreement cancelled.');
          await refresh();
        }, event));
        controls.append(cancelBtn);
      }
      if (controls.children.length) li.append(controls);

      const agObs = obsByAgreement.get(ag.id) || [];
      obsByAgreement.delete(ag.id);
      for (const ob of agObs) li.append(renderObligationCard(ob, ag));
      list.append(li);
    }

    for (const orphanObs of obsByAgreement.values()) {
      for (const ob of orphanObs) {
        const li = document.createElement('li');
        li.append(renderObligationCard(ob, null));
        list.append(li);
      }
    }
    restoreDrafts();
  }

  function render() {
    populateSites();
    populateCounterparties();
    updateProposalFormState();
    renderProposals();
    renderSupply();
  }

  async function refresh() {
    const world = getWorld();
    if (!world) return;
    const [pRes, sRes] = await Promise.all([
      typeof api.proposals === 'function' ? api.proposals(world) : Promise.resolve(null),
      typeof api.supply === 'function' ? api.supply(world) : Promise.resolve(null)
    ]);
    if (getWorld() !== world) return;
    if (pRes) proposalsData = pRes;
    if (sRes) supplyData = sRes;
    if (pRes?.directory) onDirectory?.(pRes.directory);
    render();
  }

  for (const id of ['proposal-direction', 'proposal-site', 'proposal-grade', 'proposal-degraded', 'proposal-counterparty']) {
    $(id).addEventListener('change', updateProposalFormState);
  }
  for (const id of ['proposal-qty', 'proposal-price']) {
    $(id).addEventListener('input', updateProposalFormState);
  }
  $('refresh-commerce').addEventListener('click',event => run(refresh, event));

  $('proposal-form').addEventListener('submit', event => {
    event.preventDefault();
    const world = getWorld();
    if (!world) return;
    const counterpartyId = $('proposal-counterparty').value;
    if (!counterpartyId) { status('Select a counterparty first.', true); return; }
    const direction = $('proposal-direction').value;
    const quantity = Math.floor(Number($('proposal-qty').value));
    const unitPrice = Math.floor(Number($('proposal-price').value));
    const sampleIds = proposalSampleBoxes.filter(b => b.checked).map(b => Number(b.value));
    if (direction === 'sell' && sampleIds.length !== quantity) {
      status('Sell proposals must select exactly ' + quantity + ' matching sample(s).', true);
      return;
    }
    const payload = {
      type: 'create',
      counterpartyId,
      direction,
      site: $('proposal-site').value || null,
      minGrade: Number($('proposal-grade').value),
      allowDegraded: $('proposal-degraded').checked,
      quantity,
      unitPrice,
      ...(direction === 'sell' ? { sampleIds } : {}),
      note: $('proposal-note').value.trim()
    };
    run(async () => {
      const result = await api.proposalCommand(world, payload);
      if (result?.ownPark) applySnapshot?.(result);
      status('Direct proposal sent.');
      await refresh();
    }, event);
  });

  $('supply-form').addEventListener('submit', event => {
    event.preventDefault();
    const world = getWorld();
    if (!world) return;
    const counterpartyId = $('supply-counterparty').value;
    if (!counterpartyId) { status('Select a counterparty first.', true); return; }
    const payload = {
      type: 'propose',
      counterpartyId,
      direction: $('supply-direction').value,
      site: $('supply-site').value || null,
      minGrade: Number($('supply-grade').value),
      allowDegraded: $('supply-degraded').checked,
      quantityPerDelivery: Math.floor(Number($('supply-qty').value)),
      unitPrice: Math.floor(Number($('supply-price').value)),
      intervalHours: Math.floor(Number($('supply-interval').value)),
      graceHours: Math.floor(Number($('supply-grace').value)),
      totalDeliveries: Math.floor(Number($('supply-total').value)),
      allowPartial: $('supply-partial').checked
    };
    run(async () => {
      const result = await api.supplyCommand(world, payload);
      if (result?.ownPark) applySnapshot?.(result);
      status('Supply agreement proposed.');
      await refresh();
    }, event);
  });

  populateSites();
  updateProposalFormState();

  return {
    update(value) {
      snapshot = value;
      populateSites();
      if (!value) {
        proposalsData = null;
        supplyData = null;
        customCounterparties.clear();
        $('proposal-form').reset();
        $('supply-form').reset();
        render();
      } else {
        updateProposalFormState();
      }
    },
    refresh,
    open() {
      jumpToPanel('commerce-panel');
      return refresh();
    },
    prefillProposal({ counterpartyId, counterpartyName, direction = 'buy' }) {
      if (counterpartyId) customCounterparties.set(counterpartyId, counterpartyName || counterpartyId);
      populateCounterparties();
      if (counterpartyId) $('proposal-counterparty').value = counterpartyId;
      $('proposal-direction').value = direction;
      updateProposalFormState();
      jumpToPanel('commerce-panel');
      $('proposal-qty').focus?.();
    },
    clear() {
      proposalsData = null;
      supplyData = null;
      customCounterparties.clear();
      panel.open = false;
      render();
    }
  };
}
