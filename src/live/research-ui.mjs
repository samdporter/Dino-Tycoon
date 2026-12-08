// The laboratory reads only the signed-in player's snapshot.
export function createResearchPanel(sendCommand) {
  const $ = id => document.getElementById(id);
  let snapshot = null;
  const money = n => '£' + Number(n).toLocaleString('en-GB');
  const siteName = id => snapshot?.research?.sites.find(s => s.id === id)?.name || id;
  const speciesName = id => snapshot?.research?.species.find(s => s.id === id)?.name || id;
  function options(select, items) {
    const signature = JSON.stringify(items);
    if (select.dataset.signature === signature) return;
    select.dataset.signature = signature;
    const old = select.value;
    select.replaceChildren();
    if (!items.length) {
      const option = new Option('None available', '');
      option.disabled = true;
      select.add(option);
      return;
    }
    for (const {id,name} of items) select.add(new Option(name, String(id)));
    if ([...select.options].some(o => o.value === old)) select.value = old;
  }
  function list(id, items, empty) {
    const el = $(id), signature = JSON.stringify(items);
    if (el.dataset.signature === signature) return;
    el.dataset.signature = signature;
    el.replaceChildren();
    for (const item of items.length ? items : [empty]) {
      const li = document.createElement('li');
      li.textContent = item;
      el.append(li);
    }
  }
  function refresh() {
    const research = snapshot?.research, state = snapshot?.ownPark?.s?.research;
    $('research-panel').hidden = !research || !state;
    if (!research || !state) {
      if ($('research-reagent-label')) $('research-reagent-label').hidden = true;
      if ($('research-use-reagent')) $('research-use-reagent').checked = false;
      return;
    }
    const sum = research.summary;
    const reagentStock = Number(
      snapshot?.commodities?.lab_reagents ??
      research.commodities?.lab_reagents ??
      snapshot?.ownPark?.s?.liveCommodities?.lab_reagents ??
      0
    );
    $('research-summary').textContent = (sum.labOnline ? 'Lab online' : 'Lab offline') +
      ' · Scientists: ' + sum.freeScientists + '/' + sum.scientists + ' free' +
      ' · Amber: ' + sum.samples + '/' + sum.sampleCap + ' · Funding: ' + money(sum.funding) +
      (reagentStock > 0 ? ' · Lab reagents: ' + reagentStock : '');
    const type = $('research-action').value;
    let items = [];
    switch (type) {
      case 'researchBuyLot': items = (state.market || []).map(l => ({id:l.id,name:siteName(l.site)+' · Grade '+l.grade+' · '+money(l.price)})); break;
      case 'researchExtract': items = (state.samples || []).map(l => ({id:l.id,name:siteName(l.site)+' · Grade '+l.grade+' · Sample '+l.id})); break;
      case 'researchExpedition': items = research.sites.filter(s => s.unlocked).map(s => ({id:s.id,name:s.name+(s.expedition?' · '+money(s.expedition.cost)+' · '+Number(s.expedition.days)+' days'+(s.expedition.local?' · Local dig discount':'')+(s.expedition.canStart===false?' · '+(s.expedition.why||'Unavailable'):''):'')})); break;
      case 'researchEquipment': items = research.equipment.filter(e => e.level < e.max).map(e => ({id:e.id,name:e.name+' · Level '+(e.level+1)+(e.next?.cost != null ? ' · '+money(e.next.cost):'')})); break;
      case 'researchHire': items = (state.candidates || []).map(c => ({id:c.id,name:c.name+' · Skill '+c.skill+' · '+money(c.hireCost)})); break;
      case 'researchCancel': items = (state.jobs || []).filter(j => j.kind !== 'expedition').map(j => ({id:j.id,name:j.kind+' · '+j.id})); break;
      case 'researchFocus': items = [{id:'none',name:'No focus'}, ...research.species]; break;
      case 'researchSplice': items = research.species; break;
    }
    options($('research-item'),items);
    $('research-trait-label').hidden = type !== 'researchSplice';
    options($('research-trait'),research.traits);
    const showReagent = type === 'researchExtract' && reagentStock > 0;
    if ($('research-reagent-label')) $('research-reagent-label').hidden = !showReagent;
    if (!showReagent && $('research-use-reagent')) $('research-use-reagent').checked = false;
    list('research-genomes',research.species.map(s => s.name+' · '+Number(state.genomes?.[s.id] || 0).toFixed(1)+'%'), 'No genomes');
    list('research-jobs',(state.jobs || []).map(j => (j.kind === 'expedition' ? 'Expedition: '+siteName(j.site) : j.kind+' · '+(j.species ? speciesName(j.species) : siteName(j.site) || ''))+' · '+Math.ceil(j.t)+'h remaining'), 'No active research');
  }
  $('research-action').addEventListener('change',refresh);
  $('research-form').addEventListener('submit',event => {
    event.preventDefault();
    if (!snapshot) return;
    const type = $('research-action').value, value = $('research-item').value;
    if (!value) return;
    const action = {type};
    switch(type) {
      case 'researchBuyLot': action.lotId=Number(value); break;
      case 'researchExtract':
        action.sampleId=Number(value);
        if ($('research-use-reagent')?.checked && !$('research-reagent-label')?.hidden) action.useReagent=true;
        break;
      case 'researchExpedition': action.site=value; break;
      case 'researchEquipment': action.equipment=value; break;
      case 'researchHire': action.candidateId=Number(value); break;
      case 'researchCancel': action.jobId=Number(value); break;
      case 'researchFocus': action.species=value==='none'?null:value; break;
      case 'researchSplice': action.species=value; action.trait=$('research-trait').value; if (!action.trait) return; break;
      default: return;
    }
    sendCommand(action, event);
  });
  function reviewExpedition(siteId) {
    const site = snapshot?.research?.sites?.find(item => String(item.id) === String(siteId));
    const state = snapshot?.ownPark?.s?.research;
    if (site?.expedition?.canStart === false) {
      const summary = $('research-summary');
      summary.textContent += ' · Expedition unavailable: ' + (site.expedition.why || 'This dig cannot be started now.');
      return false;
    }
    if (!site || !site.unlocked || !site.expedition || !state || site.expedition.canStart === false ||
        !Number.isSafeInteger(Number(site.expedition.cost)) || Number(site.expedition.cost) < 0) return false;
    $('research-action').value = 'researchExpedition';
    refresh();
    const item = $('research-item');
    if (![...item.options].some(option => option.value === String(site.id))) return false;
    item.value = String(site.id);
    $('research-form').scrollIntoView?.({ block: 'nearest' });
    item.focus();
    return true;
  }
  function reviewAmberPurchase() {
    const state = snapshot?.ownPark?.s?.research;
    const market = state?.market || [];
    if (!market.length) return false;
    const cash = Number(snapshot?.ownPark?.s?.money);
    const capacity = Number(snapshot?.research?.summary?.sampleCap);
    const currentCount = Array.isArray(state.samples) ? state.samples.length : Number(snapshot?.research?.summary?.samples);
    const hasCapacity = Number.isFinite(capacity) && Number.isFinite(currentCount)
      ? currentCount < capacity : null;
    const affordable = lot => Number.isSafeInteger(Number(lot.price)) && Number(lot.price) >= 0 &&
      Number.isFinite(cash) && cash >= Number(lot.price) && hasCapacity !== false;
    const select = $('research-item');
    const current = market.find(lot => String(lot.id) === select.value && affordable(lot));
    const lot = current || market.find(affordable);
    if (!lot) return false;
    $('research-action').value = 'researchBuyLot';
    refresh();
    if (![...select.options].some(option => option.value === String(lot.id))) return false;
    select.value = String(lot.id);
    $('research-form').scrollIntoView?.({ block: 'nearest' });
    select.focus();
    return true;
  }
  return { update(value) { snapshot=value; refresh(); }, reviewExpedition, reviewAmberPurchase };
}
