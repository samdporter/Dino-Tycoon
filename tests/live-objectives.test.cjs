const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function controller({ buildings = [], connectedIds = [], connectedTiles } = {}) {
  const Z = {
    DATA: { buildings },
    Sim: { objectReport: id => ({ connected: connectedIds.includes(id) }) }
  };
  if (connectedTiles) Z.monoCtx = { isParkConnected: tile => connectedTiles.includes(tile) };
  const ctx = vm.createContext({ window: { Z, localStorage: { getItem() {}, setItem() {}, removeItem() {} } }, document: {} });
  const source = fs.readFileSync(path.join(__dirname, '../src/live/park-objectives.js'), 'utf8');
  vm.runInContext(source, ctx, { filename: 'park-objectives.js' });
  return ctx.window.Z.LiveObjectives;
}

test('Live park objectives track the real opening sequence and ticket earnings', () => {
  const objectives = controller();
  const state = {
    liveIdentity: 'park-1', open: false,
    enclosures: [], animals: [], guests: [], objects: [],
    stats: { guestsTotal: 0 }, finance: { today: { tickets: 0 }, history: [] }
  };
  let goals = objectives.buildGoals(state);
  assert.equal(goals.complete, 0);
  assert.deepEqual(Array.from(goals.main, x => x.id), ['habitat', 'dinosaur', 'view', 'tickets']);

  state.enclosures.push({ id: 5, animals: [], viewTiles: [] });
  state.animals.push({ id: 9, species: 'dryosaurus' });
  state.enclosures[0].animals.push(9); state.enclosures[0].viewTiles.push(42);
  state.stats.guestsTotal = 1; state.guests.push({ seenEnc: { 5: true } }); state.open = true;
  goals = objectives.buildGoals(state);
  assert.equal(goals.complete, 3, 'visitors alone do not mark ticket income earned');
  state.finance.today.tickets = 12;
  goals = objectives.buildGoals(state);
  assert.equal(goals.complete, 4);
  assert.equal(goals.main[3].done, true);
});

test('optional attraction and amenity goals require a priced connected ride', () => {
  const objectives = controller({ buildings: [{ id: 'carousel', type: 'ride', price: 6 }, { id: 'coaster', type: 'ride', price: 8, coasterStation: true }], connectedIds: [1, 2, 3, 4] });
  const state = {
    objects: [
      { id: 1, kind: 'building', type: 'carousel', price: 0 },
      { id: 2, kind: 'building', type: 'toilets' },
      { id: 3, kind: 'scenery', type: 'bin' },
      { id: 4, kind: 'building', type: 'coaster', price: 8 }
    ]
  };
  let goals = objectives.buildGoals(state);
  assert.equal(goals.optional[0].done, false, 'an unpriced carousel or bare coaster station is not a ride milestone');
  assert.equal(goals.optional[1].done, true);
  state.objects[0].price = 6;
  goals = objectives.buildGoals(state);
  assert.equal(goals.optional[0].done, true);
});

test('view milestone rejects enclosure viewing paths disconnected from the gate network', () => {
  const state = { enclosures: [{ id: 8, animals: [1], viewTiles: [23] }], animals: [{ id: 1 }], guests: [] };
  const isolated = controller({ connectedTiles: [] });
  isolated.buildGoals(state);
  assert.equal(isolated.buildGoals(state).main[2].done, false);
  const connected = controller({ connectedTiles: [23] });
  assert.equal(connected.buildGoals(state).main[2].done, true);
});

test('Live loads the objective panel separately from the visitor renderer', () => {
  const html = fs.readFileSync(path.join(__dirname, '../live.html'), 'utf8');
  assert.match(html, /styles\/live-objectives\.css/);
  assert.match(html, /src\/live\/park-objectives\.js/);
  const visitor = fs.readFileSync(path.join(__dirname, '../live-park.html'), 'utf8');
  assert.doesNotMatch(visitor, /park-objectives/);
});

test('panel mounts and leaves with the Live park and stores hide preference per park', () => {
  class Node {
    constructor(doc) { this.doc = doc; this.children = []; this.attrs = {}; this.handlers = {}; this.hidden = false; this.dataset = {}; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    removeChild(child) { this.children = this.children.filter(x => x !== child); child.parentNode = null; }
    replaceChildren(...children) { this.children = []; children.forEach(x => this.appendChild(x)); }
    setAttribute(key, value) { this.attrs[key] = String(value); }
    addEventListener(name, fn) { this.handlers[name] = fn; }
    focus() { this.doc.activeElement = this; }
    contains(target) { return this === target || this.children.some(child => child.contains && child.contains(target)); }
    querySelector(selector) {
      return this.children.find(child => child.className === selector.slice(1) || (child.querySelector && child.querySelector(selector))) || null;
    }
  }
  const doc = { activeElement: null }, root = new Node(doc), values = new Map();
  const Z = {
    LIVE_MODE: true,
    state: { liveIdentity: 'park-a', enclosures: [], animals: [], objects: [], stats: {}, finance: {} },
    LiveBridge: { enterPark() { this.entered = true; }, leavePark() { this.left = true; } }
  };
  const document = Object.assign(doc, { createElement: () => new Node(doc), getElementById: id => id === 'live-game-root' ? root : null });
  const ctx = vm.createContext({
    window: { Z, localStorage: { getItem: key => values.get(key) || null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) }, setInterval: () => 1, clearInterval() {} },
    document
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/live/park-objectives.js'), 'utf8'), ctx);
  Z.LiveBridge.enterPark();
  assert.equal(Z.LiveBridge.entered, true);
  assert.equal(root.children.length, 2);
  const panel = root.children[0], hide = panel.children[0].children[1];
  const firstRow = panel.children[2].children[0];
  Z.LiveObjectives.update();
  assert.equal(panel.children[2].children[0], firstRow, 'unchanged progress does not rebuild or re-announce the panel');
  hide.handlers.click();
  assert.equal(values.get('dino-live-objectives:hidden:park-a'), '1');
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, root.children[1], 'hiding transfers focus to the reopen control');
  root.children[1].handlers.click();
  assert.equal(panel.hidden, false);
  assert.equal(doc.activeElement, panel._closeButton, 'reopening returns focus to the panel');
  hide.handlers.click();
  Z.LiveBridge.leavePark();
  assert.equal(Z.LiveBridge.left, true);
  assert.equal(root.children.length, 0);
  Z.LiveBridge.enterPark();
  assert.equal(root.children.length, 2, 're-entry mounts a fresh panel for the same park');
  assert.equal(root.children[0].hidden, true, 'the per-park hidden preference is restored on re-entry');
  assert.equal(root.children[1].hidden, false);
  Z.LiveBridge.leavePark();
});
