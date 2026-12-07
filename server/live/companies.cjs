const { LobbyError } = require('./lobby.cjs');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const integer = n => Number.isSafeInteger(n) && n >= 1 && n <= 1000000;
function companyTerms(input) {
  const bad = () => { throw new LobbyError(400, 'Invalid company terms'); };
  const type = input?.type;
  if (!['found','profile','issue','dividend','vote','buy','cancel','listShares','buyShares','cancelShares'].includes(type)) bad();
  const action = {type};
  if (type !== 'found') {
    if (typeof input.companyId !== 'string' || !uuid.test(input.companyId)) bad();
    action.companyId = input.companyId;
  }
  if (['found','profile'].includes(type)) {
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 80 ||
        typeof input.description !== 'string' || input.description.length > 500 ||
        typeof input.discloseCash !== 'boolean') bad();
    Object.assign(action,{name:input.name.trim(),description:input.description,discloseCash:input.discloseCash});
  }
  if (['vote','buy','cancel'].includes(type)) {
    if (typeof input.proposalId !== 'string' || !uuid.test(input.proposalId)) bad();
    action.proposalId=input.proposalId;
  }
  if (['buyShares','cancelShares'].includes(type)) {
    if (typeof input.offerId !== 'string' || !uuid.test(input.offerId)) bad();
    action.offerId=input.offerId;
  }
  if (['issue','buy','dividend','listShares','buyShares'].includes(type)) {
    if (!integer(input.price)) bad();
    action.price=input.price;
  }
  if (['issue','buy','listShares','buyShares'].includes(type)) {
    if (!integer(input.quantity) || input.quantity * input.price > 1000000) bad();
    action.quantity=input.quantity;
  }
  if (type==='vote') {
    if (typeof input.yes !== 'boolean') bad();
    action.yes=input.yes;
  }
  return action;
}
module.exports={companyTerms};
