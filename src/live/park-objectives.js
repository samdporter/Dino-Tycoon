// Optional Live-only park objectives. Reads the current client state; it never
// changes the park or saves objective completion separately from park state.
(function () {
  'use strict';
  var Z = window.Z = window.Z || {};
  var root = null, panel = null, launcher = null, timer = 0, started = false;
  var dismissed = false, hiddenKey = '', lastStructureSignature = '';
  var receiptKey = '', firstTicketReceipt = null;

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
  function buildGoals(s, openingProgress) {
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
    var income = openingProgress ? Number(openingProgress.tickets) > 0 : hasTicketIncome(s);
    var guests = openingProgress && openingProgress.guests != null ? Number(openingProgress.guests) > 0 : s.stats && Number(s.stats.guestsTotal) > 0;
    var eggs = s.research && Array.isArray(s.research.eggs) ? s.research.eggs : [];
    var firstEgg = !animals.length && eggs[0];
    var eggEnclosure = null;
    if (firstEgg && Z.Sim && typeof Z.Sim.enclosureAt === 'function') {
      try {
        var eggEnc = Z.Sim.enclosureAt(firstEgg.i, firstEgg.j);
        eggEnclosure = eggEnc && typeof eggEnc === 'object' ? eggEnc : enclosures.find(function (e) { return e && e.id === eggEnc; }) || null;
      } catch (e) {}
    }
    var eggHasConnectedView = !!(eggEnclosure && Array.isArray(eggEnclosure.viewTiles) && eggEnclosure.viewTiles.some(function (tile) {
      if (!Z.monoCtx || typeof Z.monoCtx.isParkConnected !== 'function') return false;
      try { return Z.monoCtx.isParkConnected(tile); } catch (e) { return false; }
    }));
    var eggNeedsPath = !!(firstEgg && eggEnclosure && !eggHasConnectedView);
    var firstAnimal = animals[0];
    var animalName = firstAnimal && (firstAnimal.name || (Z.DATA && Z.DATA.animals || []).find(function (a) { return a.id === firstAnimal.species; })?.name || firstAnimal.species);
    var main = [
      { id: 'habitat', title: 'Build a dinosaur habitat', detail: 'Open Build → Habitats → Fences, keep Enclosure mode on, and drag a 4×4 rectangle on land near the gate path.', done: enclosures.length > 0, action: 'fences' },
      { id: 'dinosaur', title: animals.length ? ('Your first dinosaur: ' + animalName) : 'Hatch your first dinosaur', detail: animals.length ? 'Your dinosaur is here. Give its enclosure a guest viewing path.' : firstEgg ? (eggNeedsPath ? (firstEgg.waiting ? 'Lay a path beside the egg’s enclosure and connect it to the gate route. The egg retries automatically when its hatch spot is valid.' : 'Lay a path beside the egg’s enclosure and connect it to the gate route. Viewing spots appear within three tiles.') : firstEgg.waiting ? 'This egg will retry automatically when it has a valid hatch spot.' : 'Egg incubating · about ' + Math.max(1, Math.ceil(Number(firstEgg.t))) + ' game hours left.') : 'Open Hatch, choose Dryosaurus, and hatch it inside your enclosure.', done: animals.length > 0, action: !firstEgg ? 'hatch' : eggNeedsPath ? 'paths' : null },
      { id: 'view', title: 'Give guests a clear view', detail: 'Lay a path beside the occupied enclosure and connect it to a guest route from the gate. Viewing spots appear within three tiles.', done: exhibitReady, action: 'paths' },
      { id: 'tickets', title: 'Welcome guests and earn ticket income', detail: s.open ? (openingProgress && !openingProgress.open ? 'Opening request sent · awaiting server confirmation.' : income ? 'Ticket income has been recorded.' : 'Gates are open. Let game time run for visitors; no ticket income has been recorded yet.') : 'Open the gates here, then let game time run for visitors.', done: guests && income, action: 'open' }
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
      if (Z.Sim && typeof Z.Sim.setOpen === 'function') Z.Sim.setOpen(true);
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
    close.type = 'button'; close.setAttribute('aria-label', 'Hide park objectives'); close.setAttribute('data-focus-key', 'hide');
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
    launcher.addEventListener('click', function () {
      dismissed = false;
      panel.dataset.userOpened = '1';
      writeHidden(hiddenKey, false);
      lastStructureSignature = '';
      update();
      panel._closeButton.focus();
    });
    root.appendChild(panel); root.appendChild(launcher);
    return { summary: summary, list: list, optional: optional, optionalTitle: optionalTitle };
  }
  function row(goal, n, active, parkOpen, choice) {
    var li = element('li', 'live-objective' + (goal.done ? ' is-done' : (active ? ' is-current' : '')));
    var copy = element('span', 'live-objective-copy');
    li.setAttribute('data-goal-id', goal.id);
    li._mark = element('span', 'live-objective-mark', goal.done ? '✓' : String(n + 1));
    li._mark.setAttribute('aria-hidden', 'true');
    copy.appendChild(li._title = element('strong', '', goal.title));
    copy.appendChild(li._detail = element('small', '', goal.detail));
    li._action = null;
    li.appendChild(li._mark); li.appendChild(copy);
    if (!goal.done && (active || choice) && goal.action && !(goal.action === 'open' && parkOpen)) {
      var go = element('button', 'live-objective-action', goal.action === 'open' ? (parkOpen ? 'Gates open' : 'Open gates') : goal.action === 'hatch' ? 'Open Hatch' : goal.action === 'paths' ? 'Open Paths' : goal.action === 'rides' ? 'Open Rides' : goal.action === 'facilities' ? 'Open Facilities' : 'Open Build tools');
      go.setAttribute('data-focus-key', 'action:' + goal.id);
      go.type = 'button'; go.addEventListener('click', function () { shortcut(goal.action); });
      li._action = go; li.appendChild(go);
    }
    return li;
  }
  function updateRow(li, goal) {
    if (li._title.textContent !== goal.title) li._title.textContent = goal.title;
    if (li._detail.textContent !== goal.detail) li._detail.textContent = goal.detail;
  }
  function update() {
    if (!panel || !Z.state) return;
    var s = Z.state, key = parkKey(s);
    if (key !== hiddenKey) { hiddenKey = key; dismissed = readHidden(key); }
    var openingProgress = Z.LiveBridge && typeof Z.LiveBridge.getParkOpeningProgress === 'function' ? Z.LiveBridge.getParkOpeningProgress() : null;
    if (key !== receiptKey) { receiptKey = key; firstTicketReceipt = null; }
    var goals = buildGoals(s, openingProgress), done = goals.complete;
    var receivedTickets = openingProgress ? Number(openingProgress.tickets) : Number(s.finance && s.finance.today && s.finance.today.tickets || 0);
    if (firstTicketReceipt == null && receivedTickets > 0) firstTicketReceipt = receivedTickets;
    var summary = s.open ? (openingProgress && !openingProgress.open ? 'Opening request sent · waiting for server confirmation.' : firstTicketReceipt > 0 ? 'Confirmed ticket income: £' + Math.round(firstTicketReceipt).toLocaleString('en-GB') + '.' : 'Gates are open · waiting for the first paying visitors.') : done === goals.main.length ? 'Opening milestones complete. Your park is ready.' : done + ' of ' + goals.main.length + ' opening milestones complete';
    var structureSignature = JSON.stringify([key, !!s.open, dismissed, goals.main.map(function (g, i) { return [g.id, !!g.done, g.action || '', i === goals.main.findIndex(function (x) { return !x.done; })]; }), goals.optional.map(function (g, i) { return [g.id, !!g.done, g.action || '', done === goals.main.length && i === goals.optional.findIndex(function (x) { return !x.done; })]; }), done === goals.main.length]);
    var view = panel._objectivesView;
    if (view.summary.textContent !== summary) view.summary.textContent = summary;
    if (structureSignature !== lastStructureSignature) {
      var active = panel.contains && document.activeElement && panel.contains(document.activeElement);
      var focusKey = active && document.activeElement.getAttribute && document.activeElement.getAttribute('data-focus-key');
      var scrollTop = panel.scrollTop || 0;
      lastStructureSignature = structureSignature;
      view.list.replaceChildren();
      view.rows = Object.create(null);
      var nextMain = goals.main.findIndex(function (g) { return !g.done; });
      var nextOptional = goals.optional.findIndex(function (g) { return !g.done; });
      goals.main.forEach(function (g, i) { var item = row(g, i, i === nextMain, !!s.open); view.rows[g.id] = item; view.list.appendChild(item); });
      view.optional.replaceChildren();
      goals.optional.forEach(function (g, i) { var item = row(g, i + goals.main.length, nextMain < 0 && i === nextOptional, !!s.open, true); view.rows[g.id] = item; view.optional.appendChild(item); });
      var optionalVisible = done === goals.main.length;
      view.optionalTitle.hidden = !optionalVisible;
      view.optional.hidden = !optionalVisible;
      var autoCollapse = done === goals.main.length;
      panel.hidden = dismissed || (autoCollapse && !panel.dataset.userOpened);
      launcher.hidden = !panel.hidden;
      launcher.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
      if (!panel.hidden) panel.dataset.userOpened = '1';
      panel.scrollTop = scrollTop;
      if (active && !panel.hidden) {
        var target = focusKey === 'hide' ? panel._closeButton : null;
        if (!target && focusKey) {
          var focusId = focusKey.slice('action:'.length);
          target = view.rows[focusId] && view.rows[focusId]._action;
        }
        (target || panel._closeButton).focus();
      }
    } else {
      goals.main.concat(goals.optional).forEach(function (g) { if (view.rows[g.id]) updateRow(view.rows[g.id], g); });
    }
  }
  function hide() {
    dismissed = true; writeHidden(hiddenKey, true); update();
    if (launcher && launcher.focus) launcher.focus();
  }
  function start() {
    if (started) return;
    root = document.getElementById('live-game-root');
    if (!root || !Z.LIVE_MODE) return;
    lastStructureSignature = '';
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
    lastStructureSignature = '';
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
