import React,{useEffect,useRef} from 'react';
import {drawSpacecraft} from './spacecraft';
import {createGlobeSurface} from './earth-surface';
import {defaultCity, siteCoordinates} from './study-sites';

// Orthographic 3D globe with geographic surface samples, a depth-tested orbit and modeled satellite.
const radians=Math.PI/180, tau=Math.PI*2;
const vector=(lat,lon)=>[Math.cos(lat)*Math.sin(lon), Math.sin(lat), Math.cos(lat)*Math.cos(lon)];
const mix=(a,b,t)=>a+(b-a)*t;
let atlasPromise;
function loadLand(){
  if(!atlasPromise)atlasPromise=fetch('/assets/world.geojson').then(r=>r.json()).then(world=>{
    const field=document.createElement('canvas');field.width=1080;field.height=540;
    const c=field.getContext('2d',{willReadFrequently:true});c.fillStyle='#fff';
    for(const f of world.features)for(const polygon of f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates){
      c.beginPath();for(const ring of polygon){for(let i=0;i<ring.length;i++){const x=(ring[i][0]+180)*3,y=(90-ring[i][1])*3;i?c.lineTo(x,y):c.moveTo(x,y);}c.closePath();}c.fill('evenodd');
    }
    const pixels=c.getImageData(0,0,1080,540).data,points=[];
    for(let lat=-86;lat<=86;lat+=1.42){const n=Math.round(360*Math.cos(lat*radians)/1.42);
      for(let i=0;i<n;i++){const lon=-180+360*i/n,idx=(Math.floor((90-lat)*3)*1080+Math.min(1079,Math.floor((lon+180)*3)))*4;
        if(pixels[idx+3]>100)points.push({v:vector(lat*radians,lon*radians),grain:.75+.25*Math.sin(lat*4.1+i*13.3)});
      }
    }return points;
  });return atlasPromise;
}
export default function OrbitalAtlas({city=defaultCity,coordinates,paused=false,approach=0,focus=false,active=true}){
  const ref=useRef(null),current=useRef({});current.current={city,coordinates,paused,approach,focus,active};
  useEffect(()=>{
    const el=ref.current,ctx=el.getContext('2d');
    let w=0,h=0,dpr=1,t=0,last=performance.now(),raf=0,land=[],visible=true,disposed=false,drag=false,px=0,offset=0;
    let zoom=1+current.current.approach*5,inspect=current.current.focus?1:0,textureOpacity=0;
    let [centerLat,centerLon]=siteCoordinates(current.current.city,current.current.coordinates).map(value=>value*radians);
    const motion=matchMedia('(prefers-reduced-motion: reduce)');
    let surface=null;
    createGlobeSurface(el.clientWidth<600?320:440).then(draw=>{if(!disposed){surface=draw;el.dataset.surface='nasa-blue-marble';}}).catch(()=>{});
    loadLand().then(data=>{if(!disposed)land=data;}).catch(()=>{});
    const resize=()=>{const rect=el.getBoundingClientRect();w=rect.width;h=rect.height;dpr=Math.min(2,devicePixelRatio||1);el.width=Math.round(w*dpr);el.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);};
    const observer=new ResizeObserver(resize);observer.observe(el);resize();
    const visibility=new IntersectionObserver(v=>{visible=v[0].isIntersecting});visibility.observe(el);
    function frame(now){
      raf=requestAnimationFrame(frame);
      if(!current.current.active||!visible||document.hidden||!w||!h||(document.querySelector('dialog[open]')&&!el.closest('dialog[open]'))){last=now;return;}
      if(now-last<24)return;
      const dt=Math.min(.12,(now-last)/1000),still=motion.matches;
      if(!current.current.paused&&!still)t+=dt;
      last=now;
      const drift=still?1:1-Math.exp(-dt*3.5);
      zoom=Math.exp(mix(Math.log(zoom),Math.log(1+current.current.approach*5),drift));
      inspect=mix(inspect,current.current.focus?1:0,drift);
      if(surface)textureOpacity=still?1:Math.min(1,textureOpacity+dt*2.4);
      const r=Math.min(h*.428,w*.305)*zoom*(1-inspect*.48);let cx=w*(.52+inspect*.21),cy=h*(.525+inspect*.19);
      ctx.clearRect(0,0,w,h);
      for(let i=0;i<120;i++){const x=((i*971.23)%1000)/1000*w,y=((i*i*37.3+69.5)%1000)/1000*h;
        ctx.fillStyle='rgba(85,102,86,'+(.045+.14*(.5+.5*Math.sin(i+t*.3)))+')';ctx.fillRect(x,y,i%14===0?1.8:1,i%14===0?1.8:1);}
      const site=siteCoordinates(current.current.city,current.current.coordinates);
      const targetLon=site[1]*radians;
      centerLat=mix(centerLat,site[0]*radians,drift);
      centerLon+=Math.atan2(Math.sin(targetLon-centerLon),Math.cos(targetLon-centerLon))*drift;
      const centerWeight=Math.min(1,(zoom-1)/1.2);
      const rot=centerLon+(Math.sin(t*.065)*.055+offset)*(1-centerWeight),cl=Math.cos(rot),sl=Math.sin(rot),tilt=centerLat,ct=Math.cos(tilt),st=Math.sin(tilt),roll=-.14,cr=Math.cos(roll),sr=Math.sin(roll);
      const rotate=([x,y,z])=>{const u=x*cl-z*sl,d=x*sl+z*cl,v=y*ct-d*st;return [u*cr-v*sr,u*sr+v*cr,y*st+d*ct];};
      const v=rotate(vector(site[0]*radians,site[1]*radians));
      cx-=v[0]*r*centerWeight;cy+=v[1]*r*centerWeight;
      const projected=p=>[cx+r*p[0],cy-r*p[1]];
      const orbit=(a,k)=>{const u=Math.cos(a)*(k?1.19:1.39),v=Math.sin(a)*(k?.34:.32),theta=k?-.81:.28;return [u*Math.cos(theta)-v*Math.sin(theta),u*Math.sin(theta)+v*Math.cos(theta),Math.sin(a)];};
      const discGlow=ctx.createRadialGradient(cx+r*.37,cy-r*.30,r*.53,cx,cy,r*1.38);
      discGlow.addColorStop(0,'rgba(244,159,64,0)');discGlow.addColorStop(.65,'rgba(129,143,126,.085)');discGlow.addColorStop(1,'rgba(153,113,46,0)');ctx.fillStyle=discGlow;ctx.fillRect(0,0,w,h);
      const orbitOpacity=Math.max(0,1-(zoom-1)/2.6);
      const orbitLine=(k,near)=>{if(orbitOpacity===0)return;ctx.beginPath();let pen=false;for(let i=0;i<=220;i++){const u=orbit(i/220*tau,k);if((u[2]>=0)===near){const [x,y]=projected(u);if(pen)ctx.lineTo(x,y);else ctx.moveTo(x,y);pen=true;}else pen=false;}ctx.strokeStyle=k?(near?'rgba(100,128,110,.6)':'rgba(122,140,123,.33)'):(near?'rgba(78,95,80,.82)':'rgba(120,133,115,.55)');ctx.lineWidth=k?.7:1;ctx.globalAlpha=orbitOpacity;ctx.stroke();ctx.globalAlpha=1;};
      orbitLine(0,false);orbitLine(1,false);
      const ocean=ctx.createRadialGradient(cx+r*.53,cy-r*.59,0,cx+r*.18,cy-r*.15,r*1.32);
      ocean.addColorStop(0,'#fafaf4');ocean.addColorStop(.34,'#eef0e9');ocean.addColorStop(.64,'#dce1d6');ocean.addColorStop(.92,'#c4cdc0');ocean.addColorStop(1,'#b2bfaf');
      ctx.beginPath();ctx.arc(cx,cy,r,0,tau);ctx.fillStyle=ocean;ctx.fill();ctx.strokeStyle='#a4aea1';ctx.lineWidth=1;ctx.stroke();
      if(surface){ctx.globalAlpha=textureOpacity;ctx.drawImage(surface(rot,tilt,roll),cx-r,cy-r,r*2,r*2);ctx.globalAlpha=1;}
      function grid(path){ctx.beginPath();let pen=false;for(const point of path){const p=rotate(point);if(p[2]>=0){const xy=projected(p);pen?ctx.lineTo(...xy):ctx.moveTo(...xy);pen=true;}else pen=false;}ctx.stroke();}
      ctx.strokeStyle=surface?'rgba(234,244,238,.19)':'rgba(54,73,57,.20)';ctx.lineWidth=.57;
      for(let lat=-75;lat<90;lat+=15){let path=[];for(let i=-180;i<=180;i+=4)path.push(vector(lat*radians,i*radians));grid(path);}
      for(let lon=-180;lon<180;lon+=15){let path=[];for(let i=-90;i<=90;i+=4)path.push(vector(i*radians,lon*radians));grid(path);}
      if(textureOpacity<1){
        const shades=Array.from({length:27},()=>[]);
        for(const pt of land){const p=rotate(pt.v);if(p[2]<.007)continue;
          const light=Math.max(0,Math.min(1,.38+.43*p[0]+.51*p[1]+.39*p[2]))*pt.grain;
          shades[Math.min(26,Math.round(light*26))].push([cx+r*p[0],cy-r*p[1],(r*.0058+.12)*(.45+.55*Math.sqrt(p[2]))]);
        }
        ctx.globalAlpha=1-textureOpacity;
        shades.forEach((pts,i)=>{const a=i/26;ctx.fillStyle='rgb('+[mix(36,99,a),mix(43,111,a),mix(37,96,a)].map(Math.round).join(',')+')';ctx.beginPath();for(const [x,y,rr] of pts){ctx.moveTo(x+rr,y);ctx.arc(x,y,rr,0,tau);}ctx.fill();});
        ctx.globalAlpha=1;
      }
      const rim=ctx.createLinearGradient(cx-r,cy+r,cx+r,cy-r);rim.addColorStop(0,'rgba(77,97,78,.43)');rim.addColorStop(.50,'rgba(82,102,82,.20)');rim.addColorStop(.86,'#cbd4c4');rim.addColorStop(1,'#eef1e7');
      ctx.beginPath();ctx.arc(cx,cy,r+.15,0,tau);ctx.strokeStyle=rim;ctx.lineWidth=1.9;ctx.stroke();
      orbitLine(1,true);orbitLine(0,true);
      const phase=.58+t*.070,sat=orbit(phase,0);
      if(orbitOpacity>0&&(inspect>.01||sat[2]>=0||sat[0]*sat[0]+sat[1]*sat[1]>1)){
        ctx.globalAlpha=orbitOpacity;
        const pos=projected(sat),craftX=mix(pos[0],w*.47,inspect),craftY=mix(pos[1],h*.51,inspect);
        if(sat[2]>.12&&inspect<.9){
          const ground=[sat[0]/1.39,sat[1]/1.39],a=projected(ground);
          ctx.beginPath();ctx.moveTo(pos[0],pos[1]);ctx.lineTo(a[0]-r*.045,a[1]+r*.025);ctx.lineTo(a[0]+r*.045,a[1]-r*.025);ctx.closePath();
          ctx.fillStyle='rgba(49,99,71,'+(.16*(1-inspect))+')';ctx.fill();
          ctx.beginPath();ctx.ellipse(a[0],a[1],r*.053,r*.019,-.48,0,tau);ctx.strokeStyle='rgba(42,94,62,.65)';ctx.lineWidth=.8;ctx.stroke();
        }
        const size=mix(Math.max(.57,Math.min(h,w*.7)/233),Math.min(w/136,h/64),inspect);
        drawSpacecraft(ctx,{x:craftX,y:craftY,scale:size,yaw:.45+Math.sin(phase)*.32+offset*inspect,pitch:-.45+.11*Math.cos(phase),roll:.40+.13*Math.sin(t*.13),tracking:.33+.44*Math.sin(phase+.6)});
        ctx.globalAlpha=1;
      }
      if(inspect>.8){
        ctx.fillStyle='rgba(58,69,57,'+inspect+')';ctx.font='9px monospace';ctx.fillText('SIMULATED ORBITAL OBSERVER',w*.12,h*.84);
      }
      if(v[2]>0){const [x,y]=projected(v);const p=(t*.49)%1;ctx.strokeStyle='rgba(54,86,66,'+(.65*(1-p))+')';ctx.lineWidth=1;ctx.beginPath();ctx.arc(x,y,5+p*10,0,tau);ctx.stroke();ctx.fillStyle='#264631';ctx.beginPath();ctx.arc(x,y,3,0,tau);ctx.fill();
        if(surface){ctx.beginPath();ctx.arc(x,y,4,0,tau);ctx.strokeStyle='#eef6ea';ctx.lineWidth=1.4;ctx.stroke();}
        ctx.strokeStyle=surface?'#eef6ea':'#596b55';ctx.lineWidth=.7;ctx.beginPath();ctx.moveTo(x+4,y+2);ctx.lineTo(x+17,y+17);ctx.lineTo(x+33,y+17);ctx.stroke();
        ctx.font='9px monospace';const label=current.current.city.toUpperCase();const sw=ctx.measureText(label).width;ctx.fillStyle='rgba(249,250,245,.96)';ctx.fillRect(x+33,y+9,sw+13,16);ctx.strokeStyle='rgba(116,132,112,.75)';ctx.strokeRect(x+33,y+9,sw+13,16);ctx.fillStyle='#364935';ctx.fillText(label,x+39,y+20);}
    }
    const down=e=>{drag=true;px=e.clientX;el.setPointerCapture(e.pointerId);},move=e=>{if(drag){offset-=(e.clientX-px)*.009;px=e.clientX;}},up=()=>drag=false;
    const key=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){offset+=e.key==='ArrowLeft'?-.12:.12;e.preventDefault();}if(e.key==='Home')offset=0;};
    el.addEventListener('pointerdown',down);el.addEventListener('pointermove',move);el.addEventListener('pointerup',up);el.addEventListener('pointercancel',up);el.addEventListener('keydown',key);frame(performance.now());
    return()=>{disposed=true;cancelAnimationFrame(raf);observer.disconnect();visibility.disconnect();el.removeEventListener('pointerdown',down);el.removeEventListener('pointermove',move);el.removeEventListener('pointerup',up);el.removeEventListener('pointercancel',up);el.removeEventListener('keydown',key);};
  },[]);
  return <canvas className="orbit-canvas" ref={ref} tabIndex={0} role="img" aria-label="Animated 3D orbital view of Earth. Drag or press the arrow keys to rotate."/>;
}
