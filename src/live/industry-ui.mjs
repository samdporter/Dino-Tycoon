export function createIndustryPanel({run,sendCommand,status}){
  const $=id=>document.getElementById(id);
  let latest=null;
  function update(snapshot){
    latest=snapshot?.industry||null;
    $('industry-panel').hidden=!latest;
    if(!latest)return;
    const v=latest;
    $('industry-summary').textContent=v.fleet+' vehicles · '+v.parking+' total bays · '+v.capacity+' operational vehicle slots';
    $('buy-freight-vehicle').textContent='Buy freight vehicle · £'+v.vehicleCost;
    $('advertise-industry').checked=v.advertise;
    $('industry-advert-status').textContent=v.canAdvertise?'Trade office connected.':'A connected trade office is required to advertise.';
    const list=$('industry-facilities');list.replaceChildren();
    for(const facility of v.facilities){
      const li=document.createElement('li');
      li.textContent=facility.name+' ('+facility.i+', '+facility.j+') · '+(facility.online?'Operational':!facility.connected?'No connected entrance':'No power')+' · £'+facility.upkeep+'/game day'+(facility.commercial?' · Commercial expansion':'');
      if(facility.upgrade&&!facility.commercial&&facility.online){
        const button=document.createElement('button');button.type='button';
        button.textContent='Expand · £'+facility.upgrade.cost+' · +'+facility.upgrade.bonus+(facility.type==='hatchery'?' egg slots':' scientist slots');
        button.addEventListener('click',()=>run(async()=>{
          if(confirm('Expand '+facility.name+' for £'+facility.upgrade.cost+' and £'+facility.upgrade.upkeep+'/game day additional upkeep?'))
            await sendCommand({type:'upgradeCommercialFacility',objectId:facility.id});
        }));
        li.append(button);
      }
      list.append(li);
    }
    if(!v.facilities.length){const li=document.createElement('li');li.textContent='No industrial premises.';list.append(li);}
    const capabilities=$('industry-services');
    capabilities.textContent=[v.capacity?'Amber freight':null,v.canCarryEgg?'Egg freight':null,v.canCarryDinosaur?'Dinosaur freight':null,
      v.counts.labs.online?(v.facilities.some(f=>f.type==='research_lab'&&f.online&&f.commercial)?'Commercial genetics':'Genetics'):null,v.counts.hatcheries.online?(v.facilities.some(f=>f.type==='hatchery'&&f.online&&f.commercial)?'Commercial breeding':'Breeding'):null,v.counts.coldStores.online?'Amber storage':null].filter(Boolean).join(' · ')||'No operational services';
    const directory=$('industry-directory');directory.replaceChildren();
    for(const business of snapshot.industryDirectory||[]){
      const li=document.createElement('li'),name=document.createElement('strong'),detail=document.createElement('span');
      name.textContent=business.name;detail.textContent=business.services.join(' · ')||'No services advertised';li.append(name,detail);directory.append(li);
    }
    if(!directory.children.length){const li=document.createElement('li');li.textContent='No other businesses advertising.';directory.append(li);}
  }
  $('buy-freight-vehicle').addEventListener('click',()=>run(async()=>{
    if(!latest)return;
    await sendCommand({type:'buyFreightVehicle'});
  }));
  $('advertise-industry').addEventListener('change',()=>run(async()=>{
    if(!latest)return;
    try{await sendCommand({type:'advertiseIndustry',enabled:$('advertise-industry').checked});}
    finally{if(latest)$('advertise-industry').checked=latest.advertise;}
  }));
  return {update};
}
