const test = require('node:test');
const assert = require('node:assert/strict');
let buildTradeLesson;
test.before(async () => { ({ buildTradeLesson } = await import('../src/live/trade-lesson-model.mjs')); });

const sample = (id, site='morrison', grade=2, extra={}) => ({ id, site, grade, day: 1, ...extra });

test('lesson compares valid quoted quick and matched-pair offers and keeps selections distinct', () => {
  const inventory = [sample(1), sample(2), sample(3, 'morrison', 3)];
  const board = { inventory, offers: [
    { id:'q', slot:'quick', available:true, requiredSamples:1, remaining:1, eligibleSampleIds:[1,2,3], quotes:[{sampleId:1,payout:30},{sampleId:2,payout:50},{sampleId:3,payout:40}], title:'Quick', buyer:'Museum A' },
    { id:'p', slot:'pair', available:true, requiredSamples:2, remaining:2, eligibleSampleIds:[1,2,3], quotes:[{sampleId:1,payout:80},{sampleId:2,payout:90},{sampleId:3,payout:70}], title:'Pair', buyer:'Museum B', sameSite:true, requiresGrade2:true }
  ]};
  const result = buildTradeLesson({ ownPark:{s:{research:{samples:inventory}}} }, board, {});
  assert.deepEqual(result.museum.map(x => [x.offerId,x.sampleIds,x.payout]), [['q',[3],40],['p',[1,2],170]]);
  assert.deepEqual(result.stock.map(s=>s.id), [1,2,3]);
});

test('lesson excludes locked, reserved, degraded and unavailable samples and safely handles missing APIs', () => {
  const inventory = [sample(1,'morrison',2,{locked:true}), sample(2,'morrison',2,{reserved:true}), sample(3,'morrison',2,{degraded:true})];
  const result = buildTradeLesson({ownPark:{s:{research:{samples:inventory}}}}, null, null);
  assert.deepEqual(result.stock.map(s=>s.id), [1,2,3]);
  assert.deepEqual(result.museum, []);
  assert.equal(result.player, null);
  assert.equal(result.receipt, null);
  assert.equal(result.expedition, null);
  assert.deepEqual(buildTradeLesson({}, {}, {}).stock, []);
});

test('player lesson requires authoritative available samples and a live funded canFill order', () => {
  const exchange = { mySamples:[sample(8), sample(9,'morrison',1,{degraded:true}), sample(10,'morrison',2,{reserved:true})], bids:[
    {id:'self',mine:true,canFill:true,buyer:'Me',maxUnitPrice:500,remainingQuantity:1},
    {id:'expired',expired:true,canFill:true,buyer:'No',maxUnitPrice:400,remainingQuantity:1},
    {id:'bad',canFill:false,buyer:'No',maxUnitPrice:300,remainingQuantity:1},
    {id:'good',canFill:true,buyer:'Funded Buyer',site:'morrison',minGrade:2,allowDegraded:false,maxUnitPrice:120,remainingQuantity:1,freightEstimate:{fee:15,km:40}}
  ]};
  assert.deepEqual(buildTradeLesson({}, null, exchange).player,
    {orderId:'good',sampleId:8,payout:120,buyer:'Funded Buyer',freight:15,freightKm:40});
  assert.equal(buildTradeLesson({}, null, {bids:[],mySamples:[]}).player, null);
});

test('museum alternatives use separate quoted samples when three starter samples support both', () => {
  const inventory = [sample(101,'morrison',1), sample(102,'morrison',2), sample(103,'morrison',2)];
  const quotes = inventory.map((s,i)=>({sampleId:s.id,payout:[20,40,35][i]}));
  const board = {inventory,offers:[
    {id:'quick',slot:'quick',available:true,requiredSamples:1,remaining:1,eligibleSampleIds:[101,102,103],quotes,title:'Quick',buyer:'Live Museum Service'},
    {id:'pair',slot:'pair',available:true,requiredSamples:2,remaining:2,eligibleSampleIds:[101,102,103],quotes,sameSite:true,requiresGrade2:true,title:'Pair',buyer:'Live Museum Service'}
  ]};
  const lesson = buildTradeLesson({},board,{});
  assert.equal(lesson.museum.length,2);
  assert.equal(lesson.museum[0].sampleIds[0],101);
  assert.deepEqual(new Set(lesson.museum.flatMap(x=>x.sampleIds)).size,3);
  const twoSamples = buildTradeLesson({}, { ...board, inventory: inventory.slice(1) }, {});
  assert.deepEqual(twoSamples.museum.map(offer => offer.sampleIds), [[102], [102, 103]]);
});

test('board-level reservations block exchange samples and null numerics stay unknown', () => {
  const ex = {mySamples:[sample(5)],bids:[
    {id:'b',canFill:true,buyer:'Buyer',maxUnitPrice:100,minGrade:1,remainingQuantity:1,freightEstimate:{fee:20}}
  ]};
  assert.equal(buildTradeLesson({}, null, ex).player.sampleId, 5);
  const board = { inventory: [sample(5, 'morrison', 2, { reserved: true })] };
  assert.equal(buildTradeLesson({}, board, ex).player, null);
  ex.bids[0].freightEstimate.fee = null;
  assert.equal(buildTradeLesson({}, null, ex).player, null);
  const result=buildTradeLesson({research:{sites:[{id:'a',name:'A',unlocked:true,expedition:{cost:0,cashCost:null,minDays:null,maxDays:null}}]}},{},{});
  assert.deepEqual(result.expedition,{siteId:'a',name:'A',cost:0,cashCost:null,minDays:null,maxDays:null,local:false,canStart:true,reason:null});
});

test('seller receipts exclude buyer and public fills and do not deduct buyer-funded charges', () => {
  const board = {receipts:[{payout:70,sampleIds:[1],title:'Museum sale',completedAt:'2026-12-01T00:00:00Z'}]};
  const exchange = {recentFills:[
    {role:'buyer',subtotal:900,quantity:1,buyer:'Me',createdAt:'2026-12-03T00:00:00Z'},
    {role:'market',subtotal:800,quantity:1,createdAt:'2026-12-04T00:00:00Z'},
    {role:'seller',subtotal:200,quantity:2,unitPrice:100,commercialFee:4,freightFee:200,buyer:'Buyer Co',createdAt:'2026-12-02T00:00:00Z'}
  ]};
  assert.deepEqual(buildTradeLesson({}, board, exchange).receipt,
    {payout:200,count:2,buyer:'Buyer Co',source:'exchange',at:'2026-12-02T00:00:00Z'});
  assert.deepEqual(buildTradeLesson({}, board, {}).receipt,
    {payout:70,count:1,buyer:'Live Museum Service',source:'museum',at:'2026-12-01T00:00:00Z'});
});

test('expedition lesson picks cheapest unlocked local quote with unknown values left null', () => {
  const snapshot = {research:{sites:[
    {id:'locked',name:'Locked',unlocked:false,expedition:{cost:10,local:true}},
    {id:'far',name:'Far',unlocked:true,expedition:{cost:40,cashCost:40,minDays:5,maxDays:8}},
    {id:'local',name:'Local',unlocked:true,expedition:{cost:80,local:true,canStart:true}}
  ]}};
  assert.equal(buildTradeLesson(snapshot, null, {}).expedition.siteId, 'local');
  Object.assign(snapshot.research.sites[2].expedition, { canStart: false, why: 'A team is already digging there' });
  assert.deepEqual(buildTradeLesson(snapshot, null, {}).expedition,
    {siteId:'far',name:'Far',cost:40,cashCost:40,minDays:5,maxDays:8,local:false,canStart:true,reason:null});
  snapshot.research.sites[1].expedition.canStart = false;
  assert.equal(buildTradeLesson(snapshot, null, {}).expedition.reason, 'A team is already digging there');
});
