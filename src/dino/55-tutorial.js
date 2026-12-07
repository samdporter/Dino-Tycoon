// ===== 55-tutorial.js =====
window.Z = window.Z || {}; var Z = window.Z;
/* Amber Acres - guided tutorial that advances by detecting what the player actually does. */
(function () {
  'use strict';
  var UI = Z.UI, h = UI.h, ic = UI.ic, N = Z.N;
  if (Z.bus && Z.bus.on) Z.bus.on('gridsize', function (n) { N = n; });
  var Tut = UI.Tutorial = {}, userMin = null, effMin = false, el, on = false, step = 0, hlEls = [], base = {}, doneAll = false, exhibitId = 0;

  function S() { return Z.state; }
  function tutorialEnc() { return exhibitId ? S().enclosures.filter(function (e) { return e.id === exhibitId; })[0] || null : null; }
  function newExhibit() { return S().enclosures.find(function (e) { return !base.enclosures.has(e.id); }); }
  function tab(id) { var b = el.tabs.querySelector('[data-cat="' + id + '"]'); if (b && b.offsetParent === null && UI.groupBtn) b = UI.groupBtn(id) || b; return b; }   // chip hidden inside a closed group: point at the group
  function card(id) { return el.cards.querySelector('[data-id="' + id + '"]'); }
  function ifCat(c, cardId) { return UI.cat === c ? (card(cardId) || null) : tab(c); }

  var flags = {};
  function resOpen() { return UI.modalOpen && UI.modalOpen() && UI.Research && document.querySelector('.rsubs'); }
  function qs(sel) { return document.querySelector(sel); }
  function terrainCount(e, ids) { var n = 0, T = S().terrain; e.tiles.forEach(function (t) { var d = Z.DATA.terrain[T[t]]; if (d && ids.indexOf(d.id) >= 0) n++; }); return n; }
  function connectedObject(type) { return S().objects.some(function (o) { if (o.type !== type) return false; var r = Z.Sim.objectReport(o.id); return !!(r && r.connected); }); }
  function hasPathBeside(o) {
    if (!o) return false;
    var d = Z.DATA.scenery.filter(function (x) { return x.id === o.type; })[0], w = d && d.w || 1, h = d && d.h || 1;
    for (var j = o.j - 1; j <= o.j + h; j++) for (var i = o.i - 1; i <= o.i + w; i++)
      if ((i < o.i || i >= o.i + w || j < o.j || j >= o.j + h) && Z.inb(i, j) && S().path[i + j * N]) return true;
    return false;
  }
  var FOLIAGE = ['fern', 'horsetail', 'ginkgo', 'cycad', 'tree_fern'];

  var STEPS = [
    { t: 'Build a home', x: 'Open <b>Fences</b>, choose <b>Chain-link</b>, keep <b>Enclosure</b> mode on, then drag a small rectangle on land beside the path. The first enclosure is ready for a Dryosaurus.',
      hl: function () { var t = UI.tool; if (t && t.kind === 'fence') return null; return ifCat('fences', 'chainlink'); },
      done: function () { return !!newExhibit(); } },
    { t: 'Make a forest home', x: 'Paint at least <b>one third Forest</b> and <b>60% Forest or grass</b>, then plant two <b>ferns</b> or <b>horsetails</b> inside the enclosure. The species Guide shows what other dinosaurs need.',
      hl: function () { return UI.tool ? null : ifCat('terrain', 'forest'); },
      done: function () { var e = tutorialEnc(); if (!e || terrainCount(e, ['forest', 'grass']) < e.tiles.length * 0.6 || terrainCount(e, ['forest']) < e.tiles.length * 0.3) return false; var n = 0; S().objects.forEach(function (o) { if (o.kind === 'scenery' && FOLIAGE.indexOf(o.type) >= 0 && S().tileEnc[o.i + o.j * N] === e.id) n++; }); return n >= 2; } },
    { t: 'Hatch a Dryosaurus', x: 'Open <b>Hatch</b>, choose <b>Dryosaurus</b> and hatch it inside the enclosure. Your first two hatches are guaranteed. The egg needs a little game time to hatch; wait for the dinosaur before continuing.',
      hl: function () { if (document.getElementById('sheet').classList.contains('on')) return null; return ifCat('hatch', 'dryosaurus'); },
      done: function () { return S().animals.some(function (a) { return a.species === 'dryosaurus' && a.enc === exhibitId; }); } },
    { t: 'Make the dinosaur viewable', x: 'Lay a path beside the fence, close enough that the enclosure shows <b>viewing spots</b>. Guests and keepers both need a connected path to reach the exhibit.',
      hl: function () { return UI.tool ? null : ifCat('paths', 'paved'); },
      done: function () { var e = tutorialEnc(); return !!e && e.viewTiles && e.viewTiles.length > 0; } },
    { t: 'Connect toilets and a bin', x: 'Place <b>Toilets</b> with their amber <b>ENTRANCE</b> marker facing a path (rotate with <b>R</b>), then add a <b>Litter bin</b> beside a path. Both need path access so visitors can use them.',
      hl: function () { return UI.tool ? null : ifCat('fac', 'toilets'); },
      done: function () { var bins = S().objects.filter(function (o) { return o.type === 'bin'; }); return connectedObject('toilets') && bins.some(function (o) { var r = Z.Sim.objectReport(o.id); return !!(r && r.connected) && hasPathBeside(o); }); } },
    { t: 'See your first dinosaur visitors', x: 'The park starts <b>open</b>. Visitors arrive when the gate schedule is open; the clock shows <b>Open</b> or <b>Closed</b>. Let time run until a guest reaches the exhibit and sees your Dryosaurus.',
      hl: function () { return null; },
      done: function () { var e = tutorialEnc(); return !!e && e.viewTiles && e.viewTiles.length > 0 && S().animals.some(function (a) { return a.species === 'dryosaurus' && a.enc === exhibitId; }) && S().guests.some(function (g) { return g.seenEnc && g.seenEnc[exhibitId]; }); } }
  ];
  var OPTIONAL = [
    { t: 'Power and storm backup', x: 'The lab, shops and electric fences use power. Open <b>Power</b> in the menu to check the grid and add backup before a storm.', hl: function () { return el.menu; }, done: function () { return !!flags.power; } },
    { t: 'Extract DNA from amber', x: 'Open <b>Research</b>, pick a starter sample and select <b>Run extraction</b>. Your first extraction always works. Free scientists sequence the resulting DNA fragments.', hl: function () { return resOpen() ? (qs('.rflow .btn.gold') || qs('.rcard.smp .btn')) : el.bRes; }, done: function () { return !!flags.extracted; } },
    { t: 'Reinvest in amber', x: 'Buy another sample from <b>Research → Amber</b> to unlock more species.', hl: function () { return el.bRes; }, done: function () { return !!flags.bought; } },
    { t: 'Fix a mistake', x: 'Place an item, then use <b>Undo</b> or press <b>Z</b> to reverse the last change.', hl: function () { return el.undo && el.undo.style.display !== 'none' ? el.undo : null; }, done: function () { return !!flags.undo; } },
    { t: 'Watch the Masterclass', x: 'Masterclass has example games with captions on every move. Find it on the title screen or in the <b>Guide</b>.', btn: { t: 'Open Masterclass', fn: function () { flags.mc = true; if (UI.Masterclass) UI.Masterclass.open(); } }, hl: function () { return null; }, done: function () { return !!flags.mc; } }
  ];
  var steps = STEPS, followUp = false;

  Tut.init = function () {
    el = UI.el;
    Z.bus.on('reset', function () { if (on) stop(); });
  };
  Tut.active = function () { return on; };
  Tut.wantsUndo = function () { return on && !!steps[step] && steps[step].t === 'Fix a mistake'; };
  function mute() { try { return localStorage.getItem('amberacres_tut') === '1'; } catch (e) { return false; } }
  function remember() { try { localStorage.setItem('amberacres_tut', '1'); } catch (e) { } }
  Tut.startIfNew = function () { if (!mute()) Tut.restart(); };
  Tut.restart = function () {
    on = true; step = 0; doneAll = false; followUp = false; steps = STEPS; userMin = null; el.tut.classList.add('on');
    flags = {}; exhibitId = 0; base.enclosures = new Set(S().enclosures.map(function (e) { return e.id; }));
    render(); Tut.update();
  };
  function stop() { on = false; el.tut.classList.remove('on'); clearHl(); }
  function clearHl() { hlEls.forEach(function (e) { e.classList.remove('hl'); }); hlEls = []; }
  function wantMin() { return userMin === null ? (UI.narrow() && !!UI.tool) : userMin; }
  function render() {
    var s = steps[step]; if (!s) return renderComplete(); el.tut.innerHTML = ''; var min = wantMin(); effMin = min;
    var dots = h('div.dots'); steps.forEach(function (_, i) { dots.appendChild(h('i' + (i < step ? '.d' : i === step ? '.c' : ''))); });
    el.tut.classList.toggle('min', min);
    el.tut.appendChild(h('div.th', h('span', { text: (followUp ? 'Optional tip ' : 'Step ') + (step + 1) + '/' + steps.length + (min ? ' · ' + s.t : '') }), dots, h('button.tx', { html: ic(min ? 'down' : 'up'), 'aria-label': min ? 'Expand tutorial' : 'Collapse tutorial', 'aria-expanded': String(!min), on: { click: function () { userMin = !min; render(); highlight(); } } }), h('button.tx', { html: ic('close'), 'aria-label': 'Close tutorial', on: { click: function () { remember(); stop(); UI.toast('Help closed. Replay it from Settings any time.', 'info'); } } })));
    if (!min) { el.tut.appendChild(h('p', { html: '<b>' + s.t + '.</b> ' + s.x })); el.tut.appendChild(h('div.tr', s.btn ? h('button.btn.sm.gold', { text: s.btn.t, on: { click: function () { UI.snd('click'); s.btn.fn(); advance(false); } } }) : null, h('button.btn.sm.alt', { text: step === steps.length - 1 ? (followUp ? 'Finish tips' : 'Skip ahead') : 'Skip step', on: { click: function () { UI.snd('click'); advance(true); } } }))); }
  }
  function renderComplete() {
    el.tut.innerHTML = ''; el.tut.classList.remove('min');
    el.tut.appendChild(h('div.th', h('span', { text: followUp ? 'Optional tips complete' : (doneAll ? 'First dinosaur visitors!' : 'Quick start complete') }), h('button.tx', { html: ic('close'), 'aria-label': 'Close help', on: { click: function () { remember(); stop(); } } })));
    el.tut.appendChild(h('p', { html: followUp ? 'You are ready to grow the park. Replay help any time from Settings.' : doneAll ? 'Your park is open and guests have seen your first dinosaur. Keep building, or explore these optional next steps.' : 'You can keep building now. Let time run while the gates are open so guests can reach the exhibit and see your dinosaur.' }));
    el.tut.appendChild(h('div.tr', followUp ? null : h('button.btn.sm.gold', { text: 'Optional next steps', on: { click: function () { followUp = true; steps = OPTIONAL; step = 0; render(); highlight(); } } }), h('button.btn.sm.alt', { text: 'Finish', on: { click: function () { remember(); stop(); } } })));
  }
  function advance(skipped) {
    if (!on) return;
    if (!skipped) { UI.toast(step === steps.length - 1 ? (followUp ? 'Optional tips complete.' : 'Visitors have seen your dinosaur!') : 'Nice work! Next step.', 'good'); }
    step++;
    if (step >= steps.length) { if (!followUp) doneAll = !skipped; renderComplete(); clearHl(); if (!skipped) UI.confetti(60); return; }
    render(); highlight();
  }
  function highlight() {
    clearHl(); if (!on || !steps[step]) return;
    var t = null; try { t = steps[step].hl(); } catch (e) { }
    if (t) { t.classList.add('hl'); hlEls.push(t); }
  }
  Tut.update = function () {
    if (!on) return;
    if (!followUp && steps[step] && !tutorialEnc()) { var e = newExhibit(); if (e) exhibitId = e.id; }
    var guard = 0;
    while (on && steps[step] && guard++ < 4 && steps[step].done()) { advance(false); }
    if (on && steps[step] && wantMin() !== effMin) render();
    if (on && UI.updateUndo) UI.updateUndo();   // the Undo button stays up while its step is current
    if (on) highlight();
  };
  Tut.onResearch = function () { Tut.onCat(); };
  Tut.onBuyAmber = function () { flags.bought = true; Tut.onCat(); };
  Tut.onExtract = function () { flags.extracted = true; setTimeout(Tut.update, 30); };
  Tut.onUndo = function () { flags.undo = true; setTimeout(Tut.update, 30); };
  Tut.onModal = function (t) { if (t === 'power') flags.power = true; if (on) setTimeout(function () { Tut.update(); }, 30); };
  Tut.onCat = Tut.onTool = Tut.onSheet = Tut.onBuilt = function () { if (on) setTimeout(function () { Tut.update(); }, 30); };
})();


