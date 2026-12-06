const { test } = require('node:test');
const assert = require('node:assert/strict');
const { stageDinosaurSale } = require('../server/live/trade.cjs');

function makePark({ save }) {
  const s = JSON.parse(save);
  return {
    checkpoint: () => JSON.stringify(s),
    releaseForSale(id, price) {
      const animal = s.animals.find(a => a.id === id);
      if (!animal) return { ok: false, msg: 'Not available' };
      s.animals = s.animals.filter(a => a.id !== id);
      s.money += price;
      return { ok: true, animal };
    },
    receivePurchase(animal, i, j, price) {
      if (s.money < price || i !== 5 || j !== 5) return { ok: false, msg: 'Cannot receive' };
      const id = s.nextId++;
      s.animals.push({ ...animal, id });
      s.money -= price;
      return { ok: true, id };
    }
  };
}
function fixture() {
  const animal = { id: 1, species: 'dryosaurus', name: 'Fern', genomeQ: 85, traits: ['docile'], age: 8 };
  const seller = makePark({ save: JSON.stringify({ money: 50, animals: [animal], nextId: 2 }) });
  const buyer = makePark({ save: JSON.stringify({ money: 200, animals: [], nextId: 6 }) });
  return { seller, buyer, offer: { animalId: 1, price: 100 }, destination: { i: 5, j: 5 }, makePark };
}
test('sale stages both sides, conserves money and animal identity, without changing active parks', () => {
  const f = fixture(), a = f.seller.checkpoint(), b = f.buyer.checkpoint();
  const result = stageDinosaurSale(f);
  assert.equal(result.ok, true);
  const sold = JSON.parse(result.seller.checkpoint()), bought = JSON.parse(result.buyer.checkpoint());
  assert.equal(sold.money, 150);
  assert.equal(bought.money, 100);
  assert.deepEqual(sold.animals, []);
  assert.deepEqual(bought.animals, [{ ...JSON.parse(a).animals[0], id: 6 }]);
  assert.equal(f.seller.checkpoint(), a);
  assert.equal(f.buyer.checkpoint(), b);
  assert.equal(result.receipt.newAnimalId, 6);
});
test('insufficient funds, invalid enclosure, missing animal and self-trade leave both parks unchanged', () => {
  for (const change of [
    { offer: { animalId: 1, price: 201 } },
    { destination: { i: 0, j: 0 } },
    { offer: { animalId: 99, price: 1 } },
    { offer: { animalId: 1, price: -5 } }
  ]) {
    const f = fixture(), a = f.seller.checkpoint(), b = f.buyer.checkpoint();
    assert.equal(stageDinosaurSale({ ...f, ...change }).ok, false);
    assert.equal(f.seller.checkpoint(), a);
    assert.equal(f.buyer.checkpoint(), b);
  }
  const f = fixture();
  assert.equal(stageDinosaurSale({ ...f, buyer: f.seller }).ok, false);
});

test('real engine transfer preserves dinosaur attributes and debits/credits the agreed price', () => {
  const vm = require('node:vm');
  const { simulationScripts, readScript } = require('./game-scripts.cjs');
  const { createPark } = require('../server/live/park.cjs');
  function fixture(withAnimal) {
    const ctx = vm.createContext({ console,
      btoa: s => Buffer.from(s, 'binary').toString('base64'),
      atob: s => Buffer.from(s, 'base64').toString('binary') });
    vm.runInContext('var window = globalThis;', ctx);
    for (const file of simulationScripts(false, true)) vm.runInContext(readScript(file), ctx, { filename: file });
    const z = ctx.Z;
    z.Sim.newGame({ seed: 17, money: 100000 });
    const n = z.N, s = z.state, water = z.DATA.terrain.findIndex(t => t.id === 'water');
    let area;
    search: for (let j = 2; j < n - 8; j++) candidate: for (let i = 2; i < n - 8; i++) {
      for (let y = j; y < j + 6; y++) for (let x = i; x < i + 6; x++) {
        const t = x + y * n;
        if (!z.Sim.inMap(x,y) || s.path[t] || s.tileObj[t] || s.terrain[t] === water || z.Sim.isCliff(x,y)) continue candidate;
      }
      area = { i, j };
      break search;
    }
    assert.ok(area, 'Need clear land for test enclosure');
    const { i, j } = area;
    for (let k = 0; k < 6; k++) {
      for (const edge of [{axis:'x',i:i+k,j}, {axis:'x',i:i+k,j:j+6},
        {axis:'z',i,j:j+k}, {axis:'z',i:i+6,j:j+k}]) {
        assert.equal(z.Sim.placeFence(edge, 'chainlink').ok, true);
      }
    }
    const destination = {i:i+2,j:j+2};
    let animal;
    if (withAnimal) {
      // Trusted fixture only. Production commands cannot spawn animals.
      animal = z.Sim.spawnAnimal('dryosaurus',destination.i,destination.j,{q:83,sex:'f'});
      assert.ok(animal.enc);
      animal.name = 'Fern';
    }
    return { park: createPark({save:z.Sim.save()}), destination, animalId: animal?.id };
  }
  const a = fixture(true), b = fixture(false);
  const beforeA = JSON.parse(a.park.checkpoint()).s, beforeB = JSON.parse(b.park.checkpoint()).s;
  const original = beforeA.animals.find(x => x.id === a.animalId);
  const result = stageDinosaurSale({seller:a.park,buyer:b.park,
    offer:{animalId:a.animalId,price:250},destination:b.destination});
  assert.equal(result.ok,true,result.msg);
  const afterA = JSON.parse(result.seller.checkpoint()).s, afterB = JSON.parse(result.buyer.checkpoint()).s;
  assert.equal(afterA.money,beforeA.money+250);
  assert.equal(afterB.money,beforeB.money-250);
  assert.equal(afterA.animals.length,beforeA.animals.length-1);
  assert.equal(afterB.animals.length,beforeB.animals.length+1);
  const transferred = afterB.animals.find(x => x.id === result.receipt.newAnimalId);
  for (const key of ['species','name','sex','age','genomeQ','traits','health','lineageId','parentIds']) assert.deepEqual(transferred[key],original[key]);
  assert.equal(JSON.parse(a.park.checkpoint()).s.money,beforeA.money);
  assert.equal(JSON.parse(b.park.checkpoint()).s.money,beforeB.money);
});
