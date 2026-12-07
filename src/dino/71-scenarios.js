// ===== 71-scenarios.js =====
window.Z = window.Z || {}; var Z = window.Z;
/* Small, replayable scenario runs. Challenge autosaves use their own local slot. */
(function () {
  'use strict';
  var Sce = Z.Scenario = {}, KEY = 'amberacres.scenario.storm.v1', BUDGET = 250;
  var panel = null, details = null, discardScenarioSave = false;
  function storage() { try { return window.localStorage; } catch (e) { return null; } }
  function readSave() { var st = storage(); try { return st && st.getItem(KEY); } catch (e) { return null; } }
  function writeSave() { var st = storage(); if (!st || !Z.Sim || !Z.Sim.save) return false; try { st.setItem(KEY, Z.Sim.save()); return true; } catch (e) { return false; } }
  function clearSave() { var st = storage(); try { if (st) st.removeItem(KEY); } catch (e) { } }
  function contained(s, run) {
    return s.animals.length > 0 &&
      s.animals.every(function (a) { return a.enc > 0 && a.state !== 'escaped'; }) &&
      (run.herdIds || []).every(function (id) { return s.animals.some(function (a) { return a.id === id; }); });
  }
  function status() {
    var s = Z.state, run = s && s.scenarioChallenge;
    if (!run || run.id !== 'storm-outage') return { active: false, complete: false, contained: false, restored: false, withinBudget: false, profitDays: 0, budget: BUDGET, restoreCost: 0 };
    var hist = s.finance && s.finance.history || [], profitDays = 0, previousDay = null;
    for (var i = hist.length - 1; i >= 0; i--) {
      var rec = hist[i]; if (rec.day < run.startDay) break;
      if (rec.profit > 0 && (previousDay === null || rec.day === previousDay - 1)) { profitDays++; previousDay = rec.day; }
      else break;
    }
    var restored = !Z.Power || !Z.Power.outageActive(), withinBudget = (run.restoreCost || 0) <= BUDGET, safe = contained(s, run);
    return { active: true, complete: safe && restored && withinBudget && profitDays >= 3, contained: safe, restored: restored,
      withinBudget: withinBudget, profitDays: profitDays, budget: BUDGET, restoreCost: run.restoreCost || 0, startDay: run.startDay };
  }
  Sce.hasSavedStorm = function () { return !!readSave(); };
  Sce.isActive = function () { return !!(Z.state && Z.state.scenarioChallenge && Z.state.scenarioChallenge.id === 'storm-outage'); };
  Sce.status = status;
  Sce.save = function () { return discardScenarioSave || writeSave(); };

  function h() { return Z.UI && Z.UI.h ? Z.UI.h.apply(Z.UI, arguments) : null; }
  function hide() {
    if (panel) panel.remove();
    panel = details = null;
  }
  function render() {
    if (!Sce.isActive()) { hide(); return; }
    var stack = Z.UI && Z.UI.el && Z.UI.el.stack;
    if (!stack) return;
    if (!panel) {
      details = h('div.scenario-details');
      panel = h('details.scenario-card.pill', h('summary', { text: 'Storm outage challenge' }), details);
      panel.open = !Z.UI.narrow() && window.innerHeight >= 520;
      stack.insertBefore(panel, Z.UI.el.toasts);
    }
    var st = status(), signature = JSON.stringify(st);
    if (details.dataset.progress === signature) return;
    details.dataset.progress = signature;
    details.replaceChildren();
    panel.querySelector('summary').textContent = st.complete ? 'Storm challenge complete' : 'Storm outage challenge';
    function line(label, done) { details.appendChild(h('div', { text: (done ? '✓ ' : '○ ') + label })); }
    line('Keep the starter herd safe and every dinosaur contained', st.contained);
    line('Restore power · ' + Z.UI.fmt(st.restoreCost) + ' / ' + Z.UI.fmt(st.budget) + ' in callouts', st.restored && st.withinBudget);
    line('Earn a profit for three days in a row · ' + Math.min(3, st.profitDays) + ' / 3', st.profitDays >= 3);
    if (!st.restored) details.appendChild(h('button.btn.sm.alt', { text: 'Power controls', on: { click: function () { Z.UI.openModal('power'); } } }));
    if (!st.withinBudget) details.appendChild(h('p', { text: 'The callout budget is spent. Restart the challenge to try again.' }));
    if (!st.complete) details.appendChild(h('button.btn.sm.alt', { text: 'Restart challenge', on: { click: function () {
      if (!window.confirm('Restart the storm challenge and replace its saved progress?')) return;
      Z.Main.toTitle();
      Sce.startStormOutage({ newGame: true });
    } } }));
    details.appendChild(h('button.btn.sm' + (st.complete ? '.gold' : '.alt'), { text: st.complete ? 'Finish challenge' : 'Save and exit', on: { click: Sce.finish } }));
  }
  Sce.refresh = render;
  function setupPark(seed) {
    var Sim = Z.Sim, N = Z.N;
    Sim.newGame({ seed: seed || 77103, map: 'fern_meadow', money: 18000 });
    var s = Z.state, i, j, i0 = 13, j0 = 33, i1 = 21, j1 = 40;
    // A compact, non-electric paddock keeps the herd safe through the outage.
    for (j = j0; j <= j1; j++) for (i = i0; i <= i1; i++) Sim.paintTerrain(i, j, 'grass', 0);
    function fence(edge) { Sim.placeFence(edge, 'chainlink'); }
    for (i = i0; i <= i1; i++) { fence({ axis: 'x', i: i, j: j0 }); fence({ axis: 'x', i: i, j: j1 + 1 }); }
    for (j = j0; j <= j1; j++) { fence({ axis: 'z', i: i0, j: j }); fence({ axis: 'z', i: i1 + 1, j: j }); }
    // Link the exhibit and a modest food stand to the existing entrance path.
    for (i = i1; i <= Math.floor(N / 2) - 1; i++) Sim.placePath(i, j1, 'paved');
    var food = Sim.placeObject('burger_stand', 29, 46, 3), drink = Sim.placeObject('drinks_stall', 29, 47, 3);
    if (!food.ok || !drink.ok) throw new Error('The starter food stands could not be placed.');
    Sim.spawnAnimal('dryosaurus', 15, 35, { q: 70 });
    Sim.spawnAnimal('dryosaurus', 18, 35, { q: 70 });
    Sim.spawnAnimal('dryosaurus', 16, 38, { q: 70 });
    Sim.spawnAnimal('dryosaurus', 19, 38, { q: 70 });
    Sim.hireStaff('keeper');
    s.ticketPrice = 18; s.rating = 2.3; s.reputation = 75; s.open = true; s.speed = 1;
    Sim._setWeather('storm', 0.9, 3);
    Z.Power.cut('storm', 18, 'cable');
    s.scenarioChallenge = { id: 'storm-outage', startDay: s.day, restoreCost: 0, herdIds: s.animals.map(function (a) { return a.id; }) };
    return s;
  }
  function activate() {
    if (Z.Main && Z.Main.internals) { Z.Main.internals.startCam(); Z.Main.internals.enterGame(); Z.Main.playing = true; Z.Main.watching = false; }
    if (!writeSave() && Z.UI && Z.UI.toast) Z.UI.toast('Challenge progress could not be saved.', 'bad');
    render();
    return { ok: true, msg: 'Storm challenge started.' };
  }
  Sce.startStormOutage = function (opts) {
    opts = opts || {};
    if (Sce.isActive()) return { ok: false, msg: 'The storm challenge is already active.' };
    var raw = !opts.newGame && readSave();
    if (raw && Z.Sim.load(raw) && Sce.isActive()) return activate();
    if (opts.resumeOnly) return { ok: false, msg: 'There is no saved storm challenge to resume.' };
    try { setupPark(opts.seed); return activate(); }
    catch (e) { return { ok: false, msg: 'Could not start the storm challenge: ' + (e && e.message || 'park setup failed') }; }
  };
  Sce.finish = function () {
    if (!Sce.isActive()) return false;
    var completed = status().complete;
    if (completed) { discardScenarioSave = true; clearSave(); } else writeSave();
    hide();
    try { if (Z.Main && Z.Main.toTitle) Z.Main.toTitle(); }
    finally { discardScenarioSave = false; }
    return true;
  };
  if (Z.bus && Z.bus.on) {
    ['newDay', 'escape', 'recapture', 'animalRemoved', 'reset'].forEach(function (ev) { Z.bus.on(ev, render); });
    Z.bus.on('power', function (event) {
      if (Sce.isActive() && event.calloutCost) {
        Z.state.scenarioChallenge.restoreCost = (Z.state.scenarioChallenge.restoreCost || 0) + event.calloutCost;
        writeSave();
      }
      render();
    });
  }
})();
