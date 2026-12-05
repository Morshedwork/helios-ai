import {useCallback, useEffect, useRef, useState} from 'react';

const storedRun='helios.field-mission.v1';
const root='/api/hackathon';
const terminal=status=>status==='complete'||status==='failed';

async function read(path,options) {
  const response=await fetch(root+path,{cache:'no-store',...options});
  if(response.status===204)return null;
  const data=await response.json().catch(()=>null);
  if(!response.ok||!data){
    const error=new Error(data?.detail||'The mission service could not return a run.');
    error.status=response.status;
    throw error;
  }
  return data;
}

function savedRun(value) {
  try {
    if(value===undefined)return sessionStorage.getItem(storedRun);
    if(value)sessionStorage.setItem(storedRun,value);
    else sessionStorage.removeItem(storedRun);
  } catch { /* The live session also works without browser storage. */ }
  return null;
}

export default function useLiveMission() {
  const [mission,setMission]=useState(null),[error,setError]=useState(''),[pending,setPending]=useState('');
  const [attempt,setAttempt]=useState(0);
  const current=useRef(null),generation=useRef(0),submitting=useRef(false);
  const accept=useCallback(next=>{
    current.current=next; setMission(next); setError('');
  },[]);

  useEffect(()=>{
    const controller=new AbortController();
    const signal=controller.signal;
    const revision=++generation.current;
    setPending('connect');setError('');
    async function connect(){
      let next;
      const id=savedRun();
      if(id){
        try{next=await read('/'+encodeURIComponent(id),{signal});}
        catch(e){if(e.status!==404)throw e;savedRun(null);}
      }
      if(!next)next=await read('?surveyed=true',{method:'POST',signal});
      if(!signal.aborted&&generation.current===revision){savedRun(next.id);accept(next);}
    }
    connect().catch(e=>{if(!signal.aborted)setError(e.message);})
      .finally(()=>{if(!signal.aborted)setPending('');});
    return ()=>{controller.abort();generation.current++;};
  },[attempt,accept]);

  const id=mission?.id;
  const done=terminal(mission?.status);
  useEffect(()=>{
    if(!id||done)return;
    const controller=new AbortController();
    let timer,active=false;
    async function poll(){
      if(active||controller.signal.aborted)return;
      active=true;clearTimeout(timer);
      const run=current.current,revision=generation.current;
      try{
        if(run?.id===id&&!document.hidden&&!submitting.current){
          const params=new URLSearchParams({after:run.events.length,status:run.status});
          const next=await read('/'+encodeURIComponent(id)+'?'+params,{signal:controller.signal});
          if(next&&revision===generation.current&&!controller.signal.aborted)accept(next);
        }
      }catch(e){
        if(!controller.signal.aborted&&revision===generation.current)setError(e.message);
      }finally{
        active=false;
        if(!controller.signal.aborted){
          const idle=current.current?.status.startsWith('awaiting');
          timer=setTimeout(poll,document.hidden?4000:idle?2300:500);
        }
      }
    }
    timer=setTimeout(poll,180);
    const visible=()=>{if(!document.hidden)poll();};
    document.addEventListener('visibilitychange',visible);
    return ()=>{controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
  },[id,done,accept]);

  const act=useCallback(async action=>{
    const run=current.current;
    if(!run||submitting.current)return false;
    submitting.current=true;const revision=++generation.current;
    setPending(action);setError('');
    try{
      const next=await read('/'+encodeURIComponent(run.id)+'/'+action,{method:'POST'});
      if(revision!==generation.current)return false;
      accept(next);return true;
    }catch(e){
      if(revision===generation.current)setError(e.message);
      return false;
    }finally{
      submitting.current=false;
      if(revision===generation.current)setPending('');
    }
  },[accept]);

  function connectAgain(fresh=false){
    if(fresh)savedRun(null);
    generation.current++;current.current=null;setMission(null);setError('');setAttempt(n=>n+1);
  }
  return {mission,error,pending,act,connectAgain};
}
