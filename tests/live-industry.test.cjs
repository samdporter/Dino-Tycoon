const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPark}=require('../server/live/park.cjs');
const {view,command,carriageTerms,requireCarriage,directory,businessDirectory,TAG_LIST}=require('../server/live/industry.cjs');
const {worldMap}=require('../server/live/geography.cjs');
const {LIVE_PACING}=require('../server/live/pacing.cjs');
function fixture(){
  const objects=['live_freight_depot','live_cold_store','live_livestock_terminal','live_trade_office','research_lab','hatchery'].map((type,i)=>({id:i+1,type,i,j:0}));
  const disconnected=new Set(),unpowered=new Set();
  const z={state:{objects,money:10000},DATA:{buildings:objects.map(o=>({id:o.type,name:o.type,needsPower:['live_cold_store','research_lab','hatchery'].includes(o.type),upkeep:10}))},
    Sim:{objectReport:id=>({connected:!disconnected.has(id)})},Power:{objectInfo:id=>({powered:!unpowered.has(id)})},
    LiveIndustry:{upgrades:{research_lab:{cost:2000,bonus:2,upkeep:25},hatchery:{cost:1500,bonus:2,upkeep:15}}},
    LiveTransfer:{reserveEscrow:cost=>{if(z.state.money<cost)return {ok:false};z.state.money-=cost;return {ok:true};}}};
  return {z,disconnected,unpowered};
}
test('Fleet purchases require bays, consume cash, and lose capacity when disconnected',()=>{
  const {z,disconnected}=fixture();
  assert.equal(view(z).capacity,0);
  assert.equal(command(z,{type:'buyFreightVehicle'}).ok,true);
  assert.equal(command(z,{type:'buyFreightVehicle'}).ok,true);
  assert.equal(command(z,{type:'buyFreightVehicle'}).ok,false);
  assert.equal(z.state.money,9500);
  assert.equal(view(z).capacity,2);
  disconnected.add(1);
  assert.equal(view(z).capacity,0);
  assert.equal(view(z).fleet,2);
});
test('buyFreightVehicle rejects buying into disconnected depot bays when another depot is online',()=>{
  const {z,disconnected}=fixture();
  z.state.objects.push({id:99,type:'live_freight_depot',i:10,j:0});
  disconnected.add(99);
  assert.equal(view(z).counts.depots.built,2);
  assert.equal(view(z).counts.depots.online,1);
  assert.equal(view(z).parking,4);
  assert.equal(command(z,{type:'buyFreightVehicle'}).ok,true);
  assert.equal(command(z,{type:'buyFreightVehicle'}).ok,true);
  assert.equal(command(z,{type:'buyFreightVehicle'}).ok,false);
  assert.equal(view(z).fleet,2);
  assert.equal(z.state.money,9500);
});
test('Carriage capacity, special cargo premises and operating costs are enforced',()=>{
  const {z,unpowered,disconnected}=fixture();
  command(z,{type:'buyFreightVehicle'});
  const row={kind:'egg',fee:78};
  assert.deepEqual(carriageTerms(view(z),row,0,100),{cost:15,reward:39,profit:24,reason:null,capacity:1});
  assert.throws(()=>requireCarriage(view(z),row,1,100),{status:409});
  assert.throws(()=>requireCarriage(view(z),row,0,14),{status:409});
  unpowered.add(2);
  assert.throws(()=>requireCarriage(view(z),row,0,100),{status:409});
  disconnected.add(3);
  assert.throws(()=>requireCarriage(view(z),{kind:'dinosaur',fee:156},0,100),{status:409});
  assert.equal(requireCarriage(view(z),{kind:'amber',fee:29},0,100).profit,9);
});
test('Commercial expansions charge once and require operational premises',()=>{
  const {z,unpowered}=fixture();
  unpowered.add(5);
  assert.equal(command(z,{type:'upgradeCommercialFacility',objectId:5}).ok,false);
  unpowered.delete(5);
  assert.equal(command(z,{type:'upgradeCommercialFacility',objectId:5}).ok,true);
  assert.equal(command(z,{type:'upgradeCommercialFacility',objectId:5}).ok,false);
  assert.equal(command(z,{type:'upgradeCommercialFacility',objectId:6}).ok,true);
  assert.equal(z.state.money,6500);
  assert.equal(view(z).facilities.find(f=>f.id===5).upkeep,35);
  assert.equal(view(z).facilities.find(f=>f.id===6).commercial,true);
});
test('Directory is opt-in and exposes service categories rather than private capacity',()=>{
  const {z,disconnected}=fixture();
  const w={id:'world',parks:new Map([['a',{name:'A'}],['b',{name:'B'}]])};
  const list=()=>directory(w,'b',new Map([['a',view(z)]]));
  assert.deepEqual(list(),[]);
  command(z,{type:'advertiseIndustry',enabled:true});
  assert.deepEqual(list()[0].services,['Genetics','Breeding','Amber storage']);
  assert.deepEqual(Object.keys(list()[0]).sort(),['id','name','services']);
  disconnected.add(4);
  assert.deepEqual(list(),[]);
});
test('Regional expedition quotes are deterministic, preserve region on reload and match the world map',()=>{
  const local=createPark({seed:17,region:'northwest'}),remote=createPark({seed:17,region:'northeast'});
  const quote=(park,site)=>park.research().sites.find(s=>s.id===site).expedition;
  const baseCost=Math.round(quote(remote,'morrison').cost/LIVE_PACING.distantExpeditionCostMult/10)*10;
  assert.equal(quote(local,'morrison').cost,Math.round(baseCost*.8/10)*10);
  assert.equal(quote(remote,'morrison').cost,Math.round(baseCost*LIVE_PACING.distantExpeditionCostMult/10)*10);
  assert.equal(quote(local,'morrison').local,true);
  assert.equal(quote(remote,'morrison').local,false);
  assert.equal(quote(createPark({save:local.checkpoint()}),'morrison').cost,quote(local,'morrison').cost);
  const geo=worldMap('world',new Map([['a',{name:'A'}]]),'a');
  assert.equal(geo.sites.length,6);
  assert.ok(geo.sites.every(s=>s.local===(s.region===geo.parks[0].region)));
});
test('Real live engine builds and reloads industrial premises without adding them to offline data',()=>{
  const park=createPark({seed:17});
  const catalog=park.catalog();
  for (const [id, name] of Object.entries({live_freight_depot:'Freight depot',live_cold_store:'Cold-chain warehouse',live_livestock_terminal:'Livestock terminal',live_trade_office:'Trade office'})) {
    assert.equal(catalog.objects.find(o=>o.id===id)?.name,name);
  }
  assert.equal(park.industry().fleet,0);
  assert.equal(park.command({type:'buyFreightVehicle'}).ok,false);
  // Search around the existing main path for an unobstructed, level footprint.
  let built;
  for(let j=40;j<51&&!built;j++)for(let i=18;i<37&&!built;i++){
    for(const rotation of [0,1,2,3]){
      const r=park.command({type:'placeObject',object:'live_freight_depot',i,j,rotation});
      if(r.ok){built=r;break;}
    }
  }
  assert.ok(built,'Expected a constructible depot');
  assert.equal(park.industry().counts.depots.built,1);
  const restored=createPark({save:park.checkpoint()});
  assert.equal(restored.industry().counts.depots.built,1);
  assert.equal(restored.industry().parking,2);
});
test('Trade profile drafts edit without a trade office and enrich businessDirectory',()=>{
  const park=createPark({seed:17});
  assert.deepEqual(TAG_LIST,['amber','genomes','eggs','dinosaurs','freight','breeding']);
  assert.equal(park.command({type:'setTradeProfile',buyingTags:['amber','amber','genomes'],sellingTags:['dinosaurs'],profile:'  Reliable supplier  '}).ok,true);
  const restored=createPark({save:park.checkpoint()});
  assert.deepEqual(restored.industry().buyingTags,['amber','genomes']);
  assert.deepEqual(restored.industry().sellingTags,['dinosaurs']);
  assert.equal(restored.industry().profile,'Reliable supplier');
  assert.throws(()=>park.command({type:'setTradeProfile',buyingTags:['invalid_tag']}),{status:400});
  assert.throws(()=>park.command({type:'setTradeProfile',profile:'x'.repeat(121)}),{status:400});

  const {z}=fixture();
  command(z,{type:'setTradeProfile',buyingTags:['amber'],sellingTags:['eggs'],profile:'Cold chain ready'});
  const w={id:'world',parks:new Map([['a',{name:'A'}],['b',{name:'B'}]])};
  const rep=new Map([['a',{supplier:{reliability:0.875}}]]);
  assert.deepEqual(businessDirectory(w,'b',new Map([['a',view(z)]]),rep),[]);
  command(z,{type:'advertiseIndustry',enabled:true});
  const list=businessDirectory(w,'b',new Map([['a',view(z)]]),rep);
  assert.equal(list.length,1);
  assert.equal(list[0].memberId,'a');
  assert.deepEqual(list[0].buyingTags,['amber']);
  assert.deepEqual(list[0].sellingTags,['eggs']);
  assert.equal(list[0].profile,'Cold chain ready');
  assert.deepEqual(list[0].reputation,{supplier:{reliability:0.875}});
  assert.equal(typeof list[0].region,'string');
  assert.equal(typeof list[0].id,'string');
});
