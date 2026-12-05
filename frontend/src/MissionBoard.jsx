import React, {useEffect, useState} from 'react';
import {ArrowUpRight, Check, Cpu, Globe2, MapPin, RadioTower, ShieldCheck, Sun} from 'lucide-react';
import Explorer from './Explorer';
import './mission.css';

const stages = [
  {id: 'site', title: 'Map & solar', icon: Globe2},
  {id: 'compute', title: 'Compute & grid', icon: Cpu},
  {id: 'verify', title: 'Verify & release', icon: ShieldCheck},
];
const number = (value, digits = 1) => Number.isFinite(value)
  ? value.toLocaleString('en-US', {maximumFractionDigits: digits})
  : '—';

function ComputeEvidence({event, navigate}) {
  const cases = event?.output.cases;
  if (!cases) return <div className="mission-await">
    <Cpu/><p>The Compute Agent compares schedules against rooftop generation, feeder limits, and job deadlines.</p>
    <button className="small-outline" onClick={() => navigate('computing')}>Open workload queue <ArrowUpRight size={14}/></button>
  </div>;
  return <div className="mission-compute">
    <div className="mission-cases">{cases.map(result => <article key={result.label}>
      <h3>{result.label}</h3>
      <div className="mission-case-metric">{number(result.gpu_hours, 0)} <span>/ {number(result.required_gpu_hours, 0)} GPU·h scheduled</span></div>
      <progress aria-label={result.label + ' workload scheduled'} max={Math.max(1, result.required_gpu_hours)} value={result.gpu_hours}/>
      <dl>
        <div><dt>Renewable GPU energy</dt><dd>{number(result.gpu_renewable_pct)}%</dd></div>
        <div><dt>Peak feeder import</dt><dd>{number(result.peak_import_kw)} kW</dd></div>
        <div><dt>Solar generation</dt><dd>{number(result.generation)} kWh</dd></div>
        <div><dt>Dispatches compared</dt><dd>{result.policies_compared}</dd></div>
      </dl>
      <p>{result.scheduling.replaceAll('-', ' ')} · {result.storage.replaceAll('-', ' ')}</p>
    </article>)}</div>
    <p className="mission-decision">{event.decision}</p>
    <button className="small-outline" onClick={() => navigate('computing')}>Open workload queue <ArrowUpRight size={14}/></button>
  </div>;
}

function Verification({run, events, report, navigate}) {
  const release = events.findLast(event => event.tool === 'promote_policy');
  const blocked = events.findLast(event => event.tool === 'evaluate_candidate' && event.status === 'failed');
  return <div className="mission-release">
    <ShieldCheck size={34}/>
    <h3>{release ? 'Policy released to the digital twin'
      : run.status === 'failed' ? 'Run stopped'
      : run.phase === 'verify' ? 'Verifying the candidate policy' : 'Awaiting policy verification'}</h3>
    {release && <p>{release.output.version}</p>}
    {report && <p>{report.passed_count} of {report.test_count} independent checks passed</p>}
    {blocked && <ul>{blocked.output.violations.map(issue => <li key={issue}>{issue}</li>)}</ul>}
    {(run.error || run.decision) && <p>{run.error || run.decision}</p>}
    {release && <button className="small-outline" onClick={() => navigate('arena')}>Inspect digital twin <ArrowUpRight size={14}/></button>}
  </div>;
}

export default function MissionBoard({state, runEvents, navigate, onSelect, onCity, mapIssue, mapBusy, children}) {
  const {run, property, network} = state;
  const active = run.status === 'running';
  const currentPhase = run.phase || 'site';
  const [follow, setFollow] = useState(true);
  const [selection, setSelection] = useState('site');
  const [presentation, setPresentation] = useState({runId: run.id, phase: currentPhase});
  const presentedPhase = presentation.runId === run.id ? presentation.phase : 'site';
  useEffect(() => {
    if (presentation.runId !== run.id) {
      setFollow(true);
      setPresentation({runId: run.id, phase: 'site'});
      return;
    }
    const index = stages.findIndex(item => item.id === presentedPhase);
    const target = stages.findIndex(item => item.id === currentPhase);
    if (target <= index) return;
    // Show intermediate results even when the server completes a phase between polls.
    const timer = setTimeout(() => setPresentation({runId: run.id, phase: stages[index + 1].id}),
      target - index > 1 || presentedPhase === 'compute' ? 650 : 0);
    return () => clearTimeout(timer);
  }, [currentPhase, presentation.runId, presentedPhase, run.id]);
  const visible = follow ? presentedPhase : selection;
  const stage = stages.find(item => item.id === visible) || stages[0];
  const compute = runEvents.find(event => event.tool === 'compare_compute_scenarios');
  const completed = run.status === 'completed';
  const test = runEvents.findLast(event => event.tool === 'pytest');
  const runReport = test && state.factory.tests.find(report => report.artifact === test.output.artifact);

  return <div className="mission-layout">
    <section className="mission-board" aria-label="Mission workspace">
      <nav className="mission-stages" aria-label="Mission views">
        {stages.map(({id, title, icon: Icon}, index) => {
          const past = Boolean(run.phase) && (completed || index < stages.findIndex(item => item.id === currentPhase));
          return <button key={id} aria-pressed={visible === id} className={past ? 'passed' : undefined}
            onClick={() => { setFollow(false); setSelection(id); }}>
            {past ? <Check size={17}/> : <Icon size={17}/>}<span>{title}</span>
          </button>;
        })}
      </nav>
      <div className="mission-site-strip">
        <div><MapPin size={16}/><strong>{run.site?.name && visible !== 'site' ? run.site.name : property.name}</strong></div>
        <button className="op-link" aria-pressed={follow} onClick={() => { setSelection(visible); setFollow(!follow); }}>
          {follow ? 'Following run' : 'Follow run'}
        </button>
      </div>
      <div className="mission-stage" aria-label={stage.title} key={visible}>
        {visible === 'site' && <Explorer property={property} onCity={onCity} onDetect={onSelect}
          issue={mapIssue} busy={active || mapBusy} focusRoof/>}
        {visible === 'compute' && <ComputeEvidence event={compute} navigate={navigate}/>}
        {visible === 'verify' && <Verification run={run} events={runEvents} report={runReport} navigate={navigate}/>}
      </div>
      <div className="mission-source">
        <span><Sun size={15}/>{(visible !== 'site' && run.site?.source) || property.source} solar resource</span>
        <span><RadioTower size={15}/>{number(network?.inputs.import_limit_kw)} kW modeled feeder</span>
        <span><Cpu size={15}/>{network?.inputs.gpu_slots ?? '—'} simulated GPU slots</span>
      </div>
    </section>
    {children}
  </div>;
}
