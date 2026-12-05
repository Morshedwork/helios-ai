import React, {useEffect, useRef, useState} from 'react';
import {ArrowUpRight, Crosshair, House, Layers3, Minus, Plus} from 'lucide-react';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {SVGRenderer} from 'three/addons/renderers/SVGRenderer.js';
import {mappedBuilding} from './mapped-building';
import {SurveyLayers} from './SurveyEvidence';
import {photovoltaicMaterial} from './SolarScene';
import {surveyEnvironment} from './flight-infrastructure';
import {houseCourt} from './house-court';
import './plateau-house-view.css';

export default function PlateauHouseView({property, analysis, coordinateLink, mapOverlay}) {
  const host=useRef(null), live=useRef(null);
  const [unavailable,setUnavailable]=useState(false);
  const model=property.roof_model;
  const [panels,setPanels]=useState(true),[points,setPoints]=useState(false);
  const [architecture,setArchitecture]=useState(true),[neighborhood,setNeighborhood]=useState(false);
  const [viewpoint,setViewpoint]=useState('house');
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
    scene.add(building.group,new THREE.HemisphereLight('#e1edf8','#b9ac95',1.35));
    const court=building.finishes?houseCourt(building):null;
    if(court){scene.add(court);building.context.visible=false;}
    const sun=new THREE.DirectionalLight('#fff0da',2.35);
    sun.position.set(-20,42,15);
    sun.castShadow=!software;
    Object.assign(sun.shadow.camera,{left:-14,right:14,top:14,bottom:-14,near:.5,far:100});
    sun.shadow.mapSize.set(2048,2048);sun.shadow.normalBias=.012;sun.shadow.bias=-.00012;
    if(!software)renderer.shadowMap.autoUpdate=false;
    scene.add(sun);
    const camera=new THREE.PerspectiveCamera(35,1,.1,420);
    const controls=new OrbitControls(camera,renderer.domElement);
    const center=building.anchor.bounds.getCenter(new THREE.Vector3());
    controls.target.copy(center);
    const size=building.anchor.bounds.getSize(new THREE.Vector3());
    const extent=Math.max(size.x,size.y,size.z);
    controls.minDistance=Math.max(3,extent*.45);controls.maxDistance=Math.max(100,extent*8);
    controls.maxPolarAngle=Math.PI*.482;controls.enableDamping=true;
    let transition=null,preset='house',lastWidth=0,needsDraw=true,frame;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    function putCamera(next,animate){
      preset=next;
      const roof=next==='roof',target=center.clone();
      target.y=roof?building.anchor.point.y-.28:center.y-.20;
      const distance=extent*(roof?1.48:2.05)*Math.max(1,1.30/camera.aspect);
      const direction=roof?new THREE.Vector3(.48,1.52,.78):new THREE.Vector3(1.03,.50,.92);
      const offset=direction.normalize().multiplyScalar(distance);
      const position=target.clone().add(offset);
      if(animate&&!reduced.matches){
        transition={time:performance.now(),from:camera.position.clone(),at:controls.target.clone(),position,target};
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
        const t=Math.min(1,(now-transition.time)/530),blend=t*t*(3-2*t);
        controls.target.lerpVectors(transition.at,transition.target,blend);
        camera.position.lerpVectors(transition.from,transition.position,blend);
        if(t===1)transition=null;
        needsDraw=true;
      }
      controls.update();
      if(needsDraw){renderer.render(scene,camera);needsDraw=false;}
    }
    // When the aerial mosaic arrives after the first paint, light the new texels.
    const onAerial=()=>invalidate();
    building.context.addEventListener('aerialready',onAerial);
    frame=requestAnimationFrame(render);
    live.current={camera,controls,sun,building,court,invalidate,putCamera,cancelMove:()=>{transition=null;}};
    return ()=>{
      cancelAnimationFrame(frame);resize.disconnect();controls.dispose();live.current=null;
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
  },[property.id,model,property.panel_count]);

  useEffect(()=>{
    if(!live.current||!analysis?.sunVector)return;
    const [east,north,up]=analysis.sunVector, sun=live.current.sun;
    sun.position.set(east,up,-north).multiplyScalar(55);
    sun.intensity=up>0?2.35:0;
    live.current.invalidate(true);
  },[analysis,model]);

  useEffect(()=>{
    const building=live.current?.building;
    if(building?.modules)building.modules.visible=panels;
    if(building?.returns)building.returns.visible=points;
    if(building?.finishes){
      building.finishes.visible=architecture;
      building.context.visible=neighborhood;
      live.current.court.visible=!neighborhood;
      for(const part of live.current.court.children)if(part.isGroup)part.visible=architecture;
    }
    live.current?.invalidate(true);
  },[model,panels,points,architecture,neighborhood]);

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

  return <section className="plateau-view" aria-label={property.name+' 3D survey'}>
    <div className="plateau-view-stage">
      <div className="plateau-view-canvas" ref={host} tabIndex={0} onKeyDown={orbitByKey} aria-label={'Interactive 3D view of '+property.name+'. Use the arrow keys to orbit.'}/>
      {unavailable?<p className="plateau-view-message" role="status">This site has no mapped building geometry.</p>:<>
        {mapOverlay}
        <div className="plateau-view-actions" aria-label="3D view controls">
          <button type="button" aria-label="Zoom in on 3D house" onClick={()=>nudgeZoom(.76)}><Plus size={17}/></button>
          <button type="button" aria-label="Zoom out from 3D house" onClick={()=>nudgeZoom(1.3)}><Minus size={17}/></button>
          <button type="button" aria-label="Reset 3D view" onClick={()=>chooseCamera('house')}><Crosshair size={16}/></button>
        </div>
        <span className="plateau-view-hint">Drag to orbit · Scroll or pinch to zoom</span>
        {model?.surveyed_roof&&<div className="plateau-view-angles" role="group" aria-label="Camera angle">
          <button type="button" aria-pressed={viewpoint==='house'} onClick={()=>chooseCamera('house')}><House size={14}/>House</button>
          <button type="button" aria-pressed={viewpoint==='roof'} onClick={()=>chooseCamera('roof')}><Layers3 size={14}/>Roof</button>
        </div>}
      </>}
    </div>
    <SurveyLayers model={model} panels={panels} points={points} onPanels={setPanels} onPoints={setPoints}
      architecture={architecture} onArchitecture={setArchitecture} neighborhood={neighborhood} onNeighborhood={setNeighborhood}/>
    <footer className="plateau-view-credit"><span>{model?.roof_fit?.url&&<><a href={model.roof_fit.url} target="_blank" rel="noreferrer">Tokyo LiDAR roof</a> · </>}
      {model?.source?.url&&<><a href={model.source.url} target="_blank" rel="noreferrer">Building envelope</a> · </>}
      <a href="https://maps.gsi.go.jp/development/index.html" target="_blank" rel="noreferrer">GSI aerial imagery</a></span>
      <a href={coordinateLink} target="_blank" rel="noreferrer">Open in Google Earth <ArrowUpRight size={13} aria-hidden="true"/></a></footer>
  </section>;
}
