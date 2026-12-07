const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function makeThreeMock() {
  let disposedGeos = 0;
  let disposedMats = 0;

  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
  }

  class Object3D {
    constructor() {
      this.children = [];
      this.parent = null;
      this.position = new Vec3();
      this.rotation = new Vec3();
      this.scale = new Vec3(1, 1, 1);
      this.visible = true;
      this.userData = {};
      this.name = '';
    }
    add(c) {
      if (!c) return;
      if (c.parent) c.parent.remove(c);
      c.parent = this;
      this.children.push(c);
    }
    remove(c) {
      const idx = this.children.indexOf(c);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        c.parent = null;
      }
    }
    traverse(fn) {
      fn(this);
      for (const c of this.children.slice()) {
        if (c && typeof c.traverse === 'function') c.traverse(fn);
      }
    }
  }

  class Group extends Object3D {}
  class Scene extends Object3D {}
  class Mesh extends Object3D {
    constructor(geometry, material) {
      super();
      this.geometry = geometry;
      this.material = material;
    }
  }

  class Geo {
    constructor() { this.userData = {}; }
    rotateX() { return this; }
    rotateZ() { return this; }
    dispose() { disposedGeos++; }
  }

  class Mat {
    constructor(opts = {}) {
      this.color = {
        hex: opts.color || 0xffffff,
        setHex(h) { this.hex = h; }
      };
      this.opacity = opts.opacity != null ? opts.opacity : 1;
      this.transparent = !!opts.transparent;
      this.userData = {};
    }
    dispose() { disposedMats++; }
  }

  return {
    THREE: {
      DoubleSide: 2,
      Group,
      Scene,
      Mesh,
      CylinderGeometry: Geo,
      BoxGeometry: Geo,
      IcosahedronGeometry: Geo,
      RingGeometry: Geo,
      ConeGeometry: Geo,
      MeshBasicMaterial: Mat,
      MeshLambertMaterial: Mat
    },
    counts: () => ({ disposedGeos, disposedMats })
  };
}

function loadLiveFx({ withThree = false, inPark = true } = {}) {
  const code = fs.readFileSync(path.join(root, 'src/live/live-fx.js'), 'utf8');
  const texts = [];
  const monies = [];
  const sounds = [];
  let confettiCalls = 0;
  let parkOpen = inPark;

  const mock3 = withThree ? makeThreeMock() : null;
  const scene = mock3 ? new mock3.THREE.Scene() : null;

  const Z = {
    N: 56,
    TILE: 2,
    World: {
      groundY: () => 0.5,
      scene: () => scene,
      spawnText: (text, x, z, color) => texts.push({ text, x, z, color }),
      spawnMoney: (delta, x, z) => monies.push({ delta, x, z }),
      _G: { inited: parkOpen }
    },
    UI: {
      snd: (name, arg) => sounds.push({ name, arg }),
      confetti: () => { confettiCalls++; }
    },
    LiveBridge: {
      isInPark: () => parkOpen
    }
  };

  const sandbox = {
    window: { Z },
    Z,
    Math,
    Number,
    Object,
    Array,
    String,
    isFinite
  };
  if (mock3) sandbox.window.THREE = mock3.THREE;

  vm.runInNewContext(code, sandbox, { filename: 'src/live/live-fx.js' });

  return {
    Z,
    LiveFX: Z.LiveFX,
    scene,
    texts,
    monies,
    sounds,
    confettiCount: () => confettiCalls,
    setInPark: (v) => { parkOpen = !!v; Z.World._G.inited = !!v; },
    threeCounts: mock3 ? mock3.counts : () => ({ disposedGeos: 0, disposedMats: 0 })
  };
}

test('Z.LiveFX queues while out of park (max 5) and flushes staggered by 0.6s', () => {
  const env = loadLiveFx({ withThree: false, inPark: false });
  const { LiveFX } = env;

  assert.equal(LiveFX.trigger('unknownKind'), false);
  assert.equal(LiveFX.pendingCount(), 0);

  for (let i = 1; i <= 7; i++) {
    assert.equal(LiveFX.trigger('freightDepart', { label: 'TRUCK ' + i }), true);
  }
  // Capped at 5; oldest 2 dropped
  assert.equal(LiveFX.pendingCount(), 5);
  assert.equal(LiveFX.activeCount(), 0);
  assert.deepEqual(
    [...LiveFX.getPending().map(x => x.payload.label)],
    ['TRUCK 3', 'TRUCK 4', 'TRUCK 5', 'TRUCK 6', 'TRUCK 7']
  );

  env.setInPark(true);
  const flushed = LiveFX.flushPending();
  assert.equal(flushed, 5);
  assert.equal(LiveFX.pendingCount(), 0);
  assert.equal(LiveFX.activeCount(), 5);

  const active = LiveFX.getActive();
  assert.deepEqual([...active.map(a => Number(a.delay.toFixed(2)))], [0, 0.6, 1.2, 1.8, 2.4]);
  // First item started immediately, others wait
  assert.equal(env.texts.length, 1);
  assert.equal(env.texts[0].text, 'TRUCK 3');

  // Advance 0.65s: second item starts
  for (let i = 0; i < 7; i++) LiveFX.frame(0.1);
  assert.equal(env.texts.length, 2);
  assert.equal(env.texts[1].text, 'TRUCK 4');

  // Advance until all 5 complete (2.4s max delay + 5.0s duration = 7.4s)
  for (let i = 0; i < 90; i++) LiveFX.frame(0.1);
  assert.equal(LiveFX.activeCount(), 0);
});

test('Z.LiveFX triggers all 7 FX categories cleanly with Three.js scene and disposes on completion', () => {
  const env = loadLiveFx({ withThree: true, inPark: true });
  const { LiveFX, scene } = env;

  const triggers = [
    ['freightDepart', { label: 'OUTBOUND' }],
    ['freightArrive', { label: 'INBOUND', value: 450 }],
    ['expeditionDepart', { site: 'hell_creek' }],
    ['dinoTransport', { direction: 'arrive', species: 'triceratops', i: 20, j: 25 }],
    ['dinoTransport', { direction: 'depart', animalId: 7 }],
    ['crateDrop', { i: 15, j: 18, label: 'AMBER CRATE' }],
    ['sabotage', { i: 22, j: 22 }],
    ['spyCaught', { i: 24, j: 24 }],
    ['celebration', { text: 'FIVE STARS!' }]
  ];

  for (const [kind, payload] of triggers) {
    assert.equal(LiveFX.trigger(kind, payload), true);
  }
  assert.equal(LiveFX.activeCount(), triggers.length);
  assert.equal(scene.children.length, 1);
  const fxGrp = scene.children[0];
  assert.equal(fxGrp.name, 'live-fx-group');
  assert.ok(fxGrp.children.length >= triggers.length);

  // Mid-animation check: vehicles moved, crate dropped, celebration fired confetti
  for (let i = 0; i < 35; i++) LiveFX.frame(0.1);
  assert.ok(env.confettiCount() >= 1);
  assert.ok(env.texts.some(t => t.text === 'SPY CAUGHT!'));
  assert.ok(env.texts.some(t => t.text === 'FIVE STARS!'));
  assert.ok(env.texts.some(t => t.text === 'SABOTAGE!'));
  assert.ok(env.texts.some(t => t.text === 'AMBER CRATE'));
  assert.ok(env.monies.some(m => m.delta === 450));
  assert.ok(env.sounds.some(s => s.name === 'alarm'));
  assert.ok(env.sounds.some(s => s.name === 'fanfare'));
  assert.ok(env.sounds.some(s => s.name === 'call' && s.arg === 'triceratops'));

  // Run to completion (longest is freightArrive at 6.4s)
  for (let i = 0; i < 40; i++) LiveFX.frame(0.1);
  assert.equal(LiveFX.activeCount(), 0);
  assert.ok(env.threeCounts().disposedMats > 0);

  LiveFX.clear();
  assert.equal(scene.children.length, 0);
  assert.ok(env.threeCounts().disposedGeos > 0);
});

test('40-world.js exposes spawnMoney, spawnEmote, spawnText and calls Z.LiveFX.frame', () => {
  const worldSrc = fs.readFileSync(path.join(root, 'src/dino/40-world.js'), 'utf8');
  assert.match(worldSrc, /if \(Z\.LiveFX && Z\.LiveFX\.frame\) Z\.LiveFX\.frame\(dtReal\);/);
  assert.match(worldSrc, /World\.spawnMoney\s*=\s*spawnMoney;/);
  assert.match(worldSrc, /World\.spawnEmote\s*=\s*spawnEmote;/);
  assert.match(worldSrc, /World\.spawnText\s*=\s*spawnText;/);
});

test('live.html loads live-fx.js before live-bridge.js and LiveBridge flushes/triggers FX', () => {
  const html = fs.readFileSync(path.join(root, 'live.html'), 'utf8');
  const fxPos = html.indexOf('src/live/live-fx.js');
  const bridgePos = html.indexOf('src/live/live-bridge.js');
  assert.ok(fxPos > 0 && bridgePos > fxPos, 'live-fx.js must be loaded right before live-bridge.js');

  const bridgeSrc = fs.readFileSync(path.join(root, 'src/live/live-bridge.js'), 'utf8');
  assert.match(bridgeSrc, /Z\.LiveFX\.flushPending\(\)/);
  assert.match(bridgeSrc, /triggerFx\s*:\s*triggerFx/);
});

test('LiveBridge.triggerFx queues FX in HQ with dispatch toast and flushes on enterPark', () => {
  const fxCode = fs.readFileSync(path.join(root, 'src/live/live-fx.js'), 'utf8');
  const bridgeCode = fs.readFileSync(path.join(root, 'src/live/live-bridge.js'), 'utf8');
  const toasts = [];
  const Z = { N: 56, TILE: 2 };
  const docEl = { hidden: false, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, appendChild() {}, querySelector() { return null; }, addEventListener() {} };
  const sandbox = {
    window: {
      Z,
      addEventListener() {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {}
    },
    Z,
    document: {
      hidden: false,
      body: { classList: { add() {}, remove() {}, contains() { return false; } } },
      getElementById: () => docEl,
      createElement: () => docEl,
      createTextNode: (t) => ({ textContent: t }),
      querySelector: () => null,
      addEventListener() {}
    },
    performance: { now: () => 0 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    Math, Number, Object, Array, String, isFinite, Promise, console, setTimeout, clearTimeout
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(fxCode, sandbox, { filename: 'src/live/live-fx.js' });
  vm.runInNewContext(bridgeCode, sandbox, { filename: 'src/live/live-bridge.js' });

  Z.LiveBridge.init({
    onToast: (msg, isErr) => toasts.push({ msg, isErr })
  });

  // In HQ (!inPark): triggerFx queues FX and emits crisp HQ toast
  assert.equal(Z.LiveBridge.isInPark(), false);
  assert.equal(Z.LiveBridge.triggerFx('freightDepart'), true);
  assert.equal(Z.LiveBridge.triggerActionFx({ type: 'researchExpedition', site: 'hell_creek' }), true);
  assert.equal(Z.LiveFX.pendingCount(), 2);
  assert.equal(Z.LiveFX.activeCount(), 0);
  assert.ok(toasts.some(t => /Cargo truck departing/i.test(t.msg) && /Enter My Park/i.test(t.msg)));
  assert.ok(toasts.some(t => /Expedition jeep departing/i.test(t.msg) && /Enter My Park/i.test(t.msg)));

  // Entering park flushes pending queue into active staggered FX
  Z.LiveBridge.enterPark();
  assert.equal(Z.LiveBridge.isInPark(), true);
  assert.equal(Z.LiveFX.pendingCount(), 0);
  assert.equal(Z.LiveFX.activeCount(), 2);

  // Reset clears FX cleanly
  Z.LiveBridge.reset();
  assert.equal(Z.LiveFX.activeCount(), 0);
  assert.equal(Z.LiveFX.pendingCount(), 0);
});
