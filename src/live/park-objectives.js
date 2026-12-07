// Optional Live-only park objectives. Reads the current client state; it never
// changes the park or saves objective completion separately from park state.
(function () {
  'use strict';
  var Z = window.Z = window.Z || {};
  var root = null, panel = null, launcher = null, timer = 0, started = false;
  var dismissed = false, hiddenKey = '', lastSignature = '';

  function parkKey(s) {
    var id = s && s.liveIdentity;
    if (id && typeof id === 'object') id = id.parkId || id.id;
    return id == null ? '' : String(id);
  }
  function readHidden(key) {
    if (!key) return false;
    try { return window.localStorage.getItem('dino-live-objectives:hidden:' + key) === '1'; }
    catch (e) { return false; }
  }
  function writeHidden(key, value) {
    if (!key) return;
    try {
      if (value) window.localStorage.setItem('dino-live-objectives:hidden:' + key, '1');
      else window.localStorage.removeItem('dino-live-objectives:hidden:' + key);
    } catch (e) {}
  }
  function hasTicketIncome(s) {
    var today = s && s.finance && s.finance.today;
    if (today && Number(today.tickets) > 0) return true;
    return !!(s && s.finance && Array.isArray(s.finance.history) && s.finance.history.some(function (day) {
      return Number(day && day.tickets) > 0;
    }));
  }
  function rideCount(s) {
    var objects = s && Array.isArray(s.objects) ? s.objects : [];
    var buildings = (Z.DATA && Z.DATA.buildings) || [];
    return objects.filter(function (o) {
      if (!o || o.kind !== 'building') return false;
      var def = buildings.find(function (b) { return b.id === o.type; });
      var price = o.price == null ? (def && def.price) : o.price;
      if (!def || def.type !== 'ride' || Number(price) <= 0 || !connected(o) || o.broken === true || o.condition === 0) return false;
      if (def.coasterStation) {
        if (!Z.Coaster || typeof Z.Coaster.stationInfo !== 'function') return false;
        try { var station = Z.Coaster.stationInfo(o.id); return !!station && station.ready && !station.broken && !station.paused && station.condition > 0; }
        catch (e) { return false; }
      }
      return true;
    }).length;
  }
  function buildGoals(s) {
    s = s || {};
    var enclosures = Array.isArray(s.enclosures) ? s.enclosures : [];
    var animals = Array.isArray(s.animals) ? s.animals : [];
    var objects = Array.isArray(s.objects) ? s.objects : [];
    var exhibitReady = enclosures.some(function (e) {
      if (!e || !Array.isArray(e.animals) || !e.animals.length || !Array.isArray(e.viewTiles) || !e.viewTiles.length) return false;
      if (Z.monoCtx && typeof Z.monoCtx.isParkConnected === 'function' && !e.viewTiles.some(function (tile) {
        try { return Z.monoCtx.isParkConnected(tile); } catch (err) { return false; }
      })) return false;
      if (Z.Sim && typeof Z.Sim.enclosureReport === 'function') {
        try { var report = Z.Sim.enclosureReport(e.id); return !!report && report.animals > 0 && report.viewTiles > 0 && !report.noAccess; }
        catch (err) { return false; }
      }
      return true;
    });
    var income = hasTicketIncome(s);
    var guests = s.stats && Number(s.stats.guestsTotal) > 0;
    var main = [
      { id: 'habitat', title: 'Build a dinosaur habitat', detail: 'Open Build → Habitats → Fences, keep Enclosure mode on, and drag a small rectangle on land.', done: enclosures.length > 0, action: 'fences' },
      { id: 'dinosaur', title: 'Hatch your first dinosaur', detail: 'Open Hatch, choose Dryosaurus, and hatch it inside your enclosure. Eggs need a little game time.', done: animals.length > 0, action: 'hatch' },
      { id: 'view', title: 'Give guests a clear view', detail: 'Lay a path beside the occupied enclosure and connect it to a guest route from the gate. Viewing spots appear within three tiles.', done: exhibitReady, action: 'paths' },
      { id: 'tickets', title: 'Welcome guests and earn ticket income', detail: 'Open the gates from Company HQ, then let time run for your first paying visitors.', done: guests && income, action: 'open' }
    ];
    var toilets = objects.some(function (o) { return o && o.type === 'toilets' && connected(o); });
    var bin = objects.some(function (o) { return o && o.type === 'bin' && connected(o); });
    var optional = [
      { id: 'ride', title: 'Add your first attraction', detail: 'Build a ride, connect its entrance to a path, and set a ticket price.', done: rideCount(s) > 0, action: 'rides' },
      { id: 'amenities', title: 'Make the route more comfortable', detail: 'Connect a toilet and a bin to the paths near your guest areas.', done: toilets && bin, action: 'facilities' }
    ];
    return { main: main, optional: optional, complete: main.filter(function (g) { return g.done; }).length };
  }
  function connected(o) {
    if (Z.Sim && typeof Z.Sim.objectReport === 'function') {
      try { var report = Z.Sim.objectReport(o.id); if (report) return !!report.connected; } catch (e) {}
    }
    return false;
  }
  function element(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function shortcut(action) {
    if (action === 'open') {
      if (Z.LiveBridge && Z.LiveBridge.leavePark) Z.LiveBridge.leavePark();
      var open = document.getElementById('toggle-open');
      if (open) open.focus();
      return;
    }
    var UI = Z.UI;
    if (!UI || typeof UI.openCat !== 'function') return;
    var cat = action === 'fences' ? 'fences' : action === 'hatch' ? 'hatch' : action === 'paths' ? 'paths' : action === 'rides' ? 'themepark' : 'fac';
    try { UI.openCat(cat, true); } catch (e) { try { UI.openCat(cat); } catch (ignore) {} }
  }
  function makePanel() {
    panel = element('section', 'live-objectives-panel');
    panel.setAttribute('aria-label', 'Park objectives');
    var head = element('div', 'live-objectives-head');
    var title = element('div', 'live-objectives-title');
    title.appendChild(element('span', 'live-objectives-kicker', 'FIELD GUIDE'));
    title.appendChild(element('strong', '', 'Your first park day'));
    var close = element('button', 'live-objectives-dismiss', 'Hide');
    close.type = 'button'; close.setAttribute('aria-label', 'Hide park objectives');
    close.addEventListener('click', hide);
    head.appendChild(title); head.appendChild(close);
    var summary = element('div', 'live-objectives-summary');
    summary.setAttribute('role', 'status');
    summary.setAttribute('aria-live', 'polite');
    var list = element('ol', 'live-objectives-list');
    var optionalTitle = element('h3', 'live-objectives-subtitle', 'After opening');
    var optional = element('ul', 'live-objectives-list live-objectives-optional');
    panel.appendChild(head); panel.appendChild(summary); panel.appendChild(list); panel.appendChild(optionalTitle); panel.appendChild(optional);
    panel._closeButton = close;
    launcher = element('button', 'live-objectives-launcher', 'Field guide');
    launcher.type = 'button'; launcher.setAttribute('aria-expanded', 'false');
    launcher.addEventListener('click', function () { dismissed = false; panel.dataset.userOpened = '1'; writeHidden(hiddenKey, false); lastSignature = ''; update(); panel._closeButton.focus(); });
    root.appendChild(panel); root.appendChild(launcher);
    return { summary: summary, list: list, optional: optional, optionalTitle: optionalTitle };
  }
  function row(goal, n, active, parkOpen) {
    var li = element('li', 'live-objective' + (goal.done ? ' is-done' : (active ? ' is-current' : '')));
    var mark = element('span', 'live-objective-mark', goal.done ? '✓' : String(n + 1));
    mark.setAttribute('aria-hidden', 'true');
    var copy = element('span', 'live-objective-copy');
    copy.appendChild(element('strong', '', goal.title));
    copy.appendChild(element('small', '', goal.detail));
    li.appendChild(mark); li.appendChild(copy);
    if (!goal.done && active) {
      var go = element('button', 'live-objective-action', goal.action === 'open' ? (parkOpen ? 'Company HQ' : 'Open gates') : goal.action === 'hatch' ? 'Open Hatch' : goal.action === 'paths' ? 'Open Paths' : 'Open Build tools');
      go.type = 'button'; go.addEventListener('click', function () { shortcut(goal.action); });
      li.appendChild(go);
    }
    return li;
  }
  function update() {
    if (!panel || !Z.state) return;
    var s = Z.state, key = parkKey(s);
    if (key !== hiddenKey) { hiddenKey = key; dismissed = readHidden(key); }
    var goals = buildGoals(s), done = goals.complete;
    var signature = JSON.stringify([key, !!s.open, dismissed, goals.main.map(function (g) { return !!g.done; }), goals.optional.map(function (g) { return !!g.done; })]);
    if (signature === lastSignature) return;
    lastSignature = signature;
    var active = panel.contains && document.activeElement && panel.contains(document.activeElement);
    var view = panel._objectivesView;
    view.summary.textContent = done === goals.main.length ? 'First visitors are paying. Your park is open for business!' : done + ' of ' + goals.main.length + ' opening milestones complete';
    view.list.replaceChildren();
    var nextMain = goals.main.findIndex(function (g) { return !g.done; });
    var nextOptional = goals.optional.findIndex(function (g) { return !g.done; });
    goals.main.forEach(function (g, i) { view.list.appendChild(row(g, i, i === nextMain, !!s.open)); });
    view.optional.replaceChildren();
    goals.optional.forEach(function (g, i) { view.optional.appendChild(row(g, i + goals.main.length, nextMain < 0 && i === nextOptional, !!s.open)); });
    var optionalVisible = done === goals.main.length;
    view.optionalTitle.hidden = !optionalVisible;
    view.optional.hidden = !optionalVisible;
    var autoCollapse = done === goals.main.length;
    panel.hidden = dismissed || (autoCollapse && !panel.dataset.userOpened);
    launcher.hidden = !panel.hidden;
    launcher.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
    if (!panel.hidden) panel.dataset.userOpened = '1';
    if (active) {
      var target = panel.querySelector && panel.querySelector('.live-objective-action');
      (target || panel._closeButton).focus();
    }
  }
  function hide() {
    dismissed = true; writeHidden(hiddenKey, true); lastSignature = ''; update();
    if (launcher && launcher.focus) launcher.focus();
  }
  function start() {
    if (started) return;
    root = document.getElementById('live-game-root');
    if (!root || !Z.LIVE_MODE) return;
    lastSignature = '';
    started = true;
    var view = makePanel(); panel._objectivesView = view;
    update();
    timer = window.setInterval(update, 900);
  }
  function stop() {
    if (!started) return;
    started = false; window.clearInterval(timer); timer = 0;
    if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
    if (launcher && launcher.parentNode) launcher.parentNode.removeChild(launcher);
    panel = launcher = root = null;
    lastSignature = '';
  }
  function init() {
    if (!Z.LiveBridge || Z.LiveBridge._objectivesWrapped) return;
    var enter = Z.LiveBridge.enterPark, leave = Z.LiveBridge.leavePark;
    if (typeof enter !== 'function' || typeof leave !== 'function') return;
    Z.LiveBridge.enterPark = function () { var result = enter.apply(this, arguments); start(); return result; };
    Z.LiveBridge.leavePark = function () { stop(); return leave.apply(this, arguments); };
    Z.LiveBridge._objectivesWrapped = true;
  }
  Z.LiveObjectives = { init: init, start: start, stop: stop, update: update, buildGoals: buildGoals };
  init();
})();
