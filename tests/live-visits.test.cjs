const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPark}=require('../server/live/park.cjs');
const {createRuntime}=require('../server/live/runtime.cjs');
const {publicPaths,scene,settings}=require('../server/live/visits.cjs');
const {location}=require('../server/live/geography.cjs');

function fixture(){
  const n=6,len=n*n,arr=()=>new Uint8Array(len);
  const s={gridN:n,map:{id:'fern_meadow',i0:0,j0:0,i1:5,j1:5},path:arr(),tileObj:arr(),
    tileEnc:arr(),ditch:arr(),terrain:arr(),fenceX:new Uint8Array(n*(n+1)),fenceZ:new Uint8Array(n*(n+1)),
    objects:[],animals:[]};
  for(const t of [32,26,20,14,13,21,22,23])s.path[t]=1;
  return s;
}
test('Visitor routes begin at gate and cannot cross restricted tiles, fences or enclosed paths',()=>{
  const s=fixture(),n=s.gridN;
  s.liveVisit={enabled:true,gridN:n,restricted:[14]};
  s.fenceZ[3+3*(n+1)]=1;
  const g=publicPaths(s,n,99,()=>false);
  assert.equal(g.entry,32);
  assert.deepEqual(g.edges,[[32,1],[26,5],[20,4]]);
  assert.ok(!g.edges.some(([t])=>[14,13,21,22,23].includes(t)));
  s.liveVisit.restricted=[];s.tileEnc[14]=1;
  assert.deepEqual(publicPaths(s,n,99,()=>false).edges,g.edges);
  s.tileEnc[14]=0;s.terrain[14]=99;
  assert.deepEqual(publicPaths(s,n,99,()=>false).edges,g.edges);
  s.terrain[14]=0;s.ditch[14]=1;
  assert.deepEqual(publicPaths(s,n,99,()=>false).edges,g.edges);
  s.path[32]=0;
  assert.deepEqual(publicPaths(s,n,99,()=>false),{entry:null,edges:[]});
});
test('Visitor scene allows only visual data and remaps entity identifiers',()=>{
  const s=fixture();
  s.money=90210;s.research={genomes:{dryosaurus:99}};s.liveIdentity='PRIVATE';
  s.objects=[{id:999,kind:'building',type:'research_lab',i:0,j:0,rot:0,income:9000,secret:'PRIVATE'}];
  s.tileObj[0]=999; // fixture uses a byte array; use actual Int32 footprint below
  s.tileObj=Int32Array.from(s.tileObj);s.tileObj[0]=999;
  s.animals=[{id:456,species:'dryosaurus',x:1,z:1,heading:0,baby:false,name:'PRIVATE',lineageId:'PRIVATE',genomeQ:83,traits:['vivid']},
    {id:457,species:'hybrid',x:1,z:1}];
  const z={state:s,N:6,DATA:{terrain:[{id:'grass'},{id:'water'}],animals:[{id:'dryosaurus'},{id:'hybrid',hybrid:true}]},
    Sim:{isCliff:()=>false},packArray:a=>Array.from(a)};
  const v=scene(z);
  assert.deepEqual(Object.keys(v).sort(),['animals','graph','gridN','layers','map','objects','version']);
  assert.deepEqual(v.objects,[{id:1,kind:'building',type:'research_lab',i:0,j:0,rot:0}]);
  assert.deepEqual(v.animals,[{id:2,species:'dryosaurus',x:1,z:1,heading:0,baby:false}]);
  assert.equal(v.layers.tileObj[0],1);
  assert.ok(!JSON.stringify(v).includes('PRIVATE'));
  assert.ok(!('research' in v)&&!('money' in v)&&!('rng' in v));
});
test('Visit consent and tile restrictions survive checkpoint reload; legacy parks are private',()=>{
  const park=createPark({seed:17}),initial=park.visitSettings();
  assert.equal(initial.enabled,false);
  assert.equal(park.command({type:'setVisitAccess',enabled:true}).ok,true);
  const g=park.visitorScene().graph,entry=g.entry,n=initial.gridN;
  const i=entry%n,j=Math.floor(entry/n);
  assert.equal(park.command({type:'setVisitRestriction',i,j,restricted:true}).ok,true);
  const restored=createPark({save:park.checkpoint()});
  assert.deepEqual(restored.visitSettings(),{enabled:true,gridN:n,restricted:[entry]});
  assert.ok(!restored.visitorScene().graph.edges.some(([t])=>t===entry));
  assert.throws(()=>restored.command({type:'setVisitRestriction',i:-1,j,restricted:true}));
  assert.throws(()=>restored.command({type:'setVisitAccess',enabled:'true'}));
  assert.equal(restored.command({type:'setVisitRestriction',i,j,restricted:false}).ok,true);
  assert.equal(restored.visitorScene().graph.entry,entry);
});
test('Runtime enforces world membership and current target consent, including revocation after restart',async()=>{
  const world='00000000-0000-4000-8000-000000000001';
  const row={id:world,name:'World',revision:0,ticks:0,members:[
    {id:'a',name:'Visitor',checkpoint:null},{id:'b',name:'Host',checkpoint:null}]};
  const store={authenticate:async t=>t,loadWorld:async id=>id===world?structuredClone(row):null,
    commitWorld:async(id,rev,ticks,parks)=>{
      if(rev!==row.revision)return false;
      row.revision++;row.ticks=ticks;
      row.members.forEach(m=>m.checkpoint=structuredClone(parks[m.id]));return true;
    }};
  const opts={store,now:()=>0};
  let runtime=createRuntime(opts);
  const hostId=location(world,'b').id;
  assert.deepEqual(await runtime.visits('a',world),[{id:hostId,name:'Host',enabled:false}]);
  await assert.rejects(runtime.visit('a',world,{parkId:hostId}),{status:404});
  await assert.rejects(runtime.visits('outsider',world),{status:404});
  await runtime.command('b',world,{type:'setVisitAccess',enabled:true});
  runtime=createRuntime(opts);
  const result=await runtime.visit('a',world,{parkId:hostId});
  assert.equal(result.parkName,'Host');
  assert.ok(result.scene.graph.edges.length>0);
  assert.ok(!('ownPark' in result)&&!('checkpoint' in result));
  await assert.rejects(runtime.visit('outsider',world,{parkId:hostId}),{status:404});
  await assert.rejects(runtime.visit('a',world,{parkId:location(world,'a').id}),{status:404});
  await runtime.command('b',world,{type:'setVisitAccess',enabled:false});
  await assert.rejects(runtime.visit('a',world,{parkId:hostId}),{status:404});
});
