import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SVGRenderer } from 'three/examples/jsm/renderers/SVGRenderer.js';
import { daylightMaterials, surveyEnvironment } from './flight-infrastructure';
import { siteSunlight } from './sunlight';
import { defaultCity, siteCoordinates } from './study-sites';
import { mappedBuilding, mappedContains, openEquipmentPad } from './mapped-building';

// All geometry is modeled here in local scene units. Both renderers use the same camera and meshes.
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const colors = { gold: 0xffb144, copper: 0xb37232, panel: 0x142b3b, grid: 0x527487, mint: 0x5fdcb9 };
const districtView={span:18,height:31,radius:43,target:3,angle:0};
const surveyViews={
  2:{span:78,height:142,radius:66,target:1.4,angle:-.22},
  3:{span:13,height:25,radius:31,target:3.6,angle:-.04},
  4:{span:9,height:17,radius:23,target:4.2,angle:.16},
};
const hourValue=hour=>THREE.MathUtils.clamp(Number(hour)||0,0,23);

export function photovoltaicMaterial(selected) {
  const face=document.createElement('canvas');
  face.width=256;face.height=448;
  const ink=face.getContext('2d');
  ink.fillStyle='#a8b2b5';ink.fillRect(0,0,256,448);
  ink.fillStyle='#29353b';ink.fillRect(3,3,250,442);
  // Half-cut monocrystalline cells, clipped corners, fine busbars and a center interconnect.
  const cellW=40,cellH=23.8;
  for(let r=0;r<18;r++)for(let c=0;c<6;c++){
    const x=6+c*40.8,y=6+r*24.1+(r>=9?2:0);
    const glass=ink.createLinearGradient(x,y,x+cellW,y+cellH);
    const shift=(r*5+c*3)%7;
    glass.addColorStop(0,'rgb('+(30+shift)+','+(51+shift)+','+(68+shift)+')');
    glass.addColorStop(1,'rgb('+(17+shift)+','+(34+shift)+','+(50+shift)+')');
    ink.fillStyle=glass;
    ink.beginPath();ink.moveTo(x+2,y);ink.lineTo(x+cellW-2,y);ink.lineTo(x+cellW,y+2);
    ink.lineTo(x+cellW,y+cellH-2);ink.lineTo(x+cellW-2,y+cellH);ink.lineTo(x+2,y+cellH);
    ink.lineTo(x,y+cellH-2);ink.lineTo(x,y+2);ink.closePath();ink.fill();
    ink.fillStyle='rgba(194,209,207,.5)';
    for(let k=1;k<=3;k++)ink.fillRect(x+k*cellW/4,y,.65,cellH);
  }
  const map=new THREE.CanvasTexture(face);map.colorSpace=THREE.SRGBColorSpace;
  map.anisotropy=4;
  const material=new THREE.MeshStandardMaterial({color:selected?0xf7f9f8:0xdddfdd,map,metalness:.05,roughness:.23,envMapIntensity:.72});
  material.addEventListener('dispose',()=>map.dispose());
  return material;
}

export function buildDistrict(twin,property,survey=false) {
  const mapped=mappedBuilding(property,photovoltaicMaterial);
  const solid = new Map(), strokes = new Map();
  const transform = new THREE.Object3D();
  let drawX=0,drawZ=0;
  const put = (geo, color, x, y, z, ax=0, ay=0, az=0) => {
    transform.position.set(x+drawX,y,z+drawZ); transform.rotation.set(ax,ay,az); transform.updateMatrix();
    geo.applyMatrix4(transform.matrix);
    if (!solid.has(color)) solid.set(color, []);
    solid.get(color).push(geo);
  };
  const box = (x,y,z,w,h,d,c,rx=0,ry=0) => put(new THREE.BoxGeometry(w,h,d),c,x,y,z,rx,ry);
  const line = (a,b,c) => { if(!strokes.has(c)) strokes.set(c,[]); strokes.get(c).push(a[0]+drawX,a[1],a[2]+drawZ,b[0]+drawX,b[1],b[2]+drawZ); };
  const pipe=(a,b,r,color)=>{
    const start=V(...a),end=V(...b),dir=end.clone().sub(start);
    const mid=start.add(end).multiplyScalar(.5);
    const rotation=new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0,1,0),dir.clone().normalize()));
    put(new THREE.CylinderGeometry(r,r,dir.length(),8),color,mid.x,mid.y,mid.z,rotation.x,rotation.y,rotation.z);
  };
  const roof = (x,z,w,d,wall,rise,body,selected,panels) => {
    box(x,wall/2,z,w,wall,d,body);
    box(x,.22,z,w+.45,.44,d+.45,0x43505a);
    // The triangular gable is extruded along the ridge.
    const face = new THREE.Shape(); face.moveTo(-w/2,0); face.lineTo(w/2,0); face.lineTo(0,rise); face.closePath();
    const gable=new THREE.ExtrudeGeometry(face,{depth:d,bevelEnabled:false});
    // Convert the gable to indexed geometry separately from the box bank.
    put(gable,body+1,x,wall,z-d/2);
    const slope=Math.atan2(rise,w/2), length=Math.hypot(w/2,rise);
    for(const side of [-1,1]){
      const origin=V(x+side*w/4,wall+rise/2+.08,z);
      const rot=-side*slope;
      const point=(xx,yy,zz)=>[origin.x+xx*Math.cos(rot)-yy*Math.sin(rot),origin.y+xx*Math.sin(rot)+yy*Math.cos(rot),z+zz];
      const panelColor=selected?0x153346:0x1c2a32;
      put(new THREE.BoxGeometry(length+.38,.19,d+.54),selected?0x4e5d61:0x414846,origin.x,origin.y,origin.z,0,0,rot);
      for(let i=0;i<15;i++){const zz=(i/14-.5)*d;line(point(-length*.5,.108,zz),point(length*.5,.108,zz),0x58605d);}
      if(selected){
        const eaveX=x+side*(w/2+.19),gutterY=wall+.04;
        pipe([eaveX,gutterY,z-d/2-.27],[eaveX,gutterY,z+d/2+.27],.068,0x8a8d85);
        const cornerZ=z+side*(d/2-.33),stackX=x+side*(w/2+.11);
        pipe([eaveX,gutterY,cornerZ],[stackX,gutterY-.32,cornerZ],.052,0x777c74);
        pipe([stackX,gutterY-.32,cornerZ],[stackX,.38,cornerZ],.052,0x777c74);
        pipe([stackX,.38,cornerZ],[stackX+side*.16,.24,cornerZ],.052,0x777c74);
        for(let zz=z-d/2+.35;zz<z+d/2;zz+=1.1)box(eaveX,gutterY-.065,zz,.15,.038,.035,0x656d65);
        const cap=point(-side*length*.5+side*.095,.158,0);
        put(new THREE.BoxGeometry(.27,.048,d+.58),0x929590,...cap,0,0,rot);
      }
      if(!panels)continue;
      const count=selected&&property?.panel_count!=null?Math.min(240,side<0?Math.ceil(property.panel_count/2):Math.floor(property.panel_count/2)):selected?15:6;
      const rows=Math.max(1,Math.round(Math.sqrt(count*length/d*1.67))),cols=Math.max(1,Math.ceil(count/rows));
      const pw=(length-.46)/rows,pd=(d-.62)/cols;
      for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
        if(r*cols+c>=count)continue;
        const xx=(r-(rows-1)/2)*pw, zz=(c-(cols-1)/2)*pd;
        const [px,py,pz]=point(xx,.19,zz);
        put(new THREE.BoxGeometry(pw-.055,.075,pd-.065),panelColor,px,py,pz,0,0,rot);
        const y=.235,edge=selected?0x8faab1:0x657479;
        for(const k of [-1,1]){
          line(point(xx+k*(pw-.055)/2,y,zz-pd*.48),point(xx+k*(pw-.055)/2,y,zz+pd*.48),edge);
          line(point(xx-pw*.48,y,zz+k*(pd-.065)/2),point(xx+pw*.48,y,zz+k*(pd-.065)/2),edge);
        }
      }
      if(selected){
        for(const k of [-1,1]){line(point(k*(length+.37)/2,.15,-d/2-.28),point(k*(length+.37)/2,.15,d/2+.28),colors.gold);line(point(-length/2-.18,.15,k*(d/2+.27)),point(length/2+.18,.15,k*(d/2+.27)),colors.gold);}
      }
    }
    for(let i=0;i<Math.max(2,Math.floor(d/2.6));i++){
      const zz=z-d/2+1.25+i*2.55;
      for(const s of [-1,1]){
        box(x+s*(w/2+.025),wall*.58,zz,.06,wall*.38,1.35,0x3b4344);
        box(x+s*(w/2+.065),wall*.58,zz,.05,wall*.29,1.08,selected?0xddac66:0x80918e);
        box(x+s*(w/2+.1),wall*.58,zz,.04,wall*.30,.065,0x41494a);
      }
    }
    for(const s of [-1,1])for(let i=0;i<3;i++)
      box(x+(i-1)*w*.27,wall*.59,z+s*(d/2+.03),w*.15,wall*.38,.08,selected?0xd8ad77:0x777e77);
    box(x+w*.27,wall*.23,z+d/2+.065,w*.14,wall*.46,.12,0x28373b);
  };
  const tree=(x,z,h,s)=>{
    box(x,h*.31,z,.16,h*.62,.16,0x504638);
    put(new THREE.IcosahedronGeometry(h*.255,1),s,x,h*.78,z,.12,x*.19);
    for(let j=0;j<4;j++){
      const angle=x*.77+z*.37+j*2.39,rad=h*(.12+.03*(j%2));
      const ex=x+Math.cos(angle)*rad,ez=z+Math.sin(angle)*rad,ey=h*(.59+j*.045);
      put(new THREE.IcosahedronGeometry(h*(.16+.028*(j%2)),1),s,ex,ey,ez,angle,angle*.3);
      if(Math.abs(x)<12&&Math.abs(z)<18)pipe([x,h*.37,z],[ex,ey,ez],.052,0x504638);
    }
  };
  // Roads, planting strips and foundations form a continuous neighborhood around the selected roof.
  if(!survey&&!mapped)box(0,-.68,0,94,1,77,0x222a2d);
  if(!survey&&!mapped)for(let i=-40;i<=40;i+=2){line([i,-.16,-37],[i,-.16,37],0x333d3e);line([-47,-.16,i],[47,-.16,i],0x333d3e);}
  for(const [x,z,w,d] of (survey||mapped?[]:[[0,9,90,3.6],[0,-11,90,3.8],[-10,0,3.4,75],[13,0,3.4,75]])){
    box(x,-.10,z,w,.12,d,0x242b2c);
    for(let k=-30;k<31;k+=3.4){
      if(w>d)box(k,.002,z,.95,.015,.065,0x8d8778);else box(x,.002,k,.065,.015,.95,0x8d8778);
    }
  }
  const grossArea=Math.min(180,Math.max(15,property?.area_m2||84)),depth=Math.sqrt(grossArea/.84),slopeWidth=grossArea/depth;
  const blocks = [
    [0,0,slopeWidth*Math.cos(.40),depth,3.4,slopeWidth*Math.sin(.40)/2,0x9c9885,true,true],
    [-18,-3,7.1,9.3,3.6,1.9,0x767e78,false,true],[21,-1,7.4,9.4,4.9,1.8,0x929188,false,true],
    [1,-20,8.3,8.4,4,2.4,0x777b74,false,true],[-18,-20,8,9.4,4.2,1.8,0x727b78,false,false],
    [20,-21,8,11,3.4,2.3,0x8f8c7d,false,true],[0,20,7,8,3.25,1.9,0x788279,false,true],
    [-18,20,7.2,8.8,3.7,2.2,0x6e766d,false,false],[20,20,7,9,3.4,2.3,0x7e8275,false,true],
    [36,-1,6,9,3,2,0x7b827d,false,true],[-33,-1,6.2,8.8,3,1.6,0x77847f,false,true],
    ...[[-34,-20],[-33,19],[36,-21],[36,17],[-25,-32],[-9,-32],[6,-31],[19,-32],[31,-32]].map(([x,z],i)=>[x,z,5.9+i%3,7.7,3+i%2,1.6,0x77847f,false,true])
  ];
  const mappedRoofs=mapped?[mapped.anchor,...mapped.neighbors]:[];
  if(mapped){
    for(let i=0;i<blocks.length;i++){
      const measured=mappedRoofs[i];
      if(measured){
        blocks[i][0]=measured.point.x;blocks[i][1]=measured.point.z;
        blocks[i][2]=measured.width;blocks[i][3]=measured.depth;
        blocks[i][4]=measured.point.y;blocks[i][5]=measured.rise;
      }else{
        const a=i*2.4;
        blocks[i][0]=Math.cos(a)*57;blocks[i][1]=Math.sin(a)*57;
      }
    }
  }
  for(const [index,b] of (survey?blocks.slice(0,1):blocks).entries()){
    if(mappedRoofs[index])continue;
    const [x,z,w,d]=b;
    box(x,-.038,z,w+7,.26,d+3.8,0x535956);box(x,.115,z,w+5,.09,d+2.45,0x4a5549);
    roof(...b.slice(0,8),twin||b[8]);
    tree(x-w/2-1.5,z+d/2-1,3.55,0x4b6150);
    tree(x+w/2+1.3,z-d/2+.7,4.5,0x415847);
    if(x!==0)tree(x-w/2-1.5,z-2,3.1,0x59674d);
  }
  // Battery cabinet, inverter and a regional distribution feeder.
  const preferredX=mapped?mapped.anchor.bounds.max.x+1.45:Math.max(4.8,blocks[0][2]/2+1.42);
  const occupied=[];
  const cabinets=[[preferredX,2.75],[-13,-2.7],[16,3.1]].map(pos=>{
    if(!mapped)return pos;
    const [x,z]=openEquipmentPad(mappedRoofs,pos,1.8,2.45,occupied);
    occupied.push(new THREE.Box3(V(x-.9,0,z-1.225),V(x+.9,2,z+1.225)));return [x,z];
  });
  const [cabinetX,cabinetZ]=cabinets[0],cz=cabinetZ-2.75;
  const campus=mapped?openEquipmentPad(mappedRoofs,[11,-11.1],8.5,10,occupied):[11,-11.1];
  const hx=campus[0]-11,hz=campus[1]+11.1;
  for(const [bx,bz] of survey?(mapped?[]:cabinets.slice(0,1)):cabinets){
    box(bx,.92,bz,1.1,1.62,1.84,0xa3aaa5);
    for(let i=0;i<4;i++)box(bx+.56,.51+i*.205,bz,.035,.08,1.28,0x4caa91);
  }
  // One regional data center with an equipment yard, cooling fans and rack windows.
  if(!survey){drawX=hx;drawZ=hz;box(11,1.8,-13.1,7.2,3.6,5.1,0x63736f);box(11,3.68,-13.1,7.5,.20,5.4,0x929e94);
  for(let i=0;i<4;i++){box(8.6+i*1.55,1.85,-10.52,1.1,1.45,.09,0x264247);box(8.6+i*1.55,1.65,-10.45,.85,.07,.07,0x67d4b5);}
  for(const x of [9.4,12.6]){box(x,3.99,-13.15,1.55,.42,1.7,0x68716e);put(new THREE.CylinderGeometry(.63,.63,.12,14),0x394c4c,x,4.24,-13.15);}
  for(const z of [-12,7.8,26]){
    box(10.1,3.85,z,.20,7.7,.20,0x656055);box(10.1,7.55,z,2.15,.14,.20,0x656055);
    for(const dx of [-.78,0,.78]){box(10.1+dx,7.78,z,.14,.33,.14,0xa49f85);
      if(z<26)for(let j=0;j<12;j++){const p=j/12,q=(j+1)/12,span=z===-12?19.8:18.2;
        line([10.1+dx,7.92-.84*Math.sin(Math.PI*p),z+span*p],[10.1+dx,7.92-.84*Math.sin(Math.PI*q),z+span*q],0x475053);}
    }
  }
  if(!mapped)for(let i=0;i<22;i++){const x=(i%11-5)*5.8,z=-35-Math.floor(i/11)*7,h=3+((i*37)%12);
    box(x,h*.5,z,3+i%3,h,3.6,0x4f5958);box(x,h+.22,z,2.1,.46,2.3,0x555e5a);
  }}
  drawX=0;drawZ=0;
  const group=new THREE.Group();
  if(mapped)group.add(mapped.group);
  for(const [color,list] of solid){const buffers=list.map(g=>g.index?g.toNonIndexed():g);
    const windowGlass=[0xddac66,0xd8ad77,0x80918e,0x777e77,0x264247].includes(color);
    const foliage=[0x4b6150,0x415847,0x59674d].includes(color);
    const material=color===0x153346||color===0x1c2a32?photovoltaicMaterial(color===0x153346):
      new THREE.MeshStandardMaterial({color,roughness:windowGlass?.19:.79,metalness:windowGlass?.38:.12,flatShading:!foliage});
    const mesh=new THREE.Mesh(mergeGeometries(buffers,false),material);
    group.add(mesh); for(const g of new Set([...list,...buffers]))g.dispose();
  }
  for(const [color,positions] of strokes){
    const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    group.add(new THREE.LineSegments(geo,new THREE.LineBasicMaterial({color,transparent:true,opacity:color===colors.gold?.95:.72})));
  }
  const start=mapped?(mapped.outlet||mapped.anchor.point).toArray():[.2,blocks[0][4]+blocks[0][5]+.22,-.1];
  const pipes=[
    {key:'direct',points:[start,[cabinetX-.8,Math.max(3.7,start[1]-.45),start[2]],[cabinetX-.64,1.3,start[2]],[cabinetX-.64,1.3,2.78+cz]],color:colors.gold},
    {key:'charge',points:[[cabinetX-.64,1.3,2.78+cz],[cabinetX-.64,1.3,3.77+cz],[cabinetX+.23,1.3,3.77+cz],[cabinetX+.23,1.3,3.68+cz]],color:colors.mint},
    {key:'discharge',points:[[cabinetX+.23,1.05,3.68+cz],[cabinetX+.23,1.05,3.77+cz],[cabinetX-.64,1.05,3.77+cz],[cabinetX-.64,1.05,2.78+cz]],color:colors.mint},
    {key:'grid_export',points:[[cabinetX+.55,.3,2.78+cz],[8.2+hx,.3,2.78+cz],[8.2+hx,.3,7.8+hz],[10.1+hx,.3,7.8+hz],[10.1+hx,7.9,7.8+hz],[10.1+hx,7.55,-12+hz]],color:colors.gold},
    {key:'grid_import',points:[[10.1+hx,7.9,7.8+hz],[10.1+hx,.38,7.8+hz],[8.2+hx,.38,7.8+hz],[8.2+hx,.38,2.78+cz],[cabinetX+.55,.38,2.78+cz]],color:0x79b2e0},
    {key:'gpu_kwh',points:[[10.1+hx,7.9,-12+hz],[10.1+hx,4.0,-12+hz],[11+hx,4.0,-12+hz],[11+hx,2.5,-10.5+hz]],color:0x87dada}
  ].map(p=>{const route=new THREE.CurvePath(); p.points.slice(1).forEach((pt,i)=>route.add(new THREE.LineCurve3(V(...p.points[i]),V(...pt))));
    const track=new THREE.Line(new THREE.BufferGeometry().setFromPoints(p.points.map(a=>V(...a))),new THREE.LineBasicMaterial({color:p.color,transparent:true,opacity:.64}));
    group.add(track);const dots=Array.from({length:3},()=>{const dot=new THREE.Mesh(new THREE.SphereGeometry(.13,6,5),new THREE.MeshBasicMaterial({color:p.color}));group.add(dot);return dot});return {...p,route,track,dots};
  });
  const anchors = Object.fromEntries(blocks.map(([x,z,w,d,h,rise],i)=>['roof:'+i,{point:V(x,h,z),width:w,depth:d,rise,span:8}]));
  mappedRoofs.slice(0,blocks.length).forEach((roof,i)=>{anchors['roof:'+i]=roof;});
  cabinets.forEach(([x,z],i)=>{anchors['battery:'+i]={point:V(x,1.0,z),span:4.3};});
  anchors.center={point:V(11+hx,2.4,-13.1+hz),span:6.8};
  return {group,pipes,anchors,mapped};
}

export async function geographicContext(city,coords,omitX=9,omitZ=10,mapped=null){
  const ways=await fetch('/assets/'+city.toLowerCase()+'.json').then(r=>{if(!r.ok)throw Error('Neighborhood unavailable');return r.json();});
  const layers=new THREE.Group(),shells=[],roads=[],lat=coords[0],lon=coords[1];
  const surveyAnchors=mapped?[mapped.anchor,...mapped.neighbors]:[];
  const point=([y,x])=>[(x-lon)*111320*Math.cos(lat*Math.PI/180),(lat-y)*111320];
  for(const [kind,value,name,points] of ways){
    if(kind!=='building'&&kind!=='highway')continue;
    const pts=points.map(point);if(!pts.some(([x,z])=>Math.abs(x)<240&&Math.abs(z)<240))continue;
    if(kind==='highway'){for(let i=1;i<pts.length;i++){roads.push(pts[i-1][0],-.03,pts[i-1][1],pts[i][0],-.03,pts[i][1]);}continue;}
    if(pts.length<4)continue;
    const xs=pts.map(p=>p[0]),zs=pts.map(p=>p[1]);
    if(mapped&&mappedContains(surveyAnchors,(Math.min(...xs)+Math.max(...xs))/2,(Math.min(...zs)+Math.max(...zs))/2))continue;
    if(Math.min(...xs)<omitX&&Math.max(...xs)>-omitX&&Math.min(...zs)<omitZ&&Math.max(...zs)>-omitZ)continue;
    const shape=new THREE.Shape(pts.map(([x,z])=>new THREE.Vector2(x,-z)));
    const h=3+(Math.round(Math.abs(xs[0])*7)%7);
    const g=new THREE.ExtrudeGeometry(shape,{depth:h,bevelEnabled:false});g.rotateX(-Math.PI/2);shells.push(g);
  }
  if(shells.length){const geo=mergeGeometries(shells);layers.add(new THREE.Mesh(geo,new THREE.MeshStandardMaterial({color:0x62746c,flatShading:true,roughness:.91})));shells.forEach(g=>g.dispose());
    layers.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo,29),new THREE.LineBasicMaterial({color:0x758577,transparent:true,opacity:.43})));}
  const ground=new THREE.Mesh(new THREE.BoxGeometry(650,1,650),new THREE.MeshStandardMaterial({color:0x35423b}));ground.position.y=-.64;layers.add(ground);
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(roads,3));layers.add(new THREE.LineSegments(geo,new THREE.LineBasicMaterial({color:0xabb49b})));
  return layers;
}

export default function SolarScene({variant='district',hour=16,flows=null,city=defaultCity,paused=false,property=null,stage=2,focus='district',active=true,onReady,showPanels=true,showReturns=false,showArchitecture=true}) {
  const [latitude,longitude]=siteCoordinates(city,property?.coordinates);
  const measurementDate=property?.measurement_date||property?.date;
  const synthetic=property?.source==='synthetic';
  const directions=useMemo(()=>siteSunlight(measurementDate,[latitude,longitude],synthetic),[measurementDate,latitude,longitude,synthetic]);
  const host=useRef(null),live=useRef({}); live.current={hour,flows,paused,stage,focus,active,onReady,directions,showPanels,showReturns,showArchitecture};
  useEffect(()=>{
    const el=host.current,twin=variant==='twin',survey=variant==='survey';
    let renderer;
    try{renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});renderer.setPixelRatio(Math.min(1.65,window.devicePixelRatio||1));renderer.outputColorSpace=THREE.SRGBColorSpace;}
    catch{renderer=new SVGRenderer();renderer.setQuality('low');renderer.setPrecision(2);}
    renderer.domElement.setAttribute('aria-hidden','true');el.appendChild(renderer.domElement);
    const paper=0xf2f2eb;
    renderer.setClearColor(paper,1);
    const scene=new THREE.Scene();scene.fog=new THREE.FogExp2(paper,.006);
    const {group,pipes,anchors,mapped}=buildDistrict(twin,property,survey);daylightMaterials(group);scene.add(group);
    el.dataset.roofSource=mapped?.source||'Scenario geometry';el.dataset.buildingId=mapped?.buildingId||'';
    el.dataset.roofLod=String(mapped?.lod||'scenario');el.dataset.panelCount=String(mapped?.panelCount??property?.panel_count??0);
    const startingView=survey?(surveyViews[live.current.stage]||surveyViews[2]):districtView;
    const cameraTarget=V(0,startingView.target,0),nextTarget=V(0,startingView.target,0);
    let disposed=false,contextGround=null,hasBlock=false;
    const release=o=>{o.traverse(obj=>{obj.geometry?.dispose();obj.material?.dispose?.();});};
    if(survey||mapped){scene.fog.density=.0024;geographicContext(city,[latitude,longitude],mapped?0:9,mapped?0:10,mapped).then(terrain=>{if(disposed)release(terrain);else{contextGround=terrain;terrain.visible=!hasBlock;daylightMaterials(terrain);scene.add(terrain);if(renderer.shadowMap)renderer.shadowMap.needsUpdate=true;}}).catch(()=>{});}
    if(mapped&&renderer.isWebGLRenderer)mapped.loadBlock().then(block=>{
      if(disposed||!block)return;
      hasBlock=true;if(contextGround)contextGround.visible=false;
      el.dataset.blockBuildings=String(block.records.length+1);renderer.shadowMap.needsUpdate=true;
    }).catch(()=>{});
    const sky=new THREE.HemisphereLight(0xf9fbfc,0xb0afa1,1.25);scene.add(sky);
    const sun=new THREE.DirectionalLight(0xffefd8,2.3);scene.add(sun);
    if(renderer.isWebGLRenderer){
      scene.environment=surveyEnvironment();
      renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;renderer.shadowMap.autoUpdate=false;
      sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);sun.shadow.normalBias=.035;sun.shadow.bias=-.00028;
      Object.assign(sun.shadow.camera,{left:-46,right:46,top:40,bottom:-40,near:1,far:175});
    }
    const fill=new THREE.DirectionalLight(0xdbebf6,.48);fill.position.set(8,8,14);scene.add(fill);
    const camera=new THREE.OrthographicCamera(-22,22,12,-12,.1,2300);
    const sunCenter=mapped?.anchor.point||V(0,3.5,0);
    const makeArc=values=>new THREE.BufferGeometry().setFromPoints(values.filter(d=>d.y>0)
      .map(direction=>V(direction.x,direction.y,direction.z).multiplyScalar(8.2).add(sunCenter)));
    let sunlight=live.current.directions;
    const arcGeo=makeArc(sunlight);
    const arc=new THREE.Line(arcGeo,new THREE.LineDashedMaterial({color:0xf8c26d,dashSize:.23,gapSize:.25,transparent:true,opacity:.65}));arc.computeLineDistances();scene.add(arc);
    const orb=new THREE.Mesh(new THREE.SphereGeometry(.38,24,16),new THREE.MeshBasicMaterial({color:0xffcf73,transparent:true}));scene.add(orb);
    const lightMap=document.createElement('canvas');lightMap.width=128;lightMap.height=128;
    const brush=lightMap.getContext('2d'),bloom=brush.createRadialGradient(64,64,0,64,64,64);
    bloom.addColorStop(0,'rgba(255,218,138,.92)');bloom.addColorStop(.15,'rgba(255,184,66,.60)');bloom.addColorStop(.5,'rgba(255,166,44,.12)');bloom.addColorStop(1,'rgba(255,170,40,0)');brush.fillStyle=bloom;brush.fillRect(0,0,128,128);
    const glowTexture=new THREE.CanvasTexture(lightMap);
    const halo=new THREE.Sprite(new THREE.SpriteMaterial({map:glowTexture,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending}));halo.scale.set(5,5,1);if(renderer.isWebGLRenderer)scene.add(halo);
    const motion=matchMedia('(prefers-reduced-motion: reduce)'),yaw=city==='Tokyo'?.97:.71;
    let width=0,height=0,drag=false,prevX=0,pan=0,targetPan=0,time=0,raf=0,last=performance.now(),visible=true,ready=false;
    let span=startingView.span,lookHeight=startingView.height,lookRadius=startingView.radius,viewAngle=startingView.angle;
    let displayedHour=hourValue(live.current.hour),lastLitHour=NaN;
    const sunDirection=V(0,1,0),nextSunDirection=V(0,1,0);
    const dawnColor=new THREE.Color(0xffb77b),dayColor=new THREE.Color(0xffeedb);
    const resize=()=>{width=el.clientWidth;height=Math.max(1,el.clientHeight);renderer.setSize(width,height);
      camera.top=span;camera.bottom=-span;camera.left=-span*width/height;camera.right=-camera.left;camera.updateProjectionMatrix();};
    const observer=new ResizeObserver(resize);observer.observe(el);resize();
    const vis=new IntersectionObserver(entries=>{visible=entries[0].isIntersecting});vis.observe(el);
    const down=e=>{if(e.button!==0)return;drag=true;prevX=e.clientX;el.setPointerCapture?.(e.pointerId);};
    const move=e=>{if(drag){targetPan+=(e.clientX-prevX)*.006;prevX=e.clientX;}};
    const up=()=>{drag=false}; el.addEventListener('pointerdown',down);el.addEventListener('pointermove',move);el.addEventListener('pointerup',up);el.addEventListener('pointercancel',up);
    const keys=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){targetPan+=e.key==='ArrowLeft'?-.16:.16;e.preventDefault();}if(e.key==='Home'){targetPan=0;e.preventDefault();}};el.addEventListener('keydown',keys);
    function frame(now){
      raf=requestAnimationFrame(frame);
      const {active,paused,focus,stage,hour,directions,onReady}=live.current;
      if(!active||!visible||document.hidden||(document.querySelector('dialog[open]')&&!el.closest('dialog[open]'))){last=now;return;}
      if(now-last<30||width===0)return;
      const delta=Math.min(.12,(now-last)/1000),reduced=motion.matches;
      last=now;
      if(!paused&&!reduced)time+=delta;
      const ease=reduced?1:1-Math.exp(-delta*3.6);
      const anchor=twin?anchors[focus]:null;
      const view=survey?(surveyViews[stage]||surveyViews[2]):districtView;
      const aspect=width/height;
      if(mapped){
        if(renderer.shadowMap&&(mapped.modules.visible!==live.current.showPanels||(mapped.finishes&&mapped.finishes.visible!==live.current.showArchitecture)))renderer.shadowMap.needsUpdate=true;
        mapped.modules.visible=live.current.showPanels;mapped.returns.visible=live.current.showReturns;
        if(mapped.finishes)mapped.finishes.visible=live.current.showArchitecture;
      }
      const mappedTarget=mapped&&(survey?stage>2:!twin)?mapped.anchor:null;
      const fittedSpan=mappedTarget?mappedTarget.span*(stage===4?.76:1):view.span;
      const surveySpan=fittedSpan*Math.max(1,.94/aspect);
      const desired=anchor?.span??(survey?surveySpan:twin?view.span:(width<450?11.2:9.7));
      // The survey closes a constant fraction of the apparent distance each frame.
      span=Math.exp(THREE.MathUtils.lerp(Math.log(span),Math.log(desired),ease));
      camera.top=span;camera.bottom=-span;camera.left=-span*aspect;camera.right=-camera.left;camera.updateProjectionMatrix();
      lookHeight=THREE.MathUtils.lerp(lookHeight,view.height+(mappedTarget?.bounds?6:0),ease);
      lookRadius=THREE.MathUtils.lerp(lookRadius,view.radius,ease);
      viewAngle=THREE.MathUtils.lerp(viewAngle,view.angle,ease);
      pan=THREE.MathUtils.lerp(pan,targetPan,reduced?1:1-Math.exp(-delta*12));
      const angle=yaw+viewAngle+Math.sin(time*.14)*.052+pan;
      const target=anchor?.point||mappedTarget?.point||nextTarget.set(0,survey||twin?view.target:3.6,0);
      cameraTarget.lerp(target,ease);
      camera.position.set(cameraTarget.x+Math.sin(angle)*lookRadius,lookHeight+Math.sin(time*.18)*.36,cameraTarget.z+Math.cos(angle)*lookRadius);
      camera.lookAt(cameraTarget);
      if(directions!==sunlight){sunlight=directions;arc.geometry.dispose();arc.geometry=makeArc(sunlight);arc.computeLineDistances();lastLitHour=NaN;}
      const desiredHour=hourValue(hour);
      displayedHour=reduced||Math.abs(desiredHour-displayedHour)<.008?desiredHour:THREE.MathUtils.lerp(displayedHour,desiredHour,1-Math.exp(-delta*9));
      if(lastLitHour!==displayedHour){
        const lowerHour=Math.floor(displayedHour),lower=sunlight[lowerHour],upper=sunlight[Math.min(23,lowerHour+1)];
        sunDirection.set(lower.x,lower.y,lower.z).lerp(nextSunDirection.set(upper.x,upper.y,upper.z),displayedHour-lowerHour).normalize();
        const elevation=sunDirection.y,altitude=Math.max(0,elevation),daylight=THREE.MathUtils.smoothstep(elevation,-.035,.12);
        lastLitHour=displayedHour;
        orb.position.copy(sunDirection).multiplyScalar(8.2).add(sunCenter);halo.position.copy(orb.position);
        orb.material.opacity=halo.material.opacity=THREE.MathUtils.smoothstep(elevation,0,.09);
        sun.position.copy(sunDirection).multiplyScalar(74);
        sun.intensity=daylight*(1.35+1.03*altitude);
        sun.color.copy(dawnColor).lerp(dayColor,THREE.MathUtils.smoothstep(elevation,.02,.48));
        sky.intensity=.37+.19*daylight+.83*Math.sqrt(altitude);
        scene.environmentIntensity=.16+.12*daylight+.42*Math.sqrt(altitude);
        if(renderer.shadowMap)renderer.shadowMap.needsUpdate=true;
      }
      arc.visible=!survey||stage>=3;
      orb.visible=halo.visible=arc.visible&&sunDirection.y>0;
      for(const [i,p] of pipes.entries()){
        const flowing=survey?i===0&&!mapped&&stage>=3&&sunDirection.y>0:twin?Number(live.current.flows?.[p.key]||0)>0.00001:i===0||i===3;
        p.track.visible=flowing;p.dots.forEach((dot,j)=>{dot.visible=flowing;if(flowing)dot.position.copy(p.route.getPointAt((time*.22+j/3)%1));});
      }
      renderer.render(scene,camera);
      if(!ready){ready=true;onReady?.(true);}
    }
    frame(performance.now());
    return()=>{disposed=true;mapped?.closeBlock();cancelAnimationFrame(raf);observer.disconnect();vis.disconnect();el.removeEventListener('pointerdown',down);el.removeEventListener('pointermove',move);el.removeEventListener('pointerup',up);el.removeEventListener('pointercancel',up);el.removeEventListener('keydown',keys);release(scene);scene.environment?.dispose();sun.shadow.dispose();glowTexture.dispose();if(!renderer.isWebGLRenderer)halo.material.dispose();renderer.dispose?.();renderer.forceContextLoss?.();renderer.domElement.remove();};
  },[variant,city,property?.id,property?.roof_model?.building_id,property?.roof_model?.lod,property?.area_m2,property?.panel_count,latitude,longitude]);
  return <div ref={host} className={'solar-viewport solar-viewport--'+variant} tabIndex={0} role="img" aria-label="Interactive three-dimensional solar neighborhood. Drag or use the left and right arrow keys to rotate." style={{position:'absolute',inset:0,overflow:'hidden',touchAction:'pan-y',cursor:'grab'}}/>;
}
