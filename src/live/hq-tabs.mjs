export const HQ_TABS = Object.freeze([
  {
    id: 'world',
    label: 'World & Visits',
    paneId: 'hq-pane-world',
    panels: ['geography-panel', 'visits-panel']
  },
  {
    id: 'market',
    label: 'Market & Exchange',
    paneId: 'hq-pane-market',
    defaultSub: 'procurement',
    subTabs: {
      procurement: 'procurement-panel',
      exchange: 'exchange-panel',
      marketplace: 'marketplace-panel',
      commerce: 'commerce-panel'
    }
  },
  {
    id: 'logistics',
    label: 'Logistics & Industry',
    paneId: 'hq-pane-logistics',
    defaultSub: 'premises',
    subTabs: {
      premises: 'industry-panel',
      shipments: 'shipments-panel',
      warehouses: 'warehouses-panel',
      freight: 'freight-panel',
      production: 'production-panel'
    }
  },
  {
    id: 'science',
    label: 'Science & Patents',
    paneId: 'hq-pane-science',
    defaultSub: 'research',
    subTabs: {
      research: 'research-panel',
      consortium: 'consortium-panel',
      patents: 'patents-panel',
      contracts: 'contracts-panel'
    }
  },
  {
    id: 'finance',
    label: 'Finance & Boardroom',
    paneId: 'hq-pane-finance',
    defaultSub: 'economy',
    subTabs: {
      economy: 'economy-panel',
      companies: 'companies-panel',
      loans: 'loans-panel'
    }
  },
  {
    id: 'covert',
    label: 'Covert Ops',
    paneId: 'hq-pane-covert',
    panels: ['espionage-panel']
  }
]);

const TAB_BY_ID = new Map(HQ_TABS.map(tab => [tab.id, tab]));

const PANEL_LOCATION = new Map();
for (const tab of HQ_TABS) {
  for (const panelId of tab.panels || []) {
    PANEL_LOCATION.set(panelId, { tabId: tab.id, subId: null });
  }
  for (const [subId, panelId] of Object.entries(tab.subTabs || {})) {
    PANEL_LOCATION.set(panelId, { tabId: tab.id, subId });
  }
}

let activeTab = 'world';
const activeSubs = {
  market: 'procurement',
  logistics: 'premises',
  science: 'research',
  finance: 'economy'
};
let onTabChangeHandler = null;
let highlightTimer = null;

function applySubTabDOM(tabId, subId) {
  const tab = TAB_BY_ID.get(tabId);
  if (!tab?.subTabs) return;
  const pane = document.getElementById(tab.paneId);
  if (!pane) return;

  for (const btn of pane.querySelectorAll('[data-hq-subtab]')) {
    const selected = btn.dataset.hqSubtab === subId;
    btn.classList.toggle('is-active', selected);
    btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    btn.tabIndex = selected ? 0 : -1;
  }

  for (const subpane of pane.querySelectorAll('[data-hq-subpane]')) {
    const selected = subpane.dataset.hqSubpane === subId;
    subpane.classList.toggle('is-sub-active', selected);
  }
}

function applyTabDOM(tabId) {
  const park = document.getElementById('park');
  if (park) park.dataset.hqTab = tabId;

  const tabBar = document.getElementById('hq-tabs');
  if (tabBar) {
    for (const btn of tabBar.querySelectorAll('[data-hq-tab]')) {
      const selected = btn.dataset.hqTab === tabId;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.tabIndex = selected ? 0 : -1;
    }
  }

  for (const tab of HQ_TABS) {
    const pane = document.getElementById(tab.paneId);
    if (!pane) continue;
    const selected = tab.id === tabId;
    pane.hidden = !selected;
    pane.classList.toggle('is-active', selected);
    if (tab.subTabs) {
      applySubTabDOM(tab.id, activeSubs[tab.id] || tab.defaultSub);
    }
  }
}

export function getActiveTab() {
  return activeTab;
}

export function getActiveSubTab(tabId = activeTab) {
  return activeSubs[tabId] || TAB_BY_ID.get(tabId)?.defaultSub || null;
}

export function getActivePanelId(tabId = activeTab, subId = getActiveSubTab(tabId)) {
  const tab = TAB_BY_ID.get(tabId);
  if (!tab) return null;
  if (tab.subTabs) {
    const key = subId && tab.subTabs[subId] ? subId : tab.defaultSub;
    return tab.subTabs[key] || null;
  }
  return tab.panels?.[0] || null;
}

export function isPanelVisible(panelId) {
  const loc = PANEL_LOCATION.get(panelId);
  if (!loc) return false;
  if (loc.tabId !== activeTab) return false;
  if (loc.subId && activeSubs[loc.tabId] !== loc.subId) return false;
  return true;
}

export function selectSubTab(tabId, subId, { silent = false } = {}) {
  const tab = TAB_BY_ID.get(tabId);
  if (!tab?.subTabs || !tab.subTabs[subId]) return false;
  const changed = activeSubs[tabId] !== subId;
  activeSubs[tabId] = subId;
  applySubTabDOM(tabId, subId);
  if (!silent && activeTab === tabId && changed) {
    onTabChangeHandler?.(tabId, subId);
  }
  return true;
}

export function selectTab(tabId, { silent = false } = {}) {
  const tab = TAB_BY_ID.get(tabId);
  if (!tab) return false;
  activeTab = tabId;
  if (tab.subTabs && !activeSubs[tabId]) {
    activeSubs[tabId] = tab.defaultSub;
  }
  applyTabDOM(tabId);
  if (!silent) {
    onTabChangeHandler?.(tabId, tab.subTabs ? activeSubs[tabId] : null);
  }
  return true;
}

export function focusPanel(panelId, { silent = false } = {}) {
  const panel = document.getElementById(panelId);
  if (!panel) return null;

  let loc = PANEL_LOCATION.get(panelId);
  if (!loc) {
    const subpaneEl = panel.closest('[data-hq-subpane]');
    const paneEl = panel.closest('[data-hq-pane]');
    const tabId = paneEl?.dataset.hqPane;
    const subId = subpaneEl?.dataset.hqSubpane || null;
    if (tabId && TAB_BY_ID.has(tabId)) loc = { tabId, subId };
  }

  if (loc) {
    if (loc.subId) activeSubs[loc.tabId] = loc.subId;
    selectTab(loc.tabId, { silent });
  }

  // Compatibility property for legacy checks expecting panel.open === true
  panel.open = true;

  for (const node of document.querySelectorAll('.hq-focus-pulse')) {
    node.classList.remove('hq-focus-pulse');
  }
  panel.classList.add('hq-focus-pulse');
  clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => panel.classList.remove('hq-focus-pulse'), 1600);

  panel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  return panel;
}

export function setBadge(tabId, count) {
  const btn = document.querySelector(`#hq-tabs [data-hq-tab="${tabId}"]`);
  const badge = btn?.querySelector('.hq-tab-badge');
  if (!badge) return;
  const n = Math.max(0, Number(count) || 0);
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = n <= 0;
}

export function resetHqTabs() {
  activeSubs.market = 'procurement';
  activeSubs.logistics = 'premises';
  activeSubs.science = 'research';
  activeSubs.finance = 'economy';
  selectTab('world', { silent: true });
  for (const tab of HQ_TABS) setBadge(tab.id, 0);
}

function wireTablistKeyboard(container, selector, onActivate) {
  container?.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
    if (document.activeElement?.disabled) return;
    const buttons = [...container.querySelectorAll(selector)].filter(b => !b.disabled);
    const index = buttons.indexOf(document.activeElement);
    if (index === -1) return;
    event.preventDefault();
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? buttons.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
    const target = buttons[nextIndex];
    if (!target || target.disabled) return;
    target.focus();
    onActivate(target);
  });
}

export function createHqTabs({ onTabChange } = {}) {
  onTabChangeHandler = typeof onTabChange === 'function' ? onTabChange : null;

  const tabBar = document.getElementById('hq-tabs');
  if (tabBar && !tabBar.dataset.hqWired) {
    tabBar.dataset.hqWired = 'true';
    tabBar.addEventListener('click', event => {
      const btn = event.target.closest('[data-hq-tab]');
      if (!btn || btn.disabled || !tabBar.contains(btn)) return;
      selectTab(btn.dataset.hqTab);
    });
    wireTablistKeyboard(tabBar, '[data-hq-tab]', btn => selectTab(btn.dataset.hqTab));
  }

  for (const tab of HQ_TABS) {
    if (!tab.subTabs) continue;
    const pane = document.getElementById(tab.paneId);
    const subBar = pane?.querySelector('.hq-subtabs');
    if (subBar && !subBar.dataset.hqWired) {
      subBar.dataset.hqWired = 'true';
      subBar.addEventListener('click', event => {
        const btn = event.target.closest('[data-hq-subtab]');
        if (!btn || btn.disabled || !subBar.contains(btn)) return;
        selectSubTab(tab.id, btn.dataset.hqSubtab);
      });
      wireTablistKeyboard(subBar, '[data-hq-subtab]', btn => selectSubTab(tab.id, btn.dataset.hqSubtab));
    }
  }

  applyTabDOM(activeTab);

  return {
    selectTab,
    selectSubTab,
    focusPanel,
    isPanelVisible,
    getActiveTab,
    getActiveSubTab,
    getActivePanelId,
    setBadge,
    reset: resetHqTabs
  };
}
