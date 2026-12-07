// Contract board. All displayed records are scoped by the authenticated server.
export function createContractPanel({run, getWorld, api, applySnapshot, status}) {
  const $=id=>document.getElementById(id);
  let signature='';
  let profile=null;
  function update(snapshot) {
    profile=snapshot?.commercial||null;
    const summary=$('commercial-profile');
    summary.hidden=!profile;
    summary.textContent=profile?'Completed: '+profile.delivered+' · Defaults: '+profile.defaults+' · Compensation owed: £'+profile.debt.toLocaleString('en-GB'):'';
    const select=$('contract-species');
    const items=(snapshot?.catalog?.animals||[]);
    const key=JSON.stringify(items);
    if(key!==signature) {
      signature=key;
      const old=select.value;
      select.replaceChildren();
      for(const item of items) select.add(new Option(item.name,item.id));
      if([...select.options].some(o=>o.value===old)) select.value=old;
    }
    if(!snapshot) {
      $('contract-list').replaceChildren();
      $('contract-form').reset();
    }
  }
  async function refresh() {
    const world=getWorld();
    if(!world) return;
    const contracts=await api.contracts(world);
    if(getWorld()!==world) return;
    const list=$('contract-list');
    list.replaceChildren();
    if(!contracts.length) {
      const li=document.createElement('li');
      li.textContent='No research contracts yet.';
      list.append(li);
    }
    for(const c of contracts) {
      const li=document.createElement('li');
      const heading=document.createElement('strong');
      heading.textContent=c.species+' · '+c.target+'% genome';
      const detail=document.createElement('p');
      detail.textContent=c.customer+' · £'+c.reward.toLocaleString('en-GB')+' · '+c.status+
        (c.status==='open'||c.status==='claimed'?' · '+Math.ceil(c.minutesLeft)+' real minutes left':'')+
        (c.provider?' · Laboratory: '+c.provider:'')+
        (c.deadlineAt?' · Deadline: '+new Date(c.deadlineAt).toLocaleString():'')+
        (c.status==='defaulted'?' · '+(c.defaultReason||'default')+' · Compensation £'+c.penaltyPaid+' / £'+c.penaltyDue:'');
      li.append(heading,detail);
      const action=(label,type)=>{
        const button=document.createElement('button');
        button.type='button';
        button.textContent=label;
        button.addEventListener('click',event=>run(async()=>{
          if(getWorld()!==world) return;
          if(type==='abandon'&&!confirm('Abandon this contract? You will owe the customer 10% compensation, rounded up.')) return;
          const result=await api.contractCommand(world,{type,contractId:c.id});
          applySnapshot(result);
          status('Contract updated.');
          await refresh();
        }, event));
        li.append(button);
      };
      if(c.status==='open'&&!c.mine&&c.minutesLeft>0&&!(profile?.debt>0||profile?.loanDebt>0)) action('Claim contract','claim');
      if(c.status==='claimed'&&c.assigned&&c.minutesLeft>0) action('Deliver genome','deliver');
      if(c.mine&&c.status==='open'&&c.minutesLeft>0) action('Refund escrow','refund');
      if(c.status==='claimed'&&c.assigned&&c.minutesLeft>0) action('Abandon contract','abandon');
      if(c.status==='defaulted'&&c.assigned&&c.penaltyPaid<c.penaltyDue) action('Pay compensation debt','repay');
      list.append(li);
    }
  }
  $('refresh-contracts').addEventListener('click',event=>run(refresh, event));
  $('contract-form').addEventListener('submit',event=>{
    event.preventDefault();
    const world=getWorld();
    if(!world) return;
    const values=new FormData(event.currentTarget);
    const terms={type:'create',species:$('contract-species').value,
      target:Number(values.get('target')),reward:Number(values.get('reward')),minutes:Number(values.get('minutes'))};
    run(async()=>{
      const result=await api.contractCommand(world,terms);
      applySnapshot(result);
      status('Contract funded.');
      await refresh();
    }, event);
  });
  return {update,refresh};
}
