import React, {lazy, Suspense, useEffect, useMemo, useRef, useState} from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {ArrowUpRight, BatteryCharging, Box, Cpu, Crosshair, House, Layers, Map, Minus, Network, Plus, UtilityPole} from 'lucide-react';
import {defaultFocusSite, studyCoordinates} from './study-sites';
import {siteSunlight} from './sunlight';
import './live-site-scene.css';

const Survey = lazy(() => import('./PlateauHouseView'));
const Infrastructure = lazy(() => import('./FlightStage'));
const center = studyCoordinates.Tokyo;
// Tile extent of the offline GSI seamlessphoto mosaic (z18, 6 × 6 tiles).
const aerialBounds = L.latLngBounds([35.64167318460059,139.64996337890625], [35.648369157374255,139.658203125]);
const views = [['map','Aerial',Map],['roof','Roof model',Box],['network','Energy flows',Network]];
const assets = [
  {id:'solar', name:'Solar roof', icon:House, camera:.655},
  {id:'battery', name:'Battery', icon:BatteryCharging, camera:.76},
  {id:'compute', name:'Compute', icon:Cpu, camera:.891},
  {id:'grid', name:'Grid', icon:UtilityPole, camera:.965},
];
const n = (value, digits = 1) => Number.isFinite(value) ? value.toLocaleString('en-US',{maximumFractionDigits:digits}) : '—';
const east = (value) => value?.toFixed(5) ?? '—';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function GeoView({mission, onView}) {
  const host = useRef(null), map = useRef(null);
  const explored = useRef(false);
  const [pointed,setPointed] = useState(null);
  const [survey,setSurvey] = useState(null);
  const [imageError,setImageError] = useState(false);
  const [scale,setScale] = useState(20);
  const discovery = mission?.artifacts?.discovery;
  const selected = discovery?.selected ?? defaultFocusSite.footprint_id;
  const site = mission?.property;
  const focus = pointed ?? selected;
  const previewRoof = useMemo(() => survey ? [{
    footprint_id:survey.footprint_id,coordinates:survey.roof_outline,area_m2:survey.footprint_area_m2
  }] : [],[survey]);
  // Discovery publishes one immutable candidate set per mission. Polling returns
  // fresh object identities; preserving these polygons also preserves key focus.
  const roofs = useMemo(()=>discovery?.candidates??previewRoof,[mission?.id,discovery?.selected,previewRoof]);
  const active = roofs.find(roof=>roof.footprint_id===focus) ?? roofs.find(roof=>roof.footprint_id===selected);
  const position = active ? L.latLngBounds(active.coordinates).getCenter() : L.latLng(center);

  useEffect(()=>{
    if(discovery)return;
    const controller = new AbortController();
    const query=new URLSearchParams({city:'Tokyo',latitude:center[0],longitude:center[1]});
    fetch('/api/map/identify-roof?'+query,{signal:controller.signal})
      .then(response=>response.ok?response.json():null).then(result=>{if(result&&!controller.signal.aborted)setSurvey(result);})
      .catch(()=>{});
    return ()=>controller.abort();
  },[Boolean(discovery)]);

  useEffect(()=>{
    const element=host.current;
    const m=L.map(element,{zoomControl:false,attributionControl:false,keyboard:true,zoomSnap:.1,zoomDelta:.7,
      minZoom:17.5,maxZoom:21,maxBounds:aerialBounds,maxBoundsViscosity:1,scrollWheelZoom:false,
      zoomAnimation:!reducedMotion(),preferCanvas:false});
    map.current=m;
    const overlay=L.imageOverlay('/assets/setagaya-gsi-context.jpg',aerialBounds,{alt:'GSI aerial survey of Setagaya, Tokyo',
      className:'ls-aerial-image'}).addTo(m);
    overlay.on('error',()=>setImageError(true));
    function measure(){
      const width=Math.max(1,Math.min(72,element.clientWidth/5));
      setScale(Math.round(m.distance(m.containerPointToLatLng([0,0]),m.containerPointToLatLng([width,0]))));
    }
    m.setView(center,18.85);
    m.on('dragstart keydown',()=>{explored.current=true;});
    m.on('zoomend moveend',measure);
    function resize(){
      m.invalidateSize({pan:false});
      const min=m.getBoundsZoom(aerialBounds,true);
      m.setMinZoom(Math.max(17,Math.min(20,min)));
      measure();
    }
    const observer=new ResizeObserver(resize);
    observer.observe(element);resize();
    return ()=>{observer.disconnect();m.remove();map.current=null;};
  },[]);

  useEffect(()=>{
    const m=map.current,source=discovery?.candidates?.find(roof=>roof.footprint_id===selected);
    if(!m||!source||explored.current)return;
    m.flyTo(L.latLngBounds(source.coordinates).getCenter(),19.65,
      {duration:1.2,animate:!reducedMotion()});
  },[mission?.id,discovery?.selected]);

  useEffect(()=>{
    const m=map.current;
    if(!m)return;
    const layer=L.layerGroup().addTo(m);
    for(const roof of roofs){
      const primary=roof.footprint_id===selected,isFocused=roof.footprint_id===focus;
      const accent=primary?'#adffd6':'#9be8ff';
      const polygon=L.polygon(roof.coordinates,{color:accent,weight:isFocused?2.7:1.6,
        fillColor:accent,fillOpacity:isFocused?.31:.1,opacity:1,
        className:'ls-footprint'+(isFocused?' is-focused':'')}).addTo(layer);
      const shape=polygon.getElement();
      const title=primary?'Setagaya House':'Candidate '+roof.footprint_id;
      const inspect=()=>{
        explored.current=true;
        setPointed(roof.footprint_id);
        m.flyTo(polygon.getBounds().getCenter(),Math.max(19.8,m.getZoom()),{duration:.55,animate:!reducedMotion()});
      };
      polygon.on('click',inspect);
      if(shape){
        shape.setAttribute('aria-label','Inspect '+title);shape.setAttribute('role','button');shape.setAttribute('tabindex','0');
        shape.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();inspect();}});
      }
      if(isFocused){
        const label = document.createElement('span');
        label.textContent=title;
        polygon.bindTooltip(label,{permanent:true,className:'ls-pin-label',opacity:1,direction:'top',offset:[0,-18]});
      }
    }
    return ()=>{layer.remove();};
  },[roofs,focus,selected]);

  function reset(){
    explored.current=false;
    setPointed(null);
    map.current?.flyTo(site?.coordinates??center,19.3,{duration:.5,animate:!reducedMotion()});
  }
  return <>
    <div className="ls-aerial" ref={host} role="region" aria-label="Interactive aerial survey. Drag or use arrow keys to pan. Use plus or minus to zoom."/>
    <div className="ls-map-ink" aria-hidden="true"/>
    <div className="ls-camera-tools" role="group" aria-label="Aerial camera controls">
      <button aria-label="Zoom in on aerial imagery" onClick={()=>{explored.current=true;map.current?.zoomIn(.65);}}><Plus/></button>
      <button aria-label="Zoom out on aerial imagery" onClick={()=>{explored.current=true;map.current?.zoomOut(.65);}}><Minus/></button>
      <button aria-label="Center on the mission rooftop" onClick={reset}><Crosshair/></button>
    </div>
    {imageError&&<p className="ls-empty">Aerial imagery could not load. The footprint geometry is still available.</p>}
    <div className="ls-map-caption">
      <span className="ls-data-label"><i/>{active&&active.footprint_id!==selected?'Candidate footprint':'Mapped rooftop'}</span>
      <b>{active&&active.footprint_id!==selected?'Building '+active.footprint_id:site?.name||defaultFocusSite.name}</b>
      <span className="ls-site-numbers">{active ? n(active.area_m2)+' m² footprint' : 'Setagaya, Tokyo'}{Number.isFinite(active?.score)&&<> · {n(active.score)} suitability score</>}</span>
      {site?.roof_model&&active?.footprint_id===selected&&<button onClick={()=>onView('roof')}>Inspect roof <ArrowUpRight size={13}/></button>}
    </div>
    <div className="ls-map-base">
      <span className="ls-source"><a href="https://maps.gsi.go.jp/development/index.html" target="_blank" rel="noreferrer">GSI Japan</a><span> / </span><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a></span>
      <span className="ls-scale" aria-label={'Map scale approximately '+scale+' meters'}>{scale} m</span>
    </div>
    <span className="ls-coordinates">{east(position.lat)}°N &nbsp; {east(position.lng)}°E</span>
  </>;
}

function assetReading(asset,plan,row,hour){
  if(!row)return ['Dispatch pending',''];
  switch(asset){
    case 'solar': return [n(plan.rooftops?.[0]?.solar_profile?.[hour])+' kWh','Selected roof generation'];
    case 'battery': return [n(row.soc)+' kWh',row.discharge>.001?n(row.discharge)+' kWh discharged':row.charge>.001?n(row.charge)+' kWh charged':'Stored across the batteries'];
    case 'compute': return [n(row.gpu_slots_used,0)+' GPUs',n(row.gpu_kwh)+' kWh compute energy'];
    case 'grid': return [n(row.grid_import)+' kWh imported',n(row.grid_export)+' kWh exported · '+n(row.export_limit_kw)+' kW export limit'];
  }
}

function EnergyView({mission,hour,weather,mode}){
  const [asset,setAsset]=useState('compute');
  const progress=useRef(assets[2].camera);
  const active=assets.find(item=>item.id===asset);
  const plan=weather==='clear'?mission?.clear:mission?.deployed??mission?.cloudy;
  const row=plan?.[mode]?.hours?.find(item=>item.hour===hour);
  const inspection=useMemo(()=>({hour,mode}),[hour,mode]);
  useEffect(()=>{
    const start=progress.current,finish=active.camera;
    if(reducedMotion()||start===finish){progress.current=finish;return;}
    let frame;const begin=performance.now();
    function move(now){
      const t=Math.min(1,(now-begin)/650);
      progress.current=start+(finish-start)*t*t*(3-2*t);
      if(t<1)frame=requestAnimationFrame(move);
    }
    frame=requestAnimationFrame(move);return ()=>cancelAnimationFrame(frame);
  },[active]);
  const [reading,metric]=assetReading(asset,plan,row,hour);
  return <>
    <div className={'ls-energy-render'+(weather==='cloudy'?' is-cloudy':'')}>
      <Infrastructure progressRef={progress} state={{property:mission.property,network:plan}} inspection={inspection} cinematic/>
    </div>
    <div className="ls-energy-ink" aria-hidden="true"/>
    <div className="ls-energy-caption">
      <span className="ls-data-label">{active.name} · {String(hour).padStart(2,'0')}:00</span>
      <b>{reading}</b><span>{metric}</span>
    </div>
    <div className="ls-assets" role="group" aria-label="Inspect simulated energy assets">
      {assets.map(({id,name,icon:Icon})=><button key={id} onClick={()=>setAsset(id)} aria-pressed={asset===id}><Icon size={14}/>{name}</button>)}
    </div>
    <span className="ls-model-origin">Modeled equipment · hourly dispatch</span>
  </>;
}

export default function LiveSiteScene({mission,view='map',onView,hour=12,mode='optimized',weather='clear'}){
  const site=mission?.property;
  const [lat,lon]=site?.coordinates??center;
  const light=useMemo(()=>{
    const v=siteSunlight(site?.measurement_date,[lat,lon])[hour];
    return v?{sunVector:[v.x,-v.z,v.y]}:undefined;
  },[hour,site?.measurement_date,lat,lon]);
  return <section className={'live-site-scene ls-view-'+view} aria-label="Setagaya spatial workspace">
    <div className="ls-surface">
      {view==='map'||!site?<GeoView mission={mission} onView={onView}/>:
        <Suspense fallback={<div className="ls-loading"><Layers size={20}/>Loading site geometry…</div>}>
          {view==='roof'?<Survey property={site} analysis={light} coordinateLink={'https://earth.google.com/web/search/'+lat+','+lon}/>:
            <EnergyView mission={mission} hour={hour} mode={mode} weather={weather}/>}
        </Suspense>}
    </div>
    <div className="ls-view-tools" role="group" aria-label="Spatial view">
      {views.map(([id,label,Icon])=><button key={id} aria-pressed={view===id} disabled={!site&&id!=='map'} onClick={()=>onView(id)}>
        <Icon size={14}/>{label}</button>)}
    </div>
  </section>;
}
