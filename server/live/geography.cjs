const {createHash}=require('node:crypto');

const REGIONS=[
  {id:'northwest',name:'Fern Coast',x:250,y:250},
  {id:'northeast',name:'Amber Highlands',x:750,y:250},
  {id:'southwest',name:'Cycad Basin',x:250,y:750},
  {id:'southeast',name:'Raptor Plains',x:750,y:750}
];
function location(world,member) {
  // Versioned coordinates also used by live_freight_quote in Postgres.
  const hash=createHash('md5').update('geo-v1:'+String(world).toLowerCase()+':'+String(member).toLowerCase()).digest();
  const x=hash.readUInt16BE(0)%1000,y=hash.readUInt16BE(2)%1000;
  const region=REGIONS[(y>=500?2:0)+(x>=500?1:0)];
  return {id:hash.toString('hex'),x,y,region:region.id};
}
function distance(a,b) {return Math.max(1,Math.abs(a.x-b.x)+Math.abs(a.y-b.y));}
function freightQuote(world,seller,buyer,kind='dinosaur') {
  if(seller===buyer||!['dinosaur','egg','amber'].includes(kind))return null;
  const km=distance(location(world,seller),location(world,buyer));
  const fee=kind==='dinosaur'?100+2*Math.ceil(km/10):kind==='egg'?50+Math.ceil(km/10):15+Math.ceil(km/20);
  return {km,fee};
}
function worldMap(world,parks,actor) {
  const home=location(world,actor);
  return {version:1,size:1000,regions:REGIONS.map(r=>({...r})),
    parks:[...parks].map(([member,park])=>({...location(world,member),name:park.name,mine:member===actor,km:member===actor?0:distance(home,location(world,member))}))
      .sort((a,b)=>Number(b.mine)-Number(a.mine)||a.km-b.km||a.id.localeCompare(b.id))};
}
module.exports={location,distance,freightQuote,worldMap};
