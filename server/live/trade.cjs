const { createPark } = require('./park.cjs');

// The caller must verify membership, seller consent and the accepted offer.
// This function stages a transaction without mutating the active world.
// Publish the returned parks only after one atomic database commit succeeds.
function stageDinosaurSale({ seller, buyer, offer, destination, makePark = createPark }) {
  if (!seller || !buyer || seller === buyer || !offer || !destination ||
      !Number.isSafeInteger(offer.animalId) || offer.animalId <= 0 ||
      !Number.isSafeInteger(offer.price) || offer.price < 1 || offer.price > 1000000 ||
      !Number.isInteger(destination.i) || !Number.isInteger(destination.j)) {
    return { ok: false, msg: 'Invalid sale' };
  }
  const stagedSeller = makePark({ save: seller.checkpoint() });
  const stagedBuyer = makePark({ save: buyer.checkpoint() });
  const released = stagedSeller.releaseForSale(offer.animalId, offer.price);
  if (!released.ok) return released;
  const received = stagedBuyer.receivePurchase(released.animal, destination.i, destination.j, offer.price);
  if (!received.ok) return received;
  return {
    ok: true, seller: stagedSeller, buyer: stagedBuyer,
    receipt: { species: released.animal.species, price: offer.price,
      previousAnimalId: offer.animalId, newAnimalId: received.id }
  };
}
function stageAmberSale({ seller, buyer, offer, makePark = createPark }) {
  if (!seller || !buyer || seller === buyer || !offer ||
      !Number.isSafeInteger(offer.sampleId) || offer.sampleId < 1 ||
      !Number.isSafeInteger(offer.price) || offer.price < 1 || offer.price > 1000000) {
    return { ok: false, msg: 'Invalid amber sale' };
  }
  const stagedSeller = makePark({ save: seller.checkpoint() });
  const stagedBuyer = makePark({ save: buyer.checkpoint() });
  const released = stagedSeller.releaseAmber(offer.sampleId, offer.price);
  if (!released.ok) return released;
  const sample = released.sample;
  if (offer.metadata && ['site','grade','day','degraded'].some(k => sample[k] !== offer.metadata[k])) {
    return { ok: false, msg: 'Sample has changed; the seller must relist it' };
  }
  const received = stagedBuyer.receiveAmber(sample, offer.price);
  if (!received.ok) return received;
  return { ok: true, seller: stagedSeller, buyer: stagedBuyer,
    receipt: { kind: 'amber', sample, price: offer.price,
      previousSampleId: offer.sampleId, newSampleId: received.id } };
}
function stageGenomeSale({ seller, buyer, offer, makePark = createPark }) {
  if (!seller || !buyer || seller === buyer || !offer ||
      typeof offer.species !== 'string' || !Number.isFinite(offer.quality) ||
      offer.quality < 50 || offer.quality > 100 ||
      !Number.isSafeInteger(offer.price) || offer.price < 1 || offer.price > 1000000) {
    return { ok: false, msg: 'Invalid genome sale' };
  }
  const stagedSeller = makePark({ save: seller.checkpoint() });
  const stagedBuyer = makePark({ save: buyer.checkpoint() });
  const released = stagedSeller.licenseGenome(offer.species, offer.quality, offer.price);
  if (!released.ok) return released;
  const received = stagedBuyer.receiveGenome(offer.species, offer.quality, offer.price);
  if (!received.ok) return received;
  return { ok: true, seller: stagedSeller, buyer: stagedBuyer,
    receipt: { kind: 'genome', species: offer.species, quality: received.quality, price: offer.price } };
}
function stageEggSale({seller,buyer,offer,destination,makePark=createPark}) {
  if (!seller || !buyer || seller === buyer || !offer || !destination ||
      !Number.isSafeInteger(offer.eggId) || offer.eggId < 1 ||
      !Number.isSafeInteger(offer.price) || offer.price < 1 || offer.price > 1000000)
    return {ok:false,msg:'Invalid egg sale'};
  const stagedSeller=makePark({save:seller.checkpoint()});
  const stagedBuyer=makePark({save:buyer.checkpoint()});
  const released=stagedSeller.releaseEgg(offer.eggId,offer.price);
  if (!released.ok) return released;
  const egg=released.egg;
  const metadata={species:egg.species,lineageId:egg.lineageId,genomeQ:egg.genomeQ,traits:egg.traits,chance:egg.chance};
  if (!offer.metadata || Object.keys(metadata).some(k=>JSON.stringify(metadata[k])!==JSON.stringify(offer.metadata[k])))
    return {ok:false,msg:'Egg genetics changed; the seller must relist it'};
  const received=stagedBuyer.receiveEgg(egg,destination.i,destination.j,offer.price);
  if (!received.ok) return received;
  return {ok:true,seller:stagedSeller,buyer:stagedBuyer,
    receipt:{kind:'egg',egg:metadata,price:offer.price,newEggId:received.id}};
}
function stageStudSale({seller,buyer,offer,femaleId,makePark=createPark}) {
  if (!seller || !buyer || seller===buyer || !offer ||
      !Number.isSafeInteger(offer.animalId) || offer.animalId<1 ||
      !Number.isSafeInteger(femaleId) || femaleId<1 ||
      !Number.isSafeInteger(offer.price) || offer.price<1 || offer.price>1000000)
    return {ok:false,msg:'Invalid breeding service'};
  const stagedSeller=makePark({save:seller.checkpoint()}),stagedBuyer=makePark({save:buyer.checkpoint()});
  const released=stagedSeller.releaseStud(offer.animalId,offer.price);
  if (!released.ok) return released;
  const sire=released.sire;
  if (!offer.metadata || ['species','lineageId','genomeQ','name'].some(k=>sire[k]!==offer.metadata[k]))
    return {ok:false,msg:'Breeding service changed; the seller must relist it'};
  const received=stagedBuyer.receiveStud(sire,femaleId,offer.price);
  if (!received.ok) return received;
  return {ok:true,seller:stagedSeller,buyer:stagedBuyer,
    receipt:{kind:'stud',sire,femaleId:received.femaleId,price:offer.price}};
}
module.exports = { stageDinosaurSale, stageAmberSale, stageGenomeSale, stageEggSale, stageStudSale };
