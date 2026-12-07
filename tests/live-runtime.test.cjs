const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('../server/live/runtime.cjs');

function setup() {
  let clock = 0, failCommit = false;
  const row = { id: 'world', name: 'World', revision: 0, ticks: 0,
    members: [{ id: 'a', name: 'A', checkpoint: null }, { id: 'b', name: 'B', checkpoint: null }] };
  const store = {
    authenticate: async token => token,
    loadWorld: async id => id === row.id ? structuredClone(row) : null,
    commitWorld: async (id, revision, ticks, parks) => {
      if (failCommit || revision !== row.revision || Object.keys(parks).length !== row.members.length) return false;
      row.revision++; row.ticks = ticks;
      row.members.forEach(m => { m.checkpoint = structuredClone(parks[m.id]); });
      return true;
    }
  };
  function makePark({ save }) {
    const s = save ? JSON.parse(save) : { v: 2, s: { money: 100, time: 0 } };
    return {
      tick: n => { s.s.time += n; },
      checkpoint: () => JSON.stringify(s),
      command: action => {
        if (action.type !== 'hireStaff') throw Error('bad');
        s.s.money -= 10;
        return { ok: true };
      }
    };
  }
  const options = { store, makePark, now: () => clock, saveMs: 1000, idleMs: 5000 };
  return { row, options, runtime: createRuntime(options),
    step: ms => { clock += ms; }, fail: () => { failCommit = true; } };
}

test('initialisation persists both parks and only returns the authenticated player checkpoint', async () => {
  const { runtime, row } = setup();
  const view = await runtime.snapshot('a', 'world');
  assert.equal(view.parkName, 'A');
  assert.equal(view.ownPark.s.money, 100);
  assert.deepEqual(view.members, ['A', 'B']);
  assert.equal(row.revision, 1);
  assert.ok(row.members.every(m => m.checkpoint));
  await assert.rejects(runtime.snapshot('intruder', 'world'), { status: 404 });
});

test('clock advances for both parks and commands persist before acknowledgment; restart restores', async () => {
  const { runtime, row, options, step } = setup();
  await runtime.snapshot('a', 'world');
  step(1000);
  await runtime.pulse();
  assert.equal(row.ticks, 20);
  const result = await runtime.command('a', 'world', { type: 'hireStaff', userId: 'b' });
  assert.equal(result.ownPark.s.money, 90);
  assert.equal(row.members[1].checkpoint.s.money, 100);
  assert.ok(Math.abs(row.members[1].checkpoint.s.time - 1) < 1e-9);
  const restarted = createRuntime(options);
  assert.equal((await restarted.snapshot('a', 'world')).ownPark.s.money, 90);
  assert.equal((await restarted.snapshot('b', 'world')).ticks, 20);
});

test('stale commit is rejected and uncommitted state is discarded', async () => {
  const { runtime, row, fail } = setup();
  await runtime.snapshot('a', 'world');
  fail();
  await assert.rejects(runtime.command('a', 'world', { type: 'hireStaff' }), { status: 409 });
  assert.equal(row.members[0].checkpoint.s.money, 100);
  assert.equal((await runtime.snapshot('a', 'world')).ownPark.s.money, 100);
});

test('idle world is saved and stops advancing; next access resumes without catch-up', async () => {
  const { runtime, row, step } = setup();
  await runtime.snapshot('a', 'world');
  step(5000);
  await runtime.pulse();
  const ticks = row.ticks;
  step(60000);
  await runtime.pulse();
  assert.equal(row.ticks, ticks);
  assert.equal((await runtime.snapshot('b', 'world')).ticks, ticks);
});

test('real Dino engine persists two separate parks and restores a successful staff command', async () => {
  const { options, row } = setup();
  delete options.makePark;
  const runtime = createRuntime(options);
  const first = await runtime.snapshot('a', 'world');
  const second = await runtime.snapshot('b', 'world');
  const result = await runtime.command('a', 'world', { type: 'hireStaff', staff: 'keeper' });
  assert.equal(result.result.ok, true);
  assert.equal(result.ownPark.s.staff.length, first.ownPark.s.staff.length + 1);
  assert.ok(result.ownPark.s.money < first.ownPark.s.money);
  assert.equal(row.members[1].checkpoint.s.staff.length, second.ownPark.s.staff.length);
  await runtime.stop();
  const restored = createRuntime(options);
  assert.equal((await restored.snapshot('a', 'world')).ownPark.s.staff.length, result.ownPark.s.staff.length);
  await restored.stop();
});
