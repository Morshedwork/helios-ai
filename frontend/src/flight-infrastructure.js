import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// A neutral overcast sky supplies reflections to PV glass, glazing and painted metal.
export function surveyEnvironment() {
  const sky=document.createElement('canvas');sky.width=256;sky.height=128;
  const ctx=sky.getContext('2d'),gradient=ctx.createLinearGradient(0,0,0,128);
  for(const [height,color] of [[0,'#8192a1'],[.31,'#c6d3dc'],[.46,'#f8fbfb'],[.53,'#b6bab5'],[.68,'#a6a59a'],[1,'#777970']]){
    gradient.addColorStop(height,color);
  }
  ctx.fillStyle=gradient;ctx.fillRect(0,0,256,128);
  const source=ctx.createRadialGradient(74,40,1,74,40,46);
  source.addColorStop(0,'rgba(255,255,252,.96)');source.addColorStop(1,'rgba(255,255,252,0)');
  ctx.fillStyle=source;ctx.fillRect(0,0,256,128);
  const texture=new THREE.CanvasTexture(sky);
  texture.colorSpace=THREE.SRGBColorSpace;texture.mapping=THREE.EquirectangularReflectionMapping;
  return texture;
}

const materialColors = new Map([
  [0x222a2d, 0xe8e7df], [0x242b2c, 0xaeb3af], [0x333d3e, 0xc8ccc6],
  [0x535956, 0xd2d2c8], [0x4a5549, 0xd5dacb], [0x43505a, 0xaeb0a8],
  [0x153346, 0x26333b], [0x1c2a32, 0x3c4649], [0x4e5d61, 0x858984],
  [0x414846, 0x999b91], [0x8faab1, 0x92a2a5], [0x46626e, 0x5b6e74],
  [0x3b5a6d, 0x62757c], [0xffb144, 0xb89350], [0xddac66, 0x607783],
  [0xd8ad77, 0x708189], [0x4b6150, 0x889c81], [0x415847, 0x78917b],
  [0x59674d, 0xa8b099], [0x4f5958, 0xc3c5bb], [0x555e5a, 0xcdd0c5],
  [0x4caa91, 0x75a999], [0x67d4b5, 0x77aa99], [0x264247, 0x526563],
  [0x9c9885, 0xd0c9b9], [0x9c9886, 0xd0c9b9], [0x62746c, 0xcbd0c4],
  [0x758577, 0xaab3a3], [0x35423b, 0xe7e7df], [0xabb49b, 0xbac0b6]
]);

export function daylightMaterials(group) {
  group.traverse(object => {
    const mat = object.material;
    if (!mat?.color) return;
    const hex = mat.color.getHex();
    const target = materialColors.get(hex);
    if (target !== undefined) mat.color.setHex(target);
    else if (object.isMesh && hex > 0x668070 && hex < 0xa7adab) {
      mat.color.lerp(new THREE.Color(0xcecabc), .63);
    }
    if (object.isMesh) { object.castShadow = true; object.receiveShadow = true; }
    if (object.isLine && hex !== 0xffb144 && mat.opacity < 1) mat.opacity *= .78;
  });
}

// Fixed geometry is combined by material to keep the camera flight inexpensive on integrated GPUs.
export function equipmentYard(anchors) {
  const group = new THREE.Group();
  const banks = new Map();
  let offsetX=0,offsetZ=0;
  const add = (shape, color, x, y, z) => {
    shape.translate(x+offsetX, y, z+offsetZ);
    if (!banks.has(color)) banks.set(color, []);
    banks.get(color).push(shape);
  };
  const box = (x, y, z, w, h, d, color) => add(new THREE.BoxGeometry(w, h, d), color, x, y, z);
  const graphite = 0x424b4d, housing = 0xbdc2b9, rail = 0x87928e, ink = 0x293438;
  const meters = [];
  for (let i=0; i<3; i++) {
    const {x,z}=anchors['battery:'+i].point;
    box(x, .16, z, 1.67, .18, 2.3, 0xb3b4ac);
    // Cabinet detail on the east face, with a metered state-of-charge window.
    box(x + .572, .99, z, .055, 1.49, 1.77, housing);
    // Sheet-metal door hems, hinge barrels and captive fasteners sit proud of the enclosure.
    for(const side of [-1,1]){
      box(x+.61,.98,z+side*.85,.038,1.42,.024,rail);
      box(x+.61,.98+side*.69,z,.038,.024,1.68,rail);
      for(const height of [.42,1.56]){
        const screw=new THREE.CylinderGeometry(.024,.024,.017,6);
        screw.rotateZ(Math.PI/2);add(screw,graphite,x+.64,height,z+side*.79);
      }
    }
    for(const height of [.59,1.32]){
      add(new THREE.CylinderGeometry(.036,.036,.17,8),rail,x+.615,height,z+.84);
    }
    box(x + .61, 1.41, z - .46, .04, .23, .58, ink);
    box(x + .637, 1.41, z - .46, .02, .12, .48, 0x5b6b66);
    const meter = new THREE.Mesh(new THREE.BoxGeometry(.022, .085, .44), new THREE.MeshBasicMaterial({color:0x98bfad}));
    meter.position.set(x + .649, 1.41, z - .46); group.add(meter); meters.push(meter);
    for (let k=0; k<11; k++) box(x + .624, .46 + k*.064, z + .38, .026, .018, .66, graphite);
    box(x + .621, .94, z - .68, .035, .24, .042, graphite);
    box(x + .607, .96, z, .025, 1.36, .016, rail);
    box(x + .615, 1.51, z + .36, .034, .085, .45, 0xb5a06f);
    box(x+.634,1.51,z+.36,.012,.018,.27,graphite);
    box(x+.635,1.25,z-.46,.014,.032,.42,rail);
    for(let k=0;k<3;k++)box(x+.635,1.17,z-.64+k*.11,.018,.035,.06,k===0?0x739288:ink);
    for (const zz of [z - .55, z + .54]) box(x, 1.79, zz, .63, .08, .09, rail);
  }
  // A cutaway compute hall attaches to the central data-center shell. The camera sees real racks and trays.
  offsetX=anchors.center.point.x-11;
  offsetZ=anchors.center.point.z+13.1;
  box(11, .15, -8.7, 8.0, .25, 4.25, 0xb6b9b1);
  box(11, .305, -8.7, 7.74, .055, 3.92, 0xd5d8cf);
  box(7.14, 1.70, -8.7, .14, 2.91, 4.0, 0xb4bcb3);
  box(11, 3.27, -10.51, 7.75, .16, .19, rail);
  box(7.18, 3.22, -8.7, .18, .20, 3.75, rail);
  for(let i=0; i<6; i++) {
    const x=7.97+i*1.14, z=-9.04;
    box(x, 1.55, z, .84, 2.44, 1.36, graphite);
    box(x, 1.55, z+.69, .72, 2.26, .032, ink);
    for(const side of [-1,1]) box(x+side*.393, 1.55, z+.71, .034, 2.32, .03, rail);
    for(let row=0; row<10; row++) {
      const y=.55+row*.213;
      box(x,y,z+.721,.65,.153,.033, row%2 ? 0x4c5759 : 0x596362);
      box(x-.15,y,z+.744,.235,.035,.025,ink);
      box(x+.12,y,z+.744,.14,.025,.025,rail);
    }
    box(x,2.80,z,.7,.08,.98,0x9da6a0);
    box(x,.355,z,.96,.11,1.53,graphite);
  }
  for(const x of [7.8,9.9,12.0,14.0]) box(x,2.98,-9.38,.06,.045,.65,rail);
  for(const z of [-9.65,-9.14]) box(11,2.98,z,6.9,.045,.045,0xaa9366);
  for(let i=0;i<17;i++) box(7.56+i*.43,.345,-7.36,.29,.012,.4,0xa2ada7);
  for (const [color, shapes] of banks) {
    const geo = mergeGeometries(shapes,false);
    shapes.forEach(s=>s.dispose());
    const metal=color===housing||color===rail||color===graphite;
    const material=new THREE.MeshStandardMaterial({color,roughness:metal?.45:.72,metalness:metal?.31:.08});
    if(color===0x4c5759||color===0x596362){
      const face=document.createElement('canvas');face.width=128;face.height=32;
      const ink=face.getContext('2d');ink.fillStyle='#c4cdce';ink.fillRect(0,0,128,32);
      ink.fillStyle='#4f5960';
      for(let r=0;r<5;r++)for(let c=0;c<17;c++)ink.fillRect(5+c*6+(r%2)*2,5+r*5,2.8,2);
      const map=new THREE.CanvasTexture(face);map.colorSpace=THREE.SRGBColorSpace;map.anisotropy=4;
      material.map=map;material.addEventListener('dispose',()=>map.dispose());
    }
    const mesh = new THREE.Mesh(geo,material);
    mesh.castShadow=true; mesh.receiveShadow=true; group.add(mesh);
  }
  const lights = new THREE.InstancedMesh(new THREE.BoxGeometry(.035,.03,.025),new THREE.MeshBasicMaterial({color:0x9ad3ba}),60);
  const matrix = new THREE.Matrix4();
  for(let i=0;i<60;i++) {
    matrix.makeTranslation(7.97+Math.floor(i/10)*1.14+.24+offsetX,.55+(i%10)*.213,-8.28+offsetZ);
    lights.setMatrixAt(i,matrix);
  }
  group.add(lights);
  return {group,meters,lights};
}
