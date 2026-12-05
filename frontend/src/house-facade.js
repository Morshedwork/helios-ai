import * as THREE from 'three';

// Illustrative street-level finishes for the selected building. All dimensions are
// metres, measured outward from its surveyed walls. The survey geometry stays intact.
const palette = {
  siding: [0xe4dfd3, 0xe1dccf, 0xe5e1d6, 0xe2ded2],
  concrete: 0xaaa89d, trim: 0xa69f8e, bronze: 0x544f46, seal: 0x383c39,
  recess: 0x55554d, sill: 0x979586, timber: [0x795b44, 0x81634a, 0x765940],
  pipe: 0xb9b4a5, frosted: 0xabb5ad,
};

function meshBank(roughness, metalness) {
  return {positions: [], colors: [], indices: [], roughness, metalness};
}

function quad(bank, points, colors) {
  const first = bank.positions.length / 3;
  for (let i = 0; i < 4; i++) {
    bank.positions.push(...points[i].toArray());
    const color = new THREE.Color(Array.isArray(colors) ? colors[i] : colors);
    bank.colors.push(color.r, color.g, color.b);
  }
  bank.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
}

function finish(group, bank, name) {
  if (!bank.positions.length) return;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(bank.positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(bank.colors, 3));
  geometry.setIndex(bank.indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const material = new THREE.MeshStandardMaterial({vertexColors: true, roughness: bank.roughness, metalness: bank.metalness});
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  group.add(mesh);
}

function wallFrame(start, end, winding, roofPoints) {
  const dx = end.x - start.x, dz = end.z - start.z, length = Math.hypot(dx, dz);
  if (length < .1) return null;
  const outward = new THREE.Vector3(winding*dz/length, 0, -winding*dx/length);
  const along = new THREE.Vector3(outward.z, 0, -outward.x);
  const center = start.clone().lerp(end, .5);
  const point = (u,h,d) => new THREE.Vector3(center.x + along.x*u + outward.x*d, center.y+h, center.z + along.z*u + outward.z*d);
  // Use the lowest surveyed eave along this wall, never an interior ridge vertex.
  const edgeHeights = roofPoints.filter(v => {
    const ex=v.x-center.x, ez=v.z-center.z;
    return Math.abs(ex*outward.x+ez*outward.z)<.40 && Math.abs(ex*along.x+ez*along.z)<length/2+.28;
  }).map(v=>v.y-center.y);
  const height = Math.min(...(edgeHeights.length ? edgeHeights : roofPoints.map(v => v.y-center.y)));
  return {length, center, outward, along, point, height};
}

function box(bank, wall, u,h,d, width,height,depth, color) {
  if (Math.min(width,height,depth)<=0) return;
  const x=width/2, y=height/2, z=depth/2;
  const corners=[[-x,-y,-z],[x,-y,-z],[x,y,-z],[-x,y,-z],[-x,-y,z],[x,-y,z],[x,y,z],[-x,y,z]]
    .map(([a,b,c])=>wall.point(u+a,h+b,d+c));
  for(const ids of [[4,5,6,7],[1,0,3,2],[0,4,7,3],[5,1,2,6],[7,6,2,3],[0,1,5,4]]) {
    quad(bank,ids.map(i=>corners[i]),color);
  }
}

function tube(bank, p, q, radius, color, sides=8) {
  const axis=q.clone().sub(p).normalize();
  const reference=Math.abs(axis.y)>.9 ? new THREE.Vector3(1,0,0) : new THREE.Vector3(0,1,0);
  const radial=reference.cross(axis).normalize(), across=axis.clone().cross(radial);
  const ring=Array.from({length:sides},(_,i)=>radial.clone().multiplyScalar(Math.cos(i*2*Math.PI/sides)*radius)
    .addScaledVector(across,Math.sin(i*2*Math.PI/sides)*radius));
  for(let i=0;i<sides;i++) {
    const a=ring[i], b=ring[(i+1)%sides];
    quad(bank,[p.clone().add(a),p.clone().add(b),q.clone().add(b),q.clone().add(a)],color);
  }
}

function opening(u,bottom,w,h,kind='sliding') { return {u,bottom,w,h,kind}; }

function openingsFor(wall,main,entry) {
  const l=wall.length, top=wall.height;
  if(l<3.3 || top<2.65) return [];
  const twoFloors=top>=4.8;
  const upper=Math.min(3.54,top-1.58);
  let bays;
  if(wall===entry) {
    bays=[opening(-l*.20,.29,1.14,2.13,'entry'),opening(l*.22,1.03,Math.min(1.44,l*.21),1.07)];
    if(twoFloors) bays.push(opening(-l*.23,upper+.1,.6,1.21,'obscure'),opening(l*.18,upper,1.58,1.21));
  } else if(wall===main) {
    bays=[opening(-l*.235,.46,Math.min(2.62,l*.3),1.86,'terrace'),opening(l*.22,1.04,Math.min(1.78,l*.22),1.17)];
    if(twoFloors) bays.push(opening(-l*.235,upper-.36,Math.min(2.15,l*.27),1.69,'guarded'),opening(l*.22,upper,1.64,1.17));
  } else {
    bays=[opening(-l*.22,1.35,1.15,.73,'obscure'),opening(l*.21,1.10,1.46,1)];
    if(twoFloors) bays.push(opening(-l*.22,upper,1.47,1.16),opening(l*.21,upper+.15,.77,.92,'obscure'));
  }
  return bays.filter(b=>Math.abs(b.u)+b.w/2<l/2-.17 && b.bottom+b.h<top-.16);
}

// Each plank band ends at the actual opening. Glazing sits behind the cladding
// surface and the exposed cut edges form the window reveals.
function siding(banks,wall,openings) {
  const half=wall.length/2, base=.41, top=wall.height-.09;
  box(banks.cladding,wall,0,base/2,.024,wall.length-.012,base,.052,palette.concrete);
  box(banks.metal,wall,0,base+.004,.066,wall.length,.028,.083,palette.trim);
  for(let row=0, bottom=base+.022;bottom<top;row++,bottom+=.455) {
    const high=Math.min(top,bottom+.446);
    const cuts=[bottom,high];
    for(const o of openings) for(const edge of [o.bottom,o.bottom+o.h]) if(edge>bottom && edge<high)cuts.push(edge);
    cuts.sort((a,b)=>a-b);
    for(let i=1;i<cuts.length;i++) {
      const y0=cuts[i-1], y1=cuts[i], mid=(y0+y1)/2;
      const gaps=openings.filter(o=>mid>o.bottom && mid<o.bottom+o.h).sort((a,b)=>a.u-b.u);
      const solids=[];let left=-half+.015;
      for(const gap of gaps){solids.push([left,gap.u-gap.w/2]);left=gap.u+gap.w/2;}
      solids.push([left,half-.015]);
      for(const [lo,hi] of solids) {
        if(hi<=lo)continue;
        box(banks.cladding,wall,(lo+hi)/2,mid,.051,hi-lo,y1-y0,.084,palette.siding[row%4]);
      }
    }
  }
  for(const u of [-half+.035,half-.035])box(banks.cladding,wall,u,(base+top)/2,.058,.062,top-base,.102,0xd0cbbf);
}

function rim(bank,wall,u,b,w,h,depth,face,bar,color) {
  for(const sign of [-1,1]) {
    box(bank,wall,u+sign*(w-bar)/2,b+h/2,depth,bar,h,face,color);
    box(bank,wall,u,b+(sign>0?h-bar/2:bar/2),depth,w-2*bar,bar,face,color);
  }
}

function glass(bank,wall,u,b,width,height,depth,obscure=false,second=false) {
  const corners=[[-.5,0],[.5,0],[.5,1],[-.5,1]].map(([x,y])=>wall.point(u+x*width,b+y*height,depth));
  const low=obscure?0x9da69b:second?0x526462:0x4e6263;
  const high=obscure?0xc5c7b9:second?0x9caaa4:0x9aadad;
  quad(bank,corners,[low,low,high,high]);
}

function window(banks,wall,o) {
  const {u,bottom:b,w,h,kind}=o;
  const dark=palette.bronze,obscure=kind==='obscure',count=obscure && w<1 ? 1 : 2;
  box(banks.cladding,wall,u,b+h/2,.014,w,h,.023,palette.recess);
  rim(banks.metal,wall,u,b,w,h,.055,.089,.048,dark);
  const clear=w-.10, height=h-.10, pane=(clear+.033*(count-1))/count;
  for(let i=0;i<count;i++) {
    const x=u-clear/2+pane/2+i*(pane-.033),z=.042+i*.025;
    rim(banks.metal,wall,x,b+.05,pane,height,z,.022,.031,dark);
    glass(banks.glass,wall,x,b+.079,pane-.062,height-.059,z+.010,obscure,i===1);
    if(count===2 && i===1)box(banks.metal,wall,x-pane/2+.028,b+h*.47,z+.022,.032,.107,.021,palette.seal);
    if(kind==='terrace')box(banks.metal,wall,x,b+.81,z+.018,pane-.06,.031,.031,dark);
  }
  box(banks.metal,wall,u,b-.014,.095,w+.105,.037,.15,palette.sill);
  box(banks.metal,wall,u,b+h+.018,.088,w+.11,.026,.142,palette.trim);
  if(kind==='guarded') {
    // A shallow fall guard in front of the upper sliding sash.
    const z=.278, guardW=w+.14, bottom=b+.17, highest=b+.91;
    box(banks.metal,wall,u,highest,z,guardW,.042,.052,dark);
    box(banks.metal,wall,u,bottom,z,guardW,.032,.035,dark);
    const pickets=Math.ceil(guardW/.14);
    for(let i=0;i<=pickets;i++)box(banks.metal,wall,u-guardW/2+i*guardW/pickets,(highest+bottom)/2,z,.019,highest-bottom,.021,dark);
    for(const sign of [-1,1])for(const y of [bottom,highest])box(banks.metal,wall,u+sign*guardW/2,y,.185,.028,.028,.203,dark);
  }
}

function entrance(banks,wall,o) {
  const {u,bottom:b,w,h}=o;
  box(banks.cladding,wall,u,b+h/2,.014,w,h,.026,palette.recess);
  rim(banks.metal,wall,u,b,w,h,.052,.080,.044,palette.bronze);
  const left=u-w/2+.047,leaf=.82;
  const boards=6;
  for(let i=0;i<boards;i++)box(banks.cladding,wall,left+(i+.5)*leaf/boards,b+h/2,.050,leaf/boards-.006,h-.095,.057,palette.timber[i%3]);
  const sideW=w-leaf-.105, sideU=left+leaf+sideW/2;
  rim(banks.metal,wall,sideU,b+.045,sideW,h-.09,.054,.048,.026,palette.bronze);
  glass(banks.glass,wall,sideU,b+.073,sideW-.053,h-.145,.066,true);
  const handle=left+leaf-.105;
  tube(banks.metal,wall.point(handle,b+.81,.141),wall.point(handle,b+1.18,.141),.014,0xa6a49a);
  for(const y of [.835,1.155])box(banks.metal,wall,handle,b+y,.109,.023,.023,.067,0x777970);
  box(banks.metal,wall,u,b+.012,.082,w+.045,.03,.159,palette.sill);
  const bell=u+w/2+.14;
  box(banks.metal,wall,bell,1.42,.119,.105,.172,.057,palette.bronze);
  box(banks.glass,wall,bell,1.456,.151,.058,.049,.010,0x4c5853);
  box(banks.metal,wall,bell,1.378,.153,.047,.015,.013,0xc7c8b9);
  const canopyY=b+h+.17;
  box(banks.metal,wall,u,canopyY,.376,w+.39,.072,.675,0x666961);
  box(banks.cladding,wall,u,canopyY-.043,.371,w+.33,.016,.625,0xb6afa0);
  box(banks.metal,wall,u,canopyY-.058,.285,.128,.022,.090,0xe5e3cf);
  for(const sign of [-1,1])tube(banks.metal,wall.point(u+sign*w*.44,canopyY+.16,.10),wall.point(u+sign*w*.44,canopyY+.034,.64),.010,palette.bronze);
  box(banks.cladding,wall,u,.072,.364,w+.39,.144,.706,0xaca69a);
  box(banks.cladding,wall,u,.204,.251,w+.34,.12,.477,0xb8b1a3);
  return {doorCenter:wall.point(left+leaf/2,b+(h-.09)/2,.080), outward:wall.outward.clone(), along:wall.along.clone()};
}

function drain(banks,wall,u) {
  const top=wall.height-.105;
  const path=[[u,top,.222],[u,top-.15,.222],[u,top-.31,.141],[u,.225,.141],[u,.135,.23]];
  for(let i=1;i<path.length;i++)tube(banks.metal,wall.point(...path[i-1]),wall.point(...path[i]),.037,palette.pipe,10);
  for(let y=.64;y<top-.25;y+=1.6) {
    tube(banks.metal,wall.point(u,y-.013,.141),wall.point(u,y+.013,.141),.042,palette.trim);
    box(banks.metal,wall,u,y,.109,.108,.021,.049,palette.trim);
  }
}

export function addHouseFacade(group,groundRing,roofRings) {
  if(!Array.isArray(groundRing)||groundRing.length<3||!Array.isArray(roofRings))return null;
  const roof=roofRings.flat();if(!roof.length)return null;
  const area=groundRing.reduce((sum,a,i)=>{const b=groundRing[(i+1)%groundRing.length];return sum+a.x*b.z-b.x*a.z;},0);
  if(Math.abs(area)<.01)return null;
  const walls=groundRing.map((a,i)=>wallFrame(a,groundRing[(i+1)%groundRing.length],Math.sign(area),roof)).filter(w=>w&&w.height>1.9);
  if(!walls.length)return null;
  const front=(axis,exclude)=>walls.filter(w=>w!==exclude&&w.length>=3.3).sort((a,b)=>b.outward[axis]-a.outward[axis]||b.length-a.length)[0];
  const entry=front('x'),main=front('z',entry);
  const banks={cladding:meshBank(.92,0),metal:meshBank(.50,.38),glass:meshBank(.19,.22)};
  let anchor=null;
  for(const wall of walls) {
    const openings=openingsFor(wall,main,entry);
    siding(banks,wall,openings);
    for(const o of openings) {
      if(o.kind==='entry')anchor=entrance(banks,wall,o);else window(banks,wall,o);
    }
    if(wall===entry || wall===main)drain(banks,wall,wall.length/2-.18);
  }
  finish(group,banks.cladding,'Illustrative facade · fiber cement, timber and concrete');
  finish(group,banks.metal,'Illustrative facade · sashes, flashing and rainwater pipes');
  finish(group,banks.glass,'Illustrative facade · sliding glazing and entry sidelight');
  return anchor;
}
