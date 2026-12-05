import React,{useEffect,useRef,useState} from 'react';
import {ArrowUpRight,ChevronRight,Cpu,LocateFixed,MapPin,ScanLine,ShieldCheck} from 'lucide-react';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {mappedBuilding} from './mapped-building';
import {houseCourt} from './house-court';
import SolarScene,{photovoltaicMaterial} from './SolarScene';
import {surveyEnvironment} from './flight-infrastructure';
import './factory-site-view.css';

const stages=[
  {id:'site',name:'Rooftop assessment',short:'Roof',focus:'Surveyed roof',icon:ScanLine},
  {id:'compute',name:'Energy and compute dispatch',short:'Dispatch',focus:'Array connection',icon:Cpu},
  {id:'verify',name:'Policy verification',short:'Verification',focus:'Building footprint',icon:ShieldCheck},
];
const sourceTools=new Set(['write_requirements','regional_resource_assessment','blender_rooftop_physics','simulate_rooftop_physics_dispatch','audit_rooftop_physics_dispatch','nasa_power.hourly + roof_capacity']);
const verificationTools=new Set(['pytest','inspect_failure_report','apply_validated_policy_template','evaluate_candidate','promote_policy']);
function byStage(events){
  const result={site:[],compute:[],verify:[]};let verifying=false;
  for(const e of events){
    if(verificationTools.has(e.tool))verifying=true;
    result[verifying?'verify':sourceTools.has(e.tool)?'site':'compute'].push(e);
  }
  return result;
}
const number=(v,digits=1)=>Number.isFinite(v)?v.toLocaleString('en-US',{maximumFractionDigits:digits}):null;
function facts(event){
  const out=event?.output||{};
  const rows=[
    ['Installable solar',out.capacity_kw,'kWp'],['Modeled generation',out.modeled_kwh,'kWh'],
    ['Shade loss',out.shade_loss_kwh,'kWh'],['Scheduled work',out.completed_gpu_hours,'GPU·h'],
    ['Renewable compute',out.renewable_compute_pct,'%'],['Peak import',out.peak_import_kw,'kW']
  ].filter(([,v])=>Number.isFinite(v)).map(([k,v,u])=>[k,number(v,2)+' '+u]);
  if(Number.isFinite(out.passed_count)&&Number.isFinite(out.test_count))rows.push(['Checks passed',out.passed_count+' / '+out.test_count]);
  if(Array.isArray(out.cases))rows.push(['Feasible scenarios',out.cases.filter(x=>x.feasible).length+' / '+out.cases.length]);
  if(typeof out.version==='string')rows.push(['Policy',out.version]);
  if(typeof out.measurement_date==='string')rows.push(['Study date',out.measurement_date]);
  return rows.slice(0,3);
}
const clock=value=>value?new Date(value).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'';

function SiteModel({property,phase,working,tone,focusText}) {
  const host=useRef(null),tag=useRef(null),live=useRef(null);
  const [unavailable,setUnavailable]=useState(false);
  const mapped=Boolean(property.roof_model?.surfaces?.length||property.outline_xy_m?.length>=3);
  const revision=property.roof_model?.revision||property.roof_model?.building_id||'outline';
  useEffect(()=>{
    if(!mapped)return;
    const el=host.current;
    let renderer;
    try{renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'low-power'});}
    catch{setUnavailable(true);return;}
    const model=mappedBuilding(property,photovoltaicMaterial);
    if(!model){renderer.dispose();setUnavailable(true);return;}
    setUnavailable(false);
    el.appendChild(renderer.domElement);
    el.dataset.building=model.buildingId;el.dataset.panels=String(model.panelCount);
    renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.6));renderer.toneMapping=THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure=1.15;renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    const scene=new THREE.Scene();scene.background=new THREE.Color('#e7e7de');
    scene.environment=surveyEnvironment();scene.environmentIntensity=.62;
    model.context.visible=false;scene.add(model.group);
    const court=model.finishes?houseCourt(model):null;if(court)scene.add(court);
    const bounds=model.anchor.bounds,center=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());
    const scale=Math.max(size.x,size.z,size.y);
    const roof=model.anchor.point.clone(),outlet=model.outlet?.clone()||roof.clone();
    const surfaceY=bounds.min.y+.09,ring=model.anchor.groundRing||[];
    const sky=new THREE.HemisphereLight(0xf2f4ec,0xb9ac94,1.42);
    const sun=new THREE.DirectionalLight(0xffedce,2.3);sun.position.set(-19,37,19).add(center);
    sun.target.position.copy(center);sun.castShadow=true;
    Object.assign(sun.shadow.camera,{left:-scale*1.45,right:scale*1.45,top:scale*1.45,bottom:-scale*1.45,near:1,far:105});
    sun.shadow.mapSize.set(1024,1024);sun.shadow.normalBias=.015;scene.add(sun,sun.target,sky);
    renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=true;
    const camera=new THREE.PerspectiveCamera(36,1,.12,500);
    const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.enablePan=false;
    controls.minDistance=scale*.83;controls.maxDistance=scale*6.5;controls.maxPolarAngle=Math.PI*.47;
    const green='#226c56',lineMat=new THREE.LineBasicMaterial({color:green,transparent:true,opacity:.87,depthTest:false});
    function line(points){
      const obj=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),lineMat);
      obj.renderOrder=8;scene.add(obj);return obj;
    }
    const points=ring.map(([x,z])=>new THREE.Vector3(x,surfaceY,z));
    const perimeter=points.length?line([...points,points[0]]):null;
    const crest=roof.clone();crest.y=bounds.max.y+.12;
    const routed=outlet.clone();routed.x=bounds.max.x+.18;routed.z=THREE.MathUtils.clamp(outlet.z,bounds.min.z+.2,bounds.max.z-.2);
    const circuit=line([outlet,outlet.clone().setY(outlet.y+.09),routed.clone().setY(outlet.y+.09),routed.clone().setY(surfaceY+.68)]);
    const beacon=new THREE.Mesh(new THREE.SphereGeometry(scale*.020,14,10),new THREE.MeshBasicMaterial({color:green,depthTest:false}));
    beacon.renderOrder=10;scene.add(beacon);
    const pulse=new THREE.Mesh(new THREE.RingGeometry(scale*.028,scale*.038,34),new THREE.MeshBasicMaterial({color:green,transparent:true,depthTest:false,side:THREE.DoubleSide}));
    pulse.renderOrder=9;scene.add(pulse);
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    let activePhase='site',isWorking=false,hasFocus=false,visible=true,dirty=true,frame,transition=null,width=1,height=1;
    const aim=new THREE.Vector3(),targetPos=new THREE.Vector3(),marker=new THREE.Vector3();
    function pose(animate){
      aim.copy(center);aim.y-=size.y*.07;
      const a=activePhase==='compute'?[1.25,.70,.56]:activePhase==='verify'?[.7,1.12,.98]:[1.06,.78,1.04];
      const distance=scale*(activePhase==='verify'?2.42:2.1)*Math.max(1,1.04/camera.aspect);
      targetPos.copy(aim).addScaledVector(new THREE.Vector3(...a).normalize(),distance);
      if(animate&&!reduced.matches){transition={t:performance.now(),from:camera.position.clone(),look:controls.target.clone()};}
      else{transition=null;camera.position.copy(targetPos);controls.target.copy(aim);controls.update();}
      dirty=true;
    }
    function set(phase,work,tint,enabled=true){
      const change=activePhase!==phase;activePhase=phase;isWorking=work;hasFocus=enabled;
      el.dataset.phase=phase;el.dataset.working=String(work);
      lineMat.color.set(tint);beacon.material.color.set(tint);pulse.material.color.set(tint);
      circuit.visible=enabled&&phase==='compute';if(perimeter)perimeter.visible=enabled&&phase==='verify';
      model.returns.visible=work&&phase==='site'&&Boolean(model.returns.children.length);
      marker.copy(phase==='compute'?outlet:phase==='verify'&&points.length?points.reduce((p,q)=>p.x+p.z>q.x+q.z?p:q):crest);
      beacon.position.copy(marker);pulse.position.copy(marker);beacon.visible=enabled;
      pulse.visible=work&&!reduced.matches;if(change)pose(true);dirty=true;
    }
    function resize(){width=el.clientWidth;height=el.clientHeight;if(!width||!height)return;
      renderer.setSize(width,height,false);camera.aspect=width/height;camera.updateProjectionMatrix();pose(false);}
    const resizeObserver=new ResizeObserver(resize);resizeObserver.observe(el);resize();
    const onScreen=new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;dirty=true;});onScreen.observe(el);
    controls.addEventListener('start',()=>{transition=null;});
    controls.addEventListener('change',()=>{dirty=true;});
    const projected=new THREE.Vector3();
    function render(now){
      frame=requestAnimationFrame(render);if(!visible||document.hidden||!width||!height)return;
      if(transition){const t=Math.min(1,(now-transition.t)/530),k=t*t*(3-2*t);
        camera.position.lerpVectors(transition.from,targetPos,k);controls.target.lerpVectors(transition.look,aim,k);if(t===1)transition=null;dirty=true;}
      controls.update();
      if(isWorking&&!reduced.matches){const t=(now%1800)/1800;pulse.scale.setScalar(1+t*2.3);
        pulse.material.opacity=.72*(1-t);pulse.quaternion.copy(camera.quaternion);dirty=true;}
      if(!dirty)return;
      renderer.render(scene,camera);
      if(tag.current){projected.copy(marker).project(camera);tag.current.hidden=!hasFocus||Math.abs(projected.x)>.9||Math.abs(projected.y)>.88;
        tag.current.style.left=(projected.x*.5+.5)*100+'%';tag.current.style.top=(-projected.y*.5+.5)*100+'%';}
      dirty=false;
    }
    const api={set,reset:()=>pose(true),key:(key)=>{
      const delta={ArrowLeft:-.16,ArrowRight:.16}[key];if(!delta)return false;
      const orbit=new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));orbit.theta+=delta;
      transition=null;camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(orbit));controls.update();dirty=true;return true;
    }};
    live.current=api;set('site',false,green,false);frame=requestAnimationFrame(render);
    return ()=>{live.current=null;cancelAnimationFrame(frame);model.closeBlock?.();resizeObserver.disconnect();onScreen.disconnect();controls.dispose();
      const materials=new Set(),geometries=new Set(),textures=new Set();
      scene.traverse(o=>{if(o.geometry)geometries.add(o.geometry);for(const m of [].concat(o.material||[]))materials.add(m);});
      for(const m of materials){for(const v of Object.values(m))if(v?.isTexture)textures.add(v);m.dispose();}
      for(const g of geometries)g.dispose();for(const t of textures)t.dispose();
      scene.environment.dispose();sun.shadow.dispose();renderer.dispose();renderer.domElement.remove();};
  },[mapped,property.id,revision,property.panel_count,property.area_m2]);
  useEffect(()=>{live.current?.set(phase,working,tone,Boolean(focusText));},[phase,working,tone,focusText,property.id,revision,property.panel_count,property.area_m2]);
  return <div className="factory-visual">
    {mapped?<div className="factory-model" ref={host} role="img" tabIndex={0} aria-label={'3D mission site, '+property.name+'. Drag or use arrow keys to orbit.'}
      onKeyDown={e=>{if(live.current?.key(e.key))e.preventDefault();}}/>:
      <SolarScene variant="survey" property={property} city={property.city} stage={3} paused hour={12}/>}
    {mapped&&<span className="factory-scene-marker" ref={tag} hidden>{focusText}</span>}
    {unavailable&&<p className="factory-model-unavailable">The 3D model is unavailable on this device.</p>}
    {mapped&&!unavailable&&<button className="factory-camera-reset" aria-label="Reset mission site camera" onClick={()=>live.current?.reset()}><LocateFixed size={16}/></button>}
    <div className="factory-model-caption">{property.roof_model?.surveyed_roof?'Surveyed building · Proposed solar array':mapped?'Mapped footprint · Modeled roof':'Simulated rooftop'}<span>Drag to orbit</span></div>
  </div>;
}

export default function FactorySiteView({property,run,events,onSetup}){
  const [review,setReview]=useState(null),[picked,setPicked]=useState(null);
  const bound=Boolean(run?.id&&run.mission&&run.site?.id===property.id);
  const ownEvents=bound?events.filter(e=>e.run_id===run.id):[],grouped=byStage(ownEvents);
  const live=bound&&run.status==='running';
  const actual=stages.some(s=>s.id===run?.phase)?run.phase:'site';
  const phase=bound?(review?.run===run.id?review.phase:actual):'site';
  const stage=stages.find(s=>s.id===phase),history=grouped[phase],latest=history.at(-1);
  const event=history.find(e=>e.id===picked&&e.run_id===run?.id)||latest;
  const working=live&&phase===actual;
  const elsewhere=!bound&&run?.status==='running';
  const stateLabel=bound?({running:'Mission running',completed:'Mission complete',failed:'Mission stopped'}[run.status]||'Mission recorded'):
    elsewhere?'Another mission is active':'Awaiting launch';
  const evidence=facts(event),stopped=bound&&run.status==='failed',tone=stopped?'#9c5037':phase==='compute'?'#a06a26':'#226c56';
  const other=run?.id&&!bound;
  let focusText=bound?stage.focus:null;
  if(phase==='site'&&!property.roof_model?.surveyed_roof&&bound)focusText='Modeled roof';
  if(phase==='compute'&&bound&&!property.panel_count)focusText='Modeled connection';
  function showPhase(id){setReview(id===actual?null:{run:run.id,phase:id});setPicked(null);}
  return <section className="factory-site" aria-label="Building mission" data-site={property.id} data-run={bound?run.id:''} data-status={bound?run.status:'idle'} data-phase={phase}>
    <header className="factory-site-heading"><div><span className="factory-place"><MapPin size={13}/>{[...new Set([property.neighborhood,property.city].filter(Boolean))].join(', ')}</span><h2>{property.name}</h2></div>
      <a href="#map?view=neighborhood">Tokyo neighborhood <ArrowUpRight size={15}/></a></header>
    <div className="factory-site-work">
      <SiteModel property={property} phase={phase} working={working} tone={tone} focusText={focusText}/>
      <section className="factory-work-receipt" aria-label="Site mission evidence" style={{'--factory-stage-color':tone}}>
        <div className="factory-run-state" data-live={live} data-stopped={stopped}><i/>{stateLabel}</div>
        <h3>{bound?stage.name:'Assess this rooftop'}</h3>
        {!bound?<><p>{other?(run.site?.name?(elsewhere?'The active mission is at ':'The latest recorded run belongs to ')+run.site.name+'.':
          elsewhere?'The active run has no recorded building association.':'The last run has no recorded building association.'):
          'Start the agents to assess this rooftop, schedule flexible computing and verify the resulting policy.'}</p>
          <button className="factory-setup" onClick={onSetup}>Mission controls <ChevronRight size={15}/></button></>:
        <>
          <div className="factory-phase-tabs" role="group" aria-label="Review mission phases">{stages.map(s=>{
            const reports=grouped[s.id].length,enabled=reports>0||s.id===actual;
            return <button key={s.id} type="button" aria-pressed={phase===s.id} disabled={!enabled} onClick={()=>showPhase(s.id)}><s.icon size={13}/>{s.short}</button>;
          })}</div>
          {working&&<p className="factory-stage-progress" role="status">Following the current phase</p>}
          {event?<div className="factory-record">
            <div className="factory-record-meta"><b>{event.agent}</b><span>{event.status==='failed'?'Failed check':'Recorded'} · {clock(event.timestamp)}</span></div>
            <h4>{event.task}</h4><p>{event.decision}</p>
            {evidence.length>0&&<dl>{evidence.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
            <small>Event #{event.id} · <code>{event.tool}</code></small>
            {history.length>1&&<label className="factory-receipt-select"><span>Phase evidence</span><select value={event.id} onChange={e=>setPicked(Number(e.target.value))}>{[...history].reverse().map(r=><option key={r.id} value={r.id}>#{r.id} · {r.task}</option>)}</select></label>}
          </div>:<p>{working?'Waiting for the first tool result in this phase.':'This phase has no recorded tool result.'}</p>}
          {stopped&&<p className="factory-run-diagnosis">{run.error||run.decision}</p>}
          {live&&phase!==actual&&<button className="factory-setup" onClick={()=>{setReview(null);setPicked(null);}}>Follow live phase <ChevronRight size={14}/></button>}
        </>}
      </section>
    </div>
  </section>;
}
