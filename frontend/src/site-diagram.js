import * as THREE from 'three';

const svgNS='http://www.w3.org/2000/svg';
let serial=0;
function svg(tag,attrs={}){
  const node=document.createElementNS(svgNS,tag);
  for(const [name,value] of Object.entries(attrs))node.setAttribute(name,value);
  return node;
}
const point=(x,y,z)=>new THREE.Vector3(x,y,z);
const fromENU=([e,n,u],offset)=>point(e+offset.x,u+offset.y,offset.z-n);
const titleFor=record=>record.hero?'Setagaya House':(record.localId||record.displayId||record.id).replace(/^13112-bldg-/,'Building ');

export function houseCallouts(building,property,panels,finishes){
  const model=property.roof_model,offset=building.offset;
  const items=[];
  if(panels&&model?.panel_layout?.length){
    const modules=model.panel_layout.map(p=>p.corners.map(v=>fromENU(v,offset)).reduce((s,p)=>s.add(p),new THREE.Vector3()).multiplyScalar(.25));
    modules.forEach(p=>{p.y+=.095;});
    items.push({title:'Proposed solar array',detail:property.panel_count+' panels · '+property.capacity_kw+' kWp',points:modules});
  }
  if(model?.surfaces){
    const ridge=model.surfaces.filter(s=>s.kind==='roof').flatMap(s=>s.vertices).sort((a,b)=>b[2]-a[2])[0];
    if(ridge&&Number.isFinite(model.surveyed_ridge_height_m))items.push({title:'Surveyed roof ridge',detail:model.surveyed_ridge_height_m.toFixed(2)+' m above ground',points:[fromENU(ridge,offset)]});
  }
  if(finishes&&building.entry?.doorCenter)items.push({title:'House entrance',detail:'Modeled timber facade',points:[building.entry.doorCenter.clone()]});
  return items;
}

export function neighborhoodCallouts(block,building,record,property){
  if(!block||!record)return [];
  const raw=block.rawById.get(record.id),offset=building.offset;
  const nodes=raw?.roof?.vertices||[];
  const nearest=(a,b)=>Math.hypot(a.x-record.center[0],a.z-record.center[1])-Math.hypot(b.x-record.center[0],b.z-record.center[1]);
  const roof=record.hero?houseCallouts(building,property,true,false)[0]?.points:
    nodes.map(v=>fromENU(v,offset)).sort(nearest).slice(0,3);
  const items=[{title:titleFor(record),detail:record.hero?'13 proposed panels · 5.2 kWp':
    record.height.toFixed(1)+' m · '+(record.roofBasis==='lidar'?'LiDAR roof':'City model'),points:roof?.length?roof:[point(record.center[0],record.ground+record.height,record.center[1])]}];
  const {road_mesh:roads,trees}=block.streetData;
  const heightAt=block.streets.userData.heightAt||(()=>0);
  const samples=[];
  for(let i=0;i<roads.indices.length;i+=3){
    const [a,b,c]=roads.indices.slice(i,i+3).map(j=>roads.vertices[j]);
    const area=Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))*.5;
    if(area<2)continue;
    const e=(a[0]+b[0]+c[0])/3,n=(a[1]+b[1]+c[1])/3;
    samples.push(fromENU([e,n,heightAt(e,n)+.06],offset));
  }
  const spread=(points,radius)=>{
    const chosen=[];
    for(const p of points.sort(nearest)){
      if(chosen.every(q=>p.distanceToSquared(q)>radius*radius))chosen.push(p);
      if(chosen.length===12)break;
    }
    return chosen;
  };
  const roadPoints=spread(samples,11);
  if(roadPoints.length)items.push({title:'Mapped street',detail:'PLATEAU road surface',points:roadPoints});
  const canopies=(block.streets.userData.canopyTargets||trees).filter(t=>t.height_m>1.5).map(t=>fromENU([t.east,t.north,heightAt(t.east,t.north)+t.height_m*.85],offset));
  if(canopies.length)items.push({title:'Tree canopy',detail:'Aerial imagery + LiDAR',points:spread(canopies,6)});
  return items;
}

export function createSiteDiagram(root){
  const id='diagram-tip-'+(++serial);
  const layer=svg('svg',{width:'100%',height:'100%','aria-hidden':'true'});
  const marker=svg('marker',{id,viewBox:'0 0 9 9',refX:7.5,refY:4.5,markerWidth:7.5,markerHeight:7.5,orient:'auto',markerUnits:'userSpaceOnUse'});
  marker.append(svg('path',{d:'M1,1 L8,4.5 L1,8',fill:'none',stroke:'#254d3b','stroke-width':1.5}));
  const defs=svg('defs');defs.append(marker);layer.append(defs);root.append(layer);
  const slots=Array.from({length:3},()=>{
    const g=svg('g'),halo=svg('path',{class:'site-line-halo'}),line=svg('path',{class:'site-line','marker-end':'url(#'+id+')'});
    g.append(halo,line);layer.append(g);
    const label=document.createElement('div'),title=document.createElement('strong'),detail=document.createElement('span');
    label.className='site-callout';label.append(title,detail);root.append(label);
    return {g,line,halo,label,title,detail};
  });
  const projected=new THREE.Vector3();
  const overlaps=(a,b,pad=5)=>a.x<b.x+b.w+pad&&a.x+a.w+pad>b.x&&a.y<b.y+b.h+pad&&a.y+a.h+pad>b.y;
  function draw(camera,w,h,items,visible){
    const small=w<550,cw=small?132:160,ch=small?35:40,used=[],anchors=[];
    const reserved=[{x:w-52,y:0,w:52,h:137},{x:w-141,y:0,w:141,h:49},{x:0,y:0,w:small?125:175,h:63},{x:0,y:h-49,w,h:49}];
    for(let i=0;i<slots.length;i++){
      const slot=slots[i],item=items[i];
      let layout=null;
      if(item)for(const p of item.points){
        projected.copy(p).project(camera);
        if(projected.z<0||projected.z>1||Math.abs(projected.x)>.94||Math.abs(projected.y)>.92)continue;
        const ax=(projected.x+1)*.5*w,ay=(1-projected.y)*.5*h;
        if(anchors.some(q=>Math.hypot(q.x-ax,q.y-ay)<(small?26:43)))continue;
        if(!visible(p))continue;
        const primary=i!==1?-1:1;
        for(const [side,dy] of [[primary,-52],[-primary,-56],[primary,44],[-primary,42],[primary,-92],[-primary,85]]){
          const reach=small?29:68;
          const x=Math.max(8,Math.min(w-cw-8,ax+side*reach-(side<0?cw:0)));
          const y=Math.max(9,Math.min(h-ch-12,ay+dy-ch/2));
          const box={x,y,w:cw,h:ch};
          if(overlaps(box,{x:ax-7,y:ay-7,w:14,h:14})||[...reserved,...used].some(r=>overlaps(r,box)))continue;
          const startX=side<0?x+cw:x,startY=y+ch*.55,elbow=startX+(side<0?1:-1)*10;
          layout={box,ax,ay,d:'M'+startX+' '+startY+' H'+elbow+' L'+ax+' '+ay};break;
        }
        if(layout)break;
      }
      slot.label.hidden=!layout;slot.g.style.display=layout?'':'none';
      if(!layout)continue;
      used.push(layout.box);anchors.push({x:layout.ax,y:layout.ay});
      slot.label.style.width=cw+'px';slot.label.style.height=ch+'px';
      slot.label.style.transform='translate('+Math.round(layout.box.x)+'px,'+Math.round(layout.box.y)+'px)';
      if(slot.title.textContent!==item.title)slot.title.textContent=item.title;
      if(slot.detail.textContent!==item.detail)slot.detail.textContent=item.detail;
      slot.halo.setAttribute('d',layout.d);slot.line.setAttribute('d',layout.d);
    }
  }
  return {draw,dispose:()=>root.replaceChildren()};
}
