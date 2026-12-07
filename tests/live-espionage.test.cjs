const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createPark } = require('../server/live/park.cjs');
const { createRuntime } = require('../server/live/runtime.cjs');
const { createServer } = require('../server/live/http.cjs');
const {
  OPS_CATALOG,
  SABOTAGE_SHIELD_MS,
  SWEEP_DURATION_MS,
  HEAT_DECAY_MS,
  computeDetectionChance,
  espionageView,
  executeEspionageAction
} = require('../server/live/espionage.cjs');

function createFixtureWorld(nowMs = 1_700_000_000_000) {
  const worldId = '00000000-0000-4000-8000-0000000000aa';
  const row = {
    id: worldId,
    name: 'Spy World',
    revision: 0,
    ticks: 0,
    economic_now: new Date(nowMs).toISOString(),
    members: [
      { id: 'attacker', name: 'Apex Park', checkpoint: null },
      { id: 'defender', name: 'Rival Reserve', checkpoint: null }
    ]
  };
  let currentNowMs = nowMs;
  const store = {
    authenticate: async token => token,
    loadWorld: async id => {
      if (id !== worldId) return null;
      const copy = structuredClone(row);
      copy.economic_now = new Date(currentNowMs).toISOString();
      return copy;
    },
    commitWorld: async (id, revision, ticks, parks) => {
      if (id !== worldId || revision !== row.revision || Object.keys(parks).length !== row.members.length) {
        return false;
      }
      row.revision++;
      row.ticks = ticks;
      row.members.forEach(m => { m.checkpoint = structuredClone(parks[m.id]); });
      return true;
    }
  };
  const opts = { store, now: () => 0 };
  return {
    worldId,
    row,
    store,
    opts,
    getNow: () => currentNowMs,
    advanceTime: ms => { currentNowMs += ms; },
    createRuntime: extra => createRuntime({ ...opts, ...extra })
  };
}

function patchCheckpoint(row, memberId, fn) {
  const member = row.members.find(m => m.id === memberId);
  assert.ok(member && member.checkpoint);
  fn(member.checkpoint);
  row.revision++;
}

test('espionageView does NOT leak private target cash, genomes, jobs or securityLevel before recon', async () => {
  const fx = createFixtureWorld();
  const runtime = fx.createRuntime();
  await runtime.snapshot('attacker', fx.worldId);
  patchCheckpoint(fx.row, 'defender', cp => {
    cp.s.money = 98765;
    cp.s.rating = 4.2;
    cp.s.research.genomes.dryosaurus = 88;
    cp.s.research.jobs.push({ id: 99, kind: 'extract', t: 5, total: 8 });
    cp.s.liveEspionage = { securityLevel: 4, opsLevel: 3, sweepUntilMs: 0, heat: 5, heatUpdatedAtMs: 0, lastSabotagedAtMs: 0, cooldowns: {}, intel: {}, incidents: [], log: [] };
  });

  const data = await runtime.espionage('attacker', fx.worldId);
  assert.equal(data.espionage.serverNowMs, fx.getNow());
  assert.equal(data.espionage.targets.length, 1);
  const target = data.espionage.targets[0];
  assert.equal(target.memberId, 'defender');
  assert.equal(target.parkName, 'Rival Reserve');
  assert.equal(target.lastKnownIntel, null);
  const serialized = JSON.stringify(target);
  assert.ok(!serialized.includes('98765'));
  assert.ok(!serialized.includes('dryosaurus'));
  assert.ok(!('money' in target) && !('cash' in target) && !('genomes' in target) && !('securityLevel' in target));
});

test('recon succeeds and populates intel dossier with target details', async () => {
  const fx = createFixtureWorld();
  const runtime = fx.createRuntime({ rng: () => 0.99 });
  const initial = await runtime.snapshot('attacker', fx.worldId);
  const startMoney = initial.ownPark.s.money;

  patchCheckpoint(fx.row, 'defender', cp => {
    cp.s.money = 42310;
    cp.s.rating = 3.75;
    cp.s.research.genomes.dryosaurus = 72;
    cp.s.research.genomes.compsognathus = 45;
    cp.s.research.jobs.push({ id: 10, kind: 'expedition', site: 'morrison', t: 12.5, total: 24 });
    cp.s.liveEspionage = { securityLevel: 3, opsLevel: 1, sweepUntilMs: 0, heat: 0, heatUpdatedAtMs: 0, lastSabotagedAtMs: 0, cooldowns: {}, intel: {}, incidents: [], log: [] };
  });

  const res = await runtime.espionageAction('attacker', fx.worldId, {
    type: 'launchOp',
    op: 'recon',
    targetMemberId: 'defender'
  });

  assert.equal(res.result.ok, true);
  assert.equal(res.result.outcome, 'success');
  assert.equal(res.ownPark.s.money, startMoney - OPS_CATALOG.recon.cost);
  assert.equal(res.espionage.heat, 1);
  assert.ok(res.espionage.cooldowns.recon > fx.getNow());

  const dossier = res.espionage.intel.defender;
  assert.ok(dossier);
  assert.equal(dossier.parkName, 'Rival Reserve');
  assert.equal(dossier.cash, 42310);
  assert.ok(dossier.rating > 3.5 && dossier.rating <= 4.0);
  assert.equal(dossier.securityLevel, 3);
  assert.equal(dossier.topGenomes[0].species, 'dryosaurus');
  assert.equal(dossier.topGenomes[0].progress, 72);
  assert.equal(dossier.activeJobs.length, 1);
  assert.equal(dossier.activeJobs[0].kind, 'expedition');
  assert.equal(res.espionage.targets[0].lastKnownIntel.cash, 42310);
  assert.equal(res.espionage.log[0].op, 'recon');
  assert.equal(res.espionage.log[0].outcome, 'success');
});

test('steal_dna siphons +18% when target has higher genome and +10% when tied', async () => {
  const fx = createFixtureWorld();
  const runtime = fx.createRuntime({ rng: () => 0.99 });
  await runtime.snapshot('attacker', fx.worldId);

  patchCheckpoint(fx.row, 'attacker', cp => {
    cp.s.money = 50000;
    cp.s.research.genomes.dryosaurus = 20;
  });
  patchCheckpoint(fx.row, 'defender', cp => {
    cp.s.research.genomes.dryosaurus = 65;
  });

  const first = await runtime.espionageAction('attacker', fx.worldId, {
    type: 'steal_dna',
    targetMemberId: 'defender'
  });
  assert.equal(first.result.ok, true);
  assert.equal(first.result.species, 'dryosaurus');
  assert.equal(first.result.gain, 18);
  assert.equal(first.ownPark.s.research.genomes.dryosaurus, 38);
  // Target genome is preserved (no destructive griefing)
  assert.equal(fx.row.members[1].checkpoint.s.research.genomes.dryosaurus, 65);

  // Advance past cooldown & match target completion (tied case -> +10%)
  fx.advanceTime(OPS_CATALOG.steal_dna.cooldownMs + 1000);
  patchCheckpoint(fx.row, 'attacker', cp => {
    cp.s.research.genomes.dryosaurus = 65;
  });

  const tied = await runtime.espionageAction('attacker', fx.worldId, {
    type: 'steal_dna',
    targetMemberId: 'defender'
  });
  assert.equal(tied.result.ok, true);
  assert.equal(tied.result.gain, 10);
  assert.equal(tied.ownPark.s.research.genomes.dryosaurus, 75);
});

test('sabotage creates 5-min incident, dents mood/rep, enforces 20-min shield, and resolveIncident clears it for £400', async () => {
  const fx = createFixtureWorld();
  const runtime = fx.createRuntime({ rng: () => 0.99 });
  await runtime.snapshot('attacker', fx.worldId);

  patchCheckpoint(fx.row, 'attacker', cp => { cp.s.money = 50000; });
  patchCheckpoint(fx.row, 'defender', cp => {
    cp.s.money = 20000;
    cp.s.reputation = 60;
    cp.s.time = 0.5;
    cp.s.open = true;
    cp.s.guests = [{
      id: 1,
      x: 56,
      z: 100,
      state: 'walk',
      happiness: 80,
      mood: 20,
      hunger: 10,
      thirst: 10,
      bladder: 10,
      energy: 90,
      fun: 70,
      stay: 60
    }];
    cp.s.objects = [{ id: 1, kind: 'building', type: 'research_lab', i: 10, j: 10, rot: 0 }];
    cp.s.animals = [{ id: 1, species: 'dryosaurus', x: 10, z: 10 }];
  });

  const res = await runtime.espionageAction('attacker', fx.worldId, {
    type: 'sabotage',
    targetMemberId: 'defender'
  });
  assert.equal(res.result.ok, true);

  // Defender state after sabotage
  const defSnap = await runtime.snapshot('defender', fx.worldId);
  assert.equal(defSnap.espionageSummary.unresolvedIncidents, 1);
  assert.equal(defSnap.espionageSummary.unresolvedSabotage, 1);
  assert.equal(defSnap.espionageSummary.unresolvedSpyCaught, 0);
  assert.ok(defSnap.ownPark.s.reputation < 58);
  assert.ok(defSnap.ownPark.s.guests[0].happiness <= 75);
  assert.equal(defSnap.ownPark.s.objects.length, 1); // Never destroys buildings
  assert.equal(defSnap.ownPark.s.animals.length, 1); // Never kills dinos

  // 20-min shield blocks a second sabotage even if attacker cooldown is cleared
  patchCheckpoint(fx.row, 'attacker', cp => { cp.s.liveEspionage.cooldowns = {}; });
  fx.advanceTime(5 * 60e3 + 1000);
  await assert.rejects(
    runtime.espionageAction('attacker', fx.worldId, { type: 'sabotage', targetMemberId: 'defender' }),
    { status: 409 }
  );

  // Advance past 20-min shield -> sabotage allowed again
  fx.advanceTime(SABOTAGE_SHIELD_MS);
  const second = await runtime.espionageAction('attacker', fx.worldId, {
    type: 'sabotage',
    targetMemberId: 'defender'
  });
  assert.equal(second.result.ok, true);

  // Defender resolves the active sabotage incident for £400
  const defEsp = await runtime.espionage('defender', fx.worldId);
  const activeInc = defEsp.espionage.incidents.find(inc => inc.kind === 'sabotage' && !inc.resolved);
  assert.ok(activeInc);
  const moneyBeforeRepair = defEsp.ownPark.s.money;

  const repaired = await runtime.espionageAction('defender', fx.worldId, {
    type: 'resolveIncident',
    incidentId: activeInc.id
  });
  assert.equal(repaired.result.ok, true);
  assert.equal(repaired.result.cost, 400);
  assert.equal(repaired.ownPark.s.money, moneyBeforeRepair - 400);
  assert.equal(repaired.espionage.incidents.find(inc => inc.id === activeInc.id).resolved, true);
});

test('poach_staff and smear apply expected effects cleanly', async () => {
  const fx = createFixtureWorld();
  const runtime = fx.createRuntime({ rng: () => 0.99 });
  await runtime.snapshot('attacker', fx.worldId);

  patchCheckpoint(fx.row, 'attacker', cp => { cp.s.money = 50000; });
  patchCheckpoint(fx.row, 'defender', cp => {
    cp.s.reputation = 55;
    cp.s.research.jobs.push({ id: 5, kind: 'extract', t: 4, total: 6 });
  });

  // Poach without active job -> delays rival job and awards £1,200 recruitment bonus
  const poach1 = await runtime.espionageAction('attacker', fx.worldId, {
    type: 'poach_staff',
    targetMemberId: 'defender'
  });
  assert.equal(poach1.result.ok, true);
  assert.equal(poach1.result.bonusCash, 1200);
  assert.ok(poach1.result.delayedHours > 0);
  assert.equal(poach1.ownPark.s.money, 50000 - OPS_CATALOG.poach_staff.cost + 1200);
  assert.ok(fx.row.members[1].checkpoint.s.research.jobs[0].t > 4);

  // Poach with active job -> reduces attacker's job time
  fx.advanceTime(OPS_CATALOG.poach_staff.cooldownMs + 1000);
  patchCheckpoint(fx.row, 'attacker', cp => {
    cp.s.research.jobs.push({ id: 9, kind: 'extract', t: 8, total: 8 });
  });
  const poach2 = await runtime.espionageAction('attacker', fx.worldId, {
    type: 'poach_staff',
    targetMemberId: 'defender'
  });
  assert.equal(poach2.result.ok, true);
  assert.equal(poach2.result.bonusCash, 0);
  assert.equal(poach2.result.reducedHours, 4);
  assert.equal(poach2.ownPark.s.research.jobs[0].t, 4);

  // Smear -> dents rival reputation and activates marketing boost
  const smear = await runtime.espionageAction('attacker', fx.worldId, {
    type: 'smear',
    targetMemberId: 'defender'
  });
  assert.equal(smear.result.ok, true);
  assert.equal(smear.ownPark.s.marketing.active, true);
  assert.equal(smear.ownPark.s.marketing.daysLeft, 3);
  assert.equal(fx.row.members[1].checkpoint.s.reputation, 49);
});

test('caught spy triggers Scandal Fine transferred to defender, spy_caught incident, and both logs', async () => {
  const fx = createFixtureWorld();
  const runtime = fx.createRuntime({ rng: () => 0 }); // deterministic caught
  await runtime.snapshot('attacker', fx.worldId);

  patchCheckpoint(fx.row, 'attacker', cp => { cp.s.money = 30000; });
  patchCheckpoint(fx.row, 'defender', cp => { cp.s.money = 10000; cp.s.reputation = 50; });

  const op = OPS_CATALOG.sabotage;
  const expectedFine = Math.round(op.cost * 0.5);
  const res = await runtime.espionageAction('attacker', fx.worldId, {
    type: 'sabotage',
    targetMemberId: 'defender'
  });

  assert.equal(res.result.ok, false);
  assert.equal(res.result.outcome, 'caught');
  assert.equal(res.result.finePaid, expectedFine);
  assert.equal(res.ownPark.s.money, 30000 - op.cost - expectedFine);
  assert.equal(res.espionage.heat, 2);
  assert.equal(res.espionage.log[0].outcome, 'caught');

  const defView = await runtime.espionage('defender', fx.worldId);
  assert.equal(defView.ownPark.s.money, 10000 + expectedFine);
  assert.equal(defView.ownPark.s.reputation, 50); // No sabotage effect applied
  assert.equal(defView.espionage.incidents.length, 1);
  assert.equal(defView.espionage.incidents[0].kind, 'spy_caught');
  assert.equal(defView.espionage.incidents[0].attackerName, 'Apex Park');
  assert.equal(defView.espionage.incidents[0].finePaid, expectedFine);
  assert.equal(defView.espionage.log[0].outcome, 'intercepted');
  assert.equal(defView.espionage.log[0].attackerName, 'Apex Park');
  assert.equal(defView.espionage.log[0].role, 'defense');
  assert.equal(defView.espionage.log[0].targetName, 'Apex Park');

  const defSnap = await runtime.snapshot('defender', fx.worldId);
  assert.equal(defSnap.espionageSummary.unresolvedIncidents, 1);
  assert.equal(defSnap.espionageSummary.unresolvedSabotage, 0);
  assert.equal(defSnap.espionageSummary.unresolvedSpyCaught, 1);
});

test('upgradeSecurity, upgradeOps, counterIntelSweep validate bounds/funds and persist across restart', async () => {
  const fx = createFixtureWorld();
  let runtime = fx.createRuntime({ rng: () => 0.99 });
  await runtime.snapshot('defender', fx.worldId);

  // Insufficient funds check
  patchCheckpoint(fx.row, 'defender', cp => { cp.s.money = 1000; });
  await assert.rejects(
    runtime.espionageAction('defender', fx.worldId, { type: 'upgradeSecurity' }),
    { status: 409 }
  );

  // Give funds and upgrade security & ops to max (5)
  patchCheckpoint(fx.row, 'defender', cp => { cp.s.money = 200000; });
  for (let lvl = 2; lvl <= 5; lvl++) {
    const r = await runtime.espionageAction('defender', fx.worldId, { type: 'upgradeSecurity' });
    assert.equal(r.result.securityLevel, lvl);
  }
  await assert.rejects(
    runtime.espionageAction('defender', fx.worldId, { type: 'upgradeSecurity' }),
    { status: 409 }
  );

  for (let lvl = 2; lvl <= 5; lvl++) {
    const r = await runtime.espionageAction('defender', fx.worldId, { type: 'upgradeOps' });
    assert.equal(r.result.opsLevel, lvl);
  }
  await assert.rejects(
    runtime.espionageAction('defender', fx.worldId, { type: 'upgradeOps' }),
    { status: 409 }
  );

  // Plant unresolved sabotage incident, then run counterIntelSweep to clear it
  patchCheckpoint(fx.row, 'defender', cp => {
    cp.s.liveEspionage.incidents.unshift({
      id: 'sab-1',
      kind: 'sabotage',
      atMs: fx.getNow(),
      expiresAtMs: fx.getNow() + 5 * 60e3,
      resolved: false,
      message: 'Sabotage!'
    });
  });

  const swept = await runtime.espionageAction('defender', fx.worldId, { type: 'counterIntelSweep' });
  assert.equal(swept.result.ok, true);
  assert.equal(swept.result.clearedIncidents, 1);
  assert.equal(swept.espionage.sweepActive, true);
  assert.equal(swept.espionage.sweepUntilMs, fx.getNow() + SWEEP_DURATION_MS);
  assert.equal(swept.espionage.incidents.find(i => i.id === 'sab-1').resolved, true);

  // Restart runtime and verify full persistence from checkpoint
  await runtime.stop();
  runtime = fx.createRuntime();
  const reloaded = await runtime.espionage('defender', fx.worldId);
  assert.equal(reloaded.espionage.securityLevel, 5);
  assert.equal(reloaded.espionage.opsLevel, 5);
  assert.equal(reloaded.espionage.sweepActive, true);
  assert.equal(reloaded.espionage.incidents.find(i => i.id === 'sab-1').resolved, true);

  // Redundant counterIntelSweep while active and zero unresolved sabotage rejects cleanly without charging
  const moneyBeforeRedundant = reloaded.ownPark.s.money;
  const redundant = await runtime.espionageAction('defender', fx.worldId, { type: 'counterIntelSweep' });
  assert.equal(redundant.result.ok, false);
  assert.equal(redundant.result.reason, 'Counter-Intel Sweep is already active and no sabotage needs clearing.');
  assert.equal(redundant.ownPark.s.money, moneyBeforeRedundant);
});

test('heat decays 1 per 10 min and detection formula clamps within [0.05, 0.90]', async () => {
  const t0 = 1_700_000_000_000;
  const pA = createPark({ seed: 11 });
  const pB = createPark({ seed: 12 });
  const cpA = JSON.parse(pA.checkpoint());
  cpA.s.money = 50000;
  cpA.s.liveEspionage = {
    securityLevel: 1,
    opsLevel: 1,
    sweepUntilMs: 0,
    heat: 4,
    heatUpdatedAtMs: t0,
    lastSabotagedAtMs: 0,
    cooldowns: {},
    intel: {},
    incidents: [],
    log: []
  };
  const world = {
    id: '00000000-0000-4000-8000-0000000000bb',
    parks: new Map([
      ['a', { name: 'A', engine: createPark({ save: JSON.stringify(cpA) }) }],
      ['b', { name: 'B', engine: pB }]
    ])
  };

  // After 25 min -> 2 steps decayed (heat 4 -> 2)
  const view25 = espionageView(world, 'a', t0 + 25 * 60e3);
  assert.equal(view25.heat, 2);

  // After 60 min -> heat 0
  const view60 = espionageView(world, 'a', t0 + 6 * HEAT_DECAY_MS);
  assert.equal(view60.heat, 0);

  // Clamping checks
  const lowRisk = computeDetectionChance(
    OPS_CATALOG.recon,
    { opsLevel: 5, heat: 0 },
    { securityLevel: 1, sweepUntilMs: 0 },
    t0
  );
  assert.equal(lowRisk, 0.05);

  const highRisk = computeDetectionChance(
    OPS_CATALOG.sabotage,
    { opsLevel: 1, heat: 10 },
    { securityLevel: 5, sweepUntilMs: t0 + 1000 },
    t0
  );
  assert.equal(highRisk, 0.90);

  // Direct executeEspionageAction guard against self-targeting
  assert.throws(
    () => executeEspionageAction({ world, actorId: 'a', action: { type: 'recon', targetMemberId: 'a' }, nowMs: t0 }),
    { status: 400 }
  );
});

function invokeServer(server, { method = 'GET', url, headers = {}, body = null }) {
  return new Promise(resolve => {
    const chunks = body === null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
    const req = Readable.from(chunks);
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const resHeaders = {};
    let statusCode = 200;
    const out = [];
    const res = {
      destroyed: false,
      setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
      writeHead(code) { statusCode = code; },
      end(data) {
        if (data) out.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
        const text = Buffer.concat(out).toString('utf8');
        resolve({ status: statusCode, headers: resHeaders, body: text ? JSON.parse(text) : null });
      }
    };
    server.emit('request', req, res);
  });
}

test('HTTP server routes GET and POST /worlds/:id/espionage', async () => {
  const worldId = '00000000-0000-4000-8000-000000000002';
  const calls = [];
  const runtime = {
    espionage: async (token, id) => {
      calls.push(['espionage', token, id]);
      return { espionage: { securityLevel: 2 }, ownPark: { s: { money: 1000 } } };
    },
    espionageAction: async (token, id, body) => {
      calls.push(['espionageAction', token, id, body]);
      return { result: { ok: true }, espionage: { securityLevel: 3 }, ownPark: { s: { money: 1000 } } };
    }
  };
  const server = createServer({ lobby: {}, runtime });
  const path = `/worlds/${worldId}/espionage`;
  assert.equal((await invokeServer(server, { method: 'GET', url: path })).status, 401);
  const headers = { Authorization: 'Bearer tok', 'Content-Type': 'application/json' };
  const getRes = await invokeServer(server, { method: 'GET', url: path, headers });
  assert.equal(getRes.status, 200);
  assert.deepEqual(getRes.body, { espionage: { securityLevel: 2 }, ownPark: { s: { money: 1000 } } });
  const action = { type: 'upgradeSecurity' };
  const postRes = await invokeServer(server, { method: 'POST', url: path, headers, body: action });
  assert.equal(postRes.status, 200);
  assert.deepEqual(calls, [
    ['espionage', 'tok', worldId],
    ['espionageAction', 'tok', worldId, action]
  ]);
});

test('steal_dna picks largest gap, rejects starter-park farming, and caught fine caps without bankruptcy or gameOver ops', async () => {
  const fx = createFixtureWorld();
  const runtime = fx.createRuntime({ rng: () => 0.99 });
  await runtime.snapshot('attacker', fx.worldId);

  // 1. Advanced park cannot farm starter park (attacker > target across all species)
  patchCheckpoint(fx.row, 'attacker', cp => {
    cp.s.money = 50000;
    cp.s.research.genomes.dryosaurus = 80;
    cp.s.research.genomes.compsognathus = 90;
  });
  patchCheckpoint(fx.row, 'defender', cp => {
    cp.s.research.genomes.dryosaurus = 20;
    cp.s.research.genomes.compsognathus = 10;
  });
  await assert.rejects(
    runtime.espionageAction('attacker', fx.worldId, { type: 'steal_dna', targetMemberId: 'defender' }),
    { status: 409 }
  );

  // 2. When multiple higher species exist, picks the largest gap (higher[0]) deterministically
  patchCheckpoint(fx.row, 'attacker', cp => {
    cp.s.research.genomes.dryosaurus = 40;
    cp.s.research.genomes.compsognathus = 10;
  });
  patchCheckpoint(fx.row, 'defender', cp => {
    cp.s.research.genomes.dryosaurus = 55; // gap 15
    cp.s.research.genomes.compsognathus = 70; // gap 60 -> must be chosen even with rng 0.99
  });
  const stealLargest = await runtime.espionageAction('attacker', fx.worldId, { type: 'steal_dna', targetMemberId: 'defender' });
  assert.equal(stealLargest.result.ok, true);
  assert.equal(stealLargest.result.species, 'compsognathus');
  assert.equal(stealLargest.result.gain, 18);

  // 3. Caught fine is capped at remaining actor cash so actor never goes negative or mints money
  const caughtRuntime = fx.createRuntime({ rng: () => 0 });
  const reconCost = OPS_CATALOG.recon.cost; // 800 (full fine would be 400)
  patchCheckpoint(fx.row, 'attacker', cp => { cp.s.money = reconCost + 100; });
  patchCheckpoint(fx.row, 'defender', cp => { cp.s.money = 5000; });
  const caughtRes = await caughtRuntime.espionageAction('attacker', fx.worldId, {
    type: 'recon',
    targetMemberId: 'defender'
  });
  assert.equal(caughtRes.result.ok, false);
  assert.equal(caughtRes.result.outcome, 'caught');
  assert.equal(caughtRes.result.finePaid, 100);
  assert.equal(caughtRes.ownPark.s.money, 0);
  assert.equal(fx.row.members[1].checkpoint.s.money, 5100);

  // 4. Rejects covert ops if actorCp.s.gameOver is true
  patchCheckpoint(fx.row, 'attacker', cp => {
    cp.s.money = 50000;
    cp.s.gameOver = true;
    cp.s.liveEspionage.cooldowns = {};
  });
  await assert.rejects(
    caughtRuntime.espionageAction('attacker', fx.worldId, { type: 'recon', targetMemberId: 'defender' }),
    { status: 409 }
  );
});
