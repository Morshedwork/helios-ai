import * as THREE from 'three';

// Illustrative street-level finishes for the selected building. All dimensions are
// metres, measured outward from its surveyed walls. The survey geometry stays intact.
const palette = {
  siding: [0xdcd6c8, 0xd8d2c4, 0xdfd9cd, 0xdad5c9],
  concrete: 0xaaa89d, trim: 0xa69f8e, bronze: 0x544f46, seal: 0x383c39,
  recess: 0x55554d, sill: 0x979586, timber: [0x795b44, 0x81634a, 0x765940],
  pipe: 0xb9b4a5, frosted: 0xabb5ad,
};

function meshBank(roughness, metalness, surface='plain') {
  return {positions: [], colors: [], indices: [], finishTypes: [], roughness, metalness, surface};
}

function quad(bank, points, colors, finishType=0) {
  const first = bank.positions.length / 3;
  for (let i = 0; i < 4; i++) {
    bank.positions.push(...points[i].toArray());
    const color = new THREE.Color(Array.isArray(colors) ? colors[i] : colors);
    bank.colors.push(color.r, color.g, color.b);
    if(bank.surface==='cladding')bank.finishTypes.push(finishType);
  }
  bank.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
}

function configureSurface(material,surface) {
  if(surface==='plain')return;
  material.customProgramCacheKey=()=>`tokyo-house-${surface}-v2`;
  material.onBeforeCompile=shader=>{
    if(surface==='glass') {
      shader.vertexShader=`varying vec3 vPaneWorld;\n`+shader.vertexShader.replace('#include <project_vertex>',
        `#include <project_vertex>
         vPaneWorld = (modelMatrix * vec4(transformed,1.)).xyz;`);
      shader.fragmentShader=`varying vec3 vPaneWorld;\n`+shader.fragmentShader.replace('#include <opaque_fragment>',`
        vec3 facing = inverseTransformDirection(normal,viewMatrix);
        vec3 sight = normalize(vPaneWorld-cameraPosition);
        vec3 ray = reflect(sight,facing);
        // Reflect an illustrative opposite row of low roofs, street and open sky.
        // Projecting its silhouette gives separate panes one continuous reflection.
        vec3 opposite = vPaneWorld + ray * (6.5 / max(.18,dot(ray,facing)));
        float across = dot(opposite.xz,vec2(facing.z,-facing.x));
        float section = floor(across/5.8);
        float gable = 1.-abs(fract(across/5.8)*2.-1.);
        float eave = 2.5 + .6*sin(section*3.4) + gable*1.12;
        float sky = smoothstep(eave-.08,eave+.08,opposite.y);
        float street = smoothstep(-.4,1.2,opposite.y);
        vec3 building = mix(vec3(.26,.25,.22),vec3(.10,.13,.145),street);
        vec3 reflectedSky = mix(vec3(.60,.67,.70),vec3(.31,.47,.59),clamp((opposite.y-eave)*.12,0.,1.));
        outgoingLight = mix(building,reflectedSky,sky);
        float fresnel = pow(1.-max(0.,dot(-sight,facing)),3.);
        diffuseColor.a = .22 + .14*sky + .40*fresnel;
        #include <opaque_fragment>`);
    } else {
      shader.vertexShader=`attribute float finishType; varying float vFinishType; varying vec3 vFinishPoint;\n`+
        shader.vertexShader.replace('#include <project_vertex>',`#include <project_vertex>
          vFinishType=finishType;
          vFinishPoint=vec3(dot(position.xz,vec2(normal.z,-normal.x)),position.y,position.z);`);
      shader.fragmentShader=`varying float vFinishType; varying vec3 vFinishPoint;
        float finishHash(vec2 p){return fract(sin(dot(p,vec2(37.1,211.3)))*43758.5453);}
        float finishNoise(vec2 p){
          vec2 k=floor(p), f=fract(p); f=f*f*(3.-2.*f);
          return mix(mix(finishHash(k),finishHash(k+vec2(1,0)),f.x),
                     mix(finishHash(k+vec2(0,1)),finishHash(k+vec2(1,1)),f.x),f.y);
        }
        \n`+shader.fragmentShader.replace('#include <color_fragment>',`
          #include <color_fragment>
          vec2 coord = vFinishPoint.xy;
          if(vFinishType>.5 && vFinishType<1.5){
            float wash = finishNoise(coord*vec2(2.1,5.4))-.5;
            vec2 grit=coord*vec2(100.,240.);
            float fine=(finishNoise(grit)-.5)*(1.-smoothstep(.25,1.2,max(fwidth(grit).x,fwidth(grit).y)));
            diffuseColor.rgb *= 1.+.042*wash+.14*fine;
          }else if(vFinishType>1.5){
            float wander=.014*sin(coord.y*3.9+sin(coord.x*14.))+.009*sin(coord.y*8.3+coord.x*11.);
            float broad=finishNoise(vec2((coord.x+wander)*36.,coord.y*1.9))-.5;
            float grain=(coord.x+wander+ .008*broad)*470.;
            float strands=sin(grain)*(1.-smoothstep(.5,3.1,fwidth(grain)));
            diffuseColor.rgb *= 1.+.37*broad+.08*strands;
          }`);
    }
  };
}

function finish(group, bank, name) {
  if (!bank.positions.length) return;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(bank.positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(bank.colors, 3));
  if(bank.surface==='cladding')geometry.setAttribute('finishType',new THREE.Float32BufferAttribute(bank.finishTypes,1));
  geometry.setIndex(bank.indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const glazing=bank.surface==='glass';
  const material = new THREE.MeshStandardMaterial({vertexColors: true, roughness: bank.roughness, metalness: bank.metalness,
    transparent:glazing,depthWrite:!glazing});
  configureSurface(material,bank.surface);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = !glazing;
  mesh.receiveShadow = true;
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

function box(bank, wall, u,h,d, width,height,depth, color,finishType=0) {
  if (Math.min(width,height,depth)<=0) return;
  const x=width/2, y=height/2, z=depth/2;
  const corners=[[-x,-y,-z],[x,-y,-z],[x,y,-z],[-x,y,-z],[-x,-y,z],[x,-y,z],[x,y,z],[-x,y,z]]
    .map(([a,b,c])=>wall.point(u+a,h+b,d+c));
  for(const ids of [[4,5,6,7],[1,0,3,2],[0,4,7,3],[5,1,2,6],[7,6,2,3],[0,1,5,4]]) {
    quad(bank,ids.map(i=>corners[i]),color,finishType);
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

function opening(u,bottom,w,h,kind='sliding',dressing='clear') { return {u,bottom,w,h,kind,dressing}; }

function openingsFor(wall,main,entry) {
  const l=wall.length, top=wall.height;
  if(l<3.3 || top<2.65) return [];
  const twoFloors=top>=4.8;
  const upper=Math.min(3.54,top-1.58);
  let bays;
  if(wall===entry) {
    bays=[opening(-l*.20,.29,1.14,2.13,'entry'),opening(l*.22,1.03,Math.min(1.44,l*.21),1.07,'sliding','right-drape')];
    if(twoFloors) bays.push(opening(-l*.23,upper+.1,.6,1.21,'obscure'),opening(l*.18,upper,1.58,1.21,'sliding','half-blind'));
  } else if(wall===main) {
    bays=[opening(-l*.235,.46,Math.min(2.62,l*.3),1.86,'terrace','linen-pair'),opening(l*.22,1.04,Math.min(1.78,l*.22),1.17,'sliding','short-blind')];
    if(twoFloors) bays.push(opening(-l*.235,upper-.36,Math.min(2.15,l*.27),1.69,'guarded','sheer-pair'),opening(l*.22,upper,1.64,1.17,'sliding','right-drape'));
  } else {
    bays=[opening(-l*.22,1.35,1.15,.73,'obscure'),opening(l*.21,1.10,1.46,1)];
    if(twoFloors) bays.push(opening(-l*.22,upper,1.47,1.16,'sliding','right-drape'),opening(l*.21,upper+.15,.77,.92,'obscure'));
  }
  return bays.filter(b=>Math.abs(b.u)+b.w/2<l/2-.17 && b.bottom+b.h<top-.16);
}

// Each plank band ends at the actual opening. Glazing sits behind the cladding
// surface and the exposed cut edges form the window reveals.
function siding(banks,wall,openings) {
  const half=wall.length/2, base=.41, top=wall.height-.09;
  const door=openings.find(o=>o.kind==='entry');
  const plinths=door?[[-half,door.u-door.w/2],[door.u+door.w/2,half]]:[[-half,half]];
  for(const [left,right] of plinths) {
    box(banks.cladding,wall,(left+right)/2,base/2,.024,right-left-.012,base,.052,palette.concrete);
    box(banks.metal,wall,(left+right)/2,base+.004,.079,right-left,.028,.101,palette.trim);
  }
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
        box(banks.cladding,wall,(lo+hi)/2,mid,.069,hi-lo,y1-y0,.123,palette.siding[row%4],1);
        // Long sheets meet on sealant joints; stagger the joints through the elevation.
        for(let seam=-half+1.2+(row%2)*1.48;seam<half-.12;seam+=3.03) {
          if(seam>lo+.13 && seam<hi-.13)box(banks.cladding,wall,seam,mid,.131,.008,y1-y0,.003,0xb4ae9f);
        }
      }
    }
  }
  for(const u of [-half+.035,half-.035])box(banks.cladding,wall,u,(base+top)/2,.074,.062,top-base,.126,0xc9c2b3);
}

function rim(bank,wall,u,b,w,h,depth,face,bar,color) {
  for(const sign of [-1,1]) {
    box(bank,wall,u+sign*(w-bar)/2,b+h/2,depth,bar,h,face,color);
    box(bank,wall,u,b+(sign>0?h-bar/2:bar/2),depth,w-2*bar,bar,face,color);
  }
}

function paneFace(bank,wall,u,b,width,height,depth,colors) {
  const corners=[[-.5,0],[.5,0],[.5,1],[-.5,1]].map(([x,y])=>wall.point(u+x*width,b+y*height,depth));
  quad(bank,corners,colors);
}

function curtain(bank,wall,left,bottom,width,height,side,colors) {
  const folds=Math.max(4,Math.round(width/.095));
  const stitchedEdge=(i,top)=>{
    const t=i/(folds*2),crest=i%2;
    const gathered=top?1:.91;
    const u=left+width*(side<0?t*gathered:1-(1-t)*gathered);
    const hem=top?height:.018+.012*crest+.013*Math.sin(t*5.1);
    return wall.point(u,bottom+hem,.024+.018*crest);
  };
  for(let i=0;i<folds*2;i++){
    const tone=colors[i%2],next=colors[(i+1)%2];
    quad(bank,[stitchedEdge(i,false),stitchedEdge(i+1,false),stitchedEdge(i+1,true),stitchedEdge(i,true)],
      [tone,next,next,tone]);
  }
}

function roomBehindSash(bank,wall,o) {
  const {u,bottom:b,w,h,kind,dressing}=o;
  const obscure=kind==='obscure';
  const low=obscure?0xa5aaa2:0x424540,high=obscure?0xc8cdc1:0x726b5e;
  paneFace(bank,wall,u,b+.017,w-.025,h-.035,.007,[low,low,high,high]);
  const width=w-.11, left=u-width/2, sill=b+.065, height=h-.125;
  if(dressing.endsWith('pair') || dressing==='right-drape'){
    const sheer=dressing==='sheer-pair';
    const cloth=sheer?[0xc8c8b8,0x94988e]:[0xc8bda7,0x888175];
    if(dressing!=='right-drape')curtain(bank,wall,left,sill,width*(sheer?.45:.27),height,-1,cloth);
    const rightWidth=width*(sheer?.34:dressing==='right-drape'?.43:.25);
    curtain(bank,wall,left+width-rightWidth,sill,rightWidth,height,1,cloth);
  }else if(dressing.endsWith('blind')){
    const drop=height*(dressing==='half-blind'?.54:.26), bottom=sill+height-drop;
    paneFace(bank,wall,u,bottom,width,drop,.031,[0xb5ae99,0xb5ae99,0xccc4ae,0xccc4ae]);
    const divisions=Math.max(2,Math.round(drop/.095));
    for(let j=1;j<=divisions;j++){
      const y=sill+height-j*drop/divisions;
      box(bank,wall,u,y,.033,width,.013,.012,0x9c9584);
    }
  }
}

function window(banks,wall,o) {
  const {u,bottom:b,w,h,kind}=o;
  const dark=palette.bronze,obscure=kind==='obscure',count=obscure && w<1 ? 1 : 2;
  roomBehindSash(banks.cladding,wall,o);
  rim(banks.cladding,wall,u,b,w,h,.079,.142,.052,palette.recess);
  rim(banks.metal,wall,u,b+.012,w-.016,h-.024,.089,.070,.045,dark);
  const clear=w-.10, height=h-.10, pane=(clear+.033*(count-1))/count;
  for(let i=0;i<count;i++) {
    const x=u-clear/2+pane/2+i*(pane-.033),z=.062+i*.025;
    rim(banks.metal,wall,x,b+.05,pane,height,z,.022,.031,dark);
    paneFace(banks.glass,wall,x,b+.079,pane-.062,height-.059,z+.010,0xffffff);
    if(count===2 && i===1)box(banks.metal,wall,x-pane/2+.028,b+h*.47,z+.022,.032,.107,.021,palette.seal);
    if(kind==='terrace')box(banks.metal,wall,x,b+.81,z+.018,pane-.06,.031,.031,dark);
  }
  box(banks.metal,wall,u,b-.014,.119,w+.105,.037,.17,palette.sill);
  box(banks.metal,wall,u,b+h+.018,.115,w+.11,.026,.164,palette.trim);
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
  box(banks.cladding,wall,u,b+h/2,.008,w,h,.012,palette.recess);
  rim(banks.cladding,wall,u,b,w,h,.099,.182,.055,0x584f42);
  // Slim projecting timber jambs and a dark soffit set the leaf into a deeper reveal.
  for(const sign of [-1,1])box(banks.cladding,wall,u+sign*(w/2+.032),b+h/2,.121,.075,h+.062,.209,0x83705a,2);
  box(banks.cladding,wall,u,b+h+.031,.121,w+.138,.069,.209,0x806d58,2);
  rim(banks.metal,wall,u,b+.015,w-.051,h-.033,.056,.067,.038,palette.bronze);
  const left=u-w/2+.047,leaf=.82;
  const boards=6;
  for(let i=0;i<boards;i++)box(banks.cladding,wall,left+(i+.5)*leaf/boards,b+h/2,.034,leaf/boards-.006,h-.095,.035,palette.timber[i%3],2);
  const sideW=w-leaf-.105, sideU=left+leaf+sideW/2;
  rim(banks.metal,wall,sideU,b+.045,sideW,h-.09,.054,.048,.026,palette.bronze);
  paneFace(banks.cladding,wall,sideU,b+.073,sideW-.053,h-.145,.028,[0x87928a,0x87928a,0xb5bbae,0xb5bbae]);
  paneFace(banks.glass,wall,sideU,b+.073,sideW-.053,h-.145,.066,0xffffff);
  const handle=left+leaf-.105;
  tube(banks.metal,wall.point(handle,b+.81,.121),wall.point(handle,b+1.18,.121),.014,0xa6a49a);
  for(const y of [.835,1.155])box(banks.metal,wall,handle,b+y,.085,.023,.023,.075,0x777970);
  box(banks.metal,wall,u,b+.012,.082,w+.045,.03,.159,palette.sill);
  const bell=u+w/2+.14;
  box(banks.metal,wall,bell,1.42,.160,.105,.172,.057,palette.bronze);
  box(banks.metal,wall,bell,1.456,.192,.058,.049,.010,0x4c5853);
  box(banks.metal,wall,bell,1.378,.193,.047,.015,.013,0xc7c8b9);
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
  const banks={cladding:meshBank(.92,0,'cladding'),metal:meshBank(.50,.38),glass:meshBank(.19,.22,'glass')};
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
