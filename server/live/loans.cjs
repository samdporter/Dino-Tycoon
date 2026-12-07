const {LobbyError}=require('./lobby.cjs');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function loanTerms(input) {
  const invalid=()=>{throw new LobbyError(400,'Invalid loan terms');};
  const type=input.type;
  if(!['offer','accept','cancel','repay'].includes(type))invalid();
  const action={type};
  if(type!=='offer') {
    if(typeof input.loanId!=='string'||!uuid.test(input.loanId))invalid();
    action.loanId=input.loanId;
  }
  if(type==='offer'||type==='accept') {
    if(!int(input.principal,1,1000000)||!int(input.rateBps,0,5000)||!int(input.termMinutes,15,43200))invalid();
    Object.assign(action,{principal:input.principal,rateBps:input.rateBps,termMinutes:input.termMinutes});
  }
  if(type==='repay') {
    if(!int(input.amount,1,1500000))invalid();
    action.amount=input.amount;
  }
  return action;
}
module.exports={loanTerms};
