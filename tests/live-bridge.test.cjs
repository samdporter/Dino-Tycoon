const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function makeElement(tag, id) {
  const attrs = {};
  const listeners = {};
  const classes = new Set();
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    id: id || '',
    hidden: false,
    children: [],
    style: {
      setProperty() {}
    },
    classList: {
      add(...xs) { xs.forEach(x => classes.add(x)); },
      remove(...xs) { xs.forEach(x => classes.delete(x)); },
      toggle(x, force) {
        if (force === undefined) {
          if (classes.has(x)) { classes.delete(x); return false; }
          classes.add(x); return true;
        }
        if (force) classes.add(x); else classes.delete(x);
        return !!force;
      },
      contains(x) { return classes.has(x); }
    },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(x => classes.add(x));
    },
    get className() { return [...classes].join(' '); },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] ?? null; },
    appendChild(c) { if (c) { c.parentNode = el; el.children.push(c); } return c; },
    removeChild(c) { el.children = el.children.filter(x => x !== c); return c; },
    remove() { if (el.parentNode) el.parentNode.removeChild(el); },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatchEvent(ev) { (listeners[ev.type] || []).forEach(fn => fn(ev)); },
    click() { (listeners.click || []).forEach(fn => fn({ type: 'click', preventDefault() {}, stopPropagation() {} })); },
    querySelector(sel) {
      if (sel.startsWith('#')) {
        const sid = sel.slice(1);
        if (el.id === sid) return el;
      }
      if (sel.startsWith('.')) {
        const sc = sel.slice(1).split('.');
        if (sc.every(c => classes.has(c))) return el;
      }
      for (const ch of el.children) {
        if (ch && typeof ch.querySelector === 'function') {
          const hit = ch.querySelector(sel);
          if (hit) return hit;
        }
      }
      return null;
    },
    querySelectorAll() { return []; },
    textContent: '',
    innerHTML: ''
  };
  return el;
}

function loadLiveBridgeHarness() {
  const html = fs.readFileSync(path.join(root, 'live.html'), 'utf8');
  const scriptFiles = [...html.matchAll(/<script defer src="(src\/[^"]+)"/g)]
    .map(([, file]) => file)
    .filter(file =>
      /^(00|10|19|2\d\w?)-/.test(path.basename(file)) ||
      file.endsWith('-config.js') ||
      file.endsWith('/industry-data.js') ||
      file.endsWith('/main-lifecycle.js') ||
      file.endsWith('/live-bridge.js')
    );

  const byId = new Map();
  const rootEl = makeElement('div', 'live-game-root');
  rootEl.hidden = true;
  const worldEl = makeElement('div', 'world');
  const uiEl = makeElement('div', 'ui');
  const hudEl = makeElement('div', 'hud');
  const r2El = makeElement('div', '');
  r2El.className = 'hud-row r2';
  const speedEl = makeElement('div', 'speed');
  speedEl.className = 'pill';
  const undoEl = makeElement('button', 'undoBtn');
  const tutEl = makeElement('div', 'tut');
  r2El.appendChild(speedEl);
  hudEl.appendChild(r2El);
  uiEl.appendChild(hudEl);
  rootEl.appendChild(worldEl);
  rootEl.appendChild(uiEl);

  for (const x of [rootEl, worldEl, uiEl, hudEl, speedEl, undoEl, tutEl]) byId.set(x.id, x);

  const bodyEl = makeElement('body', '');
  const document = {
    hidden: false,
    body: bodyEl,
    head: makeElement('head', ''),
    getElementById(id) {
      if (byId.has(id)) return byId.get(id);
      return rootEl.querySelector('#' + id);
    },
    createElement(tag) { return makeElement(tag, ''); },
    createTextNode(t) { return { nodeType: 3, textContent: String(t) }; },
    querySelector() { return null; },
    addEventListener() {}
  };

  const toasts = [];
  const windowListeners = {};
  let worldInitCalls = 0;
  let worldResizeCalls = 0;
  let worldFrameCalls = 0;
  let followTarget = null;
  let openPanelSel = null;
  let activeTool = null;
  let activeCat = null;
  let svState = { on: false, x: 0, z: 0, yaw: 0 };
  let modalTab = null;
  let rafCb = null;
  let monoEndCalls = 0;
  let safariEndCalls = 0;
  let coasterEndCalls = 0;

  const context = vm.createContext({
    console,
    document,
    performance: { now: () => 1000 },
    requestAnimationFrame: cb => { rafCb = cb; return 1; },
    cancelAnimationFrame: () => { rafCb = null; },
    setTimeout,
    clearTimeout,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  vm.runInContext('var window = globalThis;', context);
  context.window.innerWidth = 1280;
  context.window.innerHeight = 800;
  context.window.addEventListener = (ev, fn, cap) => {
    (windowListeners[ev] = windowListeners[ev] || []).push({ fn, cap: !!cap });
  };
  context.window.dispatchEvent = ev => {
    (windowListeners[ev.type] || []).forEach(entry => entry.fn(ev));
  };

  for (const file of scriptFiles) {
    if (file === 'src/live/live-bridge.js') {
      // Install lightweight World, Ride, News & UI mocks before live-bridge loads
      context.Z.World = {
        cam: { target: { x: 0, z: 0 }, dist: 50, yaw: 0.2, pitch: 0.8 },
        init() { worldInitCalls++; },
        resize() { worldResizeCalls++; },
        frame() { worldFrameCalls++; },
        snapCamera() {},
        isFollowing() { return followTarget; },
        follow(k, id) { followTarget = k ? { kind: k, id } : null; },
        isStreetView() { return svState.on; },
        svInfo() { return { ...svState }; },
        setStreetView(on, x, z, yaw) {
          svState = on ? { on: true, x: x ?? 10, z: z ?? 10, yaw: yaw ?? 0 } : { on: false, x: 0, z: 0, yaw: 0 };
        },
        pickGround(x, y) { return { i: 12, j: 14, edge: { axis: 'x', i: 12, j: 14 }, x, y }; }
      };
      context.Z.MonoWorld = { endRide() { monoEndCalls++; } };
      context.Z.SafariWorld = { endRide() { safariEndCalls++; } };
      context.Z.CoasterWorld = { isRiding() { return true; }, endRide() { coasterEndCalls++; } };
      context.Z.News = context.Z.News || {};
      context.Z.News.respond = (id, choice) => ({ ok: true, id, choice });
      context.Z.UI = {
        el: { hud: hudEl, speed: speedEl, undo: undoEl, tut: tutEl },
        extraCats: [],
        GROUPS: [
          { id: 'g_sci', name: 'Science', icon: 'flask', cats: ['sci', 'power'] },
          { id: 'g_bull', name: 'Bulldoze', icon: 'trash', cats: ['bull'] }
        ],
        Tutorial: { startIfNew() {}, restart() {}, active() { return true; }, wantsUndo() { return true; }, update() {} },
        Tools: {
          start(t) { activeTool = Object.assign({}, t); context.Z.UI.tool = activeTool; },
          cancel() { activeTool = null; context.Z.UI.tool = null; },
          refresh() {}
        },
        Panel: {
          isOpen() { return !!openPanelSel; },
          open(kind, id) { openPanelSel = { kind, id }; context.Z.UI.sel = openPanelSel; },
          hide() { openPanelSel = null; context.Z.UI.sel = null; }
        },
        Screens: { currentTab() { return modalTab; } },
        init() {},
        update() {},
        setSpeed() {},
        openCat(id) { activeCat = id; context.Z.UI.cat = id; },
        byId(arr, id) { return arr.find(x => x.id === id) || null; },
        narrow() { return false; },
        toast(msg, kind) { toasts.push({ msg, kind }); },
        snd() {},
        modalOpen() { return !!modalTab; },
        openModal(tab) { modalTab = tab || 'ov'; },
        closeModal() { modalTab = null; }
      };
      context.Z.bus.on('reset', () => {
        activeTool = null;
        context.Z.UI.tool = null;
        openPanelSel = null;
        context.Z.UI.sel = null;
        followTarget = null;
        svState = { on: false, x: 0, z: 0, yaw: 0 };
        modalTab = null;
      });
    }
    const code = fs.readFileSync(path.join(root, file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  }

  return {
    Z: context.Z,
    window: context.window,
    document,
    byId,
    toasts,
    getStateCounts: () => ({ worldInitCalls, worldResizeCalls, worldFrameCalls, monoEndCalls, safariEndCalls, coasterEndCalls }),
    getFollow: () => followTarget,
    getPanel: () => openPanelSel,
    getTool: () => activeTool,
    getSv: () => svState,
    getModalTab: () => modalTab,
    stepFrame: now => { if (rafCb) rafCb(now); }
  };
}

test('LiveBridge initializes shim, Industry category, HUD controls, and enter/leave lifecycle', () => {
  const h = loadLiveBridgeHarness();
  const { Z, document, byId } = h;
  let returned = 0;

  Z.LiveBridge.init({
    sendCommand: async () => ({ result: { ok: true } }),
    onReturnToHQ: () => { returned++; }
  });

  assert.equal(Z.LIVE_MODE, true);
  assert.equal(typeof Z.Main.save, 'function');
  assert.equal(typeof Z.Main.pref, 'function');
  assert.equal(Z.UI.Tutorial.active(), false);
  assert.equal(Z.UI.Tutorial.wantsUndo(), false);

  const indCat = Z.UI.extraCats.find(c => c.id === 'industry');
  assert.ok(indCat, 'Industry category registered in UI.extraCats');
  const indItems = indCat.items();
  assert.deepEqual(JSON.parse(JSON.stringify(indItems.map(i => i.id))), [
    'live_freight_depot', 'live_cold_store', 'live_livestock_terminal', 'live_trade_office'
  ]);
  assert.ok(Z.UI.GROUPS.some(g => g.id === 'g_industry' && g.cats.includes('industry')));

  Z.Sim.newGame({ seed: 42 });
  const cp = JSON.parse(Z.Sim.save());
  Z.LiveBridge.applySnapshot(cp, { ticks: 400 });

  assert.equal(Z.LiveBridge.isInPark(), false);
  Z.LiveBridge.enterPark();
  assert.equal(Z.LiveBridge.isInPark(), true);
  assert.equal(document.body.classList.contains('in-park'), true);
  assert.equal(byId.get('live-game-root').hidden, false);
  assert.equal(Z.UI.titleOpen, false);
  assert.equal(Z.Main.playing, true);
  assert.ok(document.getElementById('live-hq-btn'));
  assert.ok(byId.get('speed').classList.contains('live-speed'));

  // Speed locked to 1x
  Z.UI.setSpeed(4);
  assert.equal(Z.state.speed, 1);

  Z.LiveBridge.setHQBadge(3);
  const badge = document.getElementById('live-hq-badge');
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '3');

  const pacing = Z.LiveBridge.getPacing();
  assert.equal(pacing.live, true);
  assert.equal(pacing.speed, 1);
  assert.equal(pacing.ticks, 400);

  document.getElementById('live-hq-btn').click();
  assert.equal(returned, 1);
  assert.equal(Z.LiveBridge.isInPark(), false);
  assert.equal(document.body.classList.contains('in-park'), false);
  assert.equal(byId.get('live-game-root').hidden, true);
  assert.equal(Z.UI.titleOpen, true);
});

test('LiveBridge Command Interceptor batches strokes, skips dry runs, and rolls back on rejection', async () => {
  const h = loadLiveBridgeHarness();
  const { Z, toasts } = h;
  const sent = [];
  let rejectNext = false;

  Z.LiveBridge.init({
    sendCommand: async action => {
      sent.push(action);
      if (rejectNext) {
        return { result: { ok: false, reason: 'Server rejected placement' } };
      }
      return { result: { ok: true }, ownPark: JSON.parse(Z.Sim.save()), ticks: 100 };
    },
    onReturnToHQ: () => {}
  });

  Z.Sim.newGame({ seed: 77 });
  const initialCp = JSON.parse(Z.Sim.save());
  Z.LiveBridge.applySnapshot(initialCp, { ticks: 20 });
  Z.LiveBridge.enterPark();

  const m = Z.state.map;
  const ci = Math.floor((m.i0 + m.i1) / 2);
  const cj = Math.floor((m.j0 + m.j1) / 2);

  // Dry run must NOT be sent
  const dryRes = Z.Sim.placePath(ci, cj, 'paved', { dry: true });
  assert.equal(dryRes.ok, true);
  assert.equal(sent.length, 0);

  // Stroke with 3 path tiles -> single batch command
  Z.Sim.beginStroke('path');
  Z.Sim.placePath(ci, cj, 'paved');
  Z.Sim.placePath(ci + 1, cj, 'paved');
  Z.Sim.placePath(ci + 2, cj, 'paved');
  Z.Sim.endStroke();

  await new Promise(r => setTimeout(r, 20));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'batch');
  assert.equal(sent[0].actions.length, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0].actions[0])), { type: 'placePath', i: ci, j: cj, path: 'paved' });

  // Huge stroke (> 200 actions) splits into chunks <= 200
  Z.Sim.beginStroke('huge');
  let added = 0;
  for (let tj = m.j0; tj <= m.j1 && added < 205; tj++) {
    for (let ti = m.i0; ti <= m.i1 && added < 205; ti++) {
      const r = Z.Sim.paintTerrain(ti, tj, 'sand', 0);
      if (r && r.ok) added++;
    }
  }
  Z.Sim.endStroke();
  assert.equal(added, 205);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(sent.length, 3);
  assert.equal(sent[1].type, 'batch');
  assert.equal(sent[1].actions.length, 200);
  assert.equal(sent[2].type, 'batch');
  assert.equal(sent[2].actions.length, 5);

  // Rejection triggers rollback to lastServerCheckpoint and toast
  const moneyBeforeReject = Z.state.money;
  rejectNext = true;
  Z.Sim.placeObject('bench', ci, cj + 1, 0);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(Z.state.money, moneyBeforeReject);
  assert.ok(toasts.some(t => t.kind === 'bad' && t.msg.includes('Server rejected placement')));
});

test('LiveBridge applySnapshot preserves camera, active tool, and open inspect panel', () => {
  const h = loadLiveBridgeHarness();
  const { Z } = h;

  Z.LiveBridge.init({
    sendCommand: async () => ({ result: { ok: true } }),
    onReturnToHQ: () => {}
  });

  Z.Sim.newGame({ seed: 99 });
  const cp = JSON.parse(Z.Sim.save());
  Z.LiveBridge.applySnapshot(cp, { ticks: 10 });
  Z.LiveBridge.enterPark();

  // Move camera, open category + tool
  Z.World.cam.target.x = 44;
  Z.World.cam.target.z = 55;
  Z.World.cam.dist = 33;
  Z.World.cam.yaw = 1.25;
  Z.UI.openCat('paths');
  Z.UI.Tools.start({ kind: 'path', id: 'paved', name: 'Paved' });
  Z.UI.tool.rot = 2;

  // Poll arrives while tool & custom camera active
  Z.LiveBridge.applySnapshot(cp, { ticks: 220 });
  assert.equal(Z.World.cam.target.x, 44);
  assert.equal(Z.World.cam.target.z, 55);
  assert.equal(Z.World.cam.dist, 33);
  assert.equal(Z.World.cam.yaw, 1.25);
  assert.equal(Z.UI.cat, 'paths');
  assert.ok(Z.UI.tool);
  assert.equal(Z.UI.tool.id, 'paved');
  assert.equal(Z.UI.tool.rot, 2);

  // Cancel tool and open inspect panel -> preserved across poll
  Z.UI.Tools.cancel();
  Z.UI.Panel.open('enclosure', 999);
  Z.LiveBridge.applySnapshot(cp, { ticks: 420 });
  assert.deepEqual(JSON.parse(JSON.stringify(h.getPanel())), { kind: 'enclosure', id: 999 });
});

test('LiveBridge wraps subsystem mutations, industry buildings, and coalesces sliders', async () => {
  const h = loadLiveBridgeHarness();
  const { Z } = h;
  const sent = [];

  Z.LiveBridge.init({
    sendCommand: async action => {
      sent.push(action);
      return { result: { ok: true }, ownPark: JSON.parse(Z.Sim.save()), ticks: 50 };
    },
    onReturnToHQ: () => {}
  });

  Z.Sim.newGame({ seed: 101 });
  Z.state.money = 500000;
  const cp = JSON.parse(Z.Sim.save());
  Z.LiveBridge.applySnapshot(cp, { ticks: 10 });
  Z.LiveBridge.enterPark();

  const m = Z.state.map;
  const ci = Math.floor((m.i0 + m.i1) / 2);
  const cj = Math.floor((m.j0 + m.j1) / 2);

  // Place live industrial building
  const rInd = Z.Sim.placeObject('live_trade_office', ci, cj, 1);
  assert.equal(rInd.ok, true);

  // Research & power & open state
  Z.Sim.setOpen(true);
  Z.Power.setBackupCover('research', true);
  Z.Sim.research.setFocus('dryosaurus');

  // Slider coalescing: rapid ticket price changes coalesce into latest value
  Z.Sim.setTicketPrice(25);
  Z.Sim.setTicketPrice(35);
  Z.Sim.setTicketPrice(45);

  await new Promise(r => setTimeout(r, 180));
  const types = sent.map(a => a.type);
  assert.ok(types.includes('placeObject'));
  assert.ok(types.includes('setOpen'));
  assert.ok(types.includes('powerSetBackupCover'));
  assert.ok(types.includes('researchFocus'));
  const ticketCmds = sent.filter(a => a.type === 'setTicketPrice');
  assert.equal(ticketCmds.length, 1);
  assert.equal(ticketCmds[0].price, 45);
});

test('LiveBridge ticks locally at 60fps without sending commands and clears ride-alongs & pointerActive on leavePark', () => {
  const h = loadLiveBridgeHarness();
  const { Z, window, document, byId } = h;
  const sent = [];

  Z.LiveBridge.init({
    sendCommand: async action => {
      sent.push(action);
      return { result: { ok: true } };
    },
    onReturnToHQ: () => {}
  });

  Z.Sim.newGame({ seed: 55 });
  const cp = JSON.parse(Z.Sim.save());
  Z.LiveBridge.applySnapshot(cp, { ticks: 10 });
  Z.LiveBridge.enterPark();

  const timeBefore = Z.state.time;
  h.stepFrame(1016.7);
  h.stepFrame(1033.4);
  assert.ok(Z.state.time > timeBefore, 'Expected local Z.Sim.tick() to advance simulation time smoothly');
  assert.equal(sent.length, 0, 'Local tick must never emit player commands');
  assert.equal(h.getStateCounts().worldFrameCalls, 2);

  // Pointerdown on world latches pointerActive; window pointerup clears it
  const worldEl = byId.get('world');
  worldEl.dispatchEvent({ type: 'pointerdown', pointerId: 7, button: 0, clientX: 10, clientY: 10 });
  assert.equal(Z.LiveBridge.hasPendingCommands(), true);
  window.dispatchEvent({ type: 'pointerup', pointerId: 7, button: 0, clientX: 11, clientY: 11, target: document.body });
  assert.equal(Z.LiveBridge.hasPendingCommands(), false);

  // If pointer remains active and user leaves park, leavePark() clears pointerActive and ends all ride-alongs
  worldEl.dispatchEvent({ type: 'pointerdown', pointerId: 8, button: 0, clientX: 20, clientY: 20 });
  assert.equal(Z.LiveBridge.hasPendingCommands(), true);
  Z.LiveBridge.leavePark();
  assert.equal(Z.LiveBridge.hasPendingCommands(), false);
  const counts = h.getStateCounts();
  assert.equal(counts.monoEndCalls, 1);
  assert.equal(counts.safariEndCalls, 1);
  assert.equal(counts.coasterEndCalls, 1);
});

test('LiveBridge reconcileSnapshot patches in place without reset, rejects stale snapshots, and preserves SV/modal/tool on structural reload', () => {
  const h = loadLiveBridgeHarness();
  const { Z } = h;

  Z.LiveBridge.init({
    sendCommand: async () => ({ result: { ok: true } }),
    onReturnToHQ: () => {}
  });

  Z.Sim.newGame({ seed: 111 });
  const cp = JSON.parse(Z.Sim.save());
  Z.LiveBridge.applySnapshot(cp, { ticks: 100 });
  Z.LiveBridge.enterPark();

  let resetCount = 0;
  Z.bus.on('reset', () => { resetCount++; });

  // Open modal + custom tool state
  Z.UI.openCat('paths');
  Z.UI.Tools.start({ kind: 'path', id: 'paved', name: 'Paved', extraProp: 'keep-me', rot: 3 });
  Z.UI.openModal('fin');

  // Routine poll with updated scalar/economy/research fields patches in place WITHOUT emitting 'reset'
  const pollCp = JSON.parse(Z.Sim.save());
  pollCp.s.money = 98765;
  pollCp.s.ticketPrice = 22;
  pollCp.s.open = false;
  pollCp.s.finance.today.tickets = 10;
  pollCp.s.finance.history = [{ tickets: 6 }];
  pollCp.s.stats.guestsTotal = 2;
  pollCp.s.liveCommodities = { lab_reagents: 4 };
  pollCp.s.research.funding = 1500;
  pollCp.s.goals = { open_park: true };

  const applied = Z.LiveBridge.reconcileSnapshot(pollCp, { ticks: 200 }, { source: 'poll', commandEpoch: Z.LiveBridge.getCommandEpoch() });
  assert.equal(applied, true);
  assert.equal(resetCount, 0, 'Routine reconcile must NOT emit reset');
  assert.equal(Z.state.money, 98765);
  assert.equal(Z.state.ticketPrice, 22);
  assert.equal(Z.state.open, false);
  Z.state.finance.today.tickets = 99;
  Z.state.stats.guestsTotal = 9;
  const progress = Z.LiveBridge.getParkOpeningProgress();
  assert.equal(progress.open, false);
  assert.equal(progress.tickets, 16);
  assert.equal(progress.guests, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(Z.state.liveCommodities)), { lab_reagents: 4 });
  assert.equal(Z.state.research.funding, 1500);
  assert.equal(h.getModalTab(), 'fin');
  assert.equal(Z.UI.tool.extraProp, 'keep-me');

  // Stale tick (< lastTicks) is rejected
  const staleCp = JSON.parse(Z.Sim.save());
  staleCp.s.money = 111;
  assert.equal(Z.LiveBridge.reconcileSnapshot(staleCp, { ticks: 150 }, { source: 'poll' }), false);
  assert.equal(Z.state.money, 98765);

  // Stale commandEpoch is rejected
  assert.equal(Z.LiveBridge.reconcileSnapshot(staleCp, { ticks: 250 }, { source: 'poll', commandEpoch: Z.LiveBridge.getCommandEpoch() - 1 }), false);
  assert.equal(Z.state.money, 98765);
  assert.equal(Z.LiveBridge.getParkOpeningProgress().tickets, 16, 'stale and optimistic totals never become confirmed');

  // Structural mismatch (e.g. external egg arrived from trade) triggers Z.Sim.load while preserving modal and full UI.tool
  const extCp = JSON.parse(Z.Sim.save());
  extCp.s.research.eggs.push({ id: 999, species: 'dryosaurus', t: 10, total: 10, i: 10, j: 10 });
  const extApplied = Z.LiveBridge.reconcileSnapshot(extCp, { ticks: 300 }, { source: 'poll' });
  assert.equal(extApplied, true);
  assert.equal(resetCount, 1, 'Structural mismatch triggers Z.Sim.load reset');
  assert.equal(Z.state.research.eggs.length, 1);
  assert.equal(h.getModalTab(), 'fin');
  assert.equal(Z.UI.tool.extraProp, 'keep-me');

  // Structural mismatch also preserves Street View when active
  Z.UI.closeModal();
  Z.UI.Tools.cancel();
  Z.World.setStreetView(true, 32, 44, 1.1);
  const extCp2 = JSON.parse(Z.Sim.save());
  extCp2.s.research.eggs.push({ id: 1000, species: 'dryosaurus', t: 10, total: 10, i: 10, j: 10 });
  assert.equal(Z.LiveBridge.reconcileSnapshot(extCp2, { ticks: 350 }, { source: 'poll' }), true);
  assert.equal(resetCount, 2);
  assert.equal(h.getSv().on, true);
  assert.equal(h.getSv().x, 32);
  assert.equal(h.getSv().z, 44);
});

test('LiveBridge wraps newsRespond, renameAnimal, researchSplice guide, null optional args, and handles partial batch / ownPark rollback', async () => {
  const h = loadLiveBridgeHarness();
  const { Z, toasts } = h;
  const sent = [];
  let nextResponse = null;

  Z.LiveBridge.init({
    sendCommand: async action => {
      sent.push(action);
      if (nextResponse) {
        const r = nextResponse;
        nextResponse = null;
        return r;
      }
      return { result: { ok: true }, ownPark: JSON.parse(Z.Sim.save()), ticks: 20 + sent.length };
    },
    onReturnToHQ: () => {}
  });

  Z.Sim.newGame({ seed: 202 });
  Z.state.money = 500000;
  Z.state.liveIdentity = 'test-park';
  Z.state.liveCommodities = { lab_reagents: 3 };
  Z.state.research.genomes.dryosaurus = 95;
  Z.state.research.genomes.triceratops = 95;
  Z.state.research.equipment.lab_bench = 2;
  const m = Z.state.map;
  const ci = Math.floor((m.i0 + m.i1) / 2);
  const cj = Math.floor((m.j0 + m.j1) / 2);
  // Clear a flat patch for path + research_lab
  for (let dj = -4; dj <= 4; dj++) {
    for (let di = -4; di <= 4; di++) {
      const ti = ci + di, tj = cj + dj;
      Z.state.terrain[ti + tj * Z.N] = 0;
      Z.state.elev[ti + tj * (Z.N + 1)] = 0;
      Z.state.elev[(ti + 1) + tj * (Z.N + 1)] = 0;
      Z.state.elev[ti + (tj + 1) * (Z.N + 1)] = 0;
      Z.state.elev[(ti + 1) + (tj + 1) * (Z.N + 1)] = 0;
    }
  }
  Z.state.objects = Z.state.objects.filter(o => Math.abs(o.i - ci) > 4 || Math.abs(o.j - cj) > 4);
  Z.Sim.load(Z.Sim.save());
  assert.equal(Z.Sim.placePath(ci, cj, 'paved').ok, true);
  assert.equal(Z.Sim.placePath(ci + 1, cj, 'paved').ok, true);
  assert.equal(Z.Sim.placeObject('research_lab', ci, cj - 3, 0).ok, true);
  for (let sk = 0; sk < 3; sk++) {
    Z.state.staff.push({ id: Z.state.nextId++, type: 'scientist', name: 'Dr Sci ' + sk, skill: 3, wage: 120, xp: 0, x: ci * 2, z: cj * 2, ti: ci + cj * Z.N, state: 'idle' });
  }
  const smp = Z.state.research.samples[0];
  Z.Sim.takeLoan(5000);
  const loanId = Z.state.loans[0].id;
  const animal = Z.Sim.spawnAnimal('dryosaurus', ci + 2, cj + 2);

  const cp = JSON.parse(Z.Sim.save());
  Z.LiveBridge.applySnapshot(cp, { ticks: 10 });
  Z.LiveBridge.enterPark();
  sent.length = 0;

  // Null optional args must not serialize null fields
  assert.equal(Z.Sim.repayLoan(null, { loanId }).ok, true);
  assert.equal(Z.News.respond(12, 'apology').ok, true);
  assert.equal(Z.Sim.renameAnimal(animal.id, 'Spike').ok, true);
  const extRes = Z.Sim.research.startExtraction(smp.id, null, { useReagent: true });
  assert.equal(extRes.ok, true, extRes.msg);
  const splRes = Z.Sim.research.startSplice('dryosaurus', 'docile', null, { guide: 0.75 });
  assert.equal(splRes.ok, true, splRes.msg);
  const hybRes = Z.Sim.research.startHybrid('dryosaurus', 'triceratops', null, { guide: 0.6 });
  assert.equal(hybRes.ok, true, hybRes.msg);

  await new Promise(r => setTimeout(r, 30));

  const repayCmd = sent.find(a => a.type === 'repayLoan');
  assert.ok(repayCmd);
  assert.equal('amount' in repayCmd, false);
  assert.equal(repayCmd.loanId, loanId);

  const newsCmd = sent.find(a => a.type === 'newsRespond');
  assert.deepEqual(JSON.parse(JSON.stringify(newsCmd)), { type: 'newsRespond', storyId: 12, optionId: 'apology' });

  const renameCmd = sent.find(a => a.type === 'renameAnimal');
  assert.deepEqual(JSON.parse(JSON.stringify(renameCmd)), { type: 'renameAnimal', animalId: animal.id, name: 'Spike' });

  const extCmd = sent.find(a => a.type === 'researchExtract');
  assert.equal('staffId' in extCmd, false);
  assert.equal(extCmd.useReagent, true);

  const spliceCmd = sent.find(a => a.type === 'researchSplice');
  assert.equal('staffId' in spliceCmd, false);
  assert.equal(spliceCmd.guide, 0.75);

  const hybCmd = sent.find(a => a.type === 'researchHybrid');
  assert.equal('staffId' in hybCmd, false);
  assert.equal(hybCmd.guide, 0.6);

  // Partial batch failure emits warning toast
  nextResponse = {
    result: { ok: true, applied: 1, failed: 1, results: [{ ok: true }, { ok: false, reason: 'Blocked' }] },
    ownPark: JSON.parse(Z.Sim.save()),
    ticks: 90
  };
  Z.Sim.beginStroke('partial');
  Z.Sim.placePath(ci + 1, cj, 'paved');
  Z.Sim.placePath(ci + 2, cj, 'paved');
  Z.Sim.endStroke();
  await new Promise(r => setTimeout(r, 30));
  assert.ok(toasts.some(t => t.kind === 'bad' && /Partial action failure/i.test(t.msg)));

  // Rejection with server ownPark rolls back to response.ownPark
  const serverRecovery = JSON.parse(Z.Sim.save());
  serverRecovery.s.money = 123456;
  nextResponse = {
    result: { ok: false, reason: 'Insufficient funds on server' },
    ownPark: serverRecovery,
    ticks: 95
  };
  Z.Sim.setOpen(false);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(Z.state.money, 123456);
  assert.ok(toasts.some(t => t.kind === 'bad' && t.msg.includes('Insufficient funds on server')));
});
