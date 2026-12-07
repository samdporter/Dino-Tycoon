const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readScript, simulationScripts } = require('./game-scripts.cjs');

function game(local = new Map()) {
  const saved = new Map([['amberacres.save.v2', 'player-park-checkpoint']]);
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, URL: globalThis.URL || {}, Blob: globalThis.Blob || {}, FileReader: globalThis.FileReader || {},
    localStorage: { getItem: key => local.get(key) || null, setItem: (key, value) => local.set(key, String(value)), removeItem: key => local.delete(key) }, location: { protocol: 'http:' } });
  for (const file of simulationScripts()) vm.runInContext(readScript(file), ctx, { filename: file });
  ctx.Z.Storage = { get: key => saved.get(key) || null, set: (key, value) => { saved.set(key, value); return Promise.resolve(true); } };
  ctx.Z.UI = { toast() {}, h: null };
  ctx.Z.Main = { playing: false, watching: false, hold: false, internals: { startCam() {}, enterGame() {} },
    toTitle() { ctx.Z.Scenario.save(); this.playing = false; } };
  vm.runInContext(readScript('71-scenarios.js'), ctx, { filename: '71-scenarios.js' });
  return { z: ctx.Z, saved, local };
}

test('storm challenge starts from a contained park and keeps its autosave separate', async () => {
  const { z, saved, local } = game();
  const started = z.Scenario.startStormOutage({ seed: 321 });
  assert.equal(started.ok, true, started.msg);
  assert.equal(z.Scenario.isActive(), true);
  assert.equal(z.state.scenarioChallenge.id, 'storm-outage');
  assert.ok(z.state.animals.length > 0, 'challenge includes animals to protect');
  assert.ok(z.state.animals.every(a => a.enc > 0 && a.state !== 'escaped'), 'all challenge animals begin contained');
  assert.ok(z.state.objects.some(o => o.type === 'burger_stand') && z.state.objects.some(o => o.type === 'drinks_stall'), 'challenge includes connected guest services');
  assert.equal(z.Power.outageActive(), true, 'challenge starts with an active outage');
  assert.equal(z.Scenario.save(), true);
  assert.equal(saved.get('amberacres.save.v2'), 'player-park-checkpoint', 'normal park checkpoint is preserved');
  assert.ok(local.has('amberacres.scenario.storm.v1'), 'challenge state has its own save slot');
  const resumed = game(local);
  assert.equal(resumed.z.Scenario.startStormOutage().ok, true, 'a saved challenge can resume on a later load');
  assert.equal(resumed.z.state.scenarioChallenge.startDay, z.state.scenarioChallenge.startDay);
  assert.equal(resumed.z.Power.outageActive(), true);
});

test('storm challenge finishes only after restoration within budget and three profitable days', () => {
  const { z } = game();
  z.Scenario.startStormOutage({ seed: 322 });
  const run = z.state.scenarioChallenge;
  const callout = z.Power.callRepairCut();
  assert.equal(callout.ok, true);
  z.Power.restore();
  z.state.finance.history = [run.startDay, run.startDay + 1, run.startDay + 2].map(day => ({ day, profit: 100 }));
  let status = z.Scenario.status();
  assert.equal(status.restored, true);
  assert.equal(status.withinBudget, true);
  assert.equal(status.profitDays, 3);
  assert.equal(status.complete, true);
  z.state.finance.history[1].profit = 0;
  assert.equal(z.Scenario.status().profitDays, 1, 'breaking even interrupts the profit streak');
  z.state.finance.history[1].profit = 100;
  z.state.animals[0].state = 'escaped';
  status = z.Scenario.status();
  assert.equal(status.contained, false);
  assert.equal(status.complete, false);
  z.state.animals.shift();
  assert.equal(z.Scenario.status().contained, false, 'losing a starter dinosaur does not satisfy containment');
});

test('seeded storm challenge reaches its clear finish through ordinary simulation', () => {
  const { z } = game();
  z.Scenario.startStormOutage({ newGame: true });
  assert.ok(z.Sim.financialForecast(6).visitors > z.Sim.financialForecast().visitors);
  assert.equal(z.Power.callRepairCut().ok, true);
  z.Sim.setTicketPrice(6);
  z.state.speed = 4;
  for (let i = 0; i < 3000; i++) z.Sim.tick(0.25);
  const status = z.Scenario.status();
  assert.equal(status.profitDays >= 3, true, 'the seeded park can operate profitably for three days');
  assert.equal(status.restored, true, 'the line crew restores the outage through ordinary simulation');
  assert.equal(status.restoreCost, 220);
  assert.equal(status.contained, true, 'the non-electric paddock holds the starter herd');
  assert.equal(status.complete, true);
});

test('finishing a completed challenge clears only its dedicated save slot', () => {
  const { z, saved, local } = game();
  z.Scenario.startStormOutage({ seed: 323 });
  const run = z.state.scenarioChallenge;
  z.Power.callRepairCut(); z.Power.restore();
  z.state.finance.history = [run.startDay, run.startDay + 1, run.startDay + 2].map(day => ({ day, profit: 1 }));
  assert.equal(z.Scenario.status().complete, true);
  assert.equal(z.Scenario.finish(), true);
  assert.equal(z.Scenario.hasSavedStorm(), false);
  assert.equal(local.has('amberacres.scenario.storm.v1'), false, 'completed challenge save is cleared');
  assert.equal(saved.get('amberacres.save.v2'), 'player-park-checkpoint');
});
