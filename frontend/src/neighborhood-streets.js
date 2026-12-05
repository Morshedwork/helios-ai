import * as THREE from 'three';

const PHOTO = '/assets/setagaya-gsi-aerial.jpg';

// Terrain, street vertices and building footprints share one local ENU frame.
function groundSampler({ bounds, terrain }) {
  const [west, south] = bounds;
  const { step, cols, rows, heights_cm: heights } = terrain;
  return (e, n) => {
    const x = THREE.MathUtils.clamp((e - west) / step, 0, cols - 1);
    const y = THREE.MathUtils.clamp((n - south) / step, 0, rows - 1);
    const i = Math.min(Math.floor(x), cols - 2), j = Math.min(Math.floor(y), rows - 2);
    const u = x - i, v = y - j, k = j * cols + i;
    const a = heights[k], b = heights[k + 1], c = heights[k + cols], d = heights[k + cols + 1];
    return .01 * (v <= u ? a + (b - a) * u + (d - b) * v : a + (d - c) * u + (c - a) * v);
  };
}

function photoProjection(data) {
  const [lat, lon] = data.origin;
  const phi = THREE.MathUtils.degToRad(lat);
  const latitudeScale = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
  const longitudeScale = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
  const [south, west, north, east] = data.photo_bounds;
  return (e, n) => [(lon + e / longitudeScale - west) / (east - west), (lat + n / latitudeScale - south) / (north - south)];
}

function groundMesh(name, points, indices, height, project, material, lift = 0) {
  const positions = [], uvs = [], grainUvs = [], faces = [];
  for (const [e,n] of points) {
    positions.push(e, height(e,n) + lift, -n);
    uvs.push(...project(e,n));
    grainUvs.push(e / 2.4, n / 2.4);
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    const [x,y] = points[a], [x1,y1] = points[b], [x2,y2] = points[c];
    const cross = (x1 - x) * (y2 - y) - (y1 - y) * (x2 - x);
    if (Math.abs(cross) > 0.000001) faces.push(a, cross > 0 ? b : c, cross > 0 ? c : b);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('uv1', new THREE.Float32BufferAttribute(grainUvs, 2));
  geom.setIndex(faces);
  geom.computeVertexNormals();
  const mesh = new THREE.Mesh(geom, material);
  mesh.name = name;
  mesh.receiveShadow = true;
  return mesh;
}

function gridPoints(data) {
  const {rows, cols, step} = data.terrain;
  const [w,s] = data.bounds;
  const points = [], indices = [];
  for (let j=0; j<rows; j++) {
    for (let i=0; i<cols; i++) {
      points.push([w + i*step, s + j*step]);
      const k = j*cols+i;
      if (j+1 < rows && i+1 < cols) indices.push(k,k+1,k+cols+1,k,k+cols+1,k+cols);
    }
  }
  return {points, indices};
}

function orthoExtent(data, project) {
  const [u0,v0]=project(0,0), [u1,v1]=project(1,1);
  return [-u0/(u1-u0),-v0/(v1-v0),(1-u0)/(u1-u0),(1-v0)/(v1-v0)];
}

// The inner perimeter uses exactly the same 4 m vertices and elevations as the central survey.
// Only the far edge fades so oblique views keep distant aerial context without a hard map border.
function surroundingGround(data, height, project, material) {
  const center=data.bounds, outer=orthoExtent(data,project), {cols,rows}=data.terrain;
  const steps=[[0,0,1,0,cols-1],[1,0,1,1,rows-1],[1,1,0,1,cols-1],[0,1,0,0,rows-1]];
  const pairs=[];
  const onBox=([w,s,e,n],u,v)=>[THREE.MathUtils.lerp(w,e,u),THREE.MathUtils.lerp(s,n,v)];
  for (const [a,b,c,d,count] of steps) {
    for (let i=0;i<count;i++) {
      const u=THREE.MathUtils.lerp(a,c,i/count),v=THREE.MathUtils.lerp(b,d,i/count);
      const inner=onBox(center,u,v).map((value,axis)=>center[axis]+
        Math.round((value-center[axis])/data.terrain.step)*data.terrain.step);
      pairs.push([inner,onBox(outer,u,v)]);
    }
  }
  const points=[], faces=[], colors=[];
  const bands=18, width=pairs.length;
  for (let layer=0;layer<=bands;layer++) {
    const t=layer/bands;
    const opacity=1-THREE.MathUtils.smoothstep(t,.68,.99);
    for (let i=0;i<width;i++) {
      const [a,b]=pairs[i];
      points.push([THREE.MathUtils.lerp(a[0],b[0],t),THREE.MathUtils.lerp(a[1],b[1],t)]);
      colors.push(1,1,1,opacity);
      if (layer<bands) {
        const k=layer*width+i,next=layer*width+(i+1)%width;
        faces.push(k,next,next+width,k,next+width,k+width);
      }
    }
  }
  const mesh=groundMesh('Surrounding GSI orthophoto',points,faces,height,project,material);
  mesh.geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,4));
  mesh.renderOrder=-1;
  return mesh;
}

function peripheralBuildings(records, height, project, roofMaterial) {
  const roofPos=[], roofUV=[], wallPos=[], wallColors=[];
  for (const building of records) {
    const rings=[building.ring,...building.holes];
    const loops=rings.map(r=>r.map(([e,n])=>new THREE.Vector2(e,n)));
    const faces=THREE.ShapeUtils.triangulateShape(loops[0],loops.slice(1));
    const points=loops.flat();
    for (const tri of faces) {
      const [a,b,c]=tri.map(i=>points[i]);
      const facing=(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
      for (const p of facing>=0?[a,b,c]:[a,c,b]) {
        roofPos.push(p.x,building.top,-p.y); roofUV.push(...project(p.x,p.y));
      }
    }
    for (const ring of rings) {
      for (let i=0;i<ring.length;i++) {
        const a=ring[i], b=ring[(i+1)%ring.length];
        const a0=Math.min(building.base-.06,height(...a)-.18), b0=Math.min(building.base-.06,height(...b)-.18);
        const c=Math.min(.61,.49+Math.abs(b[0]-a[0])*.005);
        for (const [p,h,f] of [[a,a0,.85],[b,b0,.85],[b,building.top,1],[a,a0,.85],[b,building.top,1],[a,building.top,1]]) {
          wallPos.push(p[0],h,-p[1]);wallColors.push(c*f,c*f*.99,c*f*.965);
        }
      }
    }
  }
  const geom=(positions)=>{
    const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    g.computeVertexNormals();return g;
  };
  const rg=geom(roofPos),wg=geom(wallPos);
  rg.setAttribute('uv',new THREE.Float32BufferAttribute(roofUV,2));
  wg.setAttribute('color',new THREE.Float32BufferAttribute(wallColors,3));
  const roofs=new THREE.Mesh(rg,roofMaterial),walls=new THREE.Mesh(wg,new THREE.MeshStandardMaterial({
    color:0xffffff,vertexColors:true,roughness:1,side:THREE.DoubleSide
  }));
  roofs.name='Surrounding PLATEAU LoD1 roofs';walls.name='Surrounding PLATEAU LoD1 walls';
  roofs.receiveShadow=walls.receiveShadow=true;
  return [roofs,walls];
}

// Small surface aggregate belongs to the material, independent of map scale and camera distance.
function aggregateTexture() {
  const size = 64, image = new Uint8Array(size * size * 4);
  let state = 13765179;
  for (let i=0; i<image.length; i+=4) {
    state = (Math.imul(1664525,state) + 1013904223) >>> 0;
    const intensity = 84 + (state >>> 25);
    image.set([intensity,intensity,intensity,255],i);
  }
  const texture = new THREE.DataTexture(image, size, size);
  texture.channel = 1;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function edgeGeometry(runs, height, project) {
  const points = [], triangles = [], colors = [];
  let distance = 0;
  // Shallow concrete channels follow only the outside of contiguous road surfaces.
  const addStrip = (a,b,halfWidth, shade) => {
    const de=b[0]-a[0], dn=b[1]-a[1], length=Math.hypot(de,dn);
    if (length < .02) return;
    const e = -dn * halfWidth / length, n = de * halfWidth / length;
    const index = points.length;
    points.push([a[0]+e,a[1]+n], [a[0]-e,a[1]-n], [b[0]-e,b[1]-n], [b[0]+e,b[1]+n]);
    triangles.push(index,index+1,index+2,index,index+2,index+3);
    for (let j=0; j<4; j++) colors.push(shade, shade*.98, shade*.94);
  };
  for (const line of runs) {
    for (let i = 1; i < line.length; i++) {
      const a=line[i-1], b=line[i], length=Math.hypot(b[0]-a[0],b[1]-a[1]);
      if (length < .03) continue;
      const sections = Math.ceil(length / 1.35);
      for (let j=0; j<sections; j++) {
        const p=j/sections, q=Math.max(p, (j+1)/sections-.018/length);
        const along = t => [THREE.MathUtils.lerp(a[0],b[0],t),THREE.MathUtils.lerp(a[1],b[1],t)];
        addStrip(along(p),along(q),.088,.43+.04*Math.sin(distance*9.4));
        distance+=length/sections;
      }
    }
  }
  const mat = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.96,polygonOffset:true,polygonOffsetFactor:-2});
  const mesh=groundMesh('Illustrated concrete edge drains',points,triangles,height,project,mat,.055);
  mesh.geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  return mesh;
}

function contains(ring, x, y) {
  let inside = false;
  for (let i=0,j=ring.length-1; i<ring.length; j=i++) {
    const [a,b]=ring[i], [c,d]=ring[j];
    if ((b>y)!==(d>y) && x<(c-a)*(y-b)/(d-b)+a) inside=!inside;
  }
  return inside;
}

function vegetation(data, height, buildings, group) {
  const footprints = buildings.map(b => Array.isArray(b) ? {footprint:b} : b)
    .filter(b=>Array.isArray(b?.footprint));
  const trees = data.trees.filter(t => !footprints.some(b =>
    contains(b.footprint,t.east,t.north) && !(b.holes || []).some(h=>contains(h,t.east,t.north))
  ));
  const high = trees.filter(t=>t.height_m>1.5);
  const leaf = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1,1),
    new THREE.MeshStandardMaterial({color:0xffffff,roughness:1}),trees.length*6);
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(.72,1,1,7),
    new THREE.MeshStandardMaterial({color:0x695b47,roughness:1}),high.length);
  const matrix = new THREE.Object3D(), color = new THREE.Color();
  let crown=0, stem=0;
  for (const t of trees) {
    const {east:e,north:n,radius_m:r,height_m:h} = t;
    const tall = h>1.5, base = height(e,n), observed = h || Math.min(.65,r*.36);
    const radius = Math.min(r, tall ? observed*.57 : r);
    const form = THREE.MathUtils.euclideanModulo(Math.sin(e*19.21+n*6.51)*7023,1)*Math.PI*2;
    if (tall) {
      const trunkHeight=observed*.63, trunkRadius=Math.min(.22,Math.max(.038,radius*.08));
      matrix.position.set(e,base+trunkHeight*.5,-n);
      matrix.rotation.set(0,form,0);matrix.scale.set(trunkRadius,trunkHeight,trunkRadius);matrix.updateMatrix();
      trunks.setMatrixAt(stem++,matrix.matrix);
    }
    for (let j=0; j<6; j++) {
      const center=j===0, a=form+j*2*Math.PI/5;
      const spread=center?0:radius*.39;
      const width=radius*(center?.74:.57);
      const vertical=observed*(tall?(center?.37:.25):(center?.45:.30));
      const altitude=observed*(tall?(center?.63:.55+.065*Math.sin(a)):(center?.55:.48));
      matrix.position.set(e+spread*Math.cos(a),base+altitude,-n+spread*Math.sin(a));
      matrix.rotation.set(.08*Math.sin(a),a,.08*Math.cos(a));
      matrix.scale.set(width,vertical,width*(.91+.08*Math.sin(a)));matrix.updateMatrix();
      leaf.setMatrixAt(crown,matrix.matrix);
      color.setRGB(t.color[0]/255,t.color[1]/255,t.color[2]/255,THREE.SRGBColorSpace).multiplyScalar(1.05+.24*Math.cos(a));
      leaf.setColorAt(crown++,color);
    }
  }
  leaf.name='GSI-imaged vegetation crowns'; trunks.name='Stems of laser-height vegetation';
  leaf.castShadow=leaf.receiveShadow=trunks.castShadow=trunks.receiveShadow=true;
  if (leaf.count) group.add(leaf);
  if (trunks.count) group.add(trunks);
  return {treeCount:trees.length,measuredCanopyCount:trees.filter(t=>t.height_m>0).length,
    canopyTargets:trees.map(t=>({...t,renderedHeightM:t.height_m || Math.min(.65,t.radius_m*.36)}))};
}

export function buildNeighborhoodStreets(data, offset = new THREE.Vector3(), buildingRings = []) {
  const group = new THREE.Group();
  group.name = 'Surveyed Setagaya streets and ground';
  group.position.set(offset?.x || 0,offset?.y || 0,offset?.z || 0);
  const height=groundSampler(data), fringe=data.context;
  const project=photoProjection(fringe?{...data,photo_bounds:fringe.photo_bounds}:data);
  const soil=new THREE.MeshStandardMaterial({color:0xa8a48f,roughness:1});
  const rim=fringe?new THREE.MeshStandardMaterial({color:0xa8a48f,roughness:1,vertexColors:true,transparent:true,depthWrite:false}):null;
  const roof=fringe?new THREE.MeshStandardMaterial({color:0xbdbdb4,roughness:1}):null;
  const pavement=new THREE.MeshStandardMaterial({color:0x777975,roughness:.94,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
  const grain=aggregateTexture();
  pavement.bumpMap=grain; pavement.bumpScale=.012;
  pavement.addEventListener('dispose',()=>grain.dispose());
  const raster = typeof document !== 'undefined';
  if (raster) {
    let disposed=false, photograph=null;
    soil.addEventListener('dispose',()=>{
      disposed=true;
      photograph?.dispose();
      photograph=null;
    });
    new THREE.TextureLoader().load(fringe?'/assets/'+fringe.asset:PHOTO, texture => {
      if (disposed) { texture.dispose(); return; }
      photograph=texture;
      texture.colorSpace=THREE.SRGBColorSpace;
      texture.anisotropy=4;
      soil.color.set(0xf9f8f0); pavement.color.set(0xcecec9);
      soil.map=pavement.map=texture;
      soil.needsUpdate=pavement.needsUpdate=true;
      if (rim) {rim.map=texture;rim.color.copy(soil.color);rim.needsUpdate=true;}
      if (roof) {roof.map=texture;roof.color.set(0xf4f4ed);roof.needsUpdate=true;}
      group.userData.imageryReady=true;
      group.dispatchEvent({type:'terrainready'});
    }, undefined, ()=>{ if (!disposed) group.dispatchEvent({type:'terrainready'}); });
  }
  const grid=gridPoints(data);
  group.add(groundMesh('Georeferenced GSI ortho on terrain',grid.points,grid.indices,height,project,soil));
  if (fringe) {
    group.add(surroundingGround(data,height,project,rim));
    group.add(...peripheralBuildings(fringe.envelopes,height,project,roof));
  }
  group.add(groundMesh('PLATEAU road surfaces',data.road_mesh.vertices,data.road_mesh.indices,height,project,pavement,.032));
  group.add(edgeGeometry(data.edge_runs,height,project));
  const canopy=vegetation(data,height,buildingRings || [],group);
  Object.assign(group.userData,canopy,{roadCount:new Set(data.roads.map(r=>r.id)).size,roadAreaM2:data.road_area_m2,
    terrainVertexCount:grid.points.length,imageryReady:false,sources:data.sources,
    peripheralBuildingCount:fringe?.envelopes?.length || 0,heightAt:height});
  return group;
}
