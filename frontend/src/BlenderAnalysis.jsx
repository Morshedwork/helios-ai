import React, {useEffect, useId, useRef, useState} from 'react';
import {ChevronDown, ScanLine} from 'lucide-react';
import {workspaceFetch} from './workspace-api';
import './blender-analysis.css';

const series = [
  {key: 'regional_kwh', label: 'Regional estimate', color: 'regional'},
  {key: 'unshaded_kwh', label: 'Without modeled shade', color: 'unshaded'},
  {key: 'modeled_kwh', label: 'With modeled shade', color: 'modeled'},
];
const degrees = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1});
const energy = new Intl.NumberFormat('en-US', {maximumFractionDigits: 3});
const formatTime = hour => `${String(hour).padStart(2, '0')}:00`;
const formatEnergy = value => `${energy.format(value)} kWh`;
const formatSunlit = fraction => fraction == null ? '—' : `${degrees.format(fraction * 100)}%`;

function YieldChart({hours, selectedHour, setHour}) {
  const labelId = useId();
  const max = Math.max(1, Math.ceil(Math.max(...hours.flatMap(row => series.map(({key}) => row[key])))));
  const left = 40, right = 496, top = 13, bottom = 109;
  const x = hour => left + hour / 23 * (right - left);
  const y = value => bottom - value / max * (bottom - top);

  function inspect(event) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const chartX = (event.clientX - bounds.left) / bounds.width * 520;
    setHour(Math.max(0, Math.min(23, Math.round((chartX - left) / (right - left) * 23))));
  }

  return <figure className="blender-chart">
    <figcaption id={labelId}>Hourly yield <span>kWh · Local solar time</span></figcaption>
    <svg viewBox="0 0 520 136" role="img" aria-labelledby={labelId} onClick={inspect}>
      <title>Regional, unshaded and shaded solar yield by hour. Use Assessment hour to inspect a value.</title>
      {[0, max / 2, max].map(tick => <g key={tick}>
        <line x1={left} x2={right} y1={y(tick)} y2={y(tick)} className="blender-chart-grid"/>
        <text x={left - 8} y={y(tick) + 4} textAnchor="end">{degrees.format(tick)}</text>
      </g>)}
      {[0, 6, 12, 18, 23].map(hour => <text key={hour} x={x(hour)} y="129" textAnchor="middle">{formatTime(hour)}</text>)}
      <line x1={x(selectedHour)} x2={x(selectedHour)} y1={top} y2={bottom} className="blender-chart-cursor"/>
      {series.map(({key, color}) => <polyline key={key} className={'blender-line ' + color}
        points={hours.map(row => `${x(row.hour)},${y(row[key])}`).join(' ')}/>)}
      <circle cx={x(selectedHour)} cy={y(hours[selectedHour].modeled_kwh)} r="3.5" className="blender-chart-point"/>
    </svg>
    <ul className="blender-chart-key">{series.map(({key, label, color}) => <li key={key}>
      <i aria-hidden="true" className={'blender-line ' + color}/>{label}
    </li>)}</ul>
  </figure>;
}

function BlenderReport({report, hour, setHour}) {
  const selected = report.hours[hour];
  const azimuth = selected.sun_azimuth_deg == null ? '' : ` · ${degrees.format(selected.sun_azimuth_deg)}° azimuth`;
  return <div className="blender-report">
    <dl className="blender-metrics" aria-label="Daily yield comparison">
      {series.map(({key, label, color}) => <div key={key}>
        <dt>{label}</dt><dd className={color}>{energy.format(report[key])} <small>kWh</small></dd>
      </div>)}
      <div><dt>Shade loss{report.shade_loss_pct == null ? '' : ` · ${degrees.format(report.shade_loss_pct)}%`}</dt><dd>{energy.format(report.shade_loss_kwh)} <small>kWh</small></dd></div>
    </dl>
    <YieldChart hours={report.hours} selectedHour={hour} setHour={setHour}/>
    <div className="blender-hour-details" aria-label="Selected hour details">
      <h4>{formatTime(hour)} {report.time_standard}</h4>
      <dl>
        {series.map(({key, label}) => <div key={key}><dt>{label}</dt><dd>{formatEnergy(selected[key])}</dd></div>)}
        <div><dt>Sun position</dt><dd>{degrees.format(selected.sun_elevation_deg)}° elevation{azimuth}</dd></div>
        <div><dt>Primary face in direct sun</dt><dd>{formatSunlit(selected.primary_sunlit_fraction)}</dd></div>
        <div><dt>{report.samples_per_panel?'Other faces in direct sun':'Opposite face in direct sun'}</dt><dd>{formatSunlit(selected.opposite_sunlit_fraction)}</dd></div>
      </dl>
    </div>
    <p className="blender-report-meta">Blender {report.blender_version} · {report.samples_per_panel?`${report.samples_per_panel} samples per panel`:`${report.samples_per_face} samples per face`} · {report.obstruction_count} modeled obstructions</p>
  </div>;
}

async function requestAnalysis(settings, signal) {
  const response = await workspaceFetch('/api/property/blender-analysis', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(settings), signal,
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (typeof body?.detail === 'string') throw new Error(body.detail);
    throw new Error(response.status === 503 ? 'Blender is unavailable. Check the local Blender installation and retry.' : 'Blender analysis failed. Try again.');
  }
  if (!body || body.engine !== 'Blender' || body.hours?.length !== 24) {
    throw new Error('The energy service returned an unreadable Blender report. Try again.');
  }
  return body;
}

export default function BlenderAnalysis({property, propertyBusy, hour, setHour, autoRun}) {
  const [settings, setSettings] = useState({tilt_deg: '23', azimuth_deg: '90', nearby_obstructions: true});
  const [run, setRun] = useState({report: null, error: '', pending: false});
  const details = useRef(null);
  const autoStarted = useRef(false);
  const request = useRef(null);
  const detected = property.footprint_id != null;
  const surveyed = property.roof_model;
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!autoRun || propertyBusy || autoStarted.current) return;
    autoStarted.current = true;
    details.current.open = true;
    void runAnalysis();
  }, [autoRun, propertyBusy]);

  function update(name, value) {
    setSettings(current => ({...current, [name]: value}));
    setRun({report: null, error: '', pending: false});
  }

  async function runAnalysis() {
    if (propertyBusy || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRun({report: null, error: '', pending: true});
    try {
      const report = await requestAnalysis({
        tilt_deg: Number(settings.tilt_deg),
        azimuth_deg: Number(settings.azimuth_deg),
        nearby_obstructions: settings.nearby_obstructions,
      }, controller.signal);
      if (report.city !== property.city || report.date !== property.measurement_date || report.area_m2 !== property.area_m2 ||
          (report.footprint_id ?? null) !== (property.footprint_id ?? null)) {
        throw new Error('The selected rooftop changed. Refresh Helios to load the current rooftop.');
      }
      if (!controller.signal.aborted) setRun({report, error: '', pending: false});
    } catch (error) {
      if (!controller.signal.aborted) setRun({report: null, error: error.message, pending: false});
    } finally {
      request.current = null;
    }
  }

  return <details className="blender-analysis" ref={details}>
    <summary><ScanLine size={16} aria-hidden="true"/><span>Blender solar analysis</span><ChevronDown size={18} aria-hidden="true"/></summary>
    <div className="blender-body">
      <div className="blender-controls">
        <h4>Roof geometry</h4>
        <p>{property.city} · {property.measurement_date} · {property.source} resource</p>
        {detected && <p>{energy.format(property.footprint_area_m2)} m² OpenStreetMap footprint</p>}
        <form onSubmit={event => {event.preventDefault(); void runAnalysis();}}>
          <fieldset disabled={propertyBusy || run.pending}>
            {surveyed ? <p>{surveyed.surfaces.filter(face=>face.kind==='roof').length} roof faces · {surveyed.panel_layout.length} proposed panels. The model supplies each panel’s pitch and direction.</p> : <><label className="form-field"><span>Roof tilt (°)</span><input type="number" min="0" max="60" step="0.1" required value={settings.tilt_deg} onChange={event => update('tilt_deg', event.target.value)}/></label>
            <label className="form-field"><span>Primary face azimuth (°)</span><input type="number" min="0" max="359.9" step="0.1" required value={settings.azimuth_deg} onChange={event => update('azimuth_deg', event.target.value)} aria-describedby="blender-azimuth-hint"/></label>
            <p id="blender-azimuth-hint">Clockwise from north. The opposite face is 180° away.</p></>}
            <label className="blender-checkbox"><input type="checkbox" checked={settings.nearby_obstructions} onChange={event => update('nearby_obstructions', event.target.checked)}/>Include modeled nearby obstructions</label>
            <button type="submit" className="gold-action">{run.pending ? 'Running Blender…' : 'Run Blender analysis'}</button>
          </fieldset>
        </form>
        {run.error && <p className="blender-error" role="alert">{run.error}</p>}
        {run.pending && <p role="status">Tracing direct sunlight through the roof geometry…</p>}
      </div>
      <div>
        {run.report && <><p className="blender-sr-only" role="status">Blender analysis complete.</p><BlenderReport report={run.report} hour={hour} setHour={setHour}/></>}
        <p className="blender-basis">{surveyed?'Blender traces direct sunlight from the proposed modules. The nearby buildings use published city-model envelopes.':detected?'The model fits a gable to the mapped footprint and assumes nearby building heights.':'The model uses a sample gable and neighboring buildings.'}</p>
      </div>
    </div>
  </details>;
}
