// Run the same trusted game scripts used by the browser, without rendering.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { researchCommand, researchView } = require('./research.cjs');
const visits=require('./visits.cjs');
const industry=require('./industry.cjs');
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
  }
  // World time is controlled by the server, not the player's saved speed.
  z.state.speed = 1;
  // The namespace survives staged copies and restores. Legacy animals receive
  // stable identifiers on first load; unknown ancestry is not fabricated.
  z.state.liveIdentity ||= identity || randomUUID();
  if(region)z.state.liveRegion=region;
  for (const a of z.state.animals) {
    a.lineageId ||= z.state.liveIdentity + ':' + a.id;
    a.parentIds ||= [];
  }
  const copy = value => JSON.parse(JSON.stringify(value));
  const tile = a => Number.isInteger(a.i) && Number.isInteger(a.j) && z.inb(a.i, a.j);
  const edge = e => e && ['x', 'z'].includes(e.axis) && Number.isInteger(e.i) &&
    Number.isInteger(e.j) && e.i >= 0 && e.j >= 0 &&
    (e.axis === 'x' ? e.i < z.N && e.j <= z.N : e.i <= z.N && e.j < z.N);
  const id = n => Number.isSafeInteger(n) && n > 0;
  const known = (list, value) => typeof value === 'string' && list.some(item => item.id === value);
  const publicItems = list => list.map(({ id, name, cost }) => ({ id, name: name || String(id).replace(/^live_/, '').replaceAll('_', ' '), cost }));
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
    // Deliberately narrow command surface. Never expose arbitrary Sim methods.
    command(action) {
      if (!action || typeof action !== 'object' || Array.isArray(action)) throw new Error('Invalid command');
      switch (action.type) {
        case 'upgradeCommercialFacility':
        case 'buyFreightVehicle':
        case 'advertiseIndustry':
        case 'setTradeProfile':
          return copy(industry.command(z,action));
        case 'setVisitAccess':
        case 'setVisitRestriction':
          return visits.changeSettings(z.state,action,z.Sim.inMap);
        case 'hireStaff':
          if (!['keeper', 'cleaner', 'guide'].includes(action.staff)) throw new Error('Invalid staff type');
          return copy(z.Sim.hireStaff(action.staff));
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
        case 'moveAnimal':
          if (!tile(action) || !id(action.animalId)) throw new Error('Invalid move command');
          return copy(z.Sim.moveAnimal(action.animalId, action.i, action.j));
        case 'setOpen':
          if (typeof action.open !== 'boolean') throw new Error('Invalid park opening command');
          return copy(z.Sim.setOpen(action.open));
        case 'setTicketPrice':
          if (!Number.isInteger(action.price) || action.price < 0 || action.price > 100) throw new Error('Invalid ticket price');
          return copy(z.Sim.setTicketPrice(action.price));
        default:
          return copy(researchCommand(z, action));
      }
    }
  });
}
module.exports = { createPark };
