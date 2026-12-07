const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readScript } = require('./game-scripts.cjs');

function tutorialHarness() {
  class Node {
    constructor() {
      this.nodeType = 1; this.children = []; this.style = {}; this.attrs = {}; this._textContent = ''; this._innerHTML = '';
      this.handlers = {}; this.classes = new Set(); this.classList = {
        add: (...xs) => xs.forEach(x => this.classes.add(x)),
        remove: (...xs) => xs.forEach(x => this.classes.delete(x)),
        contains: x => this.classes.has(x),
        toggle: (x, on) => { if (on === undefined) on = !this.classes.has(x); on ? this.classes.add(x) : this.classes.delete(x); return on; }
      };
    }
    appendChild(n) { if (n) this.children.push(n); return n; }
    querySelector() { return null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    addEventListener(k, fn) { (this.handlers[k] ||= []).push(fn); }
    set textContent(v) { this._textContent = String(v == null ? '' : v); this.children = []; }
    get textContent() { return this._textContent + this.children.map(c => c.textContent || '').join(''); }
    set innerHTML(v) { this._innerHTML = String(v == null ? '' : v); this.children = []; }
    get innerHTML() { return this._innerHTML; }
  }
  function h(sel, attrs, ...children) {
    const n = new Node();
    if (attrs && typeof attrs === 'object' && !attrs.nodeType && !Array.isArray(attrs)) {
      if (attrs.text != null) n.textContent = String(attrs.text);
      if (attrs.html != null) n.innerHTML = String(attrs.html);
      if (attrs.on) n.handlers = attrs.on;
      for (const [k, v] of Object.entries(attrs)) if (!['text', 'html', 'on'].includes(k)) n.attrs[k] = String(v);
      children.unshift();
    } else if (attrs != null) children.unshift(attrs);
    children.forEach(c => { if (typeof c === 'string') { const t = new Node(); t.textContent = c; n.appendChild(t); } else if (c) n.appendChild(c); });
    return n;
  }
  const el = { tut: new Node(), tabs: new Node(), cards: new Node(), strip: new Node(), bRes: new Node(), menu: new Node(), undo: new Node() };
  const state = { enclosures: [], animals: [], objects: [], path: new Uint8Array(100), terrain: new Uint8Array(100), tileEnc: new Uint16Array(100), guests: [], staff: [], stats: { guestsTotal: 0 }, research: { stats: { experiments: 0 }, jobs: [] } };
  const connected = new Set();
  const ctx = vm.createContext({
    console, setTimeout: fn => { fn(); return 1; }, clearTimeout() {},
    document: { getElementById: () => ({ classList: { contains: () => false } }), querySelector: () => null },
    Z: { N: 10, state, bus: { on() {} }, DATA: { terrain: [{ id: 'grass' }, { id: 'forest' }], scenery: [{ id: 'fern', w: 1, h: 1 }] },
      inb: (i, j) => i >= 0 && j >= 0 && i < 10 && j < 10,
      Sim: { objectReport: id => ({ connected: connected.has(id) }) },
      UI: { h, ic: () => '', el, narrow: () => false, toast() {}, confetti() {} } }
  });
  ctx.window = ctx;
  vm.runInContext(readScript('55-tutorial.js'), ctx, { filename: '55-tutorial.js' });
  ctx.Z.UI.Tutorial.init();
  return { Z: ctx.Z, state, connected, el };
}

test('tutorial payoff waits for a real dinosaur in its tracked viewable enclosure to be seen by a guest', () => {
  const { Z, state: s, connected, el } = tutorialHarness();
  const tut = Z.UI.Tutorial;
  const helpText = () => el.tut.children.map(n => n.textContent + n.innerHTML).join(' ');
  tut.restart();

  const exhibit = { id: 7, tiles: Array.from({ length: 10 }, (_, i) => i), animals: [], viewTiles: [] };
  s.enclosures.push(exhibit);
  tut.update(); // build milestone captures the new enclosure ID
  assert.match(helpText(), /Make a forest home/);

  for (let i = 0; i < 10; i++) s.terrain[i] = i < 4 ? 1 : 0;
  s.tileEnc[11] = 7; s.tileEnc[12] = 7;
  s.objects.push({ id: 11, kind: 'scenery', type: 'fern', i: 1, j: 1 }, { id: 12, kind: 'scenery', type: 'fern', i: 2, j: 1 });
  tut.update();
  assert.match(helpText(), /Hatch a Dryosaurus/);

  s.animals.push({ id: 20, species: 'dryosaurus', enc: 7 });
  tut.update();
  assert.match(helpText(), /Make the dinosaur viewable/);
  exhibit.viewTiles = [23];
  tut.update();
  assert.match(helpText(), /Connect toilets and a bin/);

  s.objects.push({ id: 29, kind: 'building', type: 'toilets', i: 4, j: 4 }, { id: 30, kind: 'building', type: 'toilets', i: 5, j: 4 },
    { id: 28, kind: 'scenery', type: 'bin', i: 7, j: 7 }, { id: 31, kind: 'scenery', type: 'bin', i: 2, j: 1 });
  connected.add(30); connected.add(31); s.path[13] = 1;
  tut.update();
  assert.match(helpText(), /See your first dinosaur visitors/);

  const unrelated = { id: 8, tiles: [], animals: [20], viewTiles: [44] };
  s.enclosures.push(unrelated);
  s.guests.push({ seenEnc: { 8: true } });
  tut.update();
  assert.match(helpText(), /See your first dinosaur visitors/, 'a sighting at an unrelated enclosure does not finish onboarding');
  s.guests[0].seenEnc[7] = true;
  tut.update();
  assert.match(helpText(), /First dinosaur visitors/);
  assert.match(helpText(), /guests have seen your first dinosaur/);
});
