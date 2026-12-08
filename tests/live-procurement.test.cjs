const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const { createRuntime } = require('../server/live/runtime.cjs');
const { buildBoard, validateSelection, cycleAt } = require('../server/live/procurement.cjs');

const NOW = Date.parse('2026-12-07T12:00:00.000Z');

function seededStore({ locked = [] } = {}) {
  const initial = createPark({ seed: 17 });
  const row = {
    id: 'world', name: 'Quiet World', revision: 1, ticks: 0,
    economic_now: new Date(NOW).toISOString(),
    members: [{ id: 'member', name: 'Starter Co.', checkpoint: JSON.parse(initial.checkpoint()) }]
  };
  const store = {
    authenticate: async token => token,
    loadWorld: async id => id === 'world' ? structuredClone(row) : null,
    commitWorld: async (id, revision, ticks, parks) => {
      if (id !== 'world' || revision !== row.revision) return false;
      row.revision++;
      row.ticks = ticks;
      row.members[0].checkpoint = structuredClone(parks.member);
      return true;
    },
    listOffers: async () => [],
    listProposals: async () => [],
    listActiveAmberLocks: async () => locked
  };
  return { row, store, runtime: createRuntime({ store, now: () => 0 }) };
}

test('UTC procurement board exposes distinct, bounded starter choices with exact net quotes', () => {
  const park = createPark({ seed: 17 });
  const checkpoint = JSON.parse(park.checkpoint());
  const sites = park.research().sites;
  const board = buildBoard({ state: null, samples: checkpoint.s.research.samples, sites, now: NOW });
  assert.equal(board.cycle.startsAt, '2026-12-07T00:00:00.000Z');
  assert.equal(board.cycle.expiresAt, '2026-12-08T00:00:00.000Z');
  const [quick, pair] = board.offers;
  assert.equal(quick.available, true);
  assert.equal(quick.quotes.length, 3);
  assert.equal(quick.quotes[0].site, 'morrison');
  assert.equal(quick.quotes[0].payout, 270);
  assert.equal(pair.available, true);
  assert.deepEqual(pair.eligibleSampleIds, [66, 67]);
  assert.equal(validateSelection(board, pair.id, [65, 67]), null, 'cross-site selection cannot be previewed as a valid matched pair');
  assert.equal(pair.quotes.find(sample => sample.sampleId === 67).payout, 860);
  assert.equal(validateSelection(board, pair.id, [66, 67]).reduce((sum, sample) => sum + sample.payout, 0), 1251);
  assert.equal(cycleAt(NOW + 24 * 60 * 60 * 1000).dayKey, '2026-12-08');
});

test('quick order preserves the matched pair and a successful fill is atomic and replay-safe', async () => {
  const { row, runtime } = seededStore();
  const before = row.members[0].checkpoint.s.money;
  const board = await runtime.procurement('member', 'world');
  const quick = board.offers[0];
  assert.deepEqual(quick.eligibleSampleIds, [65, 66, 67]);
  assert.deepEqual(quick.eligibleSampleIds, [65, 66, 67]);
  const result = await runtime.procurementCommand('member', 'world', {
    type: 'fill', offerId: quick.id, sampleIds: [65]
  });
  assert.equal(result.receipt.payout, 270);
  assert.equal(result.board.cycle.samplesSold, 1);
  assert.equal(result.board.offers[1].available, false, 'one remaining daily unit cannot fill a two-unit order');
  assert.equal(row.members[0].checkpoint.s.money, before + 270);
  assert.deepEqual(row.members[0].checkpoint.s.research.samples.map(sample => sample.id), [66, 67]);
  const replay = await runtime.procurementCommand('member', 'world', {
    type: 'fill', offerId: quick.id, sampleIds: [65]
  });
  assert.equal(replay.receipt.id, result.receipt.id);
  assert.equal(row.members[0].checkpoint.s.money, before + 270);
  await assert.rejects(runtime.procurementCommand('member', 'world', {
    type: 'fill', offerId: quick.id, sampleIds: [66]
  }), { status: 409 });
  assert.equal(row.members[0].checkpoint.s.money, before + 270);
});

test('matched order consumes only the selected same-site samples and credits exact quote', async () => {
  const { row, runtime } = seededStore();
  const before = row.members[0].checkpoint.s.money;
  const board = await runtime.procurement('member', 'world');
  const pair = board.offers[1];
  const result = await runtime.procurementCommand('member', 'world', {
    type: 'fill', offerId: pair.id, sampleIds: [66, 67]
  });
  assert.equal(result.receipt.payout, 1251);
  assert.equal(row.members[0].checkpoint.s.money, before + 1251);
  assert.deepEqual(row.members[0].checkpoint.s.research.samples.map(sample => sample.id), [65]);
  assert.equal(result.board.cycle.samplesSold, 2);
  assert.equal(result.board.offers.every(offer => !offer.available), true);
});

test('locked, degraded, invalid, and mismatched amber cannot be selected', () => {
  const samples = [
    { id: 1, site: 'morrison', grade: 1 },
    { id: 2, site: 'european', grade: 1 },
    { id: 3, site: 'european', grade: 2, degraded: true },
    { id: 4, site: 'gobi', grade: 2 }
  ];
  const sites = [
    { id: 'morrison', basePrice: 300 }, { id: 'european', basePrice: 340 }, { id: 'gobi', basePrice: 600 }
  ];
  const board = buildBoard({ state: null, samples, sites, now: NOW, lockedIds: [1] });
  assert.equal(board.inventory.find(sample => sample.id === 1).reserved, true);
  assert.equal(board.offers[0].available, true);
  assert.deepEqual(board.offers[0].eligibleSampleIds, [2, 4]);
  assert.equal(board.offers[1].available, false);
  assert.equal(validateSelection(board, board.offers[1].id, [2, 4]), null);
  assert.equal(validateSelection(board, board.offers[0].id, [1]), null);
  assert.equal(validateSelection(board, board.offers[0].id, [2, 2]), null);
});

test('simultaneous retry credits once and UTC rollover resets quota while retaining bounded receipts', async () => {
  const { row, runtime } = seededStore();
  const quick = (await runtime.procurement('member', 'world')).offers[0];
  const command = { type: 'fill', offerId: quick.id, sampleIds: [65] };
  const before = row.members[0].checkpoint.s.money;
  const [first, second] = await Promise.all([
    runtime.procurementCommand('member', 'world', command),
    runtime.procurementCommand('member', 'world', command)
  ]);
  assert.equal(first.receipt.id, second.receipt.id);
  assert.equal(row.members[0].checkpoint.s.money, before + 270);
  assert.equal(row.members[0].checkpoint.s.liveProcurement.samplesSold, 1);

  row.economic_now = '2026-12-08T00:01:00.000Z';
  const nextDay = await runtime.procurement('member', 'world');
  assert.equal(nextDay.cycle.samplesSold, 0);
  assert.equal(nextDay.receipts.length, 1);
  const oldReplay = await runtime.procurementCommand('member', 'world', command);
  assert.equal(oldReplay.receipt.id, first.receipt.id);
  assert.equal(row.members[0].checkpoint.s.liveProcurement.samplesSold, 1);
  assert.equal(oldReplay.board.cycle.samplesSold, 0);
  assert.notEqual(nextDay.offers[0].id, quick.id);
});

test('a stale checkpoint CAS leaves procurement cash and samples untouched', async () => {
  const { row, store, runtime } = seededStore();
  const board = await runtime.procurement('member', 'world');
  const before = structuredClone(row.members[0].checkpoint);
  store.commitWorld = async () => false;
  await assert.rejects(runtime.procurementCommand('member', 'world', {
    type: 'fill', offerId: board.offers[0].id, sampleIds: [65]
  }), { status: 409 });
  assert.deepEqual(row.members[0].checkpoint, before);
});

test('HTTP route dispatches authenticated procurement board and fill requests', async () => {
  const { once } = require('node:events');
  const { createServer } = require('../server/live/http.cjs');
  const id = '00000000-0000-0000-0000-000000000001';
  const calls = [];
  const runtime = {
    procurement: async (token, world) => { calls.push(['get', token, world]); return { offers: [] }; },
    procurementCommand: async (token, world, input) => { calls.push(['post', token, world, input]); return { receipt: { payout: 5 } }; }
  };
  const server = createServer({ lobby: {}, runtime });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = `http://127.0.0.1:${server.address().port}/worlds/${id}/procurement`;
    const headers = { Authorization: 'Bearer member', 'Content-Type': 'application/json' };
    assert.equal((await fetch(url)).status, 401);
    assert.deepEqual(await (await fetch(url, { headers })).json(), { offers: [] });
    const input = { type: 'fill', offerId: '2026-12-07:quick', sampleIds: [65] };
    assert.deepEqual(await (await fetch(url, { method: 'POST', headers, body: JSON.stringify(input) })).json(), { receipt: { payout: 5 } });
    assert.deepEqual(calls, [['get', 'member', id], ['post', 'member', id, input]]);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
