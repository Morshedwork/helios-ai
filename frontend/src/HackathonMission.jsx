import React, {useEffect, useRef, useState} from 'react';
import {Activity, ArrowRight, ChevronLeft, ChevronRight, Cloud, Database, Globe2, Pause, Play, RotateCcw, Sun, Workflow, X, Zap} from 'lucide-react';
import './hackathon.css';

const timeline = [
  {title:'Orbital discovery', start:0, end:23, from:.12, to:.653, icon:Globe2},
  {title:'Investment intelligence', start:23, end:43, from:.653, to:.653, icon:Sun},
  {title:'Energy Fabric', start:43, end:59, from:.653, to:.887, icon:Zap},
  {title:'Cloud front', start:59, end:76, from:.887, to:.922, icon:Cloud},
  {title:'Software Factory', start:76, end:108, from:.922, to:.922, icon:Workflow},
  {title:'Measured impact', start:108, end:120, from:.956, to:.996, icon:Activity},
];
const nodes = [
  ['orchestrator','Orchestrator'],['specification','Specification'],['architecture','Architecture'],['engineering','Engineering'],
  ['testing','Testing'],['repair','Repair'],['validation','Validation'],['deployment','Deployment'],
];
const round=(value,digits=1)=>Number.isFinite(value)?value.toLocaleString('en-US',{maximumFractionDigits:digits}):'—';
const money=value=>Number.isFinite(value)?value.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}):'—';
const clock=seconds=>Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
const bound=(x,lo=0,hi=1)=>Math.max(lo,Math.min(hi,x));

async function api(path, method='GET') {
  const response=await fetch('/api/hackathon'+path,{method});
  const result=await response.json();
  if(!response.ok)throw Error(result.detail||'The mission service is unavailable.');
  return result;
}

function Metric({label,value}) {
  return <div className="hack-metric"><span>{label}</span><b>{value}</b></div>;
}

function RoofScan({discovery, site}) {
  const canvas=useRef(null);
  useEffect(()=>{
    if(!canvas.current||!discovery)return;
    const ctx=canvas.current.getContext('2d');
    ctx.clearRect(0,0,540,200);
    const points=discovery.candidates.flatMap(candidate=>candidate.coordinates);
    const ymin=Math.min(...points.map(p=>p[0])),ymax=Math.max(...points.map(p=>p[0]));
    const xmin=Math.min(...points.map(p=>p[1])),xmax=Math.max(...points.map(p=>p[1]));
    const scale=Math.min(470/(xmax-xmin),135/(ymax-ymin));
    function project(point){return [270+(point[1]-(xmin+xmax)/2)*scale,92-((point[0]-(ymin+ymax)/2)*scale)];}
    for(const candidate of discovery.candidates){
      const chosen=candidate.footprint_id===discovery.selected;
      ctx.beginPath();
      candidate.coordinates.forEach((point,index)=>ctx[index?'lineTo':'moveTo'](...project(point)));
      ctx.closePath();
      ctx.fillStyle=chosen?'#37edb868':'#5bd9ff19';
      ctx.strokeStyle=chosen?'#81ffce':'#519eae';
      ctx.lineWidth=chosen?2:1;ctx.fill();ctx.stroke();
      const [x,y]=project(candidate.coordinates[0]);
      ctx.fillStyle=chosen?'#d5ffe8':'#a6c5d8';
      ctx.font='12px monospace';ctx.fillText('#'+candidate.footprint_id,x+4,y-7);
    }
  },[discovery]);
  return <div className="hack-scan">
    <canvas width="540" height="200" ref={canvas} aria-label="Mapped building candidates and the selected rooftop"/>
    <div><b>{site?.name||'Tokyo · Setagaya'}</b><span>{site?site.coordinates.map(value=>value.toFixed(5)+'°').join(' / '):'Scanning mapped rooftops'}</span></div>
    {discovery&&<div className="hack-candidate-readout">
      {discovery.candidates.map(candidate=><span key={candidate.footprint_id} data-selected={candidate.footprint_id===discovery.selected}>
        #{candidate.footprint_id} · {round(candidate.usable_m2)} m² usable · {round(candidate.score)} score
      </span>)}
    </div>}
  </div>;
}

function Investment({mission, activate, pending}) {
  const {artifacts, events}=mission;
  const proposal=artifacts.proposal,plan=artifacts.investment;
  const agents=[
    ['solar','Solar',artifacts.solar&&round(artifacts.solar.daily_kwh)+' kWh per study day'],
    ['grid-review','Grid',artifacts['grid-review']&&round(artifacts['grid-review'].export_limit_kw)+' kW feeder export limit'],
    ['investment','Investment',plan&&money(plan.installation_cost)+' modeled capital cost'],
    ['risk','Risk',artifacts.risk&&(artifacts.risk.feasible?'Stress case passes':'25% yield stress requires review')],
  ];
  return <>
    <p className="hack-muted">Four independent tool runs share the selected rooftop record.</p>
    <div className="hack-agents">
      {agents.map(([id,label,result])=><div key={id} data-done={Boolean(result)}>
        <i/>{label} Agent<strong>{result||(events.some(event=>event.node===id)?'Running…':'Queued')}</strong>
      </div>)}
    </div>
    {proposal&&<div className="hack-proposal">
      <div className="hack-metrics">
        <Metric label="Annual gross revenue" value={money(plan.investor_gross_revenue)}/>
        <Metric label="Simple payback" value={round(plan.payback_years)+' years'}/>
        <Metric label="Annual homeowner rent" value={money(plan.homeowner_rent)}/>
        <Metric label="Eligible corporate energy · 1,000 roofs" value={round(plan.procurement.find(row=>row.rooftops===1000)?.eligible_kwh,0)+' kWh/day'}/>
      </div>
      <button className="hack-primary" disabled={pending||!proposal.eligible||mission.status!=='awaiting_activation'} onClick={activate}>
        {mission.status==='awaiting_activation'?'Approve & Activate':'Simulation activated'} <ArrowRight size={16}/>
      </button>
    </div>}
  </>;
}

function EnergyBalance({network, seconds, cloudy, onInspect}) {
  const [mode,setMode]=useState('optimized');
  const [hour,setHour]=useState(null);
  if(!network)return <p className="hack-muted">Preparing the operating schedule…</p>;
  const plan=network[mode];
  const selected=hour??Math.floor(seconds*.62+7)%24;
  const row=plan.hours[selected];
  const values=plan.hours;
  const ceiling=Math.max(1,...values.map(item=>Math.max(item.generation,item.demand)));
  return <>
    <div className="hack-metrics">
      <Metric label="PV generation" value={round(row.generation)+' kWh'}/>
      <Metric label="Grid purchase" value={round(row.grid_import)+' kWh'}/>
      <Metric label="Battery discharge" value={round(row.discharge)+' kWh'}/>
      <Metric label="Active GPUs" value={round(row.gpu_slots_used,0)}/>
    </div>
    <div className="hack-load-chart" aria-label="Hourly solar generation and power demand">
      {values.map(item=><button key={item.hour} aria-label={'Inspect hour '+item.hour} aria-pressed={item.hour===selected}
        title={String(item.hour).padStart(2,'0')+':00 · '+round(item.generation)+' kWh solar · '+round(item.demand)+' kWh demand'} onClick={()=>{setHour(item.hour);onInspect(item.hour,mode);}}>
        <i style={{height:Math.max(1,item.generation/ceiling*100)+'%'}}/>
        <b style={{bottom:bound(item.demand/ceiling)*100+'%'}}/>
      </button>)}
    </div>
    <div className="hack-tools"><span><i/>Solar generation <em/>Electricity demand</span><label>Schedule
      <select value={mode} onChange={event=>{setMode(event.target.value);onInspect(selected,event.target.value);}}><option value="optimized">Optimized</option><option value="baseline">Original</option></select>
    </label></div>
    {cloudy&&<p className="hack-muted">{network.decision}</p>}
  </>;
}

function FactoryTrace({mission, seconds}) {
  const [selected,setSelected]=useState(null), [memory,setMemory]=useState(null);
  const visibleIndex=Math.min(nodes.length-1,Math.max(0,Math.floor((seconds-76)/3.7)));
  const active=selected??nodes[visibleIndex][0];
  const revealed=Math.max(visibleIndex,nodes.findIndex(([id])=>id===selected));
  const recorded=(id)=>mission.events.findLast(event=>event.node===id);
  const details=recorded(active);
  const names=['change-request','specification','architecture','candidate','failed-test','correction','validation','deployment'];
  const allowed=names.slice(0,revealed+1);
  const artifact=memory??(selected||allowed.includes(details?.produces)?details?.produces:null);
  const value=mission.artifacts[artifact];
  const test=value?.pytest??(artifact==='failed-test'?value:null);
  const specification=mission.artifacts.specification;
  const failed=mission.artifacts['failed-test'];
  const old=mission.artifacts.candidate?.meter;
  const fixed=mission.artifacts.validation?.meter;
  return <div className="hack-factory">
    <div className="hack-graph" role="group" aria-label="Factory execution and task dependencies">
      {nodes.map(([id,label],index)=>{
        const item=recorded(id),shown=index<=revealed;
        return <button key={id} aria-pressed={active===id} data-state={shown?item?.status??'queued':'queued'} onClick={()=>{setSelected(id);setMemory(null);}}>
          <span>{String(index+1).padStart(2,'0')}</span>{label}{index<nodes.length-1&&<ArrowRight size={13}/>}
        </button>;
      })}
    </div>
    <div className="hack-evidence">
      <div className="hack-task"><Workflow size={16}/><b>{nodes.find(([id])=>active===id)?.[1]}</b><span>{details?.status||'queued'}</span></div>
      <p>{details?.task||'Waiting for its upstream artifacts.'}</p>
      {details?.requires.length>0&&<p className="hack-muted">Reads {details.requires.join(' · ')}</p>}
      {details?.status==='completed'&&active==='validation'&&<p className="hack-muted">Pytest regression and live twin simulation ran in parallel.</p>}
      {specification&&revealed>=1&&<p className="hack-rule"><b>{specification.id}</b> {specification.requirement}</p>}
      {test&&<p className={test.passed?'hack-pass':'hack-fail'}>{test.passed?test.passed_count+' / '+test.test_count+' tests passed':test.failures[0]?.issue||'Test rejected the candidate'} · exit {test.exit_code}</p>}
      {value?.diff&&<pre className="hack-diff">{value.diff}</pre>}
      {value&&!test&&!value.diff&&artifact!=='specification'&&!['candidate','deployment'].includes(artifact)&&
        <pre className="hack-diff">{JSON.stringify(value,null,2)}</pre>}
    </div>
    <div className="hack-memory"><Database size={15}/><b>Shared artifacts</b>{allowed.filter(name=>mission.artifacts[name]).map(name=>
      <button key={name} aria-pressed={artifact===name} onClick={()=>setMemory(name)}>{name.replaceAll('-',' ')}</button>)}
    </div>
    {revealed>=4&&old&&failed&&<div className="hack-release-meter" aria-label="Feeder release evidence">
      <div><span>Legacy allocation</span><b>{old.allocated} / {old.solar} kWh</b><small>Exported {old.export} kWh into a {specification.export_limit_kw} kWh hourly limit</small></div>
      {revealed>=6&&fixed&&<div><span>Validated allocation</span><b>{fixed.allocated} / {fixed.solar} kWh</b><small>{fixed.export} kWh exported while storage charges</small></div>}
      {revealed>=7&&mission.artifacts.deployment&&<div><span>Active version</span><b>{mission.artifacts.deployment.version}</b><small>Released to the mission’s digital twin</small></div>}
    </div>}
  </div>;
}

function Impact({mission}) {
  const result=mission.deployed;
  if(!result)return <p className="hack-muted">Waiting for a verified deployment…</p>;
  const base=result.baseline.summary, optimized=result.optimized.summary;
  const rent=mission.artifacts.activation.homeowner_rent;
  const utilized=plan=>plan.generation>0?100*(plan.direct+plan.discharge+plan.grid_export)/plan.generation:0;
  const scaled=mission.artifacts.investment.procurement.find(row=>row.rooftops===1000);
  return <>
    <table className="hack-impact"><thead><tr><th scope="col">Same weather and feeder limits</th><th scope="col">Original</th><th scope="col">Optimized</th></tr></thead>
      <tbody>{[
        ['Daily electricity cost',money(base.cost),money(optimized.cost)],
        ['Renewable generation utilized',round(utilized(base))+'%',round(utilized(optimized))+'%'],
        ['Peak grid demand',round(base.peak_import_kw)+' kW',round(optimized.peak_import_kw)+' kW'],
        ['Completed GPU work',round(base.gpu_hours)+' GPU·h',round(optimized.gpu_hours)+' GPU·h'],
        ['Annual homeowner rent',money(rent),money(rent)],
      ].map(([label,before,after])=><tr key={label}><th scope="row">{label}</th><td>{before}</td><td>{after}</td></tr>)}</tbody>
    </table>
    <p className="hack-muted">At 1,000 rooftops, modeled procurement reaches {round(scaled?.eligible_kwh,0)} kWh/day under the assumed buyer limits. Contract rent stays fixed.</p>
  </>;
}

export default function HackathonMission({onScene,onClose,brand,onExplore,openingSurvey}) {
  const [mission,setMission]=useState(null),[seconds,setSeconds]=useState(0),[paused,setPaused]=useState(false);
  const [error,setError]=useState(''),[starting,setStarting]=useState(false),[pending,setPending]=useState(false);
  const [inspection,setInspection]=useState(null);
  const activating=useRef(false), opened=useRef(false), current=useRef(null), time=useRef(0);
  const stage=timeline.findIndex(cue=>seconds<cue.end);
  const index=stage<0?timeline.length-1:stage;
  const cue=timeline[index], Icon=cue.icon;
  const activeNetwork=index>=5?mission?.deployed:index>=3?mission?.cloudy||mission?.clear:mission?.clear;
  current.current={mission, paused, onScene};

  async function start(){
    setStarting(true);setError('');setMission(null);setPaused(false);setInspection(null);time.current=0;setSeconds(0);activating.current=false;
    try{setMission(await api('', 'POST'));}catch(problem){setError(problem.message);}finally{setStarting(false);}
  }
  useEffect(()=>{if(!opened.current){opened.current=true;start();}},[]);
  useEffect(()=>{
    if(!mission||['failed','complete'].includes(mission.status))return;
    let stopped=false,timer;
    async function poll(){
      try{const next=await api('/'+mission.id);if(!stopped)setMission(next);}
      catch(problem){if(!stopped)setError(problem.message);}
      if(!stopped)timer=setTimeout(poll,800);
    }
    timer=setTimeout(poll,300);
    return()=>{stopped=true;clearTimeout(timer);};
  },[mission?.id,mission?.status]);

  async function activate(advance=false){
    if(activating.current||mission?.status!=='awaiting_activation')return;
    activating.current=true;setPending(true);setError('');
    try{
      setMission(await api('/'+mission.id+'/activate','POST'));
      if(advance&&time.current<43){time.current=43;setSeconds(43);}
    }catch(problem){setError(problem.message);activating.current=false;}finally{setPending(false);}
  }
  useEffect(()=>{
    if(seconds>=40&&!paused&&mission?.status==='awaiting_activation'&&mission.artifacts.proposal?.eligible&&!error)activate();
  },[seconds,paused,mission?.status,error]);

  useEffect(()=>{
    let raf,previous=0,rendered=-1;
    const reduce=matchMedia('(prefers-reduced-motion: reduce)');
    function frame(now){
      const data=current.current;
      const run=data.mission;
      let limit=120;
      if(!run||run.status==='discovering')limit=22.9;
      else if(!run.artifacts.proposal)limit=39.9;
      else if(!run.clear)limit=42.9;
      else if(!run.cloudy)limit=75.9;
      else if(!run.deployed)limit=107.9;
      if(run&&!data.paused&&!document.hidden&&run.status!=='failed'&&previous&&time.current<limit){
        time.current=Math.min(limit,time.current+Math.max(0,(now-previous)/1000));
      }
      previous=now;
      const phase=timeline.find(cue=>time.current<cue.end)||timeline.at(-1);
      const p=bound((time.current-phase.start)/(phase.end-phase.start));
      const eased=reduce.matches?1:p*p*(3-2*p);
      data.onScene(phase.from+(phase.to-phase.from)*eased);
      if(Math.abs(rendered-time.current)>.08||time.current===120&&rendered!==120){rendered=time.current;setSeconds(time.current);}
      raf=requestAnimationFrame(frame);
    }
    const resetClock=()=>{previous=0;};
    document.addEventListener('visibilitychange',resetClock);
    raf=requestAnimationFrame(frame);
    return()=>{cancelAnimationFrame(raf);document.removeEventListener('visibilitychange',resetClock);};
  },[]);
  useEffect(()=>{
    const close=event=>{if(event.key==='Escape')onClose();};
    document.addEventListener('keydown',close);
    return()=>document.removeEventListener('keydown',close);
  },[onClose]);
  useEffect(()=>{
    onScene(null, {property:mission?.property,network:activeNetwork,paused:paused||seconds>=120,cloudy:index===3,
      inspection:inspection?.phase===index?inspection:null});
  },[mission?.property,activeNetwork,paused,index,seconds>=120,inspection]);

  function canSeek(phase){
    return [true,Boolean(mission?.property),Boolean(mission?.clear),Boolean(mission?.cloudy),
      Boolean(mission?.cloudy),Boolean(mission?.deployed)][phase];
  }
  function seek(phase){
    if(!canSeek(phase))return;
    const next=timeline[phase].start;
    time.current=next;setSeconds(next);
  }
  const warnings=error||mission?.error||((mission?.status==='awaiting_activation'&&!mission?.artifacts.proposal?.eligible)?'The simulated investment did not pass the approval gate.':null);
  const inspect=(hour,mode)=>setInspection({phase:index,hour,mode});
  return <div className={'hackathon-overlay '+(index===4?'hackathon-harness':'')} aria-label="Autonomous Infrastructure Mission">
    <div className="hackathon-shade"/>
    <header className="hack-header"><div className="hack-brand"><strong>{brand}Helios</strong><span>Infrastructure mission</span></div>
      <span className="hack-simulation"><i/>Simulated infrastructure · live tools</span>
      <button onClick={onClose} aria-label="Close autonomous mission"><X size={19}/></button>
    </header>
    <section className={'hack-content hack-phase-'+index} aria-label={cue.title} key={index}>
      <div className="hack-kicker"><Icon size={17}/>{index===0?'Satellite Discovery Agent':cue.title}</div>
      <h2>{['Find a roof worth activating.','Four reviews. One proposal.','Power follows the workload.','The sun drops. Dispatch adapts.','The policy must prove itself.','A verified schedule. Measured impact.'][index]}</h2>
      {warnings&&<p className="hack-fail" role="alert">{warnings}</p>}
      {starting&&<p role="status" className="hack-muted">Launching the local mission…</p>}
      {mission&&index===0&&<RoofScan discovery={mission.artifacts.discovery} site={mission.property}/>}
      {mission&&index===1&&<Investment mission={mission} pending={pending} activate={()=>activate(true)}/>}
      {mission&&index===2&&<EnergyBalance network={mission.clear} seconds={seconds} onInspect={inspect}/>}
      {mission&&index===3&&<>
        <div className="hack-weather"><Cloud size={17}/><b>{round(mission.artifacts.forecast?.clear_kwh)} → {round(mission.artifacts.forecast?.cloudy_kwh)} kWh solar</b>
          <span>Forecast · Battery · Grid · Compute</span></div>
        <EnergyBalance network={mission.cloudy} seconds={seconds} cloudy onInspect={inspect}/>
      </>}
      {mission&&index===4&&<FactoryTrace mission={mission} seconds={seconds}/>}
      {mission&&index===5&&<Impact mission={mission}/>}
      {index===5&&mission?.deployed&&<button type="button" className="hack-primary" disabled={openingSurvey} onClick={onExplore}>
        {openingSurvey?'Opening survey…':'Explore the 3D survey'} <ArrowRight size={16} aria-hidden="true"/>
      </button>}
    </section>
    <footer className="hack-controls">
      <nav aria-label="Autonomous mission chapters">{timeline.map((item,i)=><button key={item.title} onClick={()=>seek(i)} disabled={!canSeek(i)}
        aria-current={index===i?'step':undefined}><span>{String(i+1).padStart(2,'0')}</span>{item.title}</button>)}</nav>
      <div className="hack-playback">
        <button disabled={!index} onClick={()=>seek(index-1)} aria-label="Previous mission chapter"><ChevronLeft size={17}/></button>
        {seconds>=120||warnings?<button onClick={start} disabled={starting}><RotateCcw size={15}/>Replay</button>
          :<button onClick={()=>setPaused(!paused)}>{paused?<Play size={15}/>:<Pause size={15}/>} {paused?'Resume':'Pause'}</button>}
        <button disabled={index>=5||!canSeek(index+1)} onClick={()=>seek(index+1)} aria-label="Next mission chapter"><ChevronRight size={17}/></button>
        <progress max="120" value={seconds} aria-label="Mission playback progress"/><time>{clock(seconds)} / 2:00</time>
      </div>
    </footer>
  </div>;
}
