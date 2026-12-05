import * as THREE from 'three';
import {siteCoordinates} from './study-sites';
import {addHouseFacade} from './house-facade';
import {addHouseRoof} from './house-roof';

let blockAsset,streetAsset;
function readAsset(name){
  return fetch('/assets/'+name).then(response=>{
    if(!response.ok)throw Error('Could not load '+name);
    return response.json();
  });
}
function blockData(){
  return blockAsset??=readAsset('setagaya-block.json').catch(error=>{blockAsset=null;throw error;});
}
function streetData(){
  return streetAsset??=readAsset('setagaya-streets.json').catch(error=>{streetAsset=null;throw error;});
}

// Bounds of the unwarped, north-up GSI ortho mosaic shipped with the Atlas.
export const setagayaAerialBounds=[[35.643905237877306,139.6527099609375],[35.64613722880241,139.65545654296875]];
const rad=Math.PI/180;
const V=(x,y,z)=>new THREE.Vector3(x,y,z);
const lengthEpsilon=1e-5;

function metersPerDegree(lat){
  const phi=lat*rad;
  return [111132.92-559.82*Math.cos(2*phi)+1.175*Math.cos(4*phi),111412.84*Math.cos(phi)-93.5*Math.cos(3*phi)];
}
function originOffset(coordinates,origin){
  const [north,east]=metersPerDegree(coordinates[0]);
  return V((origin[1]-coordinates[1])*east,0,-(origin[0]-coordinates[0])*north);
}
function sceneRing(ring,offset){
  if(!Array.isArray(ring))return [];
  const pts=[];
  for(const vertex of ring){
    if(!Array.isArray(vertex)||vertex.length!==3||!vertex.every(Number.isFinite))return [];
    const p=V(vertex[0]+offset.x,vertex[2],offset.z-vertex[1]);
    if(!pts.length||p.distanceToSquared(pts.at(-1))>lengthEpsilon)pts.push(p);
  }
  if(pts.length>1&&pts[0].distanceToSquared(pts.at(-1))<lengthEpsilon)pts.pop();
  return pts;
}
function normalOf(pts){
  const n=V(0,0,0);
  for(let i=0;i<pts.length;i++)n.add(new THREE.Vector3().crossVectors(pts[i],pts[(i+1)%pts.length]));
  return n.normalize();
}
function ringsFor(surface,offset){
  return [surface.vertices,...(surface.holes||[])].map(r=>sceneRing(r,offset)).filter(r=>r.length>=3);
}
function buffer(){return {positions:[],uvs:[]};}
function triangle(bank,a,b,c,uv){
  for(const point of [a,b,c]){
    bank.positions.push(point.x,point.y,point.z);
    if(uv)bank.uvs.push(...uv(point));
  }
}
function polygon(bank,rings,uv){
  const outer=rings[0];
  if(!outer)return;
  const n=normalOf(outer);
  if(n.lengthSq()<.5)return;
  const axis=outer[1].clone().sub(outer[0]).normalize(),across=new THREE.Vector3().crossVectors(n,axis);
  const flat=rings.map(r=>r.map(p=>new THREE.Vector2(p.dot(axis),p.dot(across))));
  const points=rings.flat();
  for(const [i,j,k] of THREE.ShapeUtils.triangulateShape(flat[0],flat.slice(1))){
    triangle(bank,points[i],points[j],points[k],uv);
  }
}
function mesh(group,bank,material,name){
  if(!bank.positions.length){material.dispose();return;}
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(bank.positions,3));
  if(bank.uvs.length)geo.setAttribute('uv',new THREE.Float32BufferAttribute(bank.uvs,2));
  geo.computeVertexNormals();geo.computeBoundingSphere();
  const object=new THREE.Mesh(geo,material);object.name=name;
  object.castShadow=true;object.receiveShadow=true;group.add(object);
}
function within(point,ring){
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [x,y]=ring[i],[x0,y0]=ring[j];
    if((y>point[1])!==(y0>point[1])&&point[0]<(x0-x)*(point[1]-y)/(y0-y)+x)inside=!inside;
  }
  return inside;
}
function segmentDistance(p,a,b){
  const dx=b[0]-a[0],dy=b[1]-a[1],len=dx*dx+dy*dy;
  const t=len?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/len)):0;
  return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
}
function edgeClearance(a,b,c,d){
  const side=(p,q,r)=>(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
  if(side(a,b,c)*side(a,b,d)<0&&side(c,d,a)*side(c,d,b)<0)return 0;
  return Math.min(segmentDistance(a,c,d),segmentDistance(b,c,d),segmentDistance(c,a,b),segmentDistance(d,a,b));
}
// Unsurveyed mapped sites retain the OSM outline. Their level roof and elevation are explicit assumptions.
function outlineEnvelope(outline,height){
  const ground=outline.map(([e,n])=>[e,n,0]),roof=outline.map(([e,n])=>[e,n,height]);
  return [{kind:'ground',vertices:ground},{kind:'roof',id:'assumed-flat',vertices:roof},
    ...ground.map((p,i)=>{const j=(i+1)%ground.length;return {kind:'wall',vertices:[p,ground[j],roof[j],roof[i]]};})];
}
function fallbackLayout(outline,height,limit){
  if(!limit)return [];
  const sorted=outline.map((a,i)=>[a,outline[(i+1)%outline.length]])
    .sort((a,b)=>Math.hypot(b[0][0]-b[1][0],b[0][1]-b[1][1])-Math.hypot(a[0][0]-a[1][0],a[0][1]-a[1][1]));
  const [[a,b]]=sorted,angle=Math.atan2(b[1]-a[1],b[0]-a[0]),c=Math.cos(angle),s=Math.sin(angle);
  const ring=outline.map(([e,n])=>[e*c+n*s,-e*s+n*c]);
  const xs=ring.map(p=>p[0]),ys=ring.map(p=>p[1]);
  const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
  let best=[];
  for(const [w,d] of [[2,1],[1,2]]){
    const layout=[];
    for(let y=minY+.22;y+d<=maxY-.22&&layout.length<limit;y+=d+.04){
      for(let x=minX+.22;x+w<=maxX-.22&&layout.length<limit;x+=w+.04){
        const quad=[[x,y],[x+w,y],[x+w,y+d],[x,y+d]];
        const fits=quad.every((p,j)=>within(p,ring)&&ring.every((a,i)=>edgeClearance(p,quad[(j+1)%4],a,ring[(i+1)%ring.length])>=.20));
        if(fits){
          layout.push({facet_id:'assumed-flat',corners:quad.map(([u,v])=>[u*c-v*s,u*s+v*c,height])});
        }
      }
    }
    if(layout.length>best.length)best=layout;
  }
  return best;
}
function aerialLayer(coordinates,group){
  const [[south,west],[north,east]]=setagayaAerialBounds;
  const [lat,lon]=coordinates;
  if(lat<south||lat>north||lon<west||lon>east)return null;
  const nw=originOffset(coordinates,[north,west]),se=originOffset(coordinates,[south,east]);
  const texture=new THREE.TextureLoader().load('/assets/setagaya-gsi-aerial.jpg',()=>group.dispatchEvent({type:'aerialready'}));
  texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=8;
  const geo=new THREE.PlaneGeometry(se.x-nw.x,se.z-nw.z);
  geo.rotateX(-Math.PI/2);
  const mat=new THREE.MeshStandardMaterial({map:texture,roughness:1,metalness:0});
  mat.addEventListener('dispose',()=>texture.dispose());
  const ground=new THREE.Mesh(geo,mat);
  ground.name='GSI orthophoto';ground.position.set((nw.x+se.x)/2,-.10,(nw.z+se.z)/2);
  ground.receiveShadow=true;group.add(ground);
  return {map:texture,uv:p=>[(p.x-nw.x)/(se.x-nw.x),(se.z-p.z)/(se.z-nw.z)]};
}
function envelopeMeshes(group,{walls,roofs,bottom},ortho,selected){
  const material=(color,extras={})=>new THREE.MeshStandardMaterial({color,roughness:.91,metalness:0,side:THREE.DoubleSide,...extras});
  mesh(group,walls,material(selected?0xdad9ce:0xc4c3ba),'Surveyed walls');
  mesh(group,roofs,material(ortho?0xf4f4ee:0x7c827e,{map:ortho?.map||null,roughness:.86}),'Roof surfaces');
  mesh(group,bottom,material(0x96958a),'Ground surfaces');
}
function addEnvelope(group,surfaces,offset,ortho,selected,banks={roofs:buffer(),walls:buffer(),bottom:buffer()}){
  const {roofs,walls,bottom}=banks,edges=[],bounds=new THREE.Box3(),roofBounds=new THREE.Box3();
  let groundRing=null,faceTotal=0;
  for(const face of surfaces||[]){
    const rings=ringsFor(face,offset),outline=rings[0];
    if(!outline)continue;
    faceTotal++;outline.forEach(p=>bounds.expandByPoint(p));
    if(face.kind==='roof'){
      outline.forEach(p=>roofBounds.expandByPoint(p));
      polygon(roofs,rings,ortho?.uv);
      if(selected)for(const ring of rings)for(let i=0;i<ring.length;i++)edges.push(...ring[i].toArray(),...ring[(i+1)%ring.length].toArray());
    }else if(face.kind==='wall')polygon(walls,rings);
    else if(face.kind==='ground'){polygon(bottom,rings);if(!groundRing||outline.length>groundRing.length)groundRing=outline;}
  }
  if(bounds.isEmpty())return null;
  if(selected)envelopeMeshes(group,banks,ortho,true);
  if(edges.length){
    const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(edges,3));
    const lines=new THREE.LineSegments(geo,new THREE.LineBasicMaterial({color:0x6f7770,transparent:true,opacity:.54}));
    group.add(lines);
  }
  const center=bounds.getCenter(V(0,0,0)),size=bounds.getSize(V(0,0,0)),point=roofBounds.isEmpty()?center:roofBounds.getCenter(V(0,0,0));
  return {point,width:size.x,depth:size.z,rise:roofBounds.isEmpty()?0:roofBounds.max.y-roofBounds.min.y,
    span:Math.max(6,Math.max(size.x,size.z)*.69),bounds,groundRing:groundRing?.map(p=>[p.x,p.z]),faceTotal};
}
function addModules(group,panels,offset,materialFactory){
  const glass=buffer(),frame=buffer(),rails=buffer();
  let count=0,outlet=null;
  for(const panel of panels||[]){
    const p=sceneRing(panel.corners,offset);if(p.length!==4)continue;
    const n=normalOf(p);if(n.y<0)n.negate();if(n.y<.01)continue;
    if(p[0].distanceToSquared(p[1])>p[1].distanceToSquared(p[2]))p.push(p.shift());
    const upper=p.map(v=>v.clone().addScaledVector(n,.095)),lower=p.map(v=>v.clone().addScaledVector(n,.055));
    for(const corner of upper)if(!outlet||corner.x>outlet.x)outlet=corner;
    triangle(glass,upper[0],upper[1],upper[2]);triangle(glass,upper[0],upper[2],upper[3]);
    glass.uvs.push(0,0,1,0,1,1,0,0,1,1,0,1);
    for(let i=0;i<4;i++){
      const j=(i+1)%4;triangle(frame,lower[i],lower[j],upper[j]);triangle(frame,lower[i],upper[j],upper[i]);
    }
    for(const t of [.24,.76]){
      const a=p[0].clone().lerp(p[3],t),b=p[1].clone().lerp(p[2],t);
      const beam=new THREE.LineCurve3(a,b);
      const boxX=beam.getPointAt(.1),boxY=beam.getPointAt(.9),along=p[3].clone().sub(p[0]).normalize().multiplyScalar(.035);
      const q=[boxX.clone().add(along),boxY.clone().add(along),boxY.clone().sub(along),boxX.clone().sub(along)];
      polygon(rails,[q.map(v=>v.addScaledVector(n,.045))]);
    }
    count++;
  }
  const cells=materialFactory(true);cells.side=THREE.DoubleSide;
  mesh(group,glass,cells,'Proposed photovoltaic modules');
  mesh(group,frame,new THREE.MeshStandardMaterial({color:0x9aa5a6,roughness:.35,metalness:.55,side:THREE.DoubleSide}),'Module frames');
  mesh(group,rails,new THREE.MeshStandardMaterial({color:0x5d6565,side:THREE.DoubleSide}),'Mounting rails');
  return {count,outlet};
}
export function mappedBuilding(property,materialFactory){
  const model=property?.roof_model?.surfaces?.length?property.roof_model:null,outline=property?.outline_xy_m;
  if(!model&&(!Array.isArray(outline)||outline.length<3))return null;
  const coordinates=siteCoordinates(property.city,property.coordinates);
  const origin=Array.isArray(model?.origin)?model.origin:model?.origin?.latitude!=null?[model.origin.latitude,model.origin.longitude]:coordinates;
  const offset=model?originOffset(coordinates,origin):V(0,0,0);
  const group=new THREE.Group(),house=new THREE.Group(),context=new THREE.Group(),modules=new THREE.Group();
  group.add(context,house);
  modules.name='Proposed PV array';house.add(modules);
  const ortho=property.city==='Tokyo'?aerialLayer(coordinates,context):null;
  const assumedHeight=3.4;
  const anchor=addEnvelope(house,model?.surfaces||outlineEnvelope(outline,assumedHeight),offset,ortho,true);
  if(!anchor)return null;
  let finishes=null,entry=null;
  if(model?.surveyed_roof&&model.building_id==='bldg_73fc7b41-9fa8-43fe-95e4-5215d8ed6abc'){
    const roofRings=model.surfaces.filter(s=>s.kind==='roof').map(s=>sceneRing(s.vertices,offset));
    const ground=sceneRing(model.surfaces.find(s=>s.kind==='ground')?.vertices,offset);
    if(roofRings.length&&ground.length>=3){
      finishes=new THREE.Group();
      finishes.name='Illustrative architectural finishes';
      house.add(finishes);
      addHouseRoof(finishes,roofRings);
      entry=addHouseFacade(finishes,ground,roofRings);
    }
  }
  const layout=model?model.panel_layout:fallbackLayout(outline,assumedHeight,Math.min(480,property.panel_count||0));
  const panels=addModules(modules,layout,offset,materialFactory);
  const returns=new THREE.Group();returns.name='Survey laser returns';returns.visible=false;house.add(returns);
  const record=model?.roof_fit?.points_enu_m;
  if(Array.isArray(record)&&record.length){
    const points=record.filter(p=>p.length>=3&&p.slice(0,3).every(Number.isFinite)).map(([e,n,u])=>V(e+offset.x,u+.025,offset.z-n));
    const marks=new THREE.Points(new THREE.BufferGeometry().setFromPoints(points),new THREE.PointsMaterial({
      color:0xf4aa40,size:.09,sizeAttenuation:true,depthWrite:false
    }));returns.add(marks);
  }
  const neighbours=model?.neighbors?.length?model.neighbors.map(n=>n.surfaces):
    (property.obstruction_outlines_xy_m||[]).filter(r=>r.length>=3).map(r=>outlineEnvelope(r,assumedHeight));
  const neighborOffset=model?.neighbors?.length?offset:V(0,0,0);
  const contextBanks={roofs:buffer(),walls:buffer(),bottom:buffer()};
  const neighbors=neighbours.map(s=>addEnvelope(context,s,neighborOffset,ortho,false,contextBanks)).filter(Boolean)
    .sort((a,b)=>Math.hypot(a.point.x,a.point.z)-Math.hypot(b.point.x,b.point.z));
  const envelopes=new THREE.Group();envelopes.name='Surrounding PLATEAU envelopes';
  envelopeMeshes(envelopes,contextBanks,ortho,false);context.add(envelopes);
  let blockTask=null,closed=false;
  function loadBlock(){
    if(!finishes||closed)return Promise.resolve(null);
    if(blockTask)return blockTask;
    blockTask=Promise.all([blockData(),streetData(),import('./neighborhood-buildings'),import('./neighborhood-streets')])
      .then(([data,streets,architecture,ground])=>{
        if(closed)return null;
        const buildings=architecture.buildNeighborhoodBuildings(data,offset,model.building_id,ortho?.map);
        const records=buildings.userData.buildings;
        if(!records?.length)throw Error('No neighborhood building geometry');
        const streetLayer=ground.buildNeighborhoodStreets(streets,offset,data.buildings);
        streetLayer.addEventListener('terrainready',()=>{if(!closed)context.dispatchEvent({type:'aerialready'});});
        const block=new THREE.Group();block.name='Setagaya neighborhood survey';
        block.add(buildings,streetLayer);context.add(block);
        envelopes.visible=false;
        const base=context.getObjectByName('GSI orthophoto');if(base)base.visible=false;
        const bounds=new THREE.Box3().setFromObject(buildings).union(anchor.bounds);
        return {group:block,buildings,streets:streetLayer,streetData:streets,records,bounds,rawById:new Map(data.buildings.map(b=>[b.id,b])),
          pick:ray=>architecture.pickNeighborhoodBuilding(buildings,ray)};
      }).catch(error=>{blockTask=null;throw error;});
    return blockTask;
  }
  group.name=model?'PLATEAU surveyed building':'OSM footprint with assumed 3.4 m level roof';
  return {group,house,context,modules,returns,finishes,entry,anchor,neighbors,offset,loadBlock,closeBlock:()=>{closed=true;},
    panelCount:panels.count,outlet:panels.outlet,buildingId:model?.building_id||property.id,
    source:model?(model.source?.name||'PLATEAU'):'OSM footprint · assumed level roof at 3.4 m',lod:model?.lod||'outline'};
}
export function mappedContains(anchors,x,z){
  return anchors.some(({bounds,groundRing})=>x>=bounds.min.x-.4&&x<=bounds.max.x+.4&&z>=bounds.min.z-.4&&z<=bounds.max.z+.4&&
    (!groundRing||within([x,z],groundRing)));
}

// Place hypothetical operating equipment in gaps in the measured envelopes.
export function openEquipmentPad(anchors,preferred,width,depth,reserved=[]){
  const blocked=anchors.map(a=>a.bounds).concat(reserved);
  const check=(x,z)=>!blocked.some(b=>x+width/2>b.min.x&&x-width/2<b.max.x&&z+depth/2>b.min.z&&z-depth/2<b.max.z);
  const [px,pz]=preferred;
  if(check(px,pz))return [px,pz];
  for(let radius=.8;radius<=85;radius+=.8){
    const samples=Math.ceil(Math.PI*2*radius/.95);
    for(let i=0;i<samples;i++){
      const a=i*Math.PI*2/samples,x=px+Math.cos(a)*radius,z=pz+Math.sin(a)*radius;
      if(check(x,z))return [x,z];
    }
  }
  return [Math.max(px,...blocked.map(b=>b.max.x))+width/2+1,pz];
}
