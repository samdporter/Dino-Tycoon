const { test } = require('node:test');
const assert = require('node:assert/strict');
const { researchCommand, researchView } = require('../server/live/research.cjs');

function fixture() {
  const calls = [];
  const api = {};
  for (const name of ['buyLot','startExtraction','startExpedition','buyEquipment','hireScientist','cancelJob','setFocus','startSplice']) {
    api[name] = (...args) => { calls.push([name, ...args]); return {ok:true}; };
  }
  Object.assign(api, {summary:()=>({labs:1}),sites:()=>[{id:'site',name:'Site'}],equipment:()=>[{id:'bench',name:'Bench'}]});
  return {calls,z:{Sim:{research:api},DATA:{sites:[{id:'site'}],equipment:[{id:'bench'}],traits:[{id:'docile',name:'Docile'}],animals:[{id:'dryo',name:'Dryo'},{id:'deer',modern:true}]}}};
}
test('research routes only validated arguments to existing engine', () => {
  const {z,calls} = fixture();
  const cases = [
    [{type:'researchBuyLot',lotId:1},['buyLot',1]],
    [{type:'researchExtract',sampleId:2,staffId:3},['startExtraction',2,3]],
    [{type:'researchExtract',sampleId:2},['startExtraction',2,undefined]],
    [{type:'researchExpedition',site:'site'},['startExpedition','site']],
    [{type:'researchEquipment',equipment:'bench'},['buyEquipment','bench']],
    [{type:'researchHire',candidateId:4},['hireScientist',4]],
    [{type:'researchCancel',jobId:5},['cancelJob',5]],
    [{type:'researchFocus',species:null},['setFocus',null]],
    [{type:'researchFocus',species:'dryo'},['setFocus','dryo']],
    [{type:'researchSplice',species:'dryo',trait:'docile',staffId:3},['startSplice','dryo','docile',3]],
    [{type:'researchSplice',species:'dryo',trait:'docile',staffId:3,guide:0.75},['startSplice','dryo','docile',3,{guide:0.75}]]
  ];
  for (const [action,expected] of cases) {
    assert.deepEqual(researchCommand(z,{...action,dry:true,extra:1,opts:{dry:true}}),{ok:true});
    assert.deepEqual(calls.pop(),expected);
  }
});
test('invalid IDs, prototype names, modern animals and debug calls are rejected before mutation', () => {
  const {z,calls} = fixture();
  for (const action of [
    {type:'researchBuyLot',lotId:'1'}, {type:'researchBuyLot',lotId:0},
    {type:'researchExtract',sampleId:1,staffId:{dry:true}},
    {type:'researchEquipment',equipment:'__proto__'}, {type:'researchExpedition',site:'constructor'},
    {type:'researchHire',candidateId:1.5}, {type:'researchCancel',jobId:NaN},
    {type:'researchFocus',species:'deer'}, {type:'researchSplice',species:'dryo',trait:'constructor'},
    {type:'researchSplice',species:'dryo',trait:'docile',guide:2},
    {type:'researchSplice',species:'dryo',trait:'docile',guide:-0.1},
    {type:'forceNext'}, {type:'researchSummary'}
  ]) assert.throws(()=>researchCommand(z,action),/Invalid|Unsupported/);
  assert.deepEqual(calls,[]);
});
test('private research view uses existing catalog and excludes modern animals', () => {
  const {z} = fixture();
  assert.deepEqual(researchView(z),{summary:{labs:1},sites:[{id:'site',name:'Site'}],equipment:[{id:'bench',name:'Bench'}],traits:[{id:'docile',name:'Docile'}],species:[{id:'dryo',name:'Dryo'}]});
});

test('original engine research catalogue and commands persist in restored parks', () => {
  const { createPark } = require('../server/live/park.cjs');
  const park = createPark({seed:17});
  const view = park.research();
  assert.ok(view.species.some(s=>s.id==='dryosaurus'));
  assert.ok(view.sites.length>0);
  assert.ok(view.equipment.length>0);
  assert.equal(park.command({type:'researchFocus',species:'dryosaurus'}).ok,true);
  const before = JSON.parse(park.checkpoint()).s;
  const lot = before.research.market[0];
  assert.ok(lot);
  const purchase = park.command({type:'researchBuyLot',lotId:lot.id,dry:true});
  assert.equal(purchase.ok,true,purchase.msg);
  const after = JSON.parse(park.checkpoint()).s;
  assert.equal(after.money,before.money-lot.price);
  assert.equal(after.research.samples.length,before.research.samples.length+1);
  assert.ok(!after.research.market.some(l=>l.id===lot.id));
  const restored = createPark({save:park.checkpoint()});
  assert.equal(restored.research().summary.focus,'dryosaurus');
  assert.equal(restored.research().summary.samples,after.research.samples.length);
  assert.equal(restored.command({type:'researchFocus',species:null}).ok,true);
  assert.equal(restored.research().summary.focus,null);
});
test('explicit staffId cannot start a second extraction while busy or beyond labCapacity', () => {
  const { createPark } = require('../server/live/park.cjs');
  const base = createPark({seed:17});
  const save = JSON.parse(base.checkpoint());
  const firstSci = save.s.staff.find(s=>s.type==='scientist');
  assert.ok(firstSci);
  // Seed two more scientists so total (3) exceeds single-lab capacity (2).
  const secondSci = {...structuredClone(firstSci), id: save.s.nextId++, name: 'Dr Two'};
  const excessSci = {...structuredClone(firstSci), id: save.s.nextId++, name: 'Dr Excess'};
  save.s.staff.push(secondSci, excessSci);
  save.s.money = 100000;
  const park = createPark({save:JSON.stringify(save)});
  assert.equal(park.research().summary.capacity, 2);
  assert.equal(park.research().summary.scientists, 3);
  const samples = JSON.parse(park.checkpoint()).s.research.samples;
  assert.ok(samples.length >= 3);
  // Busy scientist cannot take a second extraction explicitly.
  assert.equal(park.command({type:'researchExtract',sampleId:samples[0].id,staffId:firstSci.id}).ok,true);
  assert.equal(park.command({type:'researchExtract',sampleId:samples[1].id,staffId:firstSci.id}).ok,false);
  // Scientist beyond labCapacity() cannot be assigned explicitly.
  assert.equal(park.command({type:'researchExtract',sampleId:samples[1].id,staffId:excessSci.id}).ok,false);
  // Idle scientist within labCapacity() can still be assigned explicitly.
  assert.equal(park.command({type:'researchExtract',sampleId:samples[2].id,staffId:secondSci.id}).ok,true);
});

test('Live expedition quotes explain whether a player can start a dig', () => {
  const { createPark } = require('../server/live/park.cjs');
  const park = createPark({ seed: 17, region: 'northwest' });
  const site = () => park.research().sites.find(entry => entry.id === 'morrison').expedition;
  assert.equal(site().local, true);
  assert.equal(site().canStart, true);
  assert.equal(site().why, '');
  assert.equal(park.command({ type: 'researchExpedition', site: 'morrison' }).ok, true);
  assert.equal(site().canStart, false);
  assert.equal(site().why, 'A team is already digging there');
});
