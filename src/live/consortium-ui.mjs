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
  function act(action, event) {
    const world=getWorld();
    if(!world) return;
    run(async()=>{
      const result=await api.consortiumCommand(world,action);
      applySnapshot(result);
      status('Consortium updated.');
      await refresh();
    }, event);
  }
  function button(label,action,warning) {
    const b=text('button',label); b.type='button';
    b.addEventListener('click',event=>{if(!warning||confirm(warning)) act(action, event);});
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
    f.addEventListener('submit',e=>{e.preventDefault();onSubmit(e);});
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
    const ledgerOpen = root.querySelector('details[data-treasury-ledger]')?.open || false;
    root.replaceChildren();
    if(!data) {root.append(text('p','Refresh to view your organisation and invitations.'));return;}
    const group=data.organisations[0];
    if(!group) {
      const label=text('label','Organisation name');
      const name=document.createElement('input'); name.required=true; name.maxLength=60;
      label.append(name);
      form(root,'Found consortium',[label],(event)=>act({type:'create',name:name.value}, event));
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
    root.append(text('h4',group.name),text('p','Leader: '+group.founder+' · Treasury: '+money(group.treasury)),
      text('p','Members: '+group.members.map(m=>m.name).join(', ')));
    const amount=amountField();
    form(root,'Contribute to treasury',[amount.field],(event)=>{
      if(confirm('Contributions are not refundable. Grants require majority approval in multi-member groups. Contribute '+money(amount.input.value)+'?'))
        act({type:'contribute',groupId:g,amount:Number(amount.input.value)}, event);
    });
    if(group.isFounder) {
      if(data.availableMembers.length) {
        const target=select('Invite park',data.availableMembers);
        form(root,'Send invitation',[target.field],(event)=>act({type:'invite',groupId:g,target:target.input.value}, event));
      }
    } else root.append(button('Leave consortium',{type:'leave',groupId:g},'Leave this consortium? Contributions and published genomes remain with the organisation.'));
    const solo=group.members.length===1;
    const target=select('Grant recipient',group.members), value=amountField();
    form(root,solo?'Authorise grant':'Propose grant',[target.field,value.field],(event)=>{
      if(confirm((solo?'Allocate ':'Propose allocating ')+money(value.input.value)+' from the treasury?'))
        act({type:solo?'grant':'proposeGrant',groupId:g,target:target.input.value,amount:Number(value.input.value)}, event);
    });
    if(!solo) {
      const candidates=group.members.filter(m=>m.id!==group.leaderId);
      if(candidates.length) {
        const candidate=select('Leadership candidate',candidates);
        form(root,'Propose leader',[candidate.field],(event)=>act({type:'proposeLeader',groupId:g,target:candidate.input.value}, event));
      }
      root.append(text('h4','Member votes'),text('p','A strict majority of all members must approve. Votes expire after 24 real-world hours.'));
      for(const proposal of group.proposals||[]) {
        const row=document.createElement('div');
        row.append(text('p',(proposal.kind==='grant'?'Grant '+money(proposal.amount)+' to ':'Elect leader: ')+proposal.target+
          ' · '+proposal.status+' · '+proposal.yes+' for / '+proposal.no+' against · '+(Math.floor(proposal.electorate/2)+1)+' approvals needed'));
        if(proposal.status==='open'&&proposal.myVote==null) {
          row.append(button('Vote for',{type:'vote',groupId:g,proposalId:proposal.id,approve:true}),
            button('Vote against',{type:'vote',groupId:g,proposalId:proposal.id,approve:false}));
        }
        root.append(row);
      }
    }
    root.append(text('h4','Joint expeditions'),
      text('p','Use the treasury to fund a dig team. A majority must approve; the operator then launches the expedition. Returned amber belongs to the consortium.'));
    const projects=(data.expeditions||[]).filter(e=>e.groupId===g);
    const pending=projects.some(e=>e.status==='active'||(['voting','approved'].includes(e.status)&&Date.parse(e.deadlineAt)>Date.now()));
    const quotes=(data.expeditionQuotes||[]).filter(q=>q.canStart&&q.cost<=group.treasury);
    if(!pending&&quotes.length) {
      const site=select('Joint dig site',quotes.map(q=>({id:q.id,name:q.name+' · '+money(q.cost)+' · '+q.minDays+'–'+q.maxDays+' game days'})));
      form(root,'Propose expedition',[site.field],(event)=>act({type:'proposeExpedition',groupId:g,site:site.input.value}, event));
    } else if(!pending) root.append(text('p','No available joint expeditions within the current treasury budget.'));
    for(const project of projects) {
      const row=document.createElement('div'), action={groupId:g,projectId:project.id};
      const expired=['voting','approved'].includes(project.status)&&Date.parse(project.deadlineAt)<=Date.now();
      const siteName=(snapshot?.research?.sites||[]).find(s=>s.id===project.site)?.name||project.site;
      row.append(text('p',siteName+' · '+project.operator+' · '+(expired?'expired':project.status)+' · '+money(project.cost??project.budget)));
      if(!expired&&project.status==='voting') {
        row.append(text('p',project.yes+' for / '+project.no+' against · '+(Math.floor(project.electorate/2)+1)+' approvals needed'));
        if(project.myVote==null) row.append(button('Approve expedition',{...action,type:'voteExpedition',approve:true}),
          button('Reject expedition',{...action,type:'voteExpedition',approve:false}));
      }
      if(!expired&&project.status==='approved'&&project.mine)
        row.append(button('Launch expedition',{...action,type:'launchExpedition'},'Spend up to '+money(project.budget)+' from the consortium treasury to launch this dig?'));
      if(!expired&&project.mine&&['voting','approved'].includes(project.status))
        row.append(button('Cancel expedition',{...action,type:'cancelExpedition'}));
      if(project.status==='active') {
        if(project.hoursRemaining!=null) row.append(text('p',Math.ceil(project.hoursRemaining)+' game hours remaining'));
        else row.append(text('p','Returned amber · '+project.claimed+' samples claimed'));
        for(const sample of project.samples||[]) {
          row.append(text('p','Amber grade '+sample.grade+' · acquired day '+sample.day),
            button('Claim sample '+sample.id,{...action,type:'claimExpeditionSample',sampleId:sample.id},'Transfer this sample to your own laboratory?'));
        }
      }
      if(project.status==='complete')row.append(text('p',project.claimed+' samples distributed.'));
      root.append(row);
    }
    root.append(text('h4','Shared genome library'));
    const own=snapshot?.ownPark?.s?.research?.genomes||{};
    const names=Object.fromEntries((snapshot?.catalog?.animals||[]).map(a=>[a.id,a.name]));
    const share=Object.entries(own).filter(([species,q])=>names[species]&&q>=50&&q>(group.genomes.find(v=>v.species===species)?.quality||0))
      .map(([id,q])=>({id,name:names[id]+' · '+q+'%'}));
    if(share.length) {
      const species=select('Genome to publish',share);
      form(root,'Publish genome',[species.field],(event)=>{
        if(confirm('Share this genome permanently with the consortium?'))
          act({type:'publish',groupId:g,species:species.input.value}, event);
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
    history.dataset.treasuryLedger = '';
    history.open = ledgerOpen;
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
  $('refresh-consortium').addEventListener('click',event=>run(refresh, event));
  return {update(value) {
    snapshot=value;
    if(!value) {data=null;render();}
    // Don't recreate a form on every simulation poll.
  },refresh};
}
