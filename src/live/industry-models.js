// Small dedicated low-poly industrial models, using the existing renderer.
(function(){
  const previous=Z.Models.createBuilding;
  const specs={
    live_freight_depot:{w:3,h:2,wall:0x758c9c,roof:0x465767,door:0xd6a548,label:'FREIGHT'},
    live_cold_store:{w:2,h:2,wall:0xd6e7eb,roof:0x789eac,door:0x597e95,label:'COLD STORE'},
    live_livestock_terminal:{w:3,h:3,wall:0x99846b,roof:0x64533d,door:0x526c52,label:'LIVESTOCK'},
    live_trade_office:{w:2,h:2,wall:0xb6b5a7,roof:0x536a60,door:0x33575e,label:'TRADE'}
  };
  function box(g,w,h,d,x,y,z,color){
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),new THREE.MeshStandardMaterial({color,roughness:.8}));
    mesh.position.set(x,y,z);g.add(mesh);return mesh;
  }
  Z.Models.createBuilding=function(id,opts){
    const s=specs[id];if(!s)return previous.call(this,id,opts);
    const g=new THREE.Group(),w=s.w*2,d=s.h*2;
    box(g,w-.18,.18,d-.18,0,.09,0,0x77776b);
    const bodyW=w-.5,bodyD=d-.65;
    box(g,bodyW,2.1,bodyD,0,1.15,-.1,s.wall);
    box(g,bodyW+.22,.22,bodyD+.25,0,2.31,-.1,s.roof);
    const front=bodyD/2-.1;
    if(id==='live_freight_depot'||id==='live_livestock_terminal'){
      for(const x of [-bodyW*.26,bodyW*.26]){
        box(g,bodyW*.34,1.48,.08,x,.85,front+.05,s.door);
        for(let k=0;k<5;k++)box(g,bodyW*.34,.035,.03,x,.27+k*.28,front+.105,0x353e40);
      }
    }else{
      box(g,.82,1.4,.08,0,.8,front+.06,s.door);
      for(const x of [-bodyW*.29,bodyW*.29])box(g,.7,.52,.07,x,1.36,front+.05,0x6c9aab);
    }
    if(id==='live_cold_store'){
      box(g,1,.7,.8,0,2.75,-.6,0x94a9b0);
      box(g,.65,.09,.65,0,3.14,-.6,0x33444b);
    }
    const canvas=document.createElement('canvas');canvas.width=256;canvas.height=48;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#253633';ctx.fillRect(0,0,256,48);
    ctx.fillStyle='#fff4da';ctx.font='bold 25px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(s.label,128,24);
    const tex=new THREE.CanvasTexture(canvas);
    const sign=new THREE.Mesh(new THREE.PlaneGeometry(Math.min(bodyW*.85,3),.48),new THREE.MeshBasicMaterial({map:tex}));
    sign.position.set(0,1.94,front+.065);g.add(sign);
    return g;
  };
})();
