const { test } = require('node:test');
const assert = require('node:assert/strict');

test('shipment refresh shares an in-flight read and ignores the previous world', async t => {
  const { createShipmentPanel } = await import('../src/live/shipments-ui.mjs');
  const list = { rows: [], replaceChildren() { this.rows = []; }, append(row) { this.rows.push(row); } };
  const nodes = {
    'shipment-list': list,
    'shipments-panel': {},
    'refresh-shipments': { addEventListener() {} }
  };
  const previousDocument = globalThis.document;
  globalThis.document = { getElementById: id => nodes[id], createElement: () => ({}) };
  t.after(() => {
    if (previousDocument) globalThis.document = previousDocument;
    else delete globalThis.document;
  });

  let world = 'first';
  const requests = [], counts = [];
  const panel = createShipmentPanel({
    getWorld: () => world,
    api: { shipments: id => new Promise(resolve => requests.push({ id, resolve })) },
    onAttention: result => counts.push(result)
  });

  const badgeRead = panel.refresh({ render: false });
  const visibleRead = panel.refresh();
  assert.equal(requests.length, 1);
  requests[0].resolve([]);
  await Promise.all([badgeRead, visibleRead]);
  assert.equal(list.rows[0].textContent, 'No shipments or available carriage jobs.');

  const oldRead = panel.refresh({ render: false });
  panel.clear();
  world = 'second';
  const newRead = panel.refresh({ render: false });
  assert.deepEqual(requests.map(request => request.id), ['first', 'first', 'second']);
  requests[2].resolve([{ canCollect: true }]);
  await newRead;
  requests[1].resolve([{ canPay: true }]);
  await oldRead;
  assert.deepEqual(counts.at(-1), { collect: 1, pay: 0 });
});
