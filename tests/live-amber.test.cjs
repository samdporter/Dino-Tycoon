const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const { stageAmberSale } = require('../server/live/trade.cjs');
const { location } = require('../server/live/geography.cjs');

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

test('runtime routes amber purchase to amber RPC without an enclosure tile, preserving private receipts', async () => {
  const {createRuntime}=require('../server/live/runtime.cjs');
  const {seller,buyer,offer}=setup();
  const offerId='00000000-0000-0000-0000-000000000001';
  const row={id:'world',name:'Amber world',revision:1,ticks:0,members:[
    {id:'a',name:'Excavator',checkpoint:JSON.parse(createPark({save:seller.checkpoint(),region:location('world','a').region}).checkpoint())},
    {id:'b',name:'Laboratory',checkpoint:JSON.parse(createPark({save:buyer.checkpoint(),region:location('world','b').region}).checkpoint())}
  ]};
  let listed,receipt;
  const store={
    authenticate:async token=>token,
    loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected ordinary commit');},
    createAmberOffer:async(w,s,r,sampleId,price)=>{
      assert.deepEqual([w,s,r,sampleId,price],['world','a',1,offer.sampleId,250]);
      listed={id:offerId,seller_id:s,animal_id:sampleId,price,asset_kind:'amber',
        asset_metadata:offer.metadata,species:offer.metadata.site,animal_name:'Amber'};
      return offerId;
    },
    listOffers:async()=>listed?[listed]:[],
    getOffer:async()=>listed,
    acceptAmberOffer:async(w,b,o,r,t,parks,id)=>{
      assert.deepEqual([w,b,o,r,t],['world','b',offerId,1,0]);
      for(const m of row.members) m.checkpoint=structuredClone(parks[m.id]);
      row.revision++;
      receipt={...listed,buyer_id:b,closed_at:'2026-12-06T00:00:00Z'};
      assert.ok(parks.b.s.research.samples.some(s=>s.id===id));
      listed=null;
      return true;
    },
    listReceipts:async()=>receipt?[receipt]:[]
  };
  const runtime=createRuntime({store,now:()=>0});
  await assert.rejects(runtime.marketCommand('b','world',{type:'listAmber',sampleId:999999,price:250}),{status:409});
  await runtime.marketCommand('a','world',{type:'listAmber',sampleId:offer.sampleId,price:250});
  assert.equal((await runtime.market('b','world'))[0].kind,'amber');
  const result=await runtime.marketCommand('b','world',{type:'buy',offerId,price:1});
  assert.equal(result.receipt.price,250);
  assert.equal(row.members[0].checkpoint.s.money,state(seller).money+250);
  assert.equal(row.members[1].checkpoint.s.money,state(buyer).money-250);
  assert.equal((await runtime.receipts('a','world'))[0].kind,'amber');
  await assert.rejects(runtime.marketCommand('b','world',{type:'buy',offerId}),{status:409});
  await assert.rejects(runtime.market('outsider','world'),{status:404});
});
