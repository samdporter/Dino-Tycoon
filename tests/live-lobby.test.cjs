const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createLobby } = require('../server/live/lobby.cjs');

const userId = '00000000-0000-0000-0000-000000000001';
const worldId = '00000000-0000-0000-0000-000000000002';
function setup(backend = () => Response.json(worldId)) {
  const calls = [];
  const lobby = createLobby({
    url: 'https://test.example', publishableKey: 'sb_publishable_test', secretKey: 'sb_secret_test',
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts, body: opts.body ? JSON.parse(opts.body) : null });
      if (url.pathname === '/auth/v1/user') {
        return opts.headers.Authorization === 'Bearer valid'
          ? Response.json({ id: userId, role: 'authenticated', is_anonymous: false })
          : Response.json({}, { status: 401 });
      }
      return backend(url, opts);
    }
  });
  return { lobby, calls };
}

test('create uses verified account, server key and hashed invitation', async () => {
  const { lobby, calls } = setup();
  const result = await lobby.create('valid', { name: ' World ', parkName: 'Park', maxPlayers: 4, userId: 'spoof' });
  assert.equal(result.id, worldId);
  assert.match(result.invite, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(calls[0].opts.headers.apikey, 'sb_publishable_test');
  assert.equal(calls[1].opts.headers.apikey, 'sb_secret_test');
  assert.equal(calls[1].opts.headers.Authorization, undefined);
  assert.equal(calls[1].body.p_actor, userId);
  assert.equal(calls[1].body.p_name, 'World');
  assert.equal(calls[1].body.p_invite_digest, createHash('sha256').update(result.invite).digest('hex'));
  assert.ok(!JSON.stringify(calls[1].body).includes(result.invite));
});

test('join rejects invalid authentication and malformed invitation before touching database', async () => {
  const { lobby, calls } = setup();
  await assert.rejects(lobby.join('bad', {}), { status: 401 });
  assert.equal(calls.length, 1);
  await assert.rejects(lobby.join('valid', { invite: 'bad', parkName: 'Park' }), { status: 400 });
  assert.equal(calls.length, 2);
});

test('join maps invalid invitation and capacity errors without exposing database details', async () => {
  for (const [code, status] of [['P0002', 404], ['P0001', 409]]) {
    const { lobby, calls } = setup(() => Response.json({ code, details: 'private' }, { status: 400 }));
    await assert.rejects(lobby.join('valid', { invite: 'a'.repeat(43), parkName: 'Park' }), { status });
    assert.equal(calls[1].body.p_actor, userId);
  }
});

test('list filters by authenticated account and returns only lobby metadata', async () => {
  const { lobby, calls } = setup(() => Response.json([{
    park_name: 'Park',
    world: { id: worldId, name: 'World', max_players: 4, ticks: 0, owner_id: userId, invite_digest: 'private' }
  }]));
  assert.deepEqual(await lobby.list('valid'), [{
    id: worldId, name: 'World', parkName: 'Park', maxPlayers: 4, ticks: 0, isHost: true
  }]);
  assert.equal(calls[1].url.searchParams.get('user_id'), 'eq.' + userId);
  assert.ok(!calls[1].url.searchParams.get('select').includes('invite_digest'));
});

test('anonymous accounts and invalid settings cannot create worlds', async () => {
  const { lobby, calls } = setup();
  await assert.rejects(lobby.create('valid', { name: 'World', parkName: 'Park', maxPlayers: 21 }), { status: 400 });
  assert.equal(calls.length, 1);
  const anonymous = createLobby({
    url: 'https://test.example', publishableKey: 'public', secretKey: 'secret',
    fetchImpl: async () => Response.json({ id: userId, role: 'authenticated', is_anonymous: true })
  });
  await assert.rejects(anonymous.create('valid', {}), { status: 401 });
});
