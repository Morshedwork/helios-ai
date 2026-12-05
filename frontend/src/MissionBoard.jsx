import React, {useEffect, useState} from 'react';
import {ArrowUpRight, Check, Cpu, Globe2, MapPin, RadioTower, ShieldCheck, Sun, TriangleAlert} from 'lucide-react';
import Explorer from './Explorer';
import './mission.css';

const stages = [
  {id: 'site', title: 'Map & solar', icon: Globe2, active: 'Assessing the selected rooftop'},
  {id: 'compute', title: 'Compute & grid', icon: Cpu, active: 'Comparing schedules and grid limits'},
  {id: 'verify', title: 'Verify & release', icon: ShieldCheck, active: 'Verifying the candidate policy'},
];
const siteTools = new Set(['write_requirements', 'regional_resource_assessment', 'blender_rooftop_physics',
  'simulate_rooftop_physics_dispatch', 'audit_rooftop_physics_dispatch']);
const verificationTools = new Set(['pytest', 'inspect_failure_report', 'apply_validated_policy_template',
  'evaluate_candidate', 'promote_policy']);
const stageDwellMs = 1150;
const number = (value, digits = 1) => Number.isFinite(value)
  ? value.toLocaleString('en-US', {maximumFractionDigits: digits})
  : '—';

function groupEvents(events) {
  const groups = {site: [], compute: [], verify: []};
  let verifying = false;
  for (const event of events) {
    verifying ||= verificationTools.has(event.tool);
    const phase = verifying ? 'verify' : siteTools.has(event.tool) ? 'site' : 'compute';
    groups[phase].push(event);
    verifying ||= event.tool === 'compare_compute_scenarios';
  }
  return groups;
}

function stageState(index, currentIndex, status) {
  if (index < currentIndex || (index === currentIndex && status === 'completed')) return 'complete';
  if (index === currentIndex && status === 'running') return 'active';
  if (index === currentIndex && status === 'failed') return 'stopped';
  if (status === 'failed') return 'skipped';
  return 'waiting';
}

function MissionActivity({events, stage, status}) {
  const latest = events.at(-1);
  const labels = {
    active: stage.active,
    complete: 'Stage complete',
    stopped: 'Run stopped at this stage',
    skipped: 'Stage not reached',
    waiting: 'Awaiting this stage',
  };
  return <div className="mission-activity" data-status={status}>
    <span className="mission-signal" aria-hidden="true"/>
    <div className="mission-activity-content" role="status">
      <strong>{labels[status]}</strong>
      {latest && <p className="mission-handoff" key={latest.id}>
        <span>{latest.agent}</span> · {latest.task}{latest.status === 'failed' && ' · Check failed'}
      </p>}
    </div>
    {events.length > 0 && <span className="mission-event-count">{events.length} {events.length === 1 ? 'record' : 'records'}</span>}
  </div>;
}

function ComputeEvidence({event, navigate, active}) {
  const cases = event?.output.cases;
  if (!cases) return <div className="mission-await">
    <div className="mission-stage-symbol" data-active={active}><Cpu size={30}/></div>
    <h3>{active ? 'Evaluating workload schedules' : 'Awaiting schedule comparison'}</h3>
    <p>The Compute Agent compares rooftop generation, feeder limits, and job deadlines.</p>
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
        {Number.isFinite(result.selected_roof_kwh)&&<div><dt>Selected roof solar</dt><dd>{number(result.selected_roof_kwh)} kWh</dd></div>}
        <div><dt>Neighborhood solar</dt><dd>{number(result.generation)} kWh</dd></div>
        <div><dt>Dispatches compared</dt><dd>{result.policies_compared}</dd></div>
      </dl>
      <p>{result.scheduling.replaceAll('-', ' ')} · {result.storage.replaceAll('-', ' ')}</p>
      {typeof result.feasible === 'boolean' && <span className="mission-case-status" data-passed={result.feasible}>
        {result.feasible ? <Check size={13}/> : <TriangleAlert size={13}/>}
        {result.feasible ? 'Meets constraints' : 'Operating shortfall'}
      </span>}
    </article>)}</div>
    <p className="mission-decision">{event.decision}</p>
    <button className="small-outline" onClick={() => navigate('computing')}>Open workload queue <ArrowUpRight size={14}/></button>
  </div>;
}

function Verification({run, events, report, navigate}) {
  const release = events.findLast(event => event.tool === 'promote_policy');
  const blocked = events.findLast(event => event.tool === 'evaluate_candidate' && event.status === 'failed');
  const verifying = run.status === 'running' && run.phase === 'verify';
  const failed = run.status === 'failed';
  const released = Boolean(release && !failed);
  const Icon = failed ? TriangleAlert : released ? Check : ShieldCheck;
  return <div className="mission-release" data-outcome={failed ? 'stopped' : released ? 'released' : 'pending'}>
    <div className="mission-stage-symbol" data-active={verifying && !released}><Icon size={32}/></div>
    <h3>{released ? 'Policy released to the digital twin'
      : failed ? 'Run stopped'
      : verifying ? 'Verifying the candidate policy' : 'Awaiting policy verification'}</h3>
    {released && <p>{release.output.version}</p>}
    {report && <p>{report.passed_count} of {report.test_count} independent checks passed</p>}
    {blocked && <ul>{blocked.output.violations.map(issue => <li key={issue}>{issue}</li>)}</ul>}
    {(run.error || run.decision) && <p>{run.error || run.decision}</p>}
    {released && <button className="small-outline" onClick={() => navigate('arena')}>Inspect digital twin <ArrowUpRight size={14}/></button>}
  </div>;
}

export default function MissionBoard({state, runEvents, navigate, onSelect, onCity, mapIssue, mapBusy, children}) {
  const {run, property, network} = state;
  const active = run.status === 'running';
  const events = groupEvents(runEvents);
  const recordedPhase = stages.findLast(({id}) => events[id].length)?.id;
  const currentIndex = Math.max(0, stages.findIndex(({id}) => id === (run.phase || recordedPhase)));
  const [follow, setFollow] = useState(true);
  const [selection, setSelection] = useState('site');
  const [presentation, setPresentation] = useState(() => ({
    runId: run.id,
    index: active && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : currentIndex,
    shownAt: performance.now(),
  }));
  const sameRun = presentation.runId === run.id;
  const presentedIndex = sameRun ? presentation.index : 0;
  useEffect(() => {
    if (!sameRun) {
      setFollow(true);
      setPresentation({runId: run.id, index: 0, shownAt: performance.now()});
      return;
    }
    if (currentIndex <= presentedIndex) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const advance = index => setPresentation({runId: run.id, index, shownAt: performance.now()});
    if (reduced.matches || !follow) {
      advance(currentIndex);
      return;
    }
    // Keep intermediate evidence readable even when one poll returns several completed stages.
    const delay = Math.max(0, stageDwellMs - (performance.now() - presentation.shownAt));
    const timer = setTimeout(() => advance(presentedIndex + 1), delay);
    function preferReducedMotion() {
      if (!reduced.matches) return;
      clearTimeout(timer);
      advance(currentIndex);
    }
    reduced.addEventListener('change', preferReducedMotion);
    return () => {
      clearTimeout(timer);
      reduced.removeEventListener('change', preferReducedMotion);
    };
  }, [currentIndex, follow, presentation.shownAt, presentedIndex, run.id, sameRun]);
  const visible = follow || !sameRun ? stages[presentedIndex].id : selection;
  const visibleIndex = stages.findIndex(item => item.id === visible);
  const stage = stages[visibleIndex];
  const status = stageState(visibleIndex, currentIndex, run.status);
  const compute = runEvents.find(event => event.tool === 'compare_compute_scenarios');
  const test = runEvents.findLast(event => event.tool === 'pytest');
  const runReport = test && state.factory.tests.find(report => report.artifact === test.output.artifact);

  return <div className="mission-layout">
    <section className="mission-board" aria-label="Mission workspace">
      <nav className="mission-stages" aria-label="Mission views">
        {stages.map(({id, title, icon: Icon}, index) => {
          const status = stageState(index, currentIndex, run.status);
          const StageIcon = status === 'complete' ? Check : status === 'stopped' ? TriangleAlert : Icon;
          return <button key={id} aria-pressed={visible === id} data-status={status}
            onClick={() => { setFollow(false); setSelection(id); }}>
            <span className="mission-stage-icon" aria-hidden="true"><StageIcon size={17}/></span><span>{title}</span>
          </button>;
        })}
      </nav>
      <div className="mission-site-strip">
        <div><MapPin size={16}/><strong>{run.site?.name && visible !== 'site' ? run.site.name : property.name}</strong></div>
        <button className="op-link" aria-pressed={follow} onClick={() => { setSelection(visible); setFollow(!follow); }}>
          {follow ? 'Following run' : 'Follow run'}
        </button>
      </div>
      {run.id && <MissionActivity events={events[visible]} stage={stage} status={status}/>}
      <section className="mission-stage" aria-label={stages[0].title} hidden={visible !== 'site'}
        inert={visible === 'site' ? undefined : ''}>
        <Explorer property={property} onCity={onCity} onDetect={onSelect}
          issue={mapIssue} busy={active || mapBusy} focusRoof/>
      </section>
      {visible !== 'site' && <section className="mission-stage" aria-label={stage.title} key={visible}>
        {visible === 'compute'
          ? <ComputeEvidence event={compute} navigate={navigate} active={status === 'active'}/>
          : <Verification run={run} events={runEvents} report={runReport} navigate={navigate}/>}
      </section>}
      <div className="mission-source">
        <span><Sun size={15}/>{(visible !== 'site' && run.site?.source) || property.source} solar resource</span>
        <span><RadioTower size={15}/>{number(network?.inputs.import_limit_kw)} kW modeled feeder</span>
        <span><Cpu size={15}/>{network?.inputs.gpu_slots ?? '—'} simulated GPU slots</span>
      </div>
    </section>
    {children}
  </div>;
}
