import React,{useState} from 'react';
import {SiteModel} from './FactorySiteView';
import './house-system.css';

const fmt=(n,d=2)=>Number.isFinite(n)?n.toLocaleString('en-US',{maximumFractionDigits:d}):'Unavailable';
const val=(n,u)=>Number.isFinite(n)?fmt(n)+' '+u:'Unavailable';
const names={roof:'Roof array',inverter:'Inverter',load:'Household load',battery:'Battery',meter:'Grid meter',feeder:'Neighborhood feeder'};

export default function HouseSystem({report,property}){
  const [station,select]=useState('roof'),[motion,setMotion]=useState(true);
  const {site,solar,dispatch,compute,run,verification}=report;
  const physics=solar.blender||{},flow=dispatch.physical?.modeled||{},schedule=compute.schedule||{},grid=compute.grid||{};
  const solarCharge=[flow.generation,flow.direct,flow.solar_to_grid,flow.curtailed].every(Number.isFinite)?
    flow.generation-flow.direct-flow.solar_to_grid-flow.curtailed:null;
  const focus={
    roof:['From roof geometry to generation','The fitted roof faces determine which modules fit and how they face the sun. Blender samples shadows across the proposed panels for each hour of the study day.',
      [['Roof surface',val(site.roof_area_m2,'m²')],['Panel surface',val(site.panel_area_m2,'m²')],['Proposed array',Number.isFinite(site.module_kw)&&Number.isFinite(site.panel_count)?site.panel_count+' × '+fmt(site.module_kw*1000)+' W = '+val(site.capacity_kw,'kWp'):'Unavailable'],['Before surrounding shade',val(physics.unshaded_kwh,'kWh')],['After shade',val(physics.modeled_kwh,'kWh')]]],
    inverter:['From panel DC to household AC','The inverter converts array output to AC at the house distribution board. The energy model includes system losses in its solar yield. It has no separate inverter efficiency measurement.',
      [['Array nameplate',val(site.capacity_kw,'kWp')],['Study-day solar available for dispatch',val(flow.generation,'kWh')]]],
    load:['Serving the house','The energy agent compares dispatch schedules against hourly demand. Electricity used directly by the house avoids a purchase at the meter.',
      [['Solar used directly',val(flow.direct,'kWh')],['Battery delivered to house',val(flow.battery_to_house,'kWh')],['Grid purchases',val(flow.grid_import,'kWh')],['Selected strategy',flow.strategy||'Unavailable']]],
    battery:['Charging and discharging storage','Solar charging input is calculated from generation minus direct use, direct solar export and curtailment. The battery supplies the house when the chosen schedule calls for discharge.',
      [['Solar sent to charging',val(solarCharge,'kWh')],['Returned to house',val(flow.battery_to_house,'kWh')],['Storage losses',val(flow.battery_loss,'kWh')],['Returned to grid',val(flow.battery_to_grid,'kWh')]]],
    meter:['Power crossing the property boundary','A bidirectional meter records imports and exports separately. A house can sell surplus during sunny hours and buy electricity later the same day.',
      [['Bought from grid',val(flow.grid_import,'kWh')],['Sold to grid',val(flow.grid_export,'kWh')],['Direct solar export',val(flow.solar_to_grid,'kWh')],['Curtailed solar',val(flow.curtailed,'kWh')]]],
    feeder:['Coordinating the neighborhood and GPU jobs','The grid agent checks the combined feeder load. The compute agent schedules flexible GPU work against solar availability and deadlines across the simulated neighborhood.',
      [['Peak neighborhood import',val(grid.peak_import_kw,'kW')],['GPU work completed',val(schedule.completed_gpu_hours,'GPU·h')],['Renewable compute share',val(schedule.renewable_compute_pct,'%')],['Grid release check',grid.release_eligible===true?'Passed':grid.release_eligible===false?'Held':'Unavailable']]],
  }[station];
  const planner=compute.planner||{};
  const button=k=><button type="button" aria-pressed={station===k} onClick={()=>select(k)}>{names[k]}</button>;
  return <main className="ops house-system"><a href={'#factory?report='+run.id}>Back to mission report</a>
    <header><p>{site.name} · {site.city} · {solar.measurement_date}</p><h1>House to grid</h1></header>
    <section className="house-system-grid"><div>
      <SiteModel property={property} station={station} phase={station==='roof'?'site':'compute'} working={motion} tone={station==='battery'?'#a36523':'#167156'} focusText={names[station]}/>
      <div className="house-legend"><span>Electrical equipment and cable positions are schematic. The energy figures come from this simulated mission.</span><button onClick={()=>setMotion(!motion)}>{motion?'Pause motion':'Resume motion'}</button></div>
    </div><article aria-live="polite"><p>{names[station]}</p><h2>{focus[0]}</h2><p>{focus[1]}</p><dl>{focus[2].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></article></section>
    <section className="house-circuit"><h2>Electrical connections</h2><div className="house-wiring">{button('roof')}<span>DC →</span>{button('inverter')}<span>AC →</span><b>Distribution board</b></div>
      <div className="house-branches"><div><span>Local demand →</span>{button('load')}</div><div><span>Storage ↔</span>{button('battery')}</div><div><span>Grid exchange ↔</span>{button('meter')}<span>↔</span>{button('feeder')}</div></div></section>
    <section className="house-software"><h2>How software controls the system</h2>
      <p>The planner selects the engineering review. The solar model estimates supply, the dispatch solver allocates electricity, and the scheduler places GPU work. Independent tests and feeder checks gate release to the simulator.</p>
      <dl><div><dt>Planner used in this run</dt><dd>{planner.mode||'Unavailable'}{planner.model?' · '+planner.model:''}</dd></div>
      <div><dt>Review selected</dt><dd>{planner.tool?.replaceAll('_',' ')||'Unavailable'}</dd></div><div><dt>Policy released</dt><dd>{verification.deployed_version||'No release recorded'}</dd></div></dl>
      <a href={'#factory?replay='+run.id}>Watch the agents make these decisions</a></section></main>;
}
