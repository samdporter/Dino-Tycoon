const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('../server/live/http.cjs');
const { createRuntime } = require('../server/live/runtime.cjs');
const { LobbyError } = require('../server/live/lobby.cjs');

// Full HTTP -> authentication/membership boundary -> original engine ->
// atomic checkpoint contract. The external Auth and DB services are fakes.
test('two HTTP clients play separate parks, share time and recover after restart', async () => {
  const id = '00000000-0000-0000-0000-000000000001';
  const row = { id, name: 'Test world', revision: 0, ticks: 0, members: [
    { id: 'alice', name: 'Alice park', checkpoint: null },
    { id: 'bob', name: 'Bob park', checkpoint: null }
  ] };
  let time = 0;
  const store = {
    async authenticate(token) {
      if (!['alice', 'bob', 'outsider'].includes(token)) throw new LobbyError(401, 'Bad token');
      return token;
    },
    async loadWorld(worldId) { return worldId === id ? structuredClone(row) : null; },
    async commitWorld(worldId, revision, ticks, parks) {
      if (worldId !== id || revision !== row.revision) return false;
      row.revision++; row.ticks = ticks;
      for (const member of row.members) member.checkpoint = structuredClone(parks[member.id]);
      return true;
    }
  };
  const makeRuntime = () => createRuntime({ store, now: () => time, saveMs: 1000 });
  let runtime = makeRuntime(), server;
  async function start() {
    server = createServer({ lobby: {}, runtime });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  async function stop() {
    if (server) {
      const current = server; server = null;
      await new Promise(resolve => current.close(resolve));
    }
    await runtime.stop();
  }
  async function request(token, action) {
    return fetch('http://127.0.0.1:' + server.address().port + '/worlds/' + id + '/park' + (action ? '/command' : ''), {
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      method: action ? 'POST' : 'GET',
      body: action ? JSON.stringify(action) : undefined
    });
  }
  async function snapshot(token) {
    const response = await request(token);
    assert.equal(response.status, 200);
    return response.json();
  }
  try {
    await start();
    const [a, b] = await Promise.all([snapshot('alice'), snapshot('bob')]);
    assert.equal(a.parkName, 'Alice park');
    assert.equal(b.parkName, 'Bob park');
    assert.equal((await request('outsider')).status, 404);
    assert.equal((await request('invalid')).status, 401);
    time += 1000;
    await runtime.pulse();
    const response = await request('alice', { type: 'hireStaff', staff: 'keeper', userId: 'bob' });
    assert.equal(response.status, 200);
    const after = await response.json();
    assert.equal(after.result.ok, true);
    assert.equal(after.ownPark.s.staff.length, a.ownPark.s.staff.length + 1);
    assert.equal((await snapshot('bob')).ownPark.s.staff.length, b.ownPark.s.staff.length);
    assert.equal(after.ticks, (await snapshot('bob')).ticks);
    assert.ok(after.ticks > a.ticks);
    await stop();
    runtime = makeRuntime();
    await start();
    const restored = await snapshot('alice');
    assert.equal(restored.ownPark.s.money, after.ownPark.s.money);
    assert.equal(restored.ownPark.s.staff.length, after.ownPark.s.staff.length);
    assert.equal(restored.ticks, after.ticks);
  } finally { await stop(); }
});
