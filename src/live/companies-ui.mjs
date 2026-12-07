// Company capital and distributions are settled by the authoritative server.
export function createCompanyPanel({run,getWorld,api,applySnapshot,status}) {
  const root=document.getElementById('company-list');
  let records=null;
  const text=(tag,value)=>{const e=document.createElement(tag);e.textContent=value;return e;};
  const money=n=>'£'+Number(n).toLocaleString('en-GB');
  const percent=(shares,total)=>(100*shares/total).toLocaleString('en-GB',{maximumFractionDigits:2})+'%';
  function act(action,warning, event) {
    const world=getWorld();
    if(!world || (warning&&!confirm(warning)))return;
    run(async()=>{
      const response=await api.companyCommand(world,action);
      if(getWorld()!==world)return;
      applySnapshot(response);await refresh();status('Company register updated.');
    }, event);
  }
  function button(label,action,warning) {
    const b=text('button',label);b.type='button';
    b.addEventListener('click',event=>act(action,warning, event));return b;
  }
  function field(form,label,name,type,attrs={}) {
    const l=text('label',label),i=document.createElement(type==='textarea'?'textarea':'input');
    if(type!=='textarea')i.type=type;
    i.name=name;Object.assign(i,attrs);l.append(i);form.append(l);return i;
  }
  function profile(c) {
    const form=document.createElement('form');
    field(form,'Company name','name','text',{required:true,maxLength:80,value:c?.name||''});
    field(form,'Public description / business activity','description','textarea',{maxLength:500,value:c?.description||''});
    field(form,'Disclose last saved cash balance to world members','disclose','checkbox',{checked:!!c?.discloseCash});
    form.append(text('button',c?'Update public profile':'Found company'));
    form.addEventListener('submit',e=>{
      e.preventDefault();const data=new FormData(form);
      act({type:c?'profile':'found',...(c?{companyId:c.id}:{}),name:data.get('name'),description:data.get('description'),discloseCash:data.has('disclose')},
        c?null:'Register your existing park as a company with 1,000 founder shares?', e);
    });return form;
  }
  function proposalForm(c,kind) {
    const form=document.createElement('form');
    if(kind==='issue')field(form,'New shares','quantity','number',{min:1,max:Math.max(1,1000000-c.totalShares),step:1,required:true,value:100});
    field(form,kind==='issue'?'Price per new share (£)':'Dividend per existing share (£)','price','number',{min:1,max:1000000,step:1,required:true,value:1});
    form.append(text('button',kind==='issue'?'Propose share issue':'Propose dividend'));
    form.addEventListener('submit',e=>{
      e.preventDefault();const data=new FormData(form),price=Number(data.get('price')),quantity=kind==='issue'?Number(data.get('quantity')):c.totalShares;
      if(quantity*price>1000000){status('Total transaction cannot exceed £1,000,000.',true);return;}
      act({type:kind,companyId:c.id,price,...(kind==='issue'?{quantity}:{})},
        kind==='issue'?'Issue '+quantity+' new shares for '+money(quantity*price)+'? Your current holdings will be diluted.':'Distribute '+money(quantity*price)+' from existing company cash?', e);
    });return form;
  }
  function saleForm(c) {
    const form=document.createElement('form');
    field(form,'Existing shares to sell','quantity','number',{min:1,max:c.myShares-(c.mine?1:0),step:1,required:true,value:1});
    field(form,'Asking price per existing share (£)','price','number',{min:1,max:1000000,step:1,required:true,value:1});
    form.append(text('button','List existing shares'));
    form.addEventListener('submit',e=>{
      e.preventDefault();const data=new FormData(form),quantity=Number(data.get('quantity')),price=Number(data.get('price'));
      if(quantity*price>1000000){status('Total transaction cannot exceed £1,000,000.',true);return;}
      act({type:'listShares',companyId:c.id,quantity,price},
        'Offer '+quantity+' existing shares for '+money(quantity*price)+'? Proceeds go to your park, not the issuing company.', e);
    });
    return form;
  }
  function render() {
    root.replaceChildren();
    if(!records){root.append(text('p','Refresh to view companies and investment offers.'));return;}
    if(!records.some(c=>c.mine))root.append(text('h4','Register your business'),profile(null));
    if(!records.length)root.append(text('p','No companies registered in this world.'));
    for(const c of records) {
      const section=document.createElement('section');
      section.append(text('h4',c.name),text('p','Operator: '+c.operator),text('p',c.description||'No public description.'),
        text('p','Issued shares: '+c.totalShares+' · Your holding: '+c.myShares+' ('+percent(c.myShares,c.totalShares)+')'));
      if(c.cash!==null&&c.cash!==undefined)section.append(text('p','Last saved cash: '+money(c.cash)));
      const owners=document.createElement('ul');
      for(const h of c.holders)owners.append(text('li',h.holder+': '+h.shares+' ('+percent(h.shares,c.totalShares)+')'));
      section.append(text('h5','Share register'),owners);
      const pending=c.proposals.some(p=>['voting','offered'].includes(p.status)&&Date.parse(p.deadline_at)>Date.now());
      if(c.mine) {
        section.append(profile(c));
        if(!pending)section.append(proposalForm(c,'issue'),proposalForm(c,'dividend'));
      }
      for(const p of c.proposals) {
        const row=document.createElement('div');
        const active=Date.parse(p.deadline_at)>Date.now(),action={companyId:c.id,proposalId:p.id};
        const title=p.kind==='issue'?'Issue '+p.quantity+' shares at '+money(p.price)+' each':'Dividend '+money(p.price)+' per share';
        row.append(text('p',title+' · '+money(p.quantity*p.price)+' total · '+(!active&&['voting','offered'].includes(p.status)?'expired':p.status)));
        if(active&&['voting','offered'].includes(p.status)) {
          row.append(text('p','Deadline: '+new Date(p.deadline_at).toLocaleString()));
          if(p.status==='voting'&&c.myShares>0&&p.voted==null){
            row.append(button('Vote in favour',{...action,type:'vote',yes:true},'Cast your final vote in favour?'),
              button('Vote against',{...action,type:'vote',yes:false},'Cast your final vote against?'));
          }
          if(p.status==='offered'&&!c.mine)row.append(button('Buy share issue',{...action,type:'buy',quantity:p.quantity,price:p.price},
            'Invest '+money(p.quantity*p.price)+' for '+p.quantity+' shares ('+percent(c.myShares+p.quantity,c.totalShares+p.quantity)+' holding after issue)?'));
          if(c.mine)row.append(button('Cancel proposal',{...action,type:'cancel'},'Cancel this proposal or offer?'));
        }
        section.append(row);
      }
      const offers=c.secondaryOffers||[];
      section.append(text('h5','Existing shares for sale'));
      if(c.myShares>(c.mine?1:0)&&!offers.some(o=>o.mine&&o.status==='offered'&&Date.parse(o.deadline_at)>Date.now()))
        section.append(saleForm(c));
      for(const o of offers) {
        const row=document.createElement('div'),active=o.status==='offered'&&Date.parse(o.deadline_at)>Date.now();
        row.append(text('p',o.seller+' · '+o.quantity+' existing shares at '+money(o.price)+' each · '+money(o.quantity*o.price)+' total · '+(o.status==='offered'&&!active?'expired':o.status)));
        if(o.status==='sold')row.append(text('p','Buyer: '+o.buyer));
        if(active){
          const action={companyId:c.id,offerId:o.id};
          row.append(text('p','Deadline: '+new Date(o.deadline_at).toLocaleString()));
          if(o.mine)row.append(button('Cancel share listing',{...action,type:'cancelShares'}));
          else if(!pending)row.append(button('Buy existing shares',{...action,type:'buyShares',quantity:o.quantity,price:o.price},
            'Pay '+o.seller+' '+money(o.quantity*o.price)+' for '+o.quantity+' existing shares?'));
          else row.append(text('p','Trading is paused during a company vote or primary issue.'));
        }
        section.append(row);
      }
      if(c.receipts.length) {
        const history=document.createElement('ul');
        for(const e of c.receipts)history.append(text('li',e.kind+' · '+money(e.amount)+' · '+e.shares+' shares · '+new Date(e.created_at).toLocaleDateString()));
        section.append(text('h5','Your transactions'),history);
      }
      root.append(section);
    }
  }
  async function refresh(){
    const world=getWorld();if(!world)return;
    const next=await api.companies(world);if(getWorld()!==world)return;
    records=next;render();
  }
  document.getElementById('refresh-companies').addEventListener('click',event=>run(refresh, event));
  return {update(snapshot){if(!snapshot){records=null;render();}},refresh};
}
