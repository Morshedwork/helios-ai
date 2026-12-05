import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Activity, ArrowRight, BatteryCharging, Blocks, Check, ChevronDown, CircleDot, Clock3, Code2, Cpu, Database, FileCheck2, FlaskConical, GitCompare, Layers3, ListChecks, MapPin, Network, Pause, Play, RadioTower, RotateCw, ShieldCheck, SlidersHorizontal, Sun, Terminal, TriangleAlert, Workflow, Zap} from 'lucide-react';
import SolarScene from './SolarScene';
import MissionBoard from './MissionBoard';
import FactorySiteView from './FactorySiteView';
import './operations.css';
import './energy-dashboard.css';
import {Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';

const num = (v,d=1) => Number.isFinite(v) ? v.toLocaleString('en-US',{maximumFractionDigits:d}) : '—';
const money = (v,d=2) => Number.isFinite(v) ? v.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:d,minimumFractionDigits:d}) : '—';
const hourLabel = h => String(h).padStart(2,'0')+':00';
const time = v => v ? new Date(v).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '—';
const human = s => String(s||'').replaceAll('_',' ').replaceAll('-',' ');
function Flag({children,tone='neutral'}) {return <span className={'op-flag '+tone}><i/>{children}</span>;}
function Section({icon:Icon,title,aside,children,className=''}) {return <section className={'op-panel '+className}><header><h2><Icon size={16}/>{title}</h2>{aside}</header>{children}</section>;}
function Rows({rows}) {return <dl className="op-rows">{rows.map(([a,b])=><div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>;}
function useAction(mutate,notify) {
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),lock=useRef(false);
  const run=async(label,route,payload={})=>{
    if(lock.current)return;lock.current=true;setBusy(label);setError('');
    try{return await mutate(route,payload);}catch(e){setError(e.message);notify(e.message);}
    finally{lock.current=false;setBusy('');}
  };
  return {busy,error,run};
}
const agentTools = {
  orchestrator:[Workflow,'Coordinate objectives and verification'],
  space:[Sun,'Assess regional solar resource and rooftop physics'], capital:[Database,'Evaluate investment constraints'],
  demand:[Activity,'Measure household flexibility'], energy:[Zap,'Compare energy dispatch policies'],
  grid:[RadioTower,'Check feeder capacity'],compute:[Cpu,'Schedule flexible GPU jobs'],
  qa:[FlaskConical,'Execute independent tests'],maintenance:[GitCompare,'Repair and release policies'],
};
function Evidence({record}) {
  if(!record)return <p className="op-empty">Run verification to capture a pytest report for the current policy.</p>;
  return <div className="op-evidence"><div className="op-split"><strong>{record.version}</strong><Flag tone={record.passed?'green':'red'}>{record.passed?'Passed':'Failed'}</Flag></div>
    <Rows rows={[[ 'Independent checks',record.passed_count+' / '+record.test_count+' passed'],['Exit code',record.exit_code],['Duration',num(record.duration_ms/1000,2)+' s'],['Executed',time(record.timestamp)]]}/>
    {record.failures.map((f,i)=><div className="op-failure" key={i}><strong>{f.test}</strong><p>Expected {String(f.expected)} · observed {String(f.actual)}</p></div>)}
    <details><summary>Pytest output</summary><pre>{record.stdout}</pre></details></div>;
}
function PolicyTrace({state}){
  const [open,setOpen]=useState(false),[focus,setFocus]=useState('roof:0');
  const p=state.factory.preview;
  const net={direct:p.household,charge:p.charge,grid_export:p.grid_export};
  return <details onToggle={event=>setOpen(event.currentTarget.open)}><summary>Inspect candidate allocation in 3D</summary>
    {open&&<div className="op-trace"><div className="op-twin"><SolarScene variant="twin" city={state.property.city} hour={12} flows={net} property={state.property} focus={focus}/>
      <div className="op-scene-readouts"><span><i className="solar"/>Available <b>{num(p.generation)} kWh</b></span><span><i className="storage"/>Allocated <b>{num(p.allocated)} kWh</b></span></div></div>
      <div className="op-toggle" aria-label="Candidate allocation focus">{[['roof:0','Household'],['battery:0','Battery'],['district','Grid export']].map(([key,label])=><button key={key} aria-pressed={focus===key} onClick={()=>setFocus(key)}>{label}</button>)}</div></div>}
  </details>;
}
function EventLog({events,runActive}){
  const [agent,setAgent]=useState('all'),[active,setActive]=useState(null);
  const names=[...new Set(events.map(e=>e.agent))];
  const visible=events.filter(e=>agent==='all'||e.agent===agent).slice().reverse();
  const newest=runActive?events.at(-1)?.id:null;
  return <Section icon={Terminal} title="Execution ledger" aside={<select aria-label="Filter execution ledger by agent" value={agent} onChange={e=>setAgent(e.target.value)}><option value="all">All agents</option>{names.map(n=><option key={n}>{n}</option>)}</select>}>
    <div className="op-log">{!visible.length&&<p className="op-empty">Agent executions appear here with their tool inputs, outputs and decisions.</p>}
    {visible.map(e=><div className={'op-event '+(e.status==='failed'?'bad':'')} data-live={e.id===newest} key={e.id}><button className="op-event-toggle" aria-expanded={active===e.id} onClick={()=>setActive(active===e.id?null:e.id)}><i/><div><b>{e.task}</b><small>{e.agent} · {e.tool}</small></div><time dateTime={e.timestamp}>{time(e.timestamp)}</time><ChevronDown size={13}/></button>{active===e.id&&<div className="op-event-detail"><p>{e.decision}</p><Rows rows={[[ 'Status',human(e.status)],['Duration',num(e.duration_ms,2)+' ms']]}/><details open><summary>Tool input</summary><pre>{JSON.stringify(e.input,null,2)}</pre></details><details open><summary>Tool output</summary><pre>{JSON.stringify(e.output,null,2)}</pre></details></div>}</div>)}</div>
  </Section>;
}
function AgentRoster({agents,events,runActive}) {
  const latestByAgent=new Map(events.map(event=>[event.agent,event]));
  const latest=runActive?events.at(-1):null;
  return <Section icon={Blocks} title="Agent roles" aside={<span className="op-mini">{Object.keys(agents).length} roles</span>}>
    <div className="op-roster">
      {Object.entries(agents).map(([key,name])=>{
        const [Icon,role]=agentTools[key]||[Network,'Dispatch tool'];
        const event=latestByAgent.get(name);
        const result=event?.status==='failed'?'Check failed':event?'Reported':'Ready';
        return <div key={key} data-latest={Boolean(event&&event===latest)}>
          <span className="op-role-icon"><Icon size={15}/></span>
          <div><b>{name}</b><small>{event?.task||role}</small></div>
          <span className="op-role-state" data-status={event?.status||'ready'}>{result}</span>
        </div>;
      })}
    </div>
  </Section>;
}
function PlanningResult({review}) {
  if (!review?.attempts) return null;
  const reported = review.attempts.filter(attempt => Number.isFinite(attempt.usage?.total_tokens));
  const total = reported.reduce((sum, attempt) => sum + attempt.usage.total_tokens, 0);
  const missing = review.attempts.length - reported.length;
  return <div className="op-planning-result" aria-live="polite">
    <Rows rows={[
      ['Review model', review.model || review.mode],
      ...(review.complexity ? [['Objective complexity', human(review.complexity)]] : []),
      ['Model requests', review.attempts.length],
      ['Reported tokens', missing ? (reported.length ? num(total, 0) + ' (partial)' : 'Unavailable') : num(total, 0)],
    ]}/>
    <small className="op-fine">{review.reason}</small>
  </div>;
}

function PhysicsResult({events,active}) {
  const physics=events.find(event=>event.tool==='blender_rooftop_physics');
  const dispatch=events.find(event=>event.tool==='simulate_rooftop_physics_dispatch');
  const audit=events.find(event=>event.tool==='audit_rooftop_physics_dispatch');
  if (!physics || physics.status==='failed') {
    return active&&!physics?<p className="op-fine" role="status">Space Scout is calculating rooftop physics in Blender.</p>:null;
  }
  const report=physics.output;
  const {regional,modeled}=dispatch?.output||{};
  const kwh=value=>num(value,2)+' kWh';
  const share=Number.isFinite(report.shade_loss_pct)?' ('+num(report.shade_loss_pct,1)+'%)':'';
  return <div className="op-physics-review" aria-live="polite">
    <div className="op-split"><strong>Blender model</strong>
      {audit&&<Flag tone={audit.output.passed?'green':'red'}>{audit.output.passed?'Verified':'Check failed'}</Flag>}
    </div>
    <small className="op-fine">{report.city} · {report.date} · Blender {report.blender_version}</small>
    <Rows rows={[
      ['Mapped building footprint', Number.isFinite(report.footprint_area_m2)?num(report.footprint_area_m2)+' m²':'Sample geometry'],
      ['Modeled roof surface',num(report.modeled_roof_area_m2)+' m²'],
      ['Roof assumptions',num(report.tilt_deg)+'° pitch · '+num(report.azimuth_deg)+'° / '+num((report.azimuth_deg+180)%360)+'° azimuth'],
      ['Modeled nearby obstructions',report.obstruction_count],
      ['Regional solar generation',kwh(report.regional_kwh)],
      ['Modeled rooftop generation',kwh(report.modeled_kwh)],
      ['Loss to modeled shading',kwh(report.shade_loss_kwh)+share],
    ]}/>
    <div role="img" aria-label="Hourly energy in kWh from the regional estimate and shade-adjusted roof model">
      <ResponsiveContainer width="100%" height={180}>
        <ComposedChart data={report.hours} margin={{top:10,right:12,left:0,bottom:4}}>
          <CartesianGrid stroke="#d8dfd8" vertical={false}/>
          <XAxis dataKey="hour" tickFormatter={hourLabel} interval={3} tick={{fontSize:11}}/>
          <YAxis width={42} tick={{fontSize:11}}/>
          <Tooltip labelFormatter={hourLabel} formatter={value=>kwh(value)}/>
          <Line dataKey="regional_kwh" name="Regional estimate" stroke="#956723" strokeDasharray="5 4" dot={false} isAnimationActive={false}/>
          <Line dataKey="modeled_kwh" name="Modeled rooftop" stroke="#235946" strokeWidth={2} dot={false} isAnimationActive={false}/>
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    <details className="op-roof-hours">
      <summary>Inspect hourly roof-face yield</summary>
      <div className="op-table-wrap"><table className="op-table">
        <thead><tr>{['Hour','Sun elevation','Primary face','Opposite face','Total'].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{report.hours.filter(row=>row.sun_elevation_deg>0).map(row=><tr key={row.hour}>
          <th scope="row">{hourLabel(row.hour)}</th><td>{num(row.sun_elevation_deg)}°</td>
          <td>{kwh(row.primary_kwh)}</td><td>{kwh(row.opposite_kwh)}</td><td>{kwh(row.modeled_kwh)}</td>
        </tr>)}</tbody>
      </table></div>
      <small className="op-fine">{report.time_standard} · {report.samples_per_face} ray samples per roof face</small>
    </details>
    {regional&&modeled&&<div className="op-table-wrap"><table className="op-table" aria-label="Rooftop dispatch comparison">
      <thead><tr><th scope="col">Optimized dispatch</th><th scope="col">Regional profile</th><th scope="col">Modeled profile</th></tr></thead>
      <tbody>
        <tr><th scope="row">Grid import</th><td>{kwh(regional.grid_import)}</td><td>{kwh(modeled.grid_import)}</td></tr>
        <tr><th scope="row">Grid export</th><td>{kwh(regional.grid_export)}</td><td>{kwh(modeled.grid_export)}</td></tr>
        <tr><th scope="row">Net electricity cost</th><td>{money(regional.cost)}</td><td>{money(modeled.cost)}</td></tr>
      </tbody>
    </table></div>}
    <small className="op-fine">{report.geometry_source}. {report.orientation_basis}. Irradiance comes from the study-day resource.</small>
  </div>;
}

export function Factory({state,mutate,refresh,notify,navigate}){
  const f=state.factory,events=state.events||[],active=state.run.status==='running', action=useAction(mutate,notify);
  const [objective,setObjective]=useState('Coordinate solar production, household loads and flexible GPU jobs within grid limits.');
  const [planning,setPlanning]=useState('auto');
  const [rooftopPhysics,setRooftopPhysics]=useState(null);
  const [demonstrateRepair,setDemonstrateRepair]=useState(false);
  const roofPhysicsEnabled=rooftopPhysics??(state.property.footprint_id!=null);
  const activeRoof=state.network?.resource?.selected_roof?.id===state.property.id;
  const [reportId,setReportId]=useState('latest');
  const mapAction=useAction(mutate,notify);
  useEffect(()=>{
    if(active||!action.busy)return;
    let stop=false,tick;
    async function poll(){try{await refresh();}catch{}if(!stop)tick=setTimeout(poll,700);}
    tick=setTimeout(poll,400);return()=>{stop=true;clearTimeout(tick);};
  },[active,action.busy,refresh]);
  const reports=f.tests||[],report=reports.find(t=>t.id===reportId)||reports.at(-1),disabled=Boolean(action.busy||mapAction.busy)||active;
  const planner=state.planner;
  const runEvents=state.run.id?events.filter(event=>event.run_id===state.run.id):[];
  const review=runEvents.findLast(event=>event.tool==='choose_review')?.output;
  const advanced=planner?.models.some(route=>route.tier==='deep');
  const perform=async(label,route,input)=>{
    setReportId('latest');
    const result=await action.run(label,route,input);
    if(label==='run'&&result?.run?.id)location.hash='factory?follow='+encodeURIComponent(result.run.id);
  };
  const selectSite=data=>mapAction.run('site','/api/property/analyze',data);
  return <main className="ops mission-factory">
    <header className="op-heading">
      <div><h1>Agent Factory</h1><p>Pick a roof and see how Helios makes and checks an energy plan.</p></div>
      <a className="small-outline" href="#factory?report=history"><FileCheck2 size={14}/>Mission reports</a>
    </header>
    {['completed','failed'].includes(state.run.status)&&state.run.site?.id&&state.run.id&&<section className="factory-report-ready" aria-label="Site mission result">
      <div><FileCheck2 size={19}/><span><strong>{state.run.site.name||'Site mission'} report</strong><small>Energy analysis, verification and investment return</small></span></div>
      <a className="gold-action" href={'#factory?report='+encodeURIComponent(state.run.id)}>Read report <ArrowRight size={15}/></a>
    </section>}
    <FactorySiteView property={state.property} run={state.run} events={runEvents} onSetup={()=>{
      const objectiveField=document.getElementById('factory-objective');
      objectiveField?.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
      objectiveField?.focus({preventScroll:true});
    }}/>
    <MissionBoard state={state} runEvents={runEvents} navigate={navigate} mapBusy={Boolean(mapAction.busy||action.busy)}
      mapIssue={mapAction.error} onCity={city=>selectSite({city})} onSelect={site=>selectSite({city:state.property.city,...site})}>
    <Section icon={Workflow} title="Launch mission" className="mission-controls"><div className="op-inset">
      <label className="op-input"><span>Infrastructure objective</span><textarea id="factory-objective" value={objective} maxLength={400} onChange={e=>setObjective(e.target.value)} rows={2}/></label>
      <label className="op-input"><span>Review planning</span>
        <select disabled={disabled} value={planning} onChange={e=>setPlanning(e.target.value)}>
          <option value="auto">Auto · choose by objective complexity</option>
          {advanced&&<option value="deep">Advanced · higher-capability model first</option>}
          <option value="deterministic">Local · no API calls</option>
        </select>
      </label>
      <label className="op-physics-option">
        <input type="checkbox" checked={roofPhysicsEnabled} disabled={disabled} onChange={e=>setRooftopPhysics(e.target.checked)}/>
        <span>Run Blender rooftop physics <small className="op-fine">Use the roof’s footprint, inferred orientation, and modeled shadows in dispatch.</small></span>
      </label>
      <label className="op-physics-option">
        <input type="checkbox" checked={demonstrateRepair} disabled={disabled} onChange={e=>setDemonstrateRepair(e.target.checked)}/>
        <span>Demonstrate a policy repair <small className="op-fine">Stage a charging error and follow the independent test, repair and retest.</small></span>
      </label>
      {planner?.status==='invalid_configuration'&&<small className="op-fine">Check the planner settings in the server .env.</small>}
      {planner?.status==='local'&&<small className="op-fine">No API models configured. Reviews run locally.</small>}
      <div className="op-action-row"><button className="gold-action" disabled={disabled||!objective.trim()} onClick={()=>perform('run','/api/agents/run',{objective:objective.trim(),planning,rooftop_physics:roofPhysicsEnabled,demonstrate_repair:demonstrateRepair,mission:true,site_id:state.property.id})}>
        {active||action.busy==='run'?<RadioTower size={14}/>:<Play size={14}/>}
        {active?'Agents running…':action.busy==='run'?'Launching mission…':'Run autonomous agents'}
      </button></div>
      <p className="mission-context">{state.property.city} · {state.property.footprint_id == null ? 'Sample rooftop' : 'Mapped rooftop'}</p>
      <dl className="mission-site-facts">
        <div><dt>Installable solar</dt><dd>{num(state.property.capacity_kw)} kWp</dd></div>
        <div><dt>{activeRoof?'Modeled roof yield':'Regional roof estimate'}</dt>
          <dd>{num(activeRoof?state.network.rooftops[0].estimated_generation_kwh:state.property.daily_generation_kwh)} kWh</dd></div>
      </dl>
      <PlanningResult review={review}/>
      {(action.error||state.run.error)&&<p role="alert" className="op-failure">{action.error||state.run.error}</p>}
    </div></Section>
    </MissionBoard>
    {state.run.rooftop_physics&&(active||runEvents.some(event=>event.tool==='blender_rooftop_physics'&&event.status==='completed'))&&
      <Section icon={Sun} title="Roof analysis"><div className="op-inset"><PhysicsResult events={runEvents} active={active&&state.run.phase==='site'}/></div></Section>}
    <div className="op-grid factory-main">
      <EventLog events={events} runActive={active}/>
      <AgentRoster agents={state.agents} events={state.run.id?runEvents:events} runActive={active}/>
    </div>
    <div className="op-grid"><Section icon={FileCheck2} title="Verification evidence" aside={<button className="small-outline" disabled={disabled} onClick={()=>perform('test','/api/factory/test')}><RotateCw size={13}/>Run tests</button>}><div className="op-inset">{reports.length>0&&<label className="op-input"><span>Test execution</span><select value={reportId} onChange={e=>setReportId(e.target.value)}><option value="latest">Latest execution</option>{reports.slice().reverse().map(r=><option value={r.id} key={r.id}>{r.version} · {r.passed?'passed':'failed'} · {time(r.timestamp)}</option>)}</select></label>}<Evidence record={report}/></div></Section>
    <Section icon={GitCompare} title="Repair evidence"><div className="op-inset"><div className="op-action-row">
      <button className="small-outline" disabled={disabled} onClick={()=>perform('fault','/api/factory/inject-fault')}><FlaskConical size={14}/>{action.busy==='fault'?'Testing candidate…':'Inject software fault'}</button>
      <button className="small-outline" disabled={disabled} onClick={()=>perform('repair','/api/factory/repair')}><ShieldCheck size={14}/>{action.busy==='repair'?'Verifying…':'Verify & repair'}</button>
    </div><p>{f.diagnosis||'The candidate policy is ready for independent verification.'}</p>{f.diff&&<pre className="op-diff">{f.diff}</pre>}<Rows rows={[[ 'Deployed version',f.deployed_version||'Reference preview'],['Available / allocated energy',num(f.preview.generation)+' / '+num(f.preview.allocated)+' kWh'],['Household / battery',num(f.preview.household)+' / '+num(f.preview.charge)+' kWh'],['Candidate grid export',num(f.preview.grid_export)+' kWh'],['Candidate gross value',money(f.preview.gross_value)]]}/><PolicyTrace state={state}/><details><summary>Engineering requirements</summary>{f.requirements.map(r=><p key={r.id}><code>{r.id}</code> {r.requirement}</p>)}</details></div></Section></div>
  </main>;
}

function Twin({state, network, mode, hour, setHour, playing, setPlaying}) {
  const data=network?state.network:state.simulation;
  const [asset,setAsset]=useState('district');
  const focus=network?asset:'roof:0',dispatch=data[mode],row=dispatch.hours[hour],dcLoad=(row.gpu_kwh||0)+(row.dc_fixed||0);
  const [kind,index]=focus.split(':');
  const roof=network&&kind==='roof'?data.rooftops[Number(index)]:null;
  const battery=network&&kind==='battery'?row.battery_states[Number(index)]:null;
  let readouts=[['solar','Solar power',num(row.generation)+' kWh'],['storage','In batteries',num(row.soc)+' kWh'],['compute',network?'Computers':'Sent to grid',num(network?dcLoad:row.grid_export)+' kWh']];
  if(roof)readouts=[['solar',roof.id,num(roof.capacity_kw)+' kWp'],['solar','This hour',num(roof.solar_profile[hour])+' kWh'],['compute','Day',num(roof.solar_profile.reduce((a,b)=>a+b,0))+' kWh']];
  if(battery)readouts=[['storage',battery.id,num(battery.soc)+' kWh'],['solar','Charging',num(battery.charge)+' kWh'],['compute','Discharging',num(battery.discharge)+' kWh']];
  if(focus==='center')readouts=[['compute','Running',num(row.gpu_slots_used)+' GPU'],['compute','GPU energy',num(row.gpu_kwh)+' kWh'],['solar','Renewable',num(row.renewable_to_compute)+' kWh']];
  return <Section icon={Layers3} title={network?'Neighborhood digital twin':'Rooftop digital twin'} aside={<span className="op-mini">Interactive 3D model</span>}>
    <div className="op-twin"><SolarScene variant="twin" city={state.property.city} property={state.property} hour={hour} flows={row} focus={focus}/>
      <div className="op-scene-tag"><MapPin size={12}/>{state.property.neighborhood}, {state.property.city}</div>
      {network?<select className="op-asset-picker" aria-label="Inspect 3D asset" value={asset} onChange={e=>setAsset(e.target.value)}><option value="district">District overview</option><optgroup label="Data center"><option value="center">{data.data_centers[0].name}</option></optgroup><optgroup label="Shared batteries">{data.batteries.map((b,i)=><option key={b.id} value={'battery:'+i}>{b.id}</option>)}</optgroup><optgroup label="Solar rooftops">{data.rooftops.map((r,i)=><option key={r.id} value={'roof:'+i}>{r.id}</option>)}</optgroup></select>:<div className="op-scene-compass"><CircleDot size={13}/> 3D MODEL</div>}
      <div className="op-scene-readouts">{readouts.map(([color,label,value])=><span key={label}><i className={color}/>{label} <b>{value}</b></span>)}</div>
    </div>
    <div className="op-timeline"><button className="op-play" aria-label={playing?'Pause simulation playback':'Play simulation playback'} onClick={()=>setPlaying(!playing)}>{playing?<Pause size={15}/>:<Play size={15}/>}</button><div><label htmlFor="twin-time">Drag to pick an hour <b>{hourLabel(hour)}</b></label><input id="twin-time" aria-label="Simulation hour" aria-valuetext={hourLabel(hour)} type="range" min="0" max="23" step="1" value={hour} onChange={e=>{setPlaying(false);setHour(Number(e.target.value))}}/></div><Clock3 size={16}/></div>
  </Section>;
}
function Chart({hours,hour,setHour,network}) {
  const key=network?'gpu_kwh':'grid_export';
  const extra=network?'Energy for computer jobs':'Sent to the grid';
  return <Section icon={Activity} title="Energy throughout the day" aside={<span className="op-mini">Kilowatt-hours (kWh)</span>}>
    <div className="op-chart-key"><span><i className="solar"/>Solar electricity made</span><span><i className="storage"/>Electricity needed</span><span><i className="compute"/>{extra}</span></div>
    <div className="op-chart"><ResponsiveContainer width="100%" height="100%"><ComposedChart data={hours} margin={{left:-10,right:12,top:10,bottom:2}} onClick={e=>{if(Number.isInteger(e?.activeTooltipIndex))setHour(e.activeTooltipIndex)}}>
      <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 5"/><XAxis dataKey="hour" tickFormatter={hourLabel} ticks={[0,4,8,12,16,20,23]} tick={{fill:'var(--muted)',fontSize:9}} tickLine={false} axisLine={false}/><YAxis tick={{fill:'var(--muted)',fontSize:9}} axisLine={false} tickLine={false} width={40}/>
      <Tooltip labelFormatter={v=>hourLabel(v)+' local'} formatter={(v,n)=>[num(v,2)+' kWh',n]} contentStyle={{background:'var(--sheet)',border:'1px solid var(--edge)',borderRadius:4,fontSize:11}}/>
      <Area type="linear" dataKey="generation" name="Solar electricity made" stroke="var(--plot-solar)" fill="var(--plot-solar)" fillOpacity={.12} strokeWidth={2} isAnimationActive={false}/>
      <Line type="linear" dataKey="demand" name="Electricity needed" stroke="var(--plot-load)" strokeWidth={1.75} dot={false} isAnimationActive={false}/>
      <Line type="stepAfter" dataKey={key} name={extra} stroke="var(--plot-compute)" strokeWidth={1.6} dot={false} isAnimationActive={false}/>
      <ReferenceLine x={hour} stroke="var(--faint)" strokeDasharray="3 3"/>
    </ComposedChart></ResponsiveContainer></div></Section>;
}
function Comparison({model,network}) {
  const a=model.baseline.summary,b=model.optimized.summary;
  const rows=network?[
    ['Computer job energy from solar','gpu_renewable_pct','%'],['Electricity bought from the grid','grid_import',' kWh'],['Most power drawn from the grid','peak_import_kw',' kW'],['Computer work scheduled','gpu_hours',' GPU-hours'],['Computer work left unscheduled','unserved_gpu_hours',' GPU-hours'],['Energy cost after sales','cost','$']
  ]:[
    ['Solar electricity put to use','utilization_pct','%'],['Unused solar electricity','curtailed',' kWh'],['Electricity sent to the grid','grid_export',' kWh'],['Electricity bought from the grid','grid_import',' kWh'],['Value of solar electricity','gross_value','$'],['Energy cost after sales','cost','$']
  ];
  const show=(v,u)=>u==='$'?money(v):num(v,1)+u;
  return <Section icon={GitCompare} title="Compare both plans"><div className="op-table-wrap"><table className="op-table"><thead><tr><th scope="col">Daily results</th><th scope="col">Baseline</th><th scope="col">Helios optimized</th></tr></thead><tbody>{rows.map(([label,key,u])=><tr key={key}><th scope="row">{label}</th><td>{show(a[key],u)}</td><td>{show(b[key],u)}</td></tr>)}</tbody></table></div><p className="op-note">{model.decision}</p></Section>;
}
const select=(key,label,options)=>({key,label,options});
const numeric=(key,label,min=0,max=100000,step='any')=>({key,label,min,max,step});
const weatherField=select('weather','Sky conditions',['clear','cloudy','overcast']);
const networkFields=[
  weatherField,numeric('solar_scale','PV generation multiplier',0,5,.05),numeric('household_scale','Household load multiplier',0,5,.05),
  numeric('gpu_slots','GPU slots',1,256,1),numeric('gpu_power_kw','GPU draw (kW / slot)',.01,10,.01),numeric('gpu_workload_scale','GPU workload multiplier',0,5,.05),
  numeric('deadline_hour','GPU deadline (exclusive hour)',1,24,1),numeric('battery_capacity_kwh','Storage (kWh / battery)',0,500,1),
  numeric('import_limit_kw','Feeder import limit (kW)'),numeric('export_limit_kw','Feeder export limit (kW)'),numeric('retail_price','Import tariff ($/kWh)',0,20,.01),numeric('export_price','Export tariff ($/kWh)',0,20,.01),
];
const roofFields=[
  select('scenario','Solar dataset',[['fixture','Synthetic 20 kWh fixture'],['rooftop','Selected rooftop profile']]),weatherField,numeric('solar_kwh','Available solar (kWh/day)'),
  numeric('household_kwh','Fixed household load (kWh/day)'),numeric('flexible_kwh','Flexible appliances (kWh/day)'),numeric('battery_kwh','Storage capacity (kWh)'),
  numeric('retail_price','Retail price ($/kWh)',0,10,.01),numeric('export_price','Export rate ($/kWh)',0,10,.01),numeric('export_limit_kw','Grid export limit (kW)'),
];
const buyerFields=[select('target_region','Target region',['Any','Manila','Tokyo']),select('procurement_period','Procurement hours',['all','daytime','evening','night']),numeric('regional_demand_kwh','Regional demand (kWh/day)'),numeric('max_procurement_price','Maximum price ($/kWh)',0,10,.01)];
function Controls({title,source,fields,route,mutate,notify,outage=false}) {
  const [edits,setEdits]=useState({}),[status,setStatus]=useState(''),[retry,setRetry]=useState(false);
  const pending=useRef({}),timer=useRef(),running=useRef(false),mounted=useRef(true),rev=useRef(0),post=useRef(mutate);
  post.current=mutate;
  const flush=useCallback(async()=>{
    if(running.current||!Object.keys(pending.current).length)return;
    const batch=pending.current;pending.current={};running.current=true;const start=rev.current;
    if(mounted.current){setRetry(false);setStatus('Recalculating…');}
    try{
      await post.current(route,batch);
      if(mounted.current&&rev.current===start){setEdits({});setStatus('Recalculated');}
    }catch(e){if(mounted.current){setStatus(e.message);setRetry(true);notify(e.message);}}
    finally{running.current=false;if(Object.keys(pending.current).length)await flush();}
  },[route,notify]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;clearTimeout(timer.current);void flush();};},[flush]);
  function edit(key,value,delay=480){
    rev.current++;setEdits(v=>({...v,[key]:value}));setRetry(false);
    if(value===''){delete pending.current[key];setStatus('Enter a value');return;}
    pending.current[key]=value;setStatus('Changes pending');clearTimeout(timer.current);timer.current=setTimeout(flush,delay);
  }
  return <Section icon={SlidersHorizontal} title={title} aside={<span className="op-mini" aria-live="polite">{status||'Results update as you edit'}</span>}>
    <div className="op-controls">{fields.map(f=><label className="op-input" key={f.key}><span>{f.label}</span>{f.options?<select aria-label={f.label} value={edits[f.key]??source[f.key]??''} onChange={e=>edit(f.key,e.target.value,0)}>{f.options.map(v=>{const [a,b]=Array.isArray(v)?v:[v,human(v)];return <option key={a} value={a}>{b}</option>})}</select>:<input aria-label={f.label} type="number" min={f.min} max={f.max} step={f.step} value={edits[f.key]??source[f.key]??''} onChange={e=>edit(f.key,e.target.value===''?'':Number(e.target.value))} onBlur={flush}/>}</label>)}
    {outage&&<label className="op-input"><span>Simulated grid outage</span><select aria-label="Simulated grid outage" value={(edits.outage_hours??source.outage_hours??[]).join(',')} onChange={e=>edit('outage_hours',e.target.value?e.target.value.split(',').map(Number):[],0)}><option value="">Grid available all day</option><option value="10,11,12,13">10:00–14:00 outage</option><option value="18,19,20,21">18:00–22:00 outage</option></select></label>}
    </div>{retry&&<div className="op-retry"><button className="small-outline" onClick={()=>{pending.current={...edits};void flush();}}>Retry calculation</button></div>}</Section>;
}
function HourlyLedger({row,network}) {
  const uses=network?[
    ['Electricity needed by homes',row.household],['Data center’s usual energy use',row.dc_fixed],
    ['Energy for computer jobs',row.gpu_kwh],['Solar energy for computer jobs',row.renewable_to_compute],
  ]:[
    ['Electricity needed at home',row.fixed],['Appliances that can run later',row.flexible],['Solar electricity used directly',row.direct],
  ];
  const rows=[...uses,['Energy added to batteries',row.charge],['Energy taken from batteries',row.discharge],
    ['Electricity bought from the grid',row.grid_import],['Electricity sent to the grid',row.grid_export],['Unused solar electricity',row.curtailed]];
  return <Section icon={Activity} title="Where electricity goes" aside={<Flag tone="gold">{hourLabel(row.hour)}</Flag>}><div className="op-ledger-readout"><span><Sun size={14}/> Solar electricity made</span><strong>{num(row.generation,2)}<small> kWh</small></strong></div><div className="op-ledger-rows"><Rows rows={rows.map(([k,v])=>[k,num(v,2)+' kWh'])}/></div></Section>;
}
function Jobs({jobs,hour,setHour}) {
  return <div tabIndex={-1} id="gpu-workload-queue" aria-label="GPU workload queue"><Section icon={Cpu} title="Flexible GPU workload schedule" aside={<span className="op-mini">{jobs.length} jobs</span>}><div className="op-jobs">{jobs.map(j=><div className="op-job" key={j.id}><div className="op-split"><div><b>{j.name}</b><small>{hourLabel(j.release_hour)}–{hourLabel(j.deadline_hour)} · {num(j.scheduled_gpu_hours,1)} / {num(j.required_gpu_hours,1)} GPU·h</small></div><Flag tone={j.completed?'green':'red'}>{j.completed?'Scheduled':'Shortfall'}</Flag></div><div className="op-job-slots">{j.schedule.map((n,h)=><button key={h} className={n>0?'used':''} aria-current={hour===h?'time':undefined} onClick={()=>setHour(h)} aria-label={j.name+' '+hourLabel(h)+', '+n+' GPU slots'} title={hourLabel(h)+' · '+n+' slots'} />)}</div></div>)}</div></Section></div>;
}
function RoofFinance({state,mutate,notify}) {
  const f=state.finance,s=state.scaling;
  return <><div className="op-grid"><Section icon={Database} title="Homeowner and investor economics" aside={<span className="op-mini">USD / modeled contract</span>}><div className="op-inset">
    <Rows rows={[[ 'Homeowner electricity savings',money(f.homeowner_savings,0)+'/yr'],['Homeowner rooftop rent',money(f.homeowner_rent,0)+'/yr'],['Investor gross revenue',money(f.investor_gross_revenue,0)+'/yr'],['Investor operating expenses',money(f.investor_operating_expenses,0)+'/yr'],['Investor net cash flow',money(f.investor_net_cash_flow,0)+'/yr'],['Simple payback',f.payback_years==null?'Unrecovered':num(f.payback_years)+' years'],['Investment NPV',money(f.npv,0)]]}/><small className="op-fine">{f.yield_basis}</small></div></Section>
    <Controls title="Regional energy buyer" source={state.conditions} fields={buyerFields} route="/api/energy/optimize" mutate={mutate} notify={notify}/></div>
    <Section icon={RadioTower} title="Regional procurement potential"><div className="op-table-wrap"><table className="op-table"><thead><tr><th>Rooftops</th><th>Capacity (kW)</th><th>Solar (kWh)</th><th>Eligible (kWh)</th><th>Coverage</th></tr></thead><tbody>{s.rows.map(r=><tr key={r.rooftops}><td>{num(r.rooftops,0)}</td><td>{num(r.capacity_kw)}</td><td>{num(r.generation_kwh)}</td><td>{num(r.eligible_kwh)}</td><td>{num(r.coverage_pct)}%</td></tr>)}</tbody></table></div><p className="op-note">{s.basis}</p></Section></>;
}

function DailyEnergyResults({dispatch, network}) {
  const {summary}=dispatch;
  const unit=value=>`${num(value, 2)} kWh`;
  const solar=[Sun, 'Solar electricity made', unit(summary.generation), 'Total electricity the panels could make.'];
  const metrics=network?[
    solar,
    [Cpu, 'Computer jobs scheduled', `${summary.completed_jobs} of ${dispatch.jobs.length}`, 'Jobs that can finish on time.'],
    [Zap, 'Job energy from solar', `${num(summary.gpu_renewable_pct)}%`, 'Share of computer job energy from local solar.'],
    [Database, 'Energy cost after sales', money(summary.cost), 'Grid purchases and battery wear, minus sales.'],
  ]:[
    solar,
    [Zap, 'Solar electricity put to use', `${num(summary.utilization_pct)}%`, 'Used at home or sent to the power grid.'],
    [Activity, 'Unused solar electricity', unit(summary.curtailed), 'Electricity the system could not use, store, or send.'],
    [Database, 'Value of solar electricity', money(summary.gross_value), 'Savings at home plus payments for electricity sold.'],
  ];

  return <section className="energy-results" aria-labelledby="energy-results-heading">
    <div className="energy-results-header">
      <h2 id="energy-results-heading">One day of energy</h2>
      {summary.feasible && <Flag tone="green">Plan meets the limits</Flag>}
    </div>
    {!summary.feasible && <div className="op-warning" role="status">
      <TriangleAlert size={18} aria-hidden="true"/>
      <div><b>This plan has problems</b><ul>{summary.violations.map(issue=><li key={issue}>{issue}</li>)}</ul></div>
    </div>}
    <dl className="energy-results-grid">{metrics.map(([Icon,label,value,hint])=><div key={label}>
      <dt><Icon size={18} aria-hidden="true"/>{label}</dt>
      <dd className="energy-result-value">{value}</dd>
      <dd className="energy-result-hint">{hint}</dd>
    </div>)}</dl>
  </section>;
}

export function Arena({state,mutate,notify,navigate,entry}){
  const [view,setView]=useState(()=>entry==='computing'?'network':'roof'),[mode,setMode]=useState('optimized'),[hour,setHour]=useState(12),[playing,setPlaying]=useState(false);
  const network=view==='network'&&Boolean(state.network),model=network?state.network:state.simulation;
  const dispatch=model[mode],row=dispatch.hours[hour];
  useEffect(()=>{
    if(entry!=='computing'){setView('roof');return;}
    setView('network');
    const frame=requestAnimationFrame(()=>{const queue=document.getElementById('gpu-workload-queue');if(queue){queue.focus({preventScroll:true});queue.scrollIntoView({block:'start',behavior:'instant'});}});
    return()=>cancelAnimationFrame(frame);
  },[entry,Boolean(state.network)]);
  useEffect(()=>{if(!playing)return;const id=setInterval(()=>setHour(v=>(v+1)%24),1150);return()=>clearInterval(id);},[playing]);
  const selectHour=h=>{setHour(h);setPlaying(false);};
  const roof=state.network?.resource?.selected_roof;
  const example=!network&&state.conditions.scenario==='fixture';
  return <main className="ops energy-dashboard">
    <header className="op-heading energy-dashboard-header">
      <div><h1>Energy Fabric</h1><p>See how solar panels, batteries, and the power grid work together.</p></div>
    </header>
    <div className="energy-choices">
      <div>
        <p id="energy-place-label">Choose a place</p>
        <div className="op-toggle" role="group" aria-labelledby="energy-place-label">
          <button aria-pressed={!network} onClick={()=>setView('roof')}><Sun size={17} aria-hidden="true"/>Rooftop analysis</button>
          <button aria-pressed={network} disabled={!state.network} onClick={()=>setView('network')}><Network size={17} aria-hidden="true"/>Neighborhood</button>
        </div>
        <small>{network?'A simulated neighborhood in '+state.property.city:example?'A practice day with example solar data':state.property.name}</small>
      </div>
      <div>
        <p id="energy-plan-label">Choose a plan</p>
        <div className="op-toggle" role="group" aria-labelledby="energy-plan-label">
          <button aria-pressed={mode==='baseline'} onClick={()=>setMode('baseline')}>Baseline</button>
          <button aria-pressed={mode==='optimized'} onClick={()=>setMode('optimized')}>Helios optimized</button>
        </div>
        <small>{mode==='baseline'?'See how the usual schedule works.':'See how Helios plans around sunlight and battery power.'}</small>
      </div>
    </div>
    <DailyEnergyResults dispatch={dispatch} network={network}/>
    {roof&&!example&&<p className="energy-source">The solar estimate for {roof.name} includes shade.</p>}
    <div className="op-grid op-twin-grid"><Twin {...{state,network,mode,hour,playing,setPlaying}} setHour={selectHour}/><HourlyLedger row={row} network={network}/></div>
    <div className="op-grid"><Chart hours={dispatch.hours} hour={hour} setHour={selectHour} network={network}/><Comparison model={model} network={network}/></div>
    {network?<><div className="op-grid"><Jobs jobs={dispatch.jobs} hour={hour} setHour={selectHour}/><Section icon={BatteryCharging} title="Shared storage" aside={<span className="op-mini">{model.batteries.length} batteries</span>}><div className="op-bank">{row.battery_states.map(b=>{const installed=model.batteries.find(p=>p.id===b.id);return <div key={b.id}><div className="op-split"><b>{b.id}</b><small>{num(b.soc)} / {num(installed?.capacity_kwh)} kWh</small></div><progress value={b.soc} max={Math.max(.01,installed?.capacity_kwh||0)}/><small>Charge {num(b.charge)} kWh · discharge {num(b.discharge)} kWh</small></div>})}</div></Section></div>
    <Controls key={'network-'+state.property.city} title="Neighborhood operating conditions" source={model.inputs} fields={networkFields} route="/api/network/optimize" mutate={mutate} notify={notify} outage/></>:<>
    <Controls key={'roof-'+state.property.city} title="Rooftop simulation conditions" source={state.conditions} fields={roofFields} route="/api/energy/optimize" mutate={mutate} notify={notify} outage/>
    <RoofFinance state={state} mutate={mutate} notify={notify}/></>}
    <div className="op-footline"><span>Policy <code>{state.factory.deployed_version||'reference-preview'}</code></span><button className="op-link" onClick={()=>navigate('factory')}>Inspect Agent Factory <ArrowRight size={13}/></button></div>
  </main>;
}
