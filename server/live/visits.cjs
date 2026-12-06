// Visitor data is a positive allowlist, never a redacted owner checkpoint.
const {location}=require('./geography.cjs');
const {LobbyError}=require('./lobby.cjs');
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const fields=(o,keys)=>Object.fromEntries(keys.filter(k=>own(o,k)).map(k=>[k,o[k]]));
function settings(state) {
  const n=state.gridN, saved=state.liveVisit;
  const restricted=saved?.gridN===n&&Array.isArray(saved.restricted)
    ? [...new Set(saved.restricted.filter(t=>Number.isInteger(t)&&t>=0&&t<n*n))].sort((a,b)=>a-b):[];
  return {enabled:saved?.enabled===true,gridN:n,restricted};
}
function changeSettings(state,action,inMap) {
  const next=settings(state);
  if(action.type==='setVisitAccess') {
    if(typeof action.enabled!=='boolean')throw Error('Invalid visit permission');
    next.enabled=action.enabled;
  } else if(action.type==='setVisitRestriction') {
    if(!Number.isInteger(action.i)||!Number.isInteger(action.j)||action.i<0||action.j<0||action.i>=next.gridN||action.j>=next.gridN||
       !inMap(action.i,action.j)||typeof action.restricted!=='boolean')throw Error('Invalid restriction');
    const t=action.i+action.j*next.gridN;
    next.restricted=next.restricted.filter(x=>x!==t);
    if(action.restricted)next.restricted.push(t);
    next.restricted.sort((a,b)=>a-b);
  } else throw Error('Invalid visit command');
  state.liveVisit=next;
  return {ok:true};
}
// Conservative public pedestrian graph: no fences, water, occupied tiles,
// steep slopes, enclosures or owner-restricted tiles. Start at the main gate.
function publicPaths(state,n,water,isCliff) {
  const blocked=new Set(settings(state).restricted), m=state.map;
  const allowed=t=>{
    const i=t%n,j=Math.floor(t/n);
    return t>=0&&t<n*n&&i>=m.i0&&i<=m.i1&&j>=m.j0&&j<=m.j1&&
      state.path[t]>0&&!state.tileObj[t]&&!state.tileEnc[t]&&!state.ditch?.[t]&&
      state.terrain[t]!==water&&!blocked.has(t)&&!isCliff(i,j);
  };
  const gates=[Math.floor(n/2)-1+(n-1)*n,Math.floor(n/2)+(n-1)*n];
  const entry=gates.find(allowed);
  if(entry===undefined)return {entry:null,edges:[]};
  const seen=new Set([entry]),queue=[entry],edges=[];
  for(let q=0;q<queue.length;q++){
    const t=queue[q],i=t%n,j=Math.floor(t/n);
    const candidates=[
      [j>0,t-n,state.fenceX[t],1],
      [i<n-1,t+1,state.fenceZ[i+1+j*(n+1)],2],
      [j<n-1,t+n,state.fenceX[t+n],4],
      [i>0,t-1,state.fenceZ[i+j*(n+1)],8]
    ];
    let mask=0;
    for(const [inside,u,fence,bit] of candidates){
      if(!inside||fence||!allowed(u))continue;
      mask|=bit;
      if(!seen.has(u)){seen.add(u);queue.push(u);}
    }
    edges.push([t,mask]);
  }
  return {entry,edges};
}
function scene(z) {
  const s=z.state,n=z.N;
  const graph=publicPaths(s,n,z.DATA.terrain.findIndex(t=>t.id==='water'),z.Sim.isCliff);
  if(graph.entry===null)throw new LobbyError(409,'This park has no accessible entrance.');
  // Object and animal IDs are visitor-local. Never disclose genetics, lineage,
  // finances, research, staff, guests, internal jobs or random-number state.
  const objectIds=new Map();
  const objects=s.objects.map((o,index)=>{
    const id=index+1;objectIds.set(o.id,id);
    return {...fields(o,['kind','type','i','j','rot']),id};
  });
  const species=new Set(z.DATA.animals.filter(a=>!a.hybrid).map(a=>a.id));
  const animals=s.animals.filter(a=>species.has(a.species)).map((a,index)=>({
    ...fields(a,['species','x','z','heading','baby']),id:objects.length+index+1
  }));
  const layers={};
  for(const k of ['terrain','path','fenceX','fenceZ','elev','ditch','rail','coasterRail','coasterElev','coasterSpec'])
    if(s[k])layers[k]=z.packArray(s[k]);
  // Preserve footprint geometry but remap private entity identifiers.
  const footprints=s.tileObj.slice();
  for(let i=0;i<footprints.length;i++)footprints[i]=objectIds.get(footprints[i])||0;
  layers.tileObj=z.packArray(footprints);
  return {version:1,gridN:n,map:fields(s.map,['id','i0','j0','i1','j1','island']),
    layers,objects,animals,graph};
}
function directory(world,actor) {
  return [...world.parks].filter(([id])=>id!==actor).map(([id,p])=>({
    id:location(world.id,id).id,name:p.name,enabled:p.engine.visitSettings?.().enabled===true
  }));
}
function resolveTarget(world,actor,id) {
  if(typeof id!=='string'||! /^[a-f0-9]{32}$/.test(id))throw new LobbyError(400,'Invalid park ID');
  const found=[...world.parks].find(([key])=>key!==actor&&location(world.id,key).id===id);
  if(!found||!found[1].engine.visitSettings?.().enabled)throw new LobbyError(404,'Park is not available for visits.');
  return found[1];
}
module.exports={settings,changeSettings,publicPaths,scene,directory,resolveTarget};
