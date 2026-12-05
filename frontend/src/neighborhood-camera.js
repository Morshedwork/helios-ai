import * as THREE from 'three';

// Fit the eight corners in camera space, including the nearer edge of the block.
export function frameBlock(bounds,camera) {
  const target=bounds.getCenter(new THREE.Vector3());
  const backward=new THREE.Vector3(.36,1.08,.93).normalize();
  const right=new THREE.Vector3().crossVectors(camera.up,backward).normalize();
  const up=new THREE.Vector3().crossVectors(backward,right);
  const tanV=Math.tan(THREE.MathUtils.degToRad(camera.fov*.5)),tanH=tanV*camera.aspect;
  let distance=0;
  for(const x of [bounds.min.x,bounds.max.x])for(const y of [bounds.min.y,bounds.max.y])for(const z of [bounds.min.z,bounds.max.z]){
    const d=new THREE.Vector3(x,y,z).sub(target);
    distance=Math.max(distance,d.dot(backward)+Math.max(Math.abs(d.dot(right))/tanH,Math.abs(d.dot(up))/tanV));
  }
  return {target,position:target.clone().addScaledVector(backward,distance*1.075)};
}

export function selectedHouseRecord(building,property) {
  const model=property.roof_model,{bounds,groundRing}=building.anchor;
  const center=bounds.getCenter(new THREE.Vector3());
  return {id:building.buildingId,displayId:property.name,hero:true,ring:groundRing,
    center:[center.x,center.z],ground:bounds.min.y,height:bounds.max.y-bounds.min.y,
    footprintArea:property.footprint_area_m2??property.area_m2,storeys:2,storeysMeasured:true,roofBasis:'lidar',holes:[]};
}

export function blockSelectionOutline(record) {
  const points=[],y=record.ground+.20;
  for(const ring of [record.ring,...(record.holes||[])]){
    for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];points.push(a[0],y,a[1],b[0],y,b[1]);
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
  const line=new THREE.LineSegments(geo,new THREE.LineBasicMaterial({color:0x246653,depthTest:false,transparent:true,opacity:.88}));
  line.name='Selected building footprint';line.renderOrder=10;
  return line;
}
