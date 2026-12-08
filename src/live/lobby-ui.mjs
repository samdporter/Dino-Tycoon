import { config } from './config.mjs';
import { createApi } from './api.mjs';
import { createWorldActions, enterWorldAfterMembership, updateWorldInvitation } from './lobby-navigation.mjs';
import { createHqTabs } from './hq-tabs.mjs';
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
import { createProcurementPanel } from './procurement-ui.mjs';
import { createSupplyAgreementsPanel } from './supply-agreements-ui.mjs';
import { createCommercialActivityPanel } from './commercial-activity-ui.mjs';
import { createWarehousesPanel } from './warehouses-ui.mjs';
import { createFreightServicesPanel } from './freight-services-ui.mjs';
import { createProductionPanel } from './production-ui.mjs';
import { createEspionageUi } from './espionage-ui.mjs';
import { createTradeLesson } from './trade-lesson-ui.mjs';

let economyDirty = false;
let pendingPoll = null;
let panelLoadQueued = false;
let shipmentAttention = { collect: 0, pay: 0 };
let hqWorkFinished = null, parkCommandFinished = null;
let busy = false, saleSignature = '', activeWorld = null, latest = null, tile = null, poll = null, commandEpoch = 0;
let issuedInvitation = null;
let tradeLesson = null;
const api = createApi(config, fetch, worldId => {
  economyDirty = true;
  tradeLesson?.onMutation(worldId);
});
const geographyPanel=createGeographyPanel();
const getTile = () => window.Z?.LiveBridge?.getSelectedTile?.() || tile;
const shipmentPanel=createShipmentPanel({
  run, getWorld: () => activeWorld, getTile, api, applySnapshot, status,
  onAttention(counts) {
    shipmentAttention = counts;
    updateHqBadges(latest);
  }
});
const $ = id => document.getElementById(id);
const openShipments = () => {
  hqTabs.focusPanel('shipments-panel', { silent: true });
  return shipmentPanel.open();
};
const warehousesPanel = createWarehousesPanel({
  root: $('warehouses-panel'),
  api,
  run,
  getWorld: () => activeWorld,
  status,
  onUpdate: result => { if (result?.ownPark) applySnapshot(result); },
  onShipmentCreated: () => openShipments()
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
const exchangePanel=createExchangePanel({run,getWorld:()=>activeWorld,api,applySnapshot,status,confirm:confirmAction,openShipments,refreshShipments:()=>shipmentPanel.refresh()});
const commercePanel=createSupplyAgreementsPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status,openShipments,refreshShipments:()=>shipmentPanel.refresh(),onDirectory:dir=>industryPanel.setDirectory(dir)});
const economyPanel=createCommercialActivityPanel({run,getWorld:()=>activeWorld,api,status,onDirectory:dir=>industryPanel.setDirectory(dir),onNavigate:panelId=>hqTabs.focusPanel(panelId)});
const visitPanel=createVisitPanel({run,getWorld:()=>activeWorld,getTile,api,sendCommand,status});
const researchPanel = createResearchPanel((action, event) => run(() => sendCommand(action), event));
const contractPanel = createContractPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
const consortiumPanel = createConsortiumPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
const patentPanel = createPatentPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
const loanPanel = createLoanPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
const companyPanel = createCompanyPanel({run,getWorld:()=>activeWorld,api,applySnapshot,status});
const espionagePanel = createEspionageUi({
  panel: $('espionage-panel'),
  api,
  state: {
    getWorld: () => activeWorld,
    getSnapshot: () => latest,
    confirm: confirmAction,
    status
  },
  run,
  onSnapshot: result => {
    if (!result?.ownPark) return;
    if (result.members && result.parkName !== undefined) {
      applySnapshot(result);
      return;
    }
    if (latest) {
      const incidentsList = Array.isArray(result.espionage?.incidents) ? result.espionage.incidents : null;
      const unresolvedIncidents = incidentsList
        ? incidentsList.filter(inc => !inc.resolved).length
        : (latest.espionageSummary?.unresolvedIncidents || 0);
      const unresolvedSabotage = incidentsList
        ? incidentsList.filter(inc => !inc.resolved && inc.kind === 'sabotage').length
        : (latest.espionageSummary?.unresolvedSabotage || 0);
      const unresolvedSpyCaught = incidentsList
        ? incidentsList.filter(inc => !inc.resolved && inc.kind === 'spy_caught').length
        : (latest.espionageSummary?.unresolvedSpyCaught || 0);
      applySnapshot({
        ...latest,
        ownPark: result.ownPark,
        espionageSummary: result.espionage
          ? {
              unresolvedIncidents,
              unresolvedSabotage,
              unresolvedSpyCaught,
              securityLevel: result.espionage.securityLevel,
              opsLevel: result.espionage.opsLevel,
              sweepActive: result.espionage.sweepActive
            }
          : latest.espionageSummary
      }, { source: 'commandAck' });
    }
  },
  onFx: (kind, payload) => window.Z?.LiveBridge?.triggerFx?.(kind, payload)
});

const TAB_LOADERS = {
  'procurement-panel': () => procurementPanel.refresh(),
  'exchange-panel': () => exchangePanel.refresh(),
  'marketplace-panel': () => refreshMarket(),
  'commerce-panel': () => commercePanel.refresh(),
  'industry-panel': () => {},
  'shipments-panel': () => shipmentPanel.refresh(),
  'warehouses-panel': () => warehousesPanel.refresh(),
  'freight-panel': () => freightPanel.refresh(),
  'production-panel': () => productionPanel.refresh(),
  'consortium-panel': () => consortiumPanel.refresh(),
  'patents-panel': () => patentPanel.refresh(),
  'contracts-panel': () => contractPanel.refresh(),
  'economy-panel': () => economyPanel.refresh().then(() => { economyDirty = false; }),
  'companies-panel': () => companyPanel.refresh(),
  'loans-panel': () => loanPanel.refresh(),
  'espionage-panel': () => espionagePanel.refresh(),
  covert: () => espionagePanel.refresh()
};

const hqTabs = createHqTabs({
  onTabChange: () => {
    // Selecting a room directly is also a way to leave the introduction.
    $('hq-guide').open = false;
    loadActivePanel();
  }
});

// The HQ guide is optional and never invokes a gameplay command.
const guide = $('hq-guide');
const guideSummary = guide.querySelector(':scope > summary');
const guideLauncher = $('hq-guide-open');
let guidePreference = null;
function syncGuideState() {
  guideLauncher.setAttribute('aria-expanded', String(guide.open));
  if (!guidePreference) return;
  try {
    localStorage.setItem(guidePreference, guide.open ? 'open' : 'closed');
  } catch { /* The guide remains usable without persistence. */ }
}
function setGuideAccount(user) {
  // Never inherit a different player's dismissal, including legacy browser-wide preferences.
  guidePreference = user?.id ? 'dino-live:hq-guide:v2:' + user.id : null;
  let open = true;
  try {
    if (guidePreference) open = localStorage.getItem(guidePreference) !== 'closed';
  } catch { /* Storage may be unavailable in private browsing. */ }
  guide.open = open;
  for (const section of guide.querySelectorAll('details')) section.open = false;
  guideLauncher.setAttribute('aria-expanded', String(guide.open));
}
guideLauncher.setAttribute('aria-expanded', String(guide.open));
guide.addEventListener('toggle', syncGuideState);
guideLauncher.addEventListener('click', () => {
  guide.open = true;
  guideSummary.focus({ preventScroll: true });
  guideSummary.scrollIntoView({ block: 'center' });
});
$('hq-guide-close').addEventListener('click', () => {
  guide.open = false;
  guideSummary.focus();
});
guide.addEventListener('click', event => {
  const button = event.target.closest('button[data-guide-panel]');
  if (!button || !activeWorld) return;
  const panelId = button.dataset.guidePanel;
  if (!$(panelId)) return;
  guide.open = false;
  const panel = hqTabs.focusPanel(panelId);
  if (panel) {
    const heading = panel.querySelector('h3') || panel;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
});

const procurementPanel = createProcurementPanel({
  root: $('procurement-panel'),
  getWorld: () => activeWorld,
  api,
  applySnapshot,
  run,
  confirm: confirmAction,
  onNavigate: panelId => hqTabs.focusPanel(panelId)
});
tradeLesson = createTradeLesson({
  root: $('trade-lesson'), getWorld: () => activeWorld, getSnapshot: () => latest, api,
  procurementPanel, exchangePanel, researchPanel, hqTabs, status, run
});
$('hq-trade-open').addEventListener('click', () => tradeLesson.open());
$('hq-guide-trade').addEventListener('click', () => { guide.open = false; tradeLesson.open(); });

function loadActivePanel() {
  if (!activeWorld) return;
  if (busy) {
    panelLoadQueued = true;
    return;
  }
  const panelId = hqTabs.getActivePanelId();
  const loader = TAB_LOADERS[panelId];
  if (loader) run(loader);
}

function updatePacingPill(pacing) {
  const wrap = $('pacing-wrap');
  const pill = $('pacing-pill');
  const regionEl = $('pacing-region');
  const tipsEl = $('pacing-tips');
  if (!wrap || !pill || !regionEl || !tipsEl) return;
  if (!pacing) {
    wrap.hidden = true;
    wrap.classList.remove('is-open');
    pill.setAttribute('aria-expanded', 'false');
    regionEl.textContent = '';
    tipsEl.replaceChildren();
    return;
  }
  wrap.hidden = false;
  const regionLabel = pacing.region ? String(pacing.region).replace(/^\w/, c => c.toUpperCase()) : 'Unknown';
  regionEl.textContent = 'Home region: ' + regionLabel + ' · Park revenue pace: ' +
    Math.round((pacing.multipliers?.parkRevenue ?? 0.55) * 100) + '%';
  tipsEl.replaceChildren();
  for (const tip of pacing.tips || []) {
    const li = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = tip.title;
    const summary = document.createElement('span');
    summary.textContent = tip.summary;
    li.append(title, summary);
    tipsEl.append(li);
  }
}

function updateHqBadges(snapshot) {
  const incidents = snapshot?.espionageSummary?.unresolvedIncidents || 0;
  const { collect, pay } = shipmentAttention;
  const shipmentActions = collect + pay;
  hqTabs.setBadge('logistics', shipmentActions);
  hqTabs.setBadge('covert', incidents);
  window.Z?.LiveBridge?.setHQBadge?.(incidents + shipmentActions);
  $('hq-attention').hidden = !(incidents || shipmentActions);
  for (const [id, count, label] of [
    ['hq-collect-cargo', collect, collect === 1 ? 'shipment ready to collect' : 'shipments ready to collect'],
    ['hq-claim-carriage', pay, pay === 1 ? 'carriage payment to claim' : 'carriage payments to claim'],
    ['hq-resolve-incidents', incidents, incidents === 1 ? 'unresolved incident' : 'unresolved incidents']
  ]) {
    const button = $(id);
    const labelText = count ? count + ' ' + label : '';
    if (button.textContent !== labelText) button.textContent = labelText;
    button.hidden = !count;
  }
}

$('hq-attention').addEventListener('click', event => {
  const button = event.target.closest('[data-attention-panel]');
  if (button) hqTabs.focusPanel(button.dataset.attentionPanel);
});

$('pacing-pill')?.addEventListener('click', event => {
  event.stopPropagation();
  const wrap = $('pacing-wrap');
  const pill = $('pacing-pill');
  if (!wrap || !pill) return;
  const open = wrap.classList.toggle('is-open');
  pill.setAttribute('aria-expanded', open ? 'true' : 'false');
});
document.addEventListener('click', event => {
  const wrap = $('pacing-wrap');
  const pill = $('pacing-pill');
  if (!wrap?.classList.contains('is-open')) return;
  if (!wrap.contains(event.target)) {
    wrap.classList.remove('is-open');
    pill?.setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    const wrap = $('pacing-wrap');
    if (wrap?.classList.contains('is-open')) {
      wrap.classList.remove('is-open');
      $('pacing-pill')?.setAttribute('aria-expanded', 'false');
    }
  }
});
function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function signedOut() {
  syncGuideState();
  setGuideAccount(null);
  leavePark();
  api.clear();
  $('account').hidden = false;
  $('lobby').hidden = true;
  $('world-list').replaceChildren();
  $('user').textContent = '';
  $('invite-code').value = '';
  $('invitation').hidden = true;
  issuedInvitation = null;
  updateWorldInvitation($('hq-invitation'), $('hq-invite-code'), issuedInvitation, null);
  $('create-form').reset();
  $('join-form').reset();
}
const actionMessages = new WeakMap();
const waitingControls = new Set();
function actionMessage(control, message, isError = false) {
  if (!control?.isConnected) return;
  let note = actionMessages.get(control);
  if (!note && !message) return;
  if (!note) {
    note = document.createElement('span');
    note.className = 'hq-action-message';
    control.after(note);
    actionMessages.set(control, note);
  }
  note.classList.toggle('error', isError);
  note.textContent = message;
}

async function run(work, event) {
  const control = event?.submitter || event?.currentTarget;
  if (busy) {
    if (control?.getAttribute('aria-busy') !== 'true') {
      actionMessage(control, 'Another action is in progress. Try again when it finishes.');
      if (control) waitingControls.add(control);
    }
    return;
  }
  busy = true;
  const earlierParkCommand = parkCommandFinished;
  let finishHqWork;
  hqWorkFinished = new Promise(resolve => { finishHqWork = resolve; });
  control?.setAttribute('aria-busy', 'true');
  control?.setAttribute('aria-disabled', 'true');
  actionMessage(control, 'Working…');
  let retryMessage = '';
  try {
    if (earlierParkCommand) await earlierParkCommand;
    if (pendingPoll) await pendingPoll;
    await work();
    if (economyDirty && activeWorld && hqTabs.isPanelVisible('economy-panel')) {
      try { await economyPanel.refresh(); economyDirty = false; }
      catch (error) { status('Action completed, but the economic report could not refresh: ' + error.message, true); }
    }
  }
  catch (error) {
    if (error.status === 401 && $('account').hidden) signedOut();
    status(error.message || 'Something went wrong.', true);
    retryMessage = 'Check the result before retrying.';
  } finally {
    busy = false;
    hqWorkFinished = null;
    finishHqWork();
    control?.removeAttribute('aria-busy');
    control?.removeAttribute('aria-disabled');
    actionMessage(control, retryMessage, Boolean(retryMessage));
    for (const waiting of waitingControls) actionMessage(waiting, '');
    waitingControls.clear();
    if (panelLoadQueued) {
      panelLoadQueued = false;
      loadActivePanel();
    }
  }
}
function isEditing() {
  return document.activeElement?.matches('input:not([readonly]), select, textarea');
}
function pollPark() {
  if (busy || pendingPoll || !activeWorld || document.hidden || window.Z?.LiveBridge?.hasPendingCommands?.()) return;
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
    li.className = 'world-list-empty';
    li.textContent = 'Create a world for your own park and invite code, or join a friend with theirs. You’ll build and trade together.';
    list.append(li);
    return;
  }
  for (const world of worlds) {
    const li = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = world.name;
    const detail = document.createElement('span');
    detail.textContent = world.parkName + ' · ' + (world.isHost ? 'Host' : 'Member') + ' · Up to ' + world.maxPlayers + ' players';
    const actions = createWorldActions(document, world, {
      run,
      enterPark: id => enterPark(id, { launch: true }),
      openHq: id => enterPark(id)
    });
    li.append(title, detail, actions);
    list.append(li);
  }
}
// Only authenticated server snapshots enter the renderer. No local save is read or written.
function applySnapshot(snapshot, { skipBridge = false, source = 'snapshot', commandEpoch: snapEpoch } = {}) {
  const prevSummary = latest?.espionageSummary || {};
  const nextSummary = snapshot?.espionageSummary || {};
  const sabotageIncreased = Boolean(latest && source === 'poll' && (nextSummary.unresolvedSabotage || 0) > (prevSummary.unresolvedSabotage || 0));
  const spyCaughtIncreased = Boolean(latest && source === 'poll' && (nextSummary.unresolvedSpyCaught || 0) > (prevSummary.unresolvedSpyCaught || 0));
  latest = snapshot;
  const state = snapshot.ownPark.s;
  $('park-title').textContent = snapshot.parkName;
  $('park-stats').textContent = 'Balance: ' + Math.round(state.money).toLocaleString('en-GB', {style:'currency', currency:'GBP', maximumFractionDigits:0}) +
    ' · Staff: ' + state.staff.length + ' · World time: ' + Math.floor(snapshot.ticks / 20) + 's';
  $('park-members').textContent = snapshot.name + ' · Parks: ' + snapshot.members.join(', ');
  $('toggle-open').textContent = state.open ? 'Close park' : 'Open park';
  updatePacingPill(snapshot.pacing);
  updateHqBadges(snapshot);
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
  espionagePanel.update(snapshot);
  tradeLesson.update(snapshot);
  if (!skipBridge) {
    window.Z?.LiveBridge?.applySnapshot?.(
      snapshot.ownPark,
      { ticks: snapshot.ticks, commandEpoch: snapEpoch },
      { source, commandEpoch: snapEpoch }
    );
  }
  if (sabotageIncreased) {
    window.Z?.LiveBridge?.triggerFx?.('sabotage', { label: 'SECURITY BREACH!' });
  }
  if (spyCaughtIncreased) {
    window.Z?.LiveBridge?.triggerFx?.('spyCaught', { label: 'SPY INTERCEPTED!' });
  }
}
function leavePark() {
  clearInterval(poll);
  poll = null;
  activeWorld = latest = tile = null;
  panelLoadQueued = false;
  commandEpoch = 0;
  economyDirty = false;
  window.Z?.LiveBridge?.reset?.();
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
  espionagePanel.clear();
  espionagePanel.update(null);
  procurementPanel.clear();
  tradeLesson.clear();
  saleSignature = '';
  $('market-list').replaceChildren();
  $('receipt-list').replaceChildren();
  $('pedigree-list').replaceChildren();
  delete $('pedigree-list').dataset.signature;
  $('sale-form').reset();
  updatePacingPill(null);
  hqTabs.reset();
  $('live-shell')?.classList.remove('in-hq');
  $('park').hidden = true;
}
async function enterPark(id, { launch = false, economyFirst = false } = {}) {
  const snapshot = await api.snapshot(id);
  activeWorld = id;
  updateWorldInvitation($('hq-invitation'), $('hq-invite-code'), issuedInvitation, activeWorld);
  $('lobby').hidden = true;
  $('park').hidden = false;
  $('live-shell')?.classList.add('in-hq');
  hqTabs.selectTab('world', { silent: true });
  applySnapshot(snapshot);
  status('Connected to world.');
  if (economyFirst) tradeLesson.open();
  if (launch && typeof window.Z?.LiveBridge?.enterPark === 'function') {
    window.Z.LiveBridge.enterPark();
    poll = setInterval(pollPark, 10000);
    return true;
  }
  await Promise.all([
    refreshMarket(),
    shipmentPanel.refresh({ render: false }).catch(() => {}),
    hqTabs.isPanelVisible('visits-panel') ? visitPanel.refreshDirectory() : Promise.resolve()
  ]);
  poll = setInterval(pollPark, 10000);
  return false;
}
async function refreshPark(background = false) {
  if (visitPanel.isVisiting()) return visitPanel.refreshVisit();
  const world = activeWorld;
  if (!world) return;
  const startEpoch = commandEpoch;
  const bridgeEpoch = window.Z?.LiveBridge?.getCommandEpoch?.() ?? 0;
  const snapshot = await api.snapshot(world);
  if (activeWorld !== world) return;
  if (background && (busy || isEditing() || startEpoch !== commandEpoch || window.Z?.LiveBridge?.hasPendingCommands?.())) return;
  applySnapshot(snapshot, { source: background ? 'poll' : 'refresh', commandEpoch: bridgeEpoch });
  const refreshes = [];
  const shipmentsVisible = hqTabs.isPanelVisible('shipments-panel');
  refreshes.push(shipmentPanel.refresh({ render: shipmentsVisible }).catch(error => {
    if (shipmentsVisible || error.status === 401) throw error;
  }));
  if (hqTabs.isPanelVisible('exchange-panel')) refreshes.push(exchangePanel.refresh());
  if (hqTabs.isPanelVisible('commerce-panel')) refreshes.push(commercePanel.refresh());
  if (hqTabs.isPanelVisible('economy-panel')) refreshes.push(economyPanel.refresh().then(() => { economyDirty = false; }));
  if (hqTabs.isPanelVisible('warehouses-panel')) refreshes.push(warehousesPanel.refresh());
  if (hqTabs.isPanelVisible('freight-panel')) refreshes.push(freightPanel.refresh());
  if (hqTabs.isPanelVisible('production-panel')) refreshes.push(productionPanel.refresh());
  if (hqTabs.isPanelVisible('espionage-panel')) refreshes.push(espionagePanel.refresh());
  if (hqTabs.isPanelVisible('visits-panel')) refreshes.push(visitPanel.refreshDirectory());
  if (hqTabs.isPanelVisible('marketplace-panel')) refreshes.push(refreshMarket());
  if (refreshes.length) {
    const results = await Promise.allSettled(refreshes);
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
async function sendCommand(action) {
  if (!activeWorld) return;
  commandEpoch++;
  const response = await api.command(activeWorld, action);
  commandEpoch++;
  applySnapshot(response, { source: 'commandAck' });
  status(response.result.ok ? 'Park updated and saved.' : (response.result.msg || 'Action rejected.'), !response.result.ok);
  if (response.result?.ok) window.Z?.LiveBridge?.triggerActionFx?.(action);
}
window.Z?.LiveBridge?.init?.({
  sendCommand: async action => {
    const world = activeWorld;
    if (!world) return { result: { ok: false, reason: 'Not connected to a world.' } };
    const earlierHqWork = hqWorkFinished;
    let finishParkCommand;
    parkCommandFinished = new Promise(resolve => { finishParkCommand = resolve; });
    try {
      if (earlierHqWork) await earlierHqWork;
      if (world !== activeWorld) return { result: { ok: false, reason: 'Not connected to this world.' } };
      commandEpoch++;
      const response = await api.command(world, action);
      commandEpoch++;
      if (response?.ownPark) applySnapshot(response, { skipBridge: true });
      return response;
    } finally {
      parkCommandFinished = null;
      finishParkCommand();
    }
  },
  onReturnToHQ: () => {
    tradeLesson.resume();
    pollPark();
  },
  onToast: (message, isError) => status(message, Boolean(isError))
});
$('enter-park')?.addEventListener('click', () => {
  if (!activeWorld) return;
  window.Z?.LiveBridge?.enterPark?.();
});
$('leave-park').addEventListener('click',event => run(async () => {
  leavePark();
  $('lobby').hidden = false;
  status('');
  await refresh();
}, event));
$('refresh-park').addEventListener('click',event => run(refreshPark, event));
$('toggle-open').addEventListener('click',event => {
  if (latest) run(() => sendCommand({type:'setOpen', open: !latest.ownPark.s.open}), event);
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
    button.addEventListener('click',event => run(async () => {
      const selectedTile = getTile();
      if (!offer.mine && offer.kind==='stud' && !femaleSelect?.value) { status('No eligible female selected. Refresh the market after preparing one.',true);return; }
      if (!offer.mine && !offer.freight?.deliveryMinutes && !['amber','genome','stud'].includes(offer.kind) && !selectedTile) { status('Select a destination enclosure tile first.', true); return; }
      if (!offer.mine && !await confirmAction('Buy ' + offer.name + ' for £' + (offer.price+(offer.freight?.fee||0)) + ' in game currency'+(offer.freight?' (including £'+offer.freight.fee+' freight)':'')+'?')) return;
      const result = await api.marketCommand(activeWorld, offer.mine
        ? {type:'cancel', offerId:offer.id}
        : {type:'buy', offerId:offer.id, ...(offer.freight?{freightFee:offer.freight.fee}:{}), ...(offer.kind==='stud' ? {femaleId:Number(femaleSelect.value)} : (offer.freight?.deliveryMinutes||['amber','genome'].includes(offer.kind)) ? {} : {i:selectedTile.i, j:selectedTile.j})});
      if (result.ownPark) applySnapshot(result);
      await refreshMarket();
      if(result.shipmentId)await openShipments();
      status(offer.mine ? 'Listing cancelled.' : result.shipmentId?'Cargo dispatched. Track it on the freight board.':'Purchase completed and both parks saved.');
      if (!offer.mine) {
        if (result.shipmentId) {
          window.Z?.LiveBridge?.triggerFx?.('freightDepart', { silent: true, label: 'CARGO DISPATCHED!' });
        } else if (offer.kind === 'dinosaur') {
          window.Z?.LiveBridge?.triggerFx?.('dinoTransport', { silent: true, direction: 'arrive', i: selectedTile?.i, j: selectedTile?.j, label: 'DINO ARRIVED!' });
        }
      }
    }, event));
    li.append(title,detail);
    if(femaleLabel)li.append(femaleLabel);
    li.append(button);
    list.append(li);
  }
}
$('refresh-market').addEventListener('click',event => run(refreshMarket, event));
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
  }, event);
});

$('auth-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const { email, password } = Object.fromEntries(new FormData(form));
  const signup = event.submitter?.value === 'signup';
  run(async () => {
    form.elements.password.value = '';
    status('');
    if (signup) {
      await api.signUp(email, password, new URL('live.html', location.href).href);
      status('Account request submitted. Check your email for a confirmation link, then return here and sign in.');
      return;
    }
    const user = await api.signIn(email, password);
    setGuideAccount(user);
    $('user').textContent = user.email || 'Signed in';
    $('account').hidden = true;
    $('lobby').hidden = false;
    await refresh();
    status('');
  }, event);
});
$('create-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  const economyFirst = event.submitter?.value === 'economy';
  delete values.path;
  run(async () => {
    if (!$('invitation').hidden && !await confirmAction('Create another world? Copy the previous invitation before replacing it.')) return;
    const entered = await enterWorldAfterMembership(
      () => api.create({ name: values.name, parkName: values.parkName, maxPlayers: Number(values.maxPlayers) }),
      {
        beforeEnter(result) {
          $('invite-code').value = result?.invite || '';
          $('invitation').hidden = false;
          issuedInvitation = result?.id && result?.invite
            ? { worldId: result.id, code: result.invite }
            : null;
          form.reset();
        },
        enterWorld: id => enterPark(id, economyFirst ? { economyFirst: true } : { launch: true }),
        refresh
      }
    );
    status(entered.location === 'park'
      ? 'World created. Your invitation is saved at Company HQ.'
      : entered.location === 'hq'
        ? 'World created. Your invitation is saved. Use Enter My Park at Company HQ when you’re ready.'
        : 'World created. Open your park from Your worlds.');
  }, event);
});
$('join-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  const economyFirst = event.submitter?.value === 'economy';
  delete values.path;
  run(async () => {
    const entered = await enterWorldAfterMembership(() => api.join(values), {
      beforeEnter: () => form.reset(),
      enterWorld: id => enterPark(id, economyFirst ? { economyFirst: true } : { launch: true }),
      refresh
    });
    status(entered.location === 'park'
      ? 'World joined. Your park is ready.'
      : entered.location === 'hq'
        ? 'World joined. Use Enter My Park at Company HQ when you’re ready.'
        : 'World joined. Open your park from Your worlds.');
  }, event);
});
$('refresh').addEventListener('click',event => run(async () => { await refresh(); status('Worlds refreshed.'); }, event));
$('sign-out').addEventListener('click',event => run(async () => {
  try { await api.signOut(); }
  finally { signedOut(); }
  status('Signed out.');
}, event));
async function copyInvitation(input) {
  try { await navigator.clipboard.writeText(input.value); status('Invitation copied.'); }
  catch { input.select(); status('Select and copy the invitation manually.'); }
}
$('copy-invite').addEventListener('click',event => run(() => copyInvitation($('invite-code')), event));
$('copy-hq-invite').addEventListener('click',event => run(() => copyInvitation($('hq-invite-code')), event));
// Confirmation links may include a session fragment. This preview uses an
// explicit sign-in rather than storing credentials or tokens in browser storage.
if (location.hash) {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const message = fragment.get('error_description');
  history.replaceState(null, '', location.pathname + location.search);
  status(message || 'Return to sign in after confirming your email.', Boolean(message));
}
