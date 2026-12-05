import React, {useEffect,useRef,useState} from 'react';
import {ArrowRight,ArrowUpRight,Box,CalendarDays,Check,CircleAlert,Cpu,Database,Globe2,House,LocateFixed,MapPin,Orbit,Pause,Play,Plus,ScanLine,ShieldCheck,Sun,Wallet,Workflow,X} from 'lucide-react';
import SolarScene from './SolarScene';
import OrbitalAtlas from './OrbitalAtlas';
import Assessment from './Assessment';
import Explorer from './Explorer';
import {defaultFocusSite} from './study-sites';
import './atlas-dashboard.css';

const number=(v,d=0)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:d}).format(v??0);
const usd=v=>v==null?'—':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0}).format(v);
const sunlightDate = new Intl.DateTimeFormat('en-US', {dateStyle:'long', timeZone:'UTC'});
const agentSteps = [
  { phase: 'site', label: 'Check the roof', activity: 'Checking the roof', icon: Sun },
  { phase: 'compute', label: 'Make a plan', activity: 'Comparing energy plans', icon: Cpu },
  { phase: 'verify', label: 'Test the plan', activity: 'Testing the plan', icon: ShieldCheck },
];

function AgentPreview({run, property, busy, onLaunch}) {
  const active = run.status === 'running';
  const selectedRun = run.mission && run.site?.id === property.id;
  const completed = selectedRun && run.status === 'completed';
  const stopped = selectedRun && run.status === 'failed';
  const phaseIndex = active || stopped ? agentSteps.findIndex(step => step.phase === run.phase) : -1;
  const activity = agentSteps[phaseIndex]?.activity ?? 'Agents are working';
  let summary = 'Give the agents this roof and see how they build and test an energy plan.';
  if (active) summary = run.site?.name ? activity + ' · ' + run.site.name : activity;
  else if (completed) summary = 'The agents tested a plan for ' + property.name + '.';
  else if (stopped) summary = 'The agents stopped before finishing the plan for ' + property.name + '.';

  return <section className="atlas-agents" aria-labelledby="atlas-agents-heading">
    <div className="atlas-agents-heading">
      <span className="atlas-agents-icon" aria-hidden="true"><Workflow size={23}/></span>
      <div>
        <h2 id="atlas-agents-heading">Watch the agents work</h2>
        <p role="status">{summary}</p>
      </div>
    </div>
    <ol className="atlas-agent-steps" role="list" aria-label="Energy plan steps">
      {agentSteps.map(({phase, label, icon: Icon}, index) => {
        const done = completed || index < phaseIndex;
        const current = index === phaseIndex;
        const stepState = done ? 'done' : current && active ? 'active' : current && stopped ? 'stopped' : 'waiting';
        return <li key={phase} data-state={stepState} aria-current={stepState === 'active' ? 'step' : undefined}>
          <span className="atlas-agent-node">
            {done ? <Check size={17} role="img" aria-label="Completed"/>
              : stepState === 'stopped' ? <CircleAlert size={17} role="img" aria-label="Stopped"/>
              : <Icon size={17} aria-hidden="true"/>}
          </span>
          <span>{label}</span>
        </li>;
      })}
    </ol>
    <div className="atlas-agents-actions">
      <button className="gold-action" disabled={busy} onClick={onLaunch}>
        {active ? 'Watch the plan run' : 'Test an energy plan'} <ArrowRight size={16} aria-hidden="true"/>
      </button>
      {(completed || stopped) && <a href="#factory" className="atlas-agents-last">See last run</a>}
    </div>
  </section>;
}

function RoofMetric({icon: Icon, label, value, unit, detail}) {
  return <div className="market-metric atlas-result">
    <dt><Icon size={18} aria-hidden="true"/>{label}</dt>
    <dd>
      <div className="metric-amount">{value}{unit && <small>{unit}</small>}</div>
      <div className="atlas-result-detail">{detail}</div>
    </dd>
  </div>;
}
function Field({name,label,data,set,min=0,step='any',type='number',max,required=true,readOnly=false}){
  return <label className="form-field"><span>{label}</span><input readOnly={readOnly} name={name} type={type} min={type==='number'?min:undefined} max={max} step={type==='number'?step:undefined} required={required} value={data[name]??''} onChange={e=>set({...data,[name]:e.target.value})}/></label>;
}
function Dialog({title,onClose,children}){
  const ref=useRef(null);
  useEffect(()=>{const el=ref.current;el.showModal();return()=>{if(el.open)el.close()};},[]);
  return <dialog ref={ref} className="market-dialog" aria-label={title} onCancel={onClose} onClick={e=>{if(e.target===ref.current&&e.clientX>=0){const b=ref.current.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)onClose();}}}><div className="dialog-head"><h2>{title}</h2><button onClick={onClose} aria-label="Close dialog"><X size={19}/></button></div>{children}</dialog>;
}
export default function Marketplace({state,mutate,navigate,notify,entry,prepareScreen}){
  const p=state.property,fin=state.finance;
  const focus=state.focus_site??defaultFocusSite;
  const fixedSite=p.id===focus.id;
  const osmWay=p.osm_way_id||(fixedSite?focus.osm_way_id:null);
  const [dialog,setDialog]=useState(null),[form,setForm]=useState({}),[busy,setBusy]=useState(false),[issue,setIssue]=useState(''),[pause,setPause]=useState(false),[scene,setScene]=useState(entry==='spacecraft'?'spacecraft':'orbit');
  const [assessmentStage,setAssessmentStage]=useState(0);
  const [districtVisited,setDistrictVisited]=useState(false);
  const [districtReady,setDistrictReady]=useState(false);
  const previousEntry=useRef(entry);
  const roofMap=useRef(null);
  const listed=!!state.listing;
  const districtSelected=scene==='district';
  const showDistrict=districtSelected&&districtReady;
  const pauseBackground=pause||dialog!==null;
  const dateLabel=sunlightDate.format(new Date(p.measurement_date+'T00:00:00Z'));

  function showRoofMap(){
    roofMap.current?.focus({preventScroll:true});
    roofMap.current?.scrollIntoView({block:'start'});
  }

  function selectScene(next){
    if(next==='district')setDistrictVisited(true);
    setScene(next);
  }

  function closeDialog(){
    setDialog(null);
    if(entry==='assessment')navigate(location.hash.endsWith('?stage=roof')?'map':'market',{replace:true});
  }
  function open(which){setIssue('');setDialog(which);
    if(which==='register')setForm({city:p.city,name:p.name,area_m2:p.area_m2,household_kwh:p.household_kwh,retail_price:p.retail_price,annual_rent:p.annual_rent,battery_kwh:p.battery_kwh});
    if(which==='invest')setForm({budget:state.investor?.investment_budget??25000,region:state.investor?.investor_region??'Any',min_return_pct:state.investor?.min_return_pct??0,installation_cost:fin.installation_cost,export_price:state.conditions.export_price});
    if(which==='source')setForm({date:p.measurement_date});
  }
  async function doAction(path,data,after,onError){
    if(busy)return;setBusy(true);setIssue('');
    try{const next=await mutate(path,data);after?.(next);return next;}
    catch(e){setIssue(e.message);onError?.(e.message);notify(e.message);}
    finally{setBusy(false);}
  }
  function analyze(stage){
    if(busy)return;
    const date=dialog==='source'?form.date:null;
    setAssessmentStage(stage);
    setDialog('assessment');
    if(date)return doAction('/api/property/analyze',{city:p.city,date,...(p.footprint_id!=null?{footprint_id:p.footprint_id,name:p.name}:{})});
  }
  function launchMission(){
    if(state.run.status==='running'){navigate('factory');return;}
    const from=location.hash;
    prepareScreen('factory');
    return doAction('/api/agents/run',{mission:true,site_id:p.id,rooftop_physics:p.footprint_id!=null},()=>{
      if(location.hash===from)navigate('factory');
    });
  }
  useEffect(()=>{
    const from=previousEntry.current;
    previousEntry.current=entry;
    if(entry==='assessment'){
      setAssessmentStage(new URLSearchParams(location.hash.split('?')[1]).get('stage')==='roof'?3:0);
      setDialog('assessment');
    }else if(from==='assessment'){
      setDialog(current=>current==='assessment'?null:current);
    }
    if(entry==='spacecraft')setScene('spacecraft');
    else if(from==='spacecraft')setScene('orbit');
  },[entry]);
  function registration(e){e.preventDefault();const payload={};for(const [k,v] of Object.entries(form))payload[k]=['name','city'].includes(k)?String(v).trim():Number(v);
    doAction('/api/property/register',payload,()=>{closeDialog();notify('Rooftop registered in the marketplace');});}
  function investment(commit){const payload={commit,region:form.region};for(const k of ['budget','min_return_pct','installation_cost','export_price'])payload[k]=Number(form[k]);
    doAction('/api/marketplace/match',payload,next=>notify(next.match.committed?'Simulated investment committed':next.match.decision==='accepted'?'Investor criteria met':'Investment declined')); }
  return <main className="market-page">
    <section className={'market-hero '+(showDistrict?'district-hero':'')} aria-label="Energy Atlas">
      <div className="hero-art" aria-busy={districtSelected&&!districtReady||undefined}>
        <div className="atlas-art-layer" data-visible={!showDistrict} inert={showDistrict?'':undefined}>
          <OrbitalAtlas city={p.city} coordinates={p.coordinates} active={!showDistrict&&dialog===null} paused={pauseBackground} focus={scene==='spacecraft'}/>
        </div>
        {districtVisited&&<div className="atlas-art-layer" data-visible={showDistrict} inert={!showDistrict?'':undefined}>
          <SolarScene city={p.city} property={p} active={districtSelected&&dialog===null} paused={pauseBackground} onReady={setDistrictReady}/>
        </div>}
      </div><div className="hero-shade"/>
      <div className="hero-content"><h1>Energy Atlas</h1>
        <p>See how much electricity solar panels could make on this roof in {p.city}.</p>
        <div className="hero-actions atlas-actions">
          {fixedSite ? <a className="gold-action" href="#map"><Globe2 size={17} aria-hidden="true"/>See the roof on the map</a>
            : <button className="gold-action" onClick={showRoofMap}><Globe2 size={17} aria-hidden="true"/>See the roof on the map</button>}
          {fixedSite ? <a className="outline-action" href="#map?view=neighborhood"><Box size={17} aria-hidden="true"/>Explore the neighborhood</a>
            : <button className="outline-action" disabled={busy} onClick={()=>analyze(0)}><ScanLine size={17} aria-hidden="true"/>Explore modeled roof</button>}
        </div>
      </div>
      <div className="hero-model-tag" aria-label="3D view"><button aria-pressed={scene==='orbit'} onClick={()=>selectScene('orbit')}><Orbit size={12}/>Orbit</button><button aria-pressed={scene==='spacecraft'} onClick={()=>selectScene('spacecraft')}>Spacecraft</button><button aria-pressed={districtSelected} onClick={()=>selectScene('district')}><Box size={12}/>District</button></div>
      <div className="hero-caption"><LocateFixed size={12}/>{p.coordinates[0].toFixed(4)}° N &nbsp; {p.coordinates[1].toFixed(4)}° E<span/> <button onClick={()=>setPause(!pause)} aria-label={pause?'Play animation':'Pause animation'} title={pause?'Play animation':'Pause animation'}>{pause?<Play size={12}/>:<Pause size={12}/>}</button></div>
      <span className="hero-corner tl"/><span className="hero-corner br"/>
    </section>
    <div className="dashboard-area">
      <section className="atlas-overview" aria-labelledby="atlas-overview-heading">
        <div className="atlas-overview-heading">
          <h2 id="atlas-overview-heading">Solar estimates for {p.name}</h2>
          <p><MapPin size={15} aria-hidden="true"/>{p.neighborhood}, {p.city}</p>
        </div>
        <dl className="market-metrics atlas-results">
          <RoofMetric icon={Sun} label="Electricity in one day" value={number(p.daily_generation_kwh,2)} unit="kWh"
            detail={<>{p.source === 'synthetic' ? 'Example sunlight for ' : 'Sunlight data for '}<time dateTime={p.measurement_date}>{dateLabel}</time></>}/>
          <RoofMetric icon={CalendarDays} label="Electricity in one year" value={number(p.annual_generation_kwh)} unit="kWh"
            detail="Based on typical sunlight in this area."/>
          <RoofMetric icon={House} label="Solar panels that could fit" value={number(p.panel_count)}
            detail="Based on the space available on the roof."/>
        </dl>
        <p className="atlas-unit-note">A kilowatt-hour (kWh) measures how much electricity is made or used.</p>
      </section>
      <AgentPreview run={state.run} property={p} busy={busy} onLaunch={launchMission}/>
      <section className="exploration" ref={roofMap} tabIndex={-1} aria-labelledby="rooftop-explorer-heading"><div className="section-heading"><h2 id="rooftop-explorer-heading">Find the roof on the map</h2></div>
        <div className="explorer-grid"><Explorer property={p} busy={busy} fixedSite={fixedSite}
          onCity={city=>doAction('/api/property/analyze',{city})} onDetect={point=>doAction('/api/property/analyze',{city:p.city,...point})}
          issue={dialog===null?issue:''}/>
          <article className="site-card panel">
            <div className="panel-head"><h3 className="panel-title">Explore this roof</h3></div>
            <div className="site-body atlas-next">
              <button className="gold-action atlas-next-action" disabled={busy} onClick={()=>analyze(4)}>
                <Sun size={16} aria-hidden="true"/>See how the solar estimate works
              </button>
              <details className="atlas-roof-details">
                <summary>Roof measurements and sunlight data</summary>
                <dl className="atlas-measurements">
                  <div><dt>Building area on the map</dt><dd>{number(p.footprint_area_m2,2)} m²</dd></div>
                  <div><dt>Roof space for panels</dt><dd>{number(p.usable_area_m2,2)} m²</dd></div>
                  <div><dt>Maximum panel power</dt><dd>{number(p.capacity_kw,1)} kWp</dd></div>
                  <div><dt>Power per panel</dt><dd>400 W</dd></div>
                  <div><dt>Sunlight energy that day</dt><dd>{number(p.irradiation.reduce((sum,value)=>sum+value,0),2)} kWh/m²</dd></div>
                </dl>
                {osmWay && <a className="source-link" href={'https://www.openstreetmap.org/way/'+osmWay} target="_blank" rel="noreferrer">Building outline on OpenStreetMap <ArrowUpRight size={13} aria-hidden="true"/></a>}
                <button className="source-link" onClick={()=>open('source')}><Database size={14} aria-hidden="true"/>View or change sunlight data</button>
              </details>
            </div></article></div></section>
      <section className="market-bottom" aria-label="More solar tools">
        <article className="panel capital-card"><div><h3>Try the energy simulator</h3><p>Watch solar panels and batteries supply electricity as the day goes by.</p></div><a className="small-outline" href="#fabric">Open simulator<ArrowRight size={14} aria-hidden="true"/></a></article>
        <article className="panel capital-card"><div><h3>Explore solar costs</h3><p>{state.match?.committed?'A practice investment is saved for this roof.':listed?'Compare installation costs with possible savings.':'Add the roof to try a practice investment.'}</p></div><button className="small-outline" onClick={()=>open(listed?'invest':'register')}>{listed?'Evaluate investment':'Register site'}<ArrowRight size={14} aria-hidden="true"/></button></article>
      </section>
    </div>
    {dialog==='assessment'&&<Assessment property={p} busy={busy} issue={issue} initialStage={assessmentStage} onClose={closeDialog} register={()=>open('register')} openFabric={()=>navigate('arena')} launchMission={launchMission}/>}
    {dialog==='register'&&<Dialog title={listed?'Edit rooftop listing':'Register a rooftop'} onClose={closeDialog}><p className="dialog-sub">Set the homeowner terms for {p.name} in {p.city}. All rates are in USD.</p><form onSubmit={registration}><div className="form-grid"><Field label="Property name" name="name" type="text" data={form} set={setForm}/><Field label={p.roof_model?.surveyed_roof?"Surveyed roof area (m²)":"Roof area (m²)"} readOnly={!!p.roof_model?.surveyed_roof} name="area_m2" min={.001} data={form} set={setForm}/><Field label="Household demand (kWh/day)" name="household_kwh" data={form} set={setForm}/><Field label="Retail price ($/kWh)" name="retail_price" data={form} set={setForm}/><Field label="Requested rent ($/year)" name="annual_rent" data={form} set={setForm}/><Field label="Battery capacity (kWh, 0 for none)" name="battery_kwh" data={form} set={setForm}/></div>{issue&&<p role="alert">{issue}</p>}<button disabled={busy} className="gold-action modal-action"><Plus size={16}/>{busy?'Registering…':'Save rooftop listing'}</button></form></Dialog>}
    {dialog==='source'&&<Dialog title="Solar resource assessment" onClose={()=>setDialog(null)}><span className="tag gold-tag">{p.source} resource</span><h3>{p.source_name}</h3><p>{p.model_basis}</p><dl className="data-rows">{[['Measurement date',p.measurement_date],['Time reference',p.time_standard],['Retrieved',p.retrieved_at||'Synthetic preview'],['Hourly solar units',p.units.ALLSKY_SFC_SW_DWN],['Temperature units',p.units.T2M],['Daily production',number(p.daily_generation_kwh,2)+' kWh'],['Annual yield assumption',number(p.annual_yield_kwh_kwp)+' kWh/kWp']].map(([a,b])=><div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>{p.fallback_reason&&<p>{p.fallback_reason}</p>}<form onSubmit={e=>{e.preventDefault();analyze(4)}}><Field label="Analyze historical date" type="date" name="date" data={form} set={setForm}/><button disabled={busy} className="gold-action modal-action">{busy?'Retrieving…':'Retrieve observations'}<ArrowRight size={14}/></button></form></Dialog>}
    {dialog==='invest'&&<Dialog title="Simulated investor match" onClose={()=>setDialog(null)}><p className="dialog-sub">{p.name} · {usd(fin.installation_cost)} modeled installation</p><form onSubmit={e=>{e.preventDefault();investment(false)}}><div className="form-grid"><Field label="Investment budget ($)" name="budget" data={form} set={setForm}/><label className="form-field"><span>Target market</span><select value={form.region} onChange={e=>setForm({...form,region:e.target.value})}>{['Any','Tokyo'].map(x=><option key={x}>{x}</option>)}</select></label><Field label="Minimum annual return (%)" name="min_return_pct" data={form} set={setForm}/><Field label="Installation cost ($)" name="installation_cost" data={form} set={setForm}/><Field label="Export compensation ($/kWh)" name="export_price" data={form} set={setForm}/></div><button disabled={busy} className="gold-action modal-action"><Wallet size={16}/>{busy?'Evaluating…':'Evaluate match'}</button></form>
      {state.match&&<div className="match-result" aria-live="polite"><b>{state.match.committed?'Simulated commitment recorded':state.match.decision==='accepted'?'Investment criteria met':'Investment rejected'}</b><p>{state.match.reason}</p><dl className="data-rows">{[['Net present value',usd(fin.npv)],['Simple payback',fin.payback_years==null?'Unrecovered':number(fin.payback_years,1)+' years'],['Investor net cash flow',usd(fin.investor_net_cash_flow)+'/yr'],['Homeowner savings',usd(fin.homeowner_savings)+'/yr'],['Homeowner rent',usd(fin.homeowner_rent)+'/yr'],['Modeled risk',fin.risk]].map(([a,b])=><div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>{state.match.decision==='accepted'&&!state.match.committed&&<button disabled={busy} className="small-outline" onClick={()=>investment(true)}><Check size={15}/>Commit simulated investment</button>}</div>}</Dialog>}
  </main>;
}
