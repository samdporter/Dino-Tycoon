const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('../server/live/http.cjs');

test('lobby routes require authentication, validate inputs and enforce allowed origin', async () => {
  const calls = [];
  const origin = 'https://game.example';
  const server = createServer({ allowedOrigin: origin, lobby: {
    list: async token => { calls.push(['list', token]); return []; },
    create: async (token, body) => { calls.push(['create', token, body]); return { id: 'world' }; },
    join: async (token, body) => { calls.push(['join', token, body]); return { id: 'world' }; }
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = 'http://127.0.0.1:' + server.address().port;
    const headers = { Authorization: 'Bearer token', Origin: origin, 'Content-Type': 'application/json' };
    assert.equal((await fetch(url + '/health')).status, 200);
    assert.equal((await fetch(url + '/worlds')).status, 401);
    assert.equal((await fetch(url + '/worlds', { headers: { ...headers, Origin: 'https://bad.example' } })).status, 403);
    assert.equal(calls.length, 0);
    const list = await fetch(url + '/worlds', { headers });
    assert.equal(list.headers.get('access-control-allow-origin'), origin);
    assert.deepEqual(await list.json(), []);
    assert.equal((await fetch(url + '/worlds', { method: 'POST', headers, body: '[]' })).status, 400);
    assert.equal((await fetch(url + '/worlds', { method: 'POST', headers, body: '{"name":"World"}' })).status, 201);
    assert.equal((await fetch(url + '/worlds/join', { method: 'POST', headers, body: '{"invite":"test"}' })).status, 200);
    assert.deepEqual(calls, [['list', 'token'], ['create', 'token', { name: 'World' }], ['join', 'token', { invite: 'test' }]]);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('park requests require auth and route to the runtime, not the lobby', async () => {
  const id = '00000000-0000-0000-0000-000000000001';
  const calls = [];
  const runtime = {
    snapshot: async (token, world) => { calls.push(['snapshot', token, world]); return { ticks: 20 }; },
    command: async (token, world, body) => { calls.push(['command', token, world, body]); return { result: { ok: true } }; }
  };
  const server = createServer({ lobby: {}, runtime });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/worlds/' + id + '/park';
    assert.equal((await fetch(url)).status, 401);
    const headers = { Authorization: 'Bearer token', 'Content-Type': 'application/json' };
    assert.deepEqual(await (await fetch(url, { headers })).json(), { ticks: 20 });
    const action = { type: 'hireStaff', staff: 'keeper' };
    assert.equal((await fetch(url + '/command', { method: 'POST', headers, body: JSON.stringify(action) })).status, 200);
    assert.deepEqual(calls, [['snapshot', 'token', id], ['command', 'token', id, action]]);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
