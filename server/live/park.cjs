// Run the same trusted game scripts used by the browser, without rendering.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { researchCommand, researchView } = require('./research.cjs');
const visits=require('./visits.cjs');
const industry=require('./industry.cjs');
const { applyLivePacing } = require('./pacing.cjs');
const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'live-park.html'), 'utf8');
const scripts = [...html.matchAll(/<script defer src="(src\/[^"]+)"/g)]
  .map(([, file]) => file)
  .filter(file => /^(00|10|19|2\d\w?)-/.test(path.basename(file)) || file.endsWith('-config.js') || file.endsWith('/industry-data.js'))
  .map(file => new vm.Script(fs.readFileSync(path.join(root, file), 'utf8'), { filename: file }));

// Contexts isolate the existing Z namespace and its closure state between parks.
// They run trusted repository code only; vm is not a security sandbox.
function createPark({ seed, save, identity, region } = {}) {
  const context = vm.createContext({
    console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary')
  });
  vm.runInContext('var window = globalThis;', context);
  for (const script of scripts) script.runInContext(context);
  const z = context.Z;
  if (save !== undefined) {
    if (typeof save !== 'string' || !z.Sim.load(save)) throw new Error('Invalid park checkpoint');
  } else {
    if (!Number.isInteger(seed) || seed < 1 || seed > 0x7fffffff) throw new Error('Invalid seed');
    z.Sim.newGame({ seed });
    z.Sim.setOpen(false);
  }
  // World time is controlled by the server, not the player's saved speed.
  z.state.speed = 1;
  // The namespace survives staged copies and restores. Legacy animals receive
  // stable identifiers on first load; unknown ancestry is not fabricated.
  z.state.liveIdentity ||= identity || randomUUID();
  if(region)z.state.liveRegion=region;
  applyLivePacing(z);
  for (const a of z.state.animals) {
    a.lineageId ||= z.state.liveIdentity + ':' + a.id;
    a.parentIds ||= [];
  }
  const copy = value => JSON.parse(JSON.stringify(value));
  const fail = reason => ({ ok: false, reason });
  const isFiniteNum = v => typeof v === 'number' && Number.isFinite(v);
  const isInt = v => Number.isInteger(v);
  const isBool = v => typeof v === 'boolean';
  const tile = a => Boolean(a && isInt(a.i) && isInt(a.j) && z.inb(a.i, a.j));
  const edge = e => e && ['x', 'z'].includes(e.axis) && Number.isInteger(e.i) &&
    Number.isInteger(e.j) && e.i >= 0 && e.j >= 0 &&
    (e.axis === 'x' ? e.i < z.N && e.j <= z.N : e.i <= z.N && e.j < z.N);
  const id = n => Number.isSafeInteger(n) && n > 0;
  const known = (list, value) => typeof value === 'string' && list.some(item => item.id === value);
  const parseTiles = (raw, maxLen = 2000) => {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > maxLen) return null;
    const N = z.N, NN = N * N, out = [];
    for (const item of raw) {
      if (isInt(item)) {
        if (item < 0 || item >= NN) return null;
        const i = item % N, j = (item - i) / N;
        if (!z.inb(i, j)) return null;
        out.push(item);
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        if (!isInt(item.i) || !isInt(item.j) || !z.inb(item.i, item.j)) return null;
        out.push(item.i + item.j * N);
      } else {
        return null;
      }
    }
    return out;
  };
  const publicItems = list => list.map(({ id, name, cost }) => ({ id, name: name || String(id).replace(/^live_/, '').replaceAll('_', ' '), cost }));
  // Deliberately narrow command surface. Never expose arbitrary Sim methods.
  function command(action) {
    if (!action || typeof action !== 'object' || Array.isArray(action)) throw new Error('Invalid command');
    switch (action.type) {
      case 'batch': {
        if (!Array.isArray(action.actions)) return fail('Batch actions must be an array');
        if (action.actions.length < 1 || action.actions.length > 200) {
          return fail(action.actions.length === 0 ? 'Batch cannot be empty' : 'Batch exceeds 200 action limit');
        }
        for (const sub of action.actions) {
          if (!sub || typeof sub !== 'object' || Array.isArray(sub)) return fail('Invalid action in batch');
          if (sub.type === 'batch') return fail('Nested batch actions are not allowed');
        }
        const results = [];
        let applied = 0;
        let failed = 0;
        for (const sub of action.actions) {
          let res;
          try {
            res = command(sub);
          } catch (err) {
            res = fail(err && err.message ? err.message : 'Invalid command');
          }
          results.push(res);
          if (res && res.ok) applied++;
          else failed++;
        }
        if (applied === 0) {
          const firstErr = results.find(r => r && !r.ok);
          return {
            ok: false,
            reason: (firstErr && (firstErr.reason || firstErr.msg)) || 'All batch actions failed',
            results,
            applied,
            failed
          };
        }
        return { ok: true, results, applied, failed };
      }
      case 'upgradeCommercialFacility':
      case 'buyFreightVehicle':
      case 'advertiseIndustry':
      case 'setTradeProfile':
        return copy(industry.command(z, action));
      case 'setVisitAccess':
      case 'setVisitRestriction':
        return visits.changeSettings(z.state, action, z.Sim.inMap);
      case 'hireStaff':
        if (!known(z.DATA.staff.filter(s => s.id !== 'scientist'), action.staff)) throw new Error('Invalid staff type');
        if (action.i !== undefined || action.j !== undefined) {
          if (!tile(action)) throw new Error('Invalid staff command');
          return copy(z.Sim.hireStaff(action.staff, action.i, action.j));
        }
        return copy(z.Sim.hireStaff(action.staff));
      case 'fireStaff':
        if (!id(action.staffId)) return fail('Invalid staff ID');
        return copy(z.Sim.fireStaff(action.staffId));
      case 'placePath':
        if (!tile(action) || !known(z.DATA.paths, action.path)) {
          throw new Error('Invalid path command');
        }
        return copy(z.Sim.placePath(action.i, action.j, action.path));
      case 'placeFence':
        if (!edge(action.edge) || !known(z.DATA.fences, action.fence)) throw new Error('Invalid fence command');
        return copy(z.Sim.placeFence({ axis: action.edge.axis, i: action.edge.i, j: action.edge.j }, action.fence));
      case 'removeFence':
        if (!edge(action.edge)) throw new Error('Invalid fence command');
        return copy(z.Sim.removeFence({ axis: action.edge.axis, i: action.edge.i, j: action.edge.j }));
      case 'paintTerrain':
        if (!tile(action) || !known(z.DATA.terrain, action.terrain) ||
            !Number.isInteger(action.radius) || action.radius < 0 || action.radius > 3) throw new Error('Invalid terrain command');
        return copy(z.Sim.paintTerrain(action.i, action.j, action.terrain, action.radius));
      case 'terraform': {
        if (!tile(action)) return fail('Invalid terraform tile');
        if (!['raise', 'lower', 'level', 'smooth'].includes(action.mode)) return fail('Invalid terraform mode');
        if (!isInt(action.radius) || action.radius < 0 || action.radius > 3) return fail('Invalid terraform radius');
        if (action.sharp !== undefined && !isBool(action.sharp)) return fail('Invalid sharp option');
        if (action.target !== undefined && !isFiniteNum(action.target)) return fail('Invalid target elevation');
        const opts = {};
        if (action.sharp !== undefined) opts.sharp = action.sharp;
        if (action.target !== undefined) opts.target = action.target;
        return copy(z.Sim.terraform(action.i, action.j, action.mode, action.radius, opts));
      }
      case 'placeObject':
        if (!tile(action) || !known([...z.DATA.buildings, ...z.DATA.scenery], action.object) ||
            !Number.isInteger(action.rotation) || action.rotation < 0 || action.rotation > 3) throw new Error('Invalid construction command');
        return copy(z.Sim.placeObject(action.object, action.i, action.j, action.rotation));
      case 'bulldoze':
        if (!tile(action)) throw new Error('Invalid demolition command');
        return copy(z.Sim.bulldoze(action.i, action.j));
      case 'addAnimal':
        if (!tile(action) || !known(z.DATA.animals.filter(a => !a.modern), action.species)) throw new Error('Invalid hatch command');
        return copy(z.Sim.addAnimal(action.species, action.i, action.j));
      case 'sellAnimal':
        if (!id(action.animalId)) return fail('Invalid animal ID');
        return copy(z.Sim.sellAnimal(action.animalId));
      case 'moveAnimal':
        if (!tile(action) || !id(action.animalId)) throw new Error('Invalid move command');
        return copy(z.Sim.moveAnimal(action.animalId, action.i, action.j));
      case 'renameEnclosure':
        if (!id(action.enclosureId)) return fail('Invalid enclosure ID');
        if (typeof action.name !== 'string') return fail('Invalid enclosure name');
        return copy(z.Sim.renameEnclosure(action.enclosureId, action.name));
      case 'renameAnimal':
        if (!id(action.animalId)) return fail('Invalid animal ID');
        if (typeof action.name !== 'string') return fail('Invalid animal name');
        return copy(z.Sim.renameAnimal(action.animalId, action.name));
      case 'newsRespond':
        if (!z.News || typeof z.News.respond !== 'function') return fail('News unavailable');
        if (!id(action.storyId)) return fail('Invalid story ID');
        if (!['apology', 'pr', 'press', 'ignore'].includes(action.optionId)) return fail('Invalid response option');
        return copy(z.News.respond(action.storyId, action.optionId));
      case 'setOpen':
        if (typeof action.open !== 'boolean') throw new Error('Invalid park opening command');
        return copy(z.Sim.setOpen(action.open));
      case 'setTicketPrice':
        if (!Number.isInteger(action.price) || action.price < 0 || action.price > 100) throw new Error('Invalid ticket price');
        return copy(z.Sim.setTicketPrice(action.price));
      case 'setPrice':
        if (!id(action.objectId)) return fail('Invalid object ID');
        if (!isFiniteNum(action.price) || action.price < 0 || action.price > 10000) return fail('Invalid price');
        return copy(z.Sim.setPrice(action.objectId, action.price));
      case 'takeLoan':
        if (!isFiniteNum(action.amount) || action.amount <= 0 || action.amount > 100000) return fail('Invalid loan amount');
        return copy(z.Sim.takeLoan(action.amount));
      case 'repayLoan':
        if (action.loanId !== undefined && !id(action.loanId)) return fail('Invalid loan ID');
        if (action.amount !== undefined && (!isFiniteNum(action.amount) || action.amount <= 0 || action.amount > 1000000)) {
          return fail('Invalid repayment amount');
        }
        if (action.amount === undefined && action.loanId === undefined) return fail('Specify repayment amount or loan ID');
        return action.loanId !== undefined
          ? copy(z.Sim.repayLoan(action.amount, { loanId: action.loanId }))
          : copy(z.Sim.repayLoan(action.amount));
      case 'startMarketing':
        return copy(z.Sim.startMarketing());
      case 'callFenceCrew':
        if (!id(action.enclosureId)) return fail('Invalid enclosure ID');
        return copy(z.Sim.callFenceCrew(action.enclosureId));
      case 'callLabDecon':
        return copy(z.Sim.callLabDecon());
      // DNA / Sequencing / Hybrid research extensions
      case 'researchPrioritise':
        if (!id(action.batchId)) return fail('Invalid batch ID');
        if (!z.Sim.research?.prioritise) return fail('Sequencing unavailable');
        return copy(z.Sim.research.prioritise(action.batchId));
      case 'researchAssistSequencing': {
        if (!id(action.batchId)) return fail('Invalid batch ID');
        if (!isBool(action.won)) return fail('Invalid won flag');
        if (action.score !== undefined && (!isFiniteNum(action.score) || action.score < 0 || action.score > 1)) return fail('Invalid score');
        if (action.stars !== undefined && (!isInt(action.stars) || action.stars < 0 || action.stars > 3)) return fail('Invalid stars');
        if (action.focus !== undefined && !isBool(action.focus)) return fail('Invalid focus flag');
        if (action.quit !== undefined && !isBool(action.quit)) return fail('Invalid quit flag');
        if (!z.Sim.research?.assistSequencing) return fail('Sequencing unavailable');
        return copy(z.Sim.research.assistSequencing(action.batchId, {
          won: action.won,
          score: action.score,
          stars: action.stars,
          focus: action.focus,
          quit: action.quit
        }));
      }
      case 'researchBuyDonor':
        if (!id(action.lotId)) return fail('Invalid donor lot ID');
        if (!z.Sim.research?.buyDonor) return fail('Donor bank unavailable');
        return copy(z.Sim.research.buyDonor(action.lotId));
      case 'researchHybrid': {
        const prehistoric = z.DATA.animals.filter(a => !a.modern);
        if (!known(prehistoric, action.speciesA)) return fail('Invalid first species');
        if (!known(prehistoric, action.speciesB)) return fail('Invalid second species');
        if (action.staffId !== undefined && !id(action.staffId)) return fail('Invalid scientist ID');
        if (action.guide !== undefined && (!isFiniteNum(action.guide) || action.guide < 0 || action.guide > 1)) return fail('Invalid guide value');
        if (!z.Sim.research?.startHybrid) return fail('Hybridisation unavailable');
        const opts = action.guide !== undefined ? { guide: action.guide } : undefined;
        return copy(z.Sim.research.startHybrid(action.speciesA, action.speciesB, action.staffId, opts));
      }
      // Moats
      case 'moatDig': {
        if (!z.Sim.moats) return fail('Moats unavailable');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid moat tiles');
        if (!isInt(action.depth) || action.depth < 1 || action.depth > 3) return fail('Invalid moat depth');
        return copy(z.Sim.moats.dig(ts, action.depth));
      }
      // Monorail
      case 'monorailBuildTrack': {
        if (!z.Sim.monorail) return fail('Monorail unavailable');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid monorail track tiles');
        return copy(z.Sim.monorail.buildTrack(ts));
      }
      case 'monorailRemoveTiles': {
        if (!z.Sim.monorail) return fail('Monorail unavailable');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid monorail track tiles');
        return copy(z.Sim.monorail.removeTiles(ts));
      }
      case 'monorailBuyTrain':
        if (!z.Sim.monorail) return fail('Monorail unavailable');
        if (!id(action.stationId)) return fail('Invalid station ID');
        if (action.cars !== undefined && (!isInt(action.cars) || action.cars < 1 || action.cars > 10)) return fail('Invalid car count');
        return copy(z.Sim.monorail.buyTrain(action.stationId, action.cars));
      case 'monorailSellTrain':
        if (!z.Sim.monorail) return fail('Monorail unavailable');
        if (!id(action.trainId)) return fail('Invalid train ID');
        return copy(z.Sim.monorail.sellTrain(action.trainId));
      case 'monorailSetFare':
        if (!z.Sim.monorail) return fail('Monorail unavailable');
        if (!id(action.stationId)) return fail('Invalid station ID');
        if (!isFiniteNum(action.fare) || action.fare < 0 || action.fare > 100) return fail('Invalid fare');
        return copy(z.Sim.monorail.setFare(action.stationId, action.fare));
      case 'monorailSetFree':
        if (!z.Sim.monorail) return fail('Monorail unavailable');
        if (!id(action.stationId)) return fail('Invalid station ID');
        if (!isBool(action.free)) return fail('Invalid free flag');
        return copy(z.Sim.monorail.setFree(action.stationId, action.free));
      case 'monorailSetPaused':
        if (!z.Sim.monorail) return fail('Monorail unavailable');
        if (!id(action.stationId)) return fail('Invalid station ID');
        if (!isBool(action.paused)) return fail('Invalid paused flag');
        return copy(z.Sim.monorail.setPaused(action.stationId, action.paused));
      case 'monorailCallEngineer':
        if (!z.Sim.monorail) return fail('Monorail unavailable');
        if (!id(action.trainId)) return fail('Invalid train ID');
        return copy(z.Sim.monorail.callEngineer(action.trainId));
      // Power
      case 'powerCallRepairCut':
        if (!z.Sim.power) return fail('Power unavailable');
        return copy(z.Sim.power.callRepairCut());
      case 'powerCallRepairNode':
        if (!z.Sim.power) return fail('Power unavailable');
        if (!id(action.objectId)) return fail('Invalid object ID');
        return copy(z.Sim.power.callRepairNode(action.objectId));
      case 'powerCallRepairGen':
        if (!z.Sim.power) return fail('Power unavailable');
        if (!id(action.objectId)) return fail('Invalid object ID');
        return copy(z.Sim.power.callRepairGen(action.objectId));
      case 'powerSetPriority':
        if (!z.Sim.power) return fail('Power unavailable');
        if (!Array.isArray(action.order) || !action.order.every(c => typeof c === 'string')) return fail('Invalid priority order');
        return z.Sim.power.setPriority(action.order) ? { ok: true } : fail('Invalid priority order');
      case 'powerMovePriority':
        if (!z.Sim.power) return fail('Power unavailable');
        if (typeof action.cls !== 'string') return fail('Invalid power class');
        if (action.dir !== -1 && action.dir !== 1) return fail('Invalid direction');
        return z.Sim.power.movePriority(action.cls, action.dir) ? { ok: true } : fail('Cannot move power priority');
      case 'powerSetBackupCover':
        if (!z.Sim.power) return fail('Power unavailable');
        if (typeof action.cls !== 'string') return fail('Invalid power class');
        if (!isBool(action.on)) return fail('Invalid backup cover flag');
        return z.Sim.power.setBackupCover(action.cls, action.on) ? { ok: true } : fail('Unknown power class');
      // Realms & Tagging
      case 'realmPlace': {
        if (!z.Sim.realms) return fail('Realms unavailable');
        if (!['tank', 'dome', 'virtual'].includes(action.kind)) return fail('Invalid realm kind');
        if (!['land', 'sea', 'air'].includes(action.realm)) return fail('Invalid realm');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid realm tiles');
        if (action.lvl !== undefined && (!isInt(action.lvl) || action.lvl < 1 || action.lvl > 3)) return fail('Invalid level');
        if (action.wall !== undefined && (!isInt(action.wall) || action.wall < 1 || action.wall > 3)) return fail('Invalid wall strength');
        if (action.mesh !== undefined && (!isInt(action.mesh) || action.mesh < 1 || action.mesh > 3)) return fail('Invalid mesh strength');
        if (action.band !== undefined && (!isInt(action.band) || action.band < 0 || action.band > 3)) return fail('Invalid altitude band');
        const params = {};
        if (action.lvl !== undefined) params.lvl = action.lvl;
        if (action.wall !== undefined) params.wall = action.wall;
        if (action.mesh !== undefined) params.mesh = action.mesh;
        if (action.band !== undefined) params.band = action.band;
        return copy(z.Sim.realms.place(action.kind, action.realm, ts, params));
      }
      case 'realmRemove':
        if (!z.Sim.realms) return fail('Realms unavailable');
        if (!id(action.enclosureId)) return fail('Invalid enclosure ID');
        return copy(z.Sim.realms.removeDef(action.enclosureId));
      case 'realmPlaceWalk': {
        if (!z.Sim.realms) return fail('Realms unavailable');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid walkway tiles');
        if (!['tunnel', 'mesh', 'pier', 'sky'].includes(action.walk)) return fail('Invalid walkway type');
        return copy(z.Sim.realms.placeWalk(ts, action.walk));
      }
      case 'realmUpgradeTower':
        if (!z.Sim.realms) return fail('Realms unavailable');
        if (!id(action.objectId)) return fail('Invalid tower object ID');
        return copy(z.Sim.realms.upgradeTower(action.objectId));
      // Coasters
      case 'coasterBuildTrack': {
        if (!z.Sim.coaster) return fail('Coaster unavailable');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid coaster tiles');
        return copy(z.Sim.coaster.buildTrack(ts));
      }
      case 'coasterRemoveTiles': {
        if (!z.Sim.coaster) return fail('Coaster unavailable');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid coaster tiles');
        return copy(z.Sim.coaster.removeTiles(ts));
      }
      case 'coasterChangeHeight': {
        if (!z.Sim.coaster) return fail('Coaster unavailable');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid coaster tiles');
        if (action.delta !== 1 && action.delta !== -1) return fail('Invalid coaster height delta');
        return copy(z.Sim.coaster.changeHeight(ts, action.delta));
      }
      case 'coasterPlaceSpecial': {
        if (!z.Sim.coaster) return fail('Coaster unavailable');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid coaster tiles');
        if (!isInt(action.specId) || !z.Sim.coaster.SPEC_BY_ID?.[action.specId]) return fail('Invalid coaster special piece');
        return copy(z.Sim.coaster.placeSpecial(ts, action.specId));
      }
      case 'coasterBuyTrain':
        if (!z.Sim.coaster) return fail('Coaster unavailable');
        if (!id(action.stationId)) return fail('Invalid station ID');
        if (action.cars !== undefined && (!isInt(action.cars) || action.cars < 1 || action.cars > 12)) return fail('Invalid car count');
        return copy(z.Sim.coaster.buyTrain(action.stationId, action.cars));
      case 'coasterSellTrain':
        if (!z.Sim.coaster) return fail('Coaster unavailable');
        if (!id(action.trainId)) return fail('Invalid train ID');
        return copy(z.Sim.coaster.sellTrain(action.trainId));
      case 'coasterCallEngineer':
        if (!z.Sim.coaster) return fail('Coaster unavailable');
        if (!id(action.targetId)) return fail('Invalid coaster target ID');
        return copy(z.Sim.coaster.callEngineer(action.targetId));
      case 'coasterSetPaused':
        if (!z.Sim.coaster) return fail('Coaster unavailable');
        if (!id(action.stationId)) return fail('Invalid station ID');
        if (!isBool(action.paused)) return fail('Invalid paused flag');
        return z.Sim.coaster.setPaused(action.stationId, action.paused) ? { ok: true } : fail('Coaster station not found');
      // Safari
      case 'safariSetRouteMode':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.depotId)) return fail('Invalid depot ID');
        if (action.mode !== 'loop' && action.mode !== 'outback') return fail('Invalid route mode');
        return copy(z.Sim.safari.setRouteMode(action.depotId, action.mode));
      case 'safariBuildRoute': {
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.depotId)) return fail('Invalid depot ID');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid route tiles');
        if (action.mode !== undefined && action.mode !== 'loop' && action.mode !== 'outback') return fail('Invalid route mode');
        return copy(z.Sim.safari.buildRoute(action.depotId, ts, action.mode ? { mode: action.mode } : undefined));
      }
      case 'safariAddSegment': {
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.depotId)) return fail('Invalid depot ID');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid segment tiles');
        if (action.mode !== undefined && action.mode !== 'loop' && action.mode !== 'outback') return fail('Invalid route mode');
        return copy(z.Sim.safari.addSegment(action.depotId, ts, action.mode ? { mode: action.mode } : undefined));
      }
      case 'safariRemoveTiles': {
        if (!z.Sim.safari) return fail('Safari unavailable');
        const ts = parseTiles(action.tiles);
        if (!ts) return fail('Invalid safari tiles');
        return copy(z.Sim.safari.removeTiles(ts));
      }
      case 'safariRemoveRoute':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.depotId)) return fail('Invalid depot ID');
        return copy(z.Sim.safari.removeRoute(action.depotId));
      case 'safariBuyVehicle':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.depotId)) return fail('Invalid depot ID');
        return copy(z.Sim.safari.buyVehicle(action.depotId));
      case 'safariSellVehicle':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.vehicleId)) return fail('Invalid vehicle ID');
        return copy(z.Sim.safari.sellVehicle(action.vehicleId));
      case 'safariSetFare':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.depotId)) return fail('Invalid depot ID');
        if (!isFiniteNum(action.fare) || action.fare < 0 || action.fare > 100) return fail('Invalid fare');
        return copy(z.Sim.safari.setFare(action.depotId, action.fare));
      case 'safariSetFree':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.depotId)) return fail('Invalid depot ID');
        if (!isBool(action.free)) return fail('Invalid free flag');
        return copy(z.Sim.safari.setFree(action.depotId, action.free));
      case 'safariCallRescue':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.vehicleId)) return fail('Invalid vehicle ID');
        return copy(z.Sim.safari.callRescue(action.vehicleId));
      case 'safariCallEngineer':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.vehicleId)) return fail('Invalid vehicle ID');
        return copy(z.Sim.safari.callEngineer(action.vehicleId));
      case 'safariSetCorridor':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.enclosureId)) return fail('Invalid enclosure ID');
        if (!isBool(action.open)) return fail('Invalid open flag');
        return copy(z.Sim.safari.setCorridor(action.enclosureId, action.open));
      case 'safariSetLockdown':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!isBool(action.lockdown)) return fail('Invalid lockdown flag');
        return copy(z.Sim.safari.setLockdown(action.lockdown));
      case 'safariSendExpedition':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.awayId)) return fail('Invalid away animal ID');
        return copy(z.Sim.safari.sendExpedition(action.awayId));
      case 'safariHireCampGuard':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.objectId)) return fail('Invalid camp object ID');
        return copy(z.Sim.safari.hireCampGuard(action.objectId));
      case 'safariDismissCampGuard':
        if (!z.Sim.safari) return fail('Safari unavailable');
        if (!id(action.objectId)) return fail('Invalid camp object ID');
        return copy(z.Sim.safari.dismissCampGuard(action.objectId));
      // Boats
      case 'boatsSetFare':
        if (!z.Sim.boats) return fail('Boats unavailable');
        if (!id(action.pierId)) return fail('Invalid pier ID');
        if (!isFiniteNum(action.fare) || action.fare < 0 || action.fare > 100) return fail('Invalid fare');
        return copy(z.Sim.boats.setFare(action.pierId, action.fare));
      case 'boatsSetFree':
        if (!z.Sim.boats) return fail('Boats unavailable');
        if (!id(action.pierId)) return fail('Invalid pier ID');
        if (!isBool(action.free)) return fail('Invalid free flag');
        return copy(z.Sim.boats.setFree(action.pierId, action.free));
      case 'boatsSetFerries':
        if (!z.Sim.boats) return fail('Boats unavailable');
        if (!id(action.pierId)) return fail('Invalid pier ID');
        if (!isInt(action.count) || action.count < 1 || action.count > 20) return fail('Invalid ferry count');
        return copy(z.Sim.boats.setFerries(action.pierId, action.count));
      default:
        return copy(researchCommand(z, action));
    }
  }
  return Object.freeze({
    catalog: () => copy({
      paths: publicItems(z.DATA.paths),
      fences: publicItems(z.DATA.fences),
      terrain: publicItems(z.DATA.terrain),
      objects: publicItems([...z.DATA.buildings, ...z.DATA.scenery]),
      animals: publicItems(z.DATA.animals.filter(a => !a.modern))
    }),
    research: () => copy(researchView(z)),
    industry: () => copy(industry.view(z)),
    visitSettings: () => copy(visits.settings(z.state)),
    visitorScene: () => copy(visits.scene(z)),
    tick(seconds) {
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 0.25) throw new Error('Invalid tick');
      z.Sim.tick(seconds);
    },
    checkpoint: () => z.Sim.save(),
    // Internal server capability, deliberately unreachable through command().
    patentTrait: (species,trait) => z.LiveTransfer.patentTrait(species,trait),
    receiveTrait: (species,trait,price) => copy(z.LiveTransfer.receiveTrait(species,trait,price)),
    contractSpecies: species => z.LiveTransfer.contractSpecies(species),
    reserveEscrow: amount => copy(z.LiveTransfer.reserveEscrow(amount)),
    creditEscrow: amount => copy(z.LiveTransfer.creditEscrow(amount)),
    deliverGenome: (species, quality) => copy(z.LiveTransfer.deliverGenome(species, quality)),
    licenseGenome: (species, quality, price) => copy(z.LiveTransfer.licenseGenome(species, quality, price)),
    receiveGenome: (species, quality, price) => copy(z.LiveTransfer.receiveGenome(species, quality, price)),
    sharedExpeditionQuote: site => copy(z.LiveTransfer.sharedExpeditionQuote(site)),
    launchSharedExpedition: (site,projectId,budget) => copy(z.LiveTransfer.launchSharedExpedition(site,projectId,budget)),
    releaseStud: (animalId, price) => copy(z.LiveTransfer.releaseStud(animalId, price)),
    receiveStud: (sire, femaleId, price) => copy(z.LiveTransfer.receiveStud(sire, femaleId, price)),
    releaseEgg: (eggId, price) => copy(z.LiveTransfer.releaseEgg(eggId, price)),
    receiveEgg: (egg, i, j, price) => copy(z.LiveTransfer.receiveEgg(egg, i, j, price)),
    receiveShipment: (kind,cargo,i,j) => copy(kind==='amber'?z.LiveTransfer.receiveAmber(cargo,0,true):
      kind==='egg'?z.LiveTransfer.receiveEgg(cargo,i,j,0,true):
      kind==='dinosaur'?z.LiveTransfer.receive(cargo,i,j,0,true):
      kind==='commodity'?(Number.isSafeInteger(cargo?.quantity)&&cargo.quantity>0?z.LiveTransfer.adjustCommodity(cargo.commodity,cargo.quantity):{ok:false,msg:'Invalid commodity cargo'}):
      {ok:false,msg:'Invalid cargo'}),
    adjustCommodity: (commodity, delta) => copy(z.LiveTransfer.adjustCommodity(commodity, delta)),
    releaseAmberForCustody: sampleId => copy(z.LiveTransfer.releaseAmberForCustody(sampleId)),
    releaseAmber: (sampleId, price) => copy(z.LiveTransfer.releaseAmber(sampleId, price)),
    receiveAmber: (sample, price) => copy(z.LiveTransfer.receiveAmber(sample, price)),
    releaseForSale: (animalId, price) => copy(z.LiveTransfer.release(animalId, price)),
    receivePurchase: (animal, i, j, price) => copy(z.LiveTransfer.receive(animal, i, j, price)),
    command
  });
}
module.exports = { createPark };
