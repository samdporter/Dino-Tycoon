const TRADE_TAGS = ['amber', 'genomes', 'eggs', 'dinosaurs', 'freight', 'breeding'];

function renderTagCheckboxes(container, kind, onEdit) {
  if (!container || container.dataset.ready) return;
  container.dataset.ready = 'true';
  for (const tag of TRADE_TAGS) {
    const label = document.createElement('label');
    label.className = 'tag-option';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = tag;
    input.dataset.tagKind = kind;
    input.addEventListener('change', onEdit);
    label.append(input, document.createTextNode(tag));
    container.append(label);
  }
}

function readCheckedTags(container) {
  if (!container) return [];
  return [...container.querySelectorAll('input[type="checkbox"]:checked')].map(el => el.value);
}

function syncTagCheckboxes(container, selected) {
  if (!container || container.dataset.edited === 'true') return;
  const set = new Set(Array.isArray(selected) ? selected : []);
  for (const input of container.querySelectorAll('input[type="checkbox"]')) {
    input.checked = set.has(input.value);
  }
}

function formatReliability(rep) {
  if (!rep) return 'Reliability: R 50% (n=0)';
  const sup = rep.supplier || rep;
  const buy = rep.buyer;
  const supR = Math.round((sup?.reliability ?? 0.5) * 100);
  const supN = sup?.resolvedCount ?? 0;
  let text = 'Supplier reliability: R ' + supR + '% (n=' + supN + ')';
  if (buy) {
    const buyR = Math.round((buy.reliability ?? 0.5) * 100);
    const buyN = buy.resolvedCount ?? 0;
    text += ' · Buyer reliability: R ' + buyR + '% (n=' + buyN + ')';
  }
  return text;
}

export function createIndustryPanel({ run, sendCommand, status, onRequestProposal }) {
  const $ = id => document.getElementById(id);
  let latest = null;
  let latestSnapshot = null;
  let enrichedDirectory = null;

  const markEdited = el => { if (el) el.dataset.edited = 'true'; };
  const clearEdited = () => {
    for (const id of ['industry-buying-tags', 'industry-selling-tags', 'industry-profile-text']) {
      if ($(id)) delete $(id).dataset.edited;
    }
  };

  renderTagCheckboxes($('industry-buying-tags'), 'buying', () => markEdited($('industry-buying-tags')));
  renderTagCheckboxes($('industry-selling-tags'), 'selling', () => markEdited($('industry-selling-tags')));
  $('industry-profile-text')?.addEventListener('input', e => markEdited(e.target));

  function renderDirectory() {
    const directory = $('industry-directory');
    directory.replaceChildren();
    const base = latestSnapshot?.businessDirectory || latestSnapshot?.industryDirectory || [];
    const enrichedById = new Map((enrichedDirectory || []).map(b => [b.id || b.memberId || b.name, b]));
    const rows = base.length
      ? base.map(b => {
          const match = enrichedById.get(b.id) || enrichedById.get(b.memberId) || (enrichedDirectory || []).find(e => e.name === b.name);
          return match ? { ...b, ...match } : b;
        })
      : (enrichedDirectory || []);

    for (const business of rows) {
      const li = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = business.name + (business.region ? ' (' + business.region + ')' : '');
      const services = document.createElement('span');
      services.textContent = (business.services || []).join(' · ') || 'No services advertised';
      li.append(name, services);

      if (business.buyingTags?.length || business.sellingTags?.length) {
        const tags = document.createElement('p');
        const parts = [];
        if (business.buyingTags?.length) parts.push('Buying: ' + business.buyingTags.join(', '));
        if (business.sellingTags?.length) parts.push('Selling: ' + business.sellingTags.join(', '));
        tags.textContent = parts.join(' · ');
        li.append(tags);
      }

      if (business.profile) {
        const prof = document.createElement('p');
        prof.className = 'notice';
        prof.textContent = business.profile;
        li.append(prof);
      }

      const rel = document.createElement('p');
      rel.textContent = formatReliability(business.reputation);
      li.append(rel);

      const targetId = business.memberId || business.id;
      if (onRequestProposal && targetId) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'secondary';
        btn.textContent = 'Request Proposal';
        btn.addEventListener('click', () => onRequestProposal({
          counterpartyId: targetId,
          counterpartyName: business.name
        }));
        li.append(btn);
      }
      directory.append(li);
    }

    if (!directory.children.length) {
      const li = document.createElement('li');
      li.textContent = 'No other businesses advertising.';
      directory.append(li);
    }
  }

  function update(snapshot) {
    latestSnapshot = snapshot;
    latest = snapshot?.industry || null;
    if (!latest) {
      enrichedDirectory = null;
      clearEdited();
      const sum = $('industry-summary');
      if (sum) {
        sum.className = 'notice';
        sum.textContent = 'Loading industrial premises...';
      }
      if ($('buy-freight-vehicle')) $('buy-freight-vehicle').textContent = 'Buy freight vehicle';
      if ($('advertise-industry')) $('advertise-industry').checked = false;
      if ($('industry-advert-status')) $('industry-advert-status').textContent = '';
      if ($('industry-services')) $('industry-services').textContent = '';
      $('industry-facilities')?.replaceChildren();
      $('industry-directory')?.replaceChildren();
      return;
    }
    const v = latest;
    const sum = $('industry-summary');
    if (sum) {
      sum.className = '';
      sum.textContent = v.fleet + ' vehicles · ' + v.parking + ' total bays · ' + v.capacity + ' operational vehicle slots';
    }
    $('buy-freight-vehicle').textContent = 'Buy freight vehicle · £' + v.vehicleCost;
    $('advertise-industry').checked = v.advertise;
    $('industry-advert-status').textContent = v.canAdvertise ? 'Trade office connected.' : 'A connected trade office is required to advertise.';

    syncTagCheckboxes($('industry-buying-tags'), v.buyingTags);
    syncTagCheckboxes($('industry-selling-tags'), v.sellingTags);
    const profileInput = $('industry-profile-text');
    if (profileInput && document.activeElement !== profileInput && profileInput.dataset.edited !== 'true') {
      profileInput.value = v.profile || '';
    }

    const list = $('industry-facilities');
    list.replaceChildren();
    for (const facility of v.facilities) {
      const li = document.createElement('li');
      li.textContent = facility.name + ' (' + facility.i + ', ' + facility.j + ') · ' + (facility.online ? 'Operational' : !facility.connected ? 'No connected entrance' : 'No power') + ' · £' + facility.upkeep + '/game day' + (facility.commercial ? ' · Commercial expansion' : '');
      if (facility.upgrade && !facility.commercial && facility.online) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Expand · £' + facility.upgrade.cost + ' · +' + facility.upgrade.bonus + (facility.type === 'hatchery' ? ' egg slots' : ' scientist slots');
        button.addEventListener('click',event => run(async () => {
          if (confirm('Expand ' + facility.name + ' for £' + facility.upgrade.cost + ' and £' + facility.upgrade.upkeep + '/game day additional upkeep?'))
            await sendCommand({ type: 'upgradeCommercialFacility', objectId: facility.id });
        }, event));
        li.append(button);
      }
      list.append(li);
    }
    if (!v.facilities.length) {
      const li = document.createElement('li');
      li.textContent = 'No industrial premises.';
      list.append(li);
    }

    const capabilities = $('industry-services');
    capabilities.textContent = [
      v.capacity ? 'Amber freight' : null,
      v.canCarryEgg ? 'Egg freight' : null,
      v.canCarryDinosaur ? 'Dinosaur freight' : null,
      v.counts.labs.online ? (v.facilities.some(f => f.type === 'research_lab' && f.online && f.commercial) ? 'Commercial genetics' : 'Genetics') : null,
      v.counts.hatcheries.online ? (v.facilities.some(f => f.type === 'hatchery' && f.online && f.commercial) ? 'Commercial breeding' : 'Breeding') : null,
      v.counts.coldStores.online ? 'Amber storage' : null
    ].filter(Boolean).join(' · ') || 'No operational services';

    renderDirectory();
  }

  $('buy-freight-vehicle').addEventListener('click',event => run(async () => {
    if (!latest) return;
    await sendCommand({ type: 'buyFreightVehicle' });
  }, event));

  $('advertise-industry').addEventListener('change',event => run(async () => {
    if (!latest) return;
    try { await sendCommand({ type: 'advertiseIndustry', enabled: $('advertise-industry').checked }); }
    finally { if (latest) $('advertise-industry').checked = latest.advertise; }
  }, event));

  $('save-trade-profile')?.addEventListener('click',event => run(async () => {
    if (!latest) return;
    const buyingTags = readCheckedTags($('industry-buying-tags'));
    const sellingTags = readCheckedTags($('industry-selling-tags'));
    const profile = ($('industry-profile-text')?.value || '').trim();
    clearEdited();
    await sendCommand({ type: 'setTradeProfile', buyingTags, sellingTags, profile });
  }, event));

  return {
    update,
    setDirectory(directory) {
      enrichedDirectory = Array.isArray(directory) ? directory : null;
      if (latest) renderDirectory();
    }
  };
}
