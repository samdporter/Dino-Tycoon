const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {simulationScripts,readScript}=require('./game-scripts.cjs');
const {createPark}=require('../server/live/park.cjs');
const {stageEggSale,stageStudSale}=require('../server/live/trade.cjs');
const state=p=>JSON.parse(p.checkpoint()).s;
const copy=x=>JSON.parse(JSON.stringify(x));
function fixture(namespace) {
  const ctx=vm.createContext({console,btoa:s=>Buffer.from(s,'binary').toString('base64'),atob:s=>Buffer.from(s,'base64').toString('binary')});
  vm.runInContext('var window=globalThis;',ctx);
  for(const file of simulationScripts(false,true))vm.runInContext(readScript(file),ctx,{filename:file});
  const z=ctx.Z;
  z.Sim.newGame({seed:17,money:100000});
  z.state.liveIdentity=namespace;
  const n=z.N,s=z.state,water=z.DATA.terrain.findIndex(t=>t.id==='water');
  let area;
  search: for(let j=2;j<n-8;j++)candidate: for(let i=2;i<n-8;i++){
    for(let y=j;y<j+6;y++)for(let x=i;x<i+6;x++){
      const t=x+y*n;
      if(!z.Sim.inMap(x,y)||s.path[t]||s.tileObj[t]||s.terrain[t]===water||z.Sim.isCliff(x,y))continue candidate;
    }
    area={i,j};break search;
  }
  assert.ok(area,'Need clear land');
  const {i,j}=area;
  for(let k=0;k<6;k++)for(const e of [{axis:'x',i:i+k,j},{axis:'x',i:i+k,j:j+6},{axis:'z',i,j:j+k},{axis:'z',i:i+6,j:j+k}])
    assert.equal(z.Sim.placeFence(e,'chainlink').ok,true);
  return {z,destination:{i:i+2,j:j+2}};
}
function eggFixture(){
  const a=fixture('breeder'),b=fixture('buyer');
  a.z.state.research.guaranteed=0;
  a.z.state.research.genomes.dryosaurus=85;
  a.z.state.research.traits.dryosaurus=['vivid'];
  const result=a.z.Sim.addAnimal('dryosaurus',a.destination.i,a.destination.j);
  assert.equal(result.ok,true,result.msg);
  const egg=a.z.state.research.eggs.find(e=>e.id===result.eggId);
  assert.equal(egg.genomeQ,85);
  // Incubation progress and cold damage survive resale.
  egg.t=egg.total/2;egg.cold=3;egg.ca=0.5;
  b.z.state.research.genomes.dryosaurus=0;
  b.z.state.research.traits.dryosaurus=[];
  const metadata=copy({species:egg.species,lineageId:egg.lineageId,genomeQ:egg.genomeQ,traits:egg.traits,chance:egg.chance});
  return {seller:createPark({save:a.z.Sim.save()}),buyer:createPark({save:b.z.Sim.save()}),
    offer:{eggId:egg.id,price:250,metadata},destination:b.destination,egg:copy(egg),buyerVM:b.z};
}
test('Real egg transfer preserves genetics, remaining incubation and cold damage, with exact payment',()=>{
  const f=eggFixture(),beforeA=f.seller.checkpoint(),beforeB=f.buyer.checkpoint();
  const r=stageEggSale(f);
  assert.equal(r.ok,true,r.msg);
  const a=state(r.seller),b=state(r.buyer);
  assert.equal(a.money,state(f.seller).money+250);
  assert.equal(b.money,state(f.buyer).money-250);
  assert.ok(!a.research.eggs.some(e=>e.id===f.offer.eggId));
  const egg=b.research.eggs.find(e=>e.id===r.receipt.newEggId);
  for(const key of ['species','lineageId','genomeQ','traits','chance','t','total','cold','ca'])assert.deepEqual(egg[key],f.egg[key]);
  assert.equal(egg.paid,0);
  assert.equal(b.research.genomes.dryosaurus,0);
  assert.deepEqual(b.research.traits.dryosaurus,[]);
  assert.equal(f.seller.checkpoint(),beforeA);
  assert.equal(f.buyer.checkpoint(),beforeB);
  assert.equal(state(createPark({save:r.buyer.checkpoint()})).research.eggs.find(e=>e.id===egg.id).lineageId,egg.lineageId);
  const z=f.buyerVM;
  assert.ok(z.Sim.load(r.buyer.checkpoint()));
  z.state.research.eggs.find(e=>e.id===egg.id).t=0;
  if(z.Power)z.Power.eggTick=()=>0;
  z.Sim.forceNext('hatch',true);
  z.Sim._step(0.05);
  const animal=z.state.animals.find(a=>a.lineageId===egg.lineageId);
  assert.ok(animal,'Transferred egg should hatch without a local genome');
  assert.equal(animal.genomeQ,85);
  assert.deepEqual(copy(animal.traits),['vivid']);
});
test('Egg transfers reject changed genetics, invalid destinations, guaranteed eggs and insufficient funds',()=>{
  const f=eggFixture(),a=f.seller.checkpoint(),b=f.buyer.checkpoint();
  for(const patch of [{offer:{...f.offer,metadata:{...f.offer.metadata,genomeQ:100}}},
    {destination:{i:-1,j:-1}},{buyer:f.seller},{offer:{...f.offer,price:1000001}}])
    assert.equal(stageEggSale({...f,...patch}).ok,false);
  const sellerSave=JSON.parse(a);
  sellerSave.s.research.eggs.find(e=>e.id===f.offer.eggId).guaranteed=true;
  assert.equal(stageEggSale({...f,seller:createPark({save:JSON.stringify(sellerSave)})}).ok,false);
  const buyerSave=JSON.parse(b);buyerSave.s.money=0;
  assert.equal(stageEggSale({...f,buyer:createPark({save:JSON.stringify(buyerSave)})}).ok,false);
  assert.equal(f.seller.checkpoint(),a);assert.equal(f.buyer.checkpoint(),b);
});
test('Paid breeding uses the foreign sire, preserves the sire and records both parents at birth',()=>{
  const a=fixture('sirepark'),b=fixture('dampark');
  const sire=a.z.Sim.spawnAnimal('dryosaurus',a.destination.i,a.destination.j,{q:90,sex:'m'});
  const dam=b.z.Sim.spawnAnimal('dryosaurus',b.destination.i,b.destination.j,{q:80,sex:'f'});
  sire.age=100;dam.age=100;dam.happiness=90;
  const enclosure=b.z.state.enclosures.find(e=>e.id===dam.enc);
  enclosure.suitability.dryosaurus=1;
  const cashA=a.z.state.money,cashB=b.z.state.money;
  const released=a.z.LiveTransfer.releaseStud(sire.id,200);
  assert.equal(released.ok,true,released.msg);
  const received=b.z.LiveTransfer.receiveStud(released.sire,dam.id,200);
  assert.equal(received.ok,true,received.msg);
  assert.equal(a.z.state.money,cashA+200);assert.equal(b.z.state.money,cashB-200);
  assert.ok(a.z.state.animals.some(x=>x.id===sire.id));
  assert.equal(dam.pregnant,1);
  assert.equal(b.z.LiveTransfer.receiveStud(released.sire,dam.id,200).ok,false);
  const restored=createPark({save:b.z.Sim.save()});
  assert.equal(state(restored).animals.find(x=>x.id===dam.id).liveSire.lineageId,sire.lineageId);
  b.z.state.time=0.99999999;
  b.z.Sim._step(0.05);
  const baby=b.z.state.animals.find(x=>x.baby&&x.parentIds?.includes(sire.lineageId));
  assert.ok(baby,'Expected a recorded cross-park birth');
  assert.deepEqual(copy(baby.parentIds),[dam.lineageId,sire.lineageId]);
  assert.equal(baby.genomeQ,85);
  assert.notEqual(baby.lineageId,dam.lineageId);
});
test('Breeding sale stages both sides and rejects changed quotes and incompatible females',()=>{
  const sire={species:'dryosaurus',lineageId:'a:1',name:'Sire',genomeQ:90};
  function makePark({save}){
    const s=JSON.parse(save);
    return {checkpoint:()=>JSON.stringify(s),releaseStud(id,price){
      if(id!==1||!s.sire)return {ok:false};s.money+=price;return {ok:true,sire:s.sire};
    },receiveStud(sire,id,price){
      if(id!==2||s.pregnant||s.money<price)return {ok:false};
      s.money-=price;s.pregnant=true;s.liveSire=sire;return {ok:true,femaleId:id};
    }};
  }
  const seller=makePark({save:JSON.stringify({money:100,sire})}),buyer=makePark({save:JSON.stringify({money:500,pregnant:false})});
  const f={seller,buyer,makePark,femaleId:2,offer:{animalId:1,price:250,metadata:sire}};
  const a=seller.checkpoint(),b=buyer.checkpoint(),r=stageStudSale(f);
  assert.equal(r.ok,true);assert.equal(JSON.parse(r.seller.checkpoint()).money,350);
  assert.equal(JSON.parse(r.buyer.checkpoint()).money,250);
  assert.equal(stageStudSale({...f,femaleId:999}).ok,false);
  assert.equal(stageStudSale({...f,offer:{...f.offer,metadata:{...sire,genomeQ:99}}}).ok,false);
  assert.equal(seller.checkpoint(),a);assert.equal(buyer.checkpoint(),b);
});
test('Legacy animal identities survive reload and trusted breeding methods cannot be invoked as commands',()=>{
  const {z,destination}=fixture('legacy');
  const a=z.Sim.spawnAnimal('dryosaurus',destination.i,destination.j,{sex:'m'});
  delete z.state.liveIdentity;delete a.lineageId;delete a.parentIds;
  const p=createPark({save:z.Sim.save(),identity:'legacy-stable'});
  const animal=state(p).animals.find(x=>x.id===a.id);
  assert.equal(animal.lineageId,'legacy-stable:'+a.id);assert.deepEqual(animal.parentIds,[]);
  assert.equal(state(createPark({save:p.checkpoint()})).animals.find(x=>x.id===a.id).lineageId,animal.lineageId);
  for(const type of ['releaseEgg','receiveEgg','releaseStud','receiveStud'])
    assert.throws(()=>p.command({type,animalId:a.id,price:1}),/Unsupported/);
});

for(const kind of ['egg','stud'])test('Runtime routes '+kind+' listings and purchases to the correct atomic transaction',async()=>{
  const {createRuntime}=require('../server/live/runtime.cjs');
  const offerId='00000000-0000-0000-0000-000000000001';
  const asset=kind==='egg'
    ? {species:'dryosaurus',lineageId:'a:7',genomeQ:85,traits:['vivid'],chance:0.8,t:5,total:10}
    : {species:'dryosaurus',lineageId:'a:7',genomeQ:85,name:'Fern'};
  const metadata=kind==='egg'
    ? {species:asset.species,lineageId:asset.lineageId,genomeQ:asset.genomeQ,traits:asset.traits,chance:asset.chance}
    : asset;
  const cp=(money,owns)=>({v:2,s:{money,owns,received:false}});
  const row={id:'world',name:'Industry',revision:1,ticks:0,members:[
    {id:'a',name:'Breeder',checkpoint:cp(100,true)},
    {id:'b',name:'Buyer',checkpoint:cp(500,false)}]};
  const makePark=({save})=>{
    const c=JSON.parse(save),s=c.s;
    return {checkpoint:()=>JSON.stringify(c),tick(){},
      releaseEgg(id,price){if(!s.owns||id!==7)return {ok:false};s.owns=false;s.money+=price;return {ok:true,egg:asset};},
      releaseStud(id,price){if(!s.owns||id!==7)return {ok:false};s.money+=price;return {ok:true,sire:asset};},
      receiveEgg(egg,i,j,price){if(i!==5||j!==6||s.money<price)return {ok:false};s.money-=price;s.received=true;return {ok:true,id:9};},
      receiveStud(sire,femaleId,price){if(femaleId!==8||s.money<price)return {ok:false};s.money-=price;s.received=true;return {ok:true,femaleId};}
    };
  };
  let listed,receipt;
  const create=async(w,actor,rev,assetId,price)=>{
    assert.deepEqual([w,actor,rev,assetId,price],['world','a',1,7,200]);
    listed={id:offerId,seller_id:actor,animal_id:assetId,species:asset.species,animal_name:'Asset',asset_kind:kind,price,asset_metadata:metadata};
    return offerId;
  };
  const accept=async(w,actor,offer,rev,ticks,parks,newId)=>{
    assert.deepEqual([w,actor,offer,rev,ticks,newId],['world','b',offerId,1,0,kind==='egg'?9:8]);
    assert.equal(parks.a.s.money,300);assert.equal(parks.b.s.money,300);
    assert.equal(parks.a.s.owns,kind==='stud');assert.equal(parks.b.s.received,true);
    row.members.forEach(m=>m.checkpoint=structuredClone(parks[m.id]));
    row.revision++;receipt={...listed,buyer_id:actor};listed=null;return true;
  };
  const store={authenticate:async t=>t,loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected ordinary commit');},
    listOffers:async()=>listed?[listed]:[],getOffer:async()=>listed,listReceipts:async()=>receipt?[receipt]:[],
    createEggOffer:create,createStudOffer:create,acceptEggOffer:accept,acceptStudOffer:accept};
  const runtime=createRuntime({store,makePark,now:()=>0});
  const listing=kind==='egg'?{type:'listEgg',eggId:7,price:200}:{type:'listStud',animalId:7,price:200};
  await runtime.marketCommand('a','world',listing);
  assert.equal((await runtime.market('b','world'))[0].kind,kind);
  await assert.rejects(runtime.marketCommand('b','world',{type:'buy',offerId}),{status:400});
  const buy={type:'buy',offerId,...(kind==='egg'?{i:5,j:6}:{femaleId:8}),price:1};
  const result=await runtime.marketCommand('b','world',buy);
  assert.equal(result.receipt.kind,kind);assert.equal(result.receipt.price,200);
  assert.equal((await runtime.snapshot('a','world')).ownPark.s.money,300);
  assert.equal((await runtime.receipts('b','world'))[0].kind,kind);
  await assert.rejects(runtime.marketCommand('b','world',buy),{status:409});
});

test('Dispatched egg keeps frozen genetics and incubation state until prepaid collection',()=>{
  const {stageDispatch,stageCollection}=require('../server/live/shipments.cjs');
  const f=eggFixture(),before=state(f.buyer);
  const offer={asset_kind:'egg',animal_id:f.offer.eggId,price:250,asset_metadata:f.offer.metadata};
  const staged=stageDispatch({...f,offer,freight:{fee:78}});
  assert.equal(state(staged.seller).research.eggs.some(e=>e.id===f.egg.id),false);
  assert.equal(state(staged.buyer).research.eggs.length,before.research.eggs.length);
  assert.equal(state(staged.buyer).money,before.money-328);
  assert.throws(()=>stageCollection({buyer:staged.buyer,shipment:{kind:'egg',cargo:staged.cargo},input:{i:-1,j:-1}}),{status:409});
  const result=stageCollection({buyer:staged.buyer,shipment:{kind:'egg',cargo:staged.cargo},input:f.destination});
  assert.equal(state(result.buyer).money,before.money-328);
  const received=state(result.buyer).research.eggs.find(e=>e.id===result.newId);
  for(const key of ['lineageId','genomeQ','traits','chance','t','total','cold','ca'])assert.deepEqual(received[key],f.egg[key]);
  assert.equal(received.paid,0);
});
test('Dispatched dinosaur preserves lineage and is collected without a second payment',()=>{
  const {stageDispatch,stageCollection}=require('../server/live/shipments.cjs');
  const a=fixture('seller'),b=fixture('buyer');
  const animal=a.z.Sim.spawnAnimal('dryosaurus',a.destination.i,a.destination.j,{q:90,sex:'m'});
  const seller=createPark({save:a.z.Sim.save()}),buyer=createPark({save:b.z.Sim.save()});
  const staged=stageDispatch({seller,buyer,offer:{asset_kind:'dinosaur',animal_id:animal.id,species:'dryosaurus',price:250},freight:{fee:156}});
  assert.ok(!state(staged.seller).animals.some(a=>a.id===animal.id));
  assert.equal(state(staged.buyer).animals.length,state(buyer).animals.length);
  const result=stageCollection({buyer:staged.buyer,shipment:{kind:'dinosaur',cargo:staged.cargo},input:b.destination});
  const received=state(result.buyer).animals.find(a=>a.id===result.newId);
  for(const key of ['lineageId','parentIds','genomeQ','traits','name','age','sex'])assert.deepEqual(received[key],staged.cargo[key]);
  assert.equal(state(result.buyer).money,state(buyer).money-406);
});
