import React, {useState} from 'react';
import {
  ArrowDownLeft, ArrowRight, ArrowUpRight, Braces, Check, Circle, CircleAlert, Database,
  FileCode2, FileText, FlaskConical, GitBranch, LoaderCircle, Network, RadioTower,
  ShieldCheck, Terminal, Workflow, Wrench,
} from 'lucide-react';
import './live-factory.css';

const workers = [
  ['orchestrator', 'Orchestrator', Workflow, 'change-request', 'Open a work order when the feeder export limit changes.'],
  ['specification', 'Specification', FileText, 'specification', 'Translate the work order into an hourly export constraint.'],
  ['architecture', 'Architecture', GitBranch, 'architecture', 'Trace which dispatch rule and energy consumers depend on this change.'],
  ['engineering', 'Engineering', Braces, 'candidate', 'Stage the legacy configuration for an independent regression check.'],
  ['testing', 'Testing', FlaskConical, 'failed-test', 'Execute the feeder tests against the staged policy.'],
  ['repair', 'Repair', Wrench, 'correction', 'Change the single policy field identified by the regression.'],
  ['validation', 'Validation', ShieldCheck, 'validation', 'Run pytest and replay the full dispatch day in parallel.'],
  ['deployment', 'Deployment', RadioTower, 'deployment', 'Release the validated version to the Energy Fabric simulation.'],
];
const factoryIds = new Set([...workers.map(w=>w[0]), 'retest', 'twin-check']);
const pending = {
  awaiting_weather: 'The clear-weather schedule is active. Apply cloud cover to recalculate dispatch before changing the feeder.',
  forecasting: 'Energy Fabric is recalculating dispatch under cloud cover.',
  awaiting_feeder: 'The cloudy schedule is ready. Apply the 7 kW export limit to start the factory.',
};
const names = {
  optimization:'Cloudy dispatch', 'change-request':'Work order', specification:'Feeder specification',
  architecture:'Dependency trace', candidate:'Staged policy', 'failed-test':'Regression result',
  correction:'Policy diff', retest:'Pytest report', 'twin-check':'Dispatch replay',
  validation:'Release gate', deployment:'Deployment record',
};
const format = n => Number.isFinite(n) ? n.toLocaleString('en-US', {maximumFractionDigits:2}) : '—';
const stateLabel = {completed:'Finished', running:'Running', failed:'Rejected', waiting:'Waiting'};
const agentName = w => w[0]==='orchestrator' ? w[1] : w[1]+' Agent';
const elapsed = ms => ms < 1000 ? ms+' ms' : (ms/1000).toFixed(1)+' s';

function StateIcon({status, size=13}) {
  if(status==='running')return <LoaderCircle size={size} className="lf-spin"/>;
  if(status==='failed')return <CircleAlert size={size}/>;
  if(status==='completed')return <Check size={size}/>;
  return <Circle size={size}/>;
}

function Meter({meter, limit}) {
  if(!meter)return null;
  return <div className="lf-meter">
    <div><small>Available solar</small><b>{format(meter.solar)} kWh</b></div>
    <div><small>Household</small><b>{format(meter.household)} kWh</b></div>
    <div><small>Battery charge</small><b>{format(meter.charging)} kWh</b></div>
    <div data-tone={meter.balanced?'success':'error'}><small>Grid export</small><b>{format(meter.export)} kWh</b></div>
    <p>Hourly test fixture · {format(meter.allocated)} of {format(meter.solar)} kWh allocated · {format(limit)} kW export limit</p>
  </div>;
}

function TestReport({report}){
  if(!report)return null;
  return <div className="lf-report">
    <b data-tone={report.passed?'success':'error'}><StateIcon status={report.passed?'completed':'failed'}/>
      {report.passed ? `${report.passed_count} / ${report.test_count} tests passed` : 'Candidate blocked by pytest'}</b>
    <code>exit {report.exit_code} · {elapsed(report.duration_ms)} · {report.version}</code>
    {report.failures?.map(f=><div className="lf-failure" key={f.test}><code>{f.test}</code><p>{f.issue}</p></div>)}
  </div>;
}

function Evidence({file, value, all}){
  if(!value)return <p className="lf-quiet">The worker will publish its output here.</p>;
  switch(file){
    case 'change-request':
      return <div className="lf-text"><h4>Amend feeder export allocation</h4><p>Preserved inputs · {value.unaffected.join(', ')}</p></div>;
    case 'specification':
      return <div className="lf-text"><h4>{value.id} <span>{format(value.previous_export_limit_kw)} → {format(value.export_limit_kw)} kW</span></h4><p>{value.requirement}</p></div>;
    case 'architecture':
      return <div className="lf-text"><code>{value.affected}</code><p>{value.dependency}</p></div>;
    case 'candidate': case 'deployment':
      return <div className="lf-text"><h4><FileCode2 size={16}/>{value.version}<span>{file==='deployment'?'Active in Energy Fabric':'Staged for testing'}</span></h4>
        <Meter meter={value.meter} limit={value.export_limit_kw??all.specification?.export_limit_kw}/></div>;
    case 'failed-test': case 'retest':
      return <TestReport report={value}/>;
    case 'correction':
      return <pre className="lf-diff" aria-label="Applied policy diff">{value.diff.split('\n').map((line,i)=>
        <span key={i} data-tone={line.startsWith('---')||line.startsWith('+++')?'muted':line.startsWith('+')?'success':line.startsWith('-')?'error':undefined}>{line+'\n'}</span>)}</pre>;
    case 'twin-check':
      return <div className="lf-text"><h4>{value.hours} dispatch hours <span data-tone={value.feasible?'success':'error'}>{value.feasible?'Feasible':'Rejected'}</span></h4>
        <p>Peak export {format(value.peak_export_kw)} / {format(value.export_limit_kw)} kW · {format(value.gpu_hours)} / {format(value.required_gpu_hours)} GPU-hours</p>
        {value.violations?.map(v=><p key={v} data-tone="error">{v}</p>)}</div>;
    case 'validation':
      return <><TestReport report={value.pytest}/>{all['twin-check']&&<div className="lf-validation-replay"><Evidence file="twin-check" value={all['twin-check']} all={all}/></div>}</>;
    case 'optimization':
      return <div className="lf-text"><h4>Cloud-front dispatch</h4><p>{value.scheduler}</p></div>;
    default:
      return null;
  }
}

function Branches({latest, selectedFile, inspect}){
  return <div className="lf-branches" aria-label="Parallel validation tools"><GitBranch size={14}/>
    {['retest','twin-check'].map((id)=><button key={id} disabled={!latest[id]?.produces} type="button"
      aria-pressed={selectedFile===id} data-state={latest[id]?.status} onClick={()=>inspect(id)}>
      <StateIcon status={latest[id]?.status}/>{id==='retest'?'Pytest':'Twin replay'}</button>)}
  </div>;
}

export default function LiveFactory({mission}){
  const [inspection,setInspection]=useState(null);
  const events=(mission?.events||[]).filter(e=>factoryIds.has(e.node));
  const latest=Object.fromEntries(events.map(e=>[e.node,e]));
  const last=events.at(-1);
  const terminal=mission?.status==='failed';
  const all=mission?.artifacts||{};
  const released=Boolean(all.deployment);
  const focus=inspection?.run===mission?.id ? inspection : null;
  const latestNode=last?.node==='retest'||last?.node==='twin-check'?'validation':last?.node;
  const worker=workers.find(w=>w[0]===(focus?.node??latestNode))??workers[0];
  const [node, title, Icon, output, purpose]=worker;
  const item=latest[node];
  const file=focus?.file??output;
  const choose=(n,f=null)=>setInspection({run:mission?.id,node:n,file:f});
  const value=all[file];
  const status=released?'Released':terminal?'Stopped':last?'Executing':'Standby';
  const available=Object.keys(names).filter(id=>all[id]);
  const selectFile=(id)=>choose((workers.find(w=>w[3]===id)?.[0])??(id==='optimization'?'orchestrator':'validation'),id);
  return <section className="live-factory" aria-label="Software factory">
    <header className="lf-header">
      <div className="lf-title"><span className="lf-mark"><Workflow size={25}/></span>
        <div><h2>Software factory</h2><p>Python workers · versioned policy deployment</p></div>
      </div>
      <div className="lf-run"><span data-tone={released?'success':terminal?'error':last?'active':'muted'}><i/>{status}</span>
        {mission?.id&&<code title={mission.id}>run / {mission.id.slice(0,8)}</code>}</div>
    </header>
    <div className="lf-track" role="group" aria-label="Factory workers in dependency order">
      {workers.map(w=>{
        const [id,label,Glyph]=w, state=latest[id]?.status??'waiting';
        return <button type="button" key={id} data-state={state} aria-pressed={node===id} aria-label={'Inspect '+agentName(w)}
          title={label+' · '+stateLabel[state]} onClick={()=>choose(id)}>
          <span className="lf-port"><Glyph size={17}/></span><strong>{label}</strong>
          <small><i/>{stateLabel[state]}</small>
        </button>;
      })}
    </div>
    {!last&&!focus?<div className="lf-idle"><Network size={17}/><span>{terminal?mission.error:
      pending[mission?.status]??'An amended feeder rule triggers a policy test, a targeted repair, and a verified release into the digital twin.'}</span></div>:
      <div className="lf-inspector">
        <div className="lf-worker">
          <span className="lf-tag"><Terminal size={13}/>Worker trace</span>
          <h3><Icon size={18}/>{title}</h3>
          <p>{item?.task??purpose}</p>
          {item&&<code className="lf-time">T + {elapsed(item.elapsed_ms)}<span>event {item.id}</span></code>}
          {item?.requires?.length>0&&<div className="lf-inputs"><ArrowDownLeft size={13}/><span>Reads</span>
            {item.requires.map(k=><button key={k} disabled={!all[k]} type="button" onClick={()=>selectFile(k)}>{names[k]??k}</button>)}</div>}
          {node==='validation'&&<Branches latest={latest} selectedFile={file} inspect={selectFile}/>}
          {focus&&last&&<button className="lf-follow" type="button" onClick={()=>setInspection(null)}>{released?'Show release':'Follow execution'}<ArrowRight size={12}/></button>}
        </div>
        <div className="lf-artifact">
          <div className="lf-artifact-head"><span className="lf-tag"><Database size={13}/>Shared artifacts</span>
            {available.length>0&&value?<label><select aria-label="Shared artifact" value={file} onChange={e=>selectFile(e.target.value)}>
              {available.map(id=><option value={id} key={id}>{names[id]}</option>)}</select><ArrowUpRight size={12}/></label>:<code>{names[file]}</code>}</div>
          <Evidence file={file} value={value} all={all}/>
        </div>
      </div>}
    {events.length>0&&<details className="lf-log"><summary><Terminal size={13}/>Execution log <span>{events.length} events</span></summary>
      <ol>{events.map(e=><li key={e.id} data-state={e.status}><time>+{elapsed(e.elapsed_ms)}</time>
        <StateIcon status={e.status}/><b>{e.agent}</b><span>{e.task}</span>{e.produces&&<button onClick={()=>selectFile(e.produces)}>{e.produces}</button>}</li>)}</ol>
    </details>}
  </section>;
}
