import * as THREE from 'three';

// Modeled finish dimensions in metres. The surveyed roof remains the reference plane.
const tileWidth = .91;
const exposure = .182;
const up = new THREE.Vector3(0, 1, 0);
const keyOf = p => [p.x, p.y, p.z].map(v => Math.round(v * 1000)).join(',');

function faceFrom(points) {
  const ring = [];
  for (const p of points) {
    if (!p?.isVector3 || ![p.x, p.y, p.z].every(Number.isFinite)) return null;
    if (!ring.length || ring.at(-1).distanceToSquared(p) > 1e-8) ring.push(p);
  }
  if (ring.length > 2 && ring[0].distanceToSquared(ring.at(-1)) < 1e-8) ring.pop();
  if (ring.length < 3) return null;
  const center = ring.reduce((sum, p) => sum.add(p), new THREE.Vector3()).multiplyScalar(1 / ring.length);
  const normal = new THREE.Vector3();
  for (let i = 0; i < ring.length; ++i) {
    normal.add(new THREE.Vector3().crossVectors(ring[i].clone().sub(center), ring[(i + 1) % ring.length].clone().sub(center)));
  }
  if (normal.lengthSq() < 1e-9) return null;
  normal.normalize();
  if (normal.y < 0) normal.negate();
  if (normal.y < .1) return null;
  let across = new THREE.Vector3().crossVectors(up, normal);
  if (across.lengthSq() < 1e-8) across = ring[1].clone().sub(ring[0]);
  across.normalize();
  const uphill = new THREE.Vector3().crossVectors(normal, across).normalize();
  const flat = ring.map(p => {
    const d = p.clone().sub(center);
    return new THREE.Vector2(d.dot(across), d.dot(uphill));
  });
  if (THREE.ShapeUtils.isClockWise(flat)) flat.reverse();
  function onRoof(p, height) {
    return center.clone().addScaledVector(across, p.x).addScaledVector(uphill, p.y).addScaledVector(normal, height);
  }
  return {ring, center, normal, flat, onRoof};
}

function batch() {
  return {positions: [], colors: [], uvs: []};
}

function triangle(output, a, b, c, color, uv) {
  for (const p of [a,b,c]) {
    output.positions.push(p.x,p.y,p.z);
    output.colors.push(color.r,color.g,color.b);
  }
  if (uv) for (const st of uv) output.uvs.push(st.x,st.y);
}

function strip(output, a,b,c,d, color) {
  triangle(output,a,b,c,color);
  triangle(output,a,c,d,color);
}

function finishBatch(group, data, name, options) {
  if (!data.positions.length) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(data.positions,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(data.colors,3));
  if (data.uvs.length) geo.setAttribute('uv',new THREE.Float32BufferAttribute(data.uvs,2));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const material = new THREE.MeshStandardMaterial({vertexColors:true,side:THREE.DoubleSide,...options});
  if (options.map) material.addEventListener('dispose',()=>options.map.dispose());
  const mesh = new THREE.Mesh(geo,material);
  mesh.name = name; mesh.castShadow = mesh.receiveShadow = true;
  group.add(mesh);
}

function mineralGrain() {
  // A tileable mineral grain; the staggered joints and sprung lower lips are actual geometry.
  const size=128, data=new Uint8Array(size*size*4);
  let seed=821973;
  for (let i=0;i<data.length;i+=4) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const n=seed/4294967296;
    const value=180+Math.round(62*n)+(n>.96?11:0);
    data[i]=data[i+1]=data[i+2]=value; data[i+3]=255;
  }
  const texture=new THREE.DataTexture(data,size,size,THREE.RGBAFormat);
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  texture.magFilter=THREE.LinearFilter;
  texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps=true;texture.anisotropy=4;texture.needsUpdate=true;
  return texture;
}

// Clip a convex survey face (or one triangle of a concave face) to the individual slate.
function clip(poly, axis, value, sign) {
  if (!poly.length) return poly;
  const result=[];
  let a=poly.at(-1),da=(a[axis]-value)*sign;
  for (const b of poly) {
    const db=(b[axis]-value)*sign;
    if ((da>0)!==(db>0)) result.push(a.clone().lerp(b,da/(da-db)));
    if (db>0) result.push(b);
    a=b;da=db;
  }
  return result;
}

function convexPieces(flat) {
  let turn=0;
  for(let i=0;i<flat.length;i++) {
    const a=flat[i],b=flat[(i+1)%flat.length],c=flat[(i+2)%flat.length];
    const cross=(b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x);
    if(Math.abs(cross)<1e-8)continue;
    if(turn && turn*cross<0) return THREE.ShapeUtils.triangulateShape(flat,[]).map(indices=>indices.map(i=>flat[i]));
    turn=cross;
  }
  return [flat];
}

function slateCourses(face, index, output, substrate) {
  const {flat,onRoof}=face;
  const base=new THREE.Color('#3c4243'),slate=new THREE.Color('#566167');
  for (const [a,b,c] of THREE.ShapeUtils.triangulateShape(flat,[])) {
    triangle(substrate,onRoof(flat[a],.003),onRoof(flat[b],.003),onRoof(flat[c],.003),base);
  }
  const minX=Math.min(...flat.map(p=>p.x)),maxX=Math.max(...flat.map(p=>p.x));
  const minY=Math.min(...flat.map(p=>p.y)),maxY=Math.max(...flat.map(p=>p.y));
  const pieces=convexPieces(flat);
  let count=0;
  for(let row=0;minY+row*exposure<maxY;row++){
    const y=minY+row*exposure,offset=(row%2)*tileWidth/2;
    for(let col=0;minX-offset+col*tileWidth<maxX;col++){
      const x=minX-offset+col*tileWidth;
      let placed=false;
      const hash=(Math.imul(row+23,2246822519)^Math.imul(col+11,3266489917)^Math.imul(index+2,668265263))>>>0;
      const tone=slate.clone().multiplyScalar(.87+((hash^(hash>>>13))>>>0)/4294967296*.26);
      for(const piece of pieces){
        let tile=clip(piece,'x',x+.0025,1);
        tile=clip(tile,'x',x+tileWidth-.0025,-1);
        tile=clip(tile,'y',y+.0018,1);
        tile=clip(tile,'y',y+exposure-.0018,-1);
        if(tile.length<3 || Math.abs(THREE.ShapeUtils.area(tile))<.000014)continue;
        placed=true;
        const upper=tile.map(p=>onRoof(p,.015-.006*(p.y-y)/exposure));
        for(let i=1;i<tile.length-1;i++) {
          const corners=[tile[0],tile[i],tile[i+1]].map(q=>new THREE.Vector2(q.x*3.7,q.y*3.7));
          triangle(output,upper[0],upper[i],upper[i+1],tone,corners);
        }
        const lip=tone.clone().multiplyScalar(.62);
        for(let i=0;i<tile.length;i++){
          const j=(i+1)%tile.length;
          if(Math.abs(tile[i].y-y-.0018)>.00001||Math.abs(tile[j].y-y-.0018)>.00001)continue;
          strip(substrate,onRoof(tile[i],.003),onRoof(tile[j],.003),upper[j],upper[i],lip);
        }
      }
      if(placed)count++;
    }
  }
  return count;
}

function edgesFor(faces) {
  const edges=new Map();
  for(const face of faces) for(let i=0;i<face.ring.length;i++){
    const a=face.ring[i],b=face.ring[(i+1)%face.ring.length],ka=keyOf(a),kb=keyOf(b);
    const key=ka<kb?ka+'|'+kb:kb+'|'+ka;
    if(!edges.has(key))edges.set(key,{a,b,faces:[]});
    edges.get(key).faces.push(face);
  }
  return [...edges.values()];
}

function foldedCap(edge, output) {
  const {a,b,faces}=edge,along=b.clone().sub(a).normalize(),mid=a.clone().lerp(b,.5);
  const crest=faces[0].normal.clone().add(faces[1].normal).normalize();
  const zinc=new THREE.Color('#596368'),fold=new THREE.Color('#495359'),seam=new THREE.Color('#778082');
  for(const face of faces.slice(0,2)){
    const inward=new THREE.Vector3().crossVectors(face.normal,along).normalize();
    if(inward.dot(face.center.clone().sub(mid))<0)inward.negate();
    const section=(p,w,h)=>p.clone().addScaledVector(inward,w).addScaledVector(face.normal,h);
    const ridge=(p)=>p.clone().addScaledVector(crest,.020);
    strip(output,ridge(a),ridge(b),section(b,.115,.014),section(a,.115,.014),zinc);
    strip(output,section(a,.115,.014),section(b,.115,.014),section(b,.136,.009),section(a,.136,.009),fold);
    const length=a.distanceTo(b),segments=Math.ceil(length/1.6);
    for(let i=1;i<segments;i++){
      const p=a.clone().lerp(b,i/segments),q=p.clone().addScaledVector(along,.014);
      strip(output,ridge(p).addScaledVector(crest,.0017),ridge(q).addScaledVector(crest,.0017),
        section(q,.127,.016),section(p,.127,.016),seam);
    }
  }
}

function eaveFrame(edge) {
  const {a,b}=edge,center=edge.faces[0].center;
  const outward=new THREE.Vector3(-(b.z-a.z),0,b.x-a.x).normalize();
  if(outward.dot(a.clone().lerp(b,.5).sub(center))<0)outward.negate();
  return outward;
}

function perimeterTrim(edges,trim,metal) {
  const joints=new Map();
  for(const edge of edges){
    edge.outward=eaveFrame(edge);
    for(const p of [edge.a,edge.b]){
      const key=keyOf(p);
      if(!joints.has(key))joints.set(key,new THREE.Vector3());
      joints.get(key).add(edge.outward);
    }
  }
  const fascia=new THREE.Color('#a3a497'),soffit=new THREE.Color('#c2c1b2'),hem=new THREE.Color('#6f7675');
  const zinc=new THREE.Color('#839090'),rim=new THREE.Color('#9da6a4'),strap=new THREE.Color('#606e70');
  for(const edge of edges){
    const {a,b,outward}=edge;
    const miter=p=>{
      const direction=joints.get(keyOf(p)).clone().normalize();
      return direction.multiplyScalar(1/Math.max(.54,direction.dot(outward)));
    };
    const ma=miter(a),mb=miter(b);
    const p=(t,offset,drop)=>a.clone().lerp(b,t).addScaledVector(ma.clone().lerp(mb,t),offset).addScaledVector(up,-drop);
    const ribbon=(bank,u,v,color,t=0,end=1)=>strip(bank,p(t,...u),p(end,...u),p(end,...v),p(t,...v),color);
    ribbon(trim,[.006,-.002],[.006,.155],fascia);
    ribbon(trim,[.006,.155],[-.145,.155],soffit);
    ribbon(trim,[-.095,.155],[-.113,.1555],hem);
    ribbon(metal,[-.026,-.005],[.024,-.005],hem);
    ribbon(metal,[.024,-.005],[.030,.023],hem);
    const radius=.058,axis=.077,depth=.048,sides=10;
    const arc=(theta,r)=>[axis-r*Math.cos(theta),depth+r*Math.sin(theta)];
    for(let j=0;j<sides;j++){
      ribbon(metal,arc(j*Math.PI/sides,radius),arc((j+1)*Math.PI/sides,radius),zinc);
    }
    // Rolled outer lip and hemmed back edge of the half-round channel.
    for(const offset of [axis-radius,axis+radius]){
      for(let j=0;j<7;j++){
        const lip=k=>[offset+.005*Math.cos(k*2*Math.PI/7),depth+.005*Math.sin(k*2*Math.PI/7)];
        ribbon(metal,lip(j),lip(j+1),rim);
      }
    }
    const length=a.distanceTo(b);
    for(let at=.34;at<length-.15;at+=.72){
      for(let j=0;j<sides;j++){
        ribbon(metal,arc(j*Math.PI/sides,radius+.0028),arc((j+1)*Math.PI/sides,radius+.0028),strap,
          (at-.011)/length,(at+.011)/length);
      }
    }
  }
}

export function addHouseRoof(group,roofRings) {
  const existing=group.children.find(child=>child.name==='Architectural roof finish');
  if(existing)return existing;
  const faces=(roofRings||[]).filter(Array.isArray).map(faceFrom).filter(Boolean);
  if(!faces.length)return null;
  const surface=batch(),under=batch(),caps=batch(),trim=batch(),metal=batch();
  const count=faces.reduce((sum,face,i)=>sum+slateCourses(face,i,surface,under),0);
  const edges=edgesFor(faces), shared=edges.filter(e=>e.faces.length===2), perimeter=edges.filter(e=>e.faces.length===1);
  shared.forEach(e=>foldedCap(e,caps));perimeterTrim(perimeter,trim,metal);
  const finish=new THREE.Group();finish.name='Architectural roof finish';
  finish.userData={facetCount:faces.length,shingleCount:count,sharedSeamCount:shared.length,
    perimeterLengthM:perimeter.reduce((n,e)=>n+e.a.distanceTo(e.b),0),basis:'Modeled architectural finish on survey roof planes'};
  const grain=mineralGrain();
  finishBatch(finish,surface,'Slate courses',{roughness:.85,metalness:.02,map:grain,bumpMap:grain,bumpScale:.0013});
  finishBatch(finish,under,'Slate laps and underlayment',{roughness:.97,metalness:0});
  finishBatch(finish,caps,'Folded ridge and hip caps',{roughness:.53,metalness:.42});
  finishBatch(finish,trim,'Fascia and soffits',{roughness:.79,metalness:.05});
  finishBatch(finish,metal,'Half-round gutters',{roughness:.46,metalness:.48});
  group.add(finish);
  return finish;
}
