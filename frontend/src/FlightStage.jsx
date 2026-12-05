import React, {useEffect,useRef} from 'react';
import * as THREE from 'three';
import {SVGRenderer} from 'three/examples/jsm/renderers/SVGRenderer.js';
import {buildDistrict, geographicContext} from './SolarScene';
import {daylightMaterials, equipmentYard, surveyEnvironment} from './flight-infrastructure';
import {siteSunlight} from './sunlight';
import {defaultCity,siteCoordinates} from './study-sites';

const V=(x,y,z)=>new THREE.Vector3(x,y,z);
const clamp=(x,min=0,max=1)=>Math.max(min,Math.min(max,x));
const paper=0xf7f7f4;
const flight=[
  // progress, focus, view distance, bearing, elevation
  [.46,[0,0,-4],330,.15,1.41],
  [.51,[0,.5,-3.4],185,.30,1.20],
  [.56,[0,1.3,-1],79,.53,.93],
  [.61,[.65,3.9,.3],24,.70,.71],
  [.65,[1.22,4.1,.4],13,.78,.64],
  [.69,[2.20,3.55,1.2],11.8,.93,.57],
  [.725,[4.5,1.77,2.77],7.9,1.20,.47],
  [.76,[4.88,1.12,2.78],5.8,1.18,.31],
  [.785,[5.23,1.37,2.87],6.9,1.08,.40],
  [.816,[7.72,2.60,-1.75],26,.85,.81],
  [.85,[10.1,2,-7.26],15,.48,.53],
  [.885,[10.96,1.53,-8.62],12.2,.35,.30],
  [.912,[11.66,1.53,-8.78],10.6,.30,.24],
  [.953,[5.55,2.42,-5.7],42,.42,.66],
  [1,[0,.7,-4],115,.58,.77],
];

function flightPath(anchors) {
  const roof=anchors['roof:0'];
  const cabinetShift=anchors['battery:0'].point.x-4.8;
  const cabinetShiftZ=anchors['battery:0'].point.z-2.75;
  const hallX=anchors.center.point.x-11,hallZ=anchors.center.point.z+13.1;
  const knots=flight.map(([p,[x,y,z],distance,bearing,elevation])=>{
    const roofWeight=clamp(1-Math.abs(p-.65)/.07);
    const cabinetWeight=clamp(Math.min((p-.65)/.075,(.85-p)/.065));
    const hallWeight=clamp(Math.min((p-.785)/.065,(1-p)/.07));
    const mapped=!!roof.bounds;
    const roofHeight=mapped?roof.point.y*.78-4.1:roof.rise-1.65;
    const roofScale=mapped?1.57*Math.sqrt(Math.max(roof.width,roof.depth)/9):Math.sqrt(roof.width/7.8);
    return [p,x*(1+roofWeight*(roof.width/7.8-1))+cabinetShift*cabinetWeight+hallX*hallWeight+(mapped?roof.point.x*roofWeight:0),
      y+roofHeight*roofWeight,z+cabinetShiftZ*cabinetWeight+hallZ*hallWeight+(mapped?roof.point.z*roofWeight:0),
      Math.log(distance*(1+roofWeight*(roofScale-1))),bearing,elevation+(mapped?.20*roofWeight:0)];
  });
  // Hermite tangents preserve monotonic motion between stops without pausing at every camera key.
  const tangents=knots.map((key,i)=>key.map((v,c)=>{
    const prev=knots[i-1],next=knots[i+1];
    const before=prev?(v-prev[c])/(key[0]-prev[0]):0;
    const after=next?(next[c]-v)/(next[0]-key[0]):0;
    if(!prev)return after;
    if(!next)return before;
    return before*after>0?2*before*after/(before+after):0;
  }));
  return progress=>{
    const p=clamp(progress,knots[0][0],1);
    let i=1;
    while(i<knots.length-1&&p>knots[i][0])i++;
    const a=knots[i-1],b=knots[i],span=b[0]-a[0],t=(p-a[0])/span;
    const interpolate=c=>(1+2*t)*(1-t)**2*a[c]+t*(1-t)**2*span*tangents[i-1][c]+
      t*t*(3-2*t)*b[c]+t*t*(t-1)*span*tangents[i][c];
    return {focus:V(interpolate(1),interpolate(2),interpolate(3)),distance:Math.exp(interpolate(4)),
      bearing:interpolate(5),elevation:interpolate(6)};
  };
}

const phases=[['district',0],['rooftop',.591],['batteries',.717],['compute',.829],['network',.956]];
const lightTransition=.015;

function phaseAt(progress) {
  return phases.findLast(([name,start])=>progress>=start)[0];
}

function sampleSun(progress,hours,sunlight,target) {
  const next=phases.findIndex(([name,start],index)=>index>0&&Math.abs(progress-start)<lightTransition);
  if(next<0)return target.copy(sunlight[hours[phaseAt(progress)]?.hour??12]);
  const [phase,start]=phases[next];
  const previousPhase=phases[next-1][0];
  const fraction=clamp((progress-start+lightTransition)/(2*lightTransition));
  const blend=fraction*fraction*(3-2*fraction);
  return target.lerpVectors(sunlight[hours[previousPhase]?.hour??12],sunlight[hours[phase]?.hour??12],blend).normalize();
}

function selectedHours(network) {
  const hours=network?.optimized?.hours || [];
  function best(criterion) {
    return hours.reduce((a,b)=>!a||criterion(b)>criterion(a)?b:a,null);
  }
  const pv=best(h=>h.generation);
  return {
    district:pv, rooftop:pv, batteries:best(h=>Math.max(h.charge,h.discharge)),
    compute:best(h=>h.renewable_to_compute+.001*h.gpu_kwh), network:best(h=>h.gpu_kwh+h.charge+h.discharge),
  };
}

function disposeGroup(group) {
  const materials=new Set(), geometries=new Set();
  group.traverse(node=>{
    if(node.geometry) geometries.add(node.geometry);
    if(node.material) (Array.isArray(node.material)?node.material:[node.material]).forEach(m=>materials.add(m));
  });
  geometries.forEach(g=>g.dispose()); materials.forEach(m=>m.dispose());
}

function feederBranches(anchors) {
  const group=new THREE.Group(),routes=[];
  const trace=new THREE.LineBasicMaterial({color:0x819c92,transparent:true,opacity:.76});
  const light=new THREE.MeshBasicMaterial({color:0x608d7e});
  const bead=new THREE.SphereGeometry(.20,6,5);
  for(let i=0;i<20;i++) {
    const anchor=anchors['roof:'+i]?.point;
    if(!anchor) continue;
    const {x,z}=anchor;
    const street=z>10?9:z< -10?-11:9;
    const bus=anchors.center.point;
    const points=[V(x,.28,z+3),V(x,.28,street),V(bus.x-.88,.28,street),V(bus.x-.88,.28,bus.z+2.74)];
    const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),trace);
    const dot=new THREE.Mesh(bead,light);
    const curve=new THREE.CurvePath();
    points.slice(1).forEach((p,j)=>{if(p.distanceToSquared(points[j])>1e-6)curve.add(new THREE.LineCurve3(points[j],p));});
    group.add(line,dot); routes.push({dot,line,curve,index:i});
  }
  return {group,routes};
}

function lowDetail(anchors,mapped) {
  const group=new THREE.Group(),shell=new THREE.MeshLambertMaterial({color:0xd1cec2});
  const cells=new THREE.MeshLambertMaterial({color:0x424e52}),concrete=new THREE.MeshLambertMaterial({color:0xbac2ba});
  function box(w,h,d,x,y,z,m) { const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);o.position.set(x,y,z);group.add(o);return o; }
  for(let i=0;i<20;i++){
    if(anchors['roof:'+i].bounds)continue;
    const {point,width:w,depth:d,rise}=anchors['roof:'+i];const selected=i===0;
    box(w,point.y,d,point.x,point.y/2,point.z,shell);
    for(const s of [-1,1]){
      const roof=box(Math.hypot(w/2,rise)+.15,.17,d+.15,point.x+s*w/4,point.y+rise/2,point.z,cells);
      roof.rotation.z=-s*Math.atan2(rise,w/2);
      if(selected){
        const corners=[[0,0],[0,1],[1,1],[1,0],[0,0]];
        for(let j=0;j<4;j++)for(let k=0;k<2;k++){
          const pts=corners.map(([u,v])=>{
            const a=(k+u)/2*w*.47-w*.235,b=(j+v)/4*d*.93-d*.465;
            return V(roof.position.x+Math.cos(roof.rotation.z)*a,roof.position.y+.11+Math.sin(roof.rotation.z)*a,point.z+b);
          });
          group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:0x8e9a9b})));
        }
      }
    }
  }
  for(let i=0;i<3;i++){const {point:p}=anchors['battery:'+i];box(1.1,1.62,1.84,p.x,.92,p.z,concrete);}
  box(7.2,3.6,5.1,anchors.center.point.x,1.8,anchors.center.point.z,concrete);
  if(!mapped)box(95,.30,77,0,-.32,0,new THREE.MeshLambertMaterial({color:0xe2e2d9}));
  return group;
}

export default function FlightStage({progressRef,state,paused=false,onReady,inspection,cinematic=false}) {
  const holder=useRef(null),runtime=useRef({});
  runtime.current={state,paused,progressRef,onReady,inspection,cinematic};
  const property=state?.property;
  const city=property?.city||defaultCity;
  const [lat,lon]=siteCoordinates(city,property?.coordinates);
  useEffect(()=>{
    const host=holder.current;
    let renderer,software=false;
    try {
      renderer=new THREE.WebGLRenderer({alpha:true,antialias:true,powerPreference:'low-power'});
      renderer.outputColorSpace=THREE.SRGBColorSpace;
      renderer.toneMapping=THREE.NeutralToneMapping;
      renderer.setPixelRatio(Math.min(1.5,devicePixelRatio||1));
      renderer.shadowMap.enabled=true;
      renderer.shadowMap.type=THREE.PCFSoftShadowMap;
      renderer.shadowMap.autoUpdate=false;
    } catch {
      renderer=new SVGRenderer();renderer.setQuality('low');renderer.setPrecision(2);software=true;
    }
    renderer.setClearColor(paper,1);
    const node=renderer.domElement;
    node.style.cssText='display:block;width:100%;height:100%;pointer-events:none';
    node.setAttribute('aria-hidden','true');
    host.appendChild(node);host.dataset.renderer=software?'svg':'webgl';
    const scene=new THREE.Scene();
    if(!software)scene.environment=surveyEnvironment();
    scene.fog=new THREE.Fog(paper,65,320);
    const camera=new THREE.PerspectiveCamera(36,1,.08,1400);
    const sky=new THREE.HemisphereLight(0xf5faff,0xb9b9b2,1.35); scene.add(sky);
    const sun=new THREE.DirectionalLight(0xfff8ef,2.3);
    sun.position.set(-46,65,35);
    sun.castShadow=true;
    sun.shadow.mapSize.set(1024,1024);
    Object.assign(sun.shadow.camera,{left:-62,right:62,top:56,bottom:-56,near:1,far:170});
    sun.shadow.normalBias=.045;sun.shadow.bias=-.0003;
    scene.add(sun);
    const bounce=new THREE.DirectionalLight(0xdce9f4,.46);bounce.position.set(30,15,-20);scene.add(bounce);
    const sunlight=siteSunlight(property?.measurement_date||property?.date,[lat,lon],property?.source==='synthetic');
    const district=buildDistrict(true,property);
    const mapped=district.mapped;
    const cutPlane=new THREE.Plane(V(0,1,0),5000);
    if(mapped&&!software){
      renderer.localClippingEnabled=true;
      mapped.group.traverse(mesh=>{
        if(mesh.isMesh&&mesh.name!=='GSI orthophoto')mesh.material.clippingPlanes=[cutPlane];
      });
    }
    host.dataset.roofSource=mapped?.source||'Scenario geometry';host.dataset.buildingId=mapped?.buildingId||'';
    host.dataset.roofLod=String(mapped?.lod||'scenario');host.dataset.panelCount=String(mapped?.panelCount??property?.panel_count??0);
    const sampleFlight=flightPath(district.anchors);
    if(software){
      const simple=lowDetail(district.anchors,mapped);
      if(mapped){mapped.group.removeFromParent();simple.add(mapped.group);}
      disposeGroup(district.group);
      district.group=simple;district.pipes=[];
    } else daylightMaterials(district.group);
    scene.add(district.group);
    const yard=equipmentYard(district.anchors);scene.add(yard.group);
    const feeder=feederBranches(district.anchors);scene.add(feeder.group);
    const ground=new THREE.Mesh(new THREE.PlaneGeometry(900,900),new THREE.MeshStandardMaterial({color:paper,roughness:1}));
    ground.rotation.x=-Math.PI/2;ground.position.y=-1.31;ground.receiveShadow=true;scene.add(ground);
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    let alive=true,visible=true,geo=null,redraw=true,width=1,height=1,hasBlock=false;
    if(mapped&&!software)mapped.loadBlock().then(block=>{
      if(!alive||!block)return;
      hasBlock=true;redraw=true;renderer.shadowMap.needsUpdate=true;
      host.dataset.blockBuildings=String(block.records.length+1);
      block.group.traverse(object=>{if(object.isMesh)object.material.clippingPlanes=[cutPlane];});
    }).catch(()=>{});
    let time=0,prev=0,id=0,lastP=-1,lastNetwork=null,hours={},painted=false,lastInspection,lastCinematic;
    const resize=()=>{
      width=Math.max(1,host.clientWidth);height=Math.max(1,host.clientHeight);
      renderer.setSize(width,height);camera.aspect=width/height;camera.updateProjectionMatrix();redraw=true;
    };
    const ro=new ResizeObserver(resize);ro.observe(host);resize();
    const io=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;redraw=true;});io.observe(host);
    // Source layers use actual OSM building footprints, with scenario heights around the modeled block.
    geographicContext(city,[lat,lon],mapped?0:48,mapped?0:39,mapped).then(map=>{
      if(!alive){disposeGroup(map);return;}
      geo=map;daylightMaterials(map);
      map.traverse(m=>{m.castShadow=false;});
      scene.add(map);redraw=true;
      if(!software) renderer.shadowMap.needsUpdate=true;
    }).catch(()=>{});
    if(!software) renderer.shadowMap.needsUpdate=true;
    const pos=new THREE.Vector3(),direction=new THREE.Vector3(),lastDirection=new THREE.Vector3();
    function frame(now) {
      id=requestAnimationFrame(frame);
      const options=runtime.current;
      const p=clamp(Number(options.progressRef?.current)||0);
      if(!visible||document.hidden||p<.30||now-prev<(software?58:26))return;
      const network=options.state?.network;
      if(network!==lastNetwork){hours=selectedHours(network);lastNetwork=network;redraw=true;}
      if(options.inspection!==lastInspection){lastInspection=options.inspection;redraw=true;}
      if(options.cinematic!==lastCinematic){
        lastCinematic=options.cinematic;redraw=true;
        for(const pipe of district.pipes){
          for(const dot of pipe.dots){
            if(!dot.material?.color)continue;
            dot.userData.normalFlowColor??=dot.material.color.getHex();
            dot.material.color.setHex(options.cinematic?0x6df3ff:dot.userData.normalFlowColor);
          }
        }
      }
      const phase=phaseAt(p);
      const inspected=options.inspection&&network?.[options.inspection.mode]?.hours?.[options.inspection.hour];
      const row=inspected??hours[phase];
      sampleSun(p,hours,sunlight,direction);
      if(lastDirection.distanceToSquared(direction)>.00004){
        lastDirection.copy(direction);redraw=true;
        const height=Math.max(0,direction.y);
        sun.position.set(direction.x,direction.y,direction.z).multiplyScalar(80);
        sun.intensity=height>0?1.05+1.4*height:0;
        sky.intensity=.65+.65*Math.sqrt(height);
        scene.environmentIntensity=.26+.42*Math.sqrt(height);
        if(!software)renderer.shadowMap.needsUpdate=true;
      }
      const moving=!options.paused&&!reduced.matches&&!!row&&!software;
      if(!redraw&&Math.abs(p-lastP)<.00008&&!moving)return;
      const dt=Math.min(.08,Math.max(0,(now-prev)/1000));prev=now;
      if(moving)time+=dt;
      const shot=sampleFlight(p);
      const distance=shot.distance*Math.max(1,1.04/camera.aspect);
      const horizontal=distance*Math.cos(shot.elevation);
      camera.position.set(shot.focus.x+horizontal*Math.sin(shot.bearing),shot.focus.y+distance*Math.sin(shot.elevation),shot.focus.z+horizontal*Math.cos(shot.bearing));
      camera.lookAt(shot.focus);
      host.dataset.flightPhase=phase;host.dataset.flightHour=row?String(row.hour):'';
      // The survey is visible during descent. At detail scale the modeled infrastructure fills the frame.
      if(geo)geo.visible=!hasBlock&&(mapped?(p<.60||p>.936):!software||p<.58);
      if(mapped){
        const proposed=p>=.612;
        if(proposed!==mapped.modules.visible&&!software)renderer.shadowMap.needsUpdate=true;
        mapped.modules.visible=proposed;
        // The compute hall is a cutaway. Crop intervening houses along the viewing direction.
        const cutaway=p>.828&&p<.939;
        if(!software){
          if(cutaway){
            const direction=shot.focus.clone().sub(camera.position).normalize();
            cutPlane.setFromNormalAndCoplanarPoint(direction,shot.focus.clone().addScaledVector(direction,-2.8));
          }else{cutPlane.normal.set(0,1,0);cutPlane.constant=5000;}
        }else{
          mapped.house.visible=!cutaway;
          mapped.context.children.forEach(o=>{if(o.name!=='GSI orthophoto')o.visible=!cutaway;});
        }
      }
      for(const pipe of district.pipes){
        const power=Number(row?.[pipe.key]||0), active=power>.00001;
        pipe.track.visible=active;
        for(const [i,dot] of pipe.dots.entries()){
          dot.visible=active;
          if(active)dot.position.copy(pipe.route.getPointAt((time*(.14+.075*Math.log1p(power))+i/3)%1,pos));
        }
      }
      const networkView=p>.928;
      feeder.group.visible=networkView;
      if(networkView){
        for(const branch of feeder.routes){
          const generation=network?.rooftops?.[branch.index]?.solar_profile?.[row?.hour]||0;
          branch.dot.visible=branch.line.visible=generation>.00001;
          if(branch.dot.visible)branch.dot.position.copy(branch.curve.getPointAt((time*.13+branch.index*.111)%1,pos));
        }
      }
      yard.meters.forEach((meter,i)=>{
        const cell=row?.battery_states?.[i],capacity=network?.batteries?.[i]?.capacity_kwh;
        const fill=capacity?clamp((cell?.soc||0)/capacity):0;
        meter.visible=fill>0;meter.scale.z=Math.max(.001,fill);
      });
      const usage=clamp((row?.gpu_slots_used||0)/(network?.inputs?.gpu_slots||1));
      yard.lights.count=Math.round(60*usage);
      renderer.render(scene,camera);
      if(!painted){painted=true;options.onReady?.();}
      lastP=p;redraw=false;
    }
    id=requestAnimationFrame(frame);
    return ()=>{
      alive=false;mapped?.closeBlock();cancelAnimationFrame(id);ro.disconnect();io.disconnect();disposeGroup(scene);
      scene.environment?.dispose();sun.shadow.dispose();renderer.dispose?.();node.remove();
    };
  },[city,lat,lon,property?.id,property?.roof_model?.building_id,property?.roof_model?.lod,property?.area_m2,property?.panel_count,property?.measurement_date,property?.date,property?.source]);
  return <div ref={holder} className="flight-stage" role="img" aria-label="Scroll-driven three-dimensional flight from the mapped neighborhood to a solar roof, shared battery storage, and a GPU compute hall." style={{position:'absolute',inset:0,overflow:'hidden',pointerEvents:'none',background:'#f7f7f4'}}/>;
}
