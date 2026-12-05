import React,{lazy,Suspense,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ArrowDown,ArrowUpRight,Cpu,Globe2,Layers3,Pause,Play,RotateCcw,Workflow} from 'lucide-react';
import {drawSpacecraft} from './spacecraft';
import {createGlobeSurface} from './earth-surface';
import {defaultCity,siteCoordinates} from './study-sites';
import HomeNavigation from './HomeNavigation';
import './home.css';
import './flight.css';

let geography;
function landMask(){
  if(!geography)geography=fetch('/assets/world.geojson').then(r=>r.json()).then(world=>{
    const canvas=document.createElement('canvas');canvas.width=720;canvas.height=360;const c=canvas.getContext('2d',{willReadFrequently:true});c.fillStyle='#111';
    for(const f of world.features)for(const polygon of f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates){
      c.beginPath();for(const ring of polygon){ring.forEach(([x,y],i)=>{const u=(x+180)*2,v=(90-y)*2;i?c.lineTo(u,v):c.moveTo(u,v);});c.closePath();}c.fill('evenodd');
    }return c.getImageData(0,0,720,360).data;
  });return geography;
}
const clamp=x=>Math.max(0,Math.min(1,x)),smooth=(a,b,x)=>{const v=clamp((x-a)/(b-a));return v*v*(3-2*v);};
const lerp=(a,b,t)=>a+(b-a)*t;
const FlightStage=lazy(()=>import('./FlightStage'));
const HackathonMission=lazy(()=>import('./HackathonMission'));
function HeliosSymbol(){
  return <svg viewBox="0 0 32 32" aria-hidden="true"><g stroke="currentColor" fill="none" strokeWidth="2.6">{Array.from({length:12},(_,i)=><path key={i} d="M16 1v6" transform={'rotate('+i*30+' 16 16)'}/>)}<circle cx="16" cy="16" r="5.4"/></g></svg>;
}

function HalftoneSpace({paused,progressRef,property,groundReady}){
  const ref=useRef(null),settings=useRef(null);settings.current={paused,property,groundReady};
  useEffect(()=>{
    const el=ref.current,ctx=el.getContext('2d'),field=document.createElement('canvas'),f=field.getContext('2d',{willReadFrequently:true});
    let w=1,h=1,step=4,row=7,cols=1,rows=1,seed=[],land,raf,t=0,prev=0,visible=true,dragging=false,lastX=0,longitude=0,dirty=true,closed=false,previousProgress=-1,previousSite;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    function resize(){w=el.clientWidth;h=el.clientHeight;const dpr=Math.min(2,devicePixelRatio||1);el.width=Math.round(w*dpr);el.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);
      step=Math.max(3.3,w/310);row=step*1.65;cols=Math.ceil(w/step);rows=Math.ceil(h/row);field.width=cols;field.height=rows;
      seed=Array.from({length:cols*rows},(_,i)=>{const v=Math.sin(i*127.1+Math.floor(i/cols)*311.7)*43758.545;return v-Math.floor(v)});dirty=true;
    }const resizeObserver=new ResizeObserver(resize);resizeObserver.observe(el);resize();
    const watch=new IntersectionObserver(entries=>{visible=entries[0].isIntersecting});watch.observe(el);
    landMask().then(mask=>{if(!closed){land=mask;dirty=true}}).catch(()=>{});
    let surface=null,textureRequested=false;
    function render(now){
      raf=requestAnimationFrame(render);const moving=!settings.current.paused&&!reduced.matches;
      const currentProgress=progressRef.current;
      const progress=Math.min(currentProgress,.521);
      if(previousSite!==settings.current.property){dirty=true;previousSite=settings.current.property;}
      if(progress>.075&&!textureRequested){
        textureRequested=true;
        createGlobeSurface(w<740?340:544).then(draw=>{if(!closed){surface=draw;dirty=true;el.dataset.surface='nasa-blue-marble';}}).catch(()=>{});
      }
      if((currentProgress>.525&&settings.current.groundReady)||!visible||document.hidden||now-prev<34||(!moving&&!dirty&&Math.abs(progress-previousProgress)<.00001))return;
      previousProgress=progress;
      if(moving)t+=Math.min(.10,(now-prev)/1000);prev=now;dirty=false;
      if(cols<2||rows<2)return;
      const portrait=w<740,a=t*Math.PI/18,arrival=smooth(.012,.15,progress),pass=smooth(.19,.405,progress),approach=smooth(.28,.515,progress);
      const sx=w*lerp(lerp(portrait?.155:.162,portrait?.46:.66,arrival),portrait?.84:.84,pass)+Math.sin(a)*w*.012;
      const sy=h*lerp(lerp(portrait?.68:.575,portrait?.59:.46,arrival),portrait?.48:.20,pass)+Math.cos(a*.85)*h*.012;
      const shipScale=w*(portrait?.00565:.00485)*lerp(1,portrait?.81:.74,arrival)*lerp(1,.09,pass);
      const eye=.38+Math.sin(a*.81)*.26+longitude*.15+arrival*.54-pass*.41;
      f.setTransform(1,0,0,1,0,0);f.fillStyle='#fff';f.fillRect(0,0,cols,rows);
      f.save();f.scale(1/step,1/row);drawSpacecraft(f,{x:sx,y:sy,scale:shipScale,yaw:eye,pitch:-.47+.14*Math.sin(a+.4)+arrival*.35,roll:.42+Math.sin(a+.7)*.08+arrival*.38-pass*.52,tracking:.30+.32*Math.sin(a-.2)+.78*arrival,mono:true});f.restore();
      const ship=f.getImageData(0,0,cols,rows).data;
      const site=siteCoordinates(settings.current.property?.city,settings.current.property?.coordinates),lat0=site[0]*Math.PI/180,lon0=site[1]*Math.PI/180;
      const radius=Math.min(w*(portrait?.34:.235),h*(portrait?.31:.423))*lerp(1,.86,arrival)*lerp(1,3.85,approach);
      const targetLock=smooth(.21,.35,progress);
      const ex=w*lerp(lerp(portrait?1.025:.969,portrait?.84:.90,arrival),portrait?.55:.73,targetLock),ey=h*lerp(lerp(portrait?.705:.573,portrait?.674:.614,arrival),portrait?.64:.53,targetLock);
      const angle=lon0+(.19+Math.sin(a*.6)*.055+longitude)*(1-targetLock),co=Math.cos(angle),si=Math.sin(angle),tilt=lat0+(-.07+.015*Math.sin(a))*(1-targetLock),ct=Math.cos(tilt),st=Math.sin(tilt),invr=1/radius;
      const surfaceOpacity=surface?smooth(.14,.31,progress):0;
      const bins=[[],[],[],[]];const tick=Math.floor(t*6.5);
      for(let j=0;j<rows;j++){
        const y=(j+.5)*row,ny=(ey-y)*invr;const phase=(tick+j*37)%151;
        const slide=phase===0&&moving?Math.sin(tick+j)*step*.9:0;
        for(let i=0;i<cols;i++){const x=(i+.5)*step,idx=j*cols+i,noise=seed[idx],nx=(x-ex)*invr;
          let strength=clamp((1-ship[idx*4]/255-.07)/.77);
          const disk=nx*nx+ny*ny;
          if(disk<1){
            const nz=Math.sqrt(1-disk),ly=ny*ct+nz*st,lz=nz*ct-ny*st;
            const wx=nx*co+lz*si,wz=lz*co-nx*si,lat=Math.asin(Math.max(-1,Math.min(1,ly))),lon=Math.atan2(wx,wz);
            const sampleX=Math.min(719,Math.max(0,Math.floor((lon/Math.PI+1)*360))),sampleY=Math.min(359,Math.max(0,Math.floor((.5-lat/Math.PI)*360)));
            const continent=land?land[(sampleY*720+sampleX)*4+3]/255:0;
            const incidence=clamp(.52+(-nx*.68+ny*.43+nz*.35)*.58);
            let earth=.06+.28*(1-incidence)+continent*(.23+.58*(1-incidence))+.20*Math.pow(1-nz,2.5);
            const grid=Math.min(Math.abs(Math.sin(lon*12)),Math.abs(Math.sin(lat*12)));
            if(grid<.042)earth+=.12;
            strength=Math.max(strength,clamp(earth*(.92+noise*.11))*(1-.95*surfaceOpacity));
          }else if(disk<1+.015*150/radius){strength=Math.max(strength,.32*(1-surfaceOpacity));}
          strength*=.94+.06*Math.sin(t*1.9+noise*15);
          const center=Math.abs(x/w-.5);
          strength*=lerp(smooth(portrait?.045:.105,portrait?.155:.235,center),1,arrival);
          if(!portrait&&y>h*.224&&y<h*.424)strength*=lerp(smooth(.218,.306,center),1,arrival);
          if(portrait&&y<h*.49)strength*=smooth(.36,.49,y/h);
          if(!portrait)strength*=lerp(1,smooth(.36,.54,x/w),arrival);
          const level=strength>.79?3:strength>.49?2:strength>.27?1:strength>.115?0:-1;
          if(level>=0)bins[level].push(x+slide,y);
        }
      }
      ctx.clearRect(0,0,w,h);
      if(surfaceOpacity>0){
        ctx.save();
        ctx.globalAlpha=surfaceOpacity;
        ctx.drawImage(surface(angle,tilt),ex-radius,ey-radius,radius*2,radius*2);
        ctx.globalAlpha=1;
        // Leave a quiet margin around the chapter text as Earth fills the viewport.
        const veil=portrait?ctx.createLinearGradient(0,h*.33,0,h*.51):ctx.createLinearGradient(w*.32,0,w*.57,0);
        veil.addColorStop(0,'transparent');veil.addColorStop(1,'#fff');
        ctx.globalCompositeOperation='destination-in';ctx.fillStyle=veil;ctx.fillRect(0,0,w,h);
        ctx.restore();
      }
      ctx.fillStyle='#202421';
      bins.forEach((points,i)=>{const radius=step*[.14,.25,.375,.476][i];ctx.beginPath();for(let j=0;j<points.length;j+=2){ctx.moveTo(points[j]+radius,points[j+1]);ctx.arc(points[j],points[j+1],radius,0,Math.PI*2);}ctx.fill();});
      if(progress>.125){
        const vx=Math.sin(lon0-angle)*Math.cos(lat0),vz=Math.cos(lon0-angle)*Math.cos(lat0),vy=Math.sin(lat0)*ct-vz*st;
        const gx=ex+vx*radius,gy=ey-vy*radius,opacity=smooth(.125,.21,progress);
        const startX=sx+shipScale*3,startY=sy+shipScale*5;
        ctx.save();ctx.globalAlpha=opacity;
        if(progress<.43){const beam=ctx.createLinearGradient(startX,startY,gx,gy);beam.addColorStop(0,'rgba(87,109,89,0)');beam.addColorStop(1,'rgba(87,109,89,.13)');ctx.fillStyle=beam;ctx.beginPath();ctx.moveTo(startX,startY);ctx.lineTo(gx-12,gy-4);ctx.lineTo(gx+12,gy+4);ctx.closePath();ctx.fill();
          ctx.strokeStyle='rgba(56,73,61,.53)';ctx.setLineDash([2,5]);ctx.lineWidth=.8;ctx.beginPath();ctx.moveTo(startX,startY);ctx.lineTo(gx,gy);ctx.stroke();ctx.setLineDash([]);
          const u=(t*.42+progress*3)%1;ctx.fillStyle='#4b6458';ctx.beginPath();ctx.arc(lerp(startX,gx,u),lerp(startY,gy,u),2,0,Math.PI*2);ctx.fill();}
        ctx.strokeStyle=surfaceOpacity>.5?'#f4f5e7':'#4d6655';ctx.lineWidth=1;ctx.beginPath();ctx.arc(gx,gy,7+.8*Math.sin(t*2),0,Math.PI*2);ctx.stroke();
        ctx.fillStyle='#263c2f';ctx.beginPath();ctx.arc(gx,gy,2.4,0,Math.PI*2);ctx.fill();
        ctx.font='10px monospace';const label=(settings.current.property?.city||defaultCity).toUpperCase();const width=ctx.measureText(label).width;ctx.fillStyle='rgba(247,247,244,.92)';ctx.fillRect(gx+11,gy-9,width+12,17);ctx.fillStyle='#434f45';ctx.fillText(label,gx+16,gy+3);
        ctx.restore();
      }
    }
    const down=e=>{dragging=true;lastX=e.clientX;el.setPointerCapture(e.pointerId);};
    const move=e=>{if(dragging){longitude+=(e.clientX-lastX)*.008;lastX=e.clientX;dirty=true;}};
    const up=()=>dragging=false;
    const key=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){longitude+=e.key==='ArrowLeft'?-.15:.15;dirty=true;e.preventDefault();}};
    el.addEventListener('pointerdown',down);el.addEventListener('pointermove',move);el.addEventListener('pointerup',up);el.addEventListener('pointercancel',up);el.addEventListener('keydown',key);render(performance.now());
    return()=>{closed=true;cancelAnimationFrame(raf);resizeObserver.disconnect();watch.disconnect();el.removeEventListener('pointerdown',down);el.removeEventListener('pointermove',move);el.removeEventListener('pointerup',up);el.removeEventListener('pointercancel',up);el.removeEventListener('keydown',key);};
  },[]);
  return <canvas ref={ref} className="home-space" tabIndex={0} aria-label="Interactive dot-matrix rendering of a three-dimensional solar-powered satellite and Earth. Drag or use the arrow keys to rotate." role="img"/>;
}

const chapterStops=[0,.16,.34,.50,.645,.765,.885,.993];
const chapterNames=['Home','Spacecraft','Region','District','Rooftop','Storage','Compute','Network'];
const cutovers=[0,.095,.269,.466,.591,.717,.829,.956];
const guidedTravel=[0,2100,2750,2300,2300,1900,2000,2000];
const guidedHold=1750;
const format=(value,digits=1)=>Number.isFinite(value)?value.toLocaleString('en-US',{maximumFractionDigits:digits}):'—';

function chaptersFor(state){
  const site=state?.property,network=state?.network,plan=network?.optimized,summary=plan?.summary;
  const storageHour=plan?.hours?.reduce((best,row)=>!best||Math.max(row.charge,row.discharge)>Math.max(best.charge,best.discharge)?row:best,null);
  const coord=site?.coordinates;
  return [
    null,
    {label:'Orbital observer',title:'Follow the satellite.',body:'Solar wings turn on their booms as the optical instrument sweeps toward the ground site.',measure:['Observation target',site?.city||'—'],link:['Inspect spacecraft','spacecraft']},
    {label:'Regional resource',title:site?.city?site.city+' from above.':'Regional resource.',body:'NASA Blue Marble shows the terrain. Hourly sunlight and temperature observations drive the solar estimate.',measure:['Ground coordinates',coord?format(coord[0],4)+'° N · '+format(coord[1],4)+'° E':'—'],link:['View resource data','atlas']},
    {label:'Neighborhood',title:(site?.neighborhood||'The neighborhood')+'.',body:'Street geometry and building outlines bring the orbital view down to a single neighborhood.',measure:['Source geometry','OpenStreetMap'],link:['Explore the map','map']},
    {label:'Roof assessment',title:'Measure the roof.',body:'Usable surface determines panel count. Regional sunlight and system losses determine the hourly yield.',measure:['Estimated daily generation',format(site?.daily_generation_kwh,2)+' kWh'],link:['Inspect the calculation','assessment']},
    {label:'Shared storage',title:'Store the surplus.',body:'Three batteries absorb eligible surplus and dispatch it within charge, loss, and feeder limits.',measure:[storageHour?'Stored at '+String(storageHour.hour).padStart(2,'0')+':00':'Stored energy',format(storageHour?.soc,2)+' kWh'],link:['Inspect storage','fabric']},
    {label:'Energy-aware computing',title:'Time the compute.',body:'Flexible GPU jobs move into available solar hours while the scheduler checks their deadlines.',measure:['Scheduled work',format(summary?.gpu_hours,1)+' GPU-hours'],link:['Inspect the queue','computing']},
    {label:'Verified dispatch',title:'One energy system.',body:'Trace the operating policy through independent tests, fault diagnosis, repair, and deployment.',measure:['Deployed policy',state?.factory?.deployed_version||'Awaiting verification'],link:['Enter Agent Factory','factory']}
  ];
}

export default function Home({onExplore,onDemo,demoPending,session,state,navigation}){
  const root=useRef(null),sticky=useRef(null),progress=useRef(0),chapterId=useRef(0),controls=useRef(null);
  const [paused,setPaused]=useState(false),[chapter,setChapter]=useState(0),[surfaceReady,setSurfaceReady]=useState(false);
  const [groundReady,setGroundReady]=useState(false),[playback,setPlayback]=useState('idle');
  const [missionOpen,setMissionOpen]=useState(false),[missionScene,setMissionScene]=useState(null);
  const data=chaptersFor(state),article=data[chapter];
  const travel=index=>controls.current?.travel(index);
  const togglePlayback=()=>controls.current?.togglePlayback();
  function launchMission(){
    controls.current?.beginMission();
    setMissionOpen(true);
  }
  function closeMission(){
    controls.current?.endMission();
    setMissionOpen(false);
    setMissionScene(null);
  }
  function missionUpdate(value,next){
    if(value!==null)controls.current?.missionProgress(value);
    if(next)setMissionScene(next);
  }
  useEffect(()=>{
    if(!missionOpen)return;
    const before=document.body.style.overflow;
    document.body.style.overflow='hidden';
    return()=>{document.body.style.overflow=before;};
  },[missionOpen]);
  useLayoutEffect(()=>{
    const rootNode=root.current,stage=sticky.current;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    let frame=0,linkFrame=0,flightFrame=0,pauseTimer=0,loaded=false,playing=false;
    let expectedScroll=null,missionDriving=false;
    const distance=()=>Math.max(1,rootNode.offsetHeight-Math.max(stage.offsetHeight,window.innerHeight));
    function seek(value){
      expectedScroll=rootNode.getBoundingClientRect().top+window.scrollY+value*distance();
      window.scrollTo({top:expectedScroll,behavior:'instant'});
      schedule();
    }
    function preloadSurface(){
      if(loaded)return;
      loaded=true;setSurfaceReady(true);
    }
    function stop(status='idle'){
      playing=false;expectedScroll=null;
      cancelAnimationFrame(flightFrame);flightFrame=0;
      clearTimeout(pauseTimer);pauseTimer=0;
      setPlayback(status);
    }
    function flyTo(index,guided,onArrival){
      const from=clamp(-rootNode.getBoundingClientRect().top/distance()),to=chapterStops[index];
      const travelDistance=Math.abs(to-from);
      if(reduced.matches||travelDistance<.001){seek(to);onArrival?.();return;}
      const duration=guided?guidedTravel[index]*Math.min(1,Math.max(.43,travelDistance/(to-chapterStops[index-1])))
        :Math.min(1500,440+travelDistance*1150);
      let start=null;
      function fly(now){
        if(start===null)start=now;
        const elapsed=clamp((now-start)/duration);
        const easing=.5-.5*Math.cos(Math.PI*elapsed);
        seek(lerp(from,to,easing));
        if(elapsed<1)flightFrame=requestAnimationFrame(fly);
        else{flightFrame=0;onArrival?.();}
      }
      flightFrame=requestAnimationFrame(fly);
    }
    function nextChapter(){
      if(!playing)return;
      const current=clamp(-rootNode.getBoundingClientRect().top/distance());
      const next=chapterStops.findIndex(stop=>stop>current+.002);
      if(next<0){stop('finished');return;}
      flyTo(next,true,()=>{
        if(next===chapterStops.length-1){stop('finished');return;}
        pauseTimer=window.setTimeout(nextChapter,guidedHold);
      });
    }
    function interrupt(){
      if(playing||flightFrame)stop(playing?'paused':'idle');
    }
    function scroll(){
      if(expectedScroll!==null&&Math.abs(window.scrollY-expectedScroll)>3)interrupt();
      schedule();
    }
    function scrollKey(event){
      if(!['ArrowDown','ArrowUp','PageUp','PageDown','Home','End',' '].includes(event.key))return;
      if(event.key===' '&&event.target.closest?.('button,a,input,textarea,select'))return;
      interrupt();
    }
    function visibility(){if(document.hidden)interrupt();}
    controls.current={
      beginMission(){stop();seek(0);missionDriving=true;preloadSurface();},
      missionProgress(value){if(missionDriving)present(value);},
      endMission(){missionDriving=false;seek(0);},
      travel(index){stop();flyTo(index,false);},
      togglePlayback(){
        if(playing){stop('paused');return;}
        stop('playing');
        if(progress.current>=chapterStops.at(-1)-.002)seek(0);
        playing=true;preloadSurface();nextChapter();
      },
    };
    function openChapter(){
      const [page,query]=location.hash.slice(1).split('?');
      const name=new URLSearchParams(query).get('chapter');
      const index=page==='home'&&name?chapterNames.findIndex(label=>label.toLowerCase()===name.toLowerCase()):-1;
      if(index<0)return;
      cancelAnimationFrame(linkFrame);
      linkFrame=requestAnimationFrame(()=>{stop();seek(chapterStops[index]);});
    }
    function measure(){
      frame=0;
      if(!missionDriving)present(clamp(-rootNode.getBoundingClientRect().top/distance()));
    }
    function present(t){
      progress.current=t;
      const index=cutovers.reduce((last,stop,i)=>t>=stop?i:last,0);
      if(chapterId.current!==index){
        stage.dataset.flightDirection=index>chapterId.current?'forward':'backward';
        chapterId.current=index;setChapter(index);
      }
      if(t>.18)preloadSurface();
      stage.style.setProperty('--intro-opacity',String(1-smooth(.015,.087,t)));
      stage.style.setProperty('--intro-rise',String(-65*smooth(0,.12,t))+'px');
      stage.style.setProperty('--space-opacity',String(1-smooth(.445,.526,t)));
      stage.style.setProperty('--ground-opacity',String(smooth(.432,.523,t)));
      stage.style.setProperty('--orbit-vignette',String(smooth(.065,.245,t)));
      stage.style.setProperty('--route-progress',String(t));
    }
    function schedule(){if(!frame)frame=requestAnimationFrame(measure);}
    const observer=new ResizeObserver(schedule);observer.observe(rootNode);observer.observe(stage);
    window.addEventListener('scroll',scroll,{passive:true});window.addEventListener('resize',schedule);window.addEventListener('hashchange',openChapter);
    window.addEventListener('wheel',interrupt,{passive:true});window.addEventListener('touchmove',interrupt,{passive:true});
    window.addEventListener('keydown',scrollKey);document.addEventListener('visibilitychange',visibility);reduced.addEventListener('change',interrupt);
    measure();openChapter();
    return()=>{
      controls.current=null;observer.disconnect();cancelAnimationFrame(frame);cancelAnimationFrame(linkFrame);cancelAnimationFrame(flightFrame);clearTimeout(pauseTimer);
      window.removeEventListener('scroll',scroll);window.removeEventListener('resize',schedule);window.removeEventListener('hashchange',openChapter);
      window.removeEventListener('wheel',interrupt);window.removeEventListener('touchmove',interrupt);window.removeEventListener('keydown',scrollKey);
      document.removeEventListener('visibilitychange',visibility);reduced.removeEventListener('change',interrupt);
    };
  },[]);
  const guideLabel={idle:'Play guided flight',playing:'Pause guided flight',paused:'Resume guided flight',finished:'Replay guided flight'}[playback];
  const GuideIcon=playback==='playing'?Pause:playback==='finished'?RotateCcw:Play;
  const guideControl=<button type="button" className="flight-guide" onClick={togglePlayback}><GuideIcon size={13} aria-hidden="true"/>{guideLabel}</button>;
  const visualState=missionOpen&&missionScene?.property?{...state,property:missionScene.property,network:missionScene.network}:state;
  return <main className="flight-journey" ref={root}>
    <div className={'home-page flight-sticky '+(chapter?'in-flight':'at-home')+(missionOpen?' hackathon-scene':'')+(missionScene?.cloudy?' hackathon-cloudy':'')} ref={sticky} data-flight-chapter={chapterNames[chapter].toLowerCase()} data-ground-ready={groundReady} data-motion-paused={paused}>
      <div className="flight-orbital-layer" aria-hidden={chapter>=3} inert={chapter>=3?'':undefined}><HalftoneSpace paused={paused||missionScene?.paused} progressRef={progress} property={visualState?.property} groundReady={groundReady}/></div>
      {surfaceReady&&<div className="flight-ground-layer" aria-hidden={chapter<3} inert={chapter<3?'':undefined}><Suspense fallback={null}><FlightStage progressRef={progress} state={visualState} paused={paused||missionScene?.paused} inspection={missionScene?.inspection} cinematic={missionOpen} onReady={()=>setGroundReady(true)}/></Suspense></div>}
      {!missionOpen&&<>
      <HomeNavigation brand={<HeliosSymbol/>} links={navigation} onHome={()=>travel(0)} onDemo={onDemo} demoPending={demoPending} session={session}/>
      <div className="home-copy" aria-hidden={chapter>0} inert={chapter>0?'':undefined}>
        <h1><span>Building the energy infrastructure</span>{' '}for the intelligence era.</h1>
        <p>An autonomous energy operating system for rooftop solar, battery storage, and AI computing.</p>
        <div className="home-cta home-mission-cta">
          <button className="home-launch" onClick={()=>{location.hash='live';}}>Launch Autonomous Mission <ArrowUpRight size={15}/></button>
          <div><button className="home-inspect" onClick={onExplore} disabled={demoPending}>
            {demoPending?'Opening survey…':'Explore in 3D'} <ArrowUpRight size={15} aria-hidden="true"/>
          </button><button className="home-inspect" onClick={launchMission}>Play 2-minute mission <Play size={13} aria-hidden="true"/></button></div>
        </div>
      </div>
      {article&&<section className="flight-editorial" key={chapter} aria-label={article.label}>
        <span className="flight-section-label"><i/>{article.label}</span><h2>{article.title}</h2><p>{article.body}</p>
        <dl><dt>{article.measure[0]}</dt><dd>{article.measure[1]}</dd></dl>
        <a className="flight-open" href={'#'+article.link[1]}>{article.link[0]} <ArrowUpRight size={14}/></a>
      </section>}
      {!chapter&&<div className="home-bottom"><div className="home-tools"><a href="#map?view=neighborhood"><Globe2/>Tokyo neighborhood</a><a href="#fabric"><Layers3/>Energy digital twin</a><a href="#computing"><Cpu/>Compute scheduling</a><a href="#factory"><Workflow/>Policy verification</a></div></div>}
      <div className="flight-start-actions">{!chapter&&<button type="button" className="start-descent" onClick={()=>travel(1)}><ArrowDown size={13} aria-hidden="true"/>Scroll to fly</button>}{guideControl}</div>
      {chapter>0&&<div className="flight-nav-wrap"><div className="flight-nav-line" aria-hidden="true"><i/></div><nav aria-label="Flight chapters" className="flight-nav">{chapterNames.map((name,i)=><button aria-label={'Fly to '+name.toLowerCase()} title={name} key={name} aria-current={i===chapter?'step':undefined} onClick={()=>travel(i)}><i/><span>{name}</span></button>)}</nav></div>}
      <button type="button" className="home-motion flight-motion" onClick={()=>setPaused(current=>!current)} aria-label={paused?'Play orbital animation':'Pause orbital animation'} title={paused?'Play orbital animation':'Pause orbital animation'}>{paused?<Play size={12}/>:<Pause size={12}/>}</button>
      </>}
      {missionOpen&&<Suspense fallback={<div className="hackathon-loading" role="status">Loading the autonomous mission…</div>}>
        <HackathonMission onScene={missionUpdate} onClose={closeMission} brand={<HeliosSymbol/>}
          onExplore={onExplore} openingSurvey={demoPending}/>
      </Suspense>}
    </div>
  </main>;
}
