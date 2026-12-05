import React, {useEffect, useRef, useState} from 'react';
import {ArrowUpRight, Crosshair, House, Layers3, Minus, Plus, Tags} from 'lucide-react';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {SVGRenderer} from 'three/addons/renderers/SVGRenderer.js';
import {mappedBuilding} from './mapped-building';
import {SurveyLayers} from './SurveyEvidence';
import {photovoltaicMaterial} from './SolarScene';
import {surveyEnvironment} from './flight-infrastructure';
import {houseCourt} from './house-court';
import {frameBlock,selectedHouseRecord,blockSelectionOutline} from './neighborhood-camera';
import {createSiteDiagram,houseCallouts,neighborhoodCallouts} from './site-diagram';
import './plateau-house-view.css';

export default function PlateauHouseView({property, analysis, coordinateLink, mapOverlay,blockMode=false,onViewChange,blockActions,onBlockReady,onBuilding}) {
  const host=useRef(null),live=useRef(null),diagramHost=useRef(null),state=useRef(null);
  const [retry,setRetry]=useState(0);
  const [unavailable,setUnavailable]=useState(false);
  const model=property.roof_model;
  const [panels,setPanels]=useState(true),[points,setPoints]=useState(false);
  const [architecture,setArchitecture]=useState(true),[neighborhood,setNeighborhood]=useState(false);
  const [viewpoint,setViewpoint]=useState('house');
  const [labels,setLabels]=useState(true);
  state.current={blockMode,onBlockReady,onBuilding,panels,architecture,labels};
  const geometryKey=model?.revision||model||property.outline_xy_m;
  useEffect(()=>{
    const element=host.current;
    const building=mappedBuilding(property,photovoltaicMaterial);
    if(!building){setUnavailable(true);return;}
    setUnavailable(false);
    let renderer,software=false;
    try {renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'low-power'});}
    catch {renderer=new SVGRenderer();renderer.setQuality('low');software=true;}
    if(!software){
      renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.8));
      renderer.shadowMap.enabled=true;
      renderer.shadowMap.type=THREE.PCFSoftShadowMap;
      renderer.toneMapping=THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure=1.13;
    }
    element.appendChild(renderer.domElement);
    element.dataset.building=building.buildingId;
    element.dataset.panels=String(building.panelCount);
    element.dataset.architecture=building.finishes?'modeled':'envelope';
    const scene=new THREE.Scene();scene.background=new THREE.Color('#e0e3df');
    scene.fog=new THREE.FogExp2('#e0e3df',.012);
    if(!software){scene.environment=surveyEnvironment();scene.environmentIntensity=.65;}
    const sky=new THREE.HemisphereLight('#e1edf8','#b9ac95',1.35);
    scene.add(building.group,sky);
    const court=building.finishes?houseCourt(building):null;
    if(court){scene.add(court);building.context.visible=false;}
    const sun=new THREE.DirectionalLight('#fff0da',2.35);
    sun.position.set(-20,42,15);
    sun.castShadow=!software;
    Object.assign(sun.shadow.camera,{left:-14,right:14,top:14,bottom:-14,near:.5,far:100});
    sun.shadow.mapSize.set(2048,2048);sun.shadow.normalBias=.012;sun.shadow.bias=-.00012;
    if(!software)renderer.shadowMap.autoUpdate=false;
    scene.add(sun);
    const camera=new THREE.PerspectiveCamera(35,1,.15,2200);
    const controls=new OrbitControls(camera,renderer.domElement);
    const center=building.anchor.bounds.getCenter(new THREE.Vector3());
    controls.target.copy(center);
    const size=building.anchor.bounds.getSize(new THREE.Vector3());
    const extent=Math.max(size.x,size.y,size.z);
    controls.minDistance=Math.max(3,extent*.45);controls.maxDistance=Math.max(100,extent*8);
    controls.maxPolarAngle=Math.PI*.482;controls.enableDamping=true;
    let transition=null,preset=state.current.blockMode?'block':'house',lastWidth=0,needsDraw=true,frame;
    let expanded=null,active=null,outline=null;
    const hero=selectedHouseRecord(building,property);
    const diagram=createSiteDiagram(diagramHost.current);
    let items=[],solids=[],lastVisibilityCheck=-Infinity;
    const checkedAt=new THREE.Vector3(Infinity,0,0),visibility=new Map(),probe=new THREE.Raycaster();
    function updateDiagram(){
      const s=state.current;
      items=s.blockMode?neighborhoodCallouts(expanded,building,active,property):houseCallouts(building,property,s.panels,s.architecture);
      solids=[building.house.getObjectByName('Surveyed walls'),building.house.getObjectByName('Roof surfaces')].filter(Boolean);
      if(s.blockMode&&expanded)solids.push(...expanded.buildings.children.filter(m=>m.name.startsWith('Surveyed block')));
      visibility.clear();needsDraw=true;
    }
    function clearSight(p){
      if(visibility.has(p))return visibility.get(p);
      const dir=p.clone().sub(camera.position),dist=dir.length();
      probe.set(camera.position,dir.normalize());probe.far=Math.max(.1,dist-.32);
      const clear=probe.intersectObjects(solids,false).length===0;
      visibility.set(p,clear);return clear;
    }
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    function putCamera(next,animate){
      preset=next;
      let target=center.clone(),position;
      if(next==='block'){
        const bounds=expanded?.bounds||building.neighbors.reduce((box,b)=>box.union(b.bounds),building.anchor.bounds.clone());
        ({target,position}=frameBlock(bounds,camera));
      }else if(next==='building'&&active){
        target.set(active.center[0],active.ground+active.height*.48,active.center[1]);
        const size=new THREE.Box2().setFromPoints(active.ring.map(([x,z])=>new THREE.Vector2(x,z))).getSize(new THREE.Vector2());
        const dist=Math.max(size.length()*.98,active.height*1.25,10)*1.92*Math.max(1,1.2/camera.aspect);
        position=target.clone().addScaledVector(new THREE.Vector3(.62,1,.80).normalize(),dist);
      }else{
        const roof=next==='roof';
        target.y=roof?building.anchor.point.y-.28:center.y-.97;
        const distance=extent*(roof?1.48:2.15)*Math.max(1,1.30/camera.aspect);
        position=target.clone().addScaledVector((roof?new THREE.Vector3(.48,1.52,.78):new THREE.Vector3(1.03,.50,.92)).normalize(),distance);
      }
      if(animate&&!reduced.matches){
        const from=new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
        const to=new THREE.Spherical().setFromVector3(position.clone().sub(target));
        const turn=Math.atan2(Math.sin(to.theta-from.theta),Math.cos(to.theta-from.theta));
        const wide=next==='block'||next==='building'||from.radius>70;
        transition={time:performance.now(),duration:wide?950:530,from,to,turn,at:controls.target.clone(),target};
      }else{
        transition=null;camera.position.copy(position);controls.target.copy(target);controls.update();
      }
      needsDraw=true;
    }
    function invalidate(shadows=false){
      needsDraw=true;
      if(shadows&&!software)renderer.shadowMap.needsUpdate=true;
    }
    controls.addEventListener('start',()=>{transition=null;});
    controls.addEventListener('change',()=>invalidate());
    const resize=new ResizeObserver(()=>{
      const w=element.clientWidth,h=element.clientHeight;if(!w||!h)return;
      camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h,false);
      if(!lastWidth||Math.abs(w-lastWidth)>lastWidth*.22)putCamera(preset,false);
      lastWidth=w;invalidate(true);
    });resize.observe(element);
    function render(now){
      frame=requestAnimationFrame(render);
      if(document.hidden||!lastWidth)return;
      if(transition){
        const t=Math.min(1,Math.max(0,(now-transition.time)/transition.duration)),blend=t*t*(3-2*t);
        controls.target.lerpVectors(transition.at,transition.target,blend);
        const {from,to,turn}=transition;
        const arm=new THREE.Spherical(Math.exp(THREE.MathUtils.lerp(Math.log(Math.max(.1,from.radius)),Math.log(to.radius),blend)),
          THREE.MathUtils.lerp(from.phi,to.phi,blend),from.theta+turn*blend);
        camera.position.setFromSpherical(arm).add(controls.target);
        if(t===1)transition=null;
        needsDraw=true;
      }
      controls.update();
      if(needsDraw){
        renderer.render(scene,camera);
        if(state.current.labels){
          if(now-lastVisibilityCheck>160&&camera.position.distanceToSquared(checkedAt)>.008){
            visibility.clear();checkedAt.copy(camera.position);lastVisibilityCheck=now;
          }
          diagram.draw(camera,element.clientWidth,element.clientHeight,items,clearSight);
        }
        needsDraw=false;
      }
    }
    // When the aerial mosaic arrives after the first paint, light the new texels.
    const onAerial=()=>invalidate();
    building.context.addEventListener('aerialready',onAerial);
    frame=requestAnimationFrame(render);
    function select(record,focus=false){
      active=record;
      if(outline){scene.remove(outline);outline.geometry.dispose();outline.material.dispose();outline=null;}
      if(record){
        outline=blockSelectionOutline(record);outline.visible=state.current.blockMode;scene.add(outline);
      }
      state.current.onBuilding?.(record);updateDiagram();
      if(focus)putCamera('building',true);
      invalidate();
    }
    let start=null;
    const elementCanvas=renderer.domElement;
    const press=e=>{start=e.isPrimary&&e.button===0?[e.clientX,e.clientY]:null;};
    const release=e=>{
      const from=start;start=null;
      if(!state.current.blockMode||!expanded||!from||Math.hypot(e.clientX-from[0],e.clientY-from[1])>5)return;
      const rect=elementCanvas.getBoundingClientRect(),ray=new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height),camera);
      const neighbor=expanded.pick(ray);
      const visible=object=>{for(let o=object;o;o=o.parent)if(!o.visible)return false;return true;};
      const home=ray.intersectObject(building.house,true).find(hit=>hit.object.isMesh&&visible(hit.object));
      const hit=home&&(!neighbor||home.distance<neighbor.distance)?{building:hero,distance:home.distance}:neighbor;
      if(!hit)return;
      const street=ray.intersectObject(expanded.streets,true).find(part=>part.object.isMesh&&visible(part.object));
      if(!street||hit.distance<=street.distance+.03)select(hit.building);
    };
    elementCanvas.addEventListener('pointerdown',press);elementCanvas.addEventListener('pointerup',release);
    const cancelPress=()=>{start=null;};elementCanvas.addEventListener('pointercancel',cancelPress);
    function setContext(enabled){
      const box=expanded?.bounds||building.anchor.bounds;
      const aim=enabled?box.getCenter(new THREE.Vector3()):center.clone();
      const span=enabled?Math.max(70,box.getSize(new THREE.Vector3()).length()*.57):14;
      scene.fog.density=enabled ? .00065 : .012;
      controls.maxDistance=enabled?1350:Math.max(100,extent*8);
      sun.target.position.copy(aim);scene.add(sun.target);
      sun.position.copy(sun.userData.direction||new THREE.Vector3(-.4,.85,.3)).multiplyScalar(Math.max(55,span*2.1)).add(aim);
      Object.assign(sun.shadow.camera,{left:-span,right:span,top:span,bottom:-span,far:Math.max(100,span*4.5)});
      sun.shadow.camera.updateProjectionMatrix();if(outline)outline.visible=state.current.blockMode;
      invalidate(true);
    }
    live.current={camera,controls,sun,sky,scene,building,court,invalidate,putCamera,select,setContext,updateDiagram,cancelMove:()=>{transition=null;},
      async loadDistrict(){
        if(software){state.current.onBlockReady?.({error:true,requiresWebGL:true});return;}
        const result=await building.loadBlock();
        if(!result||live.current?.building!==building)return;
        expanded=result;
        const records=[hero,...result.records.slice().sort((a,b)=>Math.hypot(...a.center)-Math.hypot(...b.center))];
        state.current.onBlockReady?.({records,rawById:result.rawById,roadCount:result.streets.userData.roadCount,treeCount:result.streets.userData.treeCount});
        element.dataset.blockBuildings=String(records.length);
        if(state.current.blockMode){select(active||hero);setContext(true);if(preset==='block')putCamera('block',false);}
        invalidate(true);
      }
    };
    return ()=>{
      cancelAnimationFrame(frame);resize.disconnect();controls.dispose();live.current=null;
      building.closeBlock();
      diagram.dispose();
      elementCanvas.removeEventListener('pointerdown',press);elementCanvas.removeEventListener('pointerup',release);elementCanvas.removeEventListener('pointercancel',cancelPress);
      building.context.removeEventListener('aerialready',onAerial);
      const materials=new Set(),maps=new Set(),geometries=new Set();
      scene.traverse(object=>{
        if(object.geometry)geometries.add(object.geometry);
        for(const material of [].concat(object.material||[]))materials.add(material);
      });
      for(const material of materials){for(const value of Object.values(material))if(value?.isTexture)maps.add(value);material.dispose();}
      for(const texture of maps)texture.dispose();
      for(const geometry of geometries)geometry.dispose();
      scene.environment?.dispose();sun.shadow?.dispose();renderer.dispose?.();renderer.domElement.remove();
    };
  },[property.id,geometryKey,property.panel_count]);

  useEffect(()=>{
    if(!live.current||!analysis?.sunVector)return;
    const [east,north,up]=analysis.sunVector;
    const {sun,sky,scene}=live.current;
    sun.userData.direction=new THREE.Vector3(east,up,-north);
    sun.position.copy(sun.userData.direction).multiplyScalar(Math.max(55,sun.shadow.camera.right*2.1)).add(sun.target.position);
    const exposure=THREE.MathUtils.smoothstep(up,-.13,.22);
    sun.intensity=up>0?2.35*THREE.MathUtils.smoothstep(up,0,.22):0;
    sun.color.set('#efac74').lerp(new THREE.Color('#fff0da'),THREE.MathUtils.smoothstep(up,0,.58));
    sky.intensity=.13+1.22*exposure;
    scene.environmentIntensity=.09+.56*exposure;
    scene.background.set('#333f50').lerp(new THREE.Color('#e0e3df'),exposure);
    scene.fog.color.copy(scene.background);
    live.current.invalidate(true);
  },[analysis,model]);

  useEffect(()=>{
    const building=live.current?.building;
    if(building?.modules)building.modules.visible=panels;
    if(building?.returns)building.returns.visible=points;
    if(building?.finishes){
      building.finishes.visible=architecture;
      building.context.visible=blockMode||neighborhood;
      live.current.court.visible=!blockMode&&!neighborhood;
      for(const part of live.current.court.children)if(part.isGroup)part.visible=architecture;
    }
    live.current?.invalidate(true);
    live.current?.updateDiagram();
  },[model,panels,points,architecture,neighborhood,blockMode]);
  useEffect(()=>{live.current?.invalidate();},[labels]);

  useEffect(()=>{
    const scene=live.current;
    if(!scene)return;
    scene.setContext(blockMode||neighborhood);
    if(blockMode||neighborhood)scene.loadDistrict().catch(()=>state.current.onBlockReady?.({error:true}));
  },[blockMode,neighborhood,retry,geometryKey]);
  useEffect(()=>{
    const scene=live.current;if(!scene)return;
    scene.putCamera(blockMode?'block':'house',true);setViewpoint('house');
    if(blockActions)blockActions.current={select:scene.select,overview:()=>scene.putCamera('block',true),retry:()=>setRetry(n=>n+1)};
    return ()=>{if(blockActions)blockActions.current=null;};
  },[blockMode,geometryKey,blockActions]);

  function chooseCamera(next){
    setViewpoint(next);live.current?.putCamera(next,true);
  }

  function nudgeZoom(factor){
    if(!live.current)return;
    live.current.cancelMove();
    const {camera,controls}=live.current,offset=camera.position.clone().sub(controls.target);
    offset.setLength(THREE.MathUtils.clamp(offset.length()*factor,controls.minDistance,controls.maxDistance));
    camera.position.copy(controls.target).add(offset);controls.update();
  }
  function orbitByKey(event){
    const direction={ArrowLeft:[-.16,0],ArrowRight:[.16,0],ArrowUp:[0,-.12],ArrowDown:[0,.12]}[event.key];
    if(!live.current||!direction)return;
    event.preventDefault();
    live.current.cancelMove();
    const {camera,controls}=live.current;
    const orbit=new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    orbit.theta+=direction[0];orbit.phi=THREE.MathUtils.clamp(orbit.phi+direction[1],.08,controls.maxPolarAngle);
    camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(orbit));controls.update();
  }

  return <section className={'plateau-view'+(blockMode?' plateau-block':'')} aria-label={blockMode?'Setagaya 3D neighborhood':property.name+' 3D survey'}>
    <div className="plateau-view-stage">
      <div className="plateau-view-canvas" ref={host} tabIndex={0} onKeyDown={orbitByKey} aria-label={'Interactive 3D view of '+(blockMode?'Setagaya neighborhood':property.name)+'. Use the arrow keys to orbit.'}/>
      <div className="site-diagram" ref={diagramHost} hidden={!labels} role="group" aria-label="Diagram callouts"/>
      {unavailable?<p className="plateau-view-message" role="status">This site has no mapped building geometry.</p>:<>
        {!blockMode&&mapOverlay}
        <button className={'diagram-switch'+(blockMode?'':' diagram-switch-house')} type="button" aria-pressed={labels} onClick={()=>setLabels(v=>!v)}><Tags size={14}/>Labels</button>
        <div className="plateau-view-actions" aria-label="3D view controls">
          <button type="button" aria-label={blockMode?'Zoom in on neighborhood':'Zoom in on 3D house'} onClick={()=>nudgeZoom(.76)}><Plus size={17}/></button>
          <button type="button" aria-label={blockMode?'Zoom out from neighborhood':'Zoom out from 3D house'} onClick={()=>nudgeZoom(1.3)}><Minus size={17}/></button>
          <button type="button" aria-label="Reset 3D view" onClick={()=>blockMode?live.current?.putCamera('block',true):chooseCamera('house')}><Crosshair size={16}/></button>
        </div>
        <span className="plateau-view-hint">{blockMode?'Select a building · Drag to orbit':'Drag to orbit · Scroll or pinch to zoom'}</span>
        {model?.surveyed_roof&&!blockMode&&<div className="plateau-view-angles" role="group" aria-label="Camera angle">
          <button type="button" aria-pressed={viewpoint==='house'} onClick={()=>chooseCamera('house')}><House size={14}/>House</button>
          <button type="button" aria-pressed={viewpoint==='roof'} onClick={()=>chooseCamera('roof')}><Layers3 size={14}/>Roof</button>
        </div>}
        {blockMode&&<div className="block-home-action"><button type="button" onClick={()=>onViewChange('3d')}><House size={15}/>Setagaya House</button></div>}
      </>}
    </div>
    {!blockMode&&<SurveyLayers model={model} panels={panels} points={points} onPanels={setPanels} onPoints={setPoints}
      architecture={architecture} onArchitecture={setArchitecture} neighborhood={neighborhood} onNeighborhood={setNeighborhood}/>}
    <footer className="plateau-view-credit"><span>{model?.roof_fit?.url&&<><a href={model.roof_fit.url} target="_blank" rel="noreferrer">Tokyo LiDAR</a> · </>}
      {model?.source?.url&&<><a href={model.source.building_catalog||model.source.url} target="_blank" rel="noreferrer">{blockMode?'PLATEAU buildings and roads':'PLATEAU building envelope'}</a> · </>}
      <a href="https://maps.gsi.go.jp/development/index.html" target="_blank" rel="noreferrer">GSI aerial imagery</a></span>
      <a href={coordinateLink} target="_blank" rel="noreferrer">Open in Google Earth <ArrowUpRight size={13} aria-hidden="true"/></a></footer>
  </section>;
}
