const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRuntime}=require('../server/live/runtime.cjs');
const {loanTerms}=require('../server/live/loans.cjs');
const {terms:patentTerms}=require('../server/live/patents.cjs');
const id='00000000-0000-0000-0000-000000000001';
const offer={type:'offer',principal:500,rateBps:1000,termMinutes:1440};
function fixture() {
  const checkpoint=money=>({v:2,s:{money,research:{eggs:[]},nextId:1}});
  const row={id:'world',name:'Finance',revision:1,ticks:0,members:[
    {id:'a',name:'Lender',checkpoint:checkpoint(1000)},
    {id:'b',name:'Borrower',checkpoint:checkpoint(100)}]};
  function makePark({save}) {
    const cp=JSON.parse(save);
    return {checkpoint:()=>JSON.stringify(cp),tick(){},command(action){
      if(action.type!=='addAnimal')throw Error('Unsupported');
      if(cp.s.money<50)return {ok:false,msg:'Not enough money'};
      cp.s.money-=50;
      const eggId=cp.s.nextId++;
      cp.s.research.eggs.push({id:eggId,species:action.species});
      return {ok:true,eggId,cost:50};
    }};
  }
  return {row,makePark};
}
test('credit and patent terms validate consent and reject untrusted values',()=>{
  assert.deepEqual(loanTerms({...offer,lender:'spoof',interest:0}),offer);
  assert.deepEqual(loanTerms({...offer,type:'accept',loanId:id}),{...offer,type:'accept',loanId:id});
  assert.deepEqual(patentTerms({type:'buy',patentId:id,price:100,royalty:25,exclusive:true}),{type:'buy',patentId:id,price:100,royalty:25,exclusive:true});
  for(const input of [{...offer,rateBps:-1},{...offer,rateBps:5001},{...offer,principal:1.5},{...offer,termMinutes:43201},{type:'repay',loanId:id,amount:0},{type:'cancel',loanId:'bad'}])
    assert.throws(()=>loanTerms(input),{status:400});
  for(const input of [{royalty:-1},{royalty:100001},{exclusive:'yes'}])
    assert.throws(()=>patentTerms({type:'buy',patentId:id,price:100,...input}),{status:400});
});
test('incubation commits royalty and egg together and rolls back an unaffordable royalty',async()=>{
  const {row,makePark}=fixture();
  let calls=0;
  const store={authenticate:async t=>t,loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected ordinary save');},
    commitIncubation:async(w,actor,rev,ticks,species,eggId,parks)=>{
      calls++;
      assert.deepEqual([w,actor,rev,ticks,species],['world','b',row.revision,0,'dryosaurus']);
      assert.ok(parks.b.s.research.eggs.some(e=>e.id===eggId));
      if(parks.b.s.money<25)return false;
      parks.b.s.money-=25;parks.a.s.money+=25;
      row.members.forEach(m=>m.checkpoint=structuredClone(parks[m.id]));row.revision++;return true;
    }};
  const runtime=createRuntime({store,makePark,now:()=>0});
  const result=await runtime.command('b','world',{type:'addAnimal',species:'dryosaurus',i:5,j:5});
  assert.equal(result.ownPark.s.money,25);
  assert.equal((await runtime.snapshot('a','world')).ownPark.s.money,1025);
  // Give the buyer just enough for the egg, but not the royalty.
  row.members[1].checkpoint.s.money=50;row.revision++;
  await assert.rejects(runtime.command('b','world',{type:'addAnimal',species:'dryosaurus',i:5,j:5}),{status:409});
  const after=await runtime.snapshot('b','world');
  assert.equal(after.ownPark.s.money,50);
  assert.equal(after.ownPark.s.research.eggs.length,1);
  assert.equal(calls,2);
});
test('loan runtime funds and accepts quoted terms, then restores committed repayments',async()=>{
  const {row,makePark}=fixture();let record;
  const store={authenticate:async t=>t,loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected ordinary save');},
    loanView:async()=>record?[structuredClone(record)]:[],
    loanAction:async(w,actor,rev,action)=>{
      assert.equal(rev,row.revision);
      if(action.type==='offer'&&actor==='a'){
        row.members[0].checkpoint.s.money-=action.principal;
        record={id,...action,status:'offered'};row.revision++;return id;
      }
      if(action.type==='accept'&&actor==='b'&&record.status==='offered'&&action.rateBps===record.rateBps){
        row.members[1].checkpoint.s.money+=record.principal;
        record.status='active';row.revision++;return id;
      }
      if(action.type==='repay'&&actor==='b'&&record.status==='active'){
        row.members[1].checkpoint.s.money-=action.amount;row.members[0].checkpoint.s.money+=action.amount;
        record.status='repaid';row.revision++;return id;
      }
      return null;
    }};
  const runtime=createRuntime({store,makePark,now:()=>0});
  await assert.rejects(runtime.loans('outsider','world'),{status:404});
  assert.equal((await runtime.loanCommand('a','world',offer)).ownPark.s.money,500);
  await assert.rejects(runtime.loanCommand('b','world',{...offer,type:'accept',loanId:id,rateBps:0}),{status:409});
  assert.equal((await runtime.loanCommand('b','world',{...offer,type:'accept',loanId:id})).ownPark.s.money,600);
  assert.equal((await runtime.loanCommand('b','world',{type:'repay',loanId:id,amount:550})).ownPark.s.money,50);
  assert.equal((await runtime.snapshot('a','world')).ownPark.s.money,1050);
  await assert.rejects(runtime.loanCommand('b','world',{type:'repay',loanId:id,amount:550}),{status:409});
});
test('offline loan reconciliation reloads balances without advancing park ticks',async()=>{
  const {row,makePark}=fixture();let calls=0;
  row.economic_now='2026-12-07T12:00:00Z';row.next_loan_deadline='2026-12-06T12:00:00Z';
  const store={authenticate:async t=>t,loadWorld:async()=>structuredClone(row),
    commitWorld:async()=>{throw Error('Unexpected ordinary save');},
    reconcileLoans:async(w,actor)=>{
      calls++;row.members[0].checkpoint.s.money+=100;row.members[1].checkpoint.s.money=0;
      row.revision++;row.next_loan_deadline=null;row.commercial={b:{debt:0,loanDebt:450,loanDefaults:1}};return 1;
    }};
  const runtime=createRuntime({store,makePark,now:()=>0});
  const result=await runtime.snapshot('b','world');
  assert.equal(result.ticks,0);assert.equal(result.commercial.loanDebt,450);
  assert.equal(result.ownPark.s.money,0);
  assert.equal((await runtime.snapshot('a','world')).ownPark.s.money,1100);
  assert.equal(calls,1);
});
