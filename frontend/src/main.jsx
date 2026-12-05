import React,{Suspense,lazy,useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Activity,CircleHelp,LogOut,UserRound,X} from 'lucide-react';
import Home from './Home';
import {setWorkspaceScope,workspaceFetch} from './workspace-api';
import './styles.css';
import './workspace-theme.css';
import './workspace-transitions.css';
import './workspace-access-controls.css';

const loadAtlas=()=>import('./Marketplace');
const loadSurvey=()=>import('./MapSurvey');
const loadOperations=()=>import('./Operations');
const loadDashboard=()=>import('./WorkspaceDashboard');
const loadAccess=()=>import('./WorkspaceAccess');
const loadModels=()=>import('./WorkspaceModels');
const AgentChat=lazy(()=>import('./AgentChat'));
const loadLive=import.meta.glob('./LiveMission.jsx')['./LiveMission.jsx']??(async()=>({default:function OpenSurvey(){useEffect(()=>{location.replace('#map?view=neighborhood');},[]);return null;}}));
const LiveMission=lazy(loadLive);
const Marketplace=lazy(loadAtlas);
const MapSurvey=lazy(loadSurvey);
const GuidedFactory=lazy(()=>import('./FactorySiteView').then(m=>({default:m.GuidedFactory})));
const Factory=lazy(()=>loadOperations().then(module=>({default:module.Factory})));
const FactoryReportRoute=lazy(()=>import('./FactoryReportRoute'));
const Arena=lazy(()=>loadOperations().then(module=>({default:module.Arena})));
const WorkspaceDashboard=lazy(loadDashboard);
const WorkspaceAccess=lazy(loadAccess);
const WorkspaceModels=lazy(loadModels);

const screens={chat:{name:'Agent Chat',hash:'chat'},dashboard:{name:'Dashboard',hash:'dashboard'},models:{name:'3D Models',hash:'models'},market:{name:'Energy Atlas',hash:'atlas'},arena:{name:'Energy Fabric',hash:'fabric'},factory:{name:'Agent Factory',hash:'factory'}};
const workspaceNavigation=Object.values(screens);
const routes={chat:'chat',home:'home',live:'live',dashboard:'dashboard',models:'models',login:'access',signin:'access',marketplace:'market',market:'market',atlas:'market',map:'market',spacecraft:'market',assessment:'market',factory:'factory',arena:'arena',fabric:'arena',computing:'arena'};
const localSession={mode:'local',user:null,scope:'local'};
function readRoute(){
  const entry=location.hash.slice(1).split('?')[0]||'home';
  const screen=Object.hasOwn(routes,entry)?routes[entry]:'home';
  return {screen,entry,view:entry==='map'?'survey':screen};
}
function warmScreen(screen){
  const load={live:loadLive,market:loadAtlas,map:loadSurvey,dashboard:loadDashboard,models:loadModels,access:loadAccess,arena:loadOperations,factory:loadOperations}[screen];
  load?.().catch(()=>{});
}
function RouteScene({view,focusOnEntry,children}){
  const scene=useRef(null);
  useEffect(()=>{
    if(!focusOnEntry||document.activeElement!==document.body)return;
    const target=scene.current.querySelector('h1')??scene.current;
    if(!target.hasAttribute('tabindex'))target.setAttribute('tabindex','-1');
    target.focus({preventScroll:true});
  },[focusOnEntry]);
  return <div ref={scene} className="workspace-route" data-workspace-view={view} tabIndex={-1}>{children}</div>;
}
function SunMark(){return <svg viewBox="0 0 32 32" className="brand-mark" aria-hidden="true"><g stroke="currentColor" fill="none" strokeWidth="2.6">{Array.from({length:12},(_,i)=><path key={i} d="M16 1v6" transform={'rotate('+i*30+' 16 16)'}/>)}<circle cx="16" cy="16" r="5.4"/></g></svg>}
async function request(path,options){
  const res=await workspaceFetch(path,options);let body;
  if(path==='/api/session/demo'&&(res.status===404||res.status===405)){
    throw Error('This Helios server needs the guest demo update. Try again after it is updated.');
  }
  try{body=await res.json();}catch{throw Error('The energy service returned an unreadable response.');}
  if(!res.ok){
    const d=body.detail;
    const failure=Error(Array.isArray(d)?d.map(x=>x.loc.slice(1).join(' ')+': '+x.msg).join(' · '):(d||'Energy service request failed.'));
    failure.code=body.code;
    throw failure;
  }
  return body;
}
function App(){
  const [route,setRoute]=useState(readRoute),[state,setState]=useState(null),[error,setError]=useState(null),[toast,setToast]=useState(''),[about,setAbout]=useState(false);
  const [session,setSession]=useState(localSession),[sessionPending,setSessionPending]=useState(false);
  const {screen,entry,view,focusOnEntry}=route;
  const fieldSite=screen==='live';
  const currentView=useRef(view),latestState=useRef(state),aboutRef=useRef(null),timer=useRef(null),seq=useRef(0);
  const workspaceVersion=useRef(0),switchingSession=useRef(false),syncingSession=useRef(false);
  latestState.current=state;
  const refresh=useCallback(async(next)=>{const id=++seq.current;const fresh=next?.property?next:await request('/api/state');if(id===seq.current){setState(fresh);setError(null);}return fresh;},[]);
  const notify=useCallback(message=>{setToast(String(message));clearTimeout(timer.current);timer.current=setTimeout(()=>setToast(''),4200);},[]);
  useEffect(()=>{
    const onHash=()=>{
      const next=readRoute();
      const focusOnEntry=next.view!==currentView.current&&!document.activeElement?.closest('.app-header');
      setRoute({...next,focusOnEntry});
    };
    window.addEventListener('hashchange',onHash);
    if(fieldSite)return ()=>window.removeEventListener('hashchange',onHash);
    async function loadSession(){
      const requestedVersion=workspaceVersion.current;
      try {
        const active=await request('/api/session');
        if(workspaceVersion.current!==requestedVersion)return;
        setWorkspaceScope(active.scope);
        setSession(active);
        await refresh();
      } catch(e) {
        if(workspaceVersion.current===requestedVersion)setError(e);
      }
    }
    async function syncSession(){
      if(switchingSession.current||syncingSession.current)return;
      syncingSession.current=true;
      workspaceVersion.current++;
      seq.current++;
      setState(null);
      notify('The workspace session changed.');
      try{await loadSession();}finally{syncingSession.current=false;}
    }
    window.addEventListener('helios-workspace-changed',syncSession);
    loadSession();
    return()=>{window.removeEventListener('hashchange',onHash);window.removeEventListener('helios-workspace-changed',syncSession);clearTimeout(timer.current);};
  },[refresh,notify,fieldSite]);
  useLayoutEffect(()=>{
    if(currentView.current===view)return;
    currentView.current=view;
    window.scrollTo({top:0,behavior:'instant'});
  },[view]);
  useEffect(()=>{document.title=entry==='map'?'Setagaya House · Helios':screen==='live'?'Setagaya field operations · Helios':screen==='home'?'Helios · Autonomous Energy OS':(screens[screen]?.name??'Sign in')+' · Helios';},[screen,entry]);
  useEffect(()=>{if(about)aboutRef.current?.showModal();},[about]);
  const running=state?.run.status==='running';
  const watchingFactory=screen==='factory';
  const factoryParams=new URLSearchParams(location.hash.split('?')[1]);
  const followId=watchingFactory?factoryParams.get('follow'):null;
  const houseId=watchingFactory?factoryParams.get('house'):null;
  const replayId=watchingFactory?factoryParams.get('replay'):null;
  const reportId=watchingFactory?(houseId||replayId||factoryParams.get('report')):null;
  useEffect(()=>{
    if(!followId||!state?.run.id||state.run.id===followId)return;
    const abort=new AbortController();
    workspaceFetch('/api/agents/runs/'+encodeURIComponent(followId)+'/report',{signal:abort.signal})
      .then(response=>response.ok?response.json():null)
      .then(saved=>{
        if(!abort.signal.aborted&&saved?.run?.id===followId)location.replace('#factory?report='+encodeURIComponent(followId));
      }).catch(()=>{});
    return ()=>abort.abort();
  },[followId,state?.run.id]);
  useEffect(()=>{
    if(!running&&(!watchingFactory||reportId))return;
    let stopped=false, tick;
    async function poll(){
      const snapshot=latestState.current;
      const version=workspaceVersion.current;
      if(snapshot&&!switchingSession.current&&(running||!document.hidden)){
        const after=snapshot.events.at(-1)?.id??0;
        try{
          const activity=await request('/api/agents/events?after='+after);
          const {run}=activity;
          if(!stopped&&version===workspaceVersion.current&&(activity.events.length||run.id!==snapshot.run.id||
            run.status!==snapshot.run.status||run.phase!==snapshot.run.phase||run.progress!==snapshot.run.progress))await refresh();
        }catch{}
      }
      if(!stopped)tick=setTimeout(poll,running?(document.hidden?1500:450):2400);
    }
    tick=setTimeout(poll,200);
    return()=>{stopped=true;clearTimeout(tick);};
  },[running,watchingFactory,reportId,refresh]);
  function navigate(key,{replace=false}={}){
    const entryKey=key.split('?')[0];
    const hash=screens[key]?.hash??(Object.hasOwn(routes,entryKey)?key:null);
    if(!hash||location.hash==='#'+hash)return;
    const destination=hash.split('?')[0];
    warmScreen(destination==='map'?'map':routes[destination]);
    if(replace)location.replace('#'+hash);
    else location.hash=hash;
  }
  async function mutate(path,data){
    if(switchingSession.current||syncingSession.current)throw Error('Please wait for the new workspace to open.');
    const version=workspaceVersion.current;
    const result=await request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    if(version!==workspaceVersion.current)return result;
    if(path==='/api/agents/run'&&result.run){
      // The start response confirms the run. Poll for its evidence after opening the mission.
      seq.current++;
      setState(current=>({...current,run:result.run}));
    }else{
      await refresh(result);
    }
    return result;
  }
  async function changeSession(action, fields, demoDestination='dashboard'){
    if(switchingSession.current||syncingSession.current)throw Error('Please wait for the workspace to open.');
    const startingHash=location.hash;
    const startingScreen=readRoute().screen;
    switchingSession.current=true;
    setSessionPending(true);
    try{
      const active=await request('/api/session/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fields??{})});
      workspaceVersion.current++;
      seq.current++;
      setWorkspaceScope(active.scope);
      setState(null);
      setError(null);
      setSession(active);
      const version=workspaceVersion.current;
      refresh().catch(e=>{if(version===workspaceVersion.current)setError(e);});
      if(action!=='demo')navigate(action==='logout'?'home':'dashboard');
      else if(location.hash===startingHash&&(startingScreen==='home'||startingScreen==='access'))navigate(demoDestination);
      return active;
    }finally{
      switchingSession.current=false;
      setSessionPending(false);
    }
  }
  function openDemo(){
    return changeSession('demo');
  }
  async function exploreHomeSurvey(){
    const destination='map?view=3d';
    const startingHash=location.hash;
    warmScreen('map');
    try{
      const active=session.mode==='local'?await request('/api/session'):session;
      if(location.hash!==startingHash)return;
      if(active.mode==='local')await changeSession('demo',undefined,destination);
      else navigate(destination);
    }catch(e){
      notify(e.message);
    }
  }
  const demoAction=()=>openDemo().catch(e=>notify(e.message));
  const common={state,refresh,navigate,notify,mutate,entry,prepareScreen:warmScreen};
  const needsDemo=error?.code==='demo_required';
  const toastView=toast&&<div role="status" className="app-toast"><Activity size={15}/>{toast}<button onClick={()=>setToast('')} aria-label="Dismiss notification"><X size={14}/></button></div>;
  if(screen==='live')return <Suspense fallback={<main className="service-state" role="status">Opening the field site…</main>}><LiveMission mark={<SunMark/>}/></Suspense>;
  if(screen==='home')return <><RouteScene view="home" focusOnEntry={focusOnEntry}>
    <Home state={state} session={session} demoPending={sessionPending} navigation={workspaceNavigation}
      onDemo={demoAction} onExplore={exploreHomeSurvey}/>
  </RouteScene>{toastView}</>;
  if(screen==='access')return <Suspense fallback={<main className="service-state" role="status">Opening workspace access…</main>}><RouteScene view="access" focusOnEntry={focusOnEntry}><WorkspaceAccess session={session} onAuthenticate={changeSession} onDemo={openDemo}/></RouteScene></Suspense>;
  return <><header className="app-header"><div className="header-inner"><a className="brand" href="#home" aria-label="Helios home"><SunMark/><span>Helios</span></a>
    <nav className="primary-nav" aria-label="Workspace screens">{Object.entries(screens).map(([key,{name,hash}])=><a key={key} className={screen===key?'active':''} href={'#'+hash} aria-current={screen===key?'page':undefined} onPointerEnter={()=>warmScreen(key)} onFocus={()=>warmScreen(key)}>{name}</a>)}</nav>
    <div className="header-end"><span className={'connection '+(state||needsDemo?'online':'')}><i/>{state||needsDemo?'System online':error?'Offline':'Connecting'}</span>
      {session.mode==='local'?<a className="workspace-access-link" href="#login"><UserRound size={14} aria-hidden="true"/>Sign in</a>:<>
        <span className="workspace-session-label" title={session.user?.username}>{session.mode==='demo'?'Free demo':session.user?.username}</span>
        <button className="workspace-access-link" disabled={sessionPending} onClick={()=>changeSession('logout').catch(e=>notify(e.message))}><LogOut size={14} aria-hidden="true"/>{session.mode==='demo'?'Exit demo':'Sign out'}</button>
      </>}
      <button className="workspace-info" onClick={()=>setAbout(true)} aria-label="Workspace information" title="Workspace information"><CircleHelp size={17}/></button>
    </div>
  </div></header>
  <Suspense fallback={<main className="service-state" role="status">Opening {view==='survey'?'rooftop survey':screens[screen].name}…</main>}>
    {screen==='dashboard'?<RouteScene key={view} view={view} focusOnEntry={focusOnEntry}><WorkspaceDashboard state={state} session={session} onDemo={demoAction} onSignIn={()=>navigate('login')}/></RouteScene>
      :screen==='models'?<RouteScene key={view} view={view} focusOnEntry={focusOnEntry}><WorkspaceModels session={session} onDemo={demoAction}/></RouteScene>
      :state?<RouteScene key={view} view={view} focusOnEntry={focusOnEntry}>{screen==='chat'?<AgentChat key={session.scope} {...common}/>:entry==='map'?<MapSurvey {...common}/>:screen==='market'?<Marketplace {...common}/>:<div className="operations-wrap">{screen==='factory'?(reportId?<FactoryReportRoute house={Boolean(houseId)} runId={reportId} replay={Boolean(replayId)} property={state.property} agents={state.agents}/>:followId&&state.run.id===followId&&state.run.site?.id===state.property.id?<GuidedFactory key={followId} property={state.property} run={state.run} events={state.events} agents={state.agents}/>:<Factory {...common}/>):<Arena {...common}/>}</div>}</RouteScene>
      :<main className="service-state">
        <SunMark/>
        <h1>{needsDemo?'Open the free demo':error?'Can’t open workspace':'Connecting to Helios'}</h1>
        {error&&<>
          <p>{error.message}</p>
          <button className="gold-action" disabled={sessionPending} onClick={demoAction}>
            {sessionPending?'Opening demo…':'Try free demo'}
          </button>
        </>}
      </main>}
  </Suspense>
  {entry!=='map'&&<footer className="app-footer"><span><SunMark/>Helios <b>/</b> Energy OS</span><span>Local simulation workspace</span></footer>}
  {toastView}
  {about&&<dialog ref={aboutRef} className="market-dialog info-dialog" onCancel={()=>setAbout(false)}><div className="dialog-head"><h2>Helios workspace</h2><button onClick={()=>setAbout(false)} aria-label="Close workspace information"><X size={18}/></button></div><p>This local Energy OS models distributed solar generation, household demand, storage, and flexible GPU jobs.</p><dl className="data-rows"><div><dt>Agent mode</dt><dd>{state?.mode||'Connecting'}</dd></div><div><dt>Infrastructure</dt><dd>Simulated</dd></div><div><dt>Selected market</dt><dd>{state?.property?.city||'—'}</dd></div><div><dt>Solar resource</dt><dd>{state?.property?.source||'—'}</dd></div></dl></dialog>}
  </>;
}
createRoot(document.getElementById('root')).render(<App/>);
