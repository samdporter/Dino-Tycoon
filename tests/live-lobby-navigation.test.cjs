const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorldActions, enterWorldAfterMembership, updateWorldInvitation } = require('../src/live/lobby-navigation.mjs');

test('HQ invitation is visible only in the world that issued it', () => {
  const panel = { hidden: true };
  const input = { value: '' };
  const invitation = { worldId: 'created-world', code: 'one-time-code' };
  assert.equal(updateWorldInvitation(panel, input, invitation, 'created-world'), true);
  assert.equal(panel.hidden, false);
  assert.equal(input.value, 'one-time-code');
  assert.equal(updateWorldInvitation(panel, input, invitation, 'another-world'), false);
  assert.equal(panel.hidden, true);
  assert.equal(input.value, '');
});

test('world cards put park entry first and keep Company HQ directly available', () => {
  const calls = [];
  const document = {
    createElement(tag) {
      const listeners = {};
      return {
        tag,
        listeners,
        addEventListener(type, fn) { listeners[type] = fn; },
        click() { listeners.click({ currentTarget: this }); },
        append(...children) { this.children = children; }
      };
    }
  };
  const actions = createWorldActions(document, { id: 'world-1' }, {
    run: work => work(),
    enterPark: id => calls.push(['park', id, true]),
    openHq: id => calls.push(['hq', id])
  });
  assert.deepEqual(actions.children.map(button => [button.textContent, button.className]), [
    ['Enter park', 'enter-park-btn'],
    ['Company HQ', 'secondary']
  ]);
  actions.children[0].click();
  actions.children[1].click();
  assert.deepEqual(calls, [['park', 'world-1', true], ['hq', 'world-1']]);
});

test('successful create and join results enter the returned world directly', async () => {
  for (const source of ['create', 'join']) {
    const calls = [];
    const result = { id: source + '-world', invite: source === 'create' ? 'invite-code' : undefined };
    const entered = await enterWorldAfterMembership(async () => {
      calls.push(source);
      return result;
    }, {
      beforeEnter: value => calls.push(value.invite ? 'show-invite' : 'joined'),
      enterWorld: async id => calls.push('enter:' + id),
      refresh: async () => calls.push('refresh')
    });
    assert.deepEqual(entered, { entered: true, location: 'park' });
    assert.deepEqual(calls, [source, source === 'create' ? 'show-invite' : 'joined', 'enter:' + result.id]);
  }
});

test('membership without an id refreshes the roster instead of redirecting', async () => {
  const calls = [];
  const entered = await enterWorldAfterMembership(async () => ({}), {
    enterWorld: async id => calls.push('enter:' + id),
    refresh: async () => calls.push('refresh')
  });
  assert.deepEqual(entered, { entered: false, location: 'worlds' });
  assert.deepEqual(calls, ['refresh']);
});

test('successful membership remains at HQ when Live park entry is unavailable', async () => {
  const entered = await enterWorldAfterMembership(async () => ({ id: 'world' }), {
    enterWorld: async () => false,
    refresh: async () => assert.fail('World entry succeeded, so the roster should not refresh')
  });
  assert.deepEqual(entered, { entered: false, location: 'hq' });
});

test('failed park snapshot refreshes worlds and preserves the original error', async () => {
  const calls = [];
  const error = new Error('Park server unavailable');
  await assert.rejects(enterWorldAfterMembership(async () => ({ id: 'world' }), {
    enterWorld: async () => { calls.push('enter'); throw error; },
    refresh: async () => calls.push('refresh')
  }), error);
  assert.deepEqual(calls, ['enter', 'refresh']);
});
