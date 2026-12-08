// ===== live-bridge.js =====
// Bridges the full single-player Dino Tycoon 3D engine/UI into live.html
// with optimistic local execution, stroke batching, sequential server sync,
// automatic rollback on rejection, and non-destructive snapshot reconciliation.
window.Z = window.Z || {};
(function () {
  'use strict';
  var Z = window.Z;

  var opts = {};
  var booted = false;
  var inPark = false;
  var hasLoadedSnapshot = false;
  var interceptorInstalled = false;
  var inLocalTick = false;
  var internalDepth = 0;
  var strokeDepth = 0;
  var strokeActions = [];
  var pointerActive = false;
  var windowPointerBound = false;

  var queue = [];
  var inFlight = false;
  var sliderTimer = null;
  var lastServerCheckpoint = null;
  var parkOpeningProgress = null;
  var lastTicks = 0;
  var commandEpoch = 0;
  var selectedTile = null;

  var rafId = 0;
  var lastFrameMs = 0;

  var worldEl = null;
  var rootEl = null;
  var hqBtnEl = null;
  var hqBadgeEl = null;
  var hqBadgeCount = 0;

  var settings = { sound: true, quality: 'auto', shadows: true, impostors: false };
  var graphics = null;

  function toTileList(tiles) {
    if (!Array.isArray(tiles)) return [];
    var N = Z.N || 56;
    return tiles.map(function (t) {
      if (typeof t === 'number') return t;
      return t.i + t.j * N;
    });
  }

  function hasDryArg(args) {
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      if (a && typeof a === 'object' && !Array.isArray(a) && a.dry) return true;
    }
    return false;
  }

  function toast(msg, kind) {
    if (Z.UI && Z.UI.toast) Z.UI.toast(msg, kind || 'info');
    else if (opts.onToast) opts.onToast(msg, kind === 'bad');
  }

  function setupMainShim() {
    var UI = Z.UI || {};
    graphics = Z.createGraphicsQuality
      ? Z.createGraphicsQuality(settings, UI, function () {})
      : {
          getQuality: function () { return settings.quality; },
          setQuality: function (q) { settings.quality = q; },
          getSettings: function () { return Object.assign({ detail: 1.5, farScale: 1.15, budget: 3200, prCap: 2 }, settings); },
          setSetting: function (k, v) { settings[k] = v; },
          apply: function () {},
          frame: function () {}
        };

    Z.Main = {
      playing: false,
      getQuality: graphics.getQuality,
      setQuality: graphics.setQuality,
      getGraphicsSettings: graphics.getSettings,
      setGraphicsSetting: graphics.setSetting,
      saveSettings: function () {
        if (Z.Audio && Z.Audio.enabled) settings.sound = Z.Audio.enabled();
      },
      pref: function (k, v) {
        if (v === undefined) return settings[k];
        settings[k] = v;
        return v;
      },
      save: function () { return Promise.resolve(true); },
      hasSave: function () { return false; },
      exportSave: function () { toast('Live parks are saved automatically on the server.', 'info'); },
      chooseImport: function () { toast('Manage worlds from Company HQ.', 'info'); },
      importSave: function () { return Promise.resolve(false); },
      showTitle: function () { returnToHQ(); },
      toTitle: function () { returnToHQ(); },
      openSetup: function () { returnToHQ(); },
      newGame: function () { returnToHQ(); }
    };
  }

  function registerIndustryCategory() {
    var UI = Z.UI;
    if (!UI) return;
    UI.extraCats = UI.extraCats || [];
    if (!UI.extraCats.some(function (c) { return c.id === 'industry'; })) {
      var ids = ['live_freight_depot', 'live_cold_store', 'live_livestock_terminal', 'live_trade_office'];
      UI.extraCats.push({
        id: 'industry',
        name: 'Industry',
        icon: 'coin',
        items: function () {
          var buildings = (Z.DATA && Z.DATA.buildings) || [];
          return ids.map(function (id) {
            var d = UI.byId ? UI.byId(buildings, id) : buildings.filter(function (b) { return b.id === id; })[0];
            if (!d) return null;
            return { kind: 'building', id: id, name: d.name, cost: d.cost, def: d, star: d.star || 0, fp: [d.w || 1, d.h || 1] };
          }).filter(Boolean);
        }
      });
    }
    if (Array.isArray(UI.GROUPS) && !UI.GROUPS.some(function (g) { return g.id === 'g_industry'; })) {
      var bullIdx = -1;
      for (var i = 0; i < UI.GROUPS.length; i++) {
        if (UI.GROUPS[i].id === 'g_bull') { bullIdx = i; break; }
      }
      var grp = { id: 'g_industry', name: 'Industry', icon: 'coin', cats: ['industry'] };
      if (bullIdx >= 0) UI.GROUPS.splice(bullIdx, 0, grp);
      else UI.GROUPS.push(grp);
    }
  }

  function suppressTutorial() {
    var UI = Z.UI;
    if (!UI || !UI.Tutorial) return;
    UI.Tutorial.startIfNew = function () {};
    UI.Tutorial.restart = function () {};
    UI.Tutorial.active = function () { return false; };
    UI.Tutorial.wantsUndo = function () { return false; };
    UI.Tutorial.update = function () {};
    if (UI.el && UI.el.tut) UI.el.tut.classList.remove('on');
  }

  function customizeHud() {
    var UI = Z.UI;
    if (!UI || !UI.el) return;
    var el = UI.el;

    // Lock speed controls to Live 1x
    UI.setSpeed = function () { if (Z.state) Z.state.speed = 1; };
    if (Z.Sim) {
      Z.Sim.setSpeed = function () { if (Z.state) Z.state.speed = 1; };
      Z.Sim.canUndo = function () { return { count: 0, label: '', refund: 0 }; };
      Z.Sim.undo = function () { return { ok: false, msg: 'Undo is unavailable in Live mode.' }; };
    }
    if (el.speed) {
      el.speed.classList.add('live-speed');
      el.speed.innerHTML = '';
      var badge = document.createElement('span');
      badge.className = 'live-badge';
      badge.title = 'World time runs at Live 1× speed';
      var dot = document.createElement('i');
      dot.className = 'live-dot';
      dot.setAttribute('aria-hidden', 'true');
      badge.appendChild(dot);
      badge.appendChild(document.createTextNode('LIVE 1×'));
      el.speed.appendChild(badge);
    }
    if (el.undo) el.undo.style.display = 'none';

    // Inject Company HQ button into HUD row 2
    if (!document.getElementById('live-hq-btn') && el.hud) {
      var r2 = el.hud.querySelector('.hud-row.r2') || el.hud;
      hqBtnEl = document.createElement('button');
      hqBtnEl.type = 'button';
      hqBtnEl.id = 'live-hq-btn';
      hqBtnEl.className = 'pill';
      hqBtnEl.setAttribute('aria-label', 'Return to Company HQ');
      hqBtnEl.appendChild(document.createTextNode('Company HQ'));

      hqBadgeEl = document.createElement('span');
      hqBadgeEl.id = 'live-hq-badge';
      hqBadgeEl.className = 'live-hq-badge';
      hqBadgeEl.hidden = hqBadgeCount <= 0;
      if (hqBadgeCount > 0) hqBadgeEl.textContent = String(hqBadgeCount);
      hqBtnEl.appendChild(hqBadgeEl);

      hqBtnEl.addEventListener('click', function () {
        if (UI.snd) UI.snd('click');
        returnToHQ();
      });
      r2.appendChild(hqBtnEl);
    }
  }

  function installTileSelectionTracker() {
    if (!worldEl || worldEl._liveTileTracked) return;
    worldEl._liveTileTracked = true;
    var down = null;
    worldEl.addEventListener('pointerdown', function (e) {
      pointerActive = true;
      if (e.button === 0) down = { id: e.pointerId, x: e.clientX, y: e.clientY };
    }, true);
    if (!windowPointerBound && typeof window !== 'undefined' && window.addEventListener) {
      windowPointerBound = true;
      window.addEventListener('pointerup', function (e) {
        pointerActive = false;
        if (!down || down.id !== e.pointerId || e.button !== 0) { down = null; return; }
        var dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        down = null;
        var insideWorld = !e.target || e.target === worldEl || (worldEl.contains && worldEl.contains(e.target));
        if (insideWorld && dist <= 9 && Z.World && Z.World.pickGround) {
          var gp = Z.World.pickGround(e.clientX, e.clientY);
          if (gp && Number.isInteger(gp.i) && Number.isInteger(gp.j)) {
            selectedTile = { i: gp.i, j: gp.j, edge: gp.edge };
          }
        }
      }, true);
      window.addEventListener('pointercancel', function () {
        pointerActive = false;
        down = null;
      }, true);
    }
  }

  function returnToHQ() {
    if (Z.LiveBridge && Z.LiveBridge.leavePark) Z.LiveBridge.leavePark();
    if (typeof opts.onReturnToHQ === 'function') opts.onReturnToHQ();
  }

  function captureViewAndUiState() {
    var UI = Z.UI || {};
    var cam = Z.World && Z.World.cam;
    var sv = (Z.World && Z.World.svInfo && Z.World.isStreetView && Z.World.isStreetView()) ? Z.World.svInfo() : null;
    var modalTab = null;
    if (UI.modalOpen && UI.modalOpen()) {
      var activeTabEl = (typeof document !== 'undefined' && document.querySelector) ? document.querySelector('#mtabs button.on') : null;
      modalTab = (UI.Screens && UI.Screens.currentTab && UI.Screens.currentTab()) || (activeTabEl && activeTabEl.dataset && activeTabEl.dataset.t) || 'ov';
    }
    return {
      cam: cam ? { tx: cam.target.x, tz: cam.target.z, dist: cam.dist, yaw: cam.yaw, pitch: cam.pitch } : null,
      sv: sv && sv.on ? { on: true, x: sv.x, z: sv.z, yaw: sv.yaw } : null,
      follow: (Z.World && Z.World.isFollowing) ? Z.World.isFollowing() : null,
      modalTab: modalTab,
      cat: UI.cat || null,
      tool: UI.tool ? Object.assign({}, UI.tool) : null,
      sel: (!UI.tool && UI.Panel && UI.Panel.isOpen && UI.Panel.isOpen() && UI.sel) ? Object.assign({}, UI.sel) : null
    };
  }

  function restoreViewAndUiState(saved) {
    if (!saved) return;
    var UI = Z.UI || {};
    if (saved.cam && Z.World && Z.World.cam) {
      Z.World.cam.target.x = saved.cam.tx;
      Z.World.cam.target.z = saved.cam.tz;
      Z.World.cam.dist = saved.cam.dist;
      Z.World.cam.yaw = saved.cam.yaw;
      Z.World.cam.pitch = saved.cam.pitch;
      if (Z.World.snapCamera) Z.World.snapCamera();
    }
    if (saved.follow && Z.World && Z.World.follow) {
      try { Z.World.follow(saved.follow.kind, saved.follow.id); } catch (e) {}
    }
    if (saved.sv && saved.sv.on && Z.World && Z.World.setStreetView) {
      try { Z.World.setStreetView(true, saved.sv.x, saved.sv.z, saved.sv.yaw); } catch (e) {}
    }
    if (saved.tool && UI.Tools) {
      if (saved.cat && UI.openCat) UI.openCat(saved.cat, true);
      UI.Tools.start(Object.assign({}, saved.tool));
      if (UI.tool) {
        Object.assign(UI.tool, saved.tool);
        if (UI.Tools.refresh) UI.Tools.refresh();
      }
    } else if (saved.cat && UI.openCat) {
      UI.openCat(saved.cat, true);
    }
    if (saved.sel && UI.Panel && !UI.tool) {
      try { UI.Panel.open(saved.sel.kind, saved.sel.id); } catch (e) {}
    }
    if (saved.modalTab && !saved.sv && UI.openModal) {
      try { UI.openModal(saved.modalTab); } catch (e) {}
    }
  }

  function loadCheckpointRaw(jsonStr, preserveView) {
    if (!Z.Sim || !jsonStr) return false;
    var saved = preserveView ? captureViewAndUiState() : null;
    internalDepth++;
    var ok = false;
    try {
      ok = Z.Sim.load(jsonStr);
      if (ok && Z.state) Z.state.speed = 1;
    } finally {
      internalDepth--;
    }
    if (ok && preserveView) restoreViewAndUiState(saved);
    return ok;
  }

  function focusParkCenter() {
    if (!Z.World || !Z.World.cam) return;
    var c = Z.World.cam, m = Z.state && Z.state.map, T = Z.TILE || 2, curN = Z.N || 56;
    var i0 = m ? m.i0 : 0, j0 = m ? m.j0 : 0, i1 = m ? m.i1 : curN - 1, j1 = m ? m.j1 : curN - 1;
    var w = i1 - i0 + 1, hh = j1 - j0 + 1, big = Math.max(w, hh, 24) / 56;
    c.target.x = (i0 + w / 2) * T;
    c.target.z = (j0 + hh * 0.6) * T;
    var maxD = Math.max(150, curN * T * 1.1);
    c.dist = Math.min(maxD, ((Z.UI && Z.UI.narrow && Z.UI.narrow()) ? 76 : 70) * Math.max(0.6, big));
    c.yaw = 0.15;
    c.pitch = 0.9;
    if (Z.World.snapCamera) Z.World.snapCamera();
  }

  var PATCH_FIELDS = [
    'money', 'loan', 'loans', 'research', 'finance',
    'liveIndustry', 'liveCommodities', 'liveVisits', 'livePacing',
    'liveRegion', 'liveIdentity', 'liveEspionage', 'open', 'ticketPrice', 'marketing',
    'goals', 'news', 'nextId', 'nextEncId', 'day', 'time', 'hour',
    'rating', 'reputation', 'unlocked', 'stats', 'weather', 'activeEvents',
    'panic', 'messages'
  ];
  var OPTIONAL_PATCH_FIELDS = {
    liveIndustry: true,
    liveCommodities: true,
    liveVisits: true,
    livePacing: true,
    liveRegion: true,
    liveEspionage: true,
    hour: true
  };
  var STRUCTURAL_ARRAYS = [
    'terrain', 'path', 'fenceX', 'fenceZ', 'tileObj', 'ditch',
    'rail', 'coasterRail', 'coasterElev', 'coasterSpec', 'elev'
  ];

  function cloneValue(v) {
    if (v === null || typeof v !== 'object') return v;
    return JSON.parse(JSON.stringify(v));
  }

  function sameEntityIds(localList, remoteList) {
    var a = Array.isArray(localList) ? localList : [];
    var b = Array.isArray(remoteList) ? remoteList : [];
    if (a.length !== b.length) return false;
    for (var k = 0; k < a.length; k++) {
      var la = a[k], rb = b[k];
      if ((la && la.id) !== (rb && rb.id)) return false;
    }
    return true;
  }

  function hasStructuralMismatch(local, remote) {
    if (!local || !remote) return true;
    if ((local.gridN || 56) !== (remote.gridN || 56)) return true;
    if (local.map && remote.map) {
      if (local.map.id !== remote.map.id || local.map.i0 !== remote.map.i0 || local.map.j0 !== remote.map.j0 ||
          local.map.i1 !== remote.map.i1 || local.map.j1 !== remote.map.j1) return true;
    }
    if (!sameEntityIds(local.objects, remote.objects)) return true;
    if (!sameEntityIds(local.enclosures, remote.enclosures)) return true;
    if (!sameEntityIds(local.animals, remote.animals)) return true;
    if (!sameEntityIds(local.staff, remote.staff)) return true;
    var localEggs = local.research && local.research.eggs;
    var remoteEggs = remote.research && remote.research.eggs;
    if (!sameEntityIds(localEggs, remoteEggs)) return true;
    var localHyb = local.research && Array.isArray(local.research.hybrids) ? local.research.hybrids.length : 0;
    var remoteHyb = remote.research && Array.isArray(remote.research.hybrids) ? remote.research.hybrids.length : 0;
    if (localHyb !== remoteHyb) return true;
    if (((local.mono && local.mono.trains) ? local.mono.trains.length : 0) !== ((remote.mono && remote.mono.trains) ? remote.mono.trains.length : 0)) return true;
    if (((local.coaster && local.coaster.trains) ? local.coaster.trains.length : 0) !== ((remote.coaster && remote.coaster.trains) ? remote.coaster.trains.length : 0)) return true;
    if (((local.safari && local.safari.veh) ? local.safari.veh.length : 0) !== ((remote.safari && remote.safari.veh) ? remote.safari.veh.length : 0)) return true;
    if (((local.safari && local.safari.routes) ? local.safari.routes.length : 0) !== ((remote.safari && remote.safari.routes) ? remote.safari.routes.length : 0)) return true;
    if (Z.packArray) {
      for (var i = 0; i < STRUCTURAL_ARRAYS.length; i++) {
        var key = STRUCTURAL_ARRAYS[i];
        var rv = remote[key];
        var lv = local[key];
        if (rv && rv.__t && typeof rv.d === 'string' && lv && ArrayBuffer.isView(lv)) {
          if (Z.packArray(lv).d !== rv.d) return true;
        }
      }
    }
    return false;
  }

  function syncEntityScalars(local, remote) {
    var k, a, b;
    if (Array.isArray(local.objects) && Array.isArray(remote.objects)) {
      for (k = 0; k < local.objects.length; k++) {
        a = local.objects[k]; b = remote.objects[k];
        if (!a || !b || a.id !== b.id) continue;
        if (b.price !== undefined) a.price = b.price; else delete a.price;
        if (b.liveCommercial !== undefined) a.liveCommercial = b.liveCommercial;
        if (b.fare !== undefined) a.fare = b.fare;
        if (b.free !== undefined) a.free = b.free;
        if (b.paused !== undefined) a.paused = b.paused;
      }
    }
    if (Array.isArray(local.enclosures) && Array.isArray(remote.enclosures)) {
      for (k = 0; k < local.enclosures.length; k++) {
        a = local.enclosures[k]; b = remote.enclosures[k];
        if (!a || !b || a.id !== b.id) continue;
        a.name = b.name;
        a.auto = b.auto;
        a.breach = b.breach;
        a.breachCrew = b.breachCrew;
        a.breachFix = b.breachFix;
      }
    }
    if (Array.isArray(local.animals) && Array.isArray(remote.animals)) {
      for (k = 0; k < local.animals.length; k++) {
        a = local.animals[k]; b = remote.animals[k];
        if (!a || !b || a.id !== b.id) continue;
        a.name = b.name;
        a.pregnant = b.pregnant;
        a.sick = b.sick;
        a.injured = b.injured;
      }
    }
  }

  function rememberServerCheckpoint(checkpoint, serialized) {
    lastServerCheckpoint = serialized || JSON.stringify(checkpoint);
    var state = checkpoint.s;
    var finance = state && state.finance;
    var tickets = Number(finance && finance.today && finance.today.tickets) || 0;
    var history = finance && finance.history;
    if (Array.isArray(history)) {
      tickets += history.reduce(function (sum, day) { return sum + (Number(day && day.tickets) || 0); }, 0);
    }
    parkOpeningProgress = state ? {
      open: !!state.open,
      tickets: tickets,
      guests: Number(state.stats && state.stats.guestsTotal) || 0
    } : null;
  }

  function reconcileSnapshot(checkpoint, meta, rOpts) {
    if (!checkpoint) return false;
    var cpObj, cpStr;
    try {
      cpObj = typeof checkpoint === 'string' ? JSON.parse(checkpoint) : checkpoint;
      cpStr = typeof checkpoint === 'string' ? checkpoint : JSON.stringify(checkpoint);
    } catch (e) {
      return false;
    }
    if (!cpObj || !cpObj.s) return false;

    var forceReload = !!(rOpts && rOpts.forceReload);
    var firstLoad = !hasLoadedSnapshot || !!(rOpts && rOpts.firstLoad);
    var reqEpoch = (rOpts && typeof rOpts.commandEpoch === 'number')
      ? rOpts.commandEpoch
      : (meta && typeof meta.commandEpoch === 'number' ? meta.commandEpoch : null);

    if (!firstLoad && !forceReload) {
      if (meta && typeof meta.ticks === 'number' && meta.ticks < lastTicks) return false;
      if (reqEpoch !== null && reqEpoch !== commandEpoch) return false;
    }

    if (meta && typeof meta.ticks === 'number') lastTicks = meta.ticks;
    rememberServerCheckpoint(cpObj, cpStr);
    hasLoadedSnapshot = true;

    if (firstLoad || forceReload || !Z.state || hasStructuralMismatch(Z.state, cpObj.s)) {
      loadCheckpointRaw(cpStr, booted && !firstLoad);
      if (booted) {
        suppressTutorial();
        if (firstLoad) focusParkCenter();
        if (Z.UI && Z.UI.update) Z.UI.update(0.25);
      }
      return true;
    }

    // In-place authoritative patch without emitting 'reset'
    var remote = cpObj.s;
    for (var i = 0; i < PATCH_FIELDS.length; i++) {
      var field = PATCH_FIELDS[i];
      if (remote[field] !== undefined) {
        Z.state[field] = cloneValue(remote[field]);
      } else if (OPTIONAL_PATCH_FIELDS[field]) {
        delete Z.state[field];
      }
    }
    Z.state.speed = 1;
    syncEntityScalars(Z.state, remote);
    if (booted) {
      suppressTutorial();
      if (Z.UI && Z.UI.update) Z.UI.update(0.25);
    }
    return true;
  }

  function rollbackToServerCheckpoint(reason) {
    clearTimeout(sliderTimer);
    sliderTimer = null;
    queue.length = 0;
    commandEpoch++;
    if (lastServerCheckpoint) {
      loadCheckpointRaw(lastServerCheckpoint, booted);
      if (Z.UI && Z.UI.update) Z.UI.update(0.25);
    }
    toast(reason || 'Action rejected by server.', 'bad');
  }

  function isSliderAction(action) {
    return action && (
      action.type === 'setTicketPrice' ||
      action.type === 'setPrice' ||
      action.type === 'monorailSetFare' ||
      action.type === 'safariSetFare' ||
      action.type === 'boatsSetFare'
    );
  }

  function sliderKey(action) {
    return action.type + ':' + (action.objectId || action.stationId || action.depotId || action.pierId || '');
  }

  function enqueueAction(action) {
    commandEpoch++;
    if (isSliderAction(action)) {
      var key = sliderKey(action);
      for (var i = queue.length - 1; i >= 0; i--) {
        if (queue[i].sliderKey === key) {
          queue[i].action = action;
          clearTimeout(sliderTimer);
          sliderTimer = setTimeout(pumpQueue, 120);
          return;
        }
      }
      queue.push({ action: action, sliderKey: key });
      clearTimeout(sliderTimer);
      sliderTimer = setTimeout(pumpQueue, 120);
      return;
    }
    queue.push({ action: action });
    pumpQueue();
  }

  function enqueueStrokeActions(actions) {
    if (!actions.length) return;
    if (actions.length === 1) {
      enqueueAction(actions[0]);
      return;
    }
    for (var i = 0; i < actions.length; i += 200) {
      enqueueAction({ type: 'batch', actions: actions.slice(i, i + 200) });
    }
  }

  function pumpQueue() {
    if (inFlight || !queue.length) return;
    if (typeof opts.sendCommand !== 'function') {
      queue.length = 0;
      return;
    }
    var item = queue.shift();
    inFlight = true;
    Promise.resolve()
      .then(function () { return opts.sendCommand(item.action); })
      .then(function (response) {
        inFlight = false;
        var res = response && response.result ? response.result : response;
        if (!res || res.ok === false) {
          if (response && response.ownPark) {
            rememberServerCheckpoint(response.ownPark);
            if (typeof response.ticks === 'number') lastTicks = response.ticks;
          }
          var reason = (res && (res.reason || res.msg)) || 'Action rejected by server.';
          rollbackToServerCheckpoint(reason);
          return;
        }
        var hasPartialFailure = typeof res.failed === 'number' && res.failed > 0;
        if (hasPartialFailure) {
          var applied = typeof res.applied === 'number' ? res.applied : 0;
          toast('Partial action failure: ' + applied + ' applied, ' + res.failed + ' rejected by server.', 'bad');
        }
        if (response && response.ownPark) {
          rememberServerCheckpoint(response.ownPark);
          if (typeof response.ticks === 'number') lastTicks = response.ticks;
        }
        if (Z.LiveFX && typeof Z.LiveFX.trigger === 'function') {
          var confirmedFx = fxSpecForAction(item.action);
          if (confirmedFx) Z.LiveFX.trigger(confirmedFx.kind, confirmedFx.payload);
        }
        commandEpoch++;
        if (queue.length) {
          pumpQueue();
        } else if (strokeDepth === 0 && !pointerActive && lastServerCheckpoint) {
          reconcileSnapshot(lastServerCheckpoint, { ticks: lastTicks }, {
            source: 'commandAck',
            forceReload: hasPartialFailure
          });
        }
      })
      .catch(function (err) {
        inFlight = false;
        if (err && err.ownPark) {
          rememberServerCheckpoint(err.ownPark);
          if (typeof err.ticks === 'number') lastTicks = err.ticks;
        }
        rollbackToServerCheckpoint((err && err.message) || 'Network error — action reverted.');
      });
  }

  var FX_HQ_MESSAGES = {
    freightDepart: 'Cargo truck departing! Click Enter My Park to watch.',
    freightArrive: 'Cargo truck arriving at park gate! Click Enter My Park to watch.',
    expeditionDepart: 'Expedition jeep departing! Click Enter My Park to watch.',
    dinoTransport: 'Armored dino transport dispatched! Click Enter My Park to watch.',
    crateDrop: 'Supply crate inbound! Click Enter My Park to watch.',
    sabotage: 'Sabotage alert in park! Click Enter My Park to inspect.',
    spyCaught: 'Spy intercepted at park perimeter! Click Enter My Park to inspect.',
    celebration: 'Park milestone reached! Click Enter My Park to celebrate.'
  };

  function fxSpecForAction(action) {
    if (!action || !action.type) return null;
    switch (action.type) {
      case 'researchExpedition':
        return { kind: 'expeditionDepart', payload: { site: action.site, label: 'EXPEDITION LAUNCHED!' } };
      case 'researchBuyLot':
        return { kind: 'crateDrop', payload: { label: 'AMBER LOT!' } };
      case 'researchEquipment':
        return { kind: 'crateDrop', payload: { label: 'LAB UPGRADE!' } };
      case 'addAnimal':
        return { kind: 'dinoTransport', payload: { direction: 'arrive', species: action.species, i: action.i, j: action.j, label: 'DINO ARRIVED!' } };
      case 'sellAnimal':
        return { kind: 'dinoTransport', payload: { direction: 'depart', animalId: action.animalId, label: 'DINO DISPATCHED!' } };
      case 'buyFreightVehicle':
        return { kind: 'freightDepart', payload: { label: 'NEW FREIGHT TRUCK!' } };
      default:
        return null;
    }
  }

  function triggerFx(kind, payload) {
    var ok = false;
    if (Z.LiveFX && typeof Z.LiveFX.trigger === 'function') {
      ok = !!Z.LiveFX.trigger(kind, payload);
    }
    if (!inPark && !(payload && payload.silent)) {
      var msg = (payload && payload.hqMessage) || FX_HQ_MESSAGES[kind];
      if (msg && typeof opts.onToast === 'function') {
        opts.onToast(msg, kind === 'sabotage');
      }
    }
    return ok;
  }

  function recordAction(action) {
    if (!action) return;
    if (strokeDepth > 0) strokeActions.push(action);
    else enqueueAction(action);
  }

  function wrapMethod(target, name, buildAction, options) {
    if (!target || typeof target[name] !== 'function') return;
    var orig = target[name];
    target[name] = function () {
      var args = Array.prototype.slice.call(arguments);
      if (inLocalTick || internalDepth > 0 || !hasLoadedSnapshot || hasDryArg(args)) {
        return orig.apply(this, args);
      }
      if (options && options.preArgs) args = options.preArgs(args);
      internalDepth++;
      var res;
      try {
        res = orig.apply(this, args);
      } finally {
        internalDepth--;
      }
      if (res === false || (res && typeof res === 'object' && res.ok === false)) {
        return res;
      }
      var action = buildAction(args, res);
      if (action) recordAction(action);
      return res;
    };
  }

  function installInterceptor() {
    if (interceptorInstalled || !Z.Sim) return;
    interceptorInstalled = true;

    var origBegin = Z.Sim.beginStroke;
    var origEnd = Z.Sim.endStroke;
    Z.Sim.beginStroke = function (label) {
      if (!inLocalTick && internalDepth === 0 && hasLoadedSnapshot) {
        strokeDepth++;
        if (strokeDepth === 1) strokeActions = [];
      }
      return origBegin ? origBegin.apply(this, arguments) : undefined;
    };
    Z.Sim.endStroke = function () {
      var r = origEnd ? origEnd.apply(this, arguments) : undefined;
      if (!inLocalTick && internalDepth === 0 && hasLoadedSnapshot && strokeDepth > 0) {
        strokeDepth--;
        if (strokeDepth === 0) {
          var actions = strokeActions;
          strokeActions = [];
          enqueueStrokeActions(actions);
        }
      }
      return r;
    };

    // Core Z.Sim mutations
    wrapMethod(Z.Sim, 'placePath', function (a) {
      return { type: 'placePath', i: a[0], j: a[1], path: a[2] };
    });
    wrapMethod(Z.Sim, 'placeFence', function (a) {
      return { type: 'placeFence', edge: { axis: a[0].axis, i: a[0].i, j: a[0].j }, fence: a[1] };
    });
    wrapMethod(Z.Sim, 'removeFence', function (a) {
      return { type: 'removeFence', edge: { axis: a[0].axis, i: a[0].i, j: a[0].j } };
    });
    wrapMethod(Z.Sim, 'paintTerrain', function (a) {
      return { type: 'paintTerrain', i: a[0], j: a[1], terrain: a[2], radius: a[3] || 0 };
    });
    wrapMethod(Z.Sim, 'terraform', function (a) {
      var o = a[4] && typeof a[4] === 'object' ? a[4] : {};
      var act = { type: 'terraform', i: a[0], j: a[1], mode: a[2], radius: Math.min(3, Math.max(0, Math.round(a[3] || 0))) };
      if (o.sharp != null) act.sharp = !!o.sharp;
      if (o.target != null) act.target = o.target;
      return act;
    }, {
      preArgs: function (a) {
        if (typeof a[3] === 'number' && a[3] > 3) a[3] = 3;
        return a;
      }
    });
    wrapMethod(Z.Sim, 'placeObject', function (a) {
      return { type: 'placeObject', object: a[0], i: a[1], j: a[2], rotation: a[3] || 0 };
    });
    wrapMethod(Z.Sim, 'bulldoze', function (a) {
      return { type: 'bulldoze', i: a[0], j: a[1] };
    });
    wrapMethod(Z.Sim, 'addAnimal', function (a) {
      return { type: 'addAnimal', species: a[0], i: a[1], j: a[2] };
    });
    wrapMethod(Z.Sim, 'sellAnimal', function (a) {
      return { type: 'sellAnimal', animalId: a[0] };
    });
    wrapMethod(Z.Sim, 'moveAnimal', function (a) {
      return { type: 'moveAnimal', animalId: a[0], i: a[1], j: a[2] };
    });
    wrapMethod(Z.Sim, 'renameEnclosure', function (a) {
      return { type: 'renameEnclosure', enclosureId: a[0], name: a[1] };
    });
    wrapMethod(Z.Sim, 'renameAnimal', function (a) {
      return { type: 'renameAnimal', animalId: a[0], name: a[1] };
    });
    wrapMethod(Z.Sim, 'hireStaff', function (a) {
      var act = { type: 'hireStaff', staff: a[0] };
      if (typeof a[1] === 'number' && typeof a[2] === 'number') {
        act.i = a[1];
        act.j = a[2];
      }
      return act;
    });
    wrapMethod(Z.Sim, 'fireStaff', function (a) {
      return { type: 'fireStaff', staffId: a[0] };
    });
    wrapMethod(Z.Sim, 'setOpen', function (a) {
      return { type: 'setOpen', open: !!a[0] };
    });
    wrapMethod(Z.Sim, 'setTicketPrice', function (a) {
      return { type: 'setTicketPrice', price: Math.round(a[0]) };
    });
    wrapMethod(Z.Sim, 'setPrice', function (a) {
      return { type: 'setPrice', objectId: a[0], price: a[1] };
    });
    wrapMethod(Z.Sim, 'takeLoan', function (a) {
      return { type: 'takeLoan', amount: a[0] };
    });
    wrapMethod(Z.Sim, 'repayLoan', function (a) {
      var act = { type: 'repayLoan' };
      if (a[0] != null) act.amount = a[0];
      if (a[1] && a[1].loanId != null) act.loanId = a[1].loanId;
      return act;
    });
    wrapMethod(Z.Sim, 'startMarketing', function () {
      return { type: 'startMarketing' };
    });
    wrapMethod(Z.Sim, 'callFenceCrew', function (a) {
      return { type: 'callFenceCrew', enclosureId: a[0] };
    });
    wrapMethod(Z.Sim, 'callLabDecon', function () {
      return { type: 'callLabDecon' };
    });

    if (Z.News) {
      wrapMethod(Z.News, 'respond', function (a) {
        return { type: 'newsRespond', storyId: a[0], optionId: a[1] };
      });
    }

    // Research mutations
    var R = Z.Sim.research;
    if (R) {
      wrapMethod(R, 'buyLot', function (a) { return { type: 'researchBuyLot', lotId: a[0] }; });
      wrapMethod(R, 'startExtraction', function (a) {
        var staffId = (a[1] && typeof a[1] === 'object') ? null : a[1];
        var optsObj = (a[1] && typeof a[1] === 'object') ? a[1] : a[2];
        var act = { type: 'researchExtract', sampleId: a[0] };
        if (staffId != null) act.staffId = staffId;
        if (optsObj && optsObj.useReagent) act.useReagent = true;
        return act;
      });
      wrapMethod(R, 'startExpedition', function (a) { return { type: 'researchExpedition', site: a[0] }; });
      wrapMethod(R, 'buyEquipment', function (a) { return { type: 'researchEquipment', equipment: a[0] }; });
      wrapMethod(R, 'hireScientist', function (a) { return { type: 'researchHire', candidateId: a[0] }; });
      wrapMethod(R, 'cancelJob', function (a) { return { type: 'researchCancel', jobId: a[0] }; });
      wrapMethod(R, 'setFocus', function (a) { return { type: 'researchFocus', species: a[0] }; });
      wrapMethod(R, 'startSplice', function (a) {
        var staffId = (a[2] && typeof a[2] === 'object') ? null : a[2];
        var optsObj = (a[2] && typeof a[2] === 'object') ? a[2] : a[3];
        var act = { type: 'researchSplice', species: a[0], trait: a[1] };
        if (staffId != null) act.staffId = staffId;
        if (optsObj && optsObj.guide != null) act.guide = optsObj.guide;
        return act;
      });
      wrapMethod(R, 'prioritise', function (a) { return { type: 'researchPrioritise', batchId: a[0] }; });
      wrapMethod(R, 'assistSequencing', function (a) {
        var o = a[1] || {};
        var act = { type: 'researchAssistSequencing', batchId: a[0], won: !!o.won };
        if (o.score != null) act.score = o.score;
        if (o.stars != null) act.stars = o.stars;
        if (o.focus != null) act.focus = !!o.focus;
        if (o.quit != null) act.quit = !!o.quit;
        return act;
      });
      wrapMethod(R, 'buyDonor', function (a) { return { type: 'researchBuyDonor', lotId: a[0] }; });
      wrapMethod(R, 'startHybrid', function (a) {
        var staffId = (a[2] && typeof a[2] === 'object') ? null : a[2];
        var optsObj = (a[2] && typeof a[2] === 'object') ? a[2] : a[3];
        var act = { type: 'researchHybrid', speciesA: a[0], speciesB: a[1] };
        if (staffId != null) act.staffId = staffId;
        if (optsObj && optsObj.guide != null) act.guide = optsObj.guide;
        return act;
      });
    }

    // Moats
    var moats = Z.Moats || Z.Sim.moats;
    if (moats) {
      wrapMethod(moats, 'dig', function (a) {
        return { type: 'moatDig', tiles: toTileList(a[0]), depth: a[1] };
      });
    }

    // Monorail
    var mono = Z.Monorail || Z.Sim.monorail;
    if (mono) {
      wrapMethod(mono, 'buildTrack', function (a) { return { type: 'monorailBuildTrack', tiles: toTileList(a[0]) }; });
      wrapMethod(mono, 'removeTiles', function (a) { return { type: 'monorailRemoveTiles', tiles: toTileList(a[0]) }; });
      wrapMethod(mono, 'buyTrain', function (a) {
        var act = { type: 'monorailBuyTrain', stationId: a[0] };
        if (a[1] != null) act.cars = a[1];
        return act;
      });
      wrapMethod(mono, 'sellTrain', function (a) { return { type: 'monorailSellTrain', trainId: a[0] }; });
      wrapMethod(mono, 'setFare', function (a) { return { type: 'monorailSetFare', stationId: a[0], fare: a[1] }; });
      wrapMethod(mono, 'setFree', function (a) { return { type: 'monorailSetFree', stationId: a[0], free: !!a[1] }; });
      wrapMethod(mono, 'setPaused', function (a) { return { type: 'monorailSetPaused', stationId: a[0], paused: !!a[1] }; });
      wrapMethod(mono, 'callEngineer', function (a) { return { type: 'monorailCallEngineer', trainId: a[0] }; });
    }

    // Power
    var pwr = Z.Power || Z.Sim.power;
    if (pwr) {
      wrapMethod(pwr, 'callRepairCut', function () { return { type: 'powerCallRepairCut' }; });
      wrapMethod(pwr, 'callRepairNode', function (a) { return { type: 'powerCallRepairNode', objectId: a[0] }; });
      wrapMethod(pwr, 'callRepairGen', function (a) { return { type: 'powerCallRepairGen', objectId: a[0] }; });
      wrapMethod(pwr, 'setPriority', function (a) { return { type: 'powerSetPriority', order: Array.isArray(a[0]) ? a[0].slice() : [] }; });
      wrapMethod(pwr, 'movePriority', function (a) { return { type: 'powerMovePriority', cls: a[0], dir: a[1] }; });
      wrapMethod(pwr, 'setBackupCover', function (a) { return { type: 'powerSetBackupCover', cls: a[0], on: !!a[1] }; });
    }

    // Realms
    var realms = Z.Realms || Z.Sim.realms;
    if (realms) {
      wrapMethod(realms, 'place', function (a) {
        var p = a[3] || {};
        var act = { type: 'realmPlace', kind: a[0], realm: a[1], tiles: toTileList(a[2]) };
        if (p.lvl != null) act.lvl = p.lvl;
        if (p.wall != null) act.wall = p.wall;
        if (p.mesh != null) act.mesh = p.mesh;
        if (p.band != null) act.band = p.band;
        return act;
      });
      wrapMethod(realms, 'removeDef', function (a) { return { type: 'realmRemove', enclosureId: a[0] }; });
      wrapMethod(realms, 'placeWalk', function (a) { return { type: 'realmPlaceWalk', tiles: toTileList(a[0]), walk: a[1] }; });
      wrapMethod(realms, 'upgradeTower', function (a) { return { type: 'realmUpgradeTower', objectId: a[0] }; });
    }

    // Coaster
    var coaster = Z.Coaster || Z.Sim.coaster;
    if (coaster) {
      wrapMethod(coaster, 'buildTrack', function (a) { return { type: 'coasterBuildTrack', tiles: toTileList(a[0]) }; });
      wrapMethod(coaster, 'removeTiles', function (a) { return { type: 'coasterRemoveTiles', tiles: toTileList(a[0]) }; });
      wrapMethod(coaster, 'changeHeight', function (a) { return { type: 'coasterChangeHeight', tiles: toTileList(a[0]), delta: a[1] }; });
      wrapMethod(coaster, 'placeSpecial', function (a) { return { type: 'coasterPlaceSpecial', tiles: toTileList(a[0]), specId: a[1] }; });
      wrapMethod(coaster, 'buyTrain', function (a) {
        var act = { type: 'coasterBuyTrain', stationId: a[0] };
        if (a[1] != null) act.cars = a[1];
        return act;
      });
      wrapMethod(coaster, 'sellTrain', function (a) { return { type: 'coasterSellTrain', trainId: a[0] }; });
      wrapMethod(coaster, 'callEngineer', function (a) { return { type: 'coasterCallEngineer', targetId: a[0] }; });
      wrapMethod(coaster, 'setPaused', function (a) { return { type: 'coasterSetPaused', stationId: a[0], paused: !!a[1] }; });
    }

    // Safari
    var safari = Z.Safari || Z.Sim.safari;
    if (safari) {
      wrapMethod(safari, 'setRouteMode', function (a) { return { type: 'safariSetRouteMode', depotId: a[0], mode: a[1] }; });
      wrapMethod(safari, 'buildRoute', function (a) {
        var act = { type: 'safariBuildRoute', depotId: a[0], tiles: toTileList(a[1]) };
        if (a[2] && a[2].mode) act.mode = a[2].mode;
        return act;
      });
      wrapMethod(safari, 'addSegment', function (a) {
        var act = { type: 'safariAddSegment', depotId: a[0], tiles: toTileList(a[1]) };
        if (a[2] && a[2].mode) act.mode = a[2].mode;
        return act;
      });
      wrapMethod(safari, 'removeTiles', function (a) { return { type: 'safariRemoveTiles', tiles: toTileList(a[0]) }; });
      wrapMethod(safari, 'removeRoute', function (a) { return { type: 'safariRemoveRoute', depotId: a[0] }; });
      wrapMethod(safari, 'buyVehicle', function (a) { return { type: 'safariBuyVehicle', depotId: a[0] }; });
      wrapMethod(safari, 'sellVehicle', function (a) { return { type: 'safariSellVehicle', vehicleId: a[0] }; });
      wrapMethod(safari, 'setFare', function (a) { return { type: 'safariSetFare', depotId: a[0], fare: a[1] }; });
      wrapMethod(safari, 'setFree', function (a) { return { type: 'safariSetFree', depotId: a[0], free: !!a[1] }; });
      wrapMethod(safari, 'callRescue', function (a) { return { type: 'safariCallRescue', vehicleId: a[0] }; });
      wrapMethod(safari, 'callEngineer', function (a) { return { type: 'safariCallEngineer', vehicleId: a[0] }; });
      wrapMethod(safari, 'setCorridor', function (a) { return { type: 'safariSetCorridor', enclosureId: a[0], open: !!a[1] }; });
      wrapMethod(safari, 'setLockdown', function (a) { return { type: 'safariSetLockdown', lockdown: !!a[0] }; });
      wrapMethod(safari, 'sendExpedition', function (a) { return { type: 'safariSendExpedition', awayId: a[0] }; });
      wrapMethod(safari, 'hireCampGuard', function (a) { return { type: 'safariHireCampGuard', objectId: a[0] }; });
      wrapMethod(safari, 'dismissCampGuard', function (a) { return { type: 'safariDismissCampGuard', objectId: a[0] }; });
    }

    // Boats
    var boats = Z.Boats || Z.Sim.boats;
    if (boats) {
      wrapMethod(boats, 'setFare', function (a) { return { type: 'boatsSetFare', pierId: a[0], fare: a[1] }; });
      wrapMethod(boats, 'setFree', function (a) { return { type: 'boatsSetFree', pierId: a[0], free: !!a[1] }; });
      wrapMethod(boats, 'setFerries', function (a) { return { type: 'boatsSetFerries', pierId: a[0], count: a[1] }; });
    }
  }

  function ensureBooted() {
    if (booted) return;
    worldEl = document.getElementById('world');
    rootEl = document.getElementById('live-game-root');
    if (!Z.state && Z.Sim && Z.Sim.newGame) {
      internalDepth++;
      try { Z.Sim.newGame({ seed: 1 }); } finally { internalDepth--; }
    }
    registerIndustryCategory();
    if (Z.World && worldEl) Z.World.init(worldEl);
    if (Z.UI) Z.UI.init();
    suppressTutorial();
    customizeHud();
    installTileSelectionTracker();
    installInterceptor();
    if (graphics) graphics.setQuality(settings.quality, true);
    if (Z.UI) Z.UI.titleOpen = !inPark;
    booted = true;
  }

  function frame(now) {
    if (!inPark) { rafId = 0; return; }
    rafId = requestAnimationFrame(frame);
    if (document.hidden) { lastFrameMs = now; return; }
    var raw = Math.max(0.001, (now - lastFrameMs) / 1000);
    lastFrameMs = now;
    var dt = Math.min(0.1, raw);
    try {
      if (inPark && booted && Z.Sim && Z.Sim.tick && !(Z.Main && Z.Main.hold)) {
        inLocalTick = true;
        internalDepth++;
        try {
          Z.Sim.tick(Math.min(dt, 0.05));
        } finally {
          internalDepth--;
          inLocalTick = false;
        }
      }
      if (Z.UI && Z.UI.update) Z.UI.update(dt);
      if (Z.Audio && Z.Audio.update) Z.Audio.update(dt);
      if (!(Z.UI && Z.UI.Minigames && Z.UI.Minigames.isOpen && Z.UI.Minigames.isOpen())) {
        if (Z.World && Z.World.frame) Z.World.frame(dt);
      }
    } catch (e) {
      console.error('live frame error', e);
    }
    if (graphics) graphics.frame(raw);
  }

  function startLoop() {
    if (rafId) return;
    lastFrameMs = performance.now();
    rafId = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  Z.LiveBridge = {
    init: function (options) {
      opts = options || {};
      Z.LIVE_MODE = true;
      rootEl = document.getElementById('live-game-root');
      worldEl = document.getElementById('world');
      setupMainShim();
      registerIndustryCategory();
      suppressTutorial();
      if (Z.UI) Z.UI.titleOpen = true;
      window.addEventListener('resize', function () {
        if (inPark && Z.World && Z.World.resize) {
          Z.World.resize();
          if (graphics) graphics.apply();
        }
      });
      window.addEventListener('orientationchange', function () {
        if (inPark) setTimeout(function () {
          if (inPark && Z.World && Z.World.resize) {
            Z.World.resize();
            if (graphics) graphics.apply();
          }
        }, 200);
      });
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) lastFrameMs = performance.now();
      });
    },

    reconcileSnapshot: reconcileSnapshot,

    applySnapshot: function (checkpoint, meta, applyOpts) {
      return reconcileSnapshot(checkpoint, meta, applyOpts);
    },

    enterPark: function () {
      rootEl = rootEl || document.getElementById('live-game-root');
      if (rootEl) rootEl.hidden = false;
      document.body.classList.add('in-park');
      inPark = true;
      var wasBooted = booted;
      ensureBooted();
      if (Z.Main) Z.Main.playing = true;
      if (Z.UI) {
        Z.UI.titleOpen = false;
        if (Z.UI.snd) Z.UI.snd('unlock');
      }
      if (!wasBooted && hasLoadedSnapshot) {
        focusParkCenter();
      }
      if (Z.World && Z.World.resize) Z.World.resize();
      if (graphics) graphics.apply();
      if (Z.UI && Z.UI.update) Z.UI.update(0.25);
      if (Z.LiveFX && typeof Z.LiveFX.flushPending === 'function') Z.LiveFX.flushPending();
      startLoop();
    },

    leavePark: function () {
      pointerActive = false;
      if (!inPark && !document.body.classList.contains('in-park')) return;
      inPark = false;
      stopLoop();
      if (Z.LiveFX && typeof Z.LiveFX.clear === 'function') Z.LiveFX.clear();
      if (Z.Main) Z.Main.playing = false;
      if (Z.CoasterWorld && Z.CoasterWorld.isRiding && Z.CoasterWorld.isRiding() && Z.CoasterWorld.endRide) {
        try { Z.CoasterWorld.endRide(); } catch (e) {}
      }
      if (Z.MonoWorld && Z.MonoWorld.endRide) {
        try { Z.MonoWorld.endRide(); } catch (e) {}
      }
      if (Z.MonorailWorld && Z.MonorailWorld.endRide) {
        try { Z.MonorailWorld.endRide(); } catch (e) {}
      }
      if (Z.SafariWorld && Z.SafariWorld.endRide) {
        try { Z.SafariWorld.endRide(); } catch (e) {}
      }
      if (Z.UI) {
        Z.UI.titleOpen = true;
        if (Z.UI.SV && Z.UI.SV.active && Z.UI.SV.exit) {
          try { Z.UI.SV.exit(); } catch (e) {}
        }
        if (Z.UI.modalOpen && Z.UI.modalOpen() && Z.UI.closeModal) {
          try { Z.UI.closeModal(); } catch (e) {}
        }
        if (Z.UI.Tools && Z.UI.tool) {
          try { Z.UI.Tools.cancel(true); } catch (e) {}
        }
        if (Z.UI.Panel && Z.UI.Panel.isOpen && Z.UI.Panel.isOpen()) {
          try { Z.UI.Panel.hide(true); } catch (e) {}
        }
      }
      document.body.classList.remove('in-park');
      rootEl = rootEl || document.getElementById('live-game-root');
      if (rootEl) rootEl.hidden = true;
    },

    isInPark: function () { return inPark; },

    getCommandEpoch: function () { return commandEpoch; },

    hasPendingCommands: function () {
      return inFlight || queue.length > 0 || strokeDepth > 0 || pointerActive;
    },

    setHQBadge: function (count) {
      hqBadgeCount = Math.max(0, Number(count) || 0);
      if (hqBadgeEl) {
        hqBadgeEl.hidden = hqBadgeCount <= 0;
        hqBadgeEl.textContent = hqBadgeCount > 0 ? String(hqBadgeCount) : '';
      }
    },

    getParkOpeningProgress: function () { return cloneValue(parkOpeningProgress); },

    getPacing: function () {
      return {
        live: true,
        speed: 1,
        ticksPerSecond: 20,
        ticks: lastTicks,
        daySeconds: Z.Sim && Z.Sim.DAY_SECONDS ? Z.Sim.DAY_SECONDS : 0,
        pendingCommands: queue.length + (inFlight ? 1 : 0)
      };
    },

    getSelectedTile: function () { return selectedTile; },
    setSelectedTile: function (t) { selectedTile = t || null; },

    triggerFx: triggerFx,
    triggerActionFx: function (action, extraOpts) {
      var fx = fxSpecForAction(action);
      if (!fx) return false;
      var payload = extraOpts ? Object.assign({}, fx.payload, extraOpts) : fx.payload;
      return triggerFx(fx.kind, payload);
    },

    reset: function () {
      this.leavePark();
      if (Z.LiveFX && typeof Z.LiveFX.clear === 'function') Z.LiveFX.clear();
      clearTimeout(sliderTimer);
      sliderTimer = null;
      queue.length = 0;
      inFlight = false;
      pointerActive = false;
      strokeDepth = 0;
      strokeActions = [];
      hasLoadedSnapshot = false;
      lastServerCheckpoint = null;
      parkOpeningProgress = null;
      lastTicks = 0;
      commandEpoch++;
      selectedTile = null;
      this.setHQBadge(0);
    }
  };
})();
