import React,{useState} from 'react';
import {ArrowUpRight,Building2,Focus,Layers3,Sun,Workflow} from 'lucide-react';

export default function BlockInspector({info,selected,sunlight,actions,hour,onHour,onOpenHouse,onStartMission,missionStarting,run,siteId,busy,missionError}) {
  const [demonstrateRepair,setDemonstrateRepair]=useState(true);
  const records=info?.records||[];
  const selectedRoof=String(selected?.roofBasis||'').toLowerCase().includes('lidar');
  const lidarCount=records.filter(r=>String(r.roofBasis).toLowerCase().includes('lidar')).length;
  const label=r=>r.hero?'Setagaya House':r.displayId||r.localId||r.id;
  return <aside className="map-survey-inspector block-inspector" aria-label="Neighborhood survey">
    <section>
      <div className="block-inspector-title"><Building2 size={20}/><h2>Neighborhood survey</h2></div>
      {info?.requiresWebGL?<p role="status">Use the Map view to inspect this block on a device without WebGL.</p>:info?.error?<p role="alert">The detailed block could not load. <button className="block-link" onClick={()=>actions.current?.retry()}>Retry</button></p>:
        !records.length?<p role="status">Loading the Setagaya building survey…</p>:<>
          <div className="block-totals"><div><strong>{records.length}</strong><span>mapped buildings</span></div>
            <div><strong>{lidarCount}</strong><span>LiDAR roofs</span></div></div>
          <p className="block-source-note">Building footprints and heights come from Tokyo’s city model. The terrain follows the airborne survey.</p>
        </>}
    </section>
    {records.length>0&&<section>
      <label className="block-section-heading" htmlFor="block-building">Inspect a building</label>
      <select id="block-building" value={selected?.id||records[0].id} onChange={e=>actions.current?.select(records.find(r=>r.id===e.target.value))}>
        {records.map(r=><option key={r.id} value={r.id}>{label(r)}</option>)}
      </select>
      {selected&&<dl className="block-dimensions">
        {Number.isFinite(selected.footprintArea)&&<div><dt>Footprint</dt><dd>{selected.footprintArea.toFixed(1)} m²</dd></div>}
        {Number.isFinite(selected.height)&&<div><dt>Height above ground</dt><dd>{selected.height.toFixed(1)} m</dd></div>}
        {selected.storeysMeasured&&selected.storeys>0&&<div><dt>Storeys</dt><dd>{selected.storeys}</dd></div>}
        <div><dt>Roof geometry</dt><dd>{selectedRoof?'Airborne LiDAR':'City model envelope'}</dd></div>
      </dl>}
      <div className="block-actions"><button onClick={()=>selected&&actions.current?.select(selected,true)} disabled={!selected}><Focus size={15}/>Frame building</button>
        <button onClick={()=>actions.current?.overview()}><Layers3 size={15}/>Whole block</button></div>
    </section>}
    <section className="block-sun">
      <label htmlFor="block-hour"><span><Sun size={16}/>Daylight</span><b>{String(hour).padStart(2,'0')}:00 LST</b></label>
      <input id="block-hour" type="range" min="0" max="23" step="1" value={hour} onChange={e=>onHour(Number(e.target.value))}/>
      <div className="block-hours"><span>00:00</span><span>12:00</span><span>23:00</span></div>
      {Number.isFinite(sunlight)&&<dl className="block-dimensions"><div><dt>Unshaded roof sunlight this hour</dt><dd>{sunlight.toFixed(3)} kWh/m²</dd></div></dl>}
    </section>
    <section className="block-mission"><h3 className="block-section-heading"><Workflow size={16}/>Setagaya House mission</h3>
      {run?.status!=='running'&&<label className="block-repair-option"><input type="checkbox" checked={demonstrateRepair}
        disabled={busy||missionStarting} onChange={e=>setDemonstrateRepair(e.target.checked)}/>
        <span>Demonstrate a policy repair<small>Stage a charging error for the agents to detect, repair and retest.</small></span></label>}
      {run?.status==='running'&&run.site?.id===siteId?<a className="block-mission-run" href={'#factory?site=setagaya&follow='+encodeURIComponent(run.id)}>Follow the live agents <ArrowUpRight size={15}/></a>:
        <button className="block-mission-run" onClick={()=>onStartMission(demonstrateRepair)} disabled={busy||missionStarting||run?.status==='running'}>{missionStarting?'Starting mission…':run?.status==='running'?'Another mission is running':'Run and watch agents'} <ArrowUpRight size={15}/></button>}
      <div className="block-mission-links"><a href="#factory?site=setagaya">Open Agent Factory</a><button onClick={onOpenHouse}>Inspect solar array</button></div>
      {['completed','failed'].includes(run?.status)&&run.site?.id===siteId&&<a className="block-latest-report" href={'#factory?report='+encodeURIComponent(run.id)}>View last mission report <ArrowUpRight size={13}/></a>}
      {missionError&&<p role="alert">{missionError}</p>}
      <p className="block-source-note">The site mission uses the 13 proposed panels at Setagaya House. Neighborhood facade details are illustrative.</p></section>
  </aside>;
}
