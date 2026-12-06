const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPark}=require('../server/live/park.cjs');
const {createRuntime}=require('../server/live/runtime.cjs');
const {stageContract}=require('../server/live/contracts.cjs');
const cid='00000000-0000-0000-0000-000000000001';
const state=p=>JSON.parse(p.checkpoint()).s;
const terms={type:'create',species:'dryosaurus',target:80,reward:250,minutes:60};
function park(q,money) {
  const s=JSON.parse(createPark({seed:17}).checkpoint());
  s.s.research.genomes.dryosaurus=q;
  s.s.money=money;
  return createPark({save:JSON.stringify(s)});
}
function setup() {
  const a=park(40,500),b=park(85,100);
  const world={ticks:0,parks:new Map([['a',{engine:a}],['b',{engine:b}]])};
  const contract={id:cid,customer_id:'a',provider_id:'b',species:'dryosaurus',
    target:80,reward:250,status:'claimed',deadline_ticks:72000};
  const stage=(actor,input,c=contract)=>stageContract({world,actor,input,contract:c,makePark:createPark});
  return {a,b,world,contract,stage};
}
test('funding and delivery conserve cash plus escrow and preserve provider knowledge',()=>{
  const {a,b,world,stage}=setup();
  const before=a.checkpoint();
  const funded=stage('a',terms);
  assert.equal(state(funded.staged.get('a')).money,250);
  assert.equal(a.checkpoint(),before);
  world.parks.get('a').engine=funded.staged.get('a');
  const done=stage('b',{type:'deliver',contractId:cid});
  assert.equal(state(done.staged.get('a')).money,250);
  assert.equal(state(done.staged.get('b')).money,350);
  assert.equal(state(done.staged.get('a')).research.genomes.dryosaurus,80);
  assert.equal(state(done.staged.get('b')).research.genomes.dryosaurus,85);
  assert.equal(state(b).money,100);
});
test('invalid funding and unauthorised or premature transitions cannot change parks',()=>{
  const {a,b,stage,contract}=setup(), before=a.checkpoint(), other=b.checkpoint();
  for(const input of [{...terms,reward:501},{...terms,target:49},{...terms,minutes:0},
    {...terms,species:'constructor'}]) assert.throws(()=>stage('a',input));
  assert.throws(()=>stage('a',{type:'claim',contractId:cid},{...contract,status:'open',provider_id:null}),{status:409});
  assert.throws(()=>stage('a',{type:'refund',contractId:cid}),{status:409});
  assert.throws(()=>stage('a',{type:'deliver',contractId:cid}),{status:409});
  assert.throws(()=>stage('b',{type:'deliver',contractId:cid},{...contract,target:90}),{status:409});
  assert.equal(a.checkpoint(),before);
  assert.equal(b.checkpoint(),other);
});
test('customer can refund open and expired requests; provider can abandon; no late delivery',()=>{
  const {world,stage,contract}=setup();
  world.parks.get('a').engine=stage('a',terms).staged.get('a');
  const open={...contract,status:'open',provider_id:null};
  assert.equal(state(stage('a',{type:'refund',contractId:cid},open).staged.get('a')).money,500);
  assert.equal(state(stage('b',{type:'refund',contractId:cid}).staged.get('a')).money,500);
  world.ticks=contract.deadline_ticks;
  assert.equal(state(stage('a',{type:'refund',contractId:cid}).staged.get('a')).money,500);
  assert.throws(()=>stage('b',{type:'deliver',contractId:cid}),{status:409});
  assert.throws(()=>stage('b',{type:'claim',contractId:cid},open),{status:409});
});
test('escrow primitives are not player park commands',()=>{
  const {a}=setup(), before=a.checkpoint();
  for(const type of ['reserveEscrow','creditEscrow','deliverGenome']) {
    assert.throws(()=>a.command({type,amount:250,species:'dryosaurus',quality:100}),/Unsupported/);
  }
  assert.equal(a.checkpoint(),before);
});
test('runtime commits funding and settlement exactly once; rejected commit discards staged parks',async()=>{
  const {a,b}=setup();
  const row={id:'world',name:'Research',revision:1,ticks:0,members:[
    {id:'a',name:'Customer',checkpoint:JSON.parse(a.checkpoint())},
    {id:'b',name:'Lab',checkpoint:JSON.parse(b.checkpoint())}]};
  let contract, fail=false;
  function commit(revision,parks) {
    if(fail||revision!==row.revision) return false;
    for(const m of row.members) m.checkpoint=structuredClone(parks[m.id]);
    row.revision++;
    return true;
  }
  const store={
    authenticate:async token=>token,
    loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected clock commit');},
    createContract:async(w,actor,rev,t,tms,parks)=>{
      if(!commit(rev,parks)) return null;
      contract={id:cid,customer_id:actor,provider_id:null,status:'open',
        species:tms.species,target:tms.target,reward:tms.reward,deadline_ticks:t+tms.minutes*1200};
      return cid;
    },
    listContracts:async()=>contract?[structuredClone(contract)]:[],
    getContract:async()=>structuredClone(contract),
    transitionContract:async(w,actor,id,action,rev,t,parks)=>{
      if(action==='claim') {contract.status='claimed';contract.provider_id=actor;return true;}
      if(!commit(rev,parks)) return false;
      contract.status=action==='deliver'?'delivered':'refunded';
      return true;
    }
  };
  const runtime=createRuntime({store,now:()=>0});
  await assert.rejects(runtime.contracts('outsider','world'),{status:404});
  await runtime.contractCommand('a','world',terms);
  assert.equal(row.members[0].checkpoint.s.money,250);
  await runtime.contractCommand('b','world',{type:'claim',contractId:cid});
  assert.equal((await runtime.contracts('b','world'))[0].assigned,true);
  fail=true;
  await assert.rejects(runtime.contractCommand('b','world',{type:'deliver',contractId:cid}),{status:409});
  assert.equal((await runtime.snapshot('b','world')).ownPark.s.money,100);
  fail=false;
  const done=await runtime.contractCommand('b','world',{type:'deliver',contractId:cid});
  assert.equal(done.ownPark.s.money,350);
  assert.equal((await runtime.snapshot('a','world')).ownPark.s.research.genomes.dryosaurus,80);
  await assert.rejects(runtime.contractCommand('b','world',{type:'deliver',contractId:cid}),{status:409});
  assert.equal(row.members[1].checkpoint.s.money,350);
});
