import { money, el, badge } from './commerce-helpers.mjs';

const ELIGIBLE_TYPES = new Set(['research_lab', 'live_cold_store']);

const PRESET_MODIFIERS = {
  independent: { commercialBonusQty: 0, commercialCostDiscount: 0.05 },
  cooperative: { commercialBonusQty: 1, commercialCostDiscount: 0.15 },
  industrial: { commercialBonusQty: 2, commercialCostDiscount: 0.25 }
};

function computeQuote(facility, recipe, preset) {
  if (facility?.quote) return facility.quote;
  const match = (recipe?.facilityQuotes || []).find(q => String(q.facilityId) === String(facility?.id));
  if (match) return match;

  const mod = PRESET_MODIFIERS[preset] || PRESET_MODIFIERS.cooperative;
  const specialized = Boolean(facility && (facility.commercial || facility.type === 'live_cold_store'));
  const baseInputCost = recipe?.baseQuote?.inputCost ?? 140;
  const baseOutputQty = recipe?.baseQuote?.outputQuantity ?? 4;
  const commercialOutputQty = 5;

  const inputCost = specialized
    ? Math.round(baseInputCost * (1 - mod.commercialCostDiscount))
    : baseInputCost;
  const outputQuantity = specialized
    ? commercialOutputQty + mod.commercialBonusQty
    : baseOutputQty;
  const unitCost = Math.round(inputCost / outputQuantity);
  const durationMinutes = recipe?.baseQuote?.durationMinutes ?? 5;

  return {
    inputCost,
    outputQuantity,
    unitCost,
    durationMinutes,
    specialized
  };
}

function makeIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'prod-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
}

/**
 * Creates the Production & Laboratory Reagents panel controller.
 */
export function createProductionPanel({
  root,
  api,
  onUpdate,
  run: runProp,
  getWorld: getWorldProp,
  status: statusProp
} = {}) {
  const panel = root || document.getElementById('production-panel');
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

  const intro = el('p', 'Synthesize player-owned laboratory reagents in connected, powered research laboratories or commercial cold-chain warehouses.', 'notice');
  const refreshBtn = el('button', 'Refresh production', 'secondary');
  refreshBtn.type = 'button';

  const summaryRow = el('div', null, 'badge-row');
  const presetBadge = badge('Preset: cooperative');
  const stockBadge = badge('Lab reagents: 0', 'success');
  summaryRow.append(presetBadge, stockBadge);

  // Recipe card
  const recipeCard = el('section', null, 'commerce-subsection');
  const recipeHeader = el('div', null, 'badge-row');
  recipeHeader.append(el('h4', 'Laboratory Reagents Recipe'));
  const specBadge = badge('Standard batch', 'empty');
  recipeHeader.append(specBadge);

  const facilityLabel = el('label', 'Production facility');
  const facilitySelect = document.createElement('select');
  facilitySelect.name = 'facilityId';
  facilityLabel.append(facilitySelect);

  const quoteGrid = el('div', null, 'economy-grid');
  const startBtn = el('button', 'Start batch');
  startBtn.type = 'button';

  recipeCard.append(recipeHeader, facilityLabel, quoteGrid, startBtn);

  // Jobs list
  const jobsHeading = el('h4', 'Production jobs');
  const jobsList = el('ul', null, 'commerce-list');

  body.append(intro, refreshBtn, summaryRow, recipeCard, jobsHeading, jobsList);

  function currentPreset() {
    return data?.collaborationPreset ?? data?.preset ?? snapshot?.collaborationPreset ?? 'cooperative';
  }

  function eligibleFacilities() {
    const rawFacilities = data?.facilities ?? snapshot?.industry?.facilities;
    if (Array.isArray(rawFacilities)) {
      return rawFacilities.filter(f => {
        if (!ELIGIBLE_TYPES.has(f.type)) return false;
        const online = f.online !== undefined ? Boolean(f.online) : Boolean(f.connected && f.powered);
        return online;
      });
    }
    const quotes = data?.recipes?.[0]?.facilityQuotes || [];
    return quotes.map(q => ({
      id: q.facilityId,
      type: q.facilityType,
      name: q.facilityName || q.facilityType,
      online: true,
      commercial: Boolean(q.specialized),
      quote: q
    }));
  }

  function renderQuote() {
    const facilities = eligibleFacilities();
    const selectedId = facilitySelect.value;
    const facility = facilities.find(f => String(f.id) === String(selectedId)) || facilities[0] || null;
    const recipe = (data?.recipes || []).find(r => r.id === 'lab_reagents') || data?.recipes?.[0] || null;
    const preset = currentPreset();
    const q = computeQuote(facility, recipe, preset);

    specBadge.className = q.specialized ? 'badge badge-success' : 'badge badge-empty';
    specBadge.textContent = q.specialized ? 'Specialized bonus' : 'Standard';

    quoteGrid.replaceChildren();
    const cards = [
      ['Input cost', money(q.inputCost)],
      ['Output quantity', String(q.outputQuantity) + ' reagents'],
      ['Unit cost', money(q.unitCost) + '/unit'],
      ['Duration', String(q.durationMinutes) + ' min']
    ];
    for (const [label, val] of cards) {
      const card = el('div', null, 'metric-card');
      card.append(el('span', label), el('strong', val));
      quoteGrid.append(card);
    }

    startBtn.disabled = !facility;
  }

  function renderHeaderAndRecipe() {
    const preset = currentPreset();
    const stock = Number(
      data?.commodities?.lab_reagents ??
      snapshot?.ownPark?.s?.liveCommodities?.lab_reagents ??
      0
    );
    presetBadge.textContent = 'Collaboration preset: ' + preset;
    stockBadge.textContent = 'Lab reagents: ' + stock;

    const facilities = eligibleFacilities();
    const prev = facilitySelect.value;
    facilitySelect.replaceChildren();
    if (!facilities.length) {
      const opt = new Option('No online research lab or cold store available', '');
      opt.disabled = true;
      facilitySelect.add(opt);
    } else {
      for (const f of facilities) {
        const label = (f.name || f.type) + (f.commercial || f.type === 'live_cold_store' ? ' (Specialized)' : '');
        facilitySelect.add(new Option(label, String(f.id)));
      }
      if ([...facilitySelect.options].some(o => o.value === prev)) {
        facilitySelect.value = prev;
      }
    }

    renderQuote();
  }

  function renderJobs() {
    jobsList.replaceChildren();
    const jobs = data?.jobs || [];
    if (!jobs.length) {
      jobsList.append(el('li', 'No production jobs yet.'));
      return;
    }

    for (const job of jobs) {
      const li = document.createElement('li');
      const qty = job.outputQuantity ?? job.output_quantity ?? 0;
      const header = el('div', null, 'badge-row');
      header.append(el('strong', 'Laboratory Reagents · ' + qty + ' lab_reagents'));

      const collected = Boolean(job.collectedAt || job.collected_at || job.status === 'collected' || job.status === 'completed');
      const ready = Boolean(!collected && (job.readyToCollect || job.status === 'ready'));

      if (collected) {
        header.append(badge('Collected', 'empty'));
      } else if (ready) {
        header.append(badge('Ready to collect', 'success'));
      } else {
        header.append(badge('In progress', 'warning'));
      }
      if (job.specialized) header.append(badge('Specialized', 'success'));

      const completesAt = job.completesAt ?? job.completes_at;
      const etaText = collected
        ? 'Output added to stock'
        : ready
        ? 'Ready for collection'
        : completesAt
        ? 'ETA: ' + new Date(completesAt).toLocaleString()
        : 'In progress';
      const cost = job.inputCost ?? job.input_cost ?? 0;
      const detail = el('p', 'Output: ' + qty + ' · Input cost: ' + money(cost) + ' · ' + etaText);
      li.append(header, detail);

      if (ready) {
        const collectBtn = el('button', 'Collect output');
        collectBtn.type = 'button';
        collectBtn.addEventListener('click',event => run(async () => {
          const world = getWorld();
          if (!world) return;
          const result = await api.productionCommand(world, {
            type: 'collect',
            jobId: job.id
          });
          onUpdate?.(result);
          status('Production output collected into reagent stock.');
          await refresh(world);
        }, event));
        li.append(collectBtn);
      }

      jobsList.append(li);
    }
  }

  function render() {
    renderHeaderAndRecipe();
    renderJobs();
  }

  async function refresh(explicitWorldId) {
    const world = explicitWorldId || getWorld();
    if (!world) return;
    worldId = world;
    const next = await api.production(world);
    if ((explicitWorldId || getWorld()) !== world) return;
    data = next;
    render();
  }

  facilitySelect.addEventListener('change', renderQuote);
  refreshBtn.addEventListener('click',event => run(() => refresh(), event));

  startBtn.addEventListener('click',event => run(async () => {
    const world = getWorld();
    if (!world) return;
    const rawVal = facilitySelect.value;
    if (!rawVal) {
      status('Select an eligible online facility first.', true);
      return;
    }
    const facilityId = /^\d+$/.test(rawVal) ? Number(rawVal) : rawVal;
    const result = await api.productionCommand(world, {
      type: 'start',
      recipeId: 'lab_reagents',
      facilityId,
      idempotencyKey: makeIdempotencyKey()
    });
    onUpdate?.(result);
    status('Production batch started.');
    await refresh(world);
  }, event));

  render();

  return {
    update(value) {
      snapshot = value || null;
      if (value?.worldId) worldId = value.worldId;
      if (!value) {
        worldId = null;
        data = null;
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
