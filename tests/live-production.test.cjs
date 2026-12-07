const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createPark } = require('../server/live/park.cjs');
const { simulationScripts, readScript } = require('./game-scripts.cjs');
const {
  RECIPES,
  PRESET_MODIFIERS,
  quoteRecipe,
  stageStartProduction,
  stageCollectProduction,
  productionView
} = require('../server/live/production.cjs');

const state = p => JSON.parse(p.checkpoint()).s;

test('quoteRecipe computes exact integer costs and outputs across facilities and collaboration presets', () => {
  assert.equal(RECIPES.lab_reagents.baseInputCost, 140);
  assert.deepEqual(Object.keys(PRESET_MODIFIERS), ['independent', 'cooperative', 'industrial']);

  const stdLab = { id: 1, type: 'research_lab', commercial: false, connected: true, powered: true };
  const comLab = { id: 2, type: 'research_lab', commercial: true, connected: true, powered: true };
  const coldStore = { id: 3, type: 'live_cold_store', commercial: false, connected: true, powered: true };

  assert.deepEqual(quoteRecipe('lab_reagents', stdLab, 'cooperative'), {
    recipeId: 'lab_reagents',
    name: 'Laboratory Reagents',
    outputCommodity: 'lab_reagents',
    inputCost: 140,
    outputQuantity: 4,
    unitCost: 35,
    durationMinutes: 5,
    specialized: false,
    preset: 'cooperative'
  });

  assert.deepEqual(quoteRecipe('lab_reagents', comLab, 'independent'), {
    recipeId: 'lab_reagents',
    name: 'Laboratory Reagents',
    outputCommodity: 'lab_reagents',
    inputCost: 133,
    outputQuantity: 5,
    unitCost: 27,
    durationMinutes: 5,
    specialized: true,
    preset: 'independent'
  });

  const coopCold = quoteRecipe('lab_reagents', coldStore, 'cooperative');
  assert.equal(coopCold.inputCost, 119);
  assert.equal(coopCold.outputQuantity, 6);
  assert.equal(coopCold.unitCost, 20);
  assert.equal(coopCold.specialized, true);

  const indCom = quoteRecipe('lab_reagents', comLab, 'industrial');
  assert.equal(indCom.inputCost, 105);
  assert.equal(indCom.outputQuantity, 7);
  assert.equal(indCom.unitCost, 15);
  assert.equal(indCom.specialized, true);
});

test('stageStartProduction and stageCollectProduction enforce facility readiness and persist stock', () => {
  const park = createPark({ seed: 17 });
  const raw = JSON.parse(park.checkpoint());
  raw.s.money = 1000;
  const ownerPark = createPark({ save: JSON.stringify(raw) });

  const industryView = {
    facilities: [
      { id: 10, type: 'research_lab', name: 'Research Lab', connected: true, powered: true, commercial: true },
      { id: 11, type: 'live_cold_store', name: 'Cold Store', connected: true, powered: false, commercial: false },
      { id: 12, type: 'hatchery', name: 'Hatchery', connected: true, powered: true, commercial: true }
    ]
  };

  assert.throws(() => stageStartProduction({
    ownerPark, facilityId: 11, recipeId: 'lab_reagents', industryView
  }), { status: 409 });
  assert.throws(() => stageStartProduction({
    ownerPark, facilityId: 12, recipeId: 'lab_reagents', industryView
  }), { status: 409 });

  const sealed = JSON.parse(ownerPark.checkpoint());
  sealed.s.research.labOffline = 6;
  assert.throws(() => stageStartProduction({
    ownerPark: createPark({ save: JSON.stringify(sealed) }),
    facilityId: 10,
    recipeId: 'lab_reagents',
    industryView,
    preset: 'cooperative'
  }), { status: 409, message: 'Laboratory is currently sealed/offline.' });

  const started = stageStartProduction({
    ownerPark, facilityId: 10, recipeId: 'lab_reagents', industryView, preset: 'cooperative'
  });
  assert.equal(started.quote.inputCost, 119);
  assert.equal(started.quote.outputQuantity, 6);
  assert.equal(state(started.owner).money, 881);
  assert.equal(state(ownerPark).money, 1000);

  const collected = stageCollectProduction({
    ownerPark: started.owner,
    job: { id: 'job-1', output_commodity: 'lab_reagents', output_quantity: 6 }
  });
  assert.equal(collected.newStock, 6);
  assert.equal(state(collected.owner).liveCommodities.lab_reagents, 6);

  // Stock survives checkpoint reload and surfaces in productionView and researchView.
  const reloaded = createPark({ save: collected.owner.checkpoint() });
  assert.deepEqual(reloaded.research().commodities, { lab_reagents: 6 });

  const now = Date.parse('2026-12-06T12:10:00Z');
  const view = productionView({
    jobs: [
      { id: 'j1', recipe_id: 'lab_reagents', facility_id: 10, output_commodity: 'lab_reagents', output_quantity: 6, input_cost: 119, specialized: true, completes_at: '2026-12-06T12:05:00Z', collected_at: null },
      { id: 'j2', recipe_id: 'lab_reagents', facility_id: 10, output_commodity: 'lab_reagents', output_quantity: 6, input_cost: 119, specialized: true, completes_at: '2026-12-06T12:15:00Z', collected_at: null }
    ],
    industryView,
    parkState: state(reloaded),
    preset: 'cooperative',
    now
  });
  assert.equal(view.commodities.lab_reagents, 6);
  assert.equal(view.recipes[0].facilityQuotes.length, 1);
  assert.equal(view.jobs[0].readyToCollect, true);
  assert.equal(view.jobs[1].readyToCollect, false);
});

test('live extraction with player lab reagents halves cash cost, adds +5% bonus, and consumes 1 reagent', () => {
  const base = JSON.parse(createPark({ seed: 17 }).checkpoint());
  base.s.money = 5000;
  base.s.research.firstDone = true; // disable guaranteed-first override so +0.05 bonus is visible
  base.s.research.funding = 0;
  base.s.liveCommodities = { lab_reagents: 2 };
  const sample = base.s.research.samples[0];
  assert.ok(sample);

  const withoutReagent = createPark({ save: JSON.stringify(base) });
  const rNo = withoutReagent.command({ type: 'researchExtract', sampleId: sample.id });
  assert.equal(rNo.ok, true, rNo.msg);
  const costWithout = rNo.cost;
  assert.equal(state(withoutReagent).money, 5000 - costWithout);
  assert.equal(state(withoutReagent).liveCommodities.lab_reagents, 2);

  const withReagent = createPark({ save: JSON.stringify(base) });
  const rYes = withReagent.command({ type: 'researchExtract', sampleId: sample.id, useReagent: true });
  assert.equal(rYes.ok, true, rYes.msg);
  assert.equal(rYes.cost, Math.floor(costWithout / 2));
  assert.equal(state(withReagent).money, 5000 - Math.floor(costWithout / 2));
  assert.equal(state(withReagent).liveCommodities.lab_reagents, 1);

  // Check extractionOdds breakdown & bonus directly via a fresh park copy.
  const oddCheck = createPark({ save: JSON.stringify(base) });
  const noJob = JSON.parse(withoutReagent.checkpoint()).s.research.jobs.find(j => j.sampleId === sample.id);
  const yesJob = JSON.parse(withReagent.checkpoint()).s.research.jobs.find(j => j.sampleId === sample.id);
  assert.ok(yesJob.chance > noJob.chance);
  assert.equal(yesJob.usedReagent, true);

  // Reject non-boolean useReagent.
  assert.throws(() => oddCheck.command({ type: 'researchExtract', sampleId: sample.id, useReagent: 'yes' }));

  // Graceful fallback when reagent stock is 0.
  const emptyReagents = JSON.parse(JSON.stringify(base));
  emptyReagents.s.liveCommodities = { lab_reagents: 0 };
  const fallbackPark = createPark({ save: JSON.stringify(emptyReagents) });
  const rEmpty = fallbackPark.command({ type: 'researchExtract', sampleId: sample.id, useReagent: true });
  assert.equal(rEmpty.ok, true);
  assert.equal(rEmpty.cost, costWithout);
  assert.equal(state(fallbackPark).liveCommodities.lab_reagents, 0);
});

test('offline Dino Tycoon research extraction and LiveTransfer commodity/custody helpers stay gated off', () => {
  const ctx = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  for (const f of simulationScripts()) vm.runInContext(readScript(f), ctx, { filename: f });
  const z = ctx.Z;
  z.Sim.newGame({ seed: 17 });
  z.state.research.firstDone = true;
  z.state.liveCommodities = { lab_reagents: 5 };
  const sample = z.state.research.samples[0];

  const baseOdds = z.Sim.research.extractionOdds(sample.id);
  const flaggedOdds = z.Sim.research.extractionOdds(sample.id, { useReagent: true });
  assert.equal(flaggedOdds.cost, baseOdds.cost);
  assert.equal(flaggedOdds.success, baseOdds.success);
  assert.ok(!flaggedOdds.breakdown.some(b => b.label === 'Player lab reagents'));

  const started = z.Sim.research.startExtraction(sample.id, { useReagent: true });
  assert.equal(started.ok, true);
  assert.equal(started.cost, baseOdds.cost);
  assert.equal(z.state.liveCommodities.lab_reagents, 5);

  assert.equal(z.LiveTransfer.adjustCommodity('lab_reagents', 1).ok, false);
  assert.equal(z.LiveTransfer.releaseAmberForCustody(z.state.research.samples[0].id).ok, false);

  // When liveIdentity is active, extractionOdds exposes the Player lab reagents breakdown entry.
  z.state.liveIdentity = 'live-test-park';
  const liveSample = z.state.research.samples[0];
  const liveBase = z.Sim.research.extractionOdds(liveSample.id);
  const liveReagent = z.Sim.research.extractionOdds(liveSample.id, { useReagent: true });
  assert.equal(liveReagent.cost, Math.floor(liveBase.cost / 2));
  assert.ok(liveReagent.success > liveBase.success);
  assert.ok(liveReagent.breakdown.some(b => b.label === 'Player lab reagents' && b.value === 0.05));
});
