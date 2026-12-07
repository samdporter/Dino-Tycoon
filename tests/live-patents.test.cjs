const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPark}=require('../server/live/park.cjs');
const {createRuntime}=require('../server/live/runtime.cjs');
const {terms,checkSplice,stageLicence}=require('../server/live/patents.cjs');
const {location}=require('../server/live/geography.cjs');
const pid='00000000-0000-0000-0000-000000000001';
const state=p=>JSON.parse(p.checkpoint()).s;
function park(q,traits,money,jobs=[],region) {
  const save=JSON.parse(createPark({seed:17}).checkpoint());
  save.s.research.genomes.dryosaurus=q;
  save.s.research.traits.dryosaurus=traits;
  save.s.research.jobs=jobs;
  save.s.money=money;
  return createPark({save:JSON.stringify(save),region});
}
const patent={id:pid,owner_id:'a',species:'dryosaurus',trait:'docile',price:250};
const action={type:'buy',patentId:pid,price:250};
function fixture(b=park(85,[],500,[],location('world','b').region)) {
  const a=park(90,['docile'],100,[],location('world','a').region);
  return {a,b,world:{parks:new Map([['a',{engine:a}],['b',{engine:b}]])}};
}
test('trait licence copies a breeding-line trait and conserves money without changing active parks',()=>{
  const {a,b,world}=fixture(), beforeA=a.checkpoint(),beforeB=b.checkpoint();
  const result=stageLicence({world,actor:'b',action,patent,makePark:createPark});
  assert.equal(result.a.s.money,350);
  assert.equal(result.b.s.money,250);
  assert.deepEqual(result.a.s.research.traits.dryosaurus,['docile']);
  assert.deepEqual(result.b.s.research.traits.dryosaurus,['docile']);
  assert.equal(result.b.s.research.genomes.dryosaurus,85);
  assert.equal(result.b.s.animals.length,state(b).animals.length);
  assert.equal(a.checkpoint(),beforeA);
  assert.equal(b.checkpoint(),beforeB);
  const restored=createPark({save:JSON.stringify(result.b)});
  assert.equal(restored.patentTrait('dryosaurus','docile'),true);
  assert.deepEqual(state(restored).research.traits.dryosaurus,['docile']);
});
test('licences reject low genome quality, insufficient funds, duplicate traits and stale prices',()=>{
  for(const b of [park(79,[],500),park(85,[],100),park(85,['docile'],500)]) {
    const {a,world}=fixture(b), beforeA=a.checkpoint(),beforeB=b.checkpoint();
    assert.throws(()=>stageLicence({world,actor:'b',action,patent,makePark:createPark}),{status:409});
    assert.equal(a.checkpoint(),beforeA);assert.equal(b.checkpoint(),beforeB);
  }
  const {world}=fixture();
  assert.throws(()=>stageLicence({world,actor:'b',action:{...action,price:1},patent,makePark:createPark}),{status:409});
  assert.throws(()=>stageLicence({world,actor:'a',action,patent,makePark:createPark}),{status:409});
});
test('patent commands validate inputs, restrict new splicing and hide trusted transfer methods',()=>{
  assert.deepEqual(terms({...action,trait:'robust',owner_id:'b'}),action);
  for(const input of [{...action,price:0},{...action,patentId:'bad'},{type:'register',species:'',trait:'docile',price:1}])
    assert.throws(()=>terms(input),{status:400});
  const splice={type:'researchSplice',species:'dryosaurus',trait:'docile'};
  const record={species:'dryosaurus',trait:'docile',mine:false,licensed:false};
  assert.throws(()=>checkSplice(splice,[record]),{status:409});
  assert.doesNotThrow(()=>checkSplice(splice,[{...record,mine:true}]));
  assert.doesNotThrow(()=>checkSplice(splice,[{...record,licensed:true}]));
  assert.doesNotThrow(()=>checkSplice({...splice,trait:'robust'},[record]));
  const {b}=fixture(),before=b.checkpoint();
  assert.throws(()=>b.command({type:'receiveTrait',species:'dryosaurus',trait:'docile',price:1}),/Unsupported/);
  assert.equal(b.checkpoint(),before);
});
test('runtime protects patents and reloads both parks after the durable licence purchase',async()=>{
  const {a,b}=fixture();
  const row={id:'world',name:'World',revision:1,ticks:0,members:[
    {id:'a',name:'Inventor',checkpoint:JSON.parse(a.checkpoint())},
    {id:'b',name:'Breeder',checkpoint:JSON.parse(b.checkpoint())}]};
  let registered=false,licensed=false,fail=false;
  const store={
    authenticate:async t=>t,loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected clock commit');},
    patentView:async(w,actor)=>registered?[{...patent,mine:actor==='a',licensed:actor==='b'&&licensed}]:[],
    getPatent:async()=>registered?patent:null,
    patentAction:async(w,actor,revision,input,parks)=>{
      assert.equal(revision,row.revision);
      if(fail)return null;
      if(input.type==='register'&&actor==='a'&&!registered){registered=true;row.revision++;return pid;}
      if(input.type==='buy'&&actor==='b'&&!licensed){
        row.members.forEach(m=>m.checkpoint=structuredClone(parks[m.id]));
        licensed=true;row.revision++;return pid;
      }
      return null;
    }
  };
  const runtime=createRuntime({store,now:()=>0});
  await assert.rejects(runtime.patents('outsider','world'),{status:404});
  const registration={type:'register',species:'dryosaurus',trait:'docile',price:250};
  await assert.rejects(runtime.patentCommand('b','world',registration),{status:409});
  await runtime.patentCommand('a','world',registration);
  await assert.rejects(runtime.command('b','world',{type:'researchSplice',species:'dryosaurus',trait:'docile'}),/patented/);
  fail=true;
  await assert.rejects(runtime.patentCommand('b','world',action),{status:409});
  assert.equal((await runtime.snapshot('b','world')).ownPark.s.money,500);
  fail=false;
  const result=await runtime.patentCommand('b','world',action);
  assert.deepEqual(result.ownPark.s.research.traits.dryosaurus,['docile']);
  assert.equal(result.ownPark.s.money,250);
  assert.equal((await runtime.snapshot('a','world')).ownPark.s.money,350);
  await assert.rejects(runtime.patentCommand('b','world',action),{status:409});
});
