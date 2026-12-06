// Private research organisations. Refresh deliberately; no background requests.
export function createConsortiumPanel({run,getWorld,api,applySnapshot,status}) {
  const $=id=>document.getElementById(id);
  let snapshot=null, data=null;
  const money=n=>'£'+Number(n).toLocaleString('en-GB');
  function text(tag,value) {
    const node=document.createElement(tag);
    node.textContent=value;
    return node;
  }
  function act(action) {
    const world=getWorld();
    if(!world) return;
    run(async()=>{
      const result=await api.consortiumCommand(world,action);
      applySnapshot(result);
      status('Consortium updated.');
      await refresh();
    });
  }
  function button(label,action,warning) {
    const b=text('button',label); b.type='button';
    b.addEventListener('click',()=>{if(!warning||confirm(warning)) act(action);});
    return b;
  }
  function select(label,items) {
    const field=text('label',label);
    const input=document.createElement('select'); input.required=true;
    for(const item of items) input.add(new Option(item.name,item.id));
    field.append(input);
    return {field,input};
  }
  function form(root,label,fields,onSubmit) {
    const f=document.createElement('form');
    for(const field of fields) f.append(field);
    const submit=text('button',label); submit.type='submit';
    f.append(submit);
    f.addEventListener('submit',e=>{e.preventDefault();onSubmit();});
    root.append(f);
  }
  function amountField() {
    const label=text('label','Amount (£ game currency)');
    const input=document.createElement('input');
    input.type='number'; input.min='1'; input.max='1000000'; input.step='1'; input.required=true;
    label.append(input);
    return {field:label,input};
  }
  function render() {
    const root=$('consortium-content');
    root.replaceChildren();
    if(!data) {root.append(text('p','Refresh to view your organisation and invitations.'));return;}
    const group=data.organisations[0];
    if(!group) {
      const label=text('label','Organisation name');
      const name=document.createElement('input'); name.required=true; name.maxLength=60;
      label.append(name);
      form(root,'Found consortium',[label],()=>act({type:'create',name:name.value}));
      for(const invite of data.invitations) {
        const row=document.createElement('div');
        row.append(text('p','Invitation: '+invite.name+' · Founder: '+invite.founder),
          button('Accept invitation',{type:'join',groupId:invite.id}),
          button('Decline invitation',{type:'decline',groupId:invite.id}));
        root.append(row);
      }
      return;
    }
    const g=group.id;
    root.append(text('h4',group.name),text('p','Founder: '+group.founder+' · Treasury: '+money(group.treasury)),
      text('p','Members: '+group.members.map(m=>m.name).join(', ')));
    const amount=amountField();
    form(root,'Contribute to treasury',[amount.field],()=>{
      if(confirm('Contributions are not refundable. The founder controls grants. Contribute '+money(amount.input.value)+'?'))
        act({type:'contribute',groupId:g,amount:Number(amount.input.value)});
    });
    if(group.isFounder) {
      if(data.availableMembers.length) {
        const target=select('Invite park',data.availableMembers);
        form(root,'Send invitation',[target.field],()=>act({type:'invite',groupId:g,target:target.input.value}));
      }
      const target=select('Grant recipient',group.members), value=amountField();
      form(root,'Authorise grant',[target.field,value.field],()=>{
        if(confirm('Allocate '+money(value.input.value)+' from the treasury?'))
          act({type:'grant',groupId:g,target:target.input.value,amount:Number(value.input.value)});
      });
    } else root.append(button('Leave consortium',{type:'leave',groupId:g},'Leave this consortium? Contributions and published genomes remain with the organisation.'));
    root.append(text('h4','Shared genome library'));
    const own=snapshot?.ownPark?.s?.research?.genomes||{};
    const names=Object.fromEntries((snapshot?.catalog?.animals||[]).map(a=>[a.id,a.name]));
    const share=Object.entries(own).filter(([species,q])=>names[species]&&q>=50&&q>(group.genomes.find(v=>v.species===species)?.quality||0))
      .map(([id,q])=>({id,name:names[id]+' · '+q+'%'}));
    if(share.length) {
      const species=select('Genome to publish',share);
      form(root,'Publish genome',[species.field],()=>{
        if(confirm('Share this genome permanently with the consortium?'))
          act({type:'publish',groupId:g,species:species.input.value});
      });
    }
    if(!group.genomes.length) root.append(text('p','No shared genomes yet.'));
    for(const genome of group.genomes) {
      const row=document.createElement('div');
      row.append(text('p',(names[genome.species]||genome.species)+' · '+genome.quality+'% · '+genome.contributor));
      if(Number.isFinite(own[genome.species])&&own[genome.species]<genome.quality)
        row.append(button('Import genome',{type:'import',groupId:g,species:genome.species}));
      root.append(row);
    }
    const history=document.createElement('details');
    history.append(text('summary','Treasury ledger'));
    for(const e of group.ledger) history.append(text('p',e.actor+' · '+e.kind+' · '+money(e.amount)+(e.recipient?' → '+e.recipient:'')));
    root.append(history);
  }
  async function refresh() {
    const world=getWorld();
    if(!world) return;
    const next=await api.consortium(world);
    if(getWorld()!==world) return;
    data=next;render();
  }
  $('refresh-consortium').addEventListener('click',()=>run(refresh));
  return {update(value) {
    snapshot=value;
    if(!value) {data=null;render();}
    // Don't recreate a form on every simulation poll.
  },refresh};
}
