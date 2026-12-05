import React,{Suspense,lazy,useCallback,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Activity,CircleHelp,X} from 'lucide-react';
import Home from './Home';
import './styles.css';
import './workspace-theme.css';

const Marketplace=lazy(()=>import('./Marketplace'));
const Factory=lazy(()=>import('./Operations').then(module=>({default:module.Factory})));
const Arena=lazy(()=>import('./Operations').then(module=>({default:module.Arena})));

const screens={market:{name:'Energy Atlas',hash:'atlas'},arena:{name:'Energy Fabric',hash:'fabric'},factory:{name:'Agent Factory',hash:'factory'}};
const routeName=()=>location.hash.slice(1).split('?')[0]||'home';
const readRoute=()=>({home:'home',marketplace:'market',market:'market',atlas:'market',map:'market',spacecraft:'market',assessment:'market',factory:'factory',arena:'arena',fabric:'arena',computing:'arena'}[routeName()]||'home');
function SunMark(){return <svg viewBox="0 0 32 32" className="brand-mark" aria-hidden="true"><g stroke="currentColor" fill="none" strokeWidth="2.6">{Array.from({length:12},(_,i)=><path key={i} d="M16 1v6" transform={'rotate('+i*30+' 16 16)'}/>)}<circle cx="16" cy="16" r="5.4"/></g></svg>}
async function request(path,options){
  const res=await fetch(path,options);let body;
  try{body=await res.json();}catch{throw Error('The energy service returned an unreadable response.');}
  if(!res.ok){const d=body.detail;throw Error(Array.isArray(d)?d.map(x=>x.loc.slice(1).join(' ')+': '+x.msg).join(' · '):(d||'Energy service request failed.'));}
  return body;
}
function App(){
  const [screen,setScreen]=useState(readRoute),[entry,setEntry]=useState(routeName),[state,setState]=useState(null),[error,setError]=useState(''),[toast,setToast]=useState(''),[about,setAbout]=useState(false);
  const aboutRef=useRef(null),timer=useRef(null),seq=useRef(0);
  const refresh=useCallback(async(next)=>{const id=++seq.current;const fresh=next?.property?next:await request('/api/state');if(id===seq.current){setState(fresh);setError('');}return fresh;},[]);
  const notify=useCallback(message=>{setToast(String(message));clearTimeout(timer.current);timer.current=setTimeout(()=>setToast(''),4200);},[]);
  useEffect(()=>{const onHash=()=>{setScreen(readRoute());setEntry(routeName());window.scrollTo({top:0,behavior:'instant'});};window.addEventListener('hashchange',onHash);refresh().catch(e=>setError(e.message));return()=>{window.removeEventListener('hashchange',onHash);clearTimeout(timer.current);};},[refresh]);
  useEffect(()=>{document.title=screen==='home'?'Helios · Autonomous Energy OS':screens[screen].name+' · Helios';},[screen]);
  useEffect(()=>{if(about)aboutRef.current?.showModal();},[about]);
  const running=state?.run.status==='running';
  useEffect(()=>{
    if(!running)return;
    let stopped=false, tick;
    async function poll(){
      try{await refresh();}catch{}
      if(!stopped)tick=setTimeout(poll,650);
    }
    tick=setTimeout(poll,400);
    return()=>{stopped=true;clearTimeout(tick);};
  },[running,refresh]);
  function navigate(key){const hash=screens[key]?.hash??(key==='computing'?'computing':null);if(hash)location.hash=hash;}
  async function mutate(path,data){const result=await request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});await refresh(result);return result;}
  const common={state,refresh,navigate,notify,mutate,entry};
  if(screen==='home')return <Home state={state} onExplore={()=>{location.hash='assessment';}}/>;
  return <><header className="app-header"><div className="header-inner"><a className="brand" href="#home" aria-label="Helios home"><SunMark/><span>Helios</span></a>
    <nav className="primary-nav" aria-label="Workspace screens">{Object.entries(screens).map(([key,{name,hash}])=><a key={key} className={screen===key?'active':''} href={'#'+hash} aria-current={screen===key?'page':undefined}>{name}</a>)}</nav>
    <div className="header-end"><span className={'connection '+(state?'online':'')}><i/>{state?'System online':error?'Offline':'Connecting'}</span><button className="workspace-info" onClick={()=>setAbout(true)} aria-label="Workspace information" title="Workspace information"><CircleHelp size={17}/></button></div>
  </div></header>
  {state?<Suspense fallback={<main className="service-state" role="status">Opening {screens[screen].name}…</main>}>{screen==='market'?<Marketplace {...common}/>:<div className="operations-wrap">{screen==='factory'?<Factory {...common}/>:<Arena {...common}/>}</div>}</Suspense>:<main className="service-state"><SunMark/><h1>{error?'Energy service unavailable':'Connecting to Helios'}</h1>{error&&<><p>{error}</p><button className="gold-action" onClick={()=>refresh().catch(e=>setError(e.message))}>Retry connection</button></>}</main>}
  <footer className="app-footer"><span><SunMark/>Helios <b>/</b> Energy OS</span><span>Local simulation workspace</span></footer>
  {toast&&<div role="status" className="app-toast"><Activity size={15}/>{toast}<button onClick={()=>setToast('')} aria-label="Dismiss notification"><X size={14}/></button></div>}
  {about&&<dialog ref={aboutRef} className="market-dialog info-dialog" onCancel={()=>setAbout(false)}><div className="dialog-head"><h2>Helios workspace</h2><button onClick={()=>setAbout(false)} aria-label="Close workspace information"><X size={18}/></button></div><p>This local Energy OS models distributed solar generation, household demand, storage, and flexible GPU jobs.</p><dl className="data-rows"><div><dt>Agent mode</dt><dd>{state?.mode||'Connecting'}</dd></div><div><dt>Infrastructure</dt><dd>Simulated</dd></div><div><dt>Selected market</dt><dd>{state?.property?.city||'—'}</dd></div><div><dt>Solar resource</dt><dd>{state?.property?.source||'—'}</dd></div></dl></dialog>}
  </>;
}
createRoot(document.getElementById('root')).render(<App/>);
