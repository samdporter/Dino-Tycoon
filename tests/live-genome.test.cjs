const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPark } = require('../server/live/park.cjs');
const { stageGenomeSale } = require('../server/live/trade.cjs');
const { location } = require('../server/live/geography.cjs');
const state = park => JSON.parse(park.checkpoint()).s;
function parkWithGenome(q, money) {
  const save = JSON.parse(createPark({seed:17}).checkpoint());
  save.s.research.genomes.dryosaurus = q;
  if (money !== undefined) save.s.money = money;
  return createPark({save:JSON.stringify(save)});
}
const fixture = () => ({seller:parkWithGenome(85),buyer:parkWithGenome(40),
  offer:{species:'dryosaurus',quality:85,price:250}});

test('genome licence copies completion, retains seller knowledge, and conserves currency', () => {
  const f=fixture(), a=f.seller.checkpoint(), b=f.buyer.checkpoint();
  const result=stageGenomeSale(f);
  assert.equal(result.ok,true,result.msg);
  assert.equal(state(result.seller).money,state(f.seller).money+250);
  assert.equal(state(result.buyer).money,state(f.buyer).money-250);
  assert.equal(state(result.seller).research.genomes.dryosaurus,85);
  assert.equal(state(result.buyer).research.genomes.dryosaurus,85);
  assert.deepEqual(state(result.buyer).research.traits,state(f.buyer).research.traits);
  assert.equal(state(result.buyer).animals.length,state(f.buyer).animals.length);
  assert.equal(f.seller.checkpoint(),a);
  assert.equal(f.buyer.checkpoint(),b);
  assert.equal(state(createPark({save:result.buyer.checkpoint()})).research.genomes.dryosaurus,85);
});

test('genome sales reject inadequate knowledge, no improvement, insufficient funds, and invalid species', () => {
  const f=fixture(), a=f.seller.checkpoint(), b=f.buyer.checkpoint();
  for(const patch of [
    {offer:{...f.offer,quality:90}},
    {offer:{...f.offer,quality:49}},
    {offer:{...f.offer,price:0}},
    {offer:{...f.offer,species:'constructor'}},
    {buyer:parkWithGenome(90)},
    {buyer:parkWithGenome(40,0)},
    {buyer:f.seller}
  ]) assert.equal(stageGenomeSale({...f,...patch}).ok,false);
  assert.equal(f.seller.checkpoint(),a);
  assert.equal(f.buyer.checkpoint(),b);
});

test('genome transfer capabilities remain inaccessible through ordinary commands', () => {
  const {seller}=fixture(), before=seller.checkpoint();
  for(const type of ['licenseGenome','receiveGenome']) {
    assert.throws(()=>seller.command({type,species:'dryosaurus',quality:100,price:1}),/Unsupported/);
  }
  assert.equal(seller.checkpoint(),before);
});

test('runtime derives genome quality and price from server state and stored offer', async () => {
  const {createRuntime}=require('../server/live/runtime.cjs');
  const {seller,buyer,offer}=fixture();
  const offerId='00000000-0000-0000-0000-000000000001';
  const row={id:'world',name:'Research world',revision:1,ticks:0,members:[
    {id:'a',name:'Lab',checkpoint:JSON.parse(createPark({save:seller.checkpoint(),region:location('world','a').region}).checkpoint())},
    {id:'b',name:'Breeder',checkpoint:JSON.parse(createPark({save:buyer.checkpoint(),region:location('world','b').region}).checkpoint())}
  ]};
  let listed,receipt;
  const store={
    authenticate:async token=>token,
    loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected ordinary commit');},
    createGenomeOffer:async(w,s,r,species,name,price)=>{
      assert.deepEqual([w,s,r,species,price],['world','a',1,'dryosaurus',250]);
      listed={id:offerId,seller_id:s,species,animal_name:name,price,asset_kind:'genome',asset_metadata:{quality:85}};
      return offerId;
    },
    listOffers:async()=>listed?[listed]:[],
    getOffer:async()=>listed,
    acceptGenomeOffer:async(w,b,o,r,t,parks)=>{
      assert.deepEqual([w,b,o,r,t],['world','b',offerId,1,0]);
      row.members.forEach(m=>m.checkpoint=structuredClone(parks[m.id]));
      row.revision++;
      receipt={...listed,buyer_id:b,closed_at:'2026-12-06T00:00:00Z'};
      listed=null;
      return true;
    },
    listReceipts:async()=>receipt?[receipt]:[]
  };
  const runtime=createRuntime({store,now:()=>0});
  await runtime.marketCommand('a','world',{type:'listGenome',species:'dryosaurus',price:250,quality:100});
  const listing=(await runtime.market('b','world'))[0];
  assert.equal(listing.kind,'genome');
  assert.equal(listing.metadata.quality,85);
  await assert.rejects(runtime.marketCommand('a','world',{type:'buy',offerId}),{status:409});
  const result=await runtime.marketCommand('b','world',{type:'buy',offerId,price:1,quality:100});
  assert.equal(result.receipt.price,250);
  assert.equal(result.receipt.quality,85);
  assert.equal(row.members[0].checkpoint.s.research.genomes.dryosaurus,85);
  assert.equal(row.members[1].checkpoint.s.research.genomes.dryosaurus,85);
  assert.equal(row.members[1].checkpoint.s.money,state(buyer).money-250);
  assert.equal((await runtime.receipts('a','world'))[0].kind,'genome');
  await assert.rejects(runtime.marketCommand('b','world',{type:'buy',offerId}),{status:409});
});
