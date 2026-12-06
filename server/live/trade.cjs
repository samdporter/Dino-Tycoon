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
module.exports = { stageDinosaurSale };
