const {test}=require('node:test');
const assert=require('node:assert/strict');
const {location,distance,freightQuote,worldMap}=require('../server/live/geography.cjs');
const {createRuntime}=require('../server/live/runtime.cjs');
const id='10000000-0000-4000-8000-000000000001',offerId='20000000-0000-4000-8000-000000000001';
test('Stable world-specific locations and privacy-safe map survive membership changes',()=>{
  const parks=new Map([['a',{name:'A',engine:{secret:42}}],['b',{name:'B'}]]);
  const before=worldMap(id,parks,'a');
  parks.set('c',{name:'C'});
  const after=worldMap(id,parks,'a');
  assert.deepEqual(before.parks,after.parks.filter(p=>p.name!=='C'));
  assert.equal(before.parks[0].mine,true);
  assert.equal(before.parks[0].km,0);
  assert.ok(before.parks.every(p=>p.x>=0&&p.x<1000&&p.y>=0&&p.y<1000));
  assert.ok(!JSON.stringify(after).includes('secret'));
  assert.notDeepEqual(location(id,'a'),location('other','a'));
});
test('Freight is symmetric and restricted to physical assets',()=>{
  const km=distance(location(id,'a'),location(id,'b'));
  assert.deepEqual(freightQuote(id,'a','b','dinosaur'),{km,fee:100+2*Math.ceil(km/10)});
  assert.deepEqual(freightQuote(id,'a','b','egg'),{km,fee:50+Math.ceil(km/10)});
  assert.deepEqual(freightQuote(id,'b','a','amber'),{km,fee:15+Math.ceil(km/20)});
  assert.equal(freightQuote(id,'a','b','genome'),null);
  assert.equal(freightQuote(id,'a','b','stud'),null);
  assert.equal(freightQuote(id,'a','a','amber'),null);
});
test('Runtime confirms freight quote, reloads charged balance and rejects duplicate purchase',async()=>{
  const row={name:'World',revision:0,ticks:0,members:[
    {id:'a',name:'Seller',checkpoint:{s:{money:1000,animals:[{id:1,species:'dryosaurus'}]}}},
    {id:'b',name:'Buyer',checkpoint:{s:{money:1000,animals:[]}}}
  ]};
  const offer={id:offerId,seller_id:'a',animal_id:1,animal_name:'Fern',species:'dryosaurus',price:250,asset_kind:'dinosaur'};
  let sold=false,calls=0;
  const store={
    authenticate:async token=>token,loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected commit');},
    listOffers:async()=>sold?[]:[offer],getOffer:async()=>sold?null:offer,
    acceptFreightedOffer:async(w,b,o,rev,ticks,parks,newId,fee)=>{
      calls++;assert.equal(rev,row.revision);assert.equal(newId,2);
      assert.equal(parks.a.s.money,1250);assert.equal(parks.b.s.money,750);
      parks.b.s.money-=fee;row.members.forEach(m=>m.checkpoint=parks[m.id]);row.revision++;sold=true;return true;
    }
  };
  function makePark({save}){
    const p=JSON.parse(save);
    return {checkpoint:()=>JSON.stringify(p),tick:()=>{},
      releaseForSale:(id,price)=>{const animal=p.s.animals.pop();p.s.money+=price;return {ok:true,animal};},
      receivePurchase:(animal,i,j,price)=>{p.s.animals.push({...animal,id:2});p.s.money-=price;return {ok:true,id:2};}
    };
  }
  const runtime=createRuntime({store,makePark,now:()=>0});
  const [listing]=await runtime.market('b',id);
  const fee=listing.freight.fee;
  const buy={type:'buy',offerId,i:1,j:1,freightFee:fee};
  await assert.rejects(runtime.marketCommand('b',id,{...buy,freightFee:fee-1}),{status:409});
  assert.equal(calls,0);
  const result=await runtime.marketCommand('b',id,buy);
  assert.equal(result.ownPark.s.money,750-fee);
  assert.equal(result.receipt.freight.fee,fee);
  assert.equal((await runtime.snapshot('a',id)).ownPark.s.money,1250);
  await assert.rejects(runtime.marketCommand('b',id,buy),{status:409});
  assert.equal(calls,1);
});

test('Freight quote matches the hosted SQL reference vector',()=>{
  const seller='20000000-0000-4000-8000-000000000001';
  const buyer='30000000-0000-4000-8000-000000000001';
  assert.deepEqual(freightQuote(id,seller,buyer,'dinosaur'),{km:280,fee:156});
  assert.deepEqual(freightQuote(id,seller,buyer,'egg'),{km:280,fee:78});
  assert.deepEqual(freightQuote(id,seller,buyer,'amber'),{km:280,fee:29});
});
