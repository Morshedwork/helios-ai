import React, {useEffect, useId, useState} from 'react';
import {ArrowRight, ArrowUpRight, Check, ChevronDown, Crosshair, Globe2, Pause, Play, ScanLine, Sun} from 'lucide-react';
import './map-solar-inspector.css';

const number = new Intl.NumberFormat('en-US', {maximumFractionDigits: 3});
const daily = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1});
const dateLabel = new Intl.DateTimeFormat('en-US', {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'});
const energy = value => Number.isFinite(value) ? number.format(value) : '—';
const time = hour => `${String(hour).padStart(2, '0')}:00`;
const views = [
  ['earth', 'Earth', Globe2],
  ['district', 'District', ScanLine],
  ['roof', 'Roof', Crosshair],
];
const stages = ['Locate mapped roof', 'Read solar data', 'Calculate yield'];
const phases = {ready: -1, locating: 0, reading: 1, complete: 3, failed: -1};
const status = {
  ready: 'Estimate ready to inspect',
  locating: 'Locating the mapped roof',
  reading: 'Retrieving hourly solar data',
  complete: 'Calculation complete',
  failed: 'Calculation interrupted',
};

function HourlyProfile({profile, hour, onHourChange}) {
  const titleId = useId();
  const gradientId = useId();
  const left = 27, right = 307, top = 11, bottom = 90, width = 319;
  const upper = Math.max(1, Math.ceil(Math.max(...profile)));
  const x = i => left + i / 23 * (right - left);
  const y = value => bottom - value / upper * (bottom - top);
  const line = profile.map((value, i) => `${i ? 'L' : 'M'}${x(i)},${y(value)}`).join(' ');

  function selectPoint(event) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const offset = ((event.clientX - bounds.left) / bounds.width * width - left) / (right - left);
    onHourChange(Math.round(Math.max(0, Math.min(1, offset)) * 23));
  }

  return <figure className="map-solar-profile">
    <figcaption id={titleId}>Hourly generation <span>kWh · Local solar time</span></figcaption>
    <svg viewBox={`0 0 ${width} 111`} role="img" aria-labelledby={titleId} onClick={selectPoint}>
      <title>Estimated solar generation for all 24 hours. Use the hour slider to inspect the chart.</title>
      <defs><linearGradient id={gradientId} x2="0" y2="1">
        <stop offset="0" stopColor="currentColor" stopOpacity=".24"/>
        <stop offset="1" stopColor="currentColor" stopOpacity=".025"/>
      </linearGradient></defs>
      {[0, upper / 2, upper].map(value => <g key={value}>
        <line x1={left} x2={right} y1={y(value)} y2={y(value)} className="map-solar-gridline"/>
        <text x={left - 7} y={y(value) + 3} textAnchor="end">{number.format(value)}</text>
      </g>)}
      {[0, 6, 12, 18, 23].map(i => <text key={i} x={x(i)} y="105" textAnchor="middle">{time(i)}</text>)}
      <path d={`${line} L${right},${bottom} H${left} Z`} fill={`url(#${gradientId})`}/>
      <path d={line} className="map-solar-profile-line"/>
      <line x1="0" x2="0" y1={top} y2={bottom} style={{transform:`translateX(${x(hour)}px)`}} className="map-solar-hour-marker"/>
      <circle cx="0" cy="0" r="4" style={{transform:`translate(${x(hour)}px, ${y(profile[hour])}px)`}} className="map-solar-hour-point"/>
    </svg>
  </figure>;
}

function SourceDetails({property, focus, running, onDateChange}) {
  const way = property.osm_way_id ?? (property.id === focus?.id ? focus.osm_way_id : null);
  const sourceLabel = property.source === 'synthetic' ? 'NASA POWER request' : 'NASA POWER hourly data';
  const requestUrl = property.request_url?.startsWith('https://power.larc.nasa.gov/') ? property.request_url : null;

  return <details className="map-solar-details">
    <summary>Sources and model <ChevronDown size={16} aria-hidden="true"/></summary>
    <div className="map-solar-detail-body">
      <dl>
        <div><dt>Mapped footprint</dt><dd>{energy(property.footprint_area_m2)} m²</dd></div>
        <div><dt>Usable area assumption</dt><dd>{energy(property.usable_area_m2)} m²</dd></div>
        <div><dt>Estimated panel count</dt><dd>{energy(property.panel_count)} × 400 W</dd></div>
      </dl>
      <p>{property.roof_model?.panel_layout ? 'Panels are fitted to the modeled roof. Their number and rated power describe a proposed installation.' : 'The estimate allows 75% of the entered roof area for 2 m² panels.'} {property.plane_irradiation ? 'Regional sunlight is adjusted to the modeled panel surfaces.' : 'The sunlight input is for a horizontal surface.'}</p>
      {property.fallback_reason && <p className="map-solar-warning">{property.fallback_reason}</p>}
      <div className="map-solar-sources">
        {way && <a href={`https://www.openstreetmap.org/way/${way}`} target="_blank" rel="noreferrer">Mapped outline <ArrowUpRight size={12} aria-hidden="true"/></a>}
        {property.roof_model?.source?.url&&<a href={property.roof_model.source.url} target="_blank" rel="noreferrer">3D building source <ArrowUpRight size={12} aria-hidden="true"/></a>}
        {requestUrl && <a href={requestUrl} target="_blank" rel="noreferrer">{sourceLabel} <ArrowUpRight size={12} aria-hidden="true"/></a>}
      </div>
      {onDateChange && <form className="map-solar-date" onSubmit={event => {
        event.preventDefault();
        const date = new FormData(event.currentTarget).get('observationDate');
        if (date && !running) onDateChange(date);
      }}>
        <label>Historical date<input key={property.measurement_date} name="observationDate" type="date" min="2001-01-01" defaultValue={property.measurement_date} required disabled={running}/></label>
        <button type="submit" disabled={running}>Load date</button>
      </form>}
    </div>
  </details>;
}

export default function MapSolarInspector({property, focus, phase = 'ready', running, error, onRun, onZoom, onDateChange, hour = 12, onHourChange}) {
  const headingId = useId();
  const cursorId = useId();
  const [playing, setPlaying] = useState(false);
  const step = phases[phase] ?? -1;
  const profile = property.solar_profile;
  const hasProfile = profile?.length === 24 && profile.every(Number.isFinite);
  const hasPlane = Number.isFinite(property.plane_irradiation?.[hour]);
  const solar = hasPlane ? property.plane_irradiation[hour] : property.irradiation?.[hour];
  const hourlyYield = hasProfile ? profile[hour] : null;
  const source = property.source === 'synthetic' ? 'Synthetic resource' : 'NASA POWER';
  const observation = property.measurement_date ? dateLabel.format(new Date(property.measurement_date)) : null;

  useEffect(() => {
    if (running || !hasProfile) setPlaying(false);
  }, [running, hasProfile]);

  useEffect(() => {
    if (!playing || running || !hasProfile || hour >= 23) return;
    let timer;
    function schedule() {
      clearTimeout(timer);
      if (document.hidden) return;
      timer = setTimeout(() => {
        const next = hour + 1;
        onHourChange(next);
        if (next === 23) setPlaying(false);
      }, 560);
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [playing, running, hasProfile, hour, onHourChange]);

  function selectHour(next) {
    setPlaying(false);
    onHourChange(next);
  }

  function togglePlayback() {
    if (playing) setPlaying(false);
    else {
      if (hour === 23) onHourChange(0);
      setPlaying(true);
    }
  }

  return <section className="map-solar-inspector" aria-labelledby={headingId}>
    <header className="map-solar-heading">
      <div className="map-solar-icon"><Sun size={18} aria-hidden="true"/></div>
      <div><h2 id={headingId}>Solar calculation</h2><p>{property.name}</p></div>
    </header>

    {onZoom && <div className="map-solar-views" role="group" aria-label="Map zoom shortcuts">
      {views.map(([id, label, Icon]) => <button key={id} type="button" onClick={() => onZoom(id)}>
        <Icon size={15} aria-hidden="true"/>{label}
      </button>)}
    </div>}

    <div className="map-solar-run">
      <button className="map-solar-run-button" type="button" onClick={onRun} disabled={running}>
        <ScanLine size={17} aria-hidden="true"/>{running ? 'Analyzing roof…' : 'Analyze this roof'}<ArrowRight size={16} aria-hidden="true"/>
      </button>
      <p className="map-solar-status" role="status" data-phase={phase}>
        <span aria-hidden="true"/>{error ? 'Calculation interrupted' : status[phase] ?? status.ready}
      </p>
      {(running || phase === 'complete') && <ol className="map-solar-stages" aria-label="Roof analysis progress">
        {stages.map((label, i) => <li key={label} data-step={i < step ? 'done' : i === step ? 'active' : 'pending'} aria-current={i === step ? 'step' : undefined}>
          {i < step ? <Check size={13} aria-hidden="true"/> : <i aria-hidden="true"/>}{label}
        </li>)}
      </ol>}
      {error && <p className="map-solar-error" role="alert">{error}</p>}
    </div>

    <dl className="map-solar-totals">
      <div><dt>Estimated daily generation</dt><dd>{Number.isFinite(property.daily_generation_kwh) ? daily.format(property.daily_generation_kwh) : '—'} <small>kWh</small></dd></div>
      <div><dt>Modeled PV capacity</dt><dd>{energy(property.capacity_kw)} <small>kWp</small></dd></div>
    </dl>
    <p className="map-solar-provenance" data-synthetic={property.source === 'synthetic' || undefined}>{source}{observation && <> · {observation}</>}</p>

    {hasProfile && <>
      <HourlyProfile profile={profile} hour={hour} onHourChange={selectHour}/>
      <div className="map-solar-hour">
        <div className="map-solar-playback">
          <label htmlFor={cursorId}>Inspection hour <b>{time(hour)}</b></label>
          <button type="button" className="small-outline" disabled={running} onClick={togglePlayback}>
            {playing ? <Pause size={13} aria-hidden="true"/> : <Play size={13} aria-hidden="true"/>}
            {playing ? 'Pause solar day' : 'Play solar day'}
          </button>
        </div>
        <input id={cursorId} aria-label="Solar calculation hour" aria-valuetext={`${time(hour)} local solar time`} type="range" min="0" max="23" value={hour} onChange={event => selectHour(Number(event.target.value))}/>
      </div>
      <div className="map-solar-equation">
        <div><span>Estimated generation at {time(hour)}</span><output aria-label="Estimated hourly generation" aria-live={playing?'off':undefined}>{energy(hourlyYield)} <small>kWh</small></output></div>
        <p>{energy(solar)} kWh/m² <span aria-hidden="true">×</span> {energy(property.capacity_kw)} kWp <span aria-hidden="true">×</span> 0.80</p>
        <p>{hasPlane?'Sunlight on panels':'Regional insolation'} × capacity × performance ratio</p>
      </div>
    </>}

    <SourceDetails property={property} focus={focus} running={running} onDateChange={onDateChange}/>
  </section>;
}
