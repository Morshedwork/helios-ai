import React,{useEffect,useRef,useState} from 'react';
import {ArrowRight,Database,LocateFixed,Pause,Play,RotateCcw,X} from 'lucide-react';
import OrbitalAtlas from './OrbitalAtlas';
import SolarScene from './SolarScene';
import BlenderAnalysis from './BlenderAnalysis';
import {SurveyLayers,SurveyEvidence} from './SurveyEvidence';
import {defaultFocusSite} from './study-sites';
import './assessment.css';

const phases=['Orbit','Region','District','Roof','Yield'];
const stageDuration=[1300,1950,1700,1450];
const reducedMotion='(prefers-reduced-motion: reduce)';
const n=(v,d=2)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:d}).format(v??0);
export default function Assessment({property:p,busy,issue,onClose,register,openFabric,launchMission,autoBlender=false,initialStage=autoBlender?4:0}){
  const ref=useRef(null),closeTimer=useRef(null),closeCallback=useRef(onClose);
  const [stage,setStage]=useState(initialStage),[hour,setHour]=useState(12),[daylight,setDaylight]=useState(false);
  const [tour,setTour]=useState(initialStage===0&&!matchMedia(reducedMotion).matches);
  const [visible,setVisible]=useState(!document.hidden),[closing,setClosing]=useState(false),[roofReady,setRoofReady]=useState(false);
  const [warmRoof,setWarmRoof]=useState(initialStage>=1);
  const [replay,setReplay]=useState(0);
  const [panels,setPanels]=useState(true),[points,setPoints]=useState(false),[architecture,setArchitecture]=useState(true);
  const clock=useRef({stage:initialStage,replay:0,remaining:stageDuration[initialStage]});
  closeCallback.current=onClose;
  useEffect(()=>{const modal=ref.current;modal.showModal();return()=>{if(modal.open)modal.close()};},[]);
  useEffect(()=>{
    const motion=matchMedia(reducedMotion);
    const visibilityChanged=()=>setVisible(!document.hidden);
    const motionChanged=()=>{if(motion.matches)setTour(false);};
    document.addEventListener('visibilitychange',visibilityChanged);
    motion.addEventListener('change',motionChanged);
    return()=>{
      document.removeEventListener('visibilitychange',visibilityChanged);
      motion.removeEventListener('change',motionChanged);
      clearTimeout(closeTimer.current);
    };
  },[]);
  useEffect(()=>{
    if(!tour||stage>=4||!visible||closing)return;
    if(clock.current.stage!==stage||clock.current.replay!==replay)clock.current={stage,replay,remaining:stageDuration[stage]};
    const step=clock.current,started=performance.now();
    const id=setTimeout(()=>setStage(current=>current===stage?current+1:current),step.remaining);
    return()=>{clearTimeout(id);step.remaining=Math.max(0,step.remaining-(performance.now()-started));};
  },[stage,tour,visible,closing,replay]);
  useEffect(()=>{if(stage>=1)setWarmRoof(true);},[stage]);
  useEffect(()=>{
    if(!daylight||stage!==4||!visible||closing)return;
    if(hour>=23){setDaylight(false);return;}
    const id=setTimeout(()=>setHour(hour+1),480);
    return()=>clearTimeout(id);
  },[daylight,stage,visible,closing,hour]);
  const showOrbit=stage<2||(initialStage<2&&!roofReady);
  useEffect(()=>{
    if(document.activeElement?.closest('.survey-view[aria-hidden="true"]'))ref.current.querySelector('[aria-current="step"]')?.focus({preventScroll:true});
  },[showOrbit]);
  const titles=['Orbital acquisition',p.city+' solar resource',p.neighborhood+' neighborhood',p.name,'Solar yield assessment'];
  const useful=p.usable_area_m2,kw=p.capacity_kw,solar=p.irradiation?.[hour]??0,current=p.solar_profile?.[hour]??0,detected=p.footprint_id!=null;
  const model=p.roof_model, fitted=Array.isArray(model?.panel_layout);
  const plane=p.plane_irradiation?.[hour],hasPlane=Number.isFinite(plane);
  const way=p.osm_way_id??model?.osm_way_id??(p.id===defaultFocusSite.id?defaultFocusSite.osm_way_id:null);
  const rows=[
    [['Target market',p.city+', '+p.country],['Latitude',n(p.coordinates[0],4)+'° N'],['Longitude',n(p.coordinates[1],4)+'° E']],
    [['Resource',p.source_name],['Measurement date',p.measurement_date],['Time standard','Local solar time'],['Regional irradiance at '+String(hour).padStart(2,'0')+':00',n(solar,3)+' kWh/m²']],
    [['Neighborhood',p.neighborhood],['Building geometry',detected?'OpenStreetMap building outline':'Sample footprint'],...(detected?[['Mapped footprint area',n(p.footprint_area_m2)+' m²']]:[['Property type','Residential']]),['Roof area used for capacity',n(p.area_m2)+' m²']],
    [[fitted?'Mapped footprint':'Roof area × 75% usable',n(fitted?p.footprint_area_m2:useful)+' m²'],...(Number.isFinite(model?.roof_area_m2)?[['Sloped roof surface',n(model.roof_area_m2)+' m²']]:[]),[fitted?'Proposed panels':'Panels of 2 m² each',String(p.panel_count)],['Rated power per panel','400 Wp'],['Proposed capacity',n(kw,2)+' kWp']],
    [[p.source==='synthetic'?'Synthetic resource date':'NASA POWER observation date',p.measurement_date],[hasPlane?'Sunlight on proposed panels':'Regional insolation',n(hasPlane?plane:solar,3)+' kWh/m²'],['Modeled PV capacity',n(kw)+' kWp'],['Performance ratio','0.80'],['Estimated hourly yield',n(current,3)+' kWh']]
  ];
  function jump(i){setTour(false);setDaylight(false);setStage(i);setReplay(value=>value+1);}
  function replayDescent(){setStage(0);setDaylight(false);setReplay(value=>value+1);setTour(true);}
  function inspectHour(next){setDaylight(false);setHour(next);}
  function toggleDaylight(){
    if(daylight){setDaylight(false);return;}
    if(hour>=23)setHour(0);
    setDaylight(true);
  }
  function beginClose(event){
    event.preventDefault();
    if(closing)return;
    if(matchMedia(reducedMotion).matches){closeCallback.current();return;}
    setClosing(true);
    closeTimer.current=setTimeout(()=>closeCallback.current(),220);
  }
  return <dialog ref={ref} className="survey-dialog" aria-label="3D rooftop assessment" data-closing={closing||undefined} onCancel={beginClose}>
    <header className="survey-header"><div><span className="survey-eyebrow">Rooftop assessment</span><h2>{p.name}</h2></div><button aria-label="Close assessment" onClick={beginClose}><X size={19}/></button></header>
    <nav className="survey-steps" aria-label="Assessment stages" style={{'--survey-progress':stage/(phases.length-1)}}>{phases.map((name,i)=><button key={name} className={i<stage?'complete':undefined} onClick={()=>jump(i)} aria-current={i===stage?'step':undefined}><span>{name}</span></button>)}</nav>
    <div className="survey-body"><div className="survey-scene" data-stage={phases[stage].toLowerCase()}>
      <div className="survey-view survey-earth" aria-hidden={!showOrbit} inert={!showOrbit?'':undefined}><OrbitalAtlas city={p.city} coordinates={p.coordinates} approach={stage===0?0:.86} paused={!tour||closing} active={showOrbit}/></div>
      {(warmRoof||stage>=2)&&<div className="survey-view survey-roof" aria-hidden={showOrbit} inert={showOrbit?'':undefined}><SolarScene variant="survey" city={p.city} property={p} showPanels={panels} showReturns={points} showArchitecture={architecture} stage={Math.max(2,stage)} hour={hour} paused={showOrbit||closing||(!daylight&&(!tour||stage===4))} active={!showOrbit||!roofReady} onReady={setRoofReady}/></div>}
      <div className="survey-scene-id"><LocateFixed size={13}/>{stage<2?p.country:p.neighborhood} · {phases[stage]}</div>
      <div className="survey-telemetry"><span>{n(p.coordinates[0],4)}° N · {n(p.coordinates[1],4)}° E</span><span>{stage<2?'Orbital visualization':model?'Survey-derived building model':detected?'Mapped footprint · modeled height':'Illustrative 3D model'}</span></div>
    </div><div className="survey-calc" aria-live={daylight?'off':'polite'}><h3>{titles[stage]}</h3>
      <span className="survey-source"><Database size={12}/>{busy?'Retrieving observations…':stage===3&&model?.surveyed_roof?'Tokyo LiDAR roof · PLATEAU walls':p.source==='synthetic'?'Synthetic solar resource':'NASA POWER regional observations'}</span>
      <dl className="data-rows">{rows[stage].map(([a,b])=><div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
      {stage===4&&<><div className="survey-inspection"><label className="survey-hour"><span>Inspection hour <b>{String(hour).padStart(2,'0')}:00 LST</b></span><input aria-label="Assessment hour" type="range" min="0" max="23" value={hour} onChange={e=>inspectHour(+e.target.value)}/></label><button type="button" className="small-outline" onClick={toggleDaylight}>{daylight?<Pause size={13}/>:<Play size={13}/>} {daylight?'Pause daylight':'Play daylight'}</button></div><div className="survey-yield"><div><b>{n(p.daily_generation_kwh,1)}</b><small>kWh / day</small></div><div><b>{n(p.annual_generation_kwh/1000,2)}</b><small>MWh / year¹</small></div></div><p>¹ Annual estimate uses {n(p.annual_yield_kwh_kwp)} kWh/kWp. Hourly estimates use the regional resource and a 0.80 performance ratio.</p></>}
      {stage===3&&<div className="survey-evidence">
        <SurveyLayers model={model} panels={panels} points={points} onPanels={setPanels} onPoints={setPoints} architecture={architecture} onArchitecture={setArchitecture}/>
        <p>{model ? 'The 3D building uses public survey geometry. The solar panels show a proposed installation.' : detected ? 'The building follows its mapped outline. Height and panel placement are modeled.' : 'This sample building illustrates a proposed panel installation.'}</p>
        <SurveyEvidence model={model}/>
        {way&&<a href={'https://www.openstreetmap.org/way/'+way} target="_blank" rel="noreferrer">OpenStreetMap building footprint</a>}
      </div>}
      {stage===1&&<p>Regional solar observations describe the surrounding grid cell. Rooftop output is estimated from the selected installation.</p>}
      {issue&&<p role="alert">{issue}</p>}
    </div></div>
    <div hidden={stage!==4}><BlenderAnalysis key={JSON.stringify([p.id,p.measurement_date,p.area_m2,p.source,p.retrieved_at])} property={p} hour={hour} setHour={inspectHour} propertyBusy={busy} autoRun={autoBlender}/></div>
    <footer className="survey-footer"><button className="small-outline" onClick={replayDescent}><RotateCcw size={14}/>Replay descent</button><div>{stage<4?<><button className="small-outline" onClick={()=>setTour(!tour)}>{tour?<Pause size={14}/>:<Play size={14}/>} {tour?'Pause tour':'Play tour'}</button><button className="gold-action" onClick={()=>jump(stage+1)}>Next view<ArrowRight size={14}/></button></>:<><button className="small-outline" onClick={register}>Register rooftop</button><button className="small-outline" onClick={openFabric}>Open energy fabric</button><button className="gold-action" disabled={busy} onClick={launchMission}>Run site mission<ArrowRight size={14}/></button></>}</div></footer>
  </dialog>;
}
