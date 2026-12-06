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
