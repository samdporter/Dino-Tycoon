import { money, el, badge, jumpToPanel } from './commerce-helpers.mjs';

function formatRate(entry, emptyLabel) {
  if (!entry || entry.rate === null || entry.rate === undefined) return emptyLabel;
  const pct = (entry.rate * 100).toFixed(1).replace(/\.0$/, '');
  const done = entry.filled ?? entry.fulfilled ?? 0;
  return pct + '% (' + done + '/' + (entry.sampleSize ?? 0) + ')';
}

function targetPanelForActivity(item) {
  if (item?.targetPanel) return item.targetPanel;
  const type = String(item?.type || '');
  if (type.startsWith('freight') || type.includes('shipment')) return 'shipments-panel';
  if (type.startsWith('po_') || type.startsWith('order_')) return 'exchange-panel';
  if (type.startsWith('proposal') || type.startsWith('supply')) return 'commerce-panel';
  return 'economy-panel';
}

function targetLabelForPanel(panelId) {
  if (panelId === 'shipments-panel') return 'Open shipments';
  if (panelId === 'exchange-panel') return 'Open exchange';
  if (panelId === 'commerce-panel') return 'Open commerce';
  return 'View';
}

export function createCommercialActivityPanel({ run, getWorld, api, status, onNavigate, onDirectory }) {
  const $ = id => document.getElementById(id);
  const panel = $('economy-panel');
  let report = null;
  let alertItems = [];

  function navigate(panelId) {
    if (onNavigate) onNavigate(panelId);
    else jumpToPanel(panelId);
  }

  function renderAlerts() {
    const list = $('economy-alerts');
    list.replaceChildren();
    if (!alertItems.length) {
      list.append(el('li', 'No urgent commercial actions.'));
      return;
    }
    for (const item of alertItems) {
      const li = el('li', null, 'alert-item');
      const row = el('div', null, 'badge-row');
      row.append(badge('Action needed', item.variant || 'warning'), el('strong', item.text));
      const btn = el('button', item.actionLabel || targetLabelForPanel(item.panelId), 'secondary');
      btn.type = 'button';
      btn.addEventListener('click', () => navigate(item.panelId || 'commerce-panel'));
      li.append(row, btn);
      list.append(li);
    }
  }

  function renderMetrics() {
    const root = $('economy-metrics');
    root.replaceChildren();
    if (!report) {
      root.append(el('p', 'Open or refresh to view the World Economic Report.', 'notice'));
      return;
    }
    const cards = [
      ['Player-to-Player Trade Value', money(report.playerToPlayerValue ?? 0)],
      ['Distinct Counterparties', String(report.distinctCounterparties ?? 0)],
      ['Active Businesses', String(report.activeBusinesses ?? report.directory?.length ?? 0)],
      ['Order Fulfilment Rate', formatRate(report.orderFulfilmentRate, 'No resolved orders')],
      ['Contract Completion Rate', formatRate(report.contractCompletionRate, 'No resolved obligations')],
      ['Supplier HHI Concentration', report.supplierHHI !== null && report.supplierHHI !== undefined ? String(report.supplierHHI) : '—'],
      ['Currency Sinks (Fees/Freight)', money(report.currencySinks ?? 0)],
      ['Escrow Locked', money(report.escrowLocked ?? 0)]
    ];
    for (const [label, val] of cards) {
      const card = el('div', null, 'metric-card');
      card.append(el('span', label), el('strong', val));
      root.append(card);
    }
  }

  function renderActivity() {
    const list = $('economy-activity');
    list.replaceChildren();
    const items = report?.activity || [];
    if (!items.length) {
      list.append(el('li', 'No commercial activity recorded yet.'));
      return;
    }
    for (const item of items) {
      const li = document.createElement('li');
      const targetId = targetPanelForActivity(item);
      const header = el('div', null, 'badge-row');
      header.append(
        el('strong', String(item.type || 'trade').replace(/_/g, ' ')),
        badge(item.role || 'market')
      );
      const detail = el('p',
        money(item.amount ?? 0) +
        ' · ' + (item.counterparty || 'Market') +
        (item.createdAt ? ' · ' + new Date(item.createdAt).toLocaleString() : '')
      );
      li.append(header, detail);
      if (targetId !== 'economy-panel') {
        const linkBtn = el('button', targetLabelForPanel(targetId), 'secondary');
        linkBtn.type = 'button';
        linkBtn.addEventListener('click', () => navigate(targetId));
        li.append(linkBtn);
      }
      list.append(li);
    }
  }

  function buildAlerts(econData, supplyRes, proposalRes, shipmentRes) {
    const next = [];
    if (Array.isArray(econData?.alerts)) {
      for (const a of econData.alerts) next.push(a);
    }
    const obligations = supplyRes?.obligations || [];
    const needFund = obligations.filter(ob => ob.canFund).length;
    const needDeliver = obligations.filter(ob => ob.canDeliver).length;
    if (needFund > 0) {
      next.push({
        text: needFund + ' supply delivery obligation(s) awaiting funding',
        panelId: 'commerce-panel',
        actionLabel: 'Fund in Commerce',
        variant: 'warning'
      });
    }
    if (needDeliver > 0) {
      next.push({
        text: needDeliver + ' funded supply obligation(s) awaiting delivery',
        panelId: 'commerce-panel',
        actionLabel: 'Deliver in Commerce',
        variant: 'success'
      });
    }
    const incomingProposals = (proposalRes?.proposals || []).filter(p => p.canAccept).length;
    if (incomingProposals > 0) {
      next.push({
        text: incomingProposals + ' incoming direct proposal(s) awaiting response',
        panelId: 'commerce-panel',
        actionLabel: 'Review Proposals',
        variant: 'warning'
      });
    }
    const collectShipments = (Array.isArray(shipmentRes) ? shipmentRes : []).filter(s => s.canCollect).length;
    if (collectShipments > 0) {
      next.push({
        text: collectShipments + ' arrived shipment(s) awaiting collection',
        panelId: 'shipments-panel',
        actionLabel: 'Collect Shipments',
        variant: 'success'
      });
    }
    return next;
  }

  function render() {
    renderAlerts();
    renderMetrics();
    renderActivity();
  }

  async function refresh() {
    const world = getWorld();
    if (!world) return;
    const [econRes, supplyRes, proposalRes, shipmentRes] = await Promise.allSettled([
      api.economy(world),
      typeof api.supply === 'function' ? api.supply(world) : Promise.resolve(null),
      typeof api.proposals === 'function' ? api.proposals(world) : Promise.resolve(null),
      typeof api.shipments === 'function' ? api.shipments(world) : Promise.resolve(null)
    ]);
    if (getWorld() !== world) return;
    if (econRes.status === 'rejected') throw econRes.reason;
    report = econRes.value;
    alertItems = buildAlerts(
      report,
      supplyRes.status === 'fulfilled' ? supplyRes.value : null,
      proposalRes.status === 'fulfilled' ? proposalRes.value : null,
      shipmentRes.status === 'fulfilled' ? shipmentRes.value : null
    );
    if (report?.directory) onDirectory?.(report.directory);
    render();
  }

  $('refresh-economy').addEventListener('click',event => run(refresh, event));

  return {
    update(value) {
      if (!value) {
        report = null;
        alertItems = [];
        render();
      }
    },
    refresh,
    open() {
      jumpToPanel('economy-panel');
      return refresh();
    },
    clear() {
      report = null;
      alertItems = [];
      panel.open = false;
      render();
    }
  };
}
