const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('../server/live/runtime.cjs');

function setup() {
  const id = 'world', offerId = '00000000-0000-0000-0000-000000000001';
  const dinosaur = { id: 1, name: 'Fern', species: 'dryosaurus', genomeQ: 83 };
  const checkpoint = (money, animals) => ({v:2,s:{money,animals,nextId:5}});
  const row = {id,name:'World',revision:1,ticks:0,members:[
    {id:'a',name:'Seller',checkpoint:checkpoint(100,[dinosaur])},
    {id:'b',name:'Buyer',checkpoint:checkpoint(500,[])},
    {id:'c',name:'Third park',checkpoint:checkpoint(500,[])}
  ]};
  let offer = null, fail = false, receipt;
  const store = {
    authenticate: async token => token,
    loadWorld: async world => world === id ? structuredClone(row) : null,
    commitWorld: async (world,revision,ticks,parks) => {
      if (world !== id || revision !== row.revision || fail) return false;
      row.revision++; row.ticks = ticks;
      row.members.forEach(m => m.checkpoint = structuredClone(parks[m.id]));
      return true;
    },
    listOffers: async () => offer ? [structuredClone(offer)] : [],
    listReceipts: async () => receipt ? [{
      id:offerId,seller_id:'a',buyer_id:receipt.buyer,species:'dryosaurus',
      animal_name:'Fern',price:receipt.price,closed_at:'2026-01-01T00:00:00Z'
    }] : [],
    getOffer: async (world,requested) => offer?.id === requested ? structuredClone(offer) : null,
    createOffer: async (world,seller,revision,animal,price) => {
      if (offer || revision !== row.revision) return null;
      offer = {id:offerId,seller_id:seller,animal_id:animal.id,animal_name:animal.name,species:animal.species,price};
      return offerId;
    },
    cancelOffer: async (world,seller,requested) => {
      if (!offer || offer.seller_id !== seller || offer.id !== requested) return false;
      offer = null;
      return true;
    },
    acceptOffer: async (world,buyer,requested,revision,ticks,parks,newAnimalId) => {
      if (!offer || offer.id !== requested || offer.seller_id === buyer) return false;
      if (!await store.commitWorld(world,revision,ticks,parks)) return false;
      receipt = {buyer,price:offer.price,newAnimalId};
      offer = null;
      return true;
    }
  };
  function makePark({save}) {
    const state = JSON.parse(save);
    return {
      checkpoint: () => JSON.stringify(state),
      tick() {},
      releaseForSale(id,price) {
        const animal = state.s.animals.find(a => a.id === id);
        if (!animal) return {ok:false,msg:'Missing animal'};
        state.s.animals = state.s.animals.filter(a => a.id !== id);
        state.s.money += price;
        return {ok:true,animal};
      },
      receivePurchase(animal,i,j,price) {
        if (i !== 5 || j !== 5 || state.s.money < price) return {ok:false,msg:'Cannot receive'};
        const id = state.s.nextId++;
        state.s.animals.push({...animal,id}); state.s.money -= price;
        return {ok:true,id};
      }
    };
  }
  const runtime = createRuntime({store,makePark,now:()=>0});
  return {runtime,id,offerId,row,receipt:()=>receipt,fail:()=>{fail=true;}};
}

test('world members can list and purchase once; stored price overrides client price', async () => {
  const {runtime,id,offerId,row,receipt} = setup();
  await assert.rejects(runtime.market('outsider',id),{status:404});
  await assert.rejects(runtime.marketCommand('b',id,{type:'list',animalId:1,price:250}),{status:409});
  await runtime.marketCommand('a',id,{type:'list',animalId:1,price:250,sellerId:'b'});
  const offers = await runtime.market('b',id);
  assert.deepEqual(offers,[{id:offerId,seller:'Seller',mine:false,species:'dryosaurus',name:'Fern',price:250}]);
  await assert.rejects(runtime.marketCommand('b',id,{type:'cancel',offerId}),{status:409});
  await assert.rejects(runtime.marketCommand('a',id,{type:'buy',offerId,i:5,j:5}),{status:409});
  await assert.rejects(runtime.marketCommand('b',id,{type:'buy',offerId,i:0,j:0}),{status:409});
  assert.equal(row.members[0].checkpoint.s.money,100);
  const results = await Promise.allSettled([
    runtime.marketCommand('b',id,{type:'buy',offerId,i:5,j:5,price:1}),
    runtime.marketCommand('c',id,{type:'buy',offerId,i:5,j:5})
  ]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.filter(r=>r.status==='rejected').length,1);
  assert.equal(row.members[0].checkpoint.s.money,350);
  assert.equal(row.members[0].checkpoint.s.animals.length,0);
  assert.equal(row.members.reduce((sum,m)=>sum+m.checkpoint.s.money,0),1100);
  assert.equal(row.members.reduce((sum,m)=>sum+m.checkpoint.s.animals.length,0),1);
  assert.equal(receipt().price,250);
  assert.deepEqual(await runtime.market('a',id),[]);
  const sold = await runtime.receipts('a',id);
  const bought = await runtime.receipts(receipt().buyer,id);
  assert.equal(sold[0].direction,'sold');
  assert.equal(bought[0].direction,'bought');
  assert.equal(bought[0].counterparty,'Seller');
  assert.deepEqual(await runtime.receipts(receipt().buyer === 'b' ? 'c' : 'b',id),[]);
  await assert.rejects(runtime.receipts('outsider',id),{status:404});
});

test('a rejected atomic sale discards staged state; cancellation is seller-only', async () => {
  const {runtime,id,offerId,row,fail} = setup();
  await runtime.marketCommand('a',id,{type:'list',animalId:1,price:250});
  await runtime.marketCommand('a',id,{type:'cancel',offerId});
  assert.deepEqual(await runtime.market('b',id),[]);
  await runtime.marketCommand('a',id,{type:'list',animalId:1,price:250});
  fail();
  await assert.rejects(runtime.marketCommand('b',id,{type:'buy',offerId,i:5,j:5}),{status:409});
  assert.equal(row.members[0].checkpoint.s.money,100);
  assert.equal((await runtime.snapshot('b',id)).ownPark.s.money,500);
  assert.equal((await runtime.snapshot('a',id)).ownPark.s.animals.length,1);
});
