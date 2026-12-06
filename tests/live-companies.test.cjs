const test=require('node:test');
const assert=require('node:assert/strict');
const {companyTerms}=require('../server/live/companies.cjs');
const id='00000000-0000-4000-8000-000000000001';
test('Company profiles require explicit disclosure consent and bounded text',()=>{
  assert.deepEqual(companyTerms({type:'found',name:' Lab ',description:'Genetics',discloseCash:false,money:1000}),
    {type:'found',name:'Lab',description:'Genetics',discloseCash:false});
  assert.throws(()=>companyTerms({type:'found',name:'Lab',description:''}),/Invalid company terms/);
  assert.throws(()=>companyTerms({type:'profile',companyId:id,name:'x'.repeat(81),description:'',discloseCash:true}),/Invalid company terms/);
});
test('Share offers require integer quantities and bounded total consideration',()=>{
  assert.deepEqual(companyTerms({type:'issue',companyId:id,quantity:1000,price:1000}),
    {type:'issue',companyId:id,quantity:1000,price:1000});
  for(const quantity of [0,-1,1.2,Infinity,'1000',1001])
    assert.throws(()=>companyTerms({type:'issue',companyId:id,quantity,price:1000}),/Invalid company terms/);
  assert.throws(()=>companyTerms({type:'buy',companyId:id,quantity:1,price:1}),/Invalid company terms/);
});
test('Shareholder votes preserve false and reject forged identities and weights',()=>{
  assert.deepEqual(companyTerms({type:'vote',companyId:id,proposalId:id,yes:false,shares:5000,actor:'spoof'}),
    {type:'vote',companyId:id,proposalId:id,yes:false});
  assert.throws(()=>companyTerms({type:'vote',companyId:id,proposalId:id,yes:'true'}),/Invalid company terms/);
});

test('Company runtime authenticates membership and reloads both parks after a purchase',async()=>{
  const {createRuntime}=require('../server/live/runtime.cjs');
  const cp=money=>({v:2,s:{money}});
  const row={id:'world',name:'Finance',revision:1,ticks:0,members:[
    {id:'a',name:'Founder',checkpoint:cp(1000)},{id:'b',name:'Investor',checkpoint:cp(500)}]};
  const makePark=({save})=>({checkpoint:()=>save,tick(){}});
  let sold=false;
  const store={authenticate:async token=>token,loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected ordinary save');},
    companyView:async(w,actor)=>[{id,mine:actor==='a',myShares:actor==='b'&&sold?100:0}],
    companyAction:async(w,actor,rev,action)=>{
      assert.equal(rev,row.revision);
      if(actor!=='b'||sold||action.type!=='buy'||action.price!==2)return null;
      row.members[0].checkpoint.s.money+=200;row.members[1].checkpoint.s.money-=200;
      row.revision++;sold=true;return id;
    }};
  const runtime=createRuntime({store,makePark,now:()=>0});
  const buy={type:'buy',companyId:id,proposalId:id,quantity:100,price:2};
  await assert.rejects(runtime.companies('outsider','world'),{status:404});
  await assert.rejects(runtime.companyCommand('b','world',{...buy,price:1}),{status:409});
  const result=await runtime.companyCommand('b','world',buy);
  assert.equal(result.ownPark.s.money,300);
  assert.equal((await runtime.snapshot('a','world')).ownPark.s.money,1200);
  assert.equal((await runtime.companies('b','world'))[0].myShares,100);
  await assert.rejects(runtime.companyCommand('b','world',buy),{status:409});
});
test('Company HTTP routes require authentication and dispatch validated requests to the runtime',async()=>{
  const {createServer}=require('../server/live/http.cjs');
  const runtime={companies:async(token,world)=>({token,world}),
    companyCommand:async(token,world,action)=>({token,world,action})};
  const server=createServer({runtime,lobby:{},allowedOrigin:'http://127.0.0.1:8000'});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const url='http://127.0.0.1:'+server.address().port+'/worlds/'+id+'/companies';
    assert.equal((await fetch(url)).status,401);
    const headers={Authorization:'Bearer player','Content-Type':'application/json'};
    assert.deepEqual(await (await fetch(url,{headers})).json(),{token:'player',world:id});
    const action={type:'vote',companyId:id,proposalId:id,yes:false};
    assert.deepEqual(await (await fetch(url,{method:'POST',headers,body:JSON.stringify(action)})).json(),{token:'player',world:id,action});
  } finally {await new Promise(resolve=>server.close(resolve));}
});

test('Secondary share listings and purchases reject malformed quotes and ignore claimed ownership',()=>{
  assert.deepEqual(companyTerms({type:'listShares',companyId:id,quantity:20,price:5,holder:'spoof'}),
    {type:'listShares',companyId:id,quantity:20,price:5});
  assert.deepEqual(companyTerms({type:'buyShares',companyId:id,offerId:id,quantity:20,price:5}),
    {type:'buyShares',companyId:id,offerId:id,quantity:20,price:5});
  assert.throws(()=>companyTerms({type:'buyShares',companyId:id,offerId:'bad',quantity:20,price:5}),/Invalid company terms/);
  assert.throws(()=>companyTerms({type:'listShares',companyId:id,quantity:1000000,price:2}),/Invalid company terms/);
  assert.deepEqual(companyTerms({type:'cancelShares',companyId:id,offerId:id}),
    {type:'cancelShares',companyId:id,offerId:id});
});
