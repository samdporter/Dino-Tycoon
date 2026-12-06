// A visitor scene is visual data, not another user's simulation save.
(function(){
  'use strict';
  if(new URLSearchParams(location.search).get('visit')!=='1')return;
  const world=document.getElementById('world'),status=document.getElementById('viewer-status');
  const controls=document.getElementById('visitor-controls');
  controls.hidden=false;
  let started=false,failed=false,last=0,template=null,grid=0,graph=new Map(),at=null,entry=null,drag=null;
  const send=type=>{if(parent!==window)parent.postMessage({type},location.origin);};
  function frame(now){
    if(failed)return;
    try{
      Z.World.frame(Math.min(.1,Math.max(.001,(now-last)/1000)));last=now;requestAnimationFrame(frame);
    }catch{failed=true;status.textContent='Visitor rendering failed.';send('visitor-error');}
  }
  function point(t){return [(t%grid+.5)*Z.TILE,(Math.floor(t/grid)+.5)*Z.TILE];}
  function jump(t,first){
    at=t;const [x,z]=point(t);
    if(first)Z.World.setStreetView(true,x,z,Math.PI);
    else Z.World.svJump(x,z);
  }
  function hydrate(scene){
    if(scene.version!==1||!Number.isInteger(scene.gridN)||!Array.isArray(scene.graph?.edges))throw Error('Invalid scene');
    const changed=grid!==scene.gridN;
    grid=scene.gridN;
    if(!template||changed){
      Z.Sim.newGame({seed:1,mapSize:grid});
      template=JSON.parse(Z.Sim.save());
    }
    const snapshot=JSON.parse(JSON.stringify(template)),s=snapshot.s;
    Object.assign(s,scene.layers,{map:scene.map,objects:scene.objects.map(o=>({...o,price:0,uses:0,income:0})),
      animals:scene.animals.map(a=>({...a,name:'Dinosaur',sex:'f',age:a.baby?0:10,genomeQ:100,traits:[],
        health:100,hunger:0,thirst:0,energy:100,happiness:80,state:'idle',enc:0,pregnant:0})),
      staff:[],guests:[],enclosures:[],fights:[],time:.45,speed:1});
    s.research.eggs=[];s.research.jobs=[];s.research.samples=[];
    s.nextId=scene.objects.length+scene.animals.length+1;
    if(!Z.Sim.load(JSON.stringify(snapshot)))throw Error('Invalid scene geometry');
    graph=new Map(scene.graph.edges);entry=scene.graph.entry;
    if(!graph.has(entry))throw Error('No public entrance');
    if(!started){
      Z.World.init(world);Z.World.setQuality(1,340,{shadows:false});
      jump(entry,true);started=true;last=performance.now();requestAnimationFrame(frame);
    }else if(changed||!graph.has(at))jump(entry,true);
    else jump(at,false);
    status.textContent='';
  }
  function step(direction){
    if(!started||failed)return;
    const yaw=Z.World.svInfo().yaw, angle=yaw+direction*Math.PI/2;
    // Head-relative cardinal steps; all edges were checked by the server.
    const x=Math.sin(angle),z=Math.cos(angle);
    const [bit,delta]=Math.abs(x)>Math.abs(z)?(x>0?[2,1]:[8,-1]):(z>0?[4,grid]:[1,-grid]);
    if((graph.get(at)&bit)&&graph.has(at+delta)){
      jump(at+delta,false);status.textContent='';
    }else status.textContent='Public path ends here.';
  }
  window.addEventListener('message',event=>{
    if(event.origin!==location.origin||event.source!==parent||event.data?.type!=='visitor-scene'||failed)return;
    try{hydrate(event.data.scene);}catch{failed=true;status.textContent='Unable to display visitor scene.';send('visitor-error');}
  });
  window.addEventListener('resize',()=>{if(started)Z.World.resize();});
  window.addEventListener('keydown',event=>{
    if(!started||event.ctrlKey||event.metaKey||event.altKey)return;
    const key=event.key.toLowerCase(),moves={w:0,a:-1,s:2,d:1};
    if(Object.prototype.hasOwnProperty.call(moves,key)){event.preventDefault();step(moves[key]);}
    else if(key==='arrowleft'||key==='arrowright'){event.preventDefault();Z.World.svLook(key==='arrowleft'?.18:-.18,0);}
  });
  world.addEventListener('pointerdown',event=>{
    if(!started||event.button!==0)return;
    drag={id:event.pointerId,x:event.clientX,y:event.clientY};world.setPointerCapture(event.pointerId);
  });
  world.addEventListener('pointermove',event=>{
    if(!drag||drag.id!==event.pointerId)return;
    Z.World.svLook(-(event.clientX-drag.x)*.005,-(event.clientY-drag.y)*.005);
    drag.x=event.clientX;drag.y=event.clientY;
  });
  for(const type of ['pointerup','pointercancel'])world.addEventListener(type,()=>{drag=null;});
  for(const button of controls.querySelectorAll('[data-step]'))button.addEventListener('click',()=>step(Number(button.dataset.step)));
  document.getElementById('visitor-return').addEventListener('click',()=>{if(started)jump(entry,true);});
  send('visitor-ready');
})();
