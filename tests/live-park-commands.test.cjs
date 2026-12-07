const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');

function loadWithResources({ money = 500000, star = 4, seed = 17, flatArena = false } = {}) {
  const base = createPark({ seed });
  const cp = JSON.parse(base.checkpoint());
  cp.s.money = money;
  if (cp.s.unlocked) cp.s.unlocked.star = star;
  if (flatArena) {
    const N = cp.s.N || 56;
    const elev = unpackArray(cp.s.elev);
    const terrain = unpackArray(cp.s.terrain);
    const path = unpackArray(cp.s.path);
    const tileObj = unpackArray(cp.s.tileObj);
    const ditch = unpackArray(cp.s.ditch);
    const m = cp.s.map || { i0: 4, j0: 4, i1: N - 5, j1: N - 5 };
    const i0 = m.i0 + 2, j0 = m.j0 + 2, i1 = m.i0 + 22, j1 = m.j0 + 22;
    cp.s.objects = (cp.s.objects || []).filter(o => {
      if (o.kind === 'scenery' && o.i >= i0 && o.i <= i1 && o.j >= j0 && o.j <= j1) {
        tileObj[o.i + o.j * N] = 0;
        return false;
      }
      return true;
    });
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const t = i + j * N;
        if (!path[t] && !tileObj[t] && !ditch[t]) terrain[t] = 0;
        elev[i + j * (N + 1)] = 0;
        elev[(i + 1) + j * (N + 1)] = 0;
        elev[i + (j + 1) * (N + 1)] = 0;
        elev[(i + 1) + (j + 1) * (N + 1)] = 0;
      }
    }
    const pack = arr => {
      const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      const out = [];
      let k = 0;
      while (k < bytes.length) {
        const v = bytes[k];
        let run = 1;
        while (k + run < bytes.length && bytes[k + run] === v && run < 255) run++;
        out.push(run, v);
        k += run;
      }
      const t = arr instanceof Int32Array ? 'i32' : arr instanceof Int16Array ? 'i16' : arr instanceof Int8Array ? 'i8' : 'u8';
      return { __t: t, n: arr.length, d: Buffer.from(out).toString('base64') };
    };
    cp.s.elev = ArrayBuffer.isView(elev) ? pack(elev) : elev;
    cp.s.terrain = pack(terrain);
    cp.s.tileObj = pack(tileObj);
  }
  return createPark({ save: JSON.stringify(cp) });
}

function unpackArray(o) {
  if (!o || !o.__t) return o;
  const rl = Buffer.from(o.d, 'base64');
  const C = o.__t === 'i32' ? Int32Array : o.__t === 'i16' ? Int16Array : o.__t === 'i8' ? Int8Array : Uint8Array;
  const arr = new C(o.n);
  const bytes = new Uint8Array(arr.buffer);
  let p = 0;
  for (let k = 0; k + 1 < rl.length; k += 2) {
    const run = rl[k], v = rl[k + 1];
    for (let r = 0; r < run && p < bytes.length; r++) bytes[p++] = v;
  }
  return arr;
}

function getState(park) {
  const s = JSON.parse(park.checkpoint()).s;
  for (const [k, v] of Object.entries(s)) {
    if (v && typeof v === 'object' && v.__t) s[k] = unpackArray(v);
  }
  return s;
}

function findPathTile(s) {
  const N = s.N || 56;
  for (let j = N - 1; j >= 0; j--) {
    for (let i = 0; i < N; i++) {
      if (s.path[i + j * N]) return { i, j };
    }
  }
  throw new Error('No path tile found');
}

function findFlatDryRect(s, w, h) {
  const N = s.N || 56;
  const m = s.map || { i0: 4, j0: 4, i1: N - 5, j1: N - 5 };
  for (let j = m.j0 + 2; j <= m.j1 - h - 2; j++) {
    for (let i = m.i0 + 2; i <= m.i1 - w - 2; i++) {
      let ok = true;
      for (let dj = 0; dj < h && ok; dj++) {
        for (let di = 0; di < w && ok; di++) {
          const x = i + di, y = j + dj, t = x + y * N;
          if (s.path[t] || s.tileObj[t] || s.ditch[t] || s.terrain[t] === 3 || s.terrain[t] === 5) ok = false;
          const e0 = s.elev[x + y * (N + 1)];
          if (
            s.elev[(x + 1) + y * (N + 1)] !== e0 ||
            s.elev[x + (y + 1) * (N + 1)] !== e0 ||
            s.elev[(x + 1) + (y + 1) * (N + 1)] !== e0
          ) ok = false;
        }
      }
      if (ok) return { i, j };
    }
  }
  throw new Error(`No flat dry ${w}x${h} rect found`);
}

function buildFencedEnclosure(park, i0, j0, w, h, fence = 'chainlink') {
  const actions = [];
  for (let i = i0; i < i0 + w; i++) {
    actions.push({ type: 'placeFence', edge: { axis: 'x', i, j: j0 }, fence });
    actions.push({ type: 'placeFence', edge: { axis: 'x', i, j: j0 + h }, fence });
  }
  for (let j = j0; j < j0 + h; j++) {
    actions.push({ type: 'placeFence', edge: { axis: 'z', i: i0, j }, fence });
    actions.push({ type: 'placeFence', edge: { axis: 'z', i: i0 + w, j }, fence });
  }
  return park.command({ type: 'batch', actions });
}

test('batch executes path and fence strokes sequentially and rejects nested/oversized/malformed batches', () => {
  const park = loadWithResources();
  const s0 = getState(park);
  const spot = findFlatDryRect(s0, 6, 6);

  // Batch path stroke
  const pathBatch = park.command({
    type: 'batch',
    actions: [
      { type: 'placePath', i: spot.i, j: spot.j, path: 'paved' },
      { type: 'placePath', i: spot.i + 1, j: spot.j, path: 'paved' },
      { type: 'placePath', i: spot.i + 2, j: spot.j, path: 'paved' }
    ]
  });
  assert.equal(pathBatch.ok, true);
  assert.equal(pathBatch.applied, 3);
  assert.equal(pathBatch.failed, 0);
  assert.equal(pathBatch.results.length, 3);

  // Batch fence stroke enclosing 3x3 area
  const fenceBatch = buildFencedEnclosure(park, spot.i, spot.j + 2, 3, 3);
  assert.equal(fenceBatch.ok, true);
  assert.equal(fenceBatch.applied, 12);
  assert.equal(fenceBatch.failed, 0);
  assert.ok(getState(park).enclosures.length >= 1);

  // Partial success batch (one valid, one throwing/invalid)
  const partial = park.command({
    type: 'batch',
    actions: [
      { type: 'setOpen', open: false },
      { type: 'placePath', i: -1, j: 0, path: 'paved' }
    ]
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.applied, 1);
  assert.equal(partial.failed, 1);
  assert.equal(partial.results[0].ok, true);
  assert.equal(partial.results[1].ok, false);

  // All fail batch returns ok: false + reason
  const allFail = park.command({
    type: 'batch',
    actions: [
      { type: 'placePath', i: -1, j: 0, path: 'paved' },
      { type: 'fireStaff', staffId: 999999 }
    ]
  });
  assert.equal(allFail.ok, false);
  assert.equal(allFail.applied, 0);
  assert.equal(allFail.failed, 2);
  assert.equal(typeof allFail.reason, 'string');

  // Reject malformed / empty / oversized / nested batches without mutating state
  const before = park.checkpoint();
  for (const bad of [
    { type: 'batch', actions: 'nope' },
    { type: 'batch', actions: [] },
    { type: 'batch', actions: Array.from({ length: 201 }, () => ({ type: 'setOpen', open: true })) },
    { type: 'batch', actions: [{ type: 'batch', actions: [{ type: 'setOpen', open: true }] }] },
    { type: 'batch', actions: [null] }
  ]) {
    const res = park.command(bad);
    assert.equal(res.ok, false);
    assert.equal(typeof res.reason, 'string');
  }
  assert.equal(park.checkpoint(), before);
});

test('terraform raises, lowers, levels, smooths and rejects malformed arguments cleanly', () => {
  const park = loadWithResources();
  const s0 = getState(park);
  const spot = findFlatDryRect(s0, 5, 5);
  const N = s0.N || 56;
  const cx = spot.i + 2, cy = spot.j + 2;
  const eBefore = s0.elev[cx + cy * (N + 1)];

  const r1 = park.command({ type: 'terraform', i: cx, j: cy, mode: 'raise', radius: 1, sharp: true });
  assert.equal(r1.ok, true);
  const eRaised = getState(park).elev[cx + cy * (N + 1)];
  assert.ok(eRaised > eBefore);

  const r2 = park.command({ type: 'terraform', i: cx, j: cy, mode: 'raise', radius: 1, sharp: true });
  assert.equal(r2.ok, true);

  const r3 = park.command({ type: 'terraform', i: cx, j: cy, mode: 'level', radius: 1, target: eBefore + 1, sharp: true });
  assert.equal(r3.ok, true);

  const r4 = park.command({ type: 'terraform', i: cx, j: cy, mode: 'lower', radius: 1, sharp: true });
  assert.equal(r4.ok, true);

  const r5 = park.command({ type: 'terraform', i: cx, j: cy, mode: 'smooth', radius: 1 });
  assert.equal(typeof r5.ok, 'boolean');

  for (const bad of [
    { type: 'terraform', i: -1, j: cy, mode: 'raise', radius: 1 },
    { type: 'terraform', i: cx, j: cy, mode: 'explode', radius: 1 },
    { type: 'terraform', i: cx, j: cy, mode: 'raise', radius: 5 },
    { type: 'terraform', i: cx, j: cy, mode: 'raise', radius: 1, sharp: 'yes' },
    { type: 'terraform', i: cx, j: cy, mode: 'level', radius: 1, target: NaN }
  ]) {
    const res = park.command(bad);
    assert.equal(res.ok, false);
    assert.equal(typeof res.reason, 'string');
  }
});

test('hireStaff supports all non-scientist staff types and optional (i, j), and fireStaff fires them', () => {
  const park = loadWithResources();
  const pathTile = findPathTile(getState(park));
  const staffTypes = ['keeper', 'vet', 'cleaner', 'guide', 'security', 'handyman', 'electrician', 'mechanic'];

  const hiredIds = [];
  for (const staff of staffTypes) {
    const r = park.command({ type: 'hireStaff', staff, i: pathTile.i, j: pathTile.j });
    assert.equal(r.ok, true, `Expected hiring ${staff} to succeed: ${r.msg || r.reason}`);
    assert.ok(r.id > 0);
    hiredIds.push(r.id);
  }

  // Legacy hireStaff without (i, j) still works
  const rLegacy = park.command({ type: 'hireStaff', staff: 'keeper' });
  assert.equal(rLegacy.ok, true);

  // Scientists and invalid staff types are rejected via throw (backwards compatibility)
  assert.throws(() => park.command({ type: 'hireStaff', staff: 'scientist' }), /Invalid/);
  assert.throws(() => park.command({ type: 'hireStaff', staff: 'constructor' }), /Invalid/);
  assert.throws(() => park.command({ type: 'hireStaff', staff: 'keeper', i: -1, j: 0 }), /Invalid/);

  // fireStaff
  const f1 = park.command({ type: 'fireStaff', staffId: hiredIds[0] });
  assert.equal(f1.ok, true);
  assert.equal(getState(park).staff.some(s => s.id === hiredIds[0]), false);

  assert.equal(park.command({ type: 'fireStaff', staffId: -1 }).ok, false);
  assert.equal(park.command({ type: 'fireStaff', staffId: 999999 }).ok, false);
});

test('sellAnimal, renameEnclosure, setPrice, loans, marketing, and emergency callouts work with defensive validation', () => {
  const base = loadWithResources({ flatArena: true });
  const s0 = getState(base);
  const spot = findFlatDryRect(s0, 12, 12);
  buildFencedEnclosure(base, spot.i, spot.j, 6, 6);
  const pathTile = findPathTile(s0);

  // Put a burger stand next to the existing path and an animal in the enclosure
  const cp = JSON.parse(base.checkpoint());
  const enc = cp.s.enclosures[0];
  assert.ok(enc);
  const animalId = 9001;
  const N = cp.s.N || 56;
  const t = (spot.i + 2) + (spot.j + 2) * N;
  cp.s.animals.push({
    id: animalId, species: 'dryosaurus', name: 'Dryo', enc: enc.id,
    x: (spot.i + 2 + 0.5) * 2, z: (spot.j + 2 + 0.5) * 2, y: 0,
    age: 5, health: 100, hunger: 0, thirst: 0, happiness: 90, state: 'idle',
    lineageId: 'test:9001', parentIds: []
  });
  cp.s.research.labOffline = 5; // sealed lab for callLabDecon test
  enc.breach = 1; // breached fence for callFenceCrew test

  const park = createPark({ save: JSON.stringify(cp) });

  // renameEnclosure
  const ren = park.command({ type: 'renameEnclosure', enclosureId: enc.id, name: '  Herbivore Valley  ' });
  assert.equal(ren.ok, true);
  assert.equal(getState(park).enclosures.find(e => e.id === enc.id).name, 'Herbivore Valley');
  assert.equal(park.command({ type: 'renameEnclosure', enclosureId: 'bad', name: 'X' }).ok, false);
  assert.equal(park.command({ type: 'renameEnclosure', enclosureId: enc.id, name: 123 }).ok, false);

  // callFenceCrew & callLabDecon
  assert.equal(park.command({ type: 'callFenceCrew', enclosureId: enc.id }).ok, true);
  assert.equal(park.command({ type: 'callFenceCrew', enclosureId: 'bad' }).ok, false);
  assert.equal(park.command({ type: 'callLabDecon' }).ok, true);

  // renameAnimal
  const renA = park.command({ type: 'renameAnimal', animalId, name: '  Rexy Jr.  ' });
  assert.equal(renA.ok, true);
  assert.equal(getState(park).animals.find(a => a.id === animalId).name, 'Rexy Jr.');
  assert.equal(park.command({ type: 'renameAnimal', animalId: 'bad', name: 'X' }).ok, false);
  assert.equal(park.command({ type: 'renameAnimal', animalId, name: 123 }).ok, false);
  assert.equal(park.command({ type: 'renameAnimal', animalId, name: '   ' }).ok, false);

  // sellAnimal
  const moneyBeforeSell = getState(park).money;
  const sold = park.command({ type: 'sellAnimal', animalId });
  assert.equal(sold.ok, true);
  assert.ok(getState(park).money > moneyBeforeSell);
  assert.equal(getState(park).animals.some(a => a.id === animalId), false);
  assert.equal(park.command({ type: 'sellAnimal', animalId: 'bad' }).ok, false);

  // placeObject + setPrice
  const stall = park.command({ type: 'placeObject', object: 'burger_stand', i: spot.i + 8, j: spot.j + 1, rotation: 0 });
  assert.equal(stall.ok, true);
  const objId = stall.id;
  assert.equal(park.command({ type: 'setPrice', objectId: objId, price: 9.5 }).ok, true);
  assert.equal(getState(park).objects.find(o => o.id === objId).price, 9.5);
  assert.equal(park.command({ type: 'setPrice', objectId: objId, price: -2 }).ok, false);
  assert.equal(park.command({ type: 'setPrice', objectId: objId, price: NaN }).ok, false);
  assert.equal(park.command({ type: 'setPrice', objectId: 0, price: 5 }).ok, false);

  // takeLoan & repayLoan
  const loan = park.command({ type: 'takeLoan', amount: 5000 });
  assert.equal(loan.ok, true);
  assert.ok(loan.id > 0);
  assert.equal(getState(park).loan, 5000);
  assert.equal(park.command({ type: 'takeLoan', amount: -100 }).ok, false);
  assert.equal(park.command({ type: 'takeLoan', amount: Infinity }).ok, false);

  const rep = park.command({ type: 'repayLoan', amount: 2000, loanId: loan.id });
  assert.equal(rep.ok, true);
  assert.equal(getState(park).loan, 3000);
  assert.equal(park.command({ type: 'repayLoan', loanId: loan.id }).ok, true);
  assert.equal(getState(park).loan, 0);
  assert.equal(park.command({ type: 'repayLoan' }).ok, false);
  assert.equal(park.command({ type: 'repayLoan', amount: -5 }).ok, false);

  // startMarketing
  assert.equal(park.command({ type: 'startMarketing' }).ok, true);
  assert.equal(getState(park).marketing.active, true);
  assert.equal(park.command({ type: 'startMarketing' }).ok, false);
  assert.ok(pathTile.i >= 0);
});

test('DNA sequencing, donor purchase, and hybridisation commands validate and execute', () => {
  const base = loadWithResources();
  const cp = JSON.parse(base.checkpoint());
  cp.s.research.genomes.dryosaurus = 90;
  cp.s.research.genomes.triceratops = 90;
  // Ensure two queued sequencing batches exist
  cp.s.research.batches = [
    { id: 101, kind: 'dino', species: 'dryosaurus', grade: 1, quality: 'good', integrity: 0.8, gain: 10, frags: 8, work: 10, done: 0, boosts: 0, src: 'Test', day: 1 },
    { id: 102, kind: 'dino', species: 'triceratops', grade: 1, quality: 'good', integrity: 0.8, gain: 10, frags: 8, work: 10, done: 0, boosts: 0, src: 'Test', day: 1 }
  ];
  const park = createPark({ save: JSON.stringify(cp) });

  // Prioritise second batch
  const pri = park.command({ type: 'researchPrioritise', batchId: 102 });
  assert.equal(pri.ok, true);
  assert.equal(getState(park).research.batches[0].id, 102);
  assert.equal(park.command({ type: 'researchPrioritise', batchId: 'bad' }).ok, false);

  // Assist sequencing
  const ast = park.command({ type: 'researchAssistSequencing', batchId: 102, won: true, score: 0.8, stars: 3 });
  assert.equal(ast.ok, true);
  assert.equal(ast.won, true);
  assert.equal(park.command({ type: 'researchAssistSequencing', batchId: 102, won: 'yes' }).ok, false);
  assert.equal(park.command({ type: 'researchAssistSequencing', batchId: 102, won: true, score: 2 }).ok, false);

  // Buy donor lot
  const s1 = getState(park);
  if (s1.research.donorStock && s1.research.donorStock.length > 0) {
    const lotId = s1.research.donorStock[0].id;
    const bought = park.command({ type: 'researchBuyDonor', lotId });
    assert.equal(bought.ok, true);
  }
  assert.equal(park.command({ type: 'researchBuyDonor', lotId: -5 }).ok, false);

  // Start hybrid (requires lab + scientist, so test validation + sim response)
  assert.equal(park.command({ type: 'researchHybrid', speciesA: 'unknown', speciesB: 'triceratops' }).ok, false);
  assert.equal(park.command({ type: 'researchHybrid', speciesA: 'dryosaurus', speciesB: 'triceratops', guide: 2 }).ok, false);
  const hybAttempt = park.command({ type: 'researchHybrid', speciesA: 'dryosaurus', speciesB: 'triceratops', guide: 0.5 });
  assert.equal(typeof hybAttempt.ok, 'boolean');

  // researchSplice with guide
  assert.throws(() => park.command({ type: 'researchSplice', species: 'dryosaurus', trait: 'docile', guide: 1.5 }), /Invalid/);
  const spPark = loadWithResources({ flatArena: true });
  const spCp = JSON.parse(spPark.checkpoint());
  spCp.s.money = 500000;
  spCp.s.research.genomes.dryosaurus = 95;
  const spPark2 = createPark({ save: JSON.stringify(spCp) });
  const spot = findFlatDryRect(getState(spPark2), 8, 8);
  spPark2.command({ type: 'placePath', i: spot.i, j: spot.j + 4, path: 'paved' });
  spPark2.command({ type: 'placeObject', object: 'research_lab', i: spot.i, j: spot.j, rotation: 0 });
  const splRes = spPark2.command({ type: 'researchSplice', species: 'dryosaurus', trait: 'docile', guide: 0.8 });
  assert.equal(splRes.ok, true, splRes.msg || splRes.reason);
  const job = getState(spPark2).research.jobs.find(j => j.id === splRes.jobId);
  assert.equal(job.guide, 0.8);
});

test('newsRespond validates storyId/optionId and records response in park checkpoint', () => {
  const base = loadWithResources();
  const cp = JSON.parse(base.checkpoint());
  cp.s.news = cp.s.news || { feed: [], effects: [], heat: 0, acclaim: 0, resp: {}, cool: 0, closedUntil: 0, seen: {}, born: {}, today: {}, nextId: 1 };
  cp.s.news.feed.unshift({
    id: 42,
    day: cp.s.day,
    time: cp.s.time,
    kind: 'escape',
    sev: 2,
    mood: 'bad',
    headline: 'Dinosaur spotted outside paddock',
    sub: 'Visitors startled',
    outlet: 'Amber Times',
    outletId: 'amber_times',
    data: { species: 'dryosaurus', name: 'Dryo' },
    fxIds: [],
    fx: [],
    resp: null,
    open: true
  });
  cp.s.news.nextId = Math.max(cp.s.news.nextId || 1, 43);
  const park = createPark({ save: JSON.stringify(cp) });

  assert.equal(park.command({ type: 'newsRespond', storyId: 0, optionId: 'apology' }).ok, false);
  assert.equal(park.command({ type: 'newsRespond', storyId: 42, optionId: 'bribe' }).ok, false);

  const moneyBefore = getState(park).money;
  const r = park.command({ type: 'newsRespond', storyId: 42, optionId: 'apology' });
  assert.equal(r.ok, true, r.msg || r.reason);
  assert.ok(getState(park).money < moneyBefore);
  assert.equal(getState(park).news.resp[42], 'apology');

  // Cannot respond twice to the same story
  assert.equal(park.command({ type: 'newsRespond', storyId: 42, optionId: 'ignore' }).ok, false);
});

test('moatDig and power commands mutate state and validate inputs defensively', () => {
  const park = loadWithResources();
  const s0 = getState(park);
  const spot = findFlatDryRect(s0, 6, 6);

  // moatDig with {i,j} and bulldoze fill
  const dig = park.command({
    type: 'moatDig',
    tiles: [{ i: spot.i, j: spot.j }, { i: spot.i + 1, j: spot.j }],
    depth: 2
  });
  assert.equal(dig.ok, true);
  assert.equal(dig.n, 2);
  const N = s0.N || 56;
  assert.equal(getState(park).ditch[spot.i + spot.j * N], 2);

  const filled = park.command({ type: 'bulldoze', i: spot.i, j: spot.j });
  assert.equal(filled.ok, true);
  assert.equal(getState(park).ditch[spot.i + spot.j * N], 0);

  assert.equal(park.command({ type: 'moatDig', tiles: [], depth: 2 }).ok, false);
  assert.equal(park.command({ type: 'moatDig', tiles: [{ i: -1, j: 0 }], depth: 2 }).ok, false);
  assert.equal(park.command({ type: 'moatDig', tiles: [{ i: spot.i, j: spot.j }], depth: 5 }).ok, false);

  // Power commands
  const order = ['life', 'containment', 'research', 'transport', 'guest'];
  assert.equal(park.command({ type: 'powerSetPriority', order }).ok, true);
  assert.deepEqual(getState(park).power.prio, order);
  assert.equal(park.command({ type: 'powerSetPriority', order: ['life'] }).ok, false);

  assert.equal(park.command({ type: 'powerMovePriority', cls: 'guest', dir: -1 }).ok, true);
  assert.equal(getState(park).power.prio[3], 'guest');
  assert.equal(park.command({ type: 'powerMovePriority', cls: 'guest', dir: 2 }).ok, false);

  assert.equal(park.command({ type: 'powerSetBackupCover', cls: 'research', on: true }).ok, true);
  assert.equal(getState(park).power.cover.research, 1);
  assert.equal(park.command({ type: 'powerSetBackupCover', cls: 'unknown', on: true }).ok, false);
  assert.equal(park.command({ type: 'powerSetBackupCover', cls: 'research', on: 'yes' }).ok, false);

  // Power emergency repairs (no active fault -> ok: false; bad ID -> ok: false)
  assert.equal(park.command({ type: 'powerCallRepairCut' }).ok, false);
  assert.equal(park.command({ type: 'powerCallRepairNode', objectId: 0 }).ok, false);
  assert.equal(park.command({ type: 'powerCallRepairGen', objectId: 'bad' }).ok, false);
});

test('monorail, coaster, realms, safari, and boats commands validate and execute', () => {
  const park = loadWithResources({ money: 1000000, star: 4, flatArena: true });
  const s0 = getState(park);
  const spot = findFlatDryRect(s0, 16, 16);
  const N = s0.N || 56;
  const idx = (i, j) => i + j * N;

  // Realms: tank + tunnel + virtual zone + tower upgrade
  const tankTiles = [];
  for (let dj = 0; dj < 4; dj++) {
    for (let di = 0; di < 4; di++) {
      tankTiles.push(idx(spot.i + di, spot.j + dj));
    }
  }
  const tankRes = park.command({ type: 'realmPlace', kind: 'tank', realm: 'sea', tiles: tankTiles, lvl: 2, wall: 2 });
  assert.equal(tankRes.ok, true);
  assert.ok(tankRes.id > 0);

  const walkRes = park.command({
    type: 'realmPlaceWalk',
    tiles: [idx(spot.i, spot.j + 1), idx(spot.i + 1, spot.j + 1), idx(spot.i + 2, spot.j + 1)],
    walk: 'tunnel'
  });
  assert.equal(walkRes.ok, true);

  assert.equal(park.command({ type: 'realmPlace', kind: 'bad', realm: 'sea', tiles: tankTiles }).ok, false);
  assert.equal(park.command({ type: 'realmPlaceWalk', tiles: tankTiles, walk: 'bad' }).ok, false);
  assert.equal(park.command({ type: 'realmRemove', enclosureId: 0 }).ok, false);

  // Tagging tower + upgrade
  const tw = park.command({ type: 'placeObject', object: 'tagging_tower', i: spot.i + 5, j: spot.j, rotation: 0 });
  assert.equal(tw.ok, true);
  const upg = park.command({ type: 'realmUpgradeTower', objectId: tw.id });
  assert.equal(upg.ok, true);
  assert.equal(upg.lvl, 2);
  assert.equal(park.command({ type: 'realmUpgradeTower', objectId: 'bad' }).ok, false);

  // Monorail: place station, setFare/Free/Paused, buildTrack, removeTiles
  const ms = park.command({ type: 'placeObject', object: 'monorail_station', i: spot.i + 8, j: spot.j, rotation: 0 });
  assert.equal(ms.ok, true);
  assert.equal(park.command({ type: 'monorailSetFare', stationId: ms.id, fare: 7.5 }).ok, true);
  assert.equal(park.command({ type: 'monorailSetFree', stationId: ms.id, free: true }).ok, true);
  assert.equal(park.command({ type: 'monorailSetPaused', stationId: ms.id, paused: true }).ok, true);
  assert.equal(park.command({ type: 'monorailSetFare', stationId: ms.id, fare: -1 }).ok, false);
  assert.equal(park.command({ type: 'monorailBuyTrain', stationId: ms.id, cars: 20 }).ok, false);
  assert.equal(park.command({ type: 'monorailSellTrain', trainId: 'bad' }).ok, false);
  assert.equal(park.command({ type: 'monorailCallEngineer', trainId: 0 }).ok, false);
  assert.equal(park.command({ type: 'monorailBuildTrack', tiles: [] }).ok, false);
  assert.equal(park.command({ type: 'monorailRemoveTiles', tiles: 'bad' }).ok, false);

  // Coaster: place station, setPaused, build loop, changeHeight, placeSpecial, buyTrain, sellTrain, removeTiles
  const cs = park.command({ type: 'placeObject', object: 'coaster_wooden', i: spot.i + 6, j: spot.j + 8, rotation: 0 });
  assert.equal(cs.ok, true);
  assert.equal(park.command({ type: 'coasterSetPaused', stationId: cs.id, paused: false }).ok, true);
  assert.equal(park.command({ type: 'coasterSetPaused', stationId: 999999, paused: true }).ok, false);
  assert.equal(park.command({ type: 'coasterChangeHeight', tiles: [idx(spot.i, spot.j)], delta: 2 }).ok, false);
  assert.equal(park.command({ type: 'coasterPlaceSpecial', tiles: [idx(spot.i, spot.j)], specId: 99 }).ok, false);
  assert.equal(park.command({ type: 'coasterCallEngineer', targetId: 'bad' }).ok, false);

  // Build valid closed coaster loop from station (4x2 at spot.i+6, spot.j+8 rot=0: front/back along i)
  const si = spot.i + 6, sj = spot.j + 8;
  const loop = [
    idx(si + 3, sj), idx(si + 4, sj), idx(si + 5, sj),
    idx(si + 5, sj + 1), idx(si + 5, sj + 2), idx(si + 5, sj + 3),
    idx(si + 4, sj + 3), idx(si + 3, sj + 3), idx(si + 2, sj + 3), idx(si + 1, sj + 3), idx(si, sj + 3), idx(si - 1, sj + 3),
    idx(si - 1, sj + 2), idx(si - 1, sj + 1), idx(si - 1, sj),
    idx(si, sj)
  ];
  const cb = park.command({ type: 'coasterBuildTrack', tiles: loop });
  assert.equal(cb.ok, true, `Coaster loop failed: ${cb.msg || cb.reason}`);
  assert.equal(park.command({ type: 'coasterChangeHeight', tiles: [idx(si + 2, sj + 3)], delta: 1 }).ok, true);
  assert.equal(park.command({ type: 'coasterChangeHeight', tiles: [idx(si + 2, sj + 3)], delta: -1 }).ok, true);
  assert.equal(park.command({ type: 'coasterPlaceSpecial', tiles: [idx(si + 4, sj)], specId: 1 }).ok, true);
  const bt = park.command({ type: 'coasterBuyTrain', stationId: cs.id, cars: 3 });
  assert.equal(bt.ok, true, `Buy coaster train failed: ${bt.msg || bt.reason}`);
  assert.equal(park.command({ type: 'coasterSellTrain', trainId: bt.id }).ok, true);
  assert.equal(park.command({ type: 'coasterRemoveTiles', tiles: [idx(si + 5, sj + 2)] }).ok, true);

  // Safari depot commands + camp guard validation
  const dep = park.command({ type: 'placeObject', object: 'safari_depot', i: spot.i + 1, j: spot.j + 11, rotation: 0 });
  assert.equal(dep.ok, true);
  assert.equal(park.command({ type: 'safariSetRouteMode', depotId: dep.id, mode: 'loop' }).ok, true);
  assert.equal(park.command({ type: 'safariSetRouteMode', depotId: dep.id, mode: 'invalid' }).ok, false);
  assert.equal(park.command({ type: 'safariSetFare', depotId: dep.id, fare: 12.5 }).ok, true);
  assert.equal(park.command({ type: 'safariSetFree', depotId: dep.id, free: true }).ok, true);
  assert.equal(park.command({ type: 'safariSetLockdown', lockdown: true }).ok, true);
  assert.equal(park.command({ type: 'safariSetLockdown', lockdown: false }).ok, true);
  assert.equal(park.command({ type: 'safariSetLockdown', lockdown: 'yes' }).ok, false);
  assert.equal(park.command({ type: 'safariBuyVehicle', depotId: 'bad' }).ok, false);
  assert.equal(park.command({ type: 'safariSellVehicle', vehicleId: 0 }).ok, false);
  assert.equal(park.command({ type: 'safariCallRescue', vehicleId: 0 }).ok, false);
  assert.equal(park.command({ type: 'safariCallEngineer', vehicleId: 0 }).ok, false);
  assert.equal(park.command({ type: 'safariSetCorridor', enclosureId: 0, open: true }).ok, false);
  assert.equal(park.command({ type: 'safariSendExpedition', awayId: 0 }).ok, false);
  assert.equal(park.command({ type: 'safariHireCampGuard', objectId: 0 }).ok, false);
  assert.equal(park.command({ type: 'safariDismissCampGuard', objectId: 0 }).ok, false);
  assert.equal(park.command({ type: 'safariBuildRoute', depotId: dep.id, tiles: [] }).ok, false);
  assert.equal(park.command({ type: 'safariAddSegment', depotId: dep.id, tiles: [] }).ok, false);
  assert.equal(park.command({ type: 'safariRemoveTiles', tiles: [] }).ok, false);
  assert.equal(park.command({ type: 'safariRemoveRoute', depotId: dep.id }).ok, false);

  // Boats validation
  assert.equal(park.command({ type: 'boatsSetFare', pierId: 0, fare: 5 }).ok, false);
  assert.equal(park.command({ type: 'boatsSetFree', pierId: 0, free: true }).ok, false);
  assert.equal(park.command({ type: 'boatsSetFerries', pierId: 0, count: 2 }).ok, false);
  assert.equal(park.command({ type: 'boatsSetFerries', pierId: 1, count: 0 }).ok, false);
});

test('backwards compatibility of existing commands is preserved', () => {
  const park = createPark({ seed: 17 });
  assert.equal(park.command({ type: 'setOpen', open: false }).ok, true);
  assert.equal(park.command({ type: 'setTicketPrice', price: 25 }).ok, true);
  assert.throws(() => park.command({ type: 'spawnAnimal' }), /Unsupported/);
  assert.throws(() => park.command({ type: 'setTicketPrice', price: -1 }), /Invalid/);
  assert.throws(() => park.command({ type: 'placePath', i: -1, j: 0, path: 'paved' }), /Invalid/);
  assert.throws(() => park.command({ type: 'placeObject', i: 3, j: 3, object: '__proto__', rotation: 0 }), /Invalid/);
});
