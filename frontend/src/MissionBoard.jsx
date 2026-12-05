import React, {useEffect, useRef, useState} from 'react';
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
const verificationTools = new Set(['write_policy_candidate', 'pytest', 'inspect_failure_report', 'apply_validated_policy_template',
  'evaluate_candidate', 'promote_policy']);
const stageDwellMs = 1150;
const stepLabels = {active: 'Working', complete: 'Done', stopped: 'Stopped', skipped: 'Skipped', waiting: 'Waiting'};
const runLabels = {idle: 'Ready to start', running: 'Run in progress', completed: 'Run complete', failed: 'Run stopped'};
const taskLabels = {
  write_requirements: 'Prepared the run instructions',
  regional_resource_assessment: 'Checked sunlight at the roof',
  blender_rooftop_physics: 'Modeled sunlight and shade',
  simulate_rooftop_physics_dispatch: 'Compared two ways to use rooftop power',
  audit_rooftop_physics_dispatch: 'Checked the roof estimates and energy plan',
  choose_review: 'Chose what to check next',
  'simulate_network / deadline_scheduler': 'Scheduled computer jobs',
  audit_neighborhood_ledger: 'Checked power use across the neighborhood',
  compare_compute_scenarios: 'Tested the schedule with less sunlight',
  pytest: 'Ran independent checks',
  write_policy_candidate: 'Staged a charging error in the candidate policy',
  inspect_failure_report: 'Looked for the cause of a failed check',
  apply_validated_policy_template: 'Repaired the battery calculation',
  evaluate_candidate: 'Checked whether the plan could be released',
  promote_policy: 'Released the plan to the simulator',
};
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

function MissionWorkflow({run, siteName, currentIndex, visible, follow, onChoose, onToggleFollow, onSetup}) {
  return <div className="mission-workflow">
    <header className="mission-workflow-header">
      <div>
        <h2>Watch the agents work</h2>
        <p><MapPin size={15} aria-hidden="true"/>{siteName}</p>
      </div>
      <div className="mission-workflow-controls">
        <span className="mission-run-status" role="status" data-status={run.status}>
          <span aria-hidden="true"/>{runLabels[run.status] ?? runLabels.idle}
        </span>
        {run.id ? <button type="button" className="mission-follow" aria-pressed={follow} onClick={onToggleFollow}>
          {follow ? 'Following run' : 'Follow run'}
        </button> : <button type="button" className="mission-follow" onClick={onSetup}>Set up a run</button>}
      </div>
    </header>
    <nav className="mission-stages" aria-label="Mission views">
      <ol>{stages.map(({id, title, icon: Icon}, index) => {
        const status = stageState(index, currentIndex, run.status);
        const handoff = run.status === 'running' && index + 1 === currentIndex;
        const StageIcon = status === 'complete' ? Check : status === 'stopped' ? TriangleAlert : Icon;
        return <li key={id} data-status={status} data-handoff={handoff}>
          <button type="button" aria-label={title} aria-describedby={'mission-status-'+id} aria-pressed={visible === id}
            data-status={status} onClick={() => onChoose(id)}>
            <span className="mission-stage-icon" aria-hidden="true"><StageIcon size={20}/></span>
            <span className="mission-step-copy">
              <span className="mission-step-title">{title}</span>
              <span className="mission-step-status" id={'mission-status-'+id}>{stepLabels[status]}</span>
            </span>
          </button>
        </li>;
      })}</ol>
    </nav>
  </div>;
}

function MissionActivity({events, stage, status}) {
  const recent = events.slice(-3).reverse();
  const labels = {
    active: stage.active,
    complete: 'Stage complete',
    stopped: 'Run stopped at this stage',
    skipped: 'Stage not reached',
    waiting: 'Awaiting this stage',
  };
  return <div className="mission-activity" data-status={status}>
    <div className="mission-activity-header">
      <span className="mission-signal" aria-hidden="true"/>
      <strong role="status">{labels[status]}</strong>
      {events.length > 0 && <span className="mission-event-count">{events.length} {events.length === 1 ? 'report' : 'reports'}</span>}
    </div>
    {recent.length > 0 && <ol className="mission-reports" aria-label="Recent work in this step">
      {recent.map((event, index) => {
        const failed = event.status === 'failed';
        const Icon = failed ? TriangleAlert : Check;
        return <li key={event.id} className={index === 0 ? 'mission-handoff' : undefined} data-failed={failed}>
          <span className="mission-report-icon" aria-hidden="true"><Icon size={15}/></span>
          <div>
            <strong>{failed ? event.task : taskLabels[event.tool] ?? event.task}</strong>
            <span>{event.agent}</span>
          </div>
          {failed && <span className="mission-report-result">Failed</span>}
        </li>;
      })}
    </ol>}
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
  const launchPanel = useRef(null);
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

  return <section className="mission-workspace" aria-label="Mission workspace">
    <MissionWorkflow run={run} siteName={run.site?.name ?? property.name} currentIndex={currentIndex} visible={visible}
      follow={follow} onChoose={id => { setFollow(false); setSelection(id); }}
      onToggleFollow={() => { setSelection(visible); setFollow(!follow); }}
      onSetup={() => launchPanel.current?.focus()}/>
    <div className="mission-layout">
      <div className="mission-board">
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
      </div>
      <div className="mission-launch-panel" ref={launchPanel} tabIndex={-1}>{children}</div>
    </div>
  </section>;
}
