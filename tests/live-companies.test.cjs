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
