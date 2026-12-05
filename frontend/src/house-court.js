import * as THREE from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

function groundMaterial() {
  const size=128,values=new Uint8Array(size*size*4);
  let seed=218;
  for(let i=0;i<values.length;i+=4){
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    const grain=215+Math.round(35*(seed/4294967296));
    values.set([grain,grain,grain,255],i);
  }
  const grain=new THREE.DataTexture(values,size,size);
  grain.wrapS=grain.wrapT=THREE.RepeatWrapping;grain.repeat.set(190,190);
  grain.minFilter=THREE.LinearMipmapLinearFilter;grain.magFilter=THREE.LinearFilter;
  grain.generateMipmaps=true;grain.anisotropy=4;grain.needsUpdate=true;
  return new THREE.MeshStandardMaterial({color:0xbdbaae,map:grain,bumpMap:grain,bumpScale:.018,roughness:.97});
}

// A presentation setting around the modeled entrance. The survey and shade engine
// use only the source envelopes and roof planes, independently of these finishes.
export function houseCourt(building) {
  const group=new THREE.Group();
  group.name='Architectural presentation setting';
  const stone=groundMaterial();
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(600,600),stone);
  floor.rotation.x=-Math.PI/2;floor.position.y=-.065;floor.receiveShadow=true;
  group.add(floor);
  const {bounds}=building.anchor,center=bounds.getCenter(new THREE.Vector3());
  const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
  const ink=canvas.getContext('2d');
  const shadow=ink.createRadialGradient(64,64,30,64,64,64);
  shadow.addColorStop(0,'rgba(44,37,28,0.48)');
  shadow.addColorStop(.58,'rgba(52,45,33,0.17)');shadow.addColorStop(1,'rgba(65,57,40,0)');
  ink.fillStyle=shadow;ink.fillRect(0,0,128,128);
  const contact=new THREE.Mesh(new THREE.PlaneGeometry((bounds.max.x-bounds.min.x)*1.58,(bounds.max.z-bounds.min.z)*1.63),
    new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(canvas),transparent:true,depthWrite:false}));
  contact.rotation.x=-Math.PI/2;contact.position.set(center.x,.002,center.z);group.add(contact);

  const entry=building.entry;
  if(!entry?.doorCenter||!entry.outward||!entry.along)return group;
  const garden=new THREE.Group();group.add(garden);
  const outward=entry.outward.clone().setY(0).normalize();
  const along=new THREE.Vector3(outward.z,0,-outward.x);
  garden.rotation.y=Math.atan2(outward.x,outward.z);
  garden.position.copy(entry.doorCenter);garden.position.y=0;
  const midpoint=new THREE.Vector3().subVectors(center,entry.doorCenter);
  const plantingSide=midpoint.dot(along)<0?-1:1;
  const material=(color,roughness=.92)=>new THREE.MeshStandardMaterial({color,roughness});
  const batches=new Map(),up=new THREE.Vector3(0,1,0);
  function addGeometry(geo,mat){
    if(!batches.has(mat))batches.set(mat,[]);
    batches.get(mat).push(geo);
  }
  function box(mat,x,y,z,w,h,d){
    addGeometry(new THREE.BoxGeometry(w,h,d).translate(x,y,z),mat);
  }
  function branch(a,b,base,tip,mat){
    const direction=b.clone().sub(a);
    const geo=new THREE.CylinderGeometry(tip,base,direction.length(),7);
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up,direction.normalize()));
    const mid=a.clone().lerp(b,.5);addGeometry(geo.translate(mid.x,mid.y,mid.z),mat);
  }
  const mortar=material(0x77776d),cement=material(0xc4c0b5),soil=material(0x5f5948),bark=material(0x635247);
  const ring=building.anchor.groundRing||[];
  const localRing=ring.map(([x,z])=>{
    const p=new THREE.Vector3(x-entry.doorCenter.x,0,z-entry.doorCenter.z);
    return [p.dot(along),p.dot(outward)];
  });
  if(localRing.length){
    const u=localRing.map(p=>p[0]),v=localRing.map(p=>p[1]);
    const left=Math.min(...u)-.68,right=Math.max(...u)+.68,back=Math.min(...v)-.55,front=2.84;
    const width=right-left,depth=front-back,cx=(right+left)/2,cz=(front+back)/2;
    const aggregate=material(0xa8a395);
    box(aggregate,cx,-.047,cz,width,.087,depth);
    box(cement,left,.033,cz,.11,.11,depth);
    box(cement,right,.033,cz,.11,.11,depth);
    for(const [begin,end] of [[left,-.73],[.73,right]]){
      if(end>begin)box(cement,(begin+end)/2,.033,front,end-begin,.11,.11);
    }
    // Gravel bands follow the house. The short cedar screen closes the rear
    // corner of this illustrative entrance court without obscuring the survey.
    const cedar=material(0x927560),post=material(0x666860);
    const screenStart=back+.25,screenLength=Math.min(3.3,depth*.4);
    const screenSide=left;
    for(let i=0;i<3;i++)box(post,screenSide,.54,screenStart+i*screenLength/2,.055,1.08,.055);
    for(let i=0;i<8;i++)box(cedar,screenSide+.035,.25+i*.107,screenStart+screenLength/2,.032,.089,screenLength+.10);
  }
  box(mortar,0,-.012,1.74,1.33,.09,2);
  const pavers=[0xa9aba4,0xbab9af,0xaeb1aa,0xb5b4a9].map(c=>material(c));
  for(let row=0;row<4;row++)for(let col=0;col<2;col++){
    box(pavers[(row+col*2)%4],(col-.5)*.658,.045,.99+row*.49,.642,.042,.474);
  }
  const bedX=2.05*plantingSide,bedZ=1.10;
  box(cement,bedX,.12,bedZ,2.15,.26,1.07);
  box(soil,bedX,.255,bedZ,2.02,.025,.94);
  // A small multi-stem deciduous tree, with individually lit tilted leaf blades.
  const leaves=[],leafColors=[];
  let seed=1857;
  const random=()=>{seed=(1664525*seed+1013904223)>>>0;return seed/4294967296;};
  const colors=[0x547145,0x75894c,0x84975e,0x647d4a,0x92a067].map(c=>new THREE.Color(c));
  function leaf(x,y,z,length,width){
    const angle=random()*Math.PI*2,pitch=(random()-.58)*1.7;
    const dir=new THREE.Vector3(Math.cos(angle)*Math.cos(pitch),Math.sin(pitch),Math.sin(angle)*Math.cos(pitch));
    const side=new THREE.Vector3(-Math.sin(angle),.3*(random()-.5),Math.cos(angle)).multiplyScalar(width);
    const base=new THREE.Vector3(x,y,z),mid=base.clone().addScaledVector(dir,length*.51),tip=base.clone().addScaledVector(dir,length);
    const left=mid.clone().add(side),right=mid.clone().sub(side);
    const color=colors[Math.floor(random()*colors.length)];
    for(const vertex of [base,left,tip,base,tip,right]){leaves.push(vertex.x,vertex.y,vertex.z);leafColors.push(color.r,color.g,color.b);}
  }
  for(let stem=0;stem<5;stem++){
    const angle=stem*2.4+.19,reach=.31+random()*.35,h=1.85+random()*.58;
    const bottom=new THREE.Vector3(bedX+(random()-.5)*.16,.27,bedZ+(random()-.5)*.13);
    const fork=bottom.clone().add(new THREE.Vector3(reach*.37*Math.cos(angle),h*.49,reach*.37*Math.sin(angle)));
    const top=bottom.clone().add(new THREE.Vector3(reach*Math.cos(angle),h,reach*Math.sin(angle)));
    branch(bottom,fork,.023,.017,bark);branch(fork,top,.018,.005,bark);
    for(let i=0;i<7;i++){
      const start=fork.clone().lerp(top,i/7),a=angle+i*2.39,spread=.24+random()*.28;
      const tip=start.clone().add(new THREE.Vector3(Math.cos(a)*spread,.20+random()*.28,Math.sin(a)*spread));
      branch(start,tip,.009,.002,bark);
      for(let j=0;j<35;j++){
        const t=.22+.78*random(),p=start.clone().lerp(tip,t),r=Math.sqrt(random())*.17;
        const bearing=random()*Math.PI*2;
        leaf(p.x+r*Math.cos(bearing),p.y+(random()-.5)*.17,p.z+r*Math.sin(bearing),.072+random()*.095,.018+random()*.015);
      }
    }
  }
  for(let i=0;i<230;i++){
    leaf(bedX+(random()-.5)*1.9,.30+random()*.10,bedZ+(random()-.5)*.83,.07+random()*.13,.014);
  }
  const foliage=new THREE.BufferGeometry();
  foliage.setAttribute('position',new THREE.Float32BufferAttribute(leaves,3));
  foliage.setAttribute('color',new THREE.Float32BufferAttribute(leafColors,3));foliage.computeVertexNormals();
  const canopy=new THREE.Mesh(foliage,new THREE.MeshStandardMaterial({vertexColors:true,side:THREE.DoubleSide,roughness:.94}));
  canopy.castShadow=canopy.receiveShadow=true;garden.add(canopy);
  for(const [mat,parts] of batches){
    const combined=new THREE.Mesh(mergeGeometries(parts),mat);combined.castShadow=combined.receiveShadow=true;
    garden.add(combined);parts.forEach(part=>part.dispose());
  }
  return group;
}
