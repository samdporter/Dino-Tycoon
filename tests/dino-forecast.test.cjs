const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readScript, simulationScripts } = require('./game-scripts.cjs');

function park() {
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, URL: globalThis.URL || {}, Blob: globalThis.Blob || {}, FileReader: globalThis.FileReader || {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { protocol: 'http:' } });
  for (const file of simulationScripts()) vm.runInContext(readScript(file), ctx, { filename: file });
  const z = ctx.Z;
  z.Sim.newGame({ seed: 901, money: 50000 });
  return z;
}

test('ticket price immediately refreshes the paused visitor and ticket forecast', () => {
  const z = park(), { Sim, state: S } = z;
  S.speed = 0;
  const originalRate = Sim.arrivalRate();
  const original = Sim.financialForecast();

  Sim.setTicketPrice(Math.min(40, S.ticketPrice + 12));

  const updatedRate = Sim.arrivalRate();
  const revised = Sim.financialForecast();
  assert.ok(updatedRate < originalRate, 'higher ticket price lowers arrivals immediately');
  assert.ok(revised.visitors < original.visitors, 'visitor estimate uses the proposed price');
  assert.notEqual(revised.ticketTakings, original.ticketTakings, 'ticket estimate uses the proposed price');
  assert.equal(S.speed, 0, 'forecasting does not advance a paused simulation');
});

test('financial forecast includes takings, upkeep, wages and interest in one daily estimate', () => {
  const z = park(), { Sim, state: S } = z;
  const forecast = Sim.financialForecast();
  S.finance.history = [{ day: 0, food: 100, shops: 20, donations: 10, upkeep: -99999, wages: -99999, interest: -99999 }];
  const withHistory = Sim.financialForecast();
  for (const key of ['ticketTakings', 'otherTakings', 'takings', 'upkeep', 'wages', 'interest', 'costs', 'net']) {
    assert.equal(typeof withHistory[key], 'number', key + ' is numeric');
  }
  assert.equal(withHistory.upkeep, forecast.upkeep, 'old upkeep totals do not replace the current park estimate');
  assert.equal(withHistory.wages, forecast.wages, 'old wage totals do not replace current staffing costs');
  assert.equal(withHistory.interest, forecast.interest, 'old loan interest does not replace the current loan estimate');
  assert.equal(withHistory.otherTakings, 130, 'recent non-ticket takings remain a useful reference');
  assert.equal(withHistory.takings, withHistory.ticketTakings + withHistory.otherTakings);
  assert.equal(withHistory.costs, withHistory.upkeep + withHistory.wages + withHistory.interest);
  assert.equal(withHistory.net, withHistory.takings - withHistory.costs);
  assert.ok(Sim.hireStaff('cleaner').ok);
  const afterHire = Sim.financialForecast();
  assert.ok(afterHire.wages > withHistory.wages, 'new hire changes the next wage estimate immediately');
  assert.ok(Sim.takeLoan(5000).ok);
  const afterLoan = Sim.financialForecast();
  assert.ok(afterLoan.interest > withHistory.interest, 'new loan changes the next interest estimate immediately');
  assert.ok(Sim.repayLoan(S.loan).ok);
  assert.equal(Sim.financialForecast().interest, withHistory.interest, 'repaid loan disappears from the current interest estimate');
  S.open = false;
  const closed = Sim.financialForecast();
  assert.equal(closed.visitors, 0, 'closed gate projects no visitors');
  assert.equal(closed.ticketTakings, 0, 'closed gate projects no ticket takings');
  assert.equal(closed.otherTakings, 0, 'closed gate projects no ancillary takings');
  S.open = true;
  z.News.closed = () => true;
  const orderedClosed = Sim.financialForecast();
  assert.equal(orderedClosed.closed, true, 'an active authority closure is included in the visitor projection');
  assert.equal(orderedClosed.authorityClosed, true);
  assert.equal(orderedClosed.visitors, 0);
  assert.equal(orderedClosed.ticketTakings, 0);
  assert.equal(S.speed, 1, 'forecasting does not change game speed');
});
