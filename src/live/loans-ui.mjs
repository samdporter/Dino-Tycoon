// Player-to-player credit. Quotes are explicit; all settlements are server-side.
export function createLoanPanel({run,getWorld,api,applySnapshot,status}) {
  const $=id=>document.getElementById(id);
  let snapshot=null, records=null;
  const money=n=>'£'+Number(n).toLocaleString('en-GB');
  const text=(tag,value)=>{const e=document.createElement(tag);e.textContent=value;return e;};
  function act(action, event) {
    const world=getWorld();if(!world)return;
    run(async()=>{
      const result=await api.loanCommand(world,action);
      applySnapshot(result);status('Loan updated.');await refresh();
    }, event);
  }
  function button(label,action,warning) {
    const b=text('button',label);b.type='button';
    b.addEventListener('click',event=>{if(!warning||confirm(warning))act(action, event);});
    return b;
  }
  function render() {
    const root=$('loan-list');root.replaceChildren();
    if(!records){root.append(text('p','Refresh to see loan offers and obligations.'));return;}
    if(!records.length)root.append(text('p','No loan offers or obligations.'));
    const commercial=snapshot?.commercial||{};
    for(const l of records) {
      const row=document.createElement('section'),remaining=l.principal+l.interest-l.repaid;
      row.append(text('h4',money(l.principal)+' · '+l.rateBps/100+'% fixed interest'),
        text('p','Lender: '+l.lender+(l.borrower?' · Borrower: '+l.borrower:'')+' · '+l.status),
        text('p','Repayment total: '+money(l.principal+l.interest)+' · Term: '+l.termMinutes+' minutes · Deadline: '+new Date(l.deadlineAt).toLocaleString()));
      if(l.status==='offered') {
        if(l.mine)row.append(button('Cancel loan offer',{type:'cancel',loanId:l.id}));
        else if(!(commercial.debt>0||commercial.loanDebt>0))row.append(button('Accept loan',{
          type:'accept',loanId:l.id,principal:l.principal,rateBps:l.rateBps,termMinutes:l.termMinutes
        },'Borrow '+money(l.principal)+' and repay '+money(l.principal+l.interest)+' within '+l.termMinutes+' real-world minutes?'));
      }
      if(['active','defaulted'].includes(l.status)) {
        row.append(text('p','Outstanding: '+money(remaining)));
        if(l.borrowed) {
          const form=document.createElement('form'),label=text('label','Repayment amount (£ game currency)'),input=document.createElement('input');
          input.type='number';input.min='1';input.max=String(remaining);input.step='1';input.required=true;
          input.value=String(Math.min(remaining,Math.max(1,Math.floor(snapshot?.ownPark?.s?.money||0))));
          label.append(input);form.append(label,text('button','Repay loan'));
          form.addEventListener('submit',e=>{e.preventDefault();act({type:'repay',loanId:l.id,amount:Number(input.value)}, e);});
          row.append(form);
        }
      }
      if(l.defaultedAt)row.append(text('p','Default recorded: '+new Date(l.defaultedAt).toLocaleString()));
      root.append(row);
    }
  }
  async function refresh() {
    const world=getWorld();if(!world)return;
    const next=await api.loans(world);if(getWorld()!==world)return;
    records=next;render();
  }
  $('refresh-loans').addEventListener('click',event=>run(refresh, event));
  $('loan-form').addEventListener('submit',e=>{
    e.preventDefault();const data=new FormData(e.currentTarget);
    const action={type:'offer',principal:Number(data.get('principal')),rateBps:Number(data.get('rate'))*100,termMinutes:Number(data.get('minutes'))};
    if(confirm('Fund this loan offer with '+money(action.principal)+'?'))act(action, e);
  });
  return {update(value){
    snapshot=value;const profile=value?.commercial;
    $('credit-profile').hidden=!profile;
    $('credit-profile').textContent=profile?'Defaulted loan debt: '+money(profile.loanDebt||0)+' · Loan defaults: '+(profile.loanDefaults||0):'';
    if(!value){records=null;render();}
  },refresh};
}
