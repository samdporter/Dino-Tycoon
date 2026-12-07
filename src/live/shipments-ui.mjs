const SOURCE_LABELS = {
  sale_offer: 'Sale offer',
  purchase_order: 'Purchase order',
  order_fill: 'Purchase order',
  proposal: 'Direct proposal',
  direct_proposal: 'Direct proposal',
  supply_obligation: 'Supply agreement',
  supply_agreement: 'Supply agreement',
  warehouse_withdrawal: 'Warehouse withdrawal'
};

export function createShipmentPanel({ run, getWorld, getTile, api, applySnapshot, status, onAttention }) {
  const list = document.getElementById('shipment-list'), panel = document.getElementById('shipments-panel');
  let loading = null;
  async function refresh({ render = true } = {}) {
    const world = getWorld();
    if (!world) return;
    if (loading?.world === world) {
      loading.render ||= render;
      return loading.promise;
    }
    const request = { world, render };
    loading = request;
    request.promise = load(request).finally(() => {
      if (loading === request) loading = null;
    });
    return request.promise;
  }
  async function load(request) {
    const { world } = request;
    const rows = await api.shipments(world);
    if (loading !== request || getWorld() !== world) return;
    onAttention?.({
      collect: rows.filter(row => row.canCollect).length,
      pay: rows.filter(row => row.canPay).length
    });
    if (!request.render) return;
    list.replaceChildren();
    if (!rows.length) {
      const li = document.createElement('li');
      li.textContent = 'No shipments or available carriage jobs.';
      list.append(li);
    }
    for (const row of rows) {
      const li = document.createElement('li');
      const header = document.createElement('div');
      header.className = 'badge-row';
      const title = document.createElement('strong');
      title.textContent = row.kind + ' · ' + row.from + ' → ' + row.to;
      const origin = document.createElement('span');
      origin.className = 'badge origin-badge';
      origin.textContent = SOURCE_LABELS[row.sourceKind] || 'Sale offer';
      header.append(title, origin);
      if (row.carrierSpeedTier === 'express' || row.carrier_speed_tier === 'express') {
        const express = document.createElement('span');
        express.className = 'badge badge-warning';
        express.textContent = 'Express';
        header.append(express);
      }

      const detail = document.createElement('p');
      detail.textContent = row.status + ' · ' + row.km + ' km · Arrival ' + new Date(row.arrival).toLocaleString() +
        ' · ' + (row.carrier || 'NPC freight') + ' · £' + row.fee + ' freight' + (row.role === 'carrier' ? ' · £' + row.reward + ' reward' : '');
      li.append(header, detail);
      if (row.carriageCost !== undefined) {
        const terms = document.createElement('p');
        terms.textContent = 'Operating cost £' + row.carriageCost + ' · Expected profit £' + row.carriageProfit + (row.carriageBlocked ? ' · ' + row.carriageBlocked : '');
        li.append(terms);
      }
      const type = row.canCollect ? 'collect' : row.canCarry ? 'carry' : row.canPay ? 'pay' : null;
      if (type) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = type === 'collect' ? 'Collect cargo' : type === 'carry' ? 'Accept carriage · £' + row.reward : 'Claim carriage payment · £' + row.reward;
        button.addEventListener('click',event => run(async () => {
          const tile = getTile();
          if (type === 'collect' && row.kind !== 'amber' && row.kind !== 'commodity' && !tile) {
            status('Select a destination enclosure tile first.', true);
            return;
          }
          const result = await api.shipmentCommand(world, {
            type,
            shipmentId: row.id,
            ...(type === 'carry' && row.carriageCost !== undefined ? { carriageCost: row.carriageCost } : {}),
            ...(type === 'collect' && tile ? { i: tile.i, j: tile.j } : {})
          });
          applySnapshot(result);
          status(type === 'collect' ? 'Cargo collected.' : type === 'carry' ? 'Carriage accepted.' : 'Carriage payment received.');
          const fxKind = type === 'collect'
            ? (row.kind === 'dinosaur' || row.kind === 'egg' ? 'dinoTransport' : 'freightArrive')
            : type === 'carry' ? 'freightDepart' : 'celebration';
          window.Z?.LiveBridge?.triggerFx?.(fxKind, {
            silent: true,
            ...(type === 'collect' && tile ? { i: tile.i, j: tile.j } : {}),
            ...(fxKind === 'dinoTransport' ? { direction: 'arrive', label: row.kind === 'egg' ? 'EGG DELIVERY!' : 'DINO ARRIVED!' } : {}),
            ...(fxKind === 'celebration' ? { text: '+£' + row.reward + ' FREIGHT!' } : {})
          });
          await refresh();
        }, event));
        li.append(button);
      }
      list.append(li);
    }
  }
  document.getElementById('refresh-shipments').addEventListener('click',event => run(refresh, event));
  return {
    refresh,
    open: () => {
      panel.open = true;
      panel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      return refresh();
    },
    clear: () => {
      loading = null;
      onAttention?.({ collect: 0, pay: 0 });
      list.replaceChildren();
      panel.open = false;
    }
  };
}
