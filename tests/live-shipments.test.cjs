const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPark}=require('../server/live/park.cjs');
const {createRuntime}=require('../server/live/runtime.cjs');
const {stageDispatch,stageCollection,shipmentView,quote}=require('../server/live/shipments.cjs');
const state=p=>JSON.parse(p.checkpoint()).s;
const sample={site:'morrison',grade:2,day:1,degraded:false};
const world='10000000-0000-4000-8000-000000000001',offerId='20000000-0000-4000-8000-000000000001';
function amberFixture(){
  const seller=JSON.parse(createPark({seed:17}).checkpoint()),buyer=JSON.parse(createPark({seed:18}).checkpoint());
  seller.s.money=1000;buyer.s.money=1000;
  seller.s.research.samples=[{id:12345,...sample}];buyer.s.research.samples=[];
  return {seller:createPark({save:JSON.stringify(seller)}),buyer:createPark({save:JSON.stringify(buyer)}),
    offer:{id:offerId,asset_kind:'amber',seller_id:'a',animal_id:12345,price:250,asset_metadata:sample},freight:{fee:29}};
}
test('Amber dispatch removes cargo, debits exact funds and collection is capacity checked',()=>{
  const f=amberFixture(),staged=stageDispatch(f);
  assert.equal(state(staged.seller).money,1250);
  assert.equal(state(staged.buyer).money,721);
  assert.equal(state(staged.seller).research.samples.length,0);
  assert.equal(state(staged.buyer).research.samples.length,0);
  const full=JSON.parse(staged.buyer.checkpoint());
  full.s.research.samples=Array.from({length:staged.buyer.research().summary.sampleCap},(_,i)=>({id:20000+i,...sample}));
  assert.throws(()=>stageCollection({buyer:createPark({save:JSON.stringify(full)}),shipment:{kind:'amber',cargo:sample},input:{}}),{status:409});
  const collected=stageCollection({buyer:staged.buyer,shipment:{kind:'amber',cargo:sample},input:{}});
  assert.equal(state(collected.buyer).money,721);
  assert.deepEqual(state(collected.buyer).research.samples[0],{id:collected.newId,...sample});
  assert.equal(state(f.seller).research.samples.length,1);
  assert.equal(state(f.buyer).money,1000);
});
test('Shipment staging rejects stale metadata and insufficient total funds without mutating originals',()=>{
  const f=amberFixture();
  assert.throws(()=>stageDispatch({...f,offer:{...f.offer,asset_metadata:{...sample,grade:3}}}),{status:409});
  const poor=JSON.parse(f.buyer.checkpoint());poor.s.money=260;
  assert.throws(()=>stageDispatch({...f,buyer:createPark({save:JSON.stringify(poor)})}),{status:409});
  assert.equal(state(f.seller).money,1000);
  assert.equal(state(f.seller).research.samples.length,1);
});
test('Shipment roles and arrival use authoritative time without exposing private cargo',()=>{
  const parks=new Map([['a',{name:'Seller'}],['b',{name:'Buyer'}],['c',{name:'Carrier'}]]);
  const arrival=Date.parse('2026-12-06T12:00:00Z');
  const row={id:offerId,kind:'amber',seller_id:'a',buyer_id:'b',fee:29,km:280,price:250,arrives_at:new Date(arrival).toISOString(),cargo:sample};
  assert.equal(shipmentView(row,parks,'b',arrival-1).canCollect,false);
  assert.equal(shipmentView(row,parks,'c',arrival-1).canCarry,true);
  assert.equal(shipmentView(row,parks,'a',arrival-1).canCarry,false);
  assert.equal(shipmentView(row,parks,'b',arrival).canCollect,true);
  const view=shipmentView({...row,carrier_id:'c'},parks,'c',arrival);
  assert.equal(view.canPay,true);assert.equal(view.reward,14);assert.ok(!('cargo' in view));
  assert.equal(view.sourceKind,'sale_offer');assert.equal(view.sourceId,offerId);
  const poView=shipmentView({...row,source_kind:'purchase_order',source_id:'po-1'},parks,'b',arrival);
  assert.equal(poView.sourceKind,'purchase_order');assert.equal(poView.sourceId,'po-1');
  assert.equal(quote(world,'a','b','amber').deliveryMinutes,2+Math.ceil(quote(world,'a','b','amber').km/100));

  const exchangeWd=shipmentView({
    ...row,
    seller_id:'b',
    buyer_id:'b',
    source_kind:'warehouse_withdrawal',
    source_id:'lot-ex-1',
    carrier_id:'c',
    carrier_payout:47,
    carrier_speed_tier:'express'
  },parks,'c',arrival);
  assert.equal(exchangeWd.from,'World Exchange');
  assert.equal(exchangeWd.reward,47);
  assert.equal(exchangeWd.carrierSpeedTier,'express');
});
test('Runtime dispatch and collection remain distinct across restart and reject premature or repeated collection',async()=>{
  const f=amberFixture();
  let wall=Date.parse('2026-12-06T12:00:00Z'),shipment=null;
  const row={name:'World',revision:0,ticks:0,members:[{id:'a',name:'Seller',checkpoint:JSON.parse(f.seller.checkpoint())},{id:'b',name:'Buyer',checkpoint:JSON.parse(f.buyer.checkpoint())}]};
  const store={
    authenticate:async t=>t,loadWorld:async()=>({...structuredClone(row),economic_now:new Date(wall).toISOString()}),
    commitWorld:async(w,rev,ticks,parks)=>{if(rev!==row.revision)return false;row.revision++;row.members.forEach(m=>m.checkpoint=structuredClone(parks[m.id]));return true;},
    listOffers:async()=>shipment?[]:[f.offer],getOffer:async()=>shipment?null:f.offer,
    acceptFreightedOffer:async()=>{throw Error('Immediate transfer forbidden');},
    dispatchShipment:async(w,b,o,rev,ticks,parks,cargo,fee)=>{
      if(shipment||!await store.commitWorld(w,rev,ticks,parks))return false;
      shipment={id:o,kind:'amber',seller_id:'a',buyer_id:b,cargo,fee,arrives_at:new Date(wall+1000).toISOString()};return true;
    },
    listShipments:async()=>shipment?[shipment]:[],
    getShipment:async(w,b,o)=>shipment?.buyer_id===b?shipment:null,
    collectShipment:async(w,b,o,rev,ticks,parks,newId)=>{
      if(shipment.collected_at||!await store.commitWorld(w,rev,ticks,parks))return false;
      shipment.collected_at=new Date(wall).toISOString();return true;
    }
  };
  const options={store,now:()=>0};
  let runtime=createRuntime(options);
  const [listing]=await runtime.market('b',world);
  const result=await runtime.marketCommand('b',world,{type:'buy',offerId,freightFee:listing.freight.fee});
  assert.equal(result.shipmentId,offerId);
  assert.equal(result.ownPark.s.research.samples.length,0);
  await assert.rejects(runtime.shipmentCommand('b',world,{type:'collect',shipmentId:offerId}),{status:409});
  wall+=1000;runtime=createRuntime(options);
  await assert.rejects(runtime.shipmentCommand('a',world,{type:'collect',shipmentId:offerId}),{status:409});
  const received=await runtime.shipmentCommand('b',world,{type:'collect',shipmentId:offerId});
  assert.equal(received.ownPark.s.research.samples.length,1);
  assert.equal(received.ownPark.s.money,1000-250-listing.freight.fee);
  await assert.rejects(runtime.shipmentCommand('b',world,{type:'collect',shipmentId:offerId}),{status:409});
});
