import * as THREE from 'three';

// The neighborhood survey stores east, north and height above its local datum.
// Only the wall finishes and joinery in this renderer are illustrative.
const wallColors=['#d4cfc4','#ddd9cc','#b8b4a6','#cbc8bc','#ccc1aa','#d6d6cc','#b3bab3','#c9b8a0','#a6aaa6','#c0bbb3'];
const sashColors=['#514f48','#777970','#5c574f','#827e73','#555b5a'];
const doorColors=['#795c44','#8c7251','#575d56','#625446','#637578'];
const glassColors=['#888c83','#90968e','#828984','#9a9c8f'];
const number=(n,fallback)=>Number.isFinite(n)?n:fallback;
const colorCache=new Map();
function pigment(hex) {
  if(!colorCache.has(hex))colorCache.set(hex,new THREE.Color(hex));
  return colorCache.get(hex);
}
function interiorTint(palette,seed){return palette[seed%palette.length];}
function hash(source) {
  let h=2166136261;
  for(const ch of String(source))h=Math.imul(h^ch.charCodeAt(0),16777619);
  return h>>>0;
}
function signedArea(ring) {
  return ring.reduce((sum,a,i)=>{const b=ring[(i+1)%ring.length];return sum+a[0]*b[1]-b[0]*a[1];},0)/2;
}
function ringCentroid(ring) {
  const area=signedArea(ring);let x=0,z=0;
  for(let i=0;i<ring.length;i++){
    const p=ring[i],q=ring[(i+1)%ring.length],weight=p[0]*q[1]-p[1]*q[0];
    x+=(p[0]+q[0])*weight;z+=(p[1]+q[1])*weight;
  }
  return [x/(6*area),z/(6*area)];
}
function contains(p,ring) {
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const a=ring[i],b=ring[j];
    if((a[1]>p[1])!==(b[1]>p[1]) && p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;
  }
  return inside;
}
const scenePoint=(a,offset)=>[offset.x+a[0],offset.z-a[1]];

function registerRoofPhoto(block,offset,group,suppliedTexture) {
  const [lat,lon]=block?.origin||[];
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||(!suppliedTexture&&typeof document==='undefined'))return null;
  // Identical tile corners and ellipsoid scales to the GSI ortho ground layer.
  const south=35.643905237877306,north=35.64613722880241,west=139.6527099609375,east=139.65545654296875;
  const phi=lat*Math.PI/180;
  const perLat=111132.92-559.82*Math.cos(2*phi)+1.175*Math.cos(4*phi);
  const perLon=111412.84*Math.cos(phi)-93.5*Math.cos(3*phi);
  const region=new THREE.Vector4(offset.x+(west-lon)*perLon,offset.z-(south-lat)*perLat,
    1/((east-west)*perLon),1/((north-south)*perLat));
  const texture=suppliedTexture||new THREE.TextureLoader().load('/assets/setagaya-gsi-aerial.jpg',
    ()=>group.dispatchEvent({type:'roofphotoready'}));
  if(!suppliedTexture){texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=8;}
  return {texture,region,owned:!suppliedTexture};
}

function groundLoop(raw,eaves,offset,ground,height) {
  const points=[],tops=[];
  for(let i=0;i<(raw?.length||0);i++){
    const p=raw[i];
    if(!Array.isArray(p)||p.length<2||!p.slice(0,2).every(Number.isFinite))continue;
    const q=scenePoint(p,offset),last=points.at(-1);
    if(last&&Math.hypot(q[0]-last[0],q[1]-last[1])<.004)continue;
    points.push(q);tops.push(number(eaves?.[i],ground+height));
  }
  if(points.length>2&&Math.hypot(points[0][0]-points.at(-1)[0],points[0][1]-points.at(-1)[1])<.004){points.pop();tops.pop();}
  return {points,tops,area:signedArea(points)};
}
function buildingRecord(raw,offset) {
  const ground=number(raw.ground_m,0),height=number(raw.height_m,0);
  const outer=groundLoop(raw.footprint,raw.eave_m,offset,ground,height);
  if(outer.points.length<3 || Math.abs(outer.area)<.32 || !raw.id)return null;
  const inner=(raw.holes||[]).map((h,i)=>groundLoop(h,raw.hole_eave_m?.[i],offset,ground,height)).filter(h=>Math.abs(h.area)>.02);
  const area=Math.abs(outer.area)-inner.reduce((s,h)=>s+Math.abs(h.area),0);
  if(area<.3)return null;
  const c=ringCentroid(outer.points).map(v=>v*Math.abs(outer.area));
  for(const h of inner){const center=ringCentroid(h.points);c[0]-=center[0]*Math.abs(h.area);c[1]-=center[1]*Math.abs(h.area);}
  const xs=outer.points.map(p=>p[0]),zs=outer.points.map(p=>p[1]);
  const id=raw.id, roof=raw.roof||{};
  const storeysMeasured=Number.isInteger(raw.storeys)&&raw.storeys>0;
  const storeys=storeysMeasured?raw.storeys:null;
  const info={id,displayId:raw.display_id||raw.displayId||raw.local_id||raw.localId||id,localId:raw.local_id||raw.localId||null,
    ring:outer.points,holes:inner.map(h=>h.points),ground,height,storeys,storeysMeasured,roofBasis:roof.basis||'lod1',
    roofColor:roof.color||null,footprintArea:area,center:c.map(v=>v/area),returnCount:roof.return_count||0};
  return {info,outer,inner,raw,roof,floors:storeys||Math.max(1,Math.round(height/3.0)),
    seed:hash(id),bounds:[Math.min(...xs),Math.min(...zs),Math.max(...xs),Math.max(...zs)]};
}

function bank(){return {position:[],color:[],uv:[],profile:[],owner:[],indices:[],id:0};}
function vertex(b,p,c,uv,profile) {
  b.position.push(p[0],p[1],p[2]);b.color.push(c.r,c.g,c.b);b.uv.push(uv[0],uv[1]);b.profile.push(profile);b.owner.push(b.id);
}
function panel(b,p,c,uv,profile=0) {
  const base=b.owner.length,color=typeof c==='string'?pigment(c):c;
  const tex=uv||[[0,0],[1,0],[1,1],[0,1]];
  p.forEach((v,i)=>vertex(b,v,color,tex[i],profile));
  b.indices.push(base,base+1,base+2,base,base+2,base+3);
}
function rectangle(b,s,u,y,d,w,h,c,profile=0) {
  const l=u-w/2,r=u+w/2;
  panel(b,[s.point(l,y,d),s.point(r,y,d),s.point(r,y+h,d),s.point(l,y+h,d)],c,null,profile);
}
// Open-backed folded metal, with a top, soffit, nose and end caps.
function shelf(b,s,u,y,d,w,h,projection,c) {
  const l=u-w/2,r=u+w/2,z=d+projection, pt=s.point;
  panel(b,[pt(l,y,z),pt(r,y,z),pt(r,y+h,z),pt(l,y+h,z)],c);
  panel(b,[pt(l,y+h,z),pt(r,y+h,z),pt(r,y+h,d),pt(l,y+h,d)],c);
  panel(b,[pt(l,y,d),pt(r,y,d),pt(r,y,z),pt(l,y,z)],c);
  panel(b,[pt(l,y,d),pt(l,y,z),pt(l,y+h,z),pt(l,y+h,d)],c);
  panel(b,[pt(r,y,z),pt(r,y,d),pt(r,y+h,d),pt(r,y+h,z)],c);
}

function wallSides(loop,ground,isHole) {
  const ring=loop.points, shape=ring.length, turn=[];
  // Survey eaves are sampled along each frontage. Keep that detail for the
  // wall mesh while recovering whole straight elevations for doors and sashes.
  for(let i=0;i<shape;i++){
    const a=ring[(i+shape-1)%shape],p=ring[i],b=ring[(i+1)%shape];
    const ax=p[0]-a[0],az=p[1]-a[1],bx=b[0]-p[0],bz=b[1]-p[1];
    const divisor=Math.hypot(ax,az)*Math.hypot(bx,bz);
    if(divisor>.00001&&(ax*bx+az*bz)/divisor<.9998)turn.push(i);
  }
  if(turn.length<3)return [];
  return turn.map((start,i)=>{
    const end=turn[(i+1)%turn.length],a=ring[start],b=ring[end],dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz);
    const sign=Math.sign(loop.area)*(isHole?-1:1),nx=sign*dz/len,nz=-sign*dx/len,tx=nz,tz=-nx;
    const cx=(a[0]+b[0])/2,cz=(a[1]+b[1])/2,eaves=[];
    for(let j=start;;j=(j+1)%shape){eaves.push(loop.tops[j]);if(j===end)break;}
    return {len,nx,nz,tx,tz,cx,cz,ground,isHole,height:Math.min(...eaves)-ground,
      point:(u,y,d)=>[cx+tx*u+nx*d,ground+y,cz+tz*u+nz*d]};
  });
}
function wallSurface(b,loop,isHole,instance,tone,style) {
  const sign=Math.sign(loop.area)*(isHole?-1:1),ground=instance.info.ground;
  let length=0;
  for(let i=0;i<loop.points.length;i++){
    const j=(i+1)%loop.points.length,a=loop.points[i],c=loop.points[j],dx=c[0]-a[0],dz=c[1]-a[1],span=Math.hypot(dx,dz);
    const z0=loop.tops[i],z1=loop.tops[j];
    const pts=[[a[0],ground,a[1]],[c[0],ground,c[1]],[c[0],z1,c[1]],[a[0],z0,a[1]]];
    const uv=[[length,0],[length+span,0],[length+span,z1-ground],[length,z0-ground]];
    if(sign>0){pts.reverse();uv.reverse();}
    panel(b,pts,tone,uv,style);length+=span;
  }
}

// A narrow folded fascia follows the sampled eave through every change in
// elevation. Mitering at the actual footprint corners closes the drip edge.
function eaveFlashing(b,loop,isHole,info) {
  const ring=loop.points,n=ring.length,sign=Math.sign(loop.area)*(isHole?-1:1);
  const normals=ring.map((p,i)=>{
    const q=ring[(i+1)%n],dx=q[0]-p[0],dz=q[1]-p[1],len=Math.hypot(dx,dz);
    return [sign*dz/len,-sign*dx/len];
  });
  const lip=info.roofBasis==='lod1'?.045:.09;
  const edges=ring.map((p,i)=>{
    const a=normals[(i+n-1)%n],c=normals[i],k=lip/Math.max(.52,1+a[0]*c[0]+a[1]*c[1]);
    return [p[0]+(a[0]+c[0])*k,p[1]+(a[1]+c[1])*k];
  });
  const tone=pigment(info.roofColor||'#777975').clone().lerp(pigment('#aaa89a'),.52);
  for(let i=0;i<n;i++){
    const j=(i+1)%n,a=ring[i],c=ring[j],p=edges[i],q=edges[j],y=loop.tops[i]-.009,t=loop.tops[j]-.009;
    const cap=[[a[0],y,a[1]],[c[0],t,c[1]],[q[0],t,q[1]],[p[0],y,p[1]]];
    const front=[[p[0],y-.080,p[1]],[q[0],t-.080,q[1]],[q[0],t,q[1]],[p[0],y,p[1]]];
    if(sign>0)front.reverse();else cap.reverse();
    panel(b,cap,tone);panel(b,front,tone);
  }
}
function outdoorClearance(side,own,records) {
  for(const d of [.8,1.65,2.8]){
    const x=side.cx+side.nx*d,z=side.cz+side.nz*d;
    for(const b of records){
      if(b===own)continue;
      const [minX,minZ,maxX,maxZ]=b.bounds;
      if(x>=minX&&x<=maxX&&z>=minZ&&z<=maxZ&&contains([x,z],b.info.ring)&&!b.info.holes.some(h=>contains([x,z],h)))return d;
    }
  }
  return 4;
}

function sash(banks,s,u,y,w,h,seed,obscure,guard) {
  const frame=interiorTint(sashColors,seed),bar=.044,paneW=w-2*bar;
  rectangle(banks.trim,s,u,y,.036,w,h,frame);
  const treatment=obscure?5:seed%5;
  rectangle(banks.glass,s,u,y+bar,.044,paneW,h-2*bar,interiorTint(glassColors,seed>>>4),treatment);
  if(w>1.03)rectangle(banks.trim,s,u+(seed%3-1)*.035,y+bar,.054,.034,h-2*bar,frame);
  shelf(banks.trim,s,u,y-.025,.012,w+.095,.033,.105,'#89897e');
  if(guard){
    const level=y+.87,wide=w+.15;
    shelf(banks.trim,s,u,level,.16,wide,.041,.045,frame);
    rectangle(banks.trim,s,u,y+.15,.181,wide,.028,frame);
    const n=Math.ceil(wide/.18);
    for(let i=0;i<=n;i++)rectangle(banks.trim,s,u-wide/2+i*wide/n,y+.15,.181,.021,level-y-.15,frame);
    for(const a of [-1,1])shelf(banks.trim,s,u+a*(wide/2-.025),level,.012,.035,.041,.185,frame);
  }
}
function entry(b,s,u,seed,clearance) {
  const width=seed%3===0?1.13:.94;
  rectangle(b,s,u,.13,.036,width,2.1,'#4d4b44');
  rectangle(b,s,u,.167,.045,width-.093,1.99,interiorTint(doorColors,seed));
  if(seed%3!==1)rectangle(b,s,u-width*.31,.39,.050,.115,1.54,'#a4a99c');
  shelf(b,s,u+width*.28,.97,.047,.025,.31,.05,'#aaa89b');
  shelf(b,s,u,2.30,.006,width+.36,.061,Math.min(.66,clearance*.35),'#767870');
  shelf(b,s,u,0,.005,width+.22,.13,Math.min(.43,clearance*.3),'#aca99a');
}
function articulation(banks,record,sides,records) {
  const {info,seed}=record,small=info.footprintArea<22||info.height<2.75;
  const viable=sides.filter(w=>w.len>2.3&&w.height>=2.2);
  for(const side of viable)side.clearance=outdoorClearance(side,record,records);
  const doorSide=viable.filter(s=>!s.isHole&&s.len>=3.2&&s.clearance>1).sort((a,b)=>(b.clearance*2+Math.min(b.len,13))-(a.clearance*2+Math.min(a.len,13)))[0];
  for(const [i,s] of viable.entries()){
    const local=(seed^Math.imul(i+1,0x27d4eb2d))>>>0,clearance=s.clearance;
    if(small){if(s===doorSide)entry(banks.trim,s,0,local,clearance);continue;}
    if(clearance<1&&s.len<4.1)continue;
    const broad=info.footprintArea>165 || record.floors>3;
    const floors=Math.min(record.floors,Math.max(1,Math.floor((s.height+.3)/2.35)),10);
    const spacing=Math.min(3.28,(s.height-.12)/floors);
    const count=Math.max(1,Math.floor((s.len-.55)/(broad?2.85:3.05)));
    const bay=(s.len-.38)/count,doorIndex=local%count;
    const end=s.len/2-.17;
    rectangle(banks.trim,s,0,.02,.014,s.len-.045,.24,'#a7a59b');
    if((broad||seed%4===0)&&s.len>4.5){
      for(let floor=1;floor<floors;floor++)shelf(banks.trim,s,0,floor*spacing+.035,.007,s.len-.03,.047,.045,'#b5b4a9');
    }
    for(let f=0;f<floors;f++)for(let j=0;j<count;j++){
      const unit=(local+f*43+j*29)>>>0,center=-end+bay*(j+.5);
      if(f===0&&s===doorSide&&j===doorIndex){entry(banks.trim,s,center,unit,clearance);continue;}
      if(!broad&&((unit>>>2)%11===0)&&count>1)continue;
      const obscure=clearance<1.2||(!broad&&unit%6===0);
      const guard=!obscure&&f===1&&clearance>2&&j===0&&s.len>=5&&unit%4===0;
      const w=Math.min(bay-.38,obscure?.74:guard?1.80:[1.20,1.40,1.64,1.82][(unit>>>3)%4]);
      const h=obscure?.73:guard?1.66:Math.min(1.26,spacing*.47);
      const y=f*spacing+(obscure?1.34:guard?.47:.92);
      if(w>.35&&y+h<s.height-.11)sash(banks,s,center,y,w,h,unit,obscure,guard);
    }
    if(s.len>5.5&&i%3===0&&clearance>1){
      const pipe=interiorTint(['#aaa89c','#b8b4a6','#8c9089'],local);
      shelf(banks.trim,s,end-.05,.23,.024,.055,s.height-.36,.065,pipe);
    }
  }
}

function measuredRoof(b,record,offset,axis) {
  const {roof,info}=record;
  const source=roof.vertices||[],triangles=roof.triangles||[];
  if(!triangles.length||!source.length||source.some(v=>!Array.isArray(v)||v.length<3||!v.every(Number.isFinite)))return false;
  const t=typeof triangles[0]==='number'?triangles:triangles.flat();
  const indices=[],steps=[];
  for(let i=0;i+2<t.length;i+=3){
    const a=source[t[i]],c=source[t[i+1]],d=source[t[i+2]];
    if(!a||!c||!d)continue;
    const signed=(c[0]-a[0])*(d[1]-a[1])-(c[1]-a[1])*(d[0]-a[0]);
    if(Math.abs(signed)>.00001){
      indices.push(t[i],signed>0?t[i+1]:t[i+2],signed>0?t[i+2]:t[i+1]);
    }else{
      const verticalArea=Math.hypot((c[1]-a[1])*(d[2]-a[2])-(c[2]-a[2])*(d[1]-a[1]),
        (c[2]-a[2])*(d[0]-a[0])-(c[0]-a[0])*(d[2]-a[2]));
      if(verticalArea>.00001)steps.push(t[i],t[i+1],t[i+2]);
    }
  }
  if(!indices.length)return false;
  const base=b.owner.length,tone=pigment(info.roofColor||'#737572'),profile=roof.basis==='lod1'?0:1;
  for(const [east,north,up] of source){
    const x=offset.x+east,z=offset.z-north;
    vertex(b,[x,up,z],tone,[x*axis.tx+z*axis.tz,x*axis.nx+z*axis.nz],profile);
  }
  for(const i of indices)b.indices.push(base+i);
  // Discontinuous roof levels have surveyed vertical faces. Separate these
  // vertices so the wall normals remain sharp where the lower roof meets them.
  const stepTone=tone.clone().lerp(pigment('#a5a397'),.48);
  for(const i of steps){
    const [east,north,up]=source[i],x=offset.x+east,z=offset.z-north;
    b.indices.push(b.owner.length);
    vertex(b,[x,up,z],stepTone,[x*axis.tx+z*axis.tz,up],-1);
  }
  return true;
}
function planarRoof(b,record) {
  const {info,outer,inner}=record,tone=pigment(info.roofColor||'#777975');
  const loops=[outer,...inner];
  const outline=loops.map(l=>l.points.map(([x,z])=>new THREE.Vector2(x,-z)));
  const base=b.owner.length;
  for(const loop of loops)for(const [i,[x,z]] of loop.points.entries())vertex(b,[x,loop.tops[i],z],tone,[x,z],0);
  for(const [a,c,d] of THREE.ShapeUtils.triangulateShape(outline[0],outline.slice(1)))b.indices.push(base+a,base+c,base+d);
  info.roofBasis='lod1';
}

function surfacesMaterial(kind,photo) {
  const mat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:kind==='glass'?.32:kind==='trim'?.7:.90,metalness:kind==='glass'?.16:kind==='trim'?.14:.025,
    side:kind==='roof'?THREE.DoubleSide:THREE.FrontSide});
  if(kind==='trim')return mat;
  const aerial=kind==='roof'&&photo;
  const textureReady={value:0};
  if(aerial){
    mat.onBeforeRender=()=>{textureReady.value=photo.texture.image?.width?1:0;};
    if(photo.owned)mat.addEventListener('dispose',()=>photo.texture.dispose());
  }
  mat.customProgramCacheKey=()=>`setagaya-neighborhood-${kind}-${aerial?'ortho':'plain'}-v2`;
  mat.onBeforeCompile=shader=>{
    shader.vertexShader='attribute float localProfile; varying float vSiteProfile; varying vec2 vSurfaceUV; varying vec3 vSitePoint;\n'+shader.vertexShader.replace('#include <project_vertex>',`#include <project_vertex>
      vSurfaceUV=uv; vSiteProfile=localProfile; vSitePoint=(modelMatrix*vec4(transformed,1.)).xyz;`);
    if(aerial)Object.assign(shader.uniforms,{roofPhoto:{value:photo.texture},roofPhotoRegion:{value:photo.region},roofPhotoReady:textureReady});
    shader.fragmentShader=(aerial?'uniform sampler2D roofPhoto; uniform vec4 roofPhotoRegion; uniform float roofPhotoReady;\n':'')+`varying float vSiteProfile; varying vec2 vSurfaceUV; varying vec3 vSitePoint;
      float revealLine(float position,float width){
        float gradient=max(.001,fwidth(position));
        return (1.-smoothstep(width,width+gradient,abs(fract(position+.5)-.5)))*(1.-smoothstep(.28,1.0,gradient));
      }\n`+shader.fragmentShader;
    const formula=kind==='roof'?`
      ${aerial?`
      vec2 orthoUV=vec2(vSitePoint.x-roofPhotoRegion.x,roofPhotoRegion.y-vSitePoint.z)*roofPhotoRegion.zw;
      vec2 margin=min(orthoUV,1.-orthoUV);
      float coverage=smoothstep(0.,.002,min(margin.x,margin.y));
      // The sRGB texture sampler and vertex pigment both return linear RGB.
      // Mix the ortho against the median once, before the daylight pass.
      vec3 original=texture2D(roofPhoto,clamp(orthoUV,0.,1.)).rgb;
      diffuseColor.rgb=mix(diffuseColor.rgb,original,coverage*roofPhotoReady*(vSiteProfile<-.5?0.:vSiteProfile>.5?.31:.84));
      `:''}
      if(vSiteProfile>.5){
        vec2 ddx=dFdx(vSurfaceUV),ddy=dFdy(vSurfaceUV);
        float hx=dFdx(vSitePoint.y),hy=dFdy(vSitePoint.y);
        vec2 fall=vec2(hx*ddy.y-hy*ddx.y,hy*ddx.x-hx*ddy.x);
        float along=smoothstep(-.16,.16,(abs(fall.y)-abs(fall.x))/(length(fall)+.00001));
        float row=mix(revealLine(vSurfaceUV.x/.35,.018),revealLine(vSurfaceUV.y/.35,.018),along);
        diffuseColor.rgb *= 1.-.13*row;
      }`:kind==='walls'?`
      float course=revealLine(vSurfaceUV.y/.455,.009);
      float panelJoint=revealLine((vSurfaceUV.x+mod(floor(vSurfaceUV.y/.455),2.)*1.42)/3.03,.002);
      if(vSiteProfile>.5)diffuseColor.rgb *= 1.-.15*course-.075*panelJoint;
      diffuseColor.rgb *= mix(.82,1.,smoothstep(.04,.66,vSurfaceUV.y));
      `:`
      vec2 uv=vSurfaceUV;
      vec3 room=diffuseColor.rgb*mix(.59,.96,uv.y);
      float paneEdge = min(uv.x,1.-uv.x);
      if(vSiteProfile<.5){
        float fabric=1.-smoothstep(.21,.225,paneEdge);
        float fold=sin(uv.x*91.)*(1.-smoothstep(.50,2.4,fwidth(uv.x*91.)));
        room=mix(room,vec3(.45,.42,.35)*(.90+.10*fold),fabric);
      }else if(vSiteProfile<2.5){
        float drop=vSiteProfile<1.5?.70:.44;
        room=mix(room,vec3(.46,.44,.38)*(1.-.14*revealLine(uv.y*9.,.035)),smoothstep(drop,drop+.012,uv.y));
      }else if(vSiteProfile>4.5){room=vec3(.39,.43,.40)*(.86+.14*uv.y);}
      vec3 n=inverseTransformDirection(normalize(vNormal),viewMatrix);
      vec3 ray=reflect(normalize(vSitePoint-cameraPosition),n);
      float across=dot(vSitePoint.xz+ray.xz*6.,vec2(n.z,-n.x));
      float skyline=smoothstep(.27,.34,ray.y+.33*(uv.y-.5)+.26+.07*sin(across*1.2));
      diffuseColor.rgb=mix(room,vec3(.48,.56,.59),.12+.27*skyline);
      `;
    shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>\n${formula}`);
  };
  return mat;
}
function addBatch(group,b,kind,name,photo) {
  if(!b.indices.length)return;
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(b.position,3));
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(b.color,3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute(b.uv,2));
  geometry.setAttribute('localProfile',new THREE.Float32BufferAttribute(b.profile,1));
  const OwnerAttribute=group.userData.buildings.length>65535?THREE.Uint32BufferAttribute:THREE.Uint16BufferAttribute;
  geometry.setAttribute('buildingIndex',new OwnerAttribute(b.owner,1));
  geometry.setIndex(b.indices);geometry.computeVertexNormals();geometry.computeBoundingSphere();
  const mesh=new THREE.Mesh(geometry,surfacesMaterial(kind,photo));
  mesh.name=name;mesh.castShadow=kind!=='glass';mesh.receiveShadow=true;
  group.add(mesh);
}

export function buildNeighborhoodBuildings(block,offset={x:0,z:0},selectedId,orthoTexture=null) {
  const group=new THREE.Group();
  group.name='Surveyed neighborhood buildings';group.userData.buildings=[];
  const records=(block?.buildings||[]).map(raw=>buildingRecord(raw,offset)).filter(Boolean);
  const banks={walls:bank(),roof:bank(),trim:bank(),glass:bank()};
  for(const record of records){
    if(record.info.id===selectedId)continue;
    const index=group.userData.buildings.length;
    for(const b of Object.values(banks))b.id=index;
    group.userData.buildings.push(record.info);
    const {seed,outer,inner,info}=record;
    const tone=interiorTint(wallColors,seed),siding=info.height<13&&seed%5<3?1:0;
    wallSurface(banks.walls,outer,false,record,tone,siding);
    eaveFlashing(banks.trim,outer,false,info);
    const sides=wallSides(outer,info.ground,false);
    const main=sides.reduce((longest,s)=>s.len>longest.len?s:longest,{len:0,tx:1,tz:0,nx:0,nz:1});
    for(const h of inner){
      wallSurface(banks.walls,h,true,record,tone,siding);
      eaveFlashing(banks.trim,h,true,info);
      sides.push(...wallSides(h,info.ground,true));
    }
    if(!measuredRoof(banks.roof,record,offset,main))planarRoof(banks.roof,record);
    articulation(banks,record,sides,records);
  }
  const photo=banks.roof.indices.length?registerRoofPhoto(block,offset,group,orthoTexture):null;
  for(const [key,name] of Object.entries({walls:'Surveyed block · wall envelopes',roof:'Surveyed block · roofs',trim:'Illustrative block · joinery and metalwork',glass:'Illustrative block · windows'})){
    addBatch(group,banks[key],key,name,photo);
  }
  return group;
}

export function pickNeighborhoodBuilding(group,raycaster) {
  if(!group?.visible || !group.userData.buildings?.length)return null;
  for(let p=group.parent;p;p=p.parent)if(!p.visible)return null;
  for(const hit of raycaster.intersectObjects(group.children,false)){
    if(!hit.object.visible || !hit.face)continue;
    const owner=hit.object.geometry.getAttribute('buildingIndex');
    const building=owner&&group.userData.buildings[owner.getX(hit.face.a)];
    if(building)return {building,distance:hit.distance};
  }
  return null;
}
