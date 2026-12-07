import { focusPanel } from './hq-tabs.mjs';

export function createVisitPanel({run,getWorld,getTile,api,sendCommand,status}) {
  const $=id=>document.getElementById(id);
  const frame=$('visit-view'),section=$('visit-screen'),owner=$('park');
  let target=null,latest=null,ready=false,settings=null;
  function send(){
    if(ready&&latest)frame.contentWindow.postMessage({type:'visitor-scene',scene:latest.scene},location.origin);
  }
  function close(){
    target=latest=null;ready=false;section.hidden=true;frame.removeAttribute('src');
    if(getWorld())owner.hidden=false;
  }
  function update(snapshot){
    settings=snapshot?.visitSettings||null;
    $('visit-settings').hidden=!settings;
    if(settings){
      $('visit-access').checked=settings.enabled;
      $('visit-restriction-count').textContent=settings.restricted.length+' restricted tiles';
    }
  }
  async function refreshDirectory(){
    const rows=await api.visits(getWorld()),list=$('visit-list');
    list.replaceChildren();
    for(const row of rows){
      const li=document.createElement('li'),name=document.createElement('span');
      name.textContent=row.name+' · '+(row.enabled?'Accepting visitors':'Private');
      li.append(name);
      const actions=document.createElement('div');
      actions.className='actions';
      if(row.enabled){
        const button=document.createElement('button');button.type='button';button.textContent='Visit '+row.name;
        button.addEventListener('click',event=>run(async()=>{
          const next=await api.visit(getWorld(),row.id);
          target=row.id;latest=next;ready=false;
          $('visit-title').textContent=next.parkName;
          owner.hidden=true;section.hidden=false;frame.src='live-park.html?visit=1';
          status('Visiting '+next.parkName+'.');
        }, event));
        actions.append(button);
      }
      const covertBtn=document.createElement('button');
      covertBtn.type='button';
      covertBtn.className='secondary covert-shortcut-btn';
      covertBtn.textContent='Covert Ops';
      covertBtn.addEventListener('click',()=>{
        focusPanel('espionage-panel');
      });
      actions.append(covertBtn);
      li.append(actions);
      list.append(li);
    }
    if(!rows.length){const li=document.createElement('li');li.textContent='No other parks in this world.';list.append(li);}
  }
  async function refreshVisit(){
    if(!target)return;
    try{
      latest=await api.visit(getWorld(),target);send();
    }catch(error){close();throw error;}
  }
  window.addEventListener('message',event=>{
    if(!target||event.origin!==location.origin||event.source!==frame.contentWindow)return;
    if(event.data?.type==='visitor-ready'){ready=true;send();}
    if(event.data?.type==='visitor-error'){close();status('Unable to render visitor scene.',true);}
  });
  $('refresh-visits').addEventListener('click',event=>run(refreshDirectory, event));
  $('leave-visit').addEventListener('click',event=>run(async()=>{close();status('Returned to your park.');}, event));
  $('visit-access').addEventListener('change',event=>run(async()=>{
    try{await sendCommand({type:'setVisitAccess',enabled:$('visit-access').checked});}
    finally{if(settings)$('visit-access').checked=settings.enabled;}
  }, event));
  for(const [id,restricted] of [['restrict-visit-tile',true],['allow-visit-tile',false]]){
    $(id).addEventListener('click',event=>run(async()=>{
      const tile=getTile();
      if(!tile){status('Select a tile in your own park first.',true);return;}
      await sendCommand({type:'setVisitRestriction',i:tile.i,j:tile.j,restricted});
    }, event));
  }
  return {update,refreshDirectory,refreshVisit,isVisiting:()=>!!target,clear:()=>{close();update(null);$('visit-list').replaceChildren();}};
}
