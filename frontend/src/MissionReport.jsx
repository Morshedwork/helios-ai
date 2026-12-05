import React,{useEffect,useId,useRef,useState} from 'react';
import {ArrowLeft,ArrowUpRight,Check,CircleAlert,Download,MapPin,SlidersHorizontal} from 'lucide-react';
import {workspaceFetch} from './workspace-api';
import './mission-report.css';

const finite=Number.isFinite;
const yenFormatter=new Intl.NumberFormat('en-US',{style:'currency',currency:'JPY',maximumFractionDigits:0});
const yen=v=>finite(v)?yenFormatter.format(v):'—';
const num=(v,d=1)=>finite(v)?v.toLocaleString('en-US',{maximumFractionDigits:d}):'—';
const quantity=(v,unit,d=1)=>finite(v)?num(v,d)+' '+unit:'—';
const pct=(v,d=1)=>finite(v)?num(v,d)+'%':'—';
const proportion=v=>finite(v)?pct(v*100,2):'—';
const when=v=>{const date=new Date(v);return v&&Number.isFinite(date.getTime())?date.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'—';};
const text=v=>typeof v==='string'&&v.trim()?v:null;
const data=v=>v?.output??v??null;
const toolsForVerification=new Set(['write_policy_candidate','pytest','inspect_failure_report','apply_validated_policy_template','evaluate_candidate','promote_policy']);
const validLink=url=>typeof url==='string'&&/^https?:\/\//i.test(url);
const editorFields=[
  {key:'capex_jpy_per_kw',label:'Installation cost',unit:'JPY / kWp',min:.01},
  {key:'grid_jpy_per_kwh',label:'Avoided grid price',unit:'JPY / kWh',min:0},
  {key:'self_consumption_fraction',label:'Self-consumption share',unit:'%',min:0,max:100,rate:true},
  {key:'export_after_year_10_jpy_per_kwh',label:'Export rate after year 10',unit:'JPY / kWh',min:0},
  {key:'discount_rate',label:'Discount rate',unit:'%',min:0,max:100,rate:true},
];

function Readings({rows}) {
  return <dl className="mr-readings">{rows.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
function SourceLinks({sources}) {
  if(!Array.isArray(sources)||!sources.length)return null;
  return <ul className="mr-sources" aria-label="Financial assumption sources">{sources.map((source,i)=><li key={i}>
    {text(source.applies_to)&&<span>{source.applies_to} </span>}
    {validLink(source.url)?<a href={source.url} target="_blank" rel="noreferrer">{source.name||'Source document'} <ArrowUpRight size={12}/></a>:text(source.name)}
  </li>)}</ul>;
}

function forecastSeries(cashflows) {
  const rows=(Array.isArray(cashflows)?cashflows:[]).filter(r=>Number.isInteger(r.year)&&finite(r.cumulative_cashflow_jpy)).sort((a,b)=>a.year-b.year);
  let discounted=0,complete=rows[0]?.year===0;
  return rows.map((r,i)=>{
    complete=complete&&(!i||r.year===rows[i-1].year+1)&&finite(r.discounted_cashflow_jpy);
    if(complete)discounted+=r.discounted_cashflow_jpy;
    return {...r,discounted_cumulative_jpy:complete?discounted:null};
  });
}
function CashflowChart({series}) {
  const [picked,setPicked]=useState(null),title=useId(),description=useId();
  if(series.length<2)return <p className="mr-note">Annual cash-flow entries are unavailable for this run.</p>;
  const index=Math.min(picked??(series.length-1),series.length-1),row=series[index];
  const width=560,height=210,start=66,end=width-15,top=13,bottom=height-28;
  const income=series.flatMap(s=>[s.cumulative_cashflow_jpy,s.discounted_cumulative_jpy]).filter(finite);
  let minimum=Math.min(0,...income),maximum=Math.max(0,...income);
  if(maximum===minimum){minimum-=1;maximum+=1;}
  const pad=(maximum-minimum)*.08;maximum+=pad;minimum-=pad;
  const x=year=>start+(year-series[0].year)/(series.at(-1).year-series[0].year||1)*(end-start);
  const y=value=>bottom-(value-minimum)/(maximum-minimum)*(bottom-top);
  const path=field=>series.filter(s=>finite(s[field])).map((s,i)=>(i?'L':'M')+x(s.year).toFixed(1)+' '+y(s[field]).toFixed(1)).join(' ');
  const axis=v=>Math.abs(v)>=1e6?'¥'+num(v/1e6,1)+'m':Math.abs(v)>=1000?'¥'+num(v/1000,0)+'k':yen(v);
  const tickYear=series.filter((s,i)=>i===0||i===series.length-1||s.year%5===0);
  const yTicks=[Math.min(0,...income),0,Math.max(0,...income)].filter((n,i,a)=>a.indexOf(n)===i);
  return <div className="mr-chart">
    <div className="mr-chart-top"><h3>Project cash flow</h3><span>JPY · cumulative</span></div>
    <svg viewBox={'0 0 '+width+' '+height} role="img" aria-labelledby={title+' '+description}>
      <title id={title}>Cumulative project cash flow and discounted value</title><desc id={description}>Year {series[0].year} through year {series.at(-1).year}. The series begins with installation spending. The annual table provides each value.</desc>
      {yTicks.map(t=><g key={t}><line x1={start} x2={end} y1={y(t)} y2={y(t)} className={t===0?'mr-chart-zero':'mr-chart-rule'}/><text x={start-7} y={y(t)+4} textAnchor="end">{axis(t)}</text></g>)}
      {tickYear.map(t=><text key={t.year} x={x(t.year)} y={height-8} textAnchor="middle">{t.year===0?'Year 0':t.year}</text>)}
      <path className="mr-curve mr-cash" d={path('cumulative_cashflow_jpy')}/>
      <path className="mr-curve mr-discount" d={path('discounted_cumulative_jpy')}/>
      <line className="mr-year-line" x1={x(row.year)} x2={x(row.year)} y1={top} y2={bottom}/>
      <circle className="mr-year-dot" cx={x(row.year)} cy={y(row.cumulative_cashflow_jpy)} r="4"/>
    </svg>
    <div className="mr-chart-key"><span>Cash flow</span><span>Discounted value</span></div>
    <label className="mr-year-control"><span>Inspect year {row.year}</span><input aria-label="Inspect projection year" type="range" min="0" max={series.length-1} value={index} onChange={e=>setPicked(Number(e.target.value))}/><output>{yen(row.cumulative_cashflow_jpy)}</output></label>
  </div>;
}

function CashflowTable({series}) {
  if(!series.length)return null;
  return <details className="mr-disclosure mr-annual"><summary>Annual cash-flow table <span>{series[0].year}–{series.at(-1).year} years</span></summary>
    <div className="mr-table-scroll" tabIndex={0} role="region" aria-label="Annual cash flow in Japanese yen"><table>
      <thead><tr>{['Year','Generation (kWh)','Unmonetized (kWh)','Avoided purchases','Export income','Maintenance','Net cash flow','Cumulative','Discounted net'].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead>
      <tbody>{series.map(r=><tr key={r.year}><th scope="row">{r.year===0?'0 · install':r.year}</th>
        <td>{num(r.generation_kwh,0)}</td><td>{num(r.unmonetized_kwh,0)}</td><td>{yen(r.avoided_grid_jpy)}</td><td>{yen(r.export_revenue_jpy)}</td><td>{yen(r.maintenance_jpy)}</td><td>{yen(r.net_cashflow_jpy)}</td><td>{yen(r.cumulative_cashflow_jpy)}</td><td>{yen(r.discounted_cashflow_jpy)}</td>
      </tr>)}</tbody></table></div>
  </details>;
}

function financialInputs(assumptions={}) {
  return Object.fromEntries(editorFields.map(f=>[f.key,finite(assumptions[f.key])?String(Number((assumptions[f.key]*(f.rate?100:1)).toFixed(6))):'']));
}
function Assumptions({investment,baseline,runId,onScenario,onReset,custom}) {
  const {assumptions:a={},basis={}}=investment;
  const [draft,setDraft]=useState(()=>financialInputs(a)),[busy,setBusy]=useState(false),[issue,setIssue]=useState('');
  const pending=useRef(null);
  useEffect(()=>{setDraft(financialInputs(a));setIssue('');},[investment]);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function recalculate(e){
    e.preventDefault();
    if(busy||!runId)return;
    const values={},saved=financialInputs(baseline.assumptions),shown=financialInputs(a);
    for(const f of editorFields){
      const n=Number(draft[f.key]);
      if(String(draft[f.key]).trim()===''||!finite(n)||n<f.min||(f.max!=null&&n>f.max)){setIssue('Enter a valid '+f.label.toLowerCase()+'.');return;}
      if(n!==Number(saved[f.key])){
        // Reuse the full-precision prior override when its displayed value is untouched.
        const existing=investment.overridden_fields?.includes(f.key)&&n===Number(shown[f.key]);
        values[f.key]=existing?a[f.key]:f.rate?n/100:n;
      }
    }
    if(!Object.keys(values).length){setIssue('');onReset();return;}
    const controller=new AbortController();pending.current?.abort();pending.current=controller;setIssue('');setBusy(true);
    try{
      const res=await workspaceFetch('/api/agents/runs/'+encodeURIComponent(runId)+'/report/scenario',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values),signal:controller.signal});
      const next=await res.json();
      if(!res.ok||!next.investment?.available||next.run?.id!==runId)throw Error(text(next.detail)||text(next.investment?.reason)||'Unable to calculate this investment case.');
      if(!controller.signal.aborted)onScenario(next.investment);
    }catch(error){if(!controller.signal.aborted)setIssue(error.message||'The calculation did not finish.');}
    finally{if(!controller.signal.aborted)setBusy(false);}
  }
  const assumptionRows=[
    ['Installation',yen(a.capex_jpy_per_kw)+' / kWp'],['Annual maintenance',yen(a.maintenance_jpy_per_kw_year)+' / kWp'],
    ['Annual specific yield',quantity(a.annual_specific_yield_kwh_per_kw,'kWh / kWp')],['Self-consumption share',proportion(a.self_consumption_fraction)],
    ['Exportable surplus share',proportion(a.exportable_surplus_fraction)],['Avoided grid purchase',quantity(a.grid_jpy_per_kwh,'JPY / kWh',2)],['Export, years 1–4',quantity(a.export_years_1_4_jpy_per_kwh,'JPY / kWh',2)],
    ['Export, years 5–10',quantity(a.export_years_5_10_jpy_per_kwh,'JPY / kWh',2)],['Export after year 10',quantity(a.export_after_year_10_jpy_per_kwh,'JPY / kWh',2)],
    ['Yearly degradation',proportion(a.degradation_fraction)],['Discount rate',proportion(a.discount_rate)],
  ];
  return <>
    <details className="mr-disclosure mr-assumptions"><summary>Assumptions and sources</summary>
      <Readings rows={assumptionRows}/>
      {[basis.ownership,basis.generation,basis.self_consumption,basis.export,basis.tariff,basis.valuation,basis.exclusions].filter(text).map((v,i)=><p key={i}>{v}</p>)}
      <SourceLinks sources={investment.sources}/>
    </details>
    {runId&&<details className="mr-disclosure mr-editor"><summary><SlidersHorizontal size={15}/> Adjust investment assumptions</summary>
      <form onSubmit={recalculate}><div className="mr-fields">{editorFields.map(f=><label key={f.key}>
        <span>{f.label} <small>{f.unit}</small></span><input type="number" step="any" required min={f.min} max={f.max} value={draft[f.key]??''} onChange={e=>setDraft({...draft,[f.key]:e.target.value})}/>
      </label>)}</div><div className="mr-editor-actions"><button type="submit" disabled={busy}>{busy?'Calculating…':'Calculate scenario'}</button>
        {custom&&<button type="button" className="mr-secondary" disabled={busy} onClick={onReset}>Restore saved assumptions</button>}</div>
      {issue&&<p role="alert" className="mr-error">{issue}</p>}</form>
    </details>}
  </>;
}

function Investment({original,runId}) {
  const [custom,setCustom]=useState(null),investment=custom||original;
  if(!investment?.available||investment.currency!=='JPY')return <section className="mr-section"><h2>Investment return</h2>
    <p>{text(investment?.reason)||'This mission has no supported JPY investment projection.'}</p></section>;
  const first=investment.year_one||{},series=forecastSeries(investment.cashflows),years=investment.horizon_years||20;
  const payback=finite(investment.simple_payback_years)?quantity(investment.simple_payback_years,'years',1):'Unrecovered';
  const outcomes=[
    [years+'-year project ROI',pct(investment.roi_pct),'Net project profit as a share of installation cost.'],
    ['Net present value',yen(investment.npv_jpy),'At a '+proportion(investment.assumptions?.discount_rate)+' discount rate.'],
    ['Simple payback',payback,finite(investment.simple_payback_years)?'Time to recover the upfront investment.':'Cash flows do not recover installation costs in this projection.'],
  ];
  return <section className="mr-section mr-investment" aria-labelledby="mr-investment-title">
    <div className="mr-section-heading"><div><p className="mr-eyebrow">{custom?'Adjusted scenario':'Saved investment case'} · JPY</p><h2 id="mr-investment-title">Investment return</h2></div>
      <div className="mr-capex"><span>Installed cost</span><strong>{yen(investment.capex_jpy)}</strong></div></div>
    <div className="mr-outcomes">{outcomes.map(([k,v,n])=><div key={k}><span>{k}</span><strong>{v}</strong><small>{n}</small></div>)}</div>
    <div className="mr-investment-grid"><CashflowChart series={series}/><div className="mr-year-one"><h3>Year-one operating estimate</h3>
      <Readings rows={[['Generated electricity',quantity(first.generation_kwh,'kWh',0)],['Used on site',quantity(first.self_consumed_kwh,'kWh',0)],['Exported to grid',quantity(first.exported_kwh,'kWh',0)],
        ...(first.unmonetized_kwh>0?[['Unmonetized energy',quantity(first.unmonetized_kwh,'kWh',0)]]:[]),['Avoided grid purchases',yen(first.avoided_grid_jpy)],['Export revenue',yen(first.export_revenue_jpy)],['Maintenance expense',yen(first.maintenance_jpy)]]}/>
      <div className="mr-net"><span>Net cash flow</span><strong>{yen(first.net_cashflow_jpy)}</strong></div></div></div>
    <p className="mr-projection-note">This project estimate values electricity used on site at the avoided purchase price and electricity exported at the applicable export rate. Year zero includes installation spending.</p>
    <CashflowTable series={series}/>
    <Assumptions investment={investment} baseline={original} runId={runId} custom={Boolean(custom)} onScenario={setCustom} onReset={()=>setCustom(null)}/>
  </section>;
}

function RooftopFindings({report}) {
  const {site={},solar={},dispatch={}}=report;
  const roof=data(solar.blender),cases=data(dispatch.physical),audit=data(dispatch.audit),fit=site.roof_fit;
  const geometry=text(site.geometry_basis)||text(site.geometry_source)||text(roof?.geometry_source);
  return <section className="mr-section" aria-labelledby="mr-solar-title">
    <div className="mr-section-heading"><div><p className="mr-eyebrow">Site evidence</p><h2 id="mr-solar-title">Rooftop and energy dispatch</h2></div>
      {solar.measurement_date&&<span className="mr-date">Study day <b>{solar.measurement_date}</b></span>}</div>
    <div className="mr-operations-grid"><div><h3>Resource and proposed installation</h3>
      <Readings rows={[
        ['Mapped footprint',quantity(site.footprint_area_m2,'m²')],['Proposed modules',num(solar.panel_count??site.panel_count,0)],
        ['Proposed DC capacity',quantity(solar.capacity_kw??site.capacity_kw,'kWp',2)],['Annual generation estimate',quantity(solar.annual_estimate_kwh,'kWh',0)],
        ...(fit?[['Fitted roof planes',num(fit.facet_count,0)],['Survey roof returns',num(fit.roof_returns,0)]]:[])]}/>
      {geometry&&<p className="mr-note">{geometry}</p>}
      {text(solar.annual_source)&&<p className="mr-note">{solar.annual_source}</p>}
      {validLink(solar.source_url)&&<a className="mr-link" href={solar.source_url} target="_blank" rel="noreferrer">{text(solar.source_name)||'Solar resource source'} <ArrowUpRight size={12}/></a>}
    </div><div><h3>Study-day shade model</h3>
      {roof?<><Readings rows={[
        ['Regional profile',quantity(roof.regional_kwh,'kWh',2)],['Modeled rooftop output',quantity(roof.modeled_kwh,'kWh',2)],
        ['Modeled loss to shade',quantity(roof.shade_loss_kwh,'kWh',2)],['Share lost to shade',pct(roof.shade_loss_pct)],
        ...(finite(roof.obstruction_count)?[['Modeled obstructions',num(roof.obstruction_count,0)]]:[])]}/>
        <p className="mr-note">Blender rooftop simulation{dispatch.physics_event_id!=null?' · Event #'+dispatch.physics_event_id:''}. Generation is estimated for the study day.</p></>:
        <p className="mr-note">This run has no verified Blender shade result. {finite(solar.site_daily_estimate_kwh)?'The saved site estimate is '+quantity(solar.site_daily_estimate_kwh,'kWh',2)+'.':''}</p>}
    </div></div>
    {cases?.regional&&cases?.modeled&&<><h3 className="mr-subhead">Simulated rooftop dispatch</h3>
      <div className="mr-table-scroll" tabIndex={0} role="region" aria-label="Study-day dispatch comparison"><table>
        <thead><tr><th scope="col">24-hour profile</th><th scope="col">Generation</th><th scope="col">Used directly</th><th scope="col">Grid import</th><th scope="col">Grid export</th><th scope="col">Curtailed</th></tr></thead>
        <tbody>{[['Regional resource',cases.regional],['Modeled rooftop',cases.modeled]].map(([name,c])=><tr key={name}><th scope="row">{name}</th>{['generation','direct','grid_import','grid_export','curtailed'].map(k=><td key={k}>{quantity(c[k],'kWh',2)}</td>)}</tr>)}</tbody>
      </table></div>
      {typeof audit?.passed==='boolean'&&<p className="mr-note">{audit.passed?'The independent dispatch audit passed.':'The independent dispatch audit reported a failure.'}{dispatch.audit_event_id!=null?' Event #'+dispatch.audit_event_id+'.':''}</p>}
    </>}
  </section>;
}

function ComputeFindings({compute={}}) {
  const schedule=data(compute.schedule)||{},grid=data(compute.grid)||{},record=data(compute.scenarios);
  const cases=Array.isArray(record)?record:Array.isArray(record?.cases)?record.cases:[];
  if(!cases.length&&!finite(schedule.completed_gpu_hours)&&!finite(grid.peak_import_kw))return null;
  return <section className="mr-section" aria-labelledby="mr-compute-title">
    <div className="mr-section-heading"><div><p className="mr-eyebrow">Simulated neighborhood</p><h2 id="mr-compute-title">Computing and grid capacity</h2></div></div>
    <div className="mr-schedule-metrics">
      <div><span>Scheduled GPU work</span><b>{quantity(schedule.completed_gpu_hours,'GPU·h')}</b></div>
      <div><span>Renewable compute share</span><b>{pct(schedule.renewable_compute_pct)}</b></div>
      <div><span>Peak grid import</span><b>{quantity(grid.peak_import_kw,'kW')}</b></div>
    </div>
    {cases.length>0&&<div className="mr-table-scroll" tabIndex={0} role="region" aria-label="Simulated compute scenarios"><table>
      <thead><tr>{['Dispatch scenario','Roof yield','GPU work','Renewable share','Peak import','Constraints'].map(k=><th key={k} scope="col">{k}</th>)}</tr></thead>
      <tbody>{cases.map((c,i)=><tr key={i}><th scope="row">{c.label||'Scenario '+(i+1)}</th>
        <td>{quantity(c.selected_roof_kwh,'kWh',2)}</td><td>{quantity(c.gpu_hours,'GPU·h',1)}</td><td>{pct(c.gpu_renewable_pct)}</td>
        <td>{quantity(c.peak_import_kw,'kW',2)}</td><td>{typeof c.feasible==='boolean'?(c.feasible?'Met':'Shortfall'):'—'}</td></tr>)}</tbody>
    </table></div>}
    <p className="mr-note">Compute and feeder figures describe the neighborhood dispatch simulation. The owner’s cash-flow projection includes household electricity savings and export income.</p>
  </section>;
}


function Verification({report}) {
  const run=report.run||{},events=(report.events||[]).filter(e=>e.run_id===run.id);
  const checks=events.filter(e=>toolsForVerification.has(e.tool));
  const fails=checks.filter(e=>e.tool==='pytest'&&e.status==='failed');
  const repairs=checks.filter(e=>e.tool==='apply_validated_policy_template'&&e.status==='completed');
  const passed=checks.filter(e=>e.tool==='pytest'&&e.output?.exit_code===0).at(-1);
  const deployed=text(report.verification?.deployed_version);
  function eventDetails(e){
    if(e.tool==='pytest'){
      const tests=e.output||{},failures=Array.isArray(tests.failures)?tests.failures:[];
      return <>{finite(tests.passed_count)&&finite(tests.test_count)&&<p>{tests.passed_count} of {tests.test_count} checks passed.</p>}
        {failures.slice(0,3).map((f,i)=><p key={i}><code>{typeof f==='string'?f:text(f.test)||text(f.name)||'Failed check'}</code>{finite(f.expected)&&finite(f.actual)?' · Expected '+f.expected+', observed '+f.actual+'.':''}</p>)}</>;
    }
    if(e.tool==='apply_validated_policy_template')return <><p>{e.decision}</p>{e.output?.version&&<small>Repaired candidate <code>{e.output.version}</code></small>}</>;
    return e.decision?<p>{e.decision}</p>:null;
  }
  return <section className="mr-section mr-qa-section" aria-labelledby="mr-qa-title">
    <div className="mr-section-heading"><div><p className="mr-eyebrow">Agent receipts</p><h2 id="mr-qa-title">Policy verification and release</h2></div>
      {deployed&&<span className="mr-date">Deployed candidate <b>{deployed}</b></span>}</div>
    {run.demonstrate_repair&&<p className="mr-note">This mission staged a battery-charging error in a candidate policy to exercise the repair workflow.</p>}
    <p className="mr-qa-summary">{repairs.length>0&&fails.length>0?
      'The first failed checks blocked release. The repair agent revised the candidate'+(passed&&passed.id>repairs.at(-1).id?', then independent tests passed.':'.'):
      passed?'Independent policy checks passed for this run.':run.error||run.decision||'Review the recorded operations below.'}</p>
    {checks.length>0?<ol className="mr-ledger">{checks.map(e=><li key={e.id} data-error={e.status==='failed'}>
      <div className="mr-ledger-id">#{e.id}<small>{e.status==='failed'?'Failed':e.status==='completed'?'Recorded':e.status}</small></div>
      <div><span>{e.agent}</span><h3>{e.task}</h3>{eventDetails(e)}</div><code className="mr-tool">{e.tool}</code>
    </li>)}</ol>:<p className="mr-note">No policy test or release receipt is present in the saved event record.</p>}
    {events.length>0&&<details className="mr-disclosure mr-event-list"><summary>Full agent event ledger <span>{events.length} receipts</span></summary>
      <div className="mr-table-scroll" tabIndex={0} role="region" aria-label="All agent receipts for this run"><table><thead><tr><th scope="col">Event</th><th scope="col">Agent</th><th scope="col">Recorded task</th><th scope="col">Status</th></tr></thead>
        <tbody>{events.map(e=><tr key={e.id}><th scope="row">#{e.id}</th><td>{e.agent}</td><td>{e.task}</td><td>{e.status}</td></tr>)}</tbody></table></div>
    </details>}
  </section>;
}

export default function MissionReport({report,onBack}) {
  const root=useRef(null);
  useEffect(()=>{
    if(!report)return;
    let changed=[];
    const before=()=>{changed=[...root.current.querySelectorAll('.mr-annual:not([open]),.mr-assumptions:not([open]),.mr-event-list:not([open])')];for(const el of changed)el.open=true;};
    const after=()=>{for(const el of changed)el.open=false;changed=[];};
    window.addEventListener('beforeprint',before);window.addEventListener('afterprint',after);
    return ()=>{window.removeEventListener('beforeprint',before);window.removeEventListener('afterprint',after);};
  },[report]);
  if(!report)return null;
  const run=report.run||{},site=report.site||run.site||{},done=run.status==='completed';
  const place=[...new Set([site.neighborhood,site.city,site.country].filter(text))].join(', ');
  const coordinates=Array.isArray(site.coordinates)&&site.coordinates.length>=2&&site.coordinates.slice(0,2).every(finite)?site.coordinates.slice(0,2).map(v=>v.toFixed(5)).join(', '):null;
  return <main className="mission-report" ref={root} aria-label="Mission report" data-run={run.id} data-site={site.id}>
    <div className="mr-toolbar"><button className="mr-back" type="button" onClick={onBack}><ArrowLeft size={15}/> Agent Factory</button>
      <a className="mr-back" href={'#factory?house='+encodeURIComponent(run.id)}>Explore house to grid</a>
      <a className="mr-back" href={'#factory?replay='+encodeURIComponent(run.id)}>Watch agent workflow</a>
      <button type="button" className="mr-print" onClick={()=>window.print()}><Download size={14}/> Print report</button></div>
    <article className="mr-sheet">
      <header className="mr-hero"><div className="mr-masthead"><span>Mission report</span><span className="mr-run-outcome" data-success={done}>{done?<Check size={14}/>:<CircleAlert size={14}/>} {done?'Mission complete':run.status==='failed'?'Mission stopped':'Recorded mission'}</span></div>
        <h1>{site.name||'Rooftop analysis'}</h1>
        <div className="mr-location">{place&&<span><MapPin size={14}/>{place}</span>}{coordinates&&<span>{coordinates}</span>}</div>
        {(run.objective||run.error||run.decision)&&<p className="mr-objective">{run.error||run.decision||run.objective}</p>}
        <div className="mr-run-id"><span>Finished <b>{when(run.finished_at)}</b></span>{run.id&&<span>Run <code>{run.id}</code></span>}</div>
      </header>
      <Investment key={run.id} original={report.investment} runId={run.id}/>
      <RooftopFindings report={report}/><ComputeFindings compute={report.compute}/><Verification report={report}/>
    </article>
  </main>;
}

