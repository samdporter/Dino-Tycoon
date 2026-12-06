export function createShipmentPanel({run,getWorld,getTile,api,applySnapshot,status}) {
  const list=document.getElementById('shipment-list'),panel=document.getElementById('shipments-panel');
  async function refresh() {
    const world=getWorld();
    if(!world)return;
    const rows=await api.shipments(world);
    list.replaceChildren();
    if(!rows.length) {
      const li=document.createElement('li');li.textContent='No shipments or available carriage jobs.';list.append(li);
    }
    for(const row of rows) {
      const li=document.createElement('li'),title=document.createElement('strong'),detail=document.createElement('p');
      title.textContent=row.kind+' · '+row.from+' → '+row.to;
      detail.textContent=row.status+' · '+row.km+' km · Arrival '+new Date(row.arrival).toLocaleString()+
        ' · '+(row.carrier||'NPC freight')+' · £'+row.fee+' freight'+(row.role==='carrier'?' · £'+row.reward+' reward':'');
      li.append(title,detail);
      if(row.carriageCost!==undefined){
        const terms=document.createElement('p');terms.textContent='Operating cost £'+row.carriageCost+' · Expected profit £'+row.carriageProfit+(row.carriageBlocked?' · '+row.carriageBlocked:'');li.append(terms);
      }
      const type=row.canCollect?'collect':row.canCarry?'carry':row.canPay?'pay':null;
      if(type) {
        const button=document.createElement('button');button.type='button';
        button.textContent=type==='collect'?'Collect cargo':type==='carry'?'Accept carriage · £'+row.reward:'Claim carriage payment · £'+row.reward;
        button.addEventListener('click',()=>run(async()=>{
          const tile=getTile();
          if(type==='collect'&&row.kind!=='amber'&&!tile){status('Select a destination enclosure tile first.',true);return;}
          const result=await api.shipmentCommand(world,{type,shipmentId:row.id,...(type==='carry'&&row.carriageCost!==undefined?{carriageCost:row.carriageCost}:{}),...(type==='collect'&&tile?{i:tile.i,j:tile.j}:{})});
          applySnapshot(result);
          status(type==='collect'?'Cargo collected.':type==='carry'?'Carriage accepted.':'Carriage payment received.');
          await refresh();
        }));
        li.append(button);
      }
      list.append(li);
    }
  }
  document.getElementById('refresh-shipments').addEventListener('click',()=>run(refresh));
  return {refresh,open:()=>{panel.open=true;return refresh();},clear:()=>{list.replaceChildren();panel.open=false;}};
}
