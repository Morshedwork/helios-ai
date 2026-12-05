import React, {useId, useState} from 'react';
import {Activity, ArrowDownRight, ArrowRight, ArrowUpRight, Box, CalendarDays, ChevronRight, LayoutGrid, MapPin, Play, Sun, Workflow, Zap} from 'lucide-react';
import './workspace-dashboard.css';

const formatNumber = (value, digits = 0) => Number.isFinite(value)
  ? new Intl.NumberFormat('en-US', {maximumFractionDigits: digits}).format(value)
  : '—';
const formatDate = new Intl.DateTimeFormat('en-US', {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'});
const hourLabel = hour => `${String(hour).padStart(2, '0')}:00`;
const runLabels = {
  completed: 'Completed', running: 'Running', failed: 'Needs review',
};

function SolarProfile({property}) {
  const gradient = useId();
  const hourInput = useId();
  const [hour, setHour] = useState(12);
  const values = property?.solar_profile;
  const ready = values?.length === 24 && values.every(Number.isFinite);
  if (!ready) return <p className="wd-empty">Hourly estimates will appear after the roof is assessed.</p>;

  const max = Math.max(1, Math.ceil(Math.max(...values)));
  const x = index => index * 600 / 23;
  const y = value => 146 - 136 * value / max;
  const line = values.map((value, index) => `${index ? 'L' : 'M'}${x(index)},${y(value)}`).join(' ');
  return <div className="wd-solar-profile">
    <div className="wd-chart">
      <div className="wd-chart-scale" aria-hidden="true">{[max, max * 2 / 3, max / 3, 0].map(mark => <span key={mark}>{formatNumber(mark, 1)}</span>)}</div>
      <svg viewBox="0 0 600 150" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <defs><linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#75977f" stopOpacity=".46"/><stop offset="1" stopColor="#c2d6c5" stopOpacity=".08"/>
        </linearGradient></defs>
        {[max, max * 2 / 3, max / 3, 0].map(mark => <line key={mark} x1="0" x2="600" y1={y(mark)} y2={y(mark)} stroke="#e1e6dd" vectorEffect="non-scaling-stroke"/>)}
        <path d={`${line} L600,146 H0 Z`} fill={`url(#${gradient})`}/>
        <path d={line} fill="none" stroke="#34674e" strokeWidth="2.2" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
        <line x1={x(hour)} x2={x(hour)} y1="10" y2="146" stroke="#607f6a" strokeDasharray="3 3" vectorEffect="non-scaling-stroke"/>
      </svg>
      <div className="wd-chart-times" aria-hidden="true">{[0, 6, 12, 18, 23].map(mark => <span key={mark}>{hourLabel(mark)}</span>)}</div>
    </div>
    <div className="wd-chart-controls">
      <div>
        <label htmlFor={hourInput}>Local solar time</label>
        <output htmlFor={hourInput}>{hourLabel(hour)} <span>·</span> {formatNumber(values[hour], 3)} kWh</output>
      </div>
      <input id={hourInput} type="range" min="0" max="23" value={hour} onChange={event => setHour(Number(event.target.value))} aria-label="Dashboard solar hour" aria-valuetext={`${hourLabel(hour)}, ${formatNumber(values[hour], 3)} kilowatt hours`}/>
    </div>
  </div>;
}

function AgentActivity({run, events}) {
  const recent = run?.id ? events.filter(event => event.run_id === run.id).slice(-3).reverse() : [];
  return <section className="wd-card wd-activity" aria-labelledby="wd-activity-heading">
    <header className="wd-panel-heading">
      <div><h2 id="wd-activity-heading">Agent activity</h2><p>Latest site mission</p></div>
      {runLabels[run?.status] && <span className="wd-run-status" data-status={run.status}>{runLabels[run.status]}</span>}
    </header>
    {recent.length ? <ul className="wd-events">{recent.map(event => <li key={event.id}>
      <span className="wd-event-marker" aria-hidden="true"/>
      <div><p>{event.task}</p><span>{event.agent}</span></div>
    </li>)}</ul> : <p className="wd-empty">Agent activity appears once you start a site mission.</p>}
    <a className="wd-task-link" href="#models"><Box size={16} aria-hidden="true"/><span>Browse 3D models</span><ChevronRight size={15} aria-hidden="true"/></a>
    <a className="wd-task-link" href="#factory"><Workflow size={16} aria-hidden="true"/><span>Open Agent Factory</span><ChevronRight size={15} aria-hidden="true"/></a>
    <a className="wd-task-link" href="#fabric"><Zap size={16} aria-hidden="true"/><span>Open Energy Fabric</span><ChevronRight size={15} aria-hidden="true"/></a>
  </section>;
}

export default function WorkspaceDashboard({state, session, onDemo, onSignIn}) {
  const property = state?.property;
  const isSetagaya = property?.id === 'tokyo-footprint-2364';
  const mode = session?.mode ?? 'local';
  const date = property?.measurement_date ? formatDate.format(new Date(property.measurement_date)) : null;
  const place = property ? [property.neighborhood, property.city].filter(Boolean).join(', ') : '';
  const solarSource = property?.source_name?.includes('NASA POWER') ? 'NASA POWER' : property?.source_name;
  const metrics = [
    [Sun, 'Estimated daily yield', property?.daily_generation_kwh, 'kWh', 2],
    [Zap, 'Modeled PV capacity', property?.capacity_kw, 'kWp', 1],
    [LayoutGrid, 'Proposed panels', property?.panel_count, 'modules', 0],
    [ArrowDownRight, 'Mapped footprint', property?.footprint_area_m2, 'm²', 2],
  ];

  return <main className="workspace-dashboard" aria-labelledby="wd-title">
    <header className="wd-page-header">
      <h1 id="wd-title">Dashboard</h1>
      <span className="wd-workspace"><span aria-hidden="true"/>{mode === 'demo' ? 'Demo workspace' : mode === 'account' ? session.user?.username || 'My workspace' : 'Local workspace'}</span>
    </header>

    <div className="wd-hero-grid">
      <section className="wd-site wd-card" aria-labelledby="wd-site-heading">
        {isSetagaya && <img className="wd-aerial" src="/assets/setagaya-gsi-aerial.jpg" alt=""/>}
        <div className="wd-site-content">
          {place && <p className="wd-place"><MapPin size={14} aria-hidden="true"/>{place}</p>}
          <h2 id="wd-site-heading">{property?.name || 'Site survey'}</h2>
          <a className="wd-site-link" href={isSetagaya ? '#map?view=3d' : '#atlas'}><Box size={15} aria-hidden="true"/>{isSetagaya ? 'Open 3D house' : 'Inspect rooftop'}<ArrowUpRight size={16} aria-hidden="true"/></a>
        </div>
        {isSetagaya && <a className="wd-image-credit" href="https://maps.gsi.go.jp/development/index.html" target="_blank" rel="noreferrer">Aerial imagery stitched from GSI tiles</a>}
      </section>

      <section className="wd-portal wd-card" data-mode={mode} aria-labelledby="wd-portal-heading">
        {mode === 'local' ? <>
          <span className="wd-portal-icon"><Play size={18} aria-hidden="true"/></span>
          <div><h2 id="wd-portal-heading">Try the full demo</h2><p>Explore the 3D roof, change the energy settings, and run the agents for free.</p></div>
          <div className="wd-actions"><button className="wd-primary" type="button" onClick={onDemo}>Try free demo <ArrowRight size={16} aria-hidden="true"/></button><button className="wd-secondary" type="button" onClick={onSignIn}>Sign in</button></div>
          <p className="wd-portal-detail">No account or API key required.</p>
        </> : <>
          <span className="wd-portal-icon"><Activity size={19} aria-hidden="true"/></span>
          <div><h2 id="wd-portal-heading">{mode === 'demo' ? 'Free demo' : 'Your workspace'}</h2>
            <p>{mode === 'demo' ? 'Run the Setagaya survey and experiment with energy dispatch in this workspace.' : 'Your rooftop calculations, operating conditions, and agent runs are saved here.'}</p></div>
          {mode === 'demo' && <div className="wd-actions"><button className="wd-secondary" type="button" onClick={onSignIn}>Sign in to your workspace <ArrowRight size={15} aria-hidden="true"/></button></div>}
          {date && <p className="wd-portal-detail wd-observation-date"><CalendarDays size={14} aria-hidden="true"/>Solar observation · {date}</p>}
        </>}
      </section>
    </div>

    <dl className="wd-metrics" aria-label="Rooftop estimates">{metrics.map(([Icon, label, value, unit, digits]) => <div className="wd-card wd-metric" key={label}>
      <dt><Icon size={15} aria-hidden="true"/>{label}</dt>
      <dd>{formatNumber(value, digits)}{Number.isFinite(value) && <span>{unit}</span>}</dd>
    </div>)}</dl>

    <div className="wd-detail-grid">
      <section className="wd-card wd-solar" aria-labelledby="wd-solar-heading">
        <header className="wd-panel-heading">
          <div><h2 id="wd-solar-heading">Hourly solar generation</h2>{(solarSource || date) && <p>{[solarSource, date].filter(Boolean).join(' · ')}</p>}</div>
          <span className="wd-chart-unit" aria-hidden="true">kWh</span>
        </header>
        <SolarProfile property={property}/>
      </section>
      <AgentActivity run={state?.run} events={state?.events ?? []}/>
    </div>
  </main>;
}
