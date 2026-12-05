import React,{lazy,Suspense,useEffect,useState} from 'react';
import {ArrowLeft,ArrowUpRight,FileText} from 'lucide-react';
import {workspaceFetch} from './workspace-api';
import './operations.css';

const MissionReport=lazy(()=>import('./MissionReport'));
const GuidedFactory=lazy(()=>import('./FactorySiteView').then(m=>({default:m.GuidedFactory})));
const HouseSystem=lazy(()=>import('./HouseSystem'));
const reportHref=id=>'#factory?report='+encodeURIComponent(id);
const dateLabel=date=>date?new Date(date).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'';

export default function FactoryReportRoute({runId,replay,house,property,agents}){
  const [resource,setResource]=useState(null),[attempt,setAttempt]=useState(0);
  const history=runId==='history';
  useEffect(()=>{
    window.scrollTo({top:0,behavior:'instant'});
    const title=document.title;document.title=(history?'Mission reports':'Mission report')+' · Helios';
    return ()=>{if(document.title.endsWith(' · Helios')&&document.title.startsWith('Mission report'))document.title=title;};
  },[runId,history,replay]);
  useEffect(()=>{
    const abort=new AbortController();
    const path=history?'/api/agents/reports':'/api/agents/runs/'+encodeURIComponent(runId)+'/report';
    (async()=>{
      try{
        const response=await workspaceFetch(path,{signal:abort.signal});
        const data=await response.json();
        if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'This report is unavailable in the current workspace.');
        if(!abort.signal.aborted)setResource({runId,data});
      }catch(error){if(!abort.signal.aborted)setResource({runId,error:error.message});}
    })();
    return()=>abort.abort();
  },[runId,history,attempt]);
  const loaded=resource?.runId===runId?resource:null;
  const back=()=>{location.hash='factory';};
  if(loaded?.data&&!history){
    return <Suspense fallback={<main className="ops"><p role="status">Opening the mission analysis…</p></main>}>
      {house?<HouseSystem key={runId} report={loaded.data} property={property?.id===loaded.data.site.id?property:loaded.data.site}/>:replay?<GuidedFactory key={runId} run={loaded.data.run} events={loaded.data.events} agents={agents} property={property?.id===loaded.data.site.id?property:loaded.data.site}/>:<MissionReport key={runId} report={loaded.data} onBack={back}/>}
    </Suspense>;
  }
  return <main className="ops report-archive">
    <a className="report-back" href="#factory"><ArrowLeft size={15}/>Agent Factory</a>
    <h1>{history?'Mission reports':'Mission report'}</h1>
    {!loaded?<p role="status">Loading {history?'saved missions':'the recorded result'}…</p>:
      loaded.error?<section role="alert"><p>{loaded.error}</p><button className="small-outline" onClick={()=>{setResource(null);setAttempt(i=>i+1);}}>Try again</button></section>:
      loaded.data.reports?.length?<ul className="report-history">{loaded.data.reports.map(r=><li key={r.run_id}>
        <a href={reportHref(r.run_id)}><FileText size={18}/><span><strong>{r.site_name||'Site mission'}</strong><small>{dateLabel(r.completed_at)} · {r.status}</small></span><ArrowUpRight size={16}/></a>
      </li>)}</ul>:<p>Completed site missions appear here. Start a mission in Agent Factory to generate a report.</p>}
  </main>;
}
