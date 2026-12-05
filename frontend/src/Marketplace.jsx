import React, {useEffect,useRef,useState} from 'react';
import {Activity,ArrowDown,ArrowDownRight,ArrowRight,ArrowUpRight,BarChart3,Box,Building2,Check,ChevronRight,Compass,Database,FileChartColumn,Globe2,House,Layers3,LocateFixed,MapPin,Maximize2,Orbit,Pause,Play,Plus,RadioTower,ScanLine,Sun,Wallet,Workflow,X,Zap} from 'lucide-react';
import SolarScene from './SolarScene';
import OrbitalAtlas from './OrbitalAtlas';
import Assessment from './Assessment';
import Explorer from './Explorer';

const number=(v,d=0)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:d}).format(v??0);
const usd=v=>v==null?'—':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0}).format(v);
const solar=(a=[])=>a.map((v,i)=>[i/Math.max(1,a.length-1),v/Math.max(...a,1)]);
function Spark({type,values}){
  if(type==='locations')return <svg viewBox="0 0 86 34" fill="none" stroke="currentColor" aria-hidden="true"><path d="M2 27L24 13l19 6L64 5l16 11" strokeDasharray="2 3"/>{[[4,26],[24,13],[43,19],[64,5],[80,16]].map(([x,y])=><circle key={x} cx={x} cy={y} r="2.7"/>)}</svg>;
  if(type==='sun')return <svg viewBox="0 0 86 34" aria-hidden="true"><path d="M3 31h80M11 30a32 32 0 0164 0M13 30a29 29 0 0158 0" fill="none" stroke="currentColor" strokeDasharray="2 3"/><circle cx="53" cy="2.5" r="2.4" fill="currentColor"/></svg>;
  if(type==='array')return <svg viewBox="0 0 86 37" aria-hidden="true" fill="none" stroke="currentColor">{Array.from({length:6},(_,i)=><path key={i} d={'M'+(5+i*10)+' 32l13-23m-6 23l13-23'}/>)}<path d="M17 10h58M13 16h59M10 22h58M6 29h58"/></svg>;
  const data=solar(values);return <svg viewBox="0 0 86 34" fill="none" aria-hidden="true">{type==='bars'?data.map(([x,y],i)=><rect key={i} x={x*81} y={32-y*28} width="2.4" height={1+y*28} fill="currentColor"/>):<><path d={'M'+data.map(([x,y])=>(3+x*80).toFixed(1)+','+(31-y*27).toFixed(1)).join(' L')} stroke="currentColor" strokeWidth="1.6"/><path d="M2 31H84" stroke="currentColor" strokeDasharray="2 3"/></>}</svg>;
}
function Metric({icon:Icon,label,value,unit,type,values,theme}){
  return <div className={'market-metric '+theme}><div className="metric-top"><Icon size={15}/><span>{label}</span></div><div className="metric-amount">{value}<small>{unit}</small></div><div className="metric-spark"><Spark type={type} values={values}/></div></div>;
}
function Field({name,label,data,set,min=0,step='any',type='number',max,required=true}){
  return <label className="form-field"><span>{label}</span><input name={name} type={type} min={type==='number'?min:undefined} max={max} step={type==='number'?step:undefined} required={required} value={data[name]??''} onChange={e=>set({...data,[name]:e.target.value})}/></label>;
}
function Dialog({title,onClose,children}){
  const ref=useRef(null);
  useEffect(()=>{const el=ref.current;el.showModal();return()=>{if(el.open)el.close()};},[]);
  return <dialog ref={ref} className="market-dialog" aria-label={title} onCancel={onClose} onClick={e=>{if(e.target===ref.current&&e.clientX>=0){const b=ref.current.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)onClose();}}}><div className="dialog-head"><h2>{title}</h2><button onClick={onClose} aria-label="Close dialog"><X size={19}/></button></div>{children}</dialog>;
}
export default function Marketplace({state,mutate,navigate,notify,entry}){
  const p=state.property,fin=state.finance;
  const focus=state.focus_site??{city:'Tokyo',footprint_id:2364,id:'tokyo-footprint-2364',name:'Setagaya House',date:'2024-06-15',osm_way_id:1541021202};
  const focusReady=p.id===focus.id;
  const [dialog,setDialog]=useState(null),[form,setForm]=useState({}),[busy,setBusy]=useState(false),[issue,setIssue]=useState(''),[pause,setPause]=useState(false),[scene,setScene]=useState('orbit');
  const [assessmentStage,setAssessmentStage]=useState(0);
  const area=useRef(null);
  const catalog=state.catalog||[], listed=!!state.listing;
  const goExplore=()=>area.current?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});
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
  function loadFocus(){
    return doAction('/api/property/analyze',{city:focus.city,footprint_id:focus.footprint_id,date:focus.date,name:focus.name});
  }
  function analyze(stage){
    if(busy)return;
    const date=dialog==='source'?form.date:null;
    setAssessmentStage(stage);
    setDialog('assessment');
    if(date)return doAction('/api/property/analyze',{city:focus.city,date});
  }
  function launchMission(){
    if(state.run.status==='running'){navigate('factory');return;}
    return doAction('/api/agents/run',{mission:true,site_id:p.id},()=>navigate('factory'));
  }
  useEffect(()=>{if(!focusReady)loadFocus();},[focusReady]);
  useEffect(()=>{if(entry==='assessment')analyze(0);if(entry==='spacecraft')setScene('spacecraft');},[entry]);
  useEffect(()=>{
    if(entry!=='map'||!focusReady)return;
    const frame=requestAnimationFrame(()=>{
      area.current?.focus({preventScroll:true});
      area.current?.scrollIntoView({behavior:'instant',block:'start'});
    });
    return()=>cancelAnimationFrame(frame);
  },[entry,focusReady]);
  function registration(e){e.preventDefault();const payload={};for(const [k,v] of Object.entries(form))payload[k]=['name','city'].includes(k)?String(v).trim():Number(v);
    doAction('/api/property/register',payload,()=>{setDialog(null);notify('Rooftop registered in the marketplace');});}
  function investment(commit){const payload={commit,region:form.region};for(const k of ['budget','min_return_pct','installation_cost','export_price'])payload[k]=Number(form[k]);
    doAction('/api/marketplace/match',payload,next=>notify(next.match.committed?'Simulated investment committed':next.match.decision==='accepted'?'Investor criteria met':'Investment declined')); }
  if(!focusReady)return <main className="service-state"><h1>{focus.name}</h1>{issue?<><p role="alert">{issue}</p><button className="gold-action" onClick={loadFocus}>Load Tokyo site</button></>:<p role="status">Loading the mapped Tokyo house…</p>}</main>;
  return <main className="market-page">
    <section className={'market-hero '+(scene==='district'?'district-hero':'')} aria-label="Energy Atlas">
      <div className="hero-art">{scene==='district'?<SolarScene city={p.city} property={p} paused={pause}/>:<OrbitalAtlas city={p.city} paused={pause} focus={scene==='spacecraft'}/>}</div><div className="hero-shade"/>
      <div className="hero-content"><div className="hero-eyebrow"><span className="signal-glyph"><i/><i/><i/><i/></span>Geospatial intelligence</div><h1>Energy Atlas<span>.</span></h1>
        <p>Estimate rooftop solar for one mapped house in Setagaya, Tokyo, using NASA POWER observations.</p>
        <div className="hero-actions"><a className="gold-action" href="#map" onClick={()=>{if(entry==='map')goExplore();}}><Globe2 size={16}/>View Tokyo house<ArrowRight size={15}/></a><button className="outline-action" disabled={busy} onClick={()=>analyze(0)}><ScanLine size={15}/>Explore in 3D</button><button className="outline-action" onClick={()=>navigate('arena')}>Open energy fabric<ArrowUpRight size={15}/></button></div>
      </div>
      <div className="hero-model-tag" aria-label="3D view"><button aria-pressed={scene==='orbit'} onClick={()=>setScene('orbit')}><Orbit size={12}/>Orbit</button><button aria-pressed={scene==='spacecraft'} onClick={()=>setScene('spacecraft')}>Spacecraft</button><button aria-pressed={scene==='district'} onClick={()=>setScene('district')}><Box size={12}/>District</button></div>
      <div className="hero-caption"><LocateFixed size={12}/>{p.coordinates[0].toFixed(4)}° N &nbsp; {p.coordinates[1].toFixed(4)}° E<span/> <button onClick={()=>setPause(!pause)} aria-label={pause?'Play animation':'Pause animation'} title={pause?'Play animation':'Pause animation'}>{pause?<Play size={12}/>:<Pause size={12}/>}</button></div>
      <span className="hero-corner tl"/><span className="hero-corner br"/>
    </section>
    <div className="dashboard-area">
      <div className="summary-heading"><h2>Network overview</h2><span><i/> Simulated neighborhood</span></div>
      <section className="market-metrics" aria-label="Neighborhood infrastructure">
        <Metric icon={House} label="Connected rooftops" value={state.network?.rooftops.length??'—'} unit="sites" type="array" theme="mint"/>
        <Metric icon={Zap} label="Installed solar" value={state.network?number(state.network.capacity_kw,1):'—'} unit="kWp" type="sun" theme="gold"/>
        <Metric icon={Activity} label="Shared batteries" value={state.network?.batteries.length??'—'} unit="units" type="bars" values={state.network?.optimized.hours.map(h=>h.soc)??[]} theme="ice"/>
        <Metric icon={RadioTower} label="Data centers" value={state.network?.data_centers.length??'—'} unit="site" type="locations" values={[]} theme="lavender"/>
      </section>
      <section className="exploration" ref={area} tabIndex={-1} aria-labelledby="rooftop-explorer-heading"><div className="section-heading"><div><div className="kicker"><span/> SITE INTELLIGENCE</div><h2 id="rooftop-explorer-heading">Rooftop explorer</h2></div>
        <button className="small-outline" onClick={()=>open('catalog')}><Layers3 size={15}/>Site catalog <span className="count">{catalog.length}</span></button></div>
        <div className="explorer-grid"><Explorer property={p} onCity={changeCity} onDetect={detectRoof} issue={mapIssue} busy={busy} showEarth={entry==='map'}/>
          <article className="site-card panel"><div className="panel-head"><div className="panel-title"><ScanLine/>Selected rooftop</div><span className="tag gold-tag">{listed?'Registered':detected?'Mapped footprint':'Sample site'}</span></div>
            <div className="site-body"><div className="site-location"><span className="site-code">{p.city==='Tokyo'?'TYO':'MNL'}–{detected?p.footprint_id:'PV–01'}</span><span className="mono">{p.coordinates[0].toFixed(4)}° N · {p.coordinates[1].toFixed(4)}° E</span></div>
              <h3>{p.name}</h3><div className="site-address"><MapPin size={14}/>{p.neighborhood}, {p.city} · {p.country}</div>
              <div className="site-details"><div><span>{detected?'Mapped footprint':'Available roof'}</span><b>{number(detected?p.footprint_area_m2:p.area_m2,1)} <small>m²</small></b></div><div><span>Installable capacity</span><b>{number(p.capacity_kw,1)} <small>kWp</small></b></div><div><span>Panel estimate</span><b>{p.panel_count} <small>panels</small></b></div><div><span>Annual yield estimate</span><b>{number(p.annual_generation_kwh/1000,2)} <small>MWh</small></b></div></div>
              <button className="source-link" onClick={()=>open('source')}><Database size={13}/><span>{p.source_name}</span><ArrowUpRight size={13}/></button>
              <button className="gold-action analyze-btn" disabled={busy} onClick={analyze}><ScanLine size={16}/>{busy?'Processing…':'Analyze rooftop'}<ArrowRight size={16}/></button>
              <button className="small-outline analyze-btn" disabled={busy} onClick={launchMission}><Workflow size={16}/>{state.run.status==='running'?'Follow agent run':'Run site mission'}<ArrowRight size={16}/></button>
            </div></article></div></section>
      <section className="market-bottom"><div className="panel capital-card"><div><div className="kicker"><Wallet size={14}/> PROJECT CAPITAL</div><h3>Investor matching</h3><p>{state.match?.committed?'Simulated commitment recorded for this rooftop.':listed?'Evaluate the listing against your budget and return requirements.':'Register the selected rooftop to evaluate a simulated commitment.'}</p></div><button className="small-outline" onClick={()=>open(listed?'invest':'register')}>{listed?'Evaluate investment':'Register site'}<ArrowRight size={14}/></button></div>
        <div className="panel capital-card"><div><div className="kicker mint-text"><Workflow size={14}/> ENGINEERING</div><h3>Agent Factory</h3><p>Inspect agent decisions, test an energy policy, and deploy it to the twin.</p></div><button className="small-outline" onClick={()=>navigate('factory')}>Open factory<ArrowUpRight size={14}/></button></div></section>
    </div>
    {dialog==='assessment'&&<Assessment property={p} busy={busy} issue={issue} autoBlender={detectedAssessment} onClose={()=>setDialog(null)} register={()=>open('register')} openFabric={()=>navigate('arena')} launchMission={launchMission}/>}
    {dialog==='register'&&<Dialog title={listed?'Edit rooftop listing':'Register a rooftop'} onClose={()=>setDialog(null)}><p className="dialog-sub">Set the homeowner terms for the {detected?'mapped rooftop':'sample footprint'} in {p.city}. All rates are in USD.</p><form onSubmit={registration}><div className="form-grid"><Field label="Property name" name="name" type="text" data={form} set={setForm}/><Field label="Roof area (m²)" name="area_m2" min={.001} data={form} set={setForm}/><Field label="Household demand (kWh/day)" name="household_kwh" data={form} set={setForm}/><Field label="Retail price ($/kWh)" name="retail_price" data={form} set={setForm}/><Field label="Requested rent ($/year)" name="annual_rent" data={form} set={setForm}/><Field label="Battery capacity (kWh, 0 for none)" name="battery_kwh" data={form} set={setForm}/></div>{issue&&<p role="alert">{issue}</p>}<button disabled={busy} className="gold-action modal-action"><Plus size={16}/>{busy?'Registering…':'Save rooftop listing'}</button></form></Dialog>}
    {dialog==='source'&&<Dialog title="Solar resource assessment" onClose={()=>setDialog(null)}><span className="tag gold-tag">{p.source} resource</span><h3>{p.source_name}</h3><p>{p.model_basis}</p><dl className="data-rows">{[['Measurement date',p.measurement_date],['Time reference',p.time_standard],['Retrieved',p.retrieved_at||'Synthetic preview'],['Hourly solar units',p.units.ALLSKY_SFC_SW_DWN],['Temperature units',p.units.T2M],['Daily production',number(p.daily_generation_kwh,2)+' kWh'],['Annual yield assumption',number(p.annual_yield_kwh_kwp)+' kWh/kWp']].map(([a,b])=><div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>{p.fallback_reason&&<p>{p.fallback_reason}</p>}<form onSubmit={e=>{e.preventDefault();analyze()}}><Field label="Analyze historical date" type="date" name="date" data={form} set={setForm}/><button disabled={busy} className="gold-action modal-action">{busy?'Retrieving…':'Retrieve observations'}<ArrowRight size={14}/></button></form></Dialog>}
    {dialog==='catalog'&&<Dialog title="Rooftop site catalog" onClose={()=>setDialog(null)}><p className="dialog-sub">Compare rooftops across both cities using modeled installation economics.</p>{catalog.map(c=><button key={c.id} className="catalog-row" disabled={busy} onClick={async()=>{if(c.city===p.city){setDialog(null);goExplore();}else await doAction('/api/property/analyze',{city:c.city,...(c.footprint_id!=null?{footprint_id:c.footprint_id}:{})},()=>{setDialog(null);goExplore()});}}><div><span className="site-code">{c.city.toUpperCase()}</span><strong>{c.name}</strong><small>{number(c.capacity_kw,1)} kWp · {usd(c.finance?.installation_cost)} installation</small><small>{usd(c.finance?.investor_gross_revenue)}/yr expected gross revenue</small></div><ChevronRight size={18}/></button>)}</Dialog>}
    {dialog==='invest'&&<Dialog title="Simulated investor match" onClose={()=>setDialog(null)}><p className="dialog-sub">{p.name} · {usd(fin.installation_cost)} modeled installation</p><form onSubmit={e=>{e.preventDefault();investment(false)}}><div className="form-grid"><Field label="Investment budget ($)" name="budget" data={form} set={setForm}/><label className="form-field"><span>Target market</span><select value={form.region} onChange={e=>setForm({...form,region:e.target.value})}>{['Any','Manila','Tokyo'].map(x=><option key={x}>{x}</option>)}</select></label><Field label="Minimum annual return (%)" name="min_return_pct" data={form} set={setForm}/><Field label="Installation cost ($)" name="installation_cost" data={form} set={setForm}/><Field label="Export compensation ($/kWh)" name="export_price" data={form} set={setForm}/></div><button disabled={busy} className="gold-action modal-action"><Wallet size={16}/>{busy?'Evaluating…':'Evaluate match'}</button></form>
      {state.match&&<div className="match-result" aria-live="polite"><b>{state.match.committed?'Simulated commitment recorded':state.match.decision==='accepted'?'Investment criteria met':'Investment rejected'}</b><p>{state.match.reason}</p><dl className="data-rows">{[['Net present value',usd(fin.npv)],['Simple payback',fin.payback_years==null?'Unrecovered':number(fin.payback_years,1)+' years'],['Investor net cash flow',usd(fin.investor_net_cash_flow)+'/yr'],['Homeowner savings',usd(fin.homeowner_savings)+'/yr'],['Homeowner rent',usd(fin.homeowner_rent)+'/yr'],['Modeled risk',fin.risk]].map(([a,b])=><div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>{state.match.decision==='accepted'&&!state.match.committed&&<button disabled={busy} className="small-outline" onClick={()=>investment(true)}><Check size={15}/>Commit simulated investment</button>}</div>}</Dialog>}
  </main>;
}
