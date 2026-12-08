'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createPark } = require('../server/live/park.cjs');
const { createRuntime } = require('../server/live/runtime.cjs');
const { location } = require('../server/live/geography.cjs');
const { LIVE_PACING, applyLivePacing, describeLivePacing } = require('../server/live/pacing.cjs');
const { simulationScripts, readScript } = require('./game-scripts.cjs');

const state = park => JSON.parse(park.checkpoint()).s;

test('first untouched Live starter Dryosaurus egg uses one game hour and hatches after save reload', () => {
  const ctx = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  for (const f of simulationScripts()) vm.runInContext(readScript(f), ctx, { filename: f });
  const z = ctx.Z;
  z.Sim.newGame({ seed: 17, money: 100000 });
  const normalDryoHours = z.Sim.research.hatchOdds('dryosaurus').hours;
  applyLivePacing(z);
  z.state.liveIdentity = 'starter-test';
  const i = 29, j = 46, w = 4, h = 4;
  for (let x = i; x < i + w; x++) for (const y of [j, j + h])
    assert.equal(z.Sim.placeFence({ axis: 'x', i: x, j: y }, 'chainlink').ok, true);
  for (let y = j; y < j + h; y++) for (const x of [i, i + w])
    assert.equal(z.Sim.placeFence({ axis: 'z', i: x, j: y }, 'chainlink').ok, true);

  const quote = z.Sim.research.hatchOdds('dryosaurus');
  assert.equal(quote.guaranteed, true);
  assert.equal(quote.hours, 1);
  assert.ok(normalDryoHours > quote.hours);
  assert.equal(z.Sim.research.hatchOdds('compsognathus').hours > quote.hours, true);

  const laid = z.Sim.addAnimal('dryosaurus', 31, 47);
  assert.equal(laid.ok, true, laid.msg);
  assert.equal(laid.hours, 1);
  const egg = z.state.research.eggs[0];
  assert.equal(egg.total, 1);
  assert.equal(egg.guaranteed, true);

  assert.ok(z.Sim.load(z.Sim.save()));
  applyLivePacing(z);
  assert.equal(z.state.research.eggs[0].total, 1);
  for (let ticks = 0; ticks < 150; ticks++) z.Sim.tick(0.25);
  assert.equal(z.state.research.eggs.length, 0);
  assert.equal(z.state.research.stats.hatched, 1);

  const freshLive = createPark({ seed: 17, region: 'northwest' });
  assert.equal(state(freshLive).open, false, 'Fresh Live parks start with gates closed');
  z.state.ticketPrice = 100;
  z.state.guests = [];
  z.state.finance.today = z.emptyFinance();
  z.Sim.setOpen(true);
  const moneyBeforeGuests = z.state.money;
  z.state.time = 0.4;
  z.Sim._fireEvent('school_trip');
  for (let ticks = 0; ticks < 40 && z.state.guests.length === 0; ticks++) z.Sim.tick(0.2);
  assert.ok(z.state.guests.length > 0, 'Opening the gates should admit guests');
  assert.ok(z.state.finance.today.tickets > 0, 'Guests should generate ticket revenue');
  assert.equal(
    Math.round((z.state.money - moneyBeforeGuests) * 100) / 100,
    Math.round(Object.values(z.state.finance.today).reduce((sum, amount) => sum + amount, 0) * 100) / 100,
    'Ticket revenue should be reflected in the live park balance'
  );

  const nextGuaranteedDryo = z.Sim.research.hatchOdds('dryosaurus');
  assert.equal(nextGuaranteedDryo.guaranteed, true);
  assert.equal(nextGuaranteedDryo.hours, normalDryoHours);
});

test('LIVE_PACING exports expected multipliers and distant-region solo expeditions cost more and take longer than home-region expeditions', () => {
  assert.equal(LIVE_PACING.distantExpeditionDurationMult, 2.5);
  assert.equal(LIVE_PACING.distantExpeditionCostMult, 1.6);
  assert.equal(LIVE_PACING.soloExtractionSpeedMult, 0.45);
  assert.equal(LIVE_PACING.reagentExtractionSpeedMult, 1.4);
  assert.equal(LIVE_PACING.parkRevenueMult, 0.55);
  assert.equal(LIVE_PACING.soloBankLoanCap, 15000);

  // Morrison is in 'northwest'.
  const home = createPark({ seed: 17, region: 'northwest' });
  const distant = createPark({ seed: 17, region: 'northeast' });

  const cpHome = JSON.parse(home.checkpoint());
  cpHome.s.money = 50000;
  const cpDistant = JSON.parse(distant.checkpoint());
  cpDistant.s.money = 50000;

  const homeRich = createPark({ save: JSON.stringify(cpHome) });
  const distantRich = createPark({ save: JSON.stringify(cpDistant) });

  const homeExp = homeRich.research().sites.find(s => s.id === 'morrison').expedition;
  const distantExp = distantRich.research().sites.find(s => s.id === 'morrison').expedition;

  assert.equal(homeExp.local, true);
  assert.equal(homeExp.distant, false);
  assert.equal(distantExp.local, false);
  assert.equal(distantExp.distant, true);

  assert.ok(distantExp.cost > homeExp.cost, `Expected distant cost ${distantExp.cost} > home cost ${homeExp.cost}`);
  assert.ok(distantExp.days > homeExp.days, `Expected distant days ${distantExp.days} > home days ${homeExp.days}`);
  assert.equal(distantExp.days, Math.round(homeExp.days * LIVE_PACING.distantExpeditionDurationMult));

  const homeLaunch = homeRich.command({ type: 'researchExpedition', site: 'morrison' });
  const distantLaunch = distantRich.command({ type: 'researchExpedition', site: 'morrison' });
  assert.equal(homeLaunch.ok, true);
  assert.equal(distantLaunch.ok, true);
  assert.ok(distantLaunch.cost > homeLaunch.cost);
  assert.ok(distantLaunch.days > homeLaunch.days);

  const homeJob = state(homeRich).research.jobs.find(j => j.id === homeLaunch.jobId);
  const distantJob = state(distantRich).research.jobs.find(j => j.id === distantLaunch.jobId);
  assert.ok(distantJob.t > homeJob.t);

  // Shared consortium expeditions bypass solo distant-region penalties.
  const sharedQuote = distantRich.sharedExpeditionQuote('morrison');
  assert.equal(sharedQuote.distant, false);
  assert.equal(sharedQuote.days, homeExp.days);
});

test('solo DNA extraction without reagent is slower than with player lab reagent', () => {
  const base = JSON.parse(createPark({ seed: 17, region: 'northwest' }).checkpoint());
  base.s.money = 10000;
  base.s.research.funding = 0;
  base.s.liveCommodities = { lab_reagents: 2 };
  const sample = base.s.research.samples[0];
  assert.ok(sample);

  const soloPark = createPark({ save: JSON.stringify(base) });
  const reagentPark = createPark({ save: JSON.stringify(base) });

  const soloRes = soloPark.command({ type: 'researchExtract', sampleId: sample.id });
  const reagentRes = reagentPark.command({ type: 'researchExtract', sampleId: sample.id, useReagent: true });

  assert.equal(soloRes.ok, true, soloRes.msg);
  assert.equal(reagentRes.ok, true, reagentRes.msg);
  assert.ok(soloRes.hours > reagentRes.hours, `Expected solo hours ${soloRes.hours} > reagent hours ${reagentRes.hours}`);

  const soloJob = state(soloPark).research.jobs.find(j => j.id === soloRes.jobId);
  const reagentJob = state(reagentPark).research.jobs.find(j => j.id === reagentRes.jobId);
  assert.equal(soloJob.t, soloRes.hours);
  assert.equal(reagentJob.t, reagentRes.hours);
  assert.equal(reagentJob.usedReagent, true);

  // Compare against unpaced offline extraction duration.
  const ctx = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  for (const f of simulationScripts()) vm.runInContext(readScript(f), ctx, { filename: f });
  const offlineZ = ctx.Z;
  assert.ok(offlineZ.Sim.load(JSON.stringify(base)));
  delete offlineZ.state.livePacing;
  const offlineRes = offlineZ.Sim.research.startExtraction(sample.id);
  assert.equal(offlineRes.ok, true);
  assert.ok(soloRes.hours > offlineRes.hours, `Solo live (${soloRes.hours}h) should be slower than offline (${offlineRes.hours}h)`);
  assert.ok(reagentRes.hours < offlineRes.hours, `Reagent live (${reagentRes.hours}h) should be faster than offline (${offlineRes.hours}h)`);
});

test('live park passive revenue is scaled by parkRevenueMult while goal rewards and refunds are not, and finance.today stays consistent', () => {
  const z = {
    state: { money: 1000, loan: 0 },
    Sim: {
      takeLoan(amount) {
        z.state.loan += amount;
        z.state.money += amount;
        return { ok: true, id: 1 };
      }
    }
  };

  applyLivePacing(z);
  applyLivePacing(z); // Idempotent: must not double-scale.
  assert.deepEqual(z.state.livePacing, LIVE_PACING);

  // Verify real Dino engine scaling: passive guest revenue (tickets/shops/food/donations)
  // is scaled by parkRevenueMult with S.finance.today matching S.money, while goal rewards
  // and egg failure refunds are NOT scaled.
  const ctx = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  for (const f of simulationScripts()) vm.runInContext(readScript(f), ctx, { filename: f });
  const simZ = ctx.Z;
  simZ.Sim.newGame({ seed: 17 });
  applyLivePacing(simZ);

  // 1) Passive revenue path: trigger schoolTrip event so guests arrive at the gate and pay ticketPrice
  simZ.state.open = true;
  simZ.state.ticketPrice = 100;
  simZ.state.guests = [];
  simZ.Sim.spawnAnimal('dryosaurus', 10, 10);
  simZ.state.finance.today = simZ.emptyFinance();
  const moneyBeforeGuest = simZ.state.money;
  simZ.state.time = 0.4;
  simZ.Sim._fireEvent('school_trip');
  for (let i = 0; i < 40 && simZ.state.guests.length === 0; i++) {
    simZ.Sim.tick(0.2);
  }
  assert.ok(simZ.state.guests.length > 0, 'Expected at least one guest to spawn');
  const expectedTicketCash = Math.round(100 * LIVE_PACING.parkRevenueMult * 100) / 100;
  assert.ok(simZ.state.finance.today.tickets > 0, 'Expected ticket income in finance.today');
  assert.equal(
    Math.round(simZ.state.finance.today.tickets * 100) / 100,
    Math.round((simZ.state.guests.length * expectedTicketCash) * 100) / 100,
    'Ticket income must be scaled by parkRevenueMult'
  );
  // Check finance.today net sum equals money delta since start
  const todaySum = Object.values(simZ.state.finance.today).reduce((a, b) => a + b, 0);
  assert.equal(Math.round((simZ.state.money - moneyBeforeGuest) * 100) / 100, Math.round(todaySum * 100) / 100);

  // 2) Goal reward is NOT penalized by parkRevenueMult!
  const goal = simZ.DATA.goals.find(g => g.id === 'guests_100');
  assert.ok(goal, 'Expected guests_100 goal in DATA.goals');
  simZ.state.goals = {};
  simZ.state.stats.guestsTotal = 100;
  const beforeGoalMoney = simZ.state.money;
  const beforeGoalOther = simZ.state.finance.today.other || 0;
  // Advance tick until secondly() runs and awards the goal
  for (let i = 0; i < 10 && !simZ.state.goals[goal.id]; i++) {
    simZ.Sim.tick(0.2);
  }
  assert.equal(simZ.state.goals[goal.id], true, 'Goal should complete');
  assert.equal(
    Math.round(((simZ.state.finance.today.other || 0) - beforeGoalOther) * 100) / 100,
    goal.reward,
    'Goal reward in finance.today.other must equal full unscaled reward'
  );
  assert.ok(
    simZ.state.money - beforeGoalMoney >= goal.reward - 200,
    'Money should receive full goal reward without parkRevenueMult cut'
  );

  // 3) Offline single-player simulation does NOT scale passive revenue.
  const offlineCtx = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  for (const f of simulationScripts()) vm.runInContext(readScript(f), offlineCtx, { filename: f });
  offlineCtx.Z.Sim.newGame({ seed: 17 });
  offlineCtx.Z.state.open = true;
  offlineCtx.Z.state.ticketPrice = 100;
  offlineCtx.Z.Sim.spawnAnimal('dryosaurus', 10, 10);
  offlineCtx.Z.state.time = 0.4;
  offlineCtx.Z.Sim._fireEvent('school_trip');
  for (let i = 0; i < 40 && offlineCtx.Z.state.guests.length === 0; i++) {
    offlineCtx.Z.Sim.tick(0.2);
  }
  assert.equal(offlineCtx.Z.state.livePacing, undefined);
  assert.ok(offlineCtx.Z.state.guests.length > 0);
  assert.equal(offlineCtx.Z.state.finance.today.tickets, offlineCtx.Z.state.guests.length * 100);
});

test('solo bank takeLoan enforces soloBankLoanCap while offline remains uncapped at 15k', () => {
  const park = createPark({ seed: 17, region: 'northwest' });

  // Borrowing > soloBankLoanCap in one call is rejected.
  const tooBig = park.command({ type: 'takeLoan', amount: LIVE_PACING.soloBankLoanCap + 1000 });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.msg, /£15,000|Commercial Lending|Company Equity/);
  assert.equal(state(park).loan, 0);

  // Direct client-side 20-sim.js loanQuote / loanSummary / takeLoan honor S.livePacing.soloBankLoanCap directly
  const liveCtx = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  for (const f of simulationScripts()) vm.runInContext(readScript(f), liveCtx, { filename: f });
  liveCtx.Z.Sim.newGame({ seed: 17 });
  liveCtx.Z.state.livePacing = { ...LIVE_PACING };
  assert.equal(liveCtx.Z.Sim.loanSummary().max, LIVE_PACING.soloBankLoanCap);
  const clientQuoteOver = liveCtx.Z.Sim.loanQuote(25000);
  assert.equal(clientQuoteOver.ok, false);
  assert.match(clientQuoteOver.msg, /£15,000/);
  assert.equal(liveCtx.Z.Sim.takeLoan(25000).ok, false);

  // Borrowing up to soloBankLoanCap across multiple loans succeeds, then stops.
  const first = park.command({ type: 'takeLoan', amount: 10000 });
  assert.equal(first.ok, true);
  const second = park.command({ type: 'takeLoan', amount: 5000 });
  assert.equal(second.ok, true);
  assert.equal(state(park).loan, LIVE_PACING.soloBankLoanCap);

  const over = park.command({ type: 'takeLoan', amount: 1 });
  assert.equal(over.ok, false);
  assert.equal(state(park).loan, LIVE_PACING.soloBankLoanCap);

  // Repaying frees room up to the cap again.
  assert.equal(park.command({ type: 'repayLoan', amount: 4000 }).ok, true);
  assert.equal(state(park).loan, 11000);
  assert.equal(park.command({ type: 'takeLoan', amount: 4000 }).ok, true);
  assert.equal(state(park).loan, LIVE_PACING.soloBankLoanCap);

  // Offline single-player simulation retains standard $100k bank loan limit.
  const ctx = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  for (const f of simulationScripts()) vm.runInContext(readScript(f), ctx, { filename: f });
  ctx.Z.Sim.newGame({ seed: 17 });
  const offlineBigLoan = ctx.Z.Sim.takeLoan(25000);
  assert.equal(offlineBigLoan.ok, true);
  assert.equal(ctx.Z.state.loan, 25000);
});

test('runtime view() exposes pacing metadata and player-facing tips', async () => {
  const row = {
    id: 'world-pacing',
    name: 'Pacing World',
    revision: 0,
    ticks: 0,
    members: [
      { id: 'player-a', name: 'Park A', checkpoint: null },
      { id: 'player-b', name: 'Park B', checkpoint: null }
    ]
  };
  const store = {
    authenticate: async token => token,
    loadWorld: async id => (id === row.id ? structuredClone(row) : null),
    commitWorld: async (id, revision, ticks, parks) => {
      if (revision !== row.revision) return false;
      row.revision++;
      row.ticks = ticks;
      row.members.forEach(m => { m.checkpoint = structuredClone(parks[m.id]); });
      return true;
    }
  };

  const runtime = createRuntime({ store, now: () => 0 });
  const snap = await runtime.snapshot('player-a', 'world-pacing');
  const expectedRegion = location('world-pacing', 'player-a').region;

  assert.deepEqual(snap.pacing, describeLivePacing(expectedRegion));
  assert.equal(snap.pacing.region, expectedRegion);
  assert.deepEqual(snap.pacing.multipliers, {
    distantExpeditionDuration: LIVE_PACING.distantExpeditionDurationMult,
    distantExpeditionCost: LIVE_PACING.distantExpeditionCostMult,
    soloExtractionSpeed: LIVE_PACING.soloExtractionSpeedMult,
    reagentExtractionSpeed: LIVE_PACING.reagentExtractionSpeedMult,
    parkRevenue: LIVE_PACING.parkRevenueMult,
    soloBankLoanCap: LIVE_PACING.soloBankLoanCap
  });
  assert.ok(Array.isArray(snap.pacing.tips) && snap.pacing.tips.length >= 4);
  for (const tip of snap.pacing.tips) {
    assert.equal(typeof tip.id, 'string');
    assert.equal(typeof tip.title, 'string');
    assert.equal(typeof tip.summary, 'string');
  }

  await runtime.stop();
});
