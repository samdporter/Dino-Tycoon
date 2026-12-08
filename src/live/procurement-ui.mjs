import { money, el, siteName } from './commerce-helpers.mjs';

const idKey = id => String(id);

export function eligibleSamples(offer, inventory) {
  if (!offer?.available || !Array.isArray(offer.eligibleSampleIds)) return [];
  const ids = new Set(offer.eligibleSampleIds.map(idKey));
  return (inventory || []).filter(sample => ids.has(idKey(sample.id)) && !sample.reserved);
}

export function previewProcurementFill(offer, sampleIds, inventory = []) {
  const ids = Array.isArray(sampleIds) ? sampleIds : [];
  const required = Number(offer?.requiredSamples);
  if (!offer?.available || !Number.isInteger(required) || ids.length !== required ||
      new Set(ids.map(idKey)).size !== ids.length || Number(offer.remaining) < required) {
    return { valid: false, total: 0, count: ids.length, sampleIds: ids };
  }
  const eligible = new Set((offer.eligibleSampleIds || []).map(idKey));
  const quotes = new Map((offer.quotes || []).map(quote => [idKey(quote.sampleId), Number(quote.payout)]));
  if (ids.some(id => !eligible.has(idKey(id)) || !Number.isSafeInteger(quotes.get(idKey(id))) || quotes.get(idKey(id)) < 0)) {
    return { valid: false, total: 0, count: ids.length, sampleIds: ids };
  }
  if (offer.slot === 'pair') {
    const samples = ids.map(id => inventory.find(sample => idKey(sample.id) === idKey(id)));
    if (samples.some(sample => !sample) ||
        (offer.sameSite && samples.some(sample => sample.site !== samples[0].site)) ||
        (offer.requiresGrade2 && !samples.some(sample => Number(sample.grade) >= 2))) {
      return { valid: false, total: 0, count: ids.length, sampleIds: ids,
        reason: 'A matched pair needs distinct same-site samples and at least one Grade 2+.' };
    }
  }
  return {
    valid: true,
    total: ids.reduce((sum, id) => sum + quotes.get(idKey(id)), 0),
    count: ids.length,
    sampleIds: ids
  };
}

export function formatCycleWindow(cycle) {
  const now = Date.parse(cycle?.serverNow);
  const expires = Date.parse(cycle?.expiresAt);
  if (!Number.isFinite(now) || !Number.isFinite(expires)) return 'Expiry unavailable';
  if (expires <= now) return 'Procurement window closed';
  const hours = Math.floor((expires - now) / 3600000);
  const minutes = Math.ceil(((expires - now) % 3600000) / 60000);
  const left = hours
    ? hours + (hours === 1 ? ' hour' : ' hours') + (minutes ? ' ' + minutes + ' min' : '') + ' left'
    : minutes + ' min left';
  const date = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', timeZone: 'UTC'
  }).format(expires);
  return left + ' · Expires ' + date + ' UTC (real time)';
}

function bestMatchedPairPayout(offer, inventory, excludedIds = []) {
  if (!offer?.available || offer.slot !== 'pair') return 0;
  const excluded = new Set(excludedIds.map(idKey));
  const samples = eligibleSamples(offer, inventory)
    .filter(sample => !excluded.has(idKey(sample.id)))
    .filter(sample => Number(sample.grade) >= Number(offer.minimumGrade ?? 1));
  const quotes = new Map((offer.quotes || []).map(item => [idKey(item.sampleId), Number(item.payout)]));
  let best = 0;
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) {
      const a = samples[i], b = samples[j];
      if (offer.sameSite && a.site !== b.site) continue;
      if (offer.requiresGrade2 && Number(a.grade) < 2 && Number(b.grade) < 2) continue;
      const total = quotes.get(idKey(a.id)) + quotes.get(idKey(b.id));
      if (Number.isSafeInteger(total)) best = Math.max(best, total);
    }
  }
  return best;
}

export function quickSaleTradeoff(offer, sampleIds, board) {
  const ids = Array.isArray(sampleIds) ? sampleIds : [];
  if (offer?.slot !== 'quick' || ids.length !== 1) return null;
  const pair = (board?.offers || []).find(item => item.slot === 'pair');
  if (!pair) return null;
  const before = bestMatchedPairPayout(pair, board.inventory || []);
  if (!before) return null;
  const after = bestMatchedPairPayout(pair, board.inventory || [], ids);
  return { closesForDay: true, breaksPairStock: after === 0, matchedPairNet: before };
}

function requirementText(offer) {
  const requirements = [
    offer.requiredSamples === 2 ? '2 samples' : '1 sample',
    'Grade ' + (offer.minimumGrade ?? 1) + '+',
    offer.allowDegraded ? 'degraded accepted' : 'fresh amber only'
  ];
  if (offer.sameSite) requirements.push('same dig site');
  if (offer.requiresGrade2) requirements.push('at least one Grade 2+');
  return requirements.join(' · ');
}

export function createProcurementPanel({ root, getWorld, api, applySnapshot, run, confirm, onNavigate }) {
  const $ = id => root.querySelector('#' + id);
  const offersRoot = $('procurement-offers');
  const statusEl = $('procurement-status');
  const detail = $('procurement-detail');
  const inventoryRoot = $('procurement-inventory');
  const fieldset = $('procurement-sample-fieldset');
  const previewEl = $('procurement-preview');
  const receiptEl = $('procurement-receipt');
  const nextSteps = $('procurement-next-steps');
  let board = null;
  let selectedOfferId = null;
  let selectedIds = new Set();
  let lastReceipt = null;

  function setMessage(message, error = false) {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', error);
  }

  function formatSample(sample, offer) {
    const quote = offer?.quotes?.find(item => idKey(item.sampleId) === idKey(sample.id));
    return 'Sample #' + sample.id + ' · ' + siteName(sample.site) + ' · Grade ' + sample.grade +
      (sample.degraded ? ' · Degraded' : '') +
      (sample.reserved ? ' · Reserved' + (sample.reason ? ': ' + sample.reason : '') : '') +
      (quote ? ' · ' + money(quote.payout) + ' net' : ' · Does not meet this offer');
  }

  function renderSelection() {
    const offer = board?.offers?.find(item => idKey(item.id) === idKey(selectedOfferId));
    if (!offer) {
      detail.hidden = true;
      fieldset.disabled = true;
      $('procurement-confirm').disabled = true;
      return;
    }
    detail.hidden = false;
    fieldset.disabled = !offer.available;
    $('procurement-detail-title').textContent = offer.title + ' · Choose amber samples';
    $('procurement-terms').textContent = requirementText(offer) + ' · Immediate settlement · No freight or handling fee.';
    inventoryRoot.replaceChildren();
    const eligible = new Set(eligibleSamples(offer, board.inventory).map(sample => idKey(sample.id)));
    for (const sample of board.inventory || []) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = 'procurement-sample';
      input.value = String(sample.id);
      input.checked = selectedIds.has(idKey(sample.id));
      input.disabled = !eligible.has(idKey(sample.id));
      input.addEventListener('change', () => {
        if (input.checked) selectedIds.add(idKey(sample.id));
        else selectedIds.delete(idKey(sample.id));
        updatePreview(offer);
      });
      label.append(input, document.createTextNode(formatSample(sample, offer)));
      inventoryRoot.append(label);
    }
    updatePreview(offer);
  }

  function updatePreview(offer) {
    const ids = [...selectedIds];
    const quote = previewProcurementFill(offer, ids, board?.inventory || []);
    const limit = Number(board?.cycle?.sampleLimit) || 0;
    const sold = Number(board?.cycle?.samplesSold) || 0;
    const remainingAfter = Math.max(0, limit - sold - (quote.valid ? quote.count : 0));
    const tradeoff = quote.valid ? quickSaleTradeoff(offer, ids, board) : null;
    previewEl.textContent = quote.valid
      ? 'Net payout: ' + money(quote.total) + ' · Settles immediately · ' + quote.count + ' of ' + limit +
        ' daily sample units used; ' + remainingAfter + ' remain. Selected samples leave your collection.' +
        (tradeoff?.closesForDay
          ? ' A one-sample quick sale closes the 2-sample matched-pair offer for this UTC day.' : '') +
        (tradeoff?.breaksPairStock
          ? ' This sample also removes the remaining eligible stock for that matched pair (£' +
            tradeoff.matchedPairNet.toLocaleString('en-GB') + ' quoted net), so it cannot be taken today.' : '')
      : (quote.reason || ('Select exactly ' + offer.requiredSamples + ' eligible sample' + (offer.requiredSamples === 1 ? '' : 's') +
        '. Daily limit: ' + sold + '/' + limit + ' sample units used.'));
    $('procurement-confirm').disabled = !quote.valid;
  }

  function render(nextBoard, receipt = null) {
    board = nextBoard;
    const cycle = board?.cycle || {};
    const limit = Number(cycle.sampleLimit) || 0;
    const sold = Number(cycle.samplesSold) || 0;
    setMessage((limit - sold) + ' of ' + limit + ' daily sample units available · ' + formatCycleWindow({
      serverNow: board?.serverNow, expiresAt: cycle.expiresAt
    }));
    offersRoot.replaceChildren();
    for (const offer of board?.offers || []) {
      const li = document.createElement('li');
      const head = el('div', null, 'procurement-offer-head');
      head.append(el('strong', offer.title));
      head.append(el('span', offer.slot === 'pair' ? 'Matched pair · premium' : 'Single sample'));
      const quotes = (offer.quotes || []).map(item => Number(item.payout)).filter(Number.isSafeInteger);
      const quoteText = quotes.length
        ? (Math.min(...quotes) === Math.max(...quotes)
          ? money(quotes[0]) + ' net per sample'
          : money(Math.min(...quotes)) + '–' + money(Math.max(...quotes)) + ' net per sample')
        : 'No eligible sample payout';
      li.append(head, el('p', offer.description),
        el('p', (offer.buyer || 'World buyer') + ' · ' + requirementText(offer)),
        el('p', quoteText + ' · ' + Number(offer.remaining || 0) + ' sample units left · settles immediately'));
      const eligibleCount = eligibleSamples(offer, board?.inventory).length;
      li.append(el('p', eligibleCount + ' eligible unreserved sample' + (eligibleCount === 1 ? '' : 's') + ' in your inventory'));
      const choose = el('button', idKey(selectedOfferId) === idKey(offer.id) ? 'Selected offer' : 'Review this offer', 'secondary');
      choose.type = 'button';
      choose.disabled = !offer.available || offer.remaining < offer.requiredSamples || eligibleCount < offer.requiredSamples;
      choose.addEventListener('click', () => {
        selectedOfferId = offer.id;
        selectedIds.clear();
        offersRoot.querySelectorAll('[data-procurement-selected]').forEach(node => node.removeAttribute('data-procurement-selected'));
        li.setAttribute('data-procurement-selected', 'true');
        renderSelection();
      });
      li.append(choose);
      offersRoot.append(li);
    }
    if (!(board?.offers || []).length) offersRoot.append(el('li', 'No procurement offers are available in this cycle.'));
    if (selectedOfferId != null && !(board?.offers || []).some(item => idKey(item.id) === idKey(selectedOfferId))) {
      selectedOfferId = null;
      selectedIds.clear();
    }
    renderSelection();
    lastReceipt = receipt || board?.receipts?.at(-1) || null;
    if (lastReceipt) {
      receiptEl.textContent = (lastReceipt.title || 'Amber sale completed') + ' · ' +
        Number(lastReceipt.sampleIds?.length ?? lastReceipt.samples?.length ?? 0) + ' sample(s) sold · ' +
        money(lastReceipt.payout) + ' net credited · Settled immediately.';
      nextSteps.hidden = false;
    } else {
      receiptEl.textContent = '';
      nextSteps.hidden = true;
    }
  }

  async function refresh() {
    const world = getWorld();
    if (!world) return false;
    setMessage('Refreshing procurement offers…');
    try {
      const result = await api.procurement(world);
      if (getWorld() !== world) return false;
      render(result);
      return true;
    } catch (error) {
      if (getWorld() !== world) return false;
      board = null;
      selectedOfferId = null;
      selectedIds.clear();
      offersRoot.replaceChildren();
      inventoryRoot.replaceChildren();
      detail.hidden = true;
      fieldset.disabled = true;
      $('procurement-confirm').disabled = true;
      nextSteps.hidden = true;
      setMessage(error.status === 404
        ? 'Procurement is not available on this Live server yet. Your player Exchange and other HQ services remain available.'
        : error.message || 'Could not load procurement offers. Refresh to try again.', true);
      return false;
    }
  }

  $('refresh-procurement').addEventListener('click', event => run(refresh, event));
  $('procurement-confirm').addEventListener('click', event => run(async () => {
    const world = getWorld();
    const offer = board?.offers?.find(item => idKey(item.id) === idKey(selectedOfferId));
    if (!world || !offer) return;
    const selection = previewProcurementFill(offer, [...selectedIds], board?.inventory || []);
    if (!selection.valid) return;
    const limit = Number(board.cycle.sampleLimit) || 0;
    const sold = Number(board.cycle.samplesSold) || 0;
    const selectedNames = selection.sampleIds.map(id => {
      const sample = (board.inventory || []).find(item => idKey(item.id) === idKey(id));
      return sample ? 'Sample #' + sample.id + ' · ' + siteName(sample.site) + ' · Grade ' + sample.grade : 'Sample #' + id;
    });
    const tradeoff = quickSaleTradeoff(offer, selection.sampleIds, board);
    const tradeoffText = tradeoff?.closesForDay
      ? ' A one-sample quick sale closes the 2-sample matched-pair offer for this UTC day.' +
        (tradeoff.breaksPairStock
          ? ' This sample also removes the remaining eligible stock for that pair (£' +
            tradeoff.matchedPairNet.toLocaleString('en-GB') + ' quoted net).' : '')
      : '';
    const approved = await confirm(
      'Sell ' + selection.count + ' amber sample' + (selection.count === 1 ? '' : 's') + ' to ' + offer.buyer +
      ' for £' + selection.total.toLocaleString('en-GB') + ' net? Payment settles immediately with no freight or handling fee. ' +
      'Selected: ' + selectedNames.join('; ') + '. ' +
      'The samples will leave your collection. This uses ' + selection.count + ' of ' + limit +
      ' daily sample units, leaving ' + Math.max(0, limit - sold - selection.count) + '.' + tradeoffText
    );
    if (!approved || getWorld() !== world) return;
    const result = await api.procurementCommand(world, {
      type: 'fill', offerId: offer.id, sampleIds: selection.sampleIds.map(Number)
    });
    if (getWorld() !== world) return;
    selectedIds.clear();
    selectedOfferId = null;
    render(result.board, result.receipt);
    setMessage('Amber sale settled: ' + money(result.receipt.payout) + ' net credited.');
    try {
      const snapshot = await api.snapshot(world);
      if (getWorld() === world) applySnapshot(snapshot);
    } catch {
      setMessage('Amber sale settled. Balance will update on the next park refresh.');
    }
  }, event));
  $('procurement-to-exchange').addEventListener('click', () => onNavigate('exchange-panel'));
  $('procurement-to-shipments').addEventListener('click', () => onNavigate('shipments-panel'));

  function clear() {
    board = null;
    selectedOfferId = null;
    selectedIds.clear();
    lastReceipt = null;
    offersRoot.replaceChildren();
    inventoryRoot.replaceChildren();
    detail.hidden = true;
    fieldset.disabled = true;
    $('procurement-confirm').disabled = true;
    nextSteps.hidden = true;
    receiptEl.textContent = '';
    setMessage('');
  }

  function reviewOffer(offerId, sampleIds) {
    const offer = board?.offers?.find(item => idKey(item.id) === idKey(offerId));
    const ids = Array.isArray(sampleIds) ? sampleIds : [];
    if (!offer || !previewProcurementFill(offer, ids, board?.inventory || []).valid) return false;
    selectedOfferId = offer.id;
    selectedIds = new Set(ids.map(idKey));
    renderSelection();
    detail.scrollIntoView?.({ block: 'nearest' });
    const input = inventoryRoot.querySelector('input:checked');
    input?.focus();
    return true;
  }

  return { refresh, clear, reviewOffer };
}
