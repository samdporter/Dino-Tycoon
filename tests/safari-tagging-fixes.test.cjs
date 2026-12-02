const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const THREE = require('../vendor/three.r128.min.js');
const { gameScripts, readScript, simulationScripts } = require('./game-scripts.cjs');

function game() {
  const ctx = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'),
  });
  for (const f of simulationScripts()) vm.runInContext(readScript(f), ctx, { filename: f });
  return ctx.Z;
}

function mkEl(tag) {
  const cls = new Set(), attrs = {}, listeners = {}, children = [];
  const style = { setProperty() {} };
  let _html = '', _text = '';
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    nodeType: 1,
    style,
    children,
    classList: {
      add: (...a) => a.forEach(c => cls.add(c)),
      remove: (...a) => a.forEach(c => cls.delete(c)),
      toggle: (c, f) => (f === undefined ? !cls.has(c) : f) ? (cls.add(c), true) : (cls.delete(c), false),
      contains: c => cls.has(c),
    },
    set className(v) { cls.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); },
    get className() { return Array.from(cls).join(' '); },
    set innerHTML(v) {
      _html = String(v || ''); children.length = 0;
      const stack = [node], re = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = re.exec(_html))) {
        if (m[4]) { stack[stack.length - 1].children.push({ nodeType: 3, textContent: m[4], children: [] }); continue; }
        if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
        const ch = mkEl(m[2]), rawAttr = m[3] || '', selfClose = /\/\s*$/.test(rawAttr);
        let am; const are = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
        while ((am = are.exec(rawAttr))) if (am[1] && am[1] !== '/') ch.setAttribute(am[1], am[2] || '');
        stack[stack.length - 1].appendChild(ch);
        if (!selfClose) stack.push(ch);
      }
    },
    get innerHTML() { return _html; },
    set textContent(v) { _text = String(v == null ? '' : v); _html = ''; children.length = 0; },
    get textContent() { return children.length ? children.map(c => c.textContent).join(' ') : (_text || _html.replace(/<[^>]+>/g, ' ')); },
    setAttribute(k, v) { if (k === 'id') node.id = String(v); if (k === 'class') node.className = v; else attrs[k] = String(v); },
    getAttribute(k) { return k === 'class' ? node.className : k === 'id' ? (node.id ?? attrs[k] ?? null) : (attrs[k] ?? null); },
    removeAttribute(k) { if (k === 'id') delete node.id; delete attrs[k]; },
    appendChild(c) { if (c) { c.parentNode = node; children.push(c); } return c; },
    insertBefore(c, ref) { if (!c) return c; c.parentNode = node; const idx = children.indexOf(ref); if (idx >= 0) children.splice(idx, 0, c); else children.push(c); return c; },
    removeChild(c) { const idx = children.indexOf(c); if (idx >= 0) children.splice(idx, 1); return c; },
    remove() { if (node.parentNode) node.parentNode.removeChild(node); },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    click() { (listeners.click || []).forEach(fn => fn({ stopPropagation() {}, preventDefault() {} })); },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const matchOne = (el, part) => {
        let s = part.trim(), m;
        const attrM = s.match(/\[([^\]=]+)="([^"]*)"\]/g) || [];
        for (const a of attrM) { const p = a.slice(1, -1).split('='); if (el.getAttribute(p[0]) !== p[1].replace(/^"|"$/g, '')) return false; s = s.replace(a, ''); }
        if ((m = s.match(/#([a-zA-Z0-9_-]+)/))) { if (el.getAttribute('id') !== m[1]) return false; s = s.replace(m[0], ''); }
        const clsM = s.match(/\.[a-zA-Z0-9_-]+/g) || [];
        for (const c of clsM) { if (!el.classList.contains(c.slice(1))) return false; s = s.replace(c, ''); }
        if (s && el.tagName.toLowerCase() !== s.toLowerCase()) return false;
        return true;
      };
      let scope = [node];
      for (const part of sel.trim().split(/\s+/)) {
        const next = [];
        const walk = (el) => { for (const ch of el.children) { if (ch.tagName) { if (matchOne(ch, part)) next.push(ch); walk(ch); } } };
        scope.forEach(walk); scope = next;
      }
      return scope;
    },
    focus() {}, blur() {}, scrollLeft: 0, scrollTop: 0, offsetWidth: 80, offsetHeight: 40, clientWidth: 300, clientHeight: 170,
    getContext() { return { fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {}, fill() {}, arc() {}, clearRect() {}, save() {}, restore() {}, translate() {}, scale() {}, fillText() {}, createLinearGradient() { return { addColorStop() {} }; } }; },
    getBoundingClientRect() { return { left: 0, top: 0, bottom: 40, right: 80, width: 80, height: 40 }; },
  };
  return node;
}

function uiGame() {
  const rootUi = mkEl('div'), body = mkEl('body'), head = mkEl('head'), worldEl = mkEl('div');
  rootUi.setAttribute('id', 'ui'); worldEl.setAttribute('id', 'world');
  const document = {
    head, body, createElement: mkEl,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t == null ? '' : t), children: [] }),
    getElementById: (id) => id === 'ui' ? rootUi : id === 'world' ? worldEl : null,
    querySelector: (s) => s === '#ui' ? rootUi : s === '#world' ? worldEl : rootUi.querySelector(s),
    querySelectorAll: (s) => rootUi.querySelectorAll(s),
    addEventListener() {},
  };
  const ctx = vm.createContext({
    console, document, innerWidth: 1280, innerHeight: 900,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    requestAnimationFrame() {}, cancelAnimationFrame() {},
    setTimeout() { return 1; }, clearTimeout() {}, setInterval() { return 1; }, clearInterval() {},
    window: null,
  });
  ctx.window = ctx;
  ctx.addEventListener = () => {};
  for (const f of simulationScripts()) vm.runInContext(readScript(f), ctx, { filename: f });
  const z = ctx.Z;
  z.World = { cam: { pitch: 0.9, dist: 40 }, setPreview() {}, highlightEnclosure() {}, thumb: () => null, focus() {} };
  z.RealmsWorld = { overlayOn: () => false, setOverlay() {}, showRange() {} };
  z.MoatsWorld = { overlayOn: () => false, setOverlay() {} };
  z.MonoWorld = { overlayOn: false, setOverlay() {} };
  z.SafariWorld = { overlayOn: false, setOverlay() {} };
  [
    '50-ui-dom.js', '50-ui.js', '51-input.js', '51-tools.js', '52-panels.js',
    '65-ui-moats.js', '66-ui-monorail.js', '67-ui-realms.js', '68-ui-power.js',
    '74-ui-safari.js', '75-ui-groups.js', '76-ui-mobile.js',
  ].forEach(f => vm.runInContext(readScript(f), ctx, { filename: f }));
  z.UI.init();
  return z;
}

function clearArea(z, i0, j0, i1, j1) {
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      z.Sim.bulldoze(i, j);
      z.state.terrain[i + j * z.N] = 0;
    }
  }
}

function fenceRect(z, i0, j0, i1, j1, type = 'reinforced') {
  for (let i = i0; i <= i1; i++) {
    if (!z.state.fenceX[i + j0 * z.N]) assert.equal(z.Sim.placeFence({ axis: 'x', i, j: j0 }, type).ok, true);
    if (!z.state.fenceX[i + (j1 + 1) * z.N]) assert.equal(z.Sim.placeFence({ axis: 'x', i, j: j1 + 1 }, type).ok, true);
  }
  for (let j = j0; j <= j1; j++) {
    if (!z.state.fenceZ[i0 + j * (z.N + 1)]) assert.equal(z.Sim.placeFence({ axis: 'z', i: i0, j }, type).ok, true);
    if (!z.state.fenceZ[(i1 + 1) + j * (z.N + 1)]) assert.equal(z.Sim.placeFence({ axis: 'z', i: i1 + 1, j }, type).ok, true);
  }
}

function setupPortalSafari(seed = 42) {
  const z = game();
  const sim = z.Sim;
  const safari = sim.safari;
  sim.newGame({ seed, map: 'fern_meadow', money: 200000 });
  z.state.unlocked.star = 5;
  z.state.elev.fill(0);
  z.DATA.safari.breakdownPerHour = 0;
  clearArea(z, 10, 12, 20, 29);

  const zoneTiles = [];
  for (let j = 20; j <= 27; j++) {
    for (let i = 11; i <= 18; i++) zoneTiles.push(i + j * z.N);
  }
  const zone = sim.realms.place('virtual', 'land', zoneTiles);
  assert.equal(zone.ok, true, zone.msg);
  assert.equal(sim.placeObject('substation', 16, 16, 0).ok, true);
  const portal = sim.placeObject('safari_portal', 13, 19, 0);
  assert.equal(portal.ok, true, portal.msg);
  assert.equal(sim.placePath(13, 13, 'paved').ok, true);
  const depot = sim.placeObject('safari_depot', 12, 14, 2);
  assert.equal(depot.ok, true, depot.msg);
  const tiles = Array.from({ length: 14 }, (_, k) => 13 + (13 + k) * z.N);
  const route = safari.buildRoute(depot.id, tiles);
  assert.equal(route.ok, true, route.msg);
  return { z, sim, safari, portal, depot, zone };
}

test('portal gate state survives unrelated Z.Safari.update() and unpowered portals block routeGo', () => {
  const { z, sim, safari, portal, depot } = setupPortalSafari(101);
  const order = safari.buyVehicle(depot.id);
  assert.equal(order.ok, true, order.msg);
  const truck = safari.vehicle(order.id);

  assert.equal(safari.depotInfo(depot.id).route.powered, true);
  const gkey = `p${portal.id}`;
  const gs = safari.gateState(gkey) || (() => {
    truck.st = 'run';
    for (let f = 0; f < 50 && !safari.gateState(gkey); f++) safari.step(0.1);
    return safari.gateState(gkey);
  })();
  assert.ok(gs);
  gs.owner = truck.id;
  gs.phase = 2;
  gs.out = 0.75;
  gs.manual = 1;

  // Unrelated edit triggers Z.Safari.update() -> scanPortals + scanGates
  assert.equal(sim.placePath(10, 12, 'paved').ok, true);
  const gsAfter = safari.gateState(gkey);
  assert.equal(gsAfter.owner, truck.id);
  assert.equal(gsAfter.phase, 2);
  assert.equal(gsAfter.out, 0.75);
  assert.equal(gsAfter.manual, 1);

  // When portal loses power and has no manual override, routeGo / depotInfo().route.powered is false
  gsAfter.manual = 0;
  gsAfter.owner = 0;
  gsAfter.phase = 0;
  gsAfter.out = 0;
  z.Power.cut('storm', 4);
  assert.equal(z.Power.objPowered(portal.id), false);
  assert.equal(safari.depotInfo(depot.id).route.powered, false);

  // Idle truck must not board or depart while portal is unpowered
  truck.st = 'idle';
  const g = z.Sim.spawnGuest ? z.Sim.spawnGuest() : null;
  if (g) {
    g.state = 'queue';
    z.monoCtx.RT().bq[depot.id] = { use: 0, q: [g.id] };
  }
  for (let f = 0; f < 40; f++) safari.step(0.1);
  assert.equal(truck.st, 'idle');
});

test('multi-vehicle dispatch updates rank dynamically, avoids double-boarding, and aborts stalled boarding', () => {
  const { z, safari, depot } = setupPortalSafari(102);
  const v1 = safari.vehicle(safari.buyVehicle(depot.id).id);
  const v2 = safari.vehicle(safari.buyVehicle(depot.id).id);

  // Seed guests into the depot queue during daytime park hours
  z.state.time = 0.45;
  const rt = z.monoCtx.RT();
  const q = [];
  for (let k = 0; k < 10; k++) {
    z.Sim.tick(0.05);
    const gid = 9000 + k;
    const guest = {
      id: gid, name: `G${k}`, x: 26, z: 26, y: 0, ti: 13 + 13 * z.N, ni: -1,
      state: 'queue', speed: 0, glide: 0, gt: 'bld', gid: depot.id, dk: `b${depot.id}`,
      money: 500, spent: 0, tol: 1.5, mood: 60, happiness: 70, energy: 80, fun: 40,
      stay: 100, seen: {}, sfd: {}, sfw: {},
    };
    z.state.guests.push(guest);
    rt.gById.set(gid, guest);
    q.push(gid);
  }
  rt.bq[depot.id] = { use: 0, q };

  // Step until v1 starts running, verify v1 & v2 never board simultaneously
  let v1Ran = false;
  let v2Boarded = false;
  for (let f = 0; f < 400; f++) {
    safari.step(0.1);
    assert.ok(!(v1.st === 'board' && v2.st === 'board'), 'two trucks must never board simultaneously');
    if (v1.st === 'run') v1Ran = true;
    if (v1Ran && v2.st === 'board') { v2Boarded = true; break; }
  }
  assert.equal(v1Ran, true, 'first truck should depart');
  assert.equal(v2Boarded, true, 'second idle truck should update rank and begin boarding');

  // Let v2 board at least one passenger, then cut power -> it must alight them and return to idle
  for (let f = 0; f < 5 && !safari.vehRt(v2.id).pax.length; f++) safari.step(0.1);
  assert.ok(safari.vehRt(v2.id).pax.length > 0);
  z.Power.cut('storm', 4);
  for (let f = 0; f < 300 && v2.st !== 'idle'; f++) safari.step(0.1);
  assert.equal(v2.st, 'idle');
  assert.equal(safari.vehRt(v2.id).pax.length, 0);
});

test('loop route validates closing edge, straight gate approaches, and wraps vehicle spacing across s=0', () => {
  const z = game();
  const sim = z.Sim;
  const safari = sim.safari;
  sim.newGame({ seed: 103, money: 200000 });
  z.state.unlocked.star = 3;
  z.state.elev.fill(0);
  z.DATA.safari.breakdownPerHour = 0;
  clearArea(z, 10, 12, 24, 29);

  fenceRect(z, 11, 18, 19, 25, 'reinforced');
  assert.equal(sim.placePath(13, 13, 'paved').ok, true);
  const depot = sim.placeObject('safari_depot', 12, 14, 2);
  assert.equal(depot.ok, true, depot.msg);

  // Loop path: down col 13 (j=16..22), across row 22 (i=13..17), up col 17 (j=22..16), back across row 16 (i=17..13)
  const loopTiles = [];
  for (let j = 16; j <= 22; j++) loopTiles.push(13 + j * z.N);
  for (let i = 14; i <= 17; i++) loopTiles.push(i + 22 * z.N);
  for (let j = 21; j >= 16; j--) loopTiles.push(17 + j * z.N);
  for (let i = 16; i >= 14; i--) loopTiles.push(i + 16 * z.N);
  // Closing edge is (14,16) -> (13,16), wait: let's put a gate on x13,18 and x17,18, and also test closing edge crossing!
  // Without gates at j=18: rejected
  assert.equal(sim.placeFence({ axis: 'x', i: 13, j: 18 }, 'safari_gate').ok, true);
  assert.equal(sim.placeFence({ axis: 'x', i: 17, j: 18 }, 'safari_gate').ok, true);
  const okLoop = safari.buildRoute(depot.id, loopTiles);
  assert.equal(okLoop.ok, true, okLoop.msg);
  assert.equal(okLoop.loop, true);

  // Test two trucks on the gated loop: truck B near end of loop must queue behind truck A at s=0..3
  const t1 = safari.vehicle(safari.buyVehicle(depot.id).id);
  const t2 = safari.vehicle(safari.buyVehicle(depot.id).id);
  const P = safari.route(t1.route);
  t1.st = 'run'; t1.s = 2.0; t1.v = 0;
  t2.st = 'run'; t2.s = P.len - 2.0; t2.v = 1.0;
  for (let f = 0; f < 20; f++) safari.step(0.1);
  assert.equal(t2.why, 'Queuing behind another vehicle');

  // Test closing-edge fence validation: move enclosure wall to col 14..17 so closing edge (14,14) -> (13,14) crosses fence!
  const z2 = game();
  z2.Sim.newGame({ seed: 104, money: 200000 });
  z2.state.unlocked.star = 3;
  z2.state.elev.fill(0);
  clearArea(z2, 10, 10, 24, 29);
  fenceRect(z2, 14, 14, 19, 22, 'reinforced');
  assert.equal(z2.Sim.placePath(13, 11, 'paved').ok, true);
  const dep2 = z2.Sim.placeObject('safari_depot', 12, 12, 2);
  assert.equal(dep2.ok, true, dep2.msg);
  // Entry edge (13,19)->(14,19) has safari_gate; closing edge (14,14)->(13,14) has solid fence!
  assert.equal(z2.Sim.placeFence({ axis: 'z', i: 14, j: 19 }, 'safari_gate').ok, true);
  const badClose = [];
  for (let j = 14; j <= 19; j++) badClose.push(13 + j * z2.N);
  for (let i = 14; i <= 17; i++) badClose.push(i + 19 * z2.N);
  for (let j = 18; j >= 14; j--) badClose.push(17 + j * z2.N);
  for (let i = 16; i >= 14; i--) badClose.push(i + 14 * z2.N);
  // Closing edge is (14,14) -> (13,14) which crosses solid fence z14,14
  const resBad = z2.Sim.safari.planRoute(dep2.id, badClose);
  assert.equal(resBad.ok, false);
  assert.match(resBad.msg, /fence/i);

  // Replace closing edge fence with safari_gate, but keep a corner turn right after (13,14) -> (13,15) -> must require 2 straight tiles!
  assert.equal(z2.Sim.placeFence({ axis: 'z', i: 14, j: 14 }, 'safari_gate').ok, true);
  const resBent = z2.Sim.safari.planRoute(dep2.id, badClose);
  assert.equal(resBent.ok, false);
  assert.match(resBent.msg, /straight/i);

  // Extend straight along row 14 to i=12 before turning down col 12 -> 2 straight tiles on both sides of closing edge!
  const goodClose = [13 + 14 * z2.N, 12 + 14 * z2.N];
  for (let j = 15; j <= 19; j++) goodClose.push(12 + j * z2.N);
  for (let i = 13; i <= 17; i++) goodClose.push(i + 19 * z2.N);
  for (let j = 18; j >= 14; j--) goodClose.push(17 + j * z2.N);
  for (let i = 16; i >= 14; i--) goodClose.push(i + 14 * z2.N);
  const resGood = z2.Sim.safari.planRoute(dep2.id, goodClose);
  assert.equal(resGood.ok, true, resGood.msg);
  assert.equal(resGood.loop, true);
});

test('gate between two enclosures opens near-side door first, broken truck releases distant gate, portal releases at sB', () => {
  const z = game();
  const sim = z.Sim;
  const safari = sim.safari;
  sim.newGame({ seed: 105, money: 200000 });
  z.state.unlocked.star = 3;
  z.state.elev.fill(0);
  z.DATA.safari.breakdownPerHour = 0;
  clearArea(z, 9, 10, 22, 32);

  // Two adjacent fenced enclosures: A at rows 16..22 (7 tiles), B at rows 23..29 (7 tiles), sharing fence x at j=23
  fenceRect(z, 11, 16, 16, 22, 'reinforced');
  fenceRect(z, 11, 23, 16, 29, 'reinforced');
  const g1Res = sim.placeFence({ axis: 'x', i: 13, j: 16 }, 'safari_gate');
  assert.equal(g1Res.ok, true, g1Res.msg);
  const g2Res = sim.placeFence({ axis: 'x', i: 13, j: 23 }, 'safari_gate');
  assert.equal(g2Res.ok, true, g2Res.msg);
  assert.equal(sim.placePath(13, 11, 'paved').ok, true);
  const depot = sim.placeObject('safari_depot', 12, 12, 2);
  assert.equal(depot.ok, true, depot.msg);
  const tiles = Array.from({ length: 16 }, (_, k) => 13 + (14 + k) * z.N);
  const route = safari.buildRoute(depot.id, tiles);
  assert.equal(route.ok, true, route.msg);

  const P = safari.route(safari.routeOfDepot(depot.id).id);
  const sharedCrossings = P.gates.filter(g => g.key === 'x13,23');
  assert.equal(sharedCrossings.length, 2);
  const sharedGate = safari.gates().find(g => g.key === 'x13,23');
  // Outgoing goes tA -> tB (into sharedGate.outside -> inside? whichever side is tB)
  // First crossing is outgoing (row 22 -> 23), second is return (row 23 -> 22): they MUST have opposite `ent`!
  assert.notEqual(sharedCrossings[0].ent, sharedCrossings[1].ent);
  const outExpectedEnt = (13 + 23 * z.N) === sharedGate.inside;
  assert.equal(sharedCrossings[0].ent, outExpectedEnt);

  // Broken vehicle well before an airlock releases ownership
  const truck = safari.vehicle(safari.buyVehicle(depot.id).id);
  const g1 = P.gates[1]; // at row 23 (far from s=1.0)
  const gs1 = safari.gateState(g1.key);
  gs1.owner = truck.id;
  gs1.crossing = g1.sg;
  gs1.phase = 2;
  gs1.out = 1;
  truck.st = 'broken';
  truck.brk = 10;
  truck.s = 1.0; // far before g1.sA
  safari.step(0.1);
  assert.equal(gs1.phase, 6);

  // Portal stays claimed until v.s >= g.sB and picks nearest portal
  const zp = setupPortalSafari(106);
  const farPortal = zp.sim.placeObject('safari_portal', 15, 19, 0);
  assert.equal(farPortal.ok, true, farPortal.msg);
  const pRoute = zp.safari.route(zp.safari.depotInfo(zp.depot.id).route.id);
  assert.equal(pRoute.gates[0].key, `p${zp.portal.id}`);
  const pTruck = zp.safari.vehicle(zp.safari.buyVehicle(zp.depot.id).id);
  pTruck.st = 'run';
  const pg = pRoute.gates[0];
  pTruck.s = pg.sg + 1.85; // past sg+1.8, still < sB (sg+2.0)
  zp.safari.step(0.05);
  const pgs = zp.safari.gateState(pg.key);
  pgs.owner = pTruck.id; pgs.crossing = pg.sg; pgs.phase = 2; pgs.out = 1;
  zp.safari.step(0.05);
  assert.notEqual(pgs.phase, 6, 'portal must not release before sB');
});

test('non-building scenery is allowed on land safari routes and sea pushAside/shoo handle marine animals', () => {
  const z = game();
  const sim = z.Sim;
  const safari = sim.safari;
  sim.newGame({ seed: 107, map: 'fern_meadow', money: 200000 });
  z.state.unlocked.star = 3;
  z.state.elev.fill(0);
  clearArea(z, 10, 12, 20, 29);

  fenceRect(z, 11, 18, 17, 26, 'reinforced');
  assert.equal(sim.placeFence({ axis: 'x', i: 13, j: 18 }, 'safari_gate').ok, true);
  assert.equal(sim.placePath(13, 13, 'paved').ok, true);
  const depot = sim.placeObject('safari_depot', 12, 14, 2);
  assert.equal(depot.ok, true, depot.msg);
  // Place scenery bush directly on route tile (13, 21)
  assert.equal(sim.placeObject('bush', 13, 21, 0).ok, true);
  const tiles = Array.from({ length: 10 }, (_, k) => 13 + (16 + k) * z.N);
  const route = safari.buildRoute(depot.id, tiles);
  assert.equal(route.ok, true, route.msg);

  // Sea safari: place sea pen + harbour + boat + marine animal without needsWater
  const zSea = game();
  zSea.Sim.newGame({ seed: 108, map: 'fern_meadow', money: 300000 });
  zSea.state.unlocked.star = 4;
  // Find a contiguous block of sea water and a shore tile
  const seaMask = zSea.Sim.seaMask();
  const N = zSea.N;
  let shoreI = -1, shoreJ = -1;
  outer: for (let j = 6; j < N - 14; j++) {
    for (let i = 6; i < N - 14; i++) {
      let ok = true;
      for (let dj = 0; dj < 3; dj++) for (let di = 0; di < 3; di++) {
        if (seaMask[(i + di) + (j + dj) * N] || zSea.state.terrain[(i + di) + (j + dj) * N] === 3) ok = false;
      }
      for (let dj = 3; dj <= 11; dj++) for (let di = -1; di <= 5; di++) {
        if (!seaMask[(i + di) + (j + dj) * N]) ok = false;
      }
      if (ok) { shoreI = i; shoreJ = j; break outer; }
    }
  }
  if (shoreI >= 0) {
    clearArea(zSea, shoreI - 1, shoreJ - 1, shoreI + 4, shoreJ + 2);
    for (let dj = 0; dj <= 2; dj++) for (let di = 0; di <= 3; di++) zSea.state.elev[(shoreI + di) + (shoreJ + dj) * N] = 0;
    assert.equal(zSea.Sim.placePath(shoreI + 1, shoreJ, 'paved').ok, true);
    const harb = zSea.Sim.placeObject('safari_harbour', shoreI, shoreJ + 1, 0);
    assert.equal(harb.ok, true, harb.msg);
    const penTiles = [];
    for (let dj = 4; dj <= 9; dj++) for (let di = 0; di <= 4; di++) penTiles.push((shoreI + di) + (shoreJ + dj) * N);
    // Fence sea pen with sea_net and safari_boat_gate
    for (let di = 0; di <= 4; di++) {
      assert.equal(zSea.Sim.placeFence({ axis: 'x', i: shoreI + di, j: shoreJ + 4 }, di === 1 ? 'safari_boat_gate' : 'sea_net').ok, true);
      assert.equal(zSea.Sim.placeFence({ axis: 'x', i: shoreI + di, j: shoreJ + 10 }, 'sea_net').ok, true);
    }
    for (let dj = 4; dj <= 9; dj++) {
      assert.equal(zSea.Sim.placeFence({ axis: 'z', i: shoreI, j: shoreJ + dj }, 'sea_net').ok, true);
      assert.equal(zSea.Sim.placeFence({ axis: 'z', i: shoreI + 5, j: shoreJ + dj }, 'sea_net').ok, true);
    }
    const seaTiles = Array.from({ length: 7 }, (_, k) => (shoreI + 1) + (shoreJ + 3 + k) * N);
    const sRoute = zSea.Sim.safari.buildRoute(harb.id, seaTiles);
    assert.equal(sRoute.ok, true, sRoute.msg);
    const boat = zSea.Sim.safari.vehicle(zSea.Sim.safari.buyVehicle(harb.id).id);
    const P = zSea.Sim.safari.route(sRoute.id);
    const encId = zSea.state.tileEnc[(shoreI + 1) + (shoreJ + 5) * N];
    const seaSp = Object.values(zSea.SP).find(s => s.realm === 'sea' && !s.needsWater);
    assert.ok(seaSp && encId);
    const pt = zSea.Sim.safari.sample(P.id, 7.0);
    const ples = zSea.Sim.spawnAnimal(seaSp.id, Math.floor(pt.x / zSea.TILE), Math.floor(pt.z / zSea.TILE));
    ples.x = pt.x; ples.z = pt.z; ples.enc = encId;
    const xBefore = ples.x, zBefore = ples.z;
    boat.st = 'run'; boat.s = 2.5;
    for (let f = 0; f < 160; f++) zSea.Sim.safari.step(0.1);
    assert.ok(ples.x !== xBefore || ples.z !== zBefore, 'sea animal should be pushed aside or shooed');
    assert.notEqual(ples.state, 'walk');
  }
});

test('realms R.refresh handles 0% coverage, tower tie-breaking, shared capacity, vdown, and landBolt fence checks', () => {
  const z = game();
  const sim = z.Sim;
  sim.newGame({ seed: 109, money: 500000 });
  z.state.unlocked.star = 5;
  z.state.elev.fill(0);
  clearArea(z, 8, 8, 34, 34);

  // Place two virtual land zones far from a tower at (30, 30)
  const z1Tiles = [];
  for (let j = 10; j <= 13; j++) for (let i = 10; i <= 13; i++) z1Tiles.push(i + j * z.N);
  const z2Tiles = [];
  for (let j = 15; j <= 18; j++) for (let i = 10; i <= 13; i++) z2Tiles.push(i + j * z.N);
  const r1 = sim.realms.place('virtual', 'land', z1Tiles);
  const r2 = sim.realms.place('virtual', 'land', z2Tiles);
  assert.equal(r1.ok && r2.ok, true);

  // Far tower (0% coverage) must NOT match
  const farTw = sim.placeObject('tagging_tower', 30, 30, 0);
  assert.equal(farTw.ok, true, farTw.msg);
  sim.realms.refresh();
  const zi1 = sim.realms.zoneInfo(r1.id);
  assert.equal(zi1.tower, 0);
  assert.equal(zi1.cover, 0);
  assert.equal(zi1.reasons[0], 'No tagging tower in range');
  const enc1 = z.state.enclosures.find(e => e.id === r1.id);
  assert.equal(enc1.vdown, true);

  // Place diesel_gen + substation so both near towers are powered
  const genRes = sim.placeObject('diesel_gen', 20, 11, 0);
  const genRes2 = sim.placeObject('diesel_gen', 22, 11, 0);
  assert.equal(genRes.ok && genRes2.ok, true, genRes.msg || genRes2.msg);
  assert.equal(sim.placeObject('substation', 20, 14, 0).ok, true);
  const tw1 = sim.placeObject('tagging_tower', 14, 14, 0);
  const tw2 = sim.placeObject('tagging_tower', 16, 14, 0);
  assert.equal(tw1.ok && tw2.ok, true);
  const enc2 = z.state.enclosures.find(e => e.id === r2.id);
  for (let k = 0; k < 5; k++) {
    const a1 = sim.spawnAnimal('dryosaurus', 11, 11);
    const a2 = sim.spawnAnimal('dryosaurus', 11, 16);
    a1.tag = 1; a2.tag = 1;
  }
  sim.realms.refresh();
  // z1 (5 animals) picks tw1 (closer, 5/6), z2 (5 animals) prefers tw2 (has remaining capacity >= 5) over tw1 (only 1 slot left)!
  assert.equal(sim.realms.zoneInfo(r1.id).tower, tw1.id);
  assert.equal(sim.realms.zoneInfo(r2.id).tower, tw2.id);
  assert.equal(sim.realms.zoneInfo(r1.id).ok, true);
  assert.equal(sim.realms.zoneInfo(r2.id).ok, true);
  assert.equal(enc1.vdown, false);
  assert.equal(enc2.vdown, false);

  // Now bulldoze tw2 so both zones share tw1 (5 + 5 = 10 > 6): BOTH zones must immediately report !ok and used === 10
  sim.bulldoze(16, 14);
  sim.realms.refresh();
  assert.equal(sim.realms.zoneInfo(r1.id).used, 10);
  assert.equal(sim.realms.zoneInfo(r2.id).used, 10);
  assert.equal(sim.realms.zoneInfo(r1.id).ok, false);
  assert.equal(sim.realms.zoneInfo(r2.id).ok, false);
  assert.equal(enc1.vdown, true);
  assert.equal(enc2.vdown, true);

  // Powered-over-unpowered tie-break: place unpowered tower closer (14,14 after bulldoze? tw1 is already at 14,14) and power off tw1 via Power?
  // Wait: if we place a 2nd tower at (16, 14) and demolish generator, test with powered generator near tw2 only by putting tw1 outside substation!
  sim.bulldoze(14, 14);
  sim.bulldoze(30, 30);
  sim.bulldoze(20, 14);
  assert.equal(sim.placeObject('substation', 26, 14, 0).ok, true);
  // Substation at (26,14) (centre 27,15) radius 11: reaches (16,14) (centre 17,15, dist=10 <= 11), does NOT reach (14,14) (centre 15,15, dist=12 > 11)!
  const unpowCloser = sim.placeObject('tagging_tower', 14, 14, 0);
  const powFarther = sim.placeObject('tagging_tower', 16, 14, 0);
  assert.equal(unpowCloser.ok, true, unpowCloser.msg);
  assert.equal(powFarther.ok, true, powFarther.msg);
  assert.equal(z.Power.objPowered(unpowCloser.id), false);
  assert.equal(z.Power.objPowered(powFarther.id), true);
  sim.realms.refresh();
  assert.equal(sim.realms.zoneInfo(r1.id).tower, powFarther.id);

  // landBolt must not walk through a solid fence
  assert.equal(sim.placeFence({ axis: 'x', i: 11, j: 10 }, 'reinforced').ok, true);
  const bolter = z.state.animals.find(a => a.enc === r1.id);
  bolter.bolt = 1;
  bolter.x = 11.5 * z.TILE;
  bolter.z = 10.1 * z.TILE;
  bolter.tx = 11.5 * z.TILE;
  bolter.tz = 8.0 * z.TILE;
  for (let f = 0; f < 40; f++) {
    sim.realms.move(bolter, 0.1, enc1, z.monoCtx.RT().encx[enc1.id], z.monoCtx.SP()[bolter.species]);
  }
  assert.ok(bolter.z >= 10 * z.TILE, `bolter at z=${bolter.z} must not cross fence at j=10 (${10 * z.TILE})`);
});

test('UI fixes: sky zones over sea, loop drawing, gate line mode, depot selection, portal overlay/boom, and rangeObj reset', () => {
  const z = uiGame();
  z.Sim.newGame({ seed: 110, map: 'fern_meadow', difficulty: 'easy', money: 500000 });
  z.state.unlocked.star = 5;

  // 1. Sky zone (za) can be painted over sea water
  const seaMask = z.Sim.seaMask();
  let seaT = -1;
  for (let t = 0; t < z.N * z.N; t++) {
    const i = t % z.N, j = (t - i) / z.N;
    if (seaMask[t] && z.Sim.inMap(i, j)) { seaT = t; break; }
  }
  assert.ok(seaT >= 0);
  const si = seaT % z.N, sj = (seaT - si) / z.N;
  z.UI.openCat('tagging', true);
  z.UI.el.cards.querySelector('.card[data-id="za"]').click();
  const zaPlan = z.UI.Tools.PLAN.rarea({ a: { i: si, j: sj }, b: { i: si, j: sj }, pts: [{ i: si, j: sj }] });
  assert.equal(zaPlan.ok, true, zaPlan.msg);
  z.UI.Tools.cancel();

  // 2. Safari gate card sets UI.tool.mode = 'line' (reflected in toolstrip)
  z.UI.openCat('safari', true);
  z.UI.el.cards.querySelector('.card[data-id="safari_gate"]').click();
  assert.equal(z.UI.tool.mode, 'line');
  assert.match(z.UI.el.strip.textContent, /Drag along a line of panels/);
  z.UI.Tools.cancel();

  // 3. Draw route from second depot sets UI.tool.depot to that depot & loop dragging preserves closed loop
  z.state.elev.fill(0);
  clearArea(z, 10, 12, 24, 29);
  fenceRect(z, 11, 18, 19, 25, 'reinforced');
  assert.equal(z.Sim.placeFence({ axis: 'x', i: 13, j: 18 }, 'safari_gate').ok, true);
  assert.equal(z.Sim.placeFence({ axis: 'x', i: 17, j: 18 }, 'safari_gate').ok, true);
  assert.equal(z.Sim.placePath(13, 13, 'paved').ok, true);
  assert.equal(z.Sim.placePath(20, 13, 'paved').ok, true);
  const d1 = z.Sim.placeObject('safari_depot', 12, 14, 2);
  const d2 = z.Sim.placeObject('safari_depot', 19, 14, 2);
  assert.equal(d1.ok && d2.ok, true);
  z.UI.Panel.open('object', d2.id);
  const drawBtn = Array.from(z.UI.el.panel.querySelectorAll('button')).find(b => b.textContent.includes('Build / Extend route') || b.textContent.includes('Draw route'));
  assert.ok(drawBtn);
  drawBtn.click();
  assert.equal(z.UI.tool.kind, 'sfroute');
  assert.equal(z.UI.tool.depot, d2.id);
  z.UI.Tools.cancel();

  // Switch back to d1 and drag a closed loop back to out[0]
  z.UI.Tools.start({ kind: 'sfroute', id: 'route', name: 'Draw route', depot: d1.id, sfMode: 'loop' });
  z.UI.tool.depot = d1.id;
  z.UI.tool.sfMode = 'loop';
  const pts = [];
  for (let j = 16; j <= 22; j++) pts.push({ i: 13, j });
  for (let i = 14; i <= 17; i++) pts.push({ i, j: 22 });
  for (let j = 21; j >= 16; j--) pts.push({ i: 17, j });
  for (let i = 16; i >= 13; i--) pts.push({ i, j: 16 }); // ends back on out[0] = (13, 16)
  const loopPlan = z.UI.Tools.PLAN.sfroute({ a: pts[0], b: pts[pts.length - 1], pts });
  assert.equal(loopPlan.ok, true, loopPlan.msg);
  assert.equal(loopPlan.spec.plan.loop, true);
  assert.equal(loopPlan.spec.plan.mergedTiles.length, 20);
  assert.match(loopPlan.label, /Round Trip|loop/);
  z.UI.Tools.cancel();
});

test('3D SafariWorld portal boom sits across roadway and RealmsWorld clears rangeObj on reset', () => {
  const fakeCanvas = () => {
    const baseCtx = {
      fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
      shadowColor: '', shadowBlur: 0, shadowOffsetY: 0,
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      measureText: s => ({ width: String(s || '').length * 8 }),
    };
    const ctx2d = new Proxy(baseCtx, { get: (t, p) => (p in t ? t[p] : () => {}) });
    return { width: 256, height: 64, style: {}, addEventListener() {}, getContext: () => ctx2d };
  };
  const fs = require('node:fs');
  const ctx = vm.createContext({
    console, performance: { now: () => Date.now() },
    setTimeout() { return 1; }, clearTimeout() {}, requestAnimationFrame() {},
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    document: {
      head: { appendChild() {} },
      body: { appendChild() {} },
      createElement: tag => tag === 'canvas' ? fakeCanvas() : { style: {}, appendChild() {}, setAttribute() {} },
      createElementNS: (_ns, tag) => tag === 'canvas' ? fakeCanvas() : { style: {}, appendChild() {}, setAttribute() {} },
      addEventListener() {},
    },
    window: null,
  });
  ctx.window = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'vendor', 'three.r128.min.js'), 'utf8'), ctx, { filename: 'three.r128.min.js' });
  ctx.THREE.WebGLRenderer = function () {
    return {
      domElement: fakeCanvas(),
      capabilities: { getMaxAnisotropy: () => 1 },
      shadowMap: {},
      setSize() {}, setPixelRatio() {}, setClearColor() {}, render() {}, dispose() {},
    };
  };
  for (const f of simulationScripts()) vm.runInContext(readScript(f), ctx, { filename: f });
  for (const f of Array.from(gameScripts().keys()).filter(k => /^(3\d|4[0467])/.test(k) || k === 'world-renderer.js')) {
    vm.runInContext(readScript(f), ctx, { filename: f });
  }
  const z = ctx.Z;
  z.World.init({ appendChild() {}, clientWidth: 800, clientHeight: 600 });
  z.Sim.newGame({ seed: 111, map: 'fern_meadow', money: 200000 });
  z.state.unlocked.star = 5;
  z.state.elev.fill(0);
  z.bus.emit('terrain');
  clearArea(z, 10, 12, 20, 29);

  // Place portal and run World frame
  const portal = z.Sim.placeObject('safari_portal', 13, 19, 0);
  assert.equal(portal.ok, true);
  z.SafariWorld.setOverlay(true);
  z.World.frame(0.016);

  // Verify portal boom orientation at rot=0: arm must extend along world X (across roadway), not world Z
  const scene = z.World.scene();
  const boomMeshes = [];
  scene.traverse(obj => {
    if (obj.isMesh && obj.geometry && obj.rotation && obj.scale.x === 1 && obj.scale.y === 1 && obj.scale.z === 0.85) {
      boomMeshes.push(obj);
    }
  });
  assert.equal(boomMeshes.length, 1);
  const boom = boomMeshes[0];
  boom.updateMatrixWorld(true);
  const tip = new ctx.THREE.Vector3(0, 0, 3.4).applyMatrix4(boom.matrixWorld);
  const base = new ctx.THREE.Vector3(0, 0, 0).applyMatrix4(boom.matrixWorld);
  assert.ok(Math.abs(tip.x - base.x) > 2.5, 'boom should span across roadway in X');
  assert.ok(Math.abs(tip.z - base.z) < 0.1, 'boom should not run along roadway in Z');

  // RealmsWorld showRange cleared on reset (even while tower remains in state.objects)
  const tw = z.Sim.placeObject('tagging_tower', 11, 14, 0);
  assert.equal(tw.ok, true);
  z.RealmsWorld.showRange(tw.id);
  z.RealmsWorld.preRender(0.016);
  const realmsRoot = scene.getObjectByName('realms');
  const childrenWithRing = realmsRoot.children.length;
  assert.ok(childrenWithRing >= 2);
  z.bus.emit('reset');
  z.RealmsWorld.preRender(0.016);
  assert.equal(realmsRoot.children.length, childrenWithRing - 1);
});
