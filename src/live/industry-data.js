// Live-only construction catalogue. Loaded before the simulation in the server
// and both multiplayer viewers; never loaded by the offline game.
(function(){
  const definitions=[
    {id:'live_freight_depot',name:'Freight depot',cost:1200,upkeep:8,w:3,h:2,info:'Supports two purchased freight vehicles.'},
    {id:'live_cold_store',name:'Cold-chain warehouse',cost:1600,upkeep:12,w:2,h:2,needsPower:true,powerDraw:3,powerClass:'research',info:'Powered storage adds 12 amber slots and enables egg carriage.'},
    {id:'live_livestock_terminal',name:'Livestock terminal',cost:2200,upkeep:15,w:3,h:3,info:'Enables dinosaur carriage with an operational fleet.'},
    {id:'live_trade_office',name:'Trade office',cost:500,upkeep:5,w:2,h:2,info:'Advertise your business in the world industry directory.'}
  ];
  for(const def of definitions)Z.DATA.buildings.push({type:'industry',price:0,capacity:0,satisfies:{},star:0,...def});
  Z.LiveIndustry={vehicleCost:250,maxFleet:20,sampleBonus:12,
    upgrades:{research_lab:{cost:2000,upkeep:25,bonus:2},hatchery:{cost:1500,upkeep:15,bonus:2}},
    regionalSites:{morrison:'northwest',european:'northwest',gobi:'northeast',polar:'southwest',gondwana:'southwest',laramidia:'southeast'},
    expeditionMultiplier:.8};
})();
