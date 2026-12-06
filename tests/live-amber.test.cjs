const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const { stageAmberSale } = require('../server/live/trade.cjs');

const state = park => JSON.parse(park.checkpoint()).s;
function setup() {
  const seller = createPark({seed:17}), buyer = createPark({seed:18});
  const sample = state(seller).research.samples[0];
  const metadata = {site:sample.site,grade:sample.grade,day:sample.day,degraded:!!sample.degraded};
  return {seller,buyer,offer:{sampleId:sample.id,price:250,metadata}};
}

test('real engine amber sale preserves sample provenance and conserves currency', () => {
  const fixture = setup(), {seller,buyer,offer} = fixture;
  const a = seller.checkpoint(), b = buyer.checkpoint();
  const beforeA = state(seller), beforeB = state(buyer);
  const result = stageAmberSale(fixture);
  assert.equal(result.ok,true,result.msg);
  const afterA = state(result.seller), afterB = state(result.buyer);
  assert.equal(afterA.money,beforeA.money+250);
  assert.equal(afterB.money,beforeB.money-250);
  assert.equal(afterA.research.samples.length,beforeA.research.samples.length-1);
  assert.ok(!afterA.research.samples.some(s=>s.id===offer.sampleId));
  assert.equal(afterB.research.samples.length,beforeB.research.samples.length+1);
  const purchased = afterB.research.samples.find(s=>s.id===result.receipt.newSampleId);
  assert.deepEqual(purchased,{id:result.receipt.newSampleId,...offer.metadata});
  assert.equal(seller.checkpoint(),a);
  assert.equal(buyer.checkpoint(),b);
  const restored = createPark({save:result.buyer.checkpoint()});
  assert.deepEqual(state(restored).research.samples.find(s=>s.id===purchased.id),purchased);
});

test('missing or changed amber, invalid prices and self-sales leave both parks unchanged', () => {
  const f = setup(), a = f.seller.checkpoint(), b = f.buyer.checkpoint();
  for(const patch of [
    {offer:{...f.offer,sampleId:999999}},
    {offer:{...f.offer,metadata:{...f.offer.metadata,grade:99}}},
    {offer:{...f.offer,price:0}},
    {buyer:f.seller}
  ]) assert.equal(stageAmberSale({...f,...patch}).ok,false);
  assert.equal(f.seller.checkpoint(),a);
  assert.equal(f.buyer.checkpoint(),b);
});

test('insufficient funds and a full cryo store reject amber purchases', () => {
  const f=setup(), a=f.seller.checkpoint();
  for(const full of [false,true]) {
    const save=JSON.parse(f.buyer.checkpoint());
    if(full) {
      const samples=save.s.research.samples;
      const capacity=f.buyer.research().summary.sampleCap;
      while(samples.length<capacity) samples.push({...samples[0],id:save.s.nextId++});
    } else save.s.money=0;
    const buyer=createPark({save:JSON.stringify(save)}), before=buyer.checkpoint();
    const result=stageAmberSale({...f,buyer});
    assert.equal(result.ok,false);
    assert.match(result.msg,full?/store is full/:/Not enough money/);
    assert.equal(buyer.checkpoint(),before);
  }
  assert.equal(f.seller.checkpoint(),a);
});

test('trusted amber transfer methods cannot be invoked as player commands', () => {
  const {seller,offer}=setup(), before=seller.checkpoint();
  for(const type of ['releaseAmber','receiveAmber']) {
    assert.throws(()=>seller.command({type,sampleId:offer.sampleId,price:1}),/Unsupported/);
  }
  assert.equal(seller.checkpoint(),before);
});
