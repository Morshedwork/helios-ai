import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Activity,ArrowDownRight,ArrowRight,BatteryCharging,ChevronDown,ChevronLeft,ChevronRight,Cloud,CloudSun,Code2,Cpu,GitBranch,Layers3,MapPin,Pause,Play,Radio,RotateCcw,ShieldCheck,Sun,Wallet,Zap} from 'lucide-react';
import LiveFactory from './LiveFactory';
import LiveSiteScene from './LiveSiteScene';
import useLiveMission from './useLiveMission';
import './live-mission.css';

const number=(value,places=1)=>Number.isFinite(value)?value.toLocaleString('en-US',{maximumFractionDigits:places}):'—';
const money=(value,places=0)=>Number.isFinite(value)?value.toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:places,maximumFractionDigits:places}):'—';
const timeLabel=h=>String(h).padStart(2,'0')+':00';
const phases={
  discovering:'Mapping rooftops',evaluating:'Evaluating site',awaiting_activation:'Proposal ready',
  operating:'Starting dispatch',awaiting_weather:'Operating',forecasting:'Recalculating dispatch',
  awaiting_feeder:'Dispatch updated',amending:'Factory running',complete:'Policy deployed',failed:'Run stopped',
};
const nextActions={
  awaiting_activation:{name:'Activate rooftop',url:'activate?hold_feeder=true',icon:Zap},
  awaiting_weather:{name:'Bring in cloud front',url:'weather',icon:Cloud},
  awaiting_feeder:{name:'Apply 7 kW limit',url:'feeder',icon:GitBranch},
};
const workers=[['solar','Solar',Sun],['grid-review','Grid',Zap],['investment','Investment',Wallet],['risk','Risk',ShieldCheck]];
function studyDate(value){
  if(!value)return 'Archived study day';
  const day=new Date(value+'T00:00:00Z');
  return day.toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
}

function SiteReview({mission}) {
  const [open,setOpen]=useState(null);
  const a=mission?.artifacts??{}, site=mission?.property,finance=a.investment;
  const buyer=finance?.procurement?.find(row=>row.rooftops===1000);
  const reports={
    solar:{value:a.solar?number(a.solar.daily_kwh)+' kWh':'Estimating yield',detail:site?'The '+number(site.capacity_kw)+' kW array is modeled against the '+studyDate(site.measurement_date)+' solar observation.':''},
    'grid-review':{value:a['grid-review']?number(a['grid-review'].export_limit_kw)+' kW export':'Checking feeder',detail:a['grid-review']?'The simulated connection permits '+number(a['grid-review'].import_limit_kw)+' kW import. Optimized peak import is '+number(a['grid-review'].peak_import_kw)+' kW.':''},
    investment:{value:finance?number(finance.payback_years)+' yr payback':'Pricing installation',detail:finance?'Annual gross revenue is '+money(finance.investor_gross_revenue)+'. At 1,000 roofs, '+number(buyer?.eligible_kwh)+' kWh/day meets the modeled corporate buyer’s purchase terms.':''},
    risk:{value:a.risk?(a.risk.feasible?'Stress case passed':'Review required'):'Testing downside',detail:a.risk?'At 25% lower annual yield, estimated net present value is '+money(a.risk.npv)+'. A structural survey and interconnection approval are still required.':''},
  };
  return <section className="lm-review" aria-label="Investment agent findings">
    <div className="lm-section-label"><span><Activity size={14}/> Site review</span><small>{workers.filter(([id])=>a[id]).length} / 4 tools returned</small></div>
    <div className="lm-review-list">{workers.map(([id,label,Icon])=><button type="button" key={id} aria-expanded={open===id} disabled={!a[id]} onClick={()=>setOpen(open===id?null:id)}>
      <Icon size={17}/><span className="lm-worker"><small>{label} agent</small><b>{reports[id].value}</b></span><ChevronDown size={13}/>
    </button>)}</div>
    {open&&<p className="lm-review-detail">{reports[open].detail}</p>}
  </section>;
}

function Proposal({mission}){
  const p=mission?.property,finance=mission?.artifacts.investment;
  return <div className="lm-panel-body">
    <div className="lm-readout-title">Estimated installation</div>
    <div className="lm-capital">{money(finance?.installation_cost)}<span>USD</span></div>
    <dl className="lm-facts">
      <div><dt>Fitted solar array</dt><dd>{number(p?.panel_count,0)} panels <em> / </em>{number(p?.capacity_kw)} kW</dd></div>
      <div><dt>Simple payback</dt><dd>{number(finance?.payback_years)} years</dd></div>
      <div><dt>Homeowner rent</dt><dd>{money(finance?.homeowner_rent)} <em>/ year</em></dd></div>
    </dl>
  </div>;
}

function DispatchReadout({network,mode,hour,weather}){
  const plan=network?.[mode],row=plan?.hours?.[hour];
  return <div className="lm-panel-body">
    <div className="lm-readout-title">{weather==='clear'?<Sun size={14}/>:<CloudSun size={14}/>} {weather==='clear'?'Clear sky':'Cloud front'} <span>· {timeLabel(hour)} JST</span></div>
    <div className="lm-capital">{number(row?.generation)}<span>kWh solar</span></div>
    <dl className="lm-facts">
      <div><dt><BatteryCharging size={14}/> Battery discharge</dt><dd>{number(row?.discharge)} kWh</dd></div>
      <div><dt><Zap size={14}/> Grid purchase</dt><dd>{number(row?.grid_import)} kWh</dd></div>
      <div><dt><Cpu size={14}/> Active GPUs</dt><dd>{number(row?.gpu_slots_used,0)}</dd></div>
    </dl>
  </div>;
}

function SiteInspector({mission,pending,error,onNext,onRetry,onFresh,tab,setTab,network,mode,hour,weather}){
  const p=mission?.property,status=mission?.status;
  const action=nextActions[status],Icon=action?.icon??Activity;
  const eligible=status!=='awaiting_activation'||mission.artifacts.proposal?.eligible;
  const verb=eligible?action?.name:'Investment review required';
  const active=mission?.artifacts.deployment;
  const actionCaption=status==='awaiting_activation'?'Simulated investment approval':status==='awaiting_weather'?'Recalculate the neighborhood schedule':status==='awaiting_feeder'?'Send the amended export rule to the factory':'';
  return <aside className="lm-inspector" aria-label="Selected asset inspector">
    <div className="lm-inspector-head"><span className="lm-loc"><MapPin size={13}/> Setagaya-ku, Tokyo</span>
      <h1>{p?.name||'Setagaya House'}</h1>
      <div className="lm-asset-meta"><span>Residential solar</span><i/>{p?number(p.footprint_area_m2)+' m² footprint':'Survey loading'}</div>
    </div>
    <div className="lm-tabs" role="group" aria-label="Asset data"><button aria-pressed={tab==='investment'} onClick={()=>setTab('investment')}>Investment</button><button aria-pressed={tab==='dispatch'} disabled={!mission?.clear} onClick={()=>setTab('dispatch')}>Dispatch</button></div>
    {tab==='investment'?<Proposal mission={mission}/>:<DispatchReadout network={network} mode={mode} hour={hour} weather={weather}/>}
    <div className="lm-operation">
      {(error||status==='failed')&&<div role="alert" className="lm-problem"><span>{error||mission.error}</span><button onClick={status==='failed'?onFresh:onRetry}>{status==='failed'?'Start new run':'Reconnect'}</button></div>}
      {action?<><button className="lm-act" disabled={Boolean(pending)||!eligible} onClick={onNext}><Icon size={16}/>{verb}<ArrowRight size={16}/></button><span className="lm-action-note">{actionCaption}</span></>
        :active?<><div className="lm-released"><ShieldCheck size={17}/>{active.version} active <span>{number(active.export_limit_kw)} kW limit</span></div><button className="lm-reset" onClick={onFresh}><RotateCcw size={12}/> Start a new run</button></>
        :!error&&status!=='failed'&&<div className="lm-working" role="status"><i/>{phases[status]||'Connecting to mission tools'}…</div>}
    </div>
  </aside>;
}

function DispatchSchedule({network,mission,hour,setHour,mode,setMode,weather,setWeather}){
  const data=network[mode].hours;
  const top=Math.max(1,...data.map(row=>Math.max(row.generation,row.demand)))*1.05;
  const x=h=>h/23*1000,y=v=>72-v/top*66;
  const line=key=>data.map((r,i)=>(i?'L':'M')+x(r.hour).toFixed(1)+' '+y(r[key]).toFixed(1)).join(' ');
  return <section className="lm-schedule" aria-label="Energy Fabric dispatch">
    <div className="lm-schedule-head"><h2><Activity size={17}/> Energy Fabric</h2>
      <div className="lm-chart-options"><div className="lm-segments" role="group" aria-label="Weather scenario">{['clear','cloudy'].map(key=><button key={key} aria-pressed={weather===key} disabled={key==='cloudy'&&!mission.cloudy} onClick={()=>setWeather(key)}>{key==='clear'?'Clear':'Cloudy'}</button>)}</div>
        <div className="lm-segments" role="group" aria-label="Dispatch schedule">{['baseline','optimized'].map(key=><button key={key} aria-pressed={mode===key} onClick={()=>setMode(key)}>{key==='baseline'?'Original':'Optimized'}</button>)}</div></div>
    </div>
    <div className="lm-chart-row">
      <div className="lm-hour"><small>Dispatch hour</small><div><button aria-label="Previous dispatch hour" disabled={hour===0} onClick={()=>setHour(hour-1)}><ChevronLeft size={15}/></button><b>{timeLabel(hour)}</b><button aria-label="Next dispatch hour" disabled={hour===23} onClick={()=>setHour(hour+1)}><ChevronRight size={15}/></button></div><small>Japan Standard Time</small></div>
      <div className="lm-plot"><svg viewBox="0 0 1000 78" preserveAspectRatio="none" aria-hidden="true">
        {[0,6,12,18,23].map(h=><path key={h} d={'M'+x(h)+' 2V74'} className="lm-gridline"/>)}
        <path d={line('generation')+'L1000 74H0Z'} className="lm-sunfill"/><path d={line('generation')} className="lm-sunline"/><path d={line('demand')} className="lm-demandline"/>
        <path d={'M'+x(hour)+' 0V76'} className="lm-cursor"/></svg>
        <input aria-label="Dispatch hour" aria-valuetext={timeLabel(hour)+' Japan Standard Time'} type="range" min="0" max="23" step="1" value={hour} onChange={e=>setHour(Number(e.target.value))}/>
        <div className="lm-axis" aria-hidden="true"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div></div>
    </div><div className="lm-legend"><span><i/>Solar generation</span><span><i/>Electricity demand</span><small>Neighborhood · kWh per hour</small></div>
  </section>;
}

function Impact({mission}){
  if(!mission?.deployed)return null;
  const original=mission.deployed.baseline.summary,optimized=mission.deployed.optimized.summary;
  const renewable=s=>s.generation>0?100*(s.direct+s.discharge+s.grid_export)/s.generation:0;
  const rent=mission.artifacts.activation.homeowner_rent;
  const rows=[
    ['Daily electricity cost',money(original.cost,2),money(optimized.cost,2)],
    ['Renewable utilization',number(renewable(original))+'%',number(renewable(optimized))+'%'],
    ['Peak grid import',number(original.peak_import_kw)+' kW',number(optimized.peak_import_kw)+' kW'],
    ['GPU work completed',number(original.gpu_hours)+' GPU·h',number(optimized.gpu_hours)+' GPU·h'],
    ['Annual homeowner rent',money(rent),money(rent)],
  ];
  return <section className="lm-impact"><div><span className="lm-loc"><ArrowDownRight size={15}/> Released schedule</span><h2>Operating impact</h2><p>Same cloudy day, workloads and {mission.deployed.inputs.export_limit_kw} kW export limit.</p></div>
    <table><thead><tr><th scope="col">Measure</th><th scope="col">Original</th><th scope="col">Optimized</th></tr></thead><tbody>{rows.map(([name,a,b])=><tr key={name}><th scope="row">{name}</th><td>{a}</td><td>{b}</td></tr>)}</tbody></table>
  </section>;
}

export default function LiveMission({mark}){
  const {mission,pending,error,act,connectAgain}=useLiveMission();
  const [auto,setAuto]=useState(false),[view,setView]=useState('map'),[hour,setHour]=useState(12);
  const [weather,setWeather]=useState('clear'),[mode,setMode]=useState('optimized'),[tab,setTab]=useState('investment');
  const factory=useRef(null),site=useRef(null);
  const status=mission?.status,clear=Boolean(mission?.clear),cloudy=Boolean(mission?.cloudy);
  const network=weather==='clear'?mission?.clear:mission?.deployed??mission?.cloudy;
  const scrollTo=ref=>ref.current?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  useEffect(()=>{if(clear)setTab('dispatch');},[clear]);
  useEffect(()=>{if(cloudy)setWeather('cloudy');},[cloudy]);
  useEffect(()=>{if(error||status==='failed'||status==='complete')setAuto(false);},[error,status]);

  const advance=useCallback(async()=>{
    const action=nextActions[status];
    if(!action||status==='awaiting_activation'&&!mission?.artifacts.proposal?.eligible)return;
    const accepted=await act(action.url);
    if(!accepted)return;
    if(status==='awaiting_activation'){setView('network');setHour(12);}
    if(status==='awaiting_weather'){setView('network');setHour(15);}
    if(status==='awaiting_feeder')scrollTo(factory);
  },[act,status,mission?.artifacts.proposal?.eligible]);
  useEffect(()=>{
    if(!auto||pending||error||!nextActions[status])return;
    const timer=setTimeout(advance,status==='awaiting_activation'?4500:5500);
    return ()=>clearTimeout(timer);
  },[auto,pending,error,status,advance]);
  function fresh(){setAuto(false);setView('map');setHour(12);setWeather('clear');setMode('optimized');setTab('investment');connectAgain(true);scrollTo(site);}
  return <main className="lm-shell">
    <header className="lm-bar"><div className="lm-bar-inner">
      <a href="#home" className="lm-brand" aria-label="Helios home">{mark}<strong>Helios</strong></a><span className="lm-product">Field operations</span>
      <nav aria-label="Field operations sections"><button onClick={()=>scrollTo(site)}><Layers3 size={15}/>Site operations</button><button onClick={()=>scrollTo(factory)}><GitBranch size={15}/>Software factory</button></nav>
      <button className="lm-auto" aria-pressed={auto} disabled={status==='complete'||status==='failed'||Boolean(error)} onClick={()=>setAuto(v=>!v)}>{auto?<Pause size={14}/>:<Play size={14}/>} {auto?'Pause automation':'Run automatically'}</button>
    </div></header>
    <div className="lm-content" ref={site}>
      <div className="lm-strip"><span className="lm-site-code"><Radio size={14}/> Setagaya field site</span><span className={'lm-phase'+(status==='failed'?' is-failed':'')} role="status"><i/>{phases[status]||'Connecting'}</span></div>
      <div className="lm-site-grid">
        <div className="lm-stage"><LiveSiteScene mission={mission} view={view} onView={setView} hour={hour} mode={mode} weather={weather}/></div>
        <SiteInspector mission={mission} pending={pending} error={error} onNext={advance} onFresh={fresh} onRetry={()=>connectAgain()} tab={tab} setTab={setTab} network={network} mode={mode} hour={hour} weather={weather}/>
      </div>
      {mission?.clear&&network?<DispatchSchedule {...{network,mission,hour,setHour,mode,setMode,weather,setWeather}}/>:<SiteReview mission={mission}/>}
      {clear&&tab==='investment'&&<SiteReview mission={mission}/>}
      <div className="lm-factory-anchor" ref={factory}><LiveFactory mission={mission}/></div>
      <Impact mission={mission}/>
      <footer className="lm-footer"><span><Code2 size={14}/> Executed local tools</span><span>Simulated investment, electricity and GPU workloads</span><span>{studyDate(mission?.property?.measurement_date)}</span></footer>
    </div>
  </main>;
}
