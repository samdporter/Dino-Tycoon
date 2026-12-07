// The register reveals only explicitly patented research.
export function createPatentPanel({run,getWorld,api,applySnapshot,status}) {
  const $=id=>document.getElementById(id);
  let snapshot=null, records=null;
  const money=n=>'£'+Number(n).toLocaleString('en-GB');
  function node(tag,text) {const el=document.createElement(tag);el.textContent=text;return el;}
  function act(action, event) {
    const world=getWorld();
    if(!world)return;
    run(async()=>{
      const result=await api.patentCommand(world,action);
      applySnapshot(result);status('Patent register updated.');await refresh();
    }, event);
  }
  function priceField() {
    const label=node('label','Licence price (£ game currency)');
    const input=document.createElement('input');
    input.type='number';input.required=true;input.min='1';input.max='1000000';input.step='1';
    label.append(input);return {label,input};
  }
  function licenceFields(patent={}) {
    const royalty=node('label','Royalty per incubation (£ game currency)'),amount=document.createElement('input');
    amount.type='number';amount.min='0';amount.max='100000';amount.step='1';amount.required=true;amount.value=patent.royalty||0;
    royalty.append(amount);
    const exclusive=node('label','Exclusive third-party licence'),check=document.createElement('input');
    check.type='checkbox';check.checked=!!patent.exclusive;check.disabled=!!patent.sales;
    exclusive.append(check);
    return {royalty,exclusive,values:()=>({royalty:Number(amount.value),exclusive:check.checked})};
  }
  function render() {
    const root=$('patent-content');root.replaceChildren();
    if(!records){root.append(node('p','Refresh to view registered patents.'));return;}
    const research=snapshot?.ownPark?.s?.research;
    const speciesNames=Object.fromEntries((snapshot?.catalog?.animals||[]).map(a=>[a.id,a.name]));
    const traitNames=Object.fromEntries((snapshot?.research?.traits||[]).map(t=>[t.id,t.name]));
    const available=[];
    for(const [species,traits] of Object.entries(research?.traits||{})) {
      if(!speciesNames[species])continue;
      for(const trait of traits) if(traitNames[trait]&&!records.some(p=>p.species===species&&p.trait===trait))
        available.push({species,trait,name:speciesNames[species]+' · '+traitNames[trait]});
    }
    if(available.length) {
      const form=document.createElement('form'),label=node('label','Researched trait'),select=document.createElement('select');
      available.forEach((a,i)=>select.add(new Option(a.name,String(i))));
      label.append(select);
      const price=priceField(),fields=licenceFields(),submit=node('button','Register patent');
      form.append(label,price.label,fields.royalty,fields.exclusive,submit);
      form.addEventListener('submit',e=>{
        e.preventDefault();const a=available[Number(select.value)];
        if(a&&confirm('Publish ownership of this species-specific trait permanently?'))
          act({type:'register',species:a.species,trait:a.trait,price:Number(price.input.value),...fields.values()}, e);
      });
      root.append(form);
    }
    if(!records.length)root.append(node('p','No patents registered yet.'));
    for(const patent of records) {
      const row=document.createElement('section');
      row.append(node('h4',(speciesNames[patent.species]||patent.species)+' · '+(traitNames[patent.trait]||patent.trait)),
        node('p','Owner: '+patent.owner+' · '+money(patent.price)+' upfront · '+money(patent.royalty||0)+' per incubation'+(patent.exclusive?' · Exclusive':'')));
      if(patent.mine) {
        row.append(node('p','Licences sold: '+patent.sales),node('p','Royalties received: '+money(patent.royaltiesReceived||0)));
        const form=document.createElement('form'),price=priceField(),fields=licenceFields(patent),submit=node('button','Update licence terms');
        price.input.value=patent.price;form.append(price.label,fields.royalty,fields.exclusive,submit);
        form.addEventListener('submit',e=>{e.preventDefault();act({type:'terms',patentId:patent.id,price:Number(price.input.value),...fields.values()}, e);});
        row.append(form);
      } else if(patent.licensed||(research?.traits?.[patent.species]||[]).includes(patent.trait)) {
        row.append(node('p',patent.licensed?'Licence owned':'Trait already researched'));
        if(patent.licensed)row.append(node('p','Your fixed royalty: '+money(patent.ownedRoyalty||0)+' per incubation'));
      } else if(patent.closed) {
        row.append(node('p','Exclusive licence already sold.'));
      } else if((research?.genomes?.[patent.species]||0)<80) {
        row.append(node('p','Requires an 80% genome.'));
      } else {
        const buy=node('button','Buy trait licence');buy.type='button';
        buy.addEventListener('click',event=>{if(confirm('Acquire this trait for '+money(patent.price)+' plus '+money(patent.royalty||0)+' per incubation?'))
          act({type:'buy',patentId:patent.id,price:patent.price,royalty:patent.royalty||0,exclusive:!!patent.exclusive}, event);});
        row.append(buy);
      }
      root.append(row);
    }
  }
  async function refresh() {
    const world=getWorld();
    if(!world)return;
    const next=await api.patents(world);
    if(world!==getWorld())return;
    records=next;render();
  }
  $('refresh-patents').addEventListener('click',event=>run(refresh, event));
  return {update(value){snapshot=value;if(!value){records=null;render();}},refresh};
}
