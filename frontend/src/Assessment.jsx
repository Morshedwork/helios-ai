import React,{useEffect,useRef,useState} from 'react';
import {ArrowRight,Database,LocateFixed,Pause,Play,RotateCcw,X} from 'lucide-react';
import OrbitalAtlas from './OrbitalAtlas';
import SolarScene from './SolarScene';
import BlenderAnalysis from './BlenderAnalysis';
import './assessment.css';

const phases=['Orbit','Region','District','Roof','Yield'];
const n=(v,d=2)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:d}).format(v??0);
export default function Assessment({property:p,busy,issue,onClose,register,openFabric,launchMission,autoBlender=false,initialStage=autoBlender?4:0}){
  const ref=useRef(null),[stage,setStage]=useState(initialStage),[tour,setTour]=useState(initialStage===0&&!matchMedia('(prefers-reduced-motion: reduce)').matches),[hour,setHour]=useState(12);
  useEffect(()=>{const modal=ref.current;modal.showModal();return()=>{if(modal.open)modal.close()};},[]);
  useEffect(()=>{if(!tour||stage>=4)return;const id=setTimeout(()=>setStage(stage+1),[1050,1600,1450,1550][stage]);return()=>clearTimeout(id);},[stage,tour]);
  const titles=['Orbital acquisition',p.city+' solar resource',p.neighborhood+' neighborhood',p.name,'Solar yield assessment'];
  const useful=p.usable_area_m2,kw=p.capacity_kw,solar=p.irradiation?.[hour]??0,current=p.solar_profile?.[hour]??0,detected=p.footprint_id!=null;
  const rows=[
    [['Target market',p.city+', '+p.country],['Latitude',n(p.coordinates[0],4)+'° N'],['Longitude',n(p.coordinates[1],4)+'° E']],
    [['Resource',p.source_name],['Measurement date',p.measurement_date],['Time standard','Local solar time'],['Regional irradiance at '+String(hour).padStart(2,'0')+':00',n(solar,3)+' kWh/m²']],
    [['Neighborhood',p.neighborhood],['Building geometry',detected?'OpenStreetMap building outline':'Sample footprint'],...(detected?[['Mapped footprint area',n(p.footprint_area_m2)+' m²']]:[['Property type','Residential']]),['Roof area used for capacity',n(p.area_m2)+' m²']],
    [['Roof area × 75% usable',n(useful)+' m²'],['Panels of 2 m² each',String(p.panel_count)],['Rated power per panel','400 Wp'],['Installed capacity',n(kw,2)+' kWp']],
    [['NASA POWER observation date',p.measurement_date],['Regional insolation',n(solar,3)+' kWh/m²'],['Modeled PV capacity',n(kw)+' kWp'],['Performance ratio','0.80'],['Estimated hourly yield',n(current,3)+' kWh']]
  ];
  function jump(i){setTour(false);setStage(i);}
  return <dialog ref={ref} className="survey-dialog" aria-label="3D rooftop assessment" onCancel={onClose}>
    <header className="survey-header"><div><span className="survey-eyebrow">Rooftop assessment</span><h2>{p.name}</h2></div><button aria-label="Close assessment" onClick={onClose}><X size={19}/></button></header>
    <nav className="survey-steps" aria-label="Assessment stages">{phases.map((name,i)=><button key={name} className={i<stage?'complete':undefined} onClick={()=>jump(i)} aria-current={i===stage?'step':undefined}><span>{name}</span></button>)}</nav>
    <div className="survey-body"><div className="survey-scene">
      {stage<2&&<div className="survey-earth shown"><OrbitalAtlas city={p.city} coordinates={p.coordinates} approach={stage===0?0:1}/></div>}
      {stage>=2&&<div className="survey-roof"><SolarScene variant="survey" city={p.city} property={p} stage={stage} hour={hour}/></div>}
      <div className="survey-scene-id"><LocateFixed size={13}/>{stage<2?p.country:p.neighborhood} · {phases[stage]}</div>
      <div className="survey-telemetry"><span>{n(p.coordinates[0],4)}° N · {n(p.coordinates[1],4)}° E</span><span>{stage<2?'Orbital visualization':'Illustrative 3D model'}</span></div>
    </div><div className="survey-calc" aria-live="polite"><h3>{titles[stage]}</h3>
      <span className="survey-source"><Database size={12}/>{busy?'Retrieving observations…':p.source+' resource'}</span>
      <dl className="data-rows">{rows[stage].map(([a,b])=><div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
      {stage===4&&<><label className="survey-hour"><span>Inspection hour <b>{String(hour).padStart(2,'0')}:00 LST</b></span><input aria-label="Assessment hour" type="range" min="0" max="23" value={hour} onChange={e=>setHour(+e.target.value)}/></label><div className="survey-yield"><div><b>{n(p.daily_generation_kwh,1)}</b><small>kWh / day</small></div><div><b>{n(p.annual_generation_kwh/1000,2)}</b><small>MWh / year¹</small></div></div><p>¹ Annual estimate uses {n(p.annual_yield_kwh_kwp)} kWh/kWp. Hourly estimates use the regional resource and a 0.80 performance ratio.</p></>}
      {stage===3&&<p>Panel count is the usable area divided by 2 m², rounded down. {detected?'The 3D view illustrates how panels could fit on a modeled roof.':'The model illustrates the layout of the sample building.'}</p>}
      {stage===1&&<p>Regional solar observations describe the surrounding grid cell. Rooftop output is estimated from the selected installation.</p>}
      {issue&&<p role="alert">{issue}</p>}
    </div></div>
    <div hidden={stage!==4}><BlenderAnalysis key={JSON.stringify([p.id,p.measurement_date,p.area_m2,p.source,p.retrieved_at])} property={p} hour={hour} setHour={setHour} propertyBusy={busy} autoRun={autoBlender}/></div>
    <footer className="survey-footer"><button className="small-outline" onClick={()=>{setStage(0);setTour(true)}}><RotateCcw size={14}/>Replay descent</button><div>{stage<4?<><button className="small-outline" onClick={()=>setTour(!tour)}>{tour?<Pause size={14}/>:<Play size={14}/>} {tour?'Pause tour':'Play tour'}</button><button className="gold-action" onClick={()=>jump(stage+1)}>Next view<ArrowRight size={14}/></button></>:<><button className="small-outline" onClick={register}>Register rooftop</button><button className="small-outline" onClick={openFabric}>Open energy fabric</button><button className="gold-action" disabled={busy} onClick={launchMission}>Run site mission<ArrowRight size={14}/></button></>}</div></footer>
  </dialog>;
}
