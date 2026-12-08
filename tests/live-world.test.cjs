const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const { createWorld } = require('../server/live/world.cjs');

test('the browser simulation runs headlessly and checkpoints remain loadable', () => {
  const park = createPark({ seed: 17 });
  for (let i = 0; i < 40; i++) park.tick(0.05);
  const raw = park.checkpoint();
  const restored = createPark({ save: raw });
  const a = JSON.parse(raw), b = JSON.parse(restored.checkpoint());
  assert.equal(b.v, a.v);
  assert.equal(b.s.money, a.s.money);
  assert.equal(b.s.staff.length, a.s.staff.length);
  assert.equal(b.s.speed, 1);
});

test('two players share a world but cannot mutate each other’s parks', () => {
  const world = createWorld();
  world.join('a', 'Amber Park');
  world.join('b', 'Cretaceous Park');
  const beforeA = world.view('a').ownPark.s;
  const beforeB = world.view('b').ownPark;
  const result = world.command('a', { type: 'hireStaff', staff: 'keeper', playerId: 'b' });
  assert.equal(result.ok, true);
  const afterA = world.view('a').ownPark.s;
  assert.equal(afterA.staff.length, beforeA.staff.length + 1);
  assert.equal(afterA.money, beforeA.money - result.cost);
  assert.deepEqual(world.view('b').ownPark, beforeB);
  assert.deepEqual(world.view('a').parks, [{ id: 'a', name: 'Amber Park' }, { id: 'b', name: 'Cretaceous Park' }]);
  assert.throws(() => world.view('unknown'), /Unknown player/);
});

test('clients cannot invoke debug actions or supply unchecked commands', () => {
  const world = createWorld({ maxPlayers: 1 });
  world.join('a', 'Amber Park');
  const before = world.view('a');
  assert.throws(() => world.command('a', { type: 'spawnAnimal' }), /Unsupported/);
  assert.throws(() => world.command('a', { type: 'hireStaff', staff: 'constructor' }), /Invalid/);
  assert.throws(() => world.command('a', { type: 'placePath', i: -1, j: 0, path: 'paved' }), /Invalid/);
  assert.throws(() => world.command('a', { type: 'setSpeed', speed: 100 }), /Unsupported/);
  assert.throws(() => world.join('b', 'Other Park'), /full/);
  world.join('a', 'Replacement');
  assert.deepEqual(world.view('a'), before);
});

test('one fixed world clock advances both headless parks', () => {
  const world = createWorld();
  world.join('a', 'Amber Park');
  world.join('b', 'Other Park');
  const startA = world.view('a').ownPark.s.time;
  const startB = world.view('b').ownPark.s.time;
  for (let i = 0; i < 40; i++) world.tick();
  assert.equal(world.view('a').ticks, 40);
  assert.equal(world.view('b').ticks, 40);
  assert.ok(world.view('a').ownPark.s.time > startA);
  assert.ok(world.view('b').ownPark.s.time > startB);
});

test('new Live parks start with closed gates while restored parks keep their setting', () => {
  const park = createPark({ seed: 17 });
  assert.equal(JSON.parse(park.checkpoint()).s.open, false);
  assert.equal(park.command({ type: 'setOpen', open: true }).ok, true);
  const restored = createPark({ save: park.checkpoint() });
  assert.equal(JSON.parse(restored.checkpoint()).s.open, true);
});

test('server catalog and additional controls use the original simulation and ignore client options', () => {
  const park = createPark({ seed: 17 });
  const catalog = park.catalog();
  assert.ok(catalog.fences.some(f => f.id === 'chainlink'));
  assert.ok(catalog.objects.some(o => o.id === 'research_lab'));
  assert.ok(catalog.animals.some(a => a.id === 'dryosaurus'));
  assert.ok(!catalog.animals.some(a => a.id === 'deer'));
  assert.equal(park.command({ type: 'setOpen', open: false }).ok, true);
  assert.equal(park.command({ type: 'setTicketPrice', price: 33, dry: true }).ok, true);
  const state = JSON.parse(park.checkpoint()).s;
  assert.equal(state.open, false);
  assert.equal(state.ticketPrice, 33);
  const before = park.checkpoint();
  for (const command of [
    { type: 'paintTerrain', i: 5, j: 5, terrain: 'grass', radius: 100000 },
    { type: 'placeFence', edge: { axis: 'x', i: 0.5, j: 0 }, fence: 'chainlink' },
    { type: 'placeObject', i: 3, j: 3, object: '__proto__', rotation: 0 },
    { type: 'setTicketPrice', price: -1 },
    { type: 'setOpen', open: 'false' },
    { type: 'addAnimal', i: 5, j: 5, species: 'deer' },
    { type: 'releaseForSale', animalId: 1, price: 1000000 },
    { type: 'receivePurchase', price: 1 }
  ]) assert.throws(() => park.command(command), /Invalid|Unsupported/);
  assert.equal(park.checkpoint(), before);
});
