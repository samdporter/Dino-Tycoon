// Validate inputs before calling the server-only consortium RPC.
const {LobbyError}=require('./lobby.cjs');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function terms(input) {
  const type=input.type;
  const invalid=()=>{throw new LobbyError(400,'Invalid consortium action');};
  if(type==='create') {
    if(typeof input.name!=='string'||!input.name.trim()||input.name.trim().length>60) invalid();
    return {type,name:input.name.trim()};
  }
  if(!['invite','join','decline','leave','publish','import','contribute','grant','proposeGrant','proposeLeader','vote','proposeExpedition','voteExpedition','launchExpedition','cancelExpedition','claimExpeditionSample'].includes(type)||
      typeof input.groupId!=='string'||!uuid.test(input.groupId)) invalid();
  const result={type,groupId:input.groupId};
  if(['invite','grant','proposeGrant','proposeLeader'].includes(type)) {
    if(typeof input.target!=='string'||!uuid.test(input.target)) invalid();
    result.target=input.target;
  }
  if(['contribute','grant','proposeGrant'].includes(type)) {
    if(!Number.isSafeInteger(input.amount)||input.amount<1||input.amount>1000000) invalid();
    result.amount=input.amount;
  }
  if(type==='publish'||type==='import') {
    if(typeof input.species!=='string'||!input.species||input.species.length>100) invalid();
    result.species=input.species;
  }
  if(type==='vote') {
    if(typeof input.proposalId!=='string'||!uuid.test(input.proposalId)||typeof input.approve!=='boolean') invalid();
    result.proposalId=input.proposalId;result.approve=input.approve;
  }
  if(type==='proposeExpedition') {
    if(typeof input.site!=='string'||!input.site||input.site.length>100) invalid();
    result.site=input.site;
  }
  if(['voteExpedition','launchExpedition','cancelExpedition','claimExpeditionSample'].includes(type)) {
    if(typeof input.projectId!=='string'||!uuid.test(input.projectId)) invalid();
    result.projectId=input.projectId;
  }
  if(type==='voteExpedition') {
    if(typeof input.approve!=='boolean') invalid();
    result.approve=input.approve;
  }
  if(type==='claimExpeditionSample') {
    if(!Number.isSafeInteger(input.sampleId)||input.sampleId<1) invalid();
    result.sampleId=input.sampleId;
  }
  return result;
}
function stageImport({world,actor,action,view,makePark}) {
  const group=view.organisations.find(g=>g.id===action.groupId);
  const genome=group?.genomes.find(g=>g.species===action.species);
  if(!genome) throw new LobbyError(409,'Shared genome unavailable');
  const park=makePark({save:world.parks.get(actor).engine.checkpoint()});
  const q=JSON.parse(park.checkpoint()).s.research.genomes[action.species];
  if(!park.contractSpecies(action.species)||q>=genome.quality) throw new LobbyError(409,'No genome improvement available');
  const result=park.deliverGenome(action.species,genome.quality);
  if(!result.ok) throw new LobbyError(409,result.msg);
  return Object.fromEntries([...world.parks].map(([id,p])=>[id,JSON.parse((id===actor?park:p.engine).checkpoint())]));
}
module.exports={terms,stageImport};
