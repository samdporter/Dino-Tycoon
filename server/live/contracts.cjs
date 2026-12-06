// Escrow is held in the durable contract row, never in a player's inventory.
const { LobbyError } = require('./lobby.cjs');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const integer = (x,min,max) => Number.isSafeInteger(x) && x>=min && x<=max;
const reject = msg => { throw new LobbyError(409,msg); };
function createTerms(input) {
  if (typeof input.species!=='string' || input.species.length>100 ||
      !integer(input.target,50,100) || !integer(input.reward,1,1000000) ||
      !integer(input.minutes,15,240)) throw new LobbyError(400,'Invalid contract terms');
  return {species:input.species,target:input.target,reward:input.reward,minutes:input.minutes};
}
function stageContract({world,actor,input,contract,makePark}) {
  const staged=new Map();
  const park=id=>{
    if(!world.parks.has(id)) reject('Contract member unavailable');
    if(!staged.has(id)) staged.set(id,makePark({save:world.parks.get(id).engine.checkpoint()}));
    return staged.get(id);
  };
  const check=result=>{if(!result.ok) reject(result.msg);};
  const quality=(p,species)=>JSON.parse(p.checkpoint()).s.research.genomes[species];
  if(input.type==='create') {
    const terms=createTerms(input), customer=park(actor);
    if(!customer.contractSpecies(terms.species)) reject('Species unavailable for contracts');
    if(quality(customer,terms.species)>=terms.target) reject('You already have this genome quality');
    check(customer.reserveEscrow(terms.reward));
    return {staged,terms};
  }
  if(!['claim','deliver','refund'].includes(input.type) || typeof input.contractId!=='string' || !uuid.test(input.contractId))
    throw new LobbyError(400,'Invalid contract action');
  if(!contract || !['open','claimed'].includes(contract.status)) reject('Contract unavailable');
  const expired=world.ticks>=contract.deadline_ticks;
  if(input.type==='claim') {
    if(contract.status!=='open'||actor===contract.customer_id||expired) reject('Contract cannot be claimed');
    return {staged};
  }
  if(input.type==='refund') {
    if(!((actor===contract.customer_id&&(contract.status==='open'||expired))||
      (actor===contract.provider_id&&contract.status==='claimed'))) reject('Contract cannot be refunded yet');
    check(park(contract.customer_id).creditEscrow(contract.reward));
    return {staged};
  }
  if(contract.status!=='claimed'||actor!==contract.provider_id||expired) reject('Contract cannot be delivered');
  const provider=park(actor), customer=park(contract.customer_id);
  if(!provider.contractSpecies(contract.species)||quality(provider,contract.species)<contract.target) reject('Required genome quality not reached');
  check(customer.deliverGenome(contract.species,contract.target));
  check(provider.creditEscrow(contract.reward));
  return {staged};
}
module.exports={createTerms,stageContract,uuid};
