const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPark}=require('../server/live/park.cjs');
const {createRuntime}=require('../server/live/runtime.cjs');
const {terms,stageImport}=require('../server/live/consortium.cjs');
const {location}=require('../server/live/geography.cjs');
const gid='00000000-0000-0000-0000-000000000001';
const aid='00000000-0000-0000-0000-000000000002';
const bid='00000000-0000-0000-0000-000000000003';
const state=p=>JSON.parse(p.checkpoint()).s;
function park(q,money,region) {
  const save=JSON.parse(createPark({seed:17}).checkpoint());
  save.s.research.genomes.dryosaurus=q;save.s.money=money;
  return createPark({save:JSON.stringify(save),region});
}
test('consortium commands discard client-controlled fields and reject malformed inputs',()=>{
  assert.deepEqual(terms({type:'create',name:' Genetics ',founder:'spoof'}),{type:'create',name:'Genetics'});
  assert.deepEqual(terms({type:'grant',groupId:gid,target:bid,amount:100,treasury:1000000}),{type:'grant',groupId:gid,target:bid,amount:100});
  for(const input of [{type:'create',name:' '},{type:'invite',groupId:gid,target:'invalid'},
    {type:'grant',groupId:gid,target:bid,amount:-1},{type:'contribute',groupId:gid,amount:1.5},
    {type:'publish',groupId:gid,species:''},{type:'import',groupId:'invalid',species:'dryosaurus'},
    {type:'setTreasury',groupId:gid,amount:1000000}]) assert.throws(()=>terms(input),{status:400});
});
test('shared genome import stages fractional quality without changing either live park or traits',()=>{
  const a=park(85.25,500),b=park(40,100);
  const world={parks:new Map([[aid,{engine:a}],[bid,{engine:b}]])};
  const view={organisations:[{id:gid,genomes:[{species:'dryosaurus',quality:85.25}]}]};
  const action={type:'import',groupId:gid,species:'dryosaurus'};
  const beforeA=a.checkpoint(), beforeB=b.checkpoint();
  const result=stageImport({world,actor:bid,action,view,makePark:createPark});
  assert.equal(result[bid].s.research.genomes.dryosaurus,85.25);
  assert.deepEqual(result[bid].s.research.traits,state(b).research.traits);
  assert.equal(result[bid].s.money,100);
  assert.equal(result[aid].s.research.genomes.dryosaurus,85.25);
  assert.equal(a.checkpoint(),beforeA);assert.equal(b.checkpoint(),beforeB);
  assert.throws(()=>stageImport({world,actor:bid,action,view:{organisations:[]},makePark:createPark}),{status:409});
  assert.throws(()=>stageImport({world,actor:aid,action,view,makePark:createPark}),{status:409});
});
test('consortium runtime scopes private reads and reloads committed treasury and genome changes',async()=>{
  const a=park(85.25,500,location('world',aid).region),b=park(40,100,location('world',bid).region);
  const row={id:'world',name:'World',revision:1,ticks:0,members:[
    {id:aid,name:'Founder',checkpoint:JSON.parse(a.checkpoint())},
    {id:bid,name:'Laboratory',checkpoint:JSON.parse(b.checkpoint())}]};
  let treasury=0, joined=false, invited=false, published=false, fail=false, proposed=false, voted=false;
  const proposal='00000000-0000-0000-0000-000000000004';
  const store={
    authenticate:async t=>t,
    loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected clock save');},
    consortiumView:async(w,actor)=>({
      organisations:actor===aid||joined?[{id:gid,treasury,genomes:published?[{species:'dryosaurus',quality:85.25}]:[]}]:[],
      invitations:actor===bid&&invited&&!joined?[{id:gid}]:[],availableMembers:[]
    }),
    governanceAction:async(w,actor,revision,action)=>{
      assert.equal(revision,row.revision);
      if(action.type==='proposeGrant'&&actor===aid){proposed=true;return proposal;}
      if(action.type==='vote'&&proposed&&action.proposalId===proposal&&action.approve){
        if(actor===aid&&!voted){voted=true;return proposal;}
        if(actor===bid&&voted){treasury-=100;row.members[1].checkpoint.s.money+=100;row.revision++;return proposal;}
      }
      return null;
    },
    consortiumAction:async(w,actor,revision,action,parks)=>{
      assert.equal(revision,row.revision);
      if(fail)return null;
      if(action.type==='invite'&&actor===aid){invited=true;return gid;}
      if(action.type==='join'&&actor===bid&&invited){joined=true;return gid;}
      if(action.type==='publish'&&actor===aid){published=true;return gid;}
      if(action.type==='contribute'&&actor===aid){
        treasury+=action.amount;row.members[0].checkpoint.s.money-=action.amount;row.revision++;return gid;
      }
      if(action.type==='grant'&&!joined&&actor===aid&&action.target===bid&&treasury>=action.amount){
        treasury-=action.amount;row.members[1].checkpoint.s.money+=action.amount;row.revision++;return gid;
      }
      if(action.type==='import'&&actor===bid&&joined&&published){
        row.members.forEach(m=>m.checkpoint=structuredClone(parks[m.id]));row.revision++;return gid;
      }
      return null;
    }
  };
  const runtime=createRuntime({store,now:()=>0});
  await assert.rejects(runtime.consortium('outsider','world'),{status:404});
  assert.deepEqual((await runtime.consortium(bid,'world')).organisations,[]);
  await assert.rejects(runtime.consortiumCommand(bid,'world',{type:'join',groupId:gid}),{status:409});
  await runtime.consortiumCommand(aid,'world',{type:'invite',groupId:gid,target:bid});
  await runtime.consortiumCommand(bid,'world',{type:'join',groupId:gid});
  assert.equal((await runtime.consortiumCommand(aid,'world',{type:'contribute',groupId:gid,amount:200})).ownPark.s.money,300);
  await assert.rejects(runtime.consortiumCommand(bid,'world',{type:'grant',groupId:gid,target:bid,amount:100}),{status:409});
  await assert.rejects(runtime.consortiumCommand(aid,'world',{type:'grant',groupId:gid,target:bid,amount:100}),{status:409});
  await runtime.consortiumCommand(aid,'world',{type:'proposeGrant',groupId:gid,target:bid,amount:100});
  await runtime.consortiumCommand(aid,'world',{type:'vote',groupId:gid,proposalId:proposal,approve:true});
  assert.equal(treasury,200);
  await runtime.consortiumCommand(bid,'world',{type:'vote',groupId:gid,proposalId:proposal,approve:true});
  assert.equal((await runtime.snapshot(bid,'world')).ownPark.s.money,200);
  assert.equal(treasury,100);
  await runtime.consortiumCommand(aid,'world',{type:'publish',groupId:gid,species:'dryosaurus'});
  fail=true;
  await assert.rejects(runtime.consortiumCommand(bid,'world',{type:'import',groupId:gid,species:'dryosaurus'}),{status:409});
  assert.equal((await runtime.snapshot(bid,'world')).ownPark.s.research.genomes.dryosaurus,40);
  fail=false;
  const result=await runtime.consortiumCommand(bid,'world',{type:'import',groupId:gid,species:'dryosaurus',quality:100});
  assert.equal(result.ownPark.s.research.genomes.dryosaurus,85.25);
});

test('governance commands require typed votes and validated proposal targets',()=>{
  const proposal='00000000-0000-0000-0000-000000000004';
  assert.deepEqual(terms({type:'vote',groupId:gid,proposalId:proposal,approve:false,weight:99}),{type:'vote',groupId:gid,proposalId:proposal,approve:false});
  assert.deepEqual(terms({type:'proposeLeader',groupId:gid,target:bid,amount:99}),{type:'proposeLeader',groupId:gid,target:bid});
  for(const input of [
    {type:'vote',groupId:gid,proposalId:proposal,approve:'true'},
    {type:'vote',groupId:gid,proposalId:'bad',approve:true},
    {type:'proposeGrant',groupId:gid,target:bid,amount:0},
    {type:'proposeLeader',groupId:gid,target:'bad'}
  ]) assert.throws(()=>terms(input),{status:400});
});
