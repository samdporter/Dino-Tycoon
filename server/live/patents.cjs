// Patent registrations and licence purchases use trusted state, never client traits.
const {LobbyError}=require('./lobby.cjs');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId=s=>typeof s==='string'&&s.length>0&&s.length<=100;
function terms(input) {
  const invalid=()=>{throw new LobbyError(400,'Invalid patent action');};
  if(!['register','buy','price','terms'].includes(input.type)||!Number.isSafeInteger(input.price)||input.price<1||input.price>1000000) invalid();
  const extra={};
  if(input.royalty!==undefined) {
    if(!Number.isSafeInteger(input.royalty)||input.royalty<0||input.royalty>100000) invalid();
    extra.royalty=input.royalty;
  }
  if(input.exclusive!==undefined) {
    if(typeof input.exclusive!=='boolean') invalid();
    extra.exclusive=input.exclusive;
  }
  if(input.type==='register') {
    if(!validId(input.species)||!validId(input.trait)) invalid();
    return {type:input.type,species:input.species,trait:input.trait,price:input.price,...extra};
  }
  if(typeof input.patentId!=='string'||!uuid.test(input.patentId)) invalid();
  return {type:input.type,patentId:input.patentId,price:input.price,...extra};
}
function checkSplice(action,patents) {
  if(action.type==='researchSplice'&&patents.some(p=>p.species===action.species&&p.trait===action.trait&&!p.mine&&!p.licensed))
    throw new LobbyError(409,'This trait is patented. Purchase a licence instead.');
}
function stageLicence({world,actor,action,patent,makePark}) {
  if(!patent||patent.owner_id===actor||!world.parks.has(patent.owner_id)||patent.price!==action.price||(patent.royalty||0)!==(action.royalty||0)||!!patent.exclusive!==!!action.exclusive)
    throw new LobbyError(409,'Licence unavailable or price changed');
  const seller=makePark({save:world.parks.get(patent.owner_id).engine.checkpoint()});
  const buyer=makePark({save:world.parks.get(actor).engine.checkpoint()});
  if(!seller.patentTrait(patent.species,patent.trait)) throw new LobbyError(409,'Trait unavailable');
  const acquired=buyer.receiveTrait(patent.species,patent.trait,patent.price);
  if(!acquired.ok) throw new LobbyError(409,acquired.msg);
  const credited=seller.creditEscrow(patent.price);
  if(!credited.ok) throw new LobbyError(409,credited.msg);
  return Object.fromEntries([...world.parks].map(([id,p])=>[id,JSON.parse(
    (id===actor?buyer:id===patent.owner_id?seller:p.engine).checkpoint())]));
}
module.exports={terms,checkSplice,stageLicence};
