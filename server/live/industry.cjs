const {location}=require('./geography.cjs');
const {LobbyError}=require('./lobby.cjs');
const types={live_freight_depot:'depots',live_cold_store:'coldStores',live_livestock_terminal:'terminals',
  live_trade_office:'offices',research_lab:'labs',hatchery:'hatcheries'};
const vehicleCost=250,maxFleet=20;
const TAG_LIST=['amber','genomes','eggs','dinosaurs','freight','breeding'];
const VALID_TAGS=new Set(TAG_LIST);
function normalizeTags(tags){
  if(!Array.isArray(tags))return [];
  return [...new Set(tags.filter(t=>typeof t==='string'&&VALID_TAGS.has(t)))].slice(0,6);
}
function validateTagsInput(tags){
  if(!Array.isArray(tags)||tags.length>6||tags.some(t=>typeof t!=='string'||!VALID_TAGS.has(t)))
    throw new LobbyError(400,'Invalid trade tags');
  return [...new Set(tags)];
}
function saved(state){
  const v=state.liveIndustry;
  return {
    fleet:Number.isSafeInteger(v?.fleet)&&v.fleet>=0?Math.min(maxFleet,v.fleet):0,
    advertise:v?.advertise===true,
    buyingTags:normalizeTags(v?.buyingTags),
    sellingTags:normalizeTags(v?.sellingTags),
    profile:typeof v?.profile==='string'?v.profile.trim().slice(0,120):''
  };
}
function view(z){
  const s=z.state,info=saved(s),counts={},facilities=[];
  for(const key of Object.values(types))counts[key]={built:0,online:0};
  for(const o of s.objects){
    const key=types[o.type];if(!key)continue;
    const def=z.DATA.buildings.find(b=>b.id===o.type);
    const connected=z.Sim.objectReport(o.id)?.connected===true;
    const powered=!def?.needsPower||z.Power?.objectInfo(o.id)?.powered===true;
    const online=connected&&powered;
    counts[key].built++;if(online)counts[key].online++;
    const upgrade=z.LiveIndustry?.upgrades[o.type],commercial=!!upgrade&&o.liveCommercial===true;
    facilities.push({id:o.id,type:o.type,name:def?.name||o.type,i:o.i,j:o.j,connected,powered,online,
      upkeep:(def?.upkeep||0)+(commercial?upgrade.upkeep:0),commercial,
      ...(upgrade?{upgrade:{cost:upgrade.cost,bonus:upgrade.bonus,upkeep:upgrade.upkeep}}:{})});
  }
  const parking=Math.min(maxFleet,2*counts.depots.built);
  const capacity=Math.min(info.fleet,2*counts.depots.online,maxFleet);
  return {...info,vehicleCost,parking,capacity,counts,facilities,
    canAdvertise:counts.offices.online>0,canCarryEgg:capacity>0&&counts.coldStores.online>0,
    canCarryDinosaur:capacity>0&&counts.terminals.online>0};
}
function command(z,input){
  const next=saved(z.state);
  if(input.type==='buyFreightVehicle'){
    const v=view(z);
    if(v.counts.depots.online===0||next.fleet>=Math.min(maxFleet,2*v.counts.depots.online))return {ok:false,msg:'Build and connect a freight depot with a free vehicle bay.'};
    const payment=z.LiveTransfer.reserveEscrow(vehicleCost);
    if(!payment.ok)return payment;
    next.fleet++;
  }else if(input.type==='upgradeCommercialFacility'){
    if(!Number.isSafeInteger(input.objectId)||input.objectId<1)throw Error('Invalid facility ID');
    const o=z.state.objects.find(o=>o.id===input.objectId),def=z.LiveIndustry?.upgrades[o?.type];
    if(!o||!def||o.liveCommercial===true)return {ok:false,msg:'Choose an eligible, unupgraded laboratory or hatchery.'};
    const facility=view(z).facilities.find(f=>f.id===o.id);
    if(!facility?.online)return {ok:false,msg:'Connect and power the facility first.'};
    const payment=z.LiveTransfer.reserveEscrow(def.cost);
    if(!payment.ok)return payment;
    o.liveCommercial=true;
  }else if(input.type==='advertiseIndustry'){
    if(typeof input.enabled!=='boolean')throw Error('Invalid advertising permission');
    if(input.enabled&&!view(z).canAdvertise)return {ok:false,msg:'Build and connect a trade office first.'};
    next.advertise=input.enabled;
  }else if(input.type==='setTradeProfile'){
    if(input.buyingTags!==undefined)next.buyingTags=validateTagsInput(input.buyingTags);
    if(input.sellingTags!==undefined)next.sellingTags=validateTagsInput(input.sellingTags);
    if(input.profile!==undefined){
      if(typeof input.profile!=='string')throw new LobbyError(400,'Invalid trade profile');
      const trimmed=input.profile.trim();
      if(trimmed.length>120)throw new LobbyError(400,'Trade profile must be 120 characters or fewer');
      next.profile=trimmed;
    }
  }else throw Error('Invalid industry action');
  z.state.liveIndustry=next;
  return {ok:true};
}
const operatingCost=fee=>Math.max(1,Math.floor(fee/5));
function carriageTerms(info,row,active,balance){
  const cost=operatingCost(row.fee),reward=Math.floor(row.fee/2);
  let reason=null;
  if(!info?.capacity)reason='A connected freight depot and vehicle are required.';
  else if(active>=info.capacity)reason='All freight vehicles are busy.';
  else if(row.kind==='egg'&&!info.canCarryEgg)reason='A connected, powered cold-chain warehouse is required.';
  else if(row.kind==='dinosaur'&&!info.canCarryDinosaur)reason='A connected livestock terminal is required.';
  else if(balance<cost)reason='Insufficient funds for operating costs.';
  return {cost,reward,profit:reward-cost,reason,capacity:info?.capacity||0};
}
function requireCarriage(info,row,active,balance){
  const terms=carriageTerms(info,row,active,balance);
  if(terms.reason)throw new LobbyError(409,terms.reason);
  return terms;
}
function advertisedServices(v){
  const services=[];
  if(v.capacity)services.push('Amber freight');
  if(v.canCarryEgg)services.push('Egg freight');
  if(v.canCarryDinosaur)services.push('Dinosaur freight');
  if(v.counts.labs.online)services.push(v.facilities.some(f=>f.type==='research_lab'&&f.online&&f.commercial)?'Commercial genetics':'Genetics');
  if(v.counts.hatcheries.online)services.push(v.facilities.some(f=>f.type==='hatchery'&&f.online&&f.commercial)?'Commercial breeding':'Breeding');
  if(v.counts.coldStores.online)services.push('Amber storage');
  return services;
}
function directory(w,actor,industryById){
  return [...w.parks].filter(([id])=>id!==actor).flatMap(([id,p])=>{
    const v=industryById.get(id);
    if(!v?.advertise||!v.canAdvertise)return [];
    return [{id:location(w.id,id).id,name:p.name,services:advertisedServices(v)}];
  });
}
function businessDirectory(w,actor,industryById,reputationById){
  return [...w.parks].filter(([id])=>id!==actor).flatMap(([id,p])=>{
    const v=industryById.get(id);
    if(!v?.advertise||!v.canAdvertise)return [];
    const loc=location(w.id,id);
    const rep=reputationById instanceof Map?(reputationById.get(id)??null):(reputationById?.[id]??null);
    return [{
      id:loc.id,
      memberId:id,
      name:p.name,
      region:loc.region,
      services:advertisedServices(v),
      buyingTags:v.buyingTags||[],
      sellingTags:v.sellingTags||[],
      profile:v.profile||'',
      reputation:rep
    }];
  });
}
module.exports={view,command,saved,operatingCost,carriageTerms,requireCarriage,directory,businessDirectory,TAG_LIST};
