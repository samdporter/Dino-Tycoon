import { buildTradeLesson } from './trade-lesson-model.mjs';
import { money, siteName } from './commerce-helpers.mjs';
import { quickSaleTradeoff } from './procurement-ui.mjs';

const cash = money;

export function createTradeLesson({ root, getWorld, getSnapshot, api, procurementPanel, exchangePanel,
  researchPanel, hqTabs, run }) {
  let world = null, generation = 0, board = null, exchange = null;
  let procurementState = 'idle', exchangeState = 'idle', receipt = null;
  let stockSignature = '', museumSignature = '', playerSignature = '', expeditionSignature = '', receiptSignature = '';
  let refreshTimer = null, receiptChanged = false;
  const $ = id => root.querySelector('#' + id);
  const list = $('trade-stock'), offers = $('trade-offers'), bid = $('trade-bid');

  function render() {
    const snapshot = getSnapshot();
    if (!snapshot || !root.open) return;
    const model = buildTradeLesson(snapshot, board, exchange);
    const nextReceipt = model.receipt;
    if (nextReceipt && (!receipt || (Date.parse(nextReceipt.at) || 0) > (Date.parse(receipt.at) || 0))) {
      receipt = nextReceipt;
      receiptChanged = true;
    }
    const stockSig = JSON.stringify(model.stock);
    if (stockSig !== stockSignature) {
      stockSignature = stockSig; list.replaceChildren();
      for (const sample of model.stock || []) {
        const li = document.createElement('li');
        li.textContent = `Sample #${sample.id} · ${siteName(sample.site, snapshot)} · Grade ${sample.grade}` +
          (sample.reserved ? ' · reserved' : '') + (sample.degraded ? ' · degraded' : '');
        list.append(li);
      }
      if (!list.children.length) list.append(Object.assign(document.createElement('li'), {textContent:'No amber samples in your collection.'}));
    }
    const museumSig = JSON.stringify([procurementState, model.museum, board?.cycle]);
    if (museumSig !== museumSignature) {
      museumSignature = museumSig; offers.replaceChildren();
      if (procurementState === 'loading') offers.append(Object.assign(document.createElement('p'), {textContent:'Checking museum offers…'}));
      else if (procurementState === 'unavailable') offers.append(Object.assign(document.createElement('p'), {textContent:'Museum offers are unavailable on this server.'}));
      else if (procurementState === 'error') offers.append(Object.assign(document.createElement('p'), {textContent:'Museum offers could not be loaded. Refresh trade options to try again.'}));
      else if (procurementState === 'ready') {
      const items = model.museum || [];
      const dailyLeft = Math.max(0, Number(board?.cycle?.sampleLimit || 0) - Number(board?.cycle?.samplesSold || 0));
      const capacity = document.createElement('p'); capacity.textContent = `${dailyLeft} of ${Number(board?.cycle?.sampleLimit || 0)} museum sample units remain today (UTC).`;
      offers.append(capacity);
      if (!items.length) {
        const empty = document.createElement('p');
        empty.textContent = dailyLeft === 0
          ? 'No museum units remain in today’s UTC cycle. Offers reset with the next cycle.'
          : 'No matching museum buyer for your current amber right now.';
        offers.append(empty);
      }
      for (const offer of items) {
        const card = document.createElement('article'); card.className = 'trade-offer';
        const title = document.createElement('strong'); title.textContent = `${offer.buyer || 'Museum'} · ${offer.title || 'Amber offer'}`;
        const detail = document.createElement('p');
        const ids = (offer.sampleIds || []).map(id => '#' + id).join(' + ');
        detail.textContent = `${ids} · You receive ${cash(offer.payout)} immediately` +
          ((offer.sampleIds || []).length > 1 ? ' for the pair' : ' for one sample');
        const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Review museum sale';
        button.addEventListener('click', () => run(async () => {
          const clickedWorld = getWorld(); if (!clickedWorld) return;
          hqTabs.focusPanel('procurement-panel', {silent:true});
          const refreshed = await procurementPanel.refresh();
          if (getWorld() !== clickedWorld) return;
          const ok = refreshed && (procurementPanel.reviewOffer?.(offer.offerId, offer.sampleIds) || false);
          if (!ok) $('trade-message').textContent = 'That offer or sample selection changed. Refresh trade options and review again.';
          else { $('trade-message').textContent = ''; document.getElementById('procurement-detail')?.scrollIntoView({behavior:'smooth',block:'center'}); }
        }));
        card.append(title, detail, button); offers.append(card);
      }
      const quick = items.find(item => (item.sampleIds || []).length === 1);
      const quickOffer = quick && board?.offers?.find(item => String(item.id) === String(quick.offerId));
      if (quickOffer && quickSaleTradeoff(quickOffer, quick.sampleIds, board)?.closesForDay) {
        const note = document.createElement('p');
        note.textContent = 'Choosing the one-sample quick sale closes the matched-pair offer for this UTC day. This is separate from having no matching buyer.';
        offers.append(note);
      }
      }
    }
    const playerSig = JSON.stringify([exchangeState, model.player, exchange?.bids]);
    if (playerSig !== playerSignature) {
      playerSignature = playerSig; bid.replaceChildren();
      if (exchangeState === 'loading') bid.textContent = 'Checking player orders…';
      else if (exchangeState === 'error') bid.textContent = 'Player orders could not be loaded. Refresh trade options to try again.';
      else if (exchangeState === 'ready') {
      if (model.player) {
        const p = model.player;
        const remaining = exchange?.bids?.find(order => String(order.id) === String(p.orderId))?.remainingQuantity;
        const detail = document.createElement('p'); detail.textContent = `${p.buyer} · 1 sample (#${p.sampleId}) of ${remaining ?? 1} remaining · You receive ${cash(p.payout)}; buyer pays fees and freight`;
        const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Review player bid';
        button.addEventListener('click', () => run(async () => {
          const clickedWorld = getWorld(); if (!clickedWorld) return;
          hqTabs.focusPanel('exchange-panel', {silent:true});
          await exchangePanel.refresh();
          if (getWorld() !== clickedWorld) return;
          const ok = exchangePanel.reviewBid?.(p.orderId, p.sampleId) || false;
          if (!ok) $('trade-message').textContent = 'That order or sample is no longer available. Refresh trade options and review again.';
          else { $('trade-message').textContent = ''; document.getElementById('exchange-panel')?.scrollIntoView({behavior:'smooth',block:'center'}); }
        }));
        bid.append(detail, button);
      } else bid.textContent = 'No matching open player bid right now.';
      }
    }
    const expedition = model.expedition;
    $('trade-open-expedition').disabled = !expedition || !expedition.canStart;
    const expeditionSig = JSON.stringify([expedition, snapshot?.research?.summary?.funding]);
    if (expeditionSig !== expeditionSignature) {
    expeditionSignature = expeditionSig;
    $('trade-expedition').textContent = expedition
      ? `${expedition.name} · ${expedition.local ? 'nearby' : 'distant'} site · quoted total ${cash(expedition.cost ?? expedition.cashCost)}` +
        (expedition.cashCost != null && Number(expedition.cashCost) !== Number(expedition.cost) ? ` · park cash ${cash(expedition.cashCost)}` : '') +
        ` · ${expedition.minDays ?? '?'}–${expedition.maxDays ?? '?'} game days` +
        (!expedition.canStart ? ` · Not available: ${expedition.reason || 'check the laboratory'}.` : '. Results and sale value are uncertain.')
      : 'Expedition quotes are not available yet.';
    }
    const settled = receipt;
    const receiptSig = JSON.stringify(settled);
    if (receiptSig !== receiptSignature) {
      receiptSignature = receiptSig;
      const receiptRoot = $('trade-receipt'); receiptRoot.replaceChildren();
      if (settled) {
        receiptRoot.append(document.createTextNode(`${settled.buyer || settled.source || 'Buyer'} paid ${cash(settled.payout)} for ${settled.count} sample(s). This is cash received; profit also depends on how the amber was obtained.`));
        const supply = document.createElement('button'); supply.type = 'button'; supply.className = 'secondary'; supply.textContent = 'Explore recurring supply';
        supply.addEventListener('click', () => hqTabs.focusPanel('commerce-panel'));
        receiptRoot.append(document.createTextNode(' '), supply);
      }
    }
  }

  async function loadOptions(force = false) {
    const currentWorld = getWorld(); if (!currentWorld) return;
    if (!force && world === currentWorld && (procurementState !== 'idle' || exchangeState !== 'idle')) return;
    if (world !== currentWorld) {
      world = currentWorld; receipt = null; receiptSignature = '';
      $('trade-receipt').replaceChildren();
    }
    const ownGeneration = ++generation;
    procurementState = exchangeState = 'loading'; board = exchange = null; render();
    $('trade-message').textContent = 'Checking museum offers and player orders…';
    receiptChanged = false;
    const procurementPromise = api.procurement(currentWorld).then(value => {
      if (world !== currentWorld || generation !== ownGeneration) return;
      board = value; procurementState = 'ready';
      render();
    }).catch(error => {
      if (world !== currentWorld || generation !== ownGeneration) return;
      procurementState = error?.status === 404 ? 'unavailable' : 'error';
      render();
    });
    const exchangePromise = api.exchange(currentWorld).then(value => {
      if (world !== currentWorld || generation !== ownGeneration) return;
      exchange = value; exchangeState = 'ready';
      render();
    }).catch(() => {
      if (world !== currentWorld || generation !== ownGeneration) return;
      exchangeState = 'error';
      render();
    });
    await Promise.all([procurementPromise, exchangePromise]);
    if (world === currentWorld && generation === ownGeneration) {
      render();
      const museumResult = procurementState === 'ready' ? 'Museum offers refreshed.' :
        procurementState === 'unavailable' ? 'Museum offers unavailable.' : 'Museum offers could not be refreshed.';
      const playerResult = exchangeState === 'ready' ? 'Player orders refreshed.' : 'Player orders could not be refreshed.';
      $('trade-message').textContent = `${museumResult} ${playerResult}${receiptChanged ? ' Sale receipt updated.' : ''}`;
    }
  }
  function syncRefreshTimer() {
    clearInterval(refreshTimer); refreshTimer = null;
    if (root.open && getWorld() && !document.body.classList.contains('in-park')) {
      refreshTimer = setInterval(() => {
        if (document.body.classList.contains('in-park')) { clearInterval(refreshTimer); refreshTimer = null; return; }
        loadOptions(true);
      }, 45000);
    }
  }
  root.addEventListener('toggle', () => { if (root.open) loadOptions(); syncRefreshTimer(); });
  $('trade-refresh').addEventListener('click', () => { $('trade-message').textContent = ''; loadOptions(true); });
  $('trade-open-procurement').addEventListener('click', () => run(async () => { hqTabs.focusPanel('procurement-panel', {silent:true}); await procurementPanel.refresh(); }));
  $('trade-open-exchange').addEventListener('click', () => run(async () => { hqTabs.focusPanel('exchange-panel', {silent:true}); await exchangePanel.refresh(); }));
  $('trade-open-expedition').addEventListener('click', () => {
    hqTabs.focusPanel('research-panel', {silent:true});
    const expedition = buildTradeLesson(getSnapshot(), board, exchange).expedition;
    const reviewed = expedition && researchPanel.reviewExpedition?.(expedition.siteId);
    if (!reviewed) {
      document.getElementById('research-action').value = 'researchExpedition'; researchPanel.update(getSnapshot());
      const selection = document.getElementById('research-item'); if (selection && expedition?.siteId && [...selection.options].some(option => option.value === String(expedition.siteId))) selection.value = String(expedition.siteId);
    }
    document.getElementById('research-form')?.scrollIntoView({behavior:'smooth',block:'center'});
  });
  $('trade-buy-amber').addEventListener('click', () => {
    hqTabs.focusPanel('research-panel', {silent:true});
    const reviewed = researchPanel.reviewAmberPurchase?.();
    if (!reviewed) { document.getElementById('research-action').value = 'researchBuyLot'; researchPanel.update(getSnapshot()); }
    document.getElementById('research-form')?.scrollIntoView({behavior:'smooth',block:'center'});
  });
  return {
    open() { root.open = true; root.querySelector(':scope > summary')?.focus({preventScroll:true}); root.scrollIntoView({behavior:'smooth',block:'start'}); $('trade-message').textContent = ''; if (world !== getWorld() || (procurementState !== 'loading' && exchangeState !== 'loading')) loadOptions(true); render(); syncRefreshTimer(); },
    update(snapshot) {
      if (!snapshot) return;
      const currentWorld = getWorld();
      if (world && currentWorld !== world) {
        world = currentWorld; generation++; board = exchange = null; receipt = null;
        procurementState = exchangeState = 'idle';
        stockSignature = museumSignature = playerSignature = expeditionSignature = receiptSignature = '';
        $('trade-receipt').replaceChildren(); $('trade-message').textContent = '';
        if (root.open && !document.body.classList.contains('in-park')) loadOptions(true);
      } else render();
    },
    resume() {
      if (!root.open || !getWorld()) return;
      loadOptions(true);
      syncRefreshTimer();
    },
    onMutation(worldId) {
      if (worldId !== getWorld() || worldId !== world || !root.open || document.body.classList.contains('in-park')) return;
      $('trade-message').textContent = '';
      loadOptions(true);
    },
    clear() {
      world = null; generation++; board = exchange = null; procurementState = exchangeState = 'idle'; receipt = null;
      stockSignature = museumSignature = playerSignature = expeditionSignature = receiptSignature = '';
      clearInterval(refreshTimer); refreshTimer = null; root.open = false;
      $('trade-receipt').replaceChildren(); $('trade-message').textContent = '';
    }
  };
}
