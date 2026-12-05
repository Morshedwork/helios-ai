import React, {lazy, Suspense, useEffect, useMemo, useRef, useState} from 'react';
import {ArrowLeft, ArrowUpRight, Box, Building2, Check, Expand, Map, Minimize, Sun, Workflow} from 'lucide-react';
import Explorer from './Explorer';
import MapSolarInspector from './MapSolarInspector';
import BlockInspector from './BlockInspector';
import {SurveyEvidence} from './SurveyEvidence';
import {defaultFocusSite} from './study-sites';
import {roofFaces, roofSolarAtHour} from './survey-geometry';
import {blockRoofFaces,blockSunlightAtHour} from './block-sunlight';
import './map-survey.css';

const PlateauHouseView = lazy(() => import('./PlateauHouseView'));
const phases = [
  ['site', 'Assess site'],
  ['compute', 'Plan dispatch'],
  ['verify', 'Verify policy'],
];
const energy = new Intl.NumberFormat('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const currentView=()=>{
  const value=new URLSearchParams(location.hash.split('?')[1]).get('view');
  return ['3d','neighborhood'].includes(value)?value:'map';
};

async function loadAsset(name, signal) {
  const response = await fetch(`/assets/${name}`, {signal});
  if (!response.ok) throw Error('Survey data is unavailable.');
  return response.json();
}

function ModelEvidence({model, analysis, components}) {
  const directions=['N','NE','E','SE','S','SW','W','NW'];
  return <section className="map-model-evidence" aria-labelledby="map-model-heading">
    <div className="map-mission-heading"><Box size={15} aria-hidden="true"/><h2 id="map-model-heading">Building survey</h2></div>
    <SurveyEvidence model={model}/>
    <dl>
      {Number.isFinite(model.surveyed_ridge_height_m)&&<div><dt>Ridge height above ground</dt><dd>{energy.format(model.surveyed_ridge_height_m)} m</dd></div>}
      {model.panel_layout?.length > 0 && <div><dt>Proposed array</dt><dd>{model.panel_layout.length} modules</dd></div>}
      {analysis&&<div><dt>Sun elevation at interval midpoint</dt><dd>{analysis.sunElevationDeg.toFixed(1)}°</dd></div>}
      {components&&<div><dt>Regional direct normal / diffuse horizontal</dt><dd>{energy.format(components.dniKwhM2)} / {energy.format(components.dhiKwhM2)} kWh/m²</dd></div>}
    </dl>
    {model.surveyed_roof&&analysis&&<details className="map-lidar-evidence"><summary>Roof face measurements</summary>
      <table><thead><tr><th>Face</th><th>Pitch</th><th>Area</th><th>Sun incidence</th></tr></thead>
        <tbody>{analysis.faces.map(face=><tr key={face.id}>
          <th scope="row">{face.azimuthDeg==null?'Flat':directions[Math.round(face.azimuthDeg/45)%8]}</th>
          <td>{face.slopeDeg.toFixed(1)}°</td><td>{face.areaM2.toFixed(1)} m²</td><td>{face.incidenceDeg==null?'—':face.incidenceDeg.toFixed(1)+'°'}</td>
        </tr>)}</tbody></table></details>}
  </section>;
}

function MissionPanel({state, siteId, busy, starting, error, onStart}) {
  const run = state.run.site?.id === siteId ? state.run : null;
  const active = run?.status === 'running';
  const phaseIndex = phases.findIndex(([phase]) => phase === run?.phase);
  const events = run ? state.events.filter(event => event.run_id === run.id).slice(-3).reverse() : [];

  return <section className="map-mission" aria-labelledby="map-mission-heading">
    <div className="map-mission-heading"><Workflow size={15} aria-hidden="true"/><h2 id="map-mission-heading">Site mission</h2>
      {run && <span className={'map-mission-status ' + run.status} role="status">{run.status}</span>}
    </div>
    {run && <ol className="map-mission-phases" aria-label="Agent mission progress">{phases.map(([phase, label], index) => {
      const complete = run.status === 'completed' || (phaseIndex >= 0 && index < phaseIndex);
      const current = active && phase === run.phase;
      return <li key={phase} data-complete={complete} aria-current={current ? 'step' : undefined}>
        {complete && <Check size={12} aria-hidden="true"/>}{label}
      </li>;
    })}</ol>}
    <div className="map-mission-actions">
      {!active && <button className="small-outline" type="button" disabled={busy || starting || state.run.status === 'running'} onClick={onStart}>
        <Workflow size={14} aria-hidden="true"/>{starting ? 'Starting mission…' : run ? 'Run mission again' : 'Run site mission'}
      </button>}
      {run?.id&&!active&&<a className="map-mission-link" href={'#factory?house='+encodeURIComponent(run.id)}>Explore house to grid</a>}
      {run?.id && <a className="map-mission-link" href={'#factory?'+(active?'follow=':'report=')+encodeURIComponent(run.id)}>{active?'Follow in Agent Factory':'Read mission report'} <ArrowUpRight size={13} aria-hidden="true"/></a>}
    </div>
    {events.length > 0 && <ul className="map-mission-events" aria-label="Recent agent activity">{events.map(event => <li key={event.id}>
      <span>{event.agent}</span><b>{event.task}</b>
    </li>)}</ul>}
    {(error || run?.error || run?.decision) && <p className="map-mission-note" role={error || run?.error ? 'alert' : undefined}>{error || run.error || run.decision}</p>}
  </section>;
}

export default function MapSurvey({state, mutate}) {
  const focus = state.focus_site ?? defaultFocusSite;
  const property = state.property;
  const selected = property.id === focus.id;
  const activeRun = state.run.status === 'running';
  const workspace = useRef(null);
  const calculation = useRef(null);
  const inFlight = useRef(false);
  const [phase, setPhase] = useState(selected ? 'ready' : 'locating');
  const [error, setError] = useState('');
  const [hour, setHour] = useState(()=>currentView()==='neighborhood'?9:12);
  const [viewRequest, setViewRequest] = useState(null);
  const [view, setView] = useState(currentView);
  const blockActions=useRef(null);
  const [blockInfo,setBlockInfo]=useState(null),[selectedBuilding,setSelectedBuilding]=useState(null);
  const blockMode=view==='neighborhood';
  const model=property.roof_model;
  const [solarComponents, setSolarComponents] = useState(null);
  const [fullScreen, setFullScreen] = useState(false);
  const [expandedFallback, setExpandedFallback] = useState(false);
  const [missionStarting, setMissionStarting] = useState(false);
  const [missionError, setMissionError] = useState('');
  const calculating = phase === 'reading' || phase === 'locating';
  const faces=useMemo(()=>model?roofFaces(model.surfaces.map(surface=>({...surface,type:surface.kind}))):[],[model]);
  const componentDay=solarComponents?.date===property.measurement_date&&property.source!=='synthetic'?solarComponents:null;
  const components=componentDay?.hours[hour];
  const solarParams={
    latitude:property.coordinates?.[0],longitude:property.coordinates?.[1],
    resourceLongitude:property.resource_coordinates?.[1],date:property.measurement_date,hour,
    ghiKwhM2:property.irradiation?.[hour],dniKwhM2:components?.dniKwhM2,dhiKwhM2:components?.dhiKwhM2,
  };
  const analysis=property.measurement_date?roofSolarAtHour(faces,solarParams):null;
  const selectedFaces=useMemo(()=>blockRoofFaces(blockInfo?.rawById?.get(selectedBuilding?.id)),[blockInfo,selectedBuilding?.id]);
  const selectedSunlight=blockMode&&property.measurement_date?blockSunlightAtHour(selectedFaces,solarParams):null;

  useEffect(() => {
    if (selected || activeRun) return;
    assess(focus.date, true);
  }, [selected, activeRun]);

  useEffect(() => {
    const onFullScreenChange = () => setFullScreen(document.fullscreenElement === workspace.current);
    document.addEventListener('fullscreenchange', onFullScreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullScreenChange);
  }, []);

  useEffect(() => {
    if (!expandedFallback) return;
    const close = event => { if (event.key === 'Escape') setExpandedFallback(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [expandedFallback]);

  useEffect(() => {
    const onHash = () => setView(currentView());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (view === 'map' || solarComponents) return;
    const controller = new AbortController();
    loadAsset('nasa-power-tokyo-2024-06-15.json', controller.signal).then(setSolarComponents).catch(() => {});
    return () => controller.abort();
  }, [view, solarComponents]);

  function showView(next) {
    setView(next);
    history.replaceState(history.state, '', next==='map'?'#map':'#map?view='+next);
  }

  function zoomTo(target) {
    showView('map');
    setViewRequest({target});
  }

  async function assess(date, loadSite = false) {
    if (inFlight.current || activeRun) return;
    inFlight.current = true;
    setError('');
    setPhase(loadSite ? 'locating' : 'reading');
    try {
      await mutate('/api/property/analyze', {
        city: focus.city,
        footprint_id: focus.footprint_id,
        date,
        ...(loadSite ? {name: focus.name} : {}),
      });
      setPhase('complete');
    } catch (failure) {
      setError(failure.message);
      setPhase('failed');
    } finally {
      inFlight.current = false;
    }
  }

  async function startMission(openFactory=false,demonstrateRepair=false) {
    if (inFlight.current || activeRun) return;
    inFlight.current = true;
    setMissionStarting(true);
    setMissionError('');
    try {
      const result=await mutate('/api/agents/run', {
        mission: true,
        demonstrate_repair: demonstrateRepair,
        planning: 'deterministic',
        site_id: focus.id,
        rooftop_physics: property.footprint_id != null,
      });
      if(openFactory===true&&result?.run?.id)location.hash='factory?site=setagaya&follow='+encodeURIComponent(result.run.id);
    } catch (failure) {
      setMissionError(failure.message);
    } finally {
      inFlight.current = false;
      setMissionStarting(false);
    }
  }

  async function toggleFullScreen() {
    if (fullScreen) {
      await document.exitFullscreen();
    } else if (expandedFallback) {
      setExpandedFallback(false);
    } else {
      try {
        if (!workspace.current.requestFullscreen) throw Error('Fullscreen unavailable');
        await workspace.current.requestFullscreen();
      } catch {
        setExpandedFallback(true);
      }
    }
  }

  function jumpToCalculation() {
    calculation.current?.focus({preventScroll: true});
    calculation.current?.scrollIntoView({block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
  }

  if (!selected) return <main className="service-state">
    <h1>{focus.name}</h1>
    {error ? <><p role="alert">{error}</p><button type="button" className="gold-action" onClick={() => assess(focus.date, true)}>Load Tokyo house</button></>
      : <p role="status">{activeRun ? 'Waiting for the active site mission to finish.' : 'Loading the mapped Tokyo house…'}</p>}
    <a className="small-outline" href="#atlas">Back to Energy Atlas</a>
  </main>;

  const fullscreen = fullScreen || expandedFallback;
  const hourLabel = `${String(hour).padStart(2, '0')}:00 LST`;
  const hourly = property.solar_profile[hour];
  const coordinateLink = `https://earth.google.com/web/search/${property.coordinates.join(',')}`;
  const readout = <div className="map-hour-readout"><Sun size={16} aria-hidden="true"/>
    <div><span>{hourLabel}</span><b>{energy.format(hourly)} kWh <small>estimated</small></b></div>
  </div>;
  return <main className={'map-survey' + (expandedFallback ? ' map-survey-expanded' : '')} ref={workspace}>
    <header className="map-survey-toolbar">
      <div className="map-survey-title">
        <a className="map-survey-back" href="#atlas" aria-label="Back to Energy Atlas" title="Back to Energy Atlas"><ArrowLeft size={17}/></a>
        <div><h1>{blockMode?'Setagaya neighborhood':focus.name}</h1><p>{blockMode?'Tokyo · 3D building survey':'Setagaya, Tokyo · Rooftop solar survey'}</p></div>
      </div>
      <div className="map-survey-toolbar-actions">
        <div className="map-view-select" role="group" aria-label="Survey view">
          <button type="button" aria-pressed={view === 'map'} onClick={() => showView('map')}><Map size={14} aria-hidden="true"/>Map</button>
          <button type="button" aria-pressed={view === '3d'} onClick={() => showView('3d')}><Box size={14} aria-hidden="true"/>3D house</button>
          <button type="button" aria-pressed={blockMode} onClick={()=>showView('neighborhood')}><Building2 size={14} aria-hidden="true"/>Neighborhood</button>
        </div>
        {!blockMode&&<button className="map-survey-jump small-outline" type="button" onClick={jumpToCalculation}><Sun size={15}/>Solar calculation</button>}
        <button className="small-outline" type="button" onClick={toggleFullScreen} aria-pressed={fullscreen}>
          {fullscreen ? <Minimize size={15} aria-hidden="true"/> : <Expand size={15} aria-hidden="true"/>}
          {fullscreen ? 'Exit full screen' : 'Enter full screen'}
        </button>
      </div>
    </header>
    <div className="map-survey-body">
      {view === 'map' ? <Explorer property={property} busy={calculating || activeRun} fixedSite expanded viewRequest={viewRequest} mapOverlay={readout}/>
        : <Suspense fallback={<p className="map-model-loading" role="status">Opening the 3D survey…</p>}>
          <PlateauHouseView property={property} analysis={analysis} coordinateLink={coordinateLink} mapOverlay={readout}
            blockMode={blockMode} onViewChange={showView} blockActions={blockActions} onBlockReady={setBlockInfo} onBuilding={setSelectedBuilding}/>
        </Suspense>}
      {blockMode?<BlockInspector info={blockInfo} selected={selectedBuilding} sunlight={selectedSunlight} actions={blockActions} hour={hour}
        onHour={setHour} onOpenHouse={()=>showView('3d')} onStartMission={demo=>startMission(true,demo)} missionStarting={missionStarting}
        run={state.run} siteId={focus.id} busy={calculating} missionError={missionError}/>:
      <aside className="map-survey-inspector" ref={calculation} tabIndex={-1} aria-label="Solar calculation and site mission">
        <MapSolarInspector property={property} focus={focus} phase={phase} running={calculating || activeRun || missionStarting}
          error={error} hour={hour} onHourChange={setHour} onZoom={zoomTo} onRun={() => {
            if (view === 'map') zoomTo('roof');
            return assess(property.measurement_date);
          }} onDateChange={date => assess(date)}/>
        {view === '3d' && model && <ModelEvidence model={model} analysis={analysis} components={components}/>}
        <MissionPanel state={state} siteId={focus.id} busy={calculating} starting={missionStarting} error={missionError} onStart={()=>startMission(true)}/>
      </aside>}
    </div>
  </main>;
}
