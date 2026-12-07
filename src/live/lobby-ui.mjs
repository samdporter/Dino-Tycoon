import { config } from './config.mjs';
import { createApi } from './api.mjs';
import { createResearchPanel } from './research-ui.mjs';
import { createContractPanel } from './contracts-ui.mjs';
import { createConsortiumPanel } from './consortium-ui.mjs';
import { createPatentPanel } from './patents-ui.mjs';
import { createLoanPanel } from './loans-ui.mjs';
import { createCompanyPanel } from './companies-ui.mjs';
import { createGeographyPanel } from './geography-ui.mjs';
import { createShipmentPanel } from './shipments-ui.mjs';
import { createVisitPanel } from './visits-ui.mjs';
import { createIndustryPanel } from './industry-ui.mjs';
import { createExchangePanel } from './exchange-ui.mjs';
import { createSupplyAgreementsPanel } from './supply-agreements-ui.mjs';
import { createCommercialActivityPanel } from './commercial-activity-ui.mjs';
import { createWarehousesPanel } from './warehouses-ui.mjs';
import { createFreightServicesPanel } from './freight-services-ui.mjs';
import { createProductionPanel } from './production-ui.mjs';

let economyDirty = false;
const api = createApi(config, fetch, () => { economyDirty = true; });
const geographyPanel=createGeographyPanel();
const shipmentPanel=createShipmentPanel({run,getWorld:()=>activeWorld,getTile:()=>tile,api,applySnapshot,status});
const $ = id => document.getElementById(id);
const warehousesPanel = createWarehousesPanel({
  root: $('warehouses-panel'),
  api,
  run,
  getWorld: () => activeWorld,
  status,
  onUpdate: result => { if (result?.ownPark) applySnapshot(result); },
  onShipmentCreated: () => shipmentPanel.open()
});
const freightPanel = createFreightServicesPanel({
  root: $('freight-panel'),
  api,
  run,
  getWorld: () => activeWorld,
  status,
  onUpdate: result => { if (result?.ownPark) applySnapshot(result); },
  onBooked: () => shipmentPanel.refresh()
});
const productionPanel = createProductionPanel({
  root: $('production-panel'),
  api,
  run,
  getWorld: () => activeWorld,
  status,
  onUpdate: result => { if (result?.ownPark) applySnapshot(result); }
});
const industryPanel=createIndustryPanel({run,sendCommand,status,onRequestProposal:opts=>commercePanel.prefillProposal(opts)});
const exchangePanel=createExchangePanel({run,getWorld:()=>activeWorld,api,applySnapshot,status,openShipments:()=>shipmentPanel.open(),refreshShipments:()=>shipmentPanel.refresh()});
const commercePanel=createSupplyAgreementsPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status,openShipments:()=>shipmentPanel.open(),refreshShipments:()=>shipmentPanel.refresh(),onDirectory:dir=>industryPanel.setDirectory(dir)});
const economyPanel=createCommercialActivityPanel({run,getWorld:()=>activeWorld,api,status,onDirectory:dir=>industryPanel.setDirectory(dir),onNavigate:panelId=>{
  if(panelId==='shipments-panel')return run(()=>shipmentPanel.open());
  if(panelId==='exchange-panel')return run(()=>exchangePanel.open());
  if(panelId==='commerce-panel')return run(()=>commercePanel.open());
  if(panelId==='economy-panel')return run(()=>economyPanel.open());
}});
const visitPanel=createVisitPanel({run,getWorld:()=>activeWorld,getTile:()=>tile,api,sendCommand,status});
const researchPanel = createResearchPanel(action => run(() => sendCommand(action)));
const contractPanel = createContractPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
const consortiumPanel = createConsortiumPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
const patentPanel = createPatentPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
const loanPanel = createLoanPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
const companyPanel = createCompanyPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
let pendingPoll = null;
let busy = false, catalogSignature = '', saleSignature = '', activeWorld = null, latest = null, tile = null, viewerReady = false, poll = null;
function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function signedOut() {
  leavePark();
  api.clear();
  $('account').hidden = false;
  $('lobby').hidden = true;
  $('world-list').replaceChildren();
  $('user').textContent = '';
  $('invite-code').value = '';
  $('invitation').hidden = true;
  $('create-form').reset();
  $('join-form').reset();
}
async function run(work) {
  if (busy) return;
  busy = true;
  const buttons = [...document.querySelectorAll('button:not(:disabled)')].filter(b => !b.closest('dialog'));
  buttons.forEach(b => b.disabled = true);
  try {
    if (pendingPoll) await pendingPoll;
    await work();
    if (economyDirty && activeWorld && $('economy-panel')?.open) {
      try { await economyPanel.refresh(); economyDirty = false; }
      catch (error) { status('Action completed, but the economic report could not refresh: ' + error.message, true); }
    }
  }
  catch (error) {
    if (error.status === 401 && $('account').hidden) signedOut();
    status(error.message || 'Something went wrong.', true);
  } finally {
    busy = false;
    buttons.forEach(b => { if (b.isConnected) b.disabled = false; });
    $('build-path').disabled = !tile;
  }
}
function isEditing() {
  return document.activeElement?.matches('input:not([readonly]), select, textarea');
}
function pollPark() {
  if (busy || pendingPoll || !activeWorld || document.hidden) return;
  pendingPoll = refreshPark(true).catch(error => {
    if (error.status === 401 && $('account').hidden) signedOut();
    status(error.message || 'Refresh failed.', true);
  }).finally(() => { pendingPoll = null; });
}
function confirmAction(message) {
  const dialog = $('action-confirmation');
  $('confirmation-message').textContent = message;
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), {once:true});
    dialog.showModal();
  });
}
$('confirmation-cancel').addEventListener('click', () => $('action-confirmation').close('cancel'));
$('confirmation-accept').addEventListener('click', () => $('action-confirmation').close('confirm'));
async function refresh() {
  const worlds = await api.list();
  const list = $('world-list');
  list.replaceChildren();
  if (!worlds.length) {
    const li = document.createElement('li');
    li.textContent = 'No worlds yet. Create one or join a friend.';
    list.append(li);
    return;
  }
  for (const world of worlds) {
    const li = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = world.name;
    const detail = document.createElement('span');
    detail.textContent = world.parkName + ' · ' + (world.isHost ? 'Host' : 'Member') + ' · Up to ' + world.maxPlayers + ' players';
    const play = document.createElement('button');
    play.type = 'button';
    play.textContent = 'Open park';
    play.addEventListener('click', () => run(() => enterPark(world.id)));
    li.append(title, detail, play);
    list.append(li);
  }
}
// Only authenticated server snapshots enter the renderer. No local save is read or written.
function sendSnapshot() {
  if (viewerReady && latest) {
    $('park-view').contentWindow.postMessage({type:'park-snapshot', checkpoint:latest.ownPark}, location.origin);
    sendBuildPreview();
  }
}
function applySnapshot(snapshot) {
  latest = snapshot;
  const state = snapshot.ownPark.s;
  $('park-title').textContent = snapshot.parkName;
  $('park-stats').textContent = 'Balance: ' + Math.round(state.money).toLocaleString('en-GB', {style:'currency', currency:'GBP', maximumFractionDigits:0}) +
    ' · Staff: ' + state.staff.length + ' · World time: ' + Math.floor(snapshot.ticks / 20) + 's';
  $('park-members').textContent = snapshot.name + ' · Parks: ' + snapshot.members.join(', ');
  $('toggle-open').textContent = state.open ? 'Close park' : 'Open park';
  const price = $('management-form').elements.price;
  if (document.activeElement !== price && !price.dataset.edited) price.value = state.ticketPrice;
  updateBuildItems();
  updateSaleAnimals();
  researchPanel.update(snapshot);
  contractPanel.update(snapshot);
  consortiumPanel.update(snapshot);
  patentPanel.update(snapshot);
  loanPanel.update(snapshot);
  companyPanel.update(snapshot);
  geographyPanel.update(snapshot.geography);
  visitPanel.update(snapshot);
  industryPanel.update(snapshot);
  exchangePanel.update(snapshot);
  commercePanel.update(snapshot);
  economyPanel.update(snapshot);
  warehousesPanel.update(snapshot);
  freightPanel.update(snapshot);
  productionPanel.update(snapshot);
  sendSnapshot();
}
function leavePark() {
  clearInterval(poll);
  poll = null;
  activeWorld = latest = tile = null;
  economyDirty = false;
  researchPanel.update(null);
  contractPanel.update(null);
  consortiumPanel.update(null);
  patentPanel.update(null);
  loanPanel.update(null);
  companyPanel.update(null);
  geographyPanel.update(null);
  shipmentPanel.clear();
  visitPanel.clear();
  industryPanel.update(null);
  exchangePanel.clear();
  exchangePanel.update(null);
  commercePanel.clear();
  commercePanel.update(null);
  economyPanel.clear();
  economyPanel.update(null);
  warehousesPanel.clear();
  warehousesPanel.update(null);
  freightPanel.clear();
  freightPanel.update(null);
  productionPanel.clear();
  productionPanel.update(null);
  catalogSignature = saleSignature = '';
  $('market-list').replaceChildren();
  $('receipt-list').replaceChildren();
  $('pedigree-list').replaceChildren();
  delete $('pedigree-list').dataset.signature;
  $('sale-form').reset();
  delete $('management-form').elements.price.dataset.edited;
  viewerReady = false;
  $('park').hidden = true;
  $('park-view').removeAttribute('src');
  $('tile').value = '';
  $('build-path').disabled = true;
}
async function enterPark(id) {
  const snapshot = await api.snapshot(id);
  activeWorld = id;
  $('lobby').hidden = true;
  $('park').hidden = false;
  applySnapshot(snapshot);
  $('park-view').src = 'live-park.html';
  status('Connected to world.');
  await refreshMarket();
  poll = setInterval(pollPark, 10000);
}
async function refreshPark(background = false) {
  if (visitPanel.isVisiting()) return visitPanel.refreshVisit();
  const world = activeWorld;
  if (!world) return;
  const snapshot = await api.snapshot(world);
  if (activeWorld !== world || (background && (busy || isEditing()))) return;
  applySnapshot(snapshot);
  const refreshes = [];
  if ($('shipments-panel')?.open) refreshes.push(shipmentPanel.refresh());
  if ($('exchange-panel')?.open) refreshes.push(exchangePanel.refresh());
  if ($('commerce-panel')?.open) refreshes.push(commercePanel.refresh());
  if ($('economy-panel')?.open) refreshes.push(economyPanel.refresh().then(() => { economyDirty = false; }));
  if ($('warehouses-panel')?.open) refreshes.push(warehousesPanel.refresh());
  if ($('freight-panel')?.open) refreshes.push(freightPanel.refresh());
  if ($('production-panel')?.open) refreshes.push(productionPanel.refresh());
  if (refreshes.length) {
    const results = await Promise.allSettled(refreshes);
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
for (const [id, loader] of [
  ['shipments-panel', () => shipmentPanel.refresh()],
  ['exchange-panel', () => exchangePanel.refresh()],
  ['commerce-panel', () => commercePanel.refresh()],
  ['economy-panel', () => economyPanel.refresh()],
  ['industry-panel', () => economyPanel.refresh()],
  ['warehouses-panel', () => warehousesPanel.refresh()],
  ['freight-panel', () => freightPanel.refresh()],
  ['production-panel', () => productionPanel.refresh()]
]) {
  $(id)?.addEventListener('toggle', e => {
    if (e.currentTarget.open && activeWorld && !busy) run(loader);
  });
}
async function sendCommand(action) {
  if (!activeWorld) return;
  const response = await api.command(activeWorld, action);
  applySnapshot(response);
  status(response.result.ok ? 'Park updated and saved.' : (response.result.msg || 'Action rejected.'), !response.result.ok);
}
window.addEventListener('message', event => {
  if (!activeWorld || event.origin !== location.origin || event.source !== $('park-view').contentWindow) return;
  if (event.data?.type === 'viewer-ready') { viewerReady = true; sendSnapshot(); }
  if (event.data?.type === 'viewer-error') status('The 3D viewer could not render this park. Try reopening it.', true);
  if (event.data?.type === 'viewer-tile' && Number.isInteger(event.data.i) && Number.isInteger(event.data.j)) {
    tile = { i: event.data.i, j: event.data.j, edge: event.data.edge };
    $('tile').value = tile.i + ', ' + tile.j;
    $('build-path').disabled = busy;
    sendBuildPreview();
  }
  if (event.data?.type === 'viewer-build-preview') $('build-preview').textContent = event.data.message || '';
});
$('leave-park').addEventListener('click', () => run(async () => {
  leavePark();
  $('lobby').hidden = false;
  status('');
  await refresh();
}));
$('refresh-park').addEventListener('click', () => run(refreshPark));
const categories = { placePath: 'paths', placeFence: 'fences', placeObject: 'objects',
  paintTerrain: 'terrain', addAnimal: 'animals' };
function updateBuildItems() {
  const action = $('build-action').value;
  const items = action === 'moveAnimal'
    ? (latest?.ownPark.s.animals || []).map(a => ({ id: a.id, name: a.name + ' (' + a.species + ')' }))
    : latest?.catalog?.[categories[action]] || [];
  $('build-item-label').hidden = !(categories[action] || action === 'moveAnimal');
  $('rotation-label').hidden = action !== 'placeObject';
  $('radius-label').hidden = action !== 'paintTerrain';
  const signature = JSON.stringify([action, items]);
  if (signature === catalogSignature) return;
  catalogSignature = signature;
  const select = $('build-item'), old = select.value;
  select.replaceChildren();
  for (const item of items) {
    const option = document.createElement('option');
    option.value = String(item.id);
    option.textContent = item.name || String(item.id).replace(/^live_/, '').replaceAll('_', ' ');
    select.append(option);
  }
  if ([...select.options].some(o => o.value === old)) select.value = old;
  sendBuildPreview();
}
function sendBuildPreview() {
  const object = $('build-action').value === 'placeObject' && tile ? $('build-item').value : null;
  if (!object) $('build-preview').textContent = '';
  if (viewerReady) $('park-view').contentWindow.postMessage({type:'build-preview', object, tile, rotation:Number($('rotation').value)}, location.origin);
}
$('build-action').addEventListener('change', updateBuildItems);
$('build-item').addEventListener('change', sendBuildPreview);
$('rotation').addEventListener('change', sendBuildPreview);
$('path-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!tile) return;
  const type = $('build-action').value, item = $('build-item').value;
  const action = { type, i: tile.i, j: tile.j };
  if (categories[type] && !item || type === 'moveAnimal' && !item) {
    status('Select an item first.', true); return;
  }
  if (type === 'placePath') action.path = item;
  if (type === 'placeFence' || type === 'removeFence') {
    if (!tile.edge) { status('Select a fence edge.', true); return; }
    action.edge = tile.edge;
    if (type === 'placeFence') action.fence = item;
  }
  if (type === 'placeObject') { action.object = item; action.rotation = Number($('rotation').value); }
  if (type === 'paintTerrain') { action.terrain = item; action.radius = Number($('radius').value); }
  if (type === 'addAnimal') action.species = item;
  if (type === 'moveAnimal') action.animalId = Number(item);
  run(async () => {
    if (type === 'bulldoze' && !await confirmAction('Bulldoze the selected tile?')) return;
    await sendCommand(action);
  });
});
$('management-form').elements.price.addEventListener('input', event => { event.target.dataset.edited = 'true'; });
$('management-form').addEventListener('submit', event => {
  event.preventDefault();
  const price = Number(new FormData(event.currentTarget).get('price'));
  delete event.currentTarget.elements.price.dataset.edited;
  run(() => sendCommand({type:'setTicketPrice', price}));
});
$('toggle-open').addEventListener('click', () => {
  if (latest) run(() => sendCommand({type:'setOpen', open: !latest.ownPark.s.open}));
});
$('staff-form').addEventListener('submit', event => {
  event.preventDefault();
  const staff = new FormData(event.currentTarget).get('staff');
  run(() => sendCommand({ type: 'hireStaff', staff }));
});

// Marketplace descriptions are explicit public listings, never another park's save.
function updateSaleAnimals() {
  const animals = latest?.ownPark.s.animals || [];
  const kind = $('sale-kind').value;
  const samples = latest?.ownPark.s.research?.samples || [];
  const siteName = id => latest?.research?.sites.find(s => s.id === id)?.name || id;
  const genomes = latest?.ownPark.s.research?.genomes || {};
  const items = kind === 'genome'
    ? (latest?.catalog?.animals || []).filter(a => genomes[a.id] >= 50)
        .map(a => ({id:a.id,name:a.name+' · '+genomes[a.id]+'% complete'}))
    : kind === 'amber'
    ? samples.map(a => ({id:a.id,name:siteName(a.site)+' · Grade '+a.grade+(a.degraded?' · Degraded':'')+' · Sample '+a.id}))
    : kind === 'egg'
    ? (latest?.ownPark.s.research?.eggs || []).filter(e=>e.lineageId&&!e.guaranteed&&!e.waiting&&e.t>0)
        .map(e=>({id:e.id,name:e.species+' egg · '+e.genomeQ+'% · '+(e.traits.join(', ')||'No traits')+' · Egg '+e.id}))
    : kind === 'stud'
    ? animals.filter(a=>a.sex==='m'&&!a.baby&&a.enc&&!a.sick&&!a.injured&&a.health>0)
        .map(a=>({id:a.id,name:a.name+' ('+a.species+') · Breeding service'}))
    : animals.map(a => ({id:a.id, name:a.name + ' (' + a.species + ')'}));
  const pedigrees=$('pedigree-list');
  if(pedigrees) {
    const signature=JSON.stringify(animals.map(a=>[a.id,a.name,a.lineageId,a.parentIds]));
    if(pedigrees.dataset.signature!==signature){
      pedigrees.dataset.signature=signature;
      pedigrees.replaceChildren();
      for(const a of animals) {
        const li=document.createElement('li');
        li.textContent=a.name+' ('+a.species+') · '+(a.lineageId||'Unregistered')+' · Parents: '+(a.parentIds?.join(', ')||'Unknown / laboratory origin');
        pedigrees.append(li);
      }
    }
  }
  const signature = JSON.stringify([kind,items]);
  if (signature === saleSignature) return;
  saleSignature = signature;
  const select = $('sale-animal'), old = select.value;
  select.replaceChildren();
  for (const item of items) {
    const option = document.createElement('option');
    option.value = String(item.id);
    option.textContent = item.name || String(item.id).replace(/^live_/, '').replaceAll('_', ' ');
    select.append(option);
  }
  if ([...select.options].some(o => o.value === old)) select.value = old;
}
async function refreshMarket() {
  if (!activeWorld) return;
  const [offers, receipts] = await Promise.all([api.market(activeWorld), api.receipts(activeWorld)]);
  const history = $('receipt-list');
  history.replaceChildren();
  for (const receipt of receipts) {
    const li = document.createElement('li');
    li.textContent = (receipt.direction === 'sold' ? 'Sold ' : 'Bought ') + receipt.name + (receipt.kind === 'genome' ? ' · '+receipt.metadata.quality+'%' : '') + ' · £' + receipt.price.toLocaleString('en-GB') + ' · ' + receipt.counterparty + (receipt.freight ? ' · '+receipt.freight.km+' km · £'+receipt.freight.fee+' freight (buyer paid)' : '');
    history.append(li);
  }
  if (!receipts.length) { const li = document.createElement('li'); li.textContent = 'No completed trades.'; history.append(li); }
  const list = $('market-list');
  list.replaceChildren();
  if (!offers.length) {
    const li = document.createElement('li');
    li.textContent = 'No assets listed yet.';
    list.append(li);
  }
  for (const offer of offers) {
    const li = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = offer.name + ' (' + offer.species + ')' + (offer.metadata?.degraded ? ' · Degraded' : '') + (offer.kind === 'genome' ? ' · '+offer.metadata.quality+'% complete' : offer.kind === 'egg' ? ' · '+offer.metadata.genomeQ+'% genome · '+(offer.metadata.traits.join(', ')||'No traits')+' · '+Math.round(100*offer.metadata.chance)+'% hatch chance' : offer.kind === 'stud' ? ' · '+offer.metadata.genomeQ+'% effective genome · Sire '+offer.metadata.lineageId : '');
    const detail = document.createElement('span');
    detail.textContent = offer.seller + ' · £' + offer.price.toLocaleString('en-GB') + (offer.freight ? ' · '+offer.freight.km+' km · £'+offer.freight.fee.toLocaleString('en-GB')+' freight · £'+(offer.price+offer.freight.fee).toLocaleString('en-GB')+' total'+(offer.freight.deliveryMinutes?' · '+offer.freight.deliveryMinutes+' min delivery':'') : '');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = offer.mine ? 'Cancel listing' : offer.kind === 'genome' ? 'Buy genome licence' : offer.kind === 'amber' ? 'Buy amber' : offer.kind === 'egg' ? 'Buy egg' : offer.kind === 'stud' ? 'Buy breeding service' : 'Buy dinosaur';
    let femaleSelect, femaleLabel;
    if(!offer.mine && offer.kind==='stud') {
      femaleLabel=document.createElement('label');
      femaleLabel.textContent='Your female ';
      femaleSelect=document.createElement('select');
      for(const a of (latest?.ownPark.s.animals||[]).filter(a=>a.species===offer.species&&a.sex==='f'&&!a.baby&&!a.pregnant&&a.enc&&!a.sick&&!a.injured)) {
        const option=document.createElement('option');option.value=String(a.id);option.textContent=a.name;
        femaleSelect.append(option);
      }
      femaleLabel.append(femaleSelect);
    }
    button.addEventListener('click', () => run(async () => {
      if (!offer.mine && offer.kind==='stud' && !femaleSelect?.value) { status('No eligible female selected. Refresh the market after preparing one.',true);return; }
      if (!offer.mine && !offer.freight?.deliveryMinutes && !['amber','genome','stud'].includes(offer.kind) && !tile) { status('Select a destination enclosure tile first.', true); return; }
      if (!offer.mine && !await confirmAction('Buy ' + offer.name + ' for £' + (offer.price+(offer.freight?.fee||0)) + ' in game currency'+(offer.freight?' (including £'+offer.freight.fee+' freight)':'')+'?')) return;
      const result = await api.marketCommand(activeWorld, offer.mine
        ? {type:'cancel', offerId:offer.id}
        : {type:'buy', offerId:offer.id, ...(offer.freight?{freightFee:offer.freight.fee}:{}), ...(offer.kind==='stud' ? {femaleId:Number(femaleSelect.value)} : (offer.freight?.deliveryMinutes||['amber','genome'].includes(offer.kind)) ? {} : {i:tile.i, j:tile.j})});
      if (result.ownPark) applySnapshot(result);
      await refreshMarket();
      if(result.shipmentId)await shipmentPanel.open();
      status(offer.mine ? 'Listing cancelled.' : result.shipmentId?'Cargo dispatched. Track it on the freight board.':'Purchase completed and both parks saved.');
    }));
    li.append(title,detail);
    if(femaleLabel)li.append(femaleLabel);
    li.append(button);
    list.append(li);
  }
}
$('refresh-market').addEventListener('click', () => run(refreshMarket));
$('sale-kind').addEventListener('change', updateSaleAnimals);
$('sale-form').addEventListener('submit', event => {
  event.preventDefault();
  const kind = $('sale-kind').value;
  const assetId = kind === 'genome' ? $('sale-animal').value : Number($('sale-animal').value);
  const price = Number(new FormData(event.currentTarget).get('price'));
  if (!assetId) { status('Select an asset to list.', true); return; }
  run(async () => {
    await api.marketCommand(activeWorld, kind === 'genome' ? {type:'listGenome', species:assetId, price} : kind === 'amber' ? {type:'listAmber', sampleId:assetId, price} : kind === 'egg' ? {type:'listEgg', eggId:assetId, price} : kind === 'stud' ? {type:'listStud',animalId:assetId,price} : {type:'list', animalId:assetId, price});
    status('Asset listed for sale.');
    event.target.elements.price.value = '';
    await refreshMarket();
  });
});

$('auth-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const { email, password } = Object.fromEntries(new FormData(form));
  const signup = event.submitter?.value === 'signup';
  form.elements.password.value = '';
  run(async () => {
    status('');
    if (signup) {
      await api.signUp(email, password, new URL('live.html', location.href).href);
      status('Account request submitted. Check your email for a confirmation link, then return here and sign in.');
      return;
    }
    const user = await api.signIn(email, password);
    $('user').textContent = user.email || 'Signed in';
    $('account').hidden = true;
    $('lobby').hidden = false;
    await refresh();
    status('');
  });
});
$('create-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  run(async () => {
    if (!$('invitation').hidden && !await confirmAction('Create another world? Copy the previous invitation before replacing it.')) return;
    const result = await api.create({ name: values.name, parkName: values.parkName, maxPlayers: Number(values.maxPlayers) });
    $('invite-code').value = result.invite;
    $('invitation').hidden = false;
    form.reset();
    status('World created. Save your invitation.');
    await refresh();
  });
});
$('join-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  run(async () => {
    await api.join(values);
    form.reset();
    status('World joined.');
    await refresh();
  });
});
$('refresh').addEventListener('click', () => run(async () => { await refresh(); status('Worlds refreshed.'); }));
$('sign-out').addEventListener('click', () => run(async () => {
  try { await api.signOut(); }
  finally { signedOut(); }
  status('Signed out.');
}));
$('copy-invite').addEventListener('click', () => run(async () => {
  try { await navigator.clipboard.writeText($('invite-code').value); status('Invitation copied.'); }
  catch { $('invite-code').select(); status('Select and copy the invitation manually.'); }
}));
// Confirmation links may include a session fragment. This preview uses an
// explicit sign-in rather than storing credentials or tokens in browser storage.
if (location.hash) {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const message = fragment.get('error_description');
  history.replaceState(null, '', location.pathname + location.search);
  status(message || 'Return to sign in after confirming your email.', Boolean(message));
}
