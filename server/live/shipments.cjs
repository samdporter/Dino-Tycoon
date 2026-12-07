const {LobbyError}=require('./lobby.cjs');
const {freightQuote}=require('./geography.cjs');
const {createPark}=require('./park.cjs');
const physical=new Set(['amber','egg','dinosaur','commodity']);
const deliveryMinutes=km=>2+Math.ceil(km/100);
function quote(world,seller,buyer,kind) {
  const q=freightQuote(world,seller,buyer,kind);
  return q?{...q,deliveryMinutes:deliveryMinutes(q.km)}:null;
}
function stageDispatch({seller,buyer,offer,freight,makePark=createPark}) {
  const kind=offer.asset_kind;
  if(!physical.has(kind)||!Number.isSafeInteger(offer.price)||offer.price<1||offer.price>1000000||
     !Number.isSafeInteger(freight.fee)||freight.fee<1)throw new LobbyError(400,'Invalid shipment');
  const a=makePark({save:seller.checkpoint()}),b=makePark({save:buyer.checkpoint()});
  const release=kind==='amber'?a.releaseAmber(offer.animal_id,offer.price):
    kind==='egg'?a.releaseEgg(offer.animal_id,offer.price):a.releaseForSale(offer.animal_id,offer.price);
  if(!release.ok)throw new LobbyError(409,release.msg);
  const cargo=release.sample||release.egg||release.animal;
  const keys=kind==='amber'?['site','grade','day','degraded']:kind==='egg'?['species','lineageId','genomeQ','traits','chance']:[];
  if(keys.some(k=>JSON.stringify(cargo[k])!==JSON.stringify(offer.asset_metadata?.[k])))
    throw new LobbyError(409,'Cargo changed; ask the seller to relist');
  if(kind==='dinosaur'&&cargo.species!==offer.species)throw new LobbyError(409,'Cargo changed');
  for(const cost of [offer.price,freight.fee]) {
    const result=b.reserveEscrow(cost);
    if(!result.ok)throw new LobbyError(409,'Insufficient funds for purchase and freight');
  }
  return {seller:a,buyer:b,cargo};
}
function stageCollection({buyer,shipment,input,makePark=createPark}) {
  if(!physical.has(shipment.kind))throw new LobbyError(400,'Invalid cargo');
  if(shipment.kind!=='amber'&&shipment.kind!=='commodity'&&(!Number.isInteger(input?.i)||!Number.isInteger(input?.j)))
    throw new LobbyError(400,'Select a destination enclosure tile');
  const staged=makePark({save:buyer.checkpoint()});
  const result=staged.receiveShipment(shipment.kind,shipment.cargo,input?.i,input?.j);
  if(!result.ok)throw new LobbyError(409,result.msg);
  return {buyer:staged,newId:result.id,...(result.stock!==undefined?{stock:result.stock}:{})};
}
function shipmentView(row,parks,actor,now) {
  const arrived=Date.parse(row.arrives_at)<=now;
  const name=id=>parks.get(id)?.name||'Former member';
  const from=(row.source_kind==='warehouse_withdrawal'&&row.seller_id===row.buyer_id)
    ?'World Exchange'
    :name(row.seller_id);
  const reward=Number.isSafeInteger(row.carrier_payout)?row.carrier_payout:Math.floor(row.fee/2);
  return {id:row.id,kind:row.kind,from,to:name(row.buyer_id),
    price:row.price,fee:row.fee,km:row.km,arrival:row.arrives_at,
    status:row.collected_at?'collected':arrived?'awaiting collection':'in transit',
    carrier:row.carrier_id?name(row.carrier_id):null,reward,
    carrierSpeedTier:row.carrier_speed_tier||'standard',
    sourceKind:row.source_kind||'sale_offer',sourceId:row.source_id||row.id,
    canCollect:row.buyer_id===actor&&arrived&&!row.collected_at,
    canCarry:!row.carrier_id&&!arrived&&actor!==row.buyer_id&&actor!==row.seller_id,
    canPay:row.carrier_id===actor&&arrived&&!row.carrier_paid_at,
    role:actor===row.buyer_id?'buyer':actor===row.seller_id?'seller':actor===row.carrier_id?'carrier':'available'};
}
module.exports={quote,stageDispatch,stageCollection,shipmentView,deliveryMinutes};
