const ns='http://www.w3.org/2000/svg';
function shape(tag,attrs,label) {
  const el=document.createElementNS(ns,tag);
  for(const [key,value] of Object.entries(attrs))el.setAttribute(key,String(value));
  if(label!==undefined)el.textContent=label;
  return el;
}
export function createGeographyPanel() {
  const map=document.getElementById('world-map'),list=document.getElementById('world-locations');
  let signature='';
  function update(geography) {
    const next=JSON.stringify(geography||null);
    if(next===signature)return;
    signature=next;
    map.replaceChildren();list.replaceChildren();document.getElementById('world-dig-sites')?.replaceChildren();
    if(!geography)return;
    for(const region of geography.regions) {
      map.append(shape('rect',{x:region.x-250,y:region.y-250,width:500,height:500,class:'region-'+region.id}));
      map.append(shape('rect',{x:region.x-12,y:region.y-12,width:24,height:24,class:'map-hub'}));
      map.append(shape('text',{x:region.x,y:region.y-28,class:'region-name','text-anchor':'middle'},region.name));
    }
    const home=geography.parks.find(p=>p.mine);
    const digs=document.getElementById('world-dig-sites');digs?.replaceChildren();
    for(const site of geography.sites||[]){
      const diamond=shape('path',{d:'M '+site.x+' '+(site.y-13)+' l 13 13 -13 13 -13 -13 Z',fill:site.local?'#f6d17a':'#ad9670',stroke:'#332e23','stroke-width':3});
      diamond.append(shape('title',{},site.name+(site.local?' · Local expedition discount':'')));map.append(diamond);
      const li=document.createElement('li');li.textContent=site.name+(site.local?' · Local dig: 20% lower expedition rate':'');digs?.append(li);
    }
    for(const park of geography.parks) {
      if(home&&!park.mine)map.append(shape('path',{d:'M '+home.x+' '+home.y+' H '+park.x+' V '+park.y,class:'map-route'}));
    }
    for(const [index,park] of geography.parks.entries()) {
      const circle=shape('circle',{cx:park.x,cy:park.y,r:park.mine?18:14,class:park.mine?'map-own':'map-park'});
      circle.append(shape('title',{},park.name));map.append(circle);
      const x=Math.max(20,Math.min(980,park.x)),y=park.y<45?park.y+45:park.y-25;
      map.append(shape('text',{x,y,class:'map-number','text-anchor':'middle'},index+1));
      const li=document.createElement('li');
      const region=geography.regions.find(r=>r.id===park.region);
      li.textContent=(index+1)+'. '+park.name+' — '+(region?.name||park.region)+(park.mine?' · Your park':' · '+park.km+' km');
      list.append(li);
    }
  }
  return {update};
}
