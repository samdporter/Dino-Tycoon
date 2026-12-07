const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readScript, simulationScripts } = require('./game-scripts.cjs');

function park(seed = 811) {
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, URL: globalThis.URL || {}, Blob: globalThis.Blob || {}, FileReader: globalThis.FileReader || {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { protocol: 'http:' } });
  for (const file of simulationScripts()) vm.runInContext(readScript(file), ctx, { filename: file });
  const z = ctx.Z;
  z.Sim.newGame({ seed, money: 100000 });
  return z;
}

function offerAtTwoStars(z) {
  const S = z.state;
  S.unlocked.star = 1;
  S.rating = 3;
  z.Sim._step(1);
  assert.equal(S.unlocked.star >= 2, true, 'the park reaches the two star milestone');
  assert.equal(S.investmentChoice.pending, true);
}

test('first local two-star milestone offers an optional, affordable investment once', () => {
  const z = park();
  offerAtTwoStars(z);
  const options = z.Sim.investmentOptions();
  assert.deepEqual(Array.from(options, o => o.id), ['flagship', 'research', 'attractions']);
  assert.ok(options.every(o => o.cost > 0 && o.benefit && o.affordable));
  assert.equal(z.Sim.dismissInvestment().ok, true);
  assert.equal(z.state.investmentChoice.pending, true, 'the player can decide later');
  assert.equal(z.state.investmentChoice.dismissed, true);
  assert.equal(z.Sim.chooseInvestment('flagship').ok, true);
  assert.equal(z.state.investmentChoice.selected, 'flagship');
  assert.equal(z.state.investmentChoice.pending, false);
  assert.equal(z.Sim.chooseInvestment('research').ok, false, 'a second path cannot be selected');
});

test('flagship investment increases the live arrival rate and adds daily upkeep', () => {
  const z = park(); offerAtTwoStars(z);
  const beforeRate = z.Sim.arrivalRate(), beforeMoney = z.state.money;
  const choice = z.Sim.investmentOptions().find(o => o.id === 'flagship');
  assert.equal(z.Sim.chooseInvestment('flagship').cost, choice.cost);
  assert.equal(z.state.money, beforeMoney - choice.cost);
  assert.ok(z.Sim.arrivalRate() > beforeRate, 'flagship increases arrivals immediately');
  const expectedUpkeep = z.Sim.financialForecast().upkeep;
  const startDay = z.state.day; z.state.time = 0.99; z.state.speed = 4;
  for (let i = 0; i < 200 && z.state.day === startDay; i++) z.Sim.tick(0.25);
  assert.ok(z.state.day > startDay, 'the ordinary simulation crossed a day boundary');
  const lastDay = z.state.finance.history[z.state.finance.history.length - 1];
  assert.equal(Math.abs(lastDay.upkeep), expectedUpkeep, 'selected investment is charged in the actual daily upkeep');
});

test('research investment reduces an actual amber lot price before purchase', () => {
  const z = park(); offerAtTwoStars(z);
  const lot = z.state.research.market[0], original = lot.price;
  const choice = z.Sim.investmentOptions().find(o => o.id === 'research');
  assert.equal(z.Sim.chooseInvestment('research').cost, choice.cost);
  assert.ok(lot.price < original, 'existing market lots are repriced at selection');
  const price = lot.price, money = z.state.money;
  const bought = z.Sim.research.buyLot(lot.id);
  assert.equal(bought.cost, price);
  assert.equal(z.state.money, money - price);
});

test('attractions investment discounts only the first actual ride build', () => {
  const z = park(); offerAtTwoStars(z);
  const { Sim, N } = z, S = z.state;
  for (let j = 10; j < 17; j++) for (let i = 10; i < 17; i++) {
    const t = i + j * N, id = S.tileObj[t];
    if (id) { const ob = S.objects.find(o => o.id === id); if (ob) Sim.bulldoze(ob.i, ob.j); }
    S.terrain[t] = 0; S.path[t] = 0;
    S.elev[i + j * (N + 1)] = S.elev[i + 1 + j * (N + 1)] = S.elev[i + (j + 1) * (N + 1)] = S.elev[i + 1 + (j + 1) * (N + 1)] = 0;
  }
  const at = (i, j) => Sim.placeObject('carousel', i, j, 0, { dry: true });
  assert.ok(at(10, 10).ok, 'first ride footprint is buildable');
  const before = at(10, 10).cost;
  const choice = z.Sim.investmentOptions().find(o => o.id === 'attractions');
  assert.equal(choice.cost, 1000, 'attractions support has a low one-time entry price');
  assert.equal(choice.upkeep, 0, 'attractions support has no daily upkeep');
  assert.equal(Sim.chooseInvestment('attractions').cost, choice.cost);
  assert.equal(Sim.buildingBuildPrice('carousel'), Math.floor(before * 0.7), 'catalog quote uses the same active discount as placement');
  const discounted = at(10, 10);
  assert.equal(discounted.cost, Math.floor(before * 0.7));
  const beforeBuild = S.money;
  assert.ok(Sim.placeObject('carousel', 10, 10, 0).ok);
  assert.equal(S.money, beforeBuild - discounted.cost, 'only the discounted amount is charged');
  assert.equal(S.investmentChoice.attractionDiscountUsed, true);
  assert.equal(Sim.canUndo().refund, discounted.cost, 'undo refund matches the actual discounted payment');
  assert.ok(Sim.undo().ok);
  assert.equal(S.money, beforeBuild, 'undo refunds exactly the amount paid');
  assert.equal(S.investmentChoice.attractionDiscountUsed, false, 'undoing the subsidized build restores the voucher');
  assert.equal(Sim.buildingBuildPrice('carousel'), Math.floor(before * 0.7), 'restored voucher appears in the next quote');
  assert.ok(Sim.placeObject('carousel', 10, 10, 0).ok, 'restored voucher can be used again');
  assert.equal(S.investmentChoice.attractionDiscountUsed, true);
  const next = at(14, 10);
  assert.ok(next.ok);
  assert.equal(next.cost, before, 'later attraction builds return to full price');
});

test('investment state migrates for eligible old saves but stays off scenario and live parks', () => {
  for (const kind of ['local', 'scenario', 'live']) {
    const z = park(812), raw = JSON.parse(z.Sim.save());
    raw.s.unlocked.star = 2;
    delete raw.s.investmentChoice;
    if (kind === 'scenario') raw.s.scenarioChallenge = { id: 'storm-outage' };
    if (kind === 'live') raw.s.liveIdentity = { parkId: 'live-park' };
    assert.equal(z.Sim.load(JSON.stringify(raw)), true);
    assert.equal(z.state.investmentChoice.pending, kind === 'local', kind + ' save migration policy');
  }
});
