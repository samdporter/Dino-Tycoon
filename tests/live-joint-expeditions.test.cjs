const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {createPark}=require('../server/live/park.cjs');
const {createRuntime}=require('../server/live/runtime.cjs');
const {terms}=require('../server/live/consortium.cjs');
const {location}=require('../server/live/geography.cjs');
const {simulationScripts,readScript}=require('./game-scripts.cjs');
const gid='00000000-0000-0000-0000-000000000001';
const pid='00000000-0000-0000-0000-000000000002';
const aid='00000000-0000-0000-0000-000000000003';
const bid='00000000-0000-0000-0000-000000000004';
const state=p=>JSON.parse(p.checkpoint()).s;
test('Joint expedition inputs accept only explicit site, project, vote and sample selection',()=>{
  assert.deepEqual(terms({type:'proposeExpedition',groupId:gid,site:'morrison',budget:1,cost:1}),
    {type:'proposeExpedition',groupId:gid,site:'morrison'});
  assert.deepEqual(terms({type:'voteExpedition',groupId:gid,projectId:pid,approve:false,voter:'spoof'}),
    {type:'voteExpedition',groupId:gid,projectId:pid,approve:false});
  assert.deepEqual(terms({type:'claimExpeditionSample',groupId:gid,projectId:pid,sampleId:5,capacity:100000}),
    {type:'claimExpeditionSample',groupId:gid,projectId:pid,sampleId:5});
  for(const action of [
    {type:'proposeExpedition',groupId:gid,site:''},
    {type:'voteExpedition',groupId:gid,projectId:pid,approve:'yes'},
    {type:'launchExpedition',groupId:gid,projectId:'bad'},
    {type:'claimExpeditionSample',groupId:gid,projectId:pid,sampleId:1.5}
  ]) assert.throws(()=>terms(action),{status:400});
});
test('Joint expedition launch uses existing dig rules without charging the operator or their research funding',()=>{
  const cp=JSON.parse(createPark({seed:17}).checkpoint());
  cp.s.money=0;cp.s.research.funding=0;
  const park=createPark({save:JSON.stringify(cp)});
  const quote=park.sharedExpeditionQuote('morrison');
  assert.equal(quote.canStart,true,quote.why);
  assert.ok(quote.cost>1);
  assert.equal(park.command({type:'researchExpedition',site:'morrison'}).ok,false);
  assert.equal(park.launchSharedExpedition('morrison',pid,quote.cost-1).ok,false);
  const result=park.launchSharedExpedition('morrison',pid,quote.cost);
  assert.equal(result.ok,true,result.msg);
  assert.equal(result.cost,quote.cost);
  assert.equal(state(park).money,0);
  assert.equal(state(park).research.funding,0);
  const job=state(park).research.jobs.find(j=>j.id===result.jobId);
  assert.equal(job.sharedProject,pid);
  assert.equal(job.site,'morrison');
  assert.ok(job.days>=quote.minDays&&job.days<=quote.maxDays);
  assert.equal(park.launchSharedExpedition('morrison',pid,quote.cost).ok,false);
  assert.throws(()=>park.command({type:'launchSharedExpedition',site:'morrison',projectId:pid,budget:quote.cost}),/Unsupported/);
  assert.equal(state(createPark({save:park.checkpoint()})).research.jobs.find(j=>j.id===result.jobId).sharedProject,pid);
});
test('Joint dig return places its actual amber in a durable shared pool rather than private samples',()=>{
  const p=createPark({seed:17}),q=p.sharedExpeditionQuote('morrison');
  const launched=p.launchSharedExpedition('morrison',pid,q.cost);
  assert.equal(launched.ok,true,launched.msg);
  const ctx=vm.createContext({console,btoa:s=>Buffer.from(s,'binary').toString('base64'),atob:s=>Buffer.from(s,'base64').toString('binary')});
  vm.runInContext('var window = globalThis;',ctx);
  for(const file of simulationScripts(false,true))vm.runInContext(readScript(file),ctx,{filename:file});
  const z=ctx.Z;assert.ok(z.Sim.load(p.checkpoint()));
  const before=z.state.research.samples.length;
  const fossil=z.state.research.fossilCredits;
  z.state.research.jobs.find(j=>j.id===launched.jobId).t=0;
  z.Sim._step(0.05);
  assert.equal(z.state.research.samples.length,before);
  assert.equal(z.state.research.fossilCredits,fossil);
  assert.ok(!z.state.research.jobs.some(j=>j.id===launched.jobId));
  const found=z.state.liveExpeditionFinds[pid];
  assert.ok(found.length>=q.samples[0]&&found.length<=q.samples[1]+1);
  assert.ok(found.every(s=>s.site==='morrison'&&s.grade>=1&&s.grade<=3));
  assert.equal(new Set(found.map(s=>s.id)).size,found.length);
  assert.deepEqual(state(createPark({save:z.Sim.save()})).liveExpeditionFinds[pid],JSON.parse(JSON.stringify(found)));
});
test('Runtime stages treasury launch and uses actual sample capacity, then restores authoritative checkpoints',async()=>{
  const a=createPark({seed:17,region:location('world',aid).region}),b=createPark({seed:18,region:location('world',bid).region});
  const row={id:'world',name:'Field world',revision:1,ticks:0,members:[
    {id:aid,name:'Dig team',checkpoint:JSON.parse(a.checkpoint())},
    {id:bid,name:'Lab',checkpoint:JSON.parse(b.checkpoint())}]};
  let project,claim;
  const store={
    authenticate:async token=>token,
    loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected ordinary save');},
    consortiumView:async(w,actor)=>({organisations:[{id:gid,treasury:100000}],invitations:[],availableMembers:[]}),
    jointView:async(w,actor)=>project?[{...project,mine:actor===aid}]:[],
    jointAction:async(w,actor,rev,ticks,action,details)=>{
      assert.equal(rev,row.revision);
      if(action.type==='proposeExpedition'){
        assert.equal(details.budget,a.sharedExpeditionQuote('morrison').cost);
        project={id:pid,groupId:gid,site:'morrison',budget:details.budget,status:'voting'};
      }else if(action.type==='voteExpedition'){
        assert.equal(actor,bid);project.status='approved';
      }else if(action.type==='launchExpedition'){
        assert.equal(actor,aid);
        const job=details.parks[aid].s.research.jobs.find(j=>j.id===details.jobId);
        assert.equal(job.sharedProject,pid);assert.equal(details.cost,project.budget);
        assert.equal(details.parks[aid].s.money,state(a).money);
        row.members.forEach(m=>m.checkpoint=structuredClone(details.parks[m.id]));
        project.status='active';row.revision++;
      }else if(action.type==='claimExpeditionSample'){
        assert.equal(details.capacity,b.research().summary.sampleCap);
        if(claim)return null;
        claim=true;const cp=row.members[1].checkpoint;
        cp.s.research.samples.push({id:cp.s.nextId++,site:'morrison',grade:2,day:1,degraded:false});
        row.revision++;
      }else return null;
      return pid;
    }
  };
  const runtime=createRuntime({store,now:()=>0});
  await assert.rejects(runtime.consortium('outsider','world'),{status:404});
  assert.ok((await runtime.consortium(aid,'world')).expeditionQuotes.some(s=>s.id==='morrison'&&s.canStart));
  await runtime.consortiumCommand(aid,'world',{type:'proposeExpedition',groupId:gid,site:'morrison'});
  await assert.rejects(runtime.consortiumCommand(aid,'world',{type:'launchExpedition',groupId:gid,projectId:pid}),{status:409});
  await runtime.consortiumCommand(bid,'world',{type:'voteExpedition',groupId:gid,projectId:pid,approve:true});
  await assert.rejects(runtime.consortiumCommand(bid,'world',{type:'launchExpedition',groupId:gid,projectId:pid}),{status:409});
  const result=await runtime.consortiumCommand(aid,'world',{type:'launchExpedition',groupId:gid,projectId:pid});
  assert.ok(result.ownPark.s.research.jobs.some(j=>j.sharedProject===pid));
  const received=await runtime.consortiumCommand(bid,'world',{type:'claimExpeditionSample',groupId:gid,projectId:pid,sampleId:100,capacity:100000});
  assert.equal(received.ownPark.s.research.samples.length,state(b).research.samples.length+1);
  await assert.rejects(runtime.consortiumCommand(bid,'world',{type:'claimExpeditionSample',groupId:gid,projectId:pid,sampleId:100}),{status:409});
});
