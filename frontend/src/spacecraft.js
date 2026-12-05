// Body x follows the deployed solar booms. The optical payload looks along +z.
// Vertices, face normals and palettes are shared by the orbital and halftone views.
const tau = 2 * Math.PI;
const vertices = [];
const faces = [];
const vertexMap = new Map();
const palettes = new Map();
const subtract = (a, b) => a.map((value, i) => value - b[i]);
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const dot = (a, b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit = v => { const length = Math.hypot(...v) || 1; return v.map(n => n/length); };
const shift = (color, amount) => color.map(n => Math.min(255, Math.max(0, n + amount)));

function vertex(point, wing) {
  const key = wing + '/' + point.map(n => Math.round(n*10000)).join(',');
  if (!vertexMap.has(key)) {
    vertexMap.set(key, vertices.length);
    vertices.push({point, wing});
  }
  return vertexMap.get(key);
}

function palette(rgb, material) {
  const key = rgb.join(',') + material;
  if (!palettes.has(key)) {
    const color = [], mono = [];
    for (let i=0; i<=48; i++) {
      const light = .55 + i/48*.51;
      const values = rgb.map(n => Math.min(255, Math.round(n*light)));
      let gray = .3*values[0] + .48*values[1] + .22*values[2];
      if (material === 'frame') gray = 163 + 32*i/48;
      else if (material === 'cell') gray = Math.min(130, gray + 10);
      else gray = Math.min(229, gray*1.09);
      gray = Math.round(gray);
      color.push('rgb('+values.join(',')+')');
      mono.push('rgb('+gray+','+gray+','+gray+')');
    }
    palettes.set(key, {color, mono});
  }
  return palettes.get(key);
}

function face(points, rgb, {wing=0, material='', outward=null, fine=false}={}) {
  let normal = unit(cross(subtract(points[1],points[0]),subtract(points[2],points[0])));
  if (outward && dot(normal,outward)<0) normal = normal.map(n => -n);
  const center = points.reduce((sum, p) => sum.map((n, i) => n+p[i]/points.length), [0,0,0]);
  faces.push({ids:points.map(p=>vertex(p,wing)), normal, center, plane:dot(normal,center),
    wing, material, colors:palette(rgb,material), closed:!!outward, fine});
}

function rod(a, b, radius, color, sides=10, options={}, caps=true) {
  const axis = unit(subtract(b,a));
  const u = unit(cross(axis, Math.abs(axis[1])>.8 ? [1,0,0] : [0,1,0]));
  const v = cross(axis,u);
  const rim = p => Array.from({length:sides},(_,i) => p.map((n,j) =>
    n + radius*(u[j]*Math.cos(i*tau/sides)+v[j]*Math.sin(i*tau/sides))));
  const bottom = rim(a), top = rim(b);
  for (let i=0; i<sides; i++) {
    const j=(i+1)%sides;
    face([bottom[i], bottom[j], top[j], top[i]], color, {...options, outward:subtract(bottom[i],a)});
  }
  if (caps) {
    face(bottom, color, {...options, outward:axis.map(n=>-n)});
    face(top, color, {...options, outward:axis});
  }
}

function box(center, size, color, options={}) {
  for (let axis=0; axis<3; axis++) for (const sign of [-1,1]) {
    const outward=[0,0,0]; outward[axis]=sign;
    const points=[[-1,-1],[-1,1],[1,1],[1,-1]].map(([a,b])=>{
      const offset=[0,0,0]; offset[axis]=sign; offset[(axis+1)%3]=a; offset[(axis+2)%3]=b;
      return center.map((n,i)=>n+offset[i]*size[i]/2);
    });
    face(points,color,{...options,outward});
  }
}

const gold=[193,151,72], aluminum=[191,199,198], graphite=[40,49,52], frame=[137,153,153];
const up=[0,0,1], down=[0,0,-1];

// The bus blankets have offset tie-downs. Their shallow triangular folds catch directional light.
rod([0,-8,0],[0,8,0],10.7,gold,8);
for (let i=0; i<8; i++) {
  const angle = (i+.5)*tau/8, dx=Math.cos(angle), dz=Math.sin(angle);
  const surface = (s,y,pad=0) => [(9.92+pad)*dx-s*dz,y,(9.92+pad)*dz+s*dx];
  const knot = surface((i%3-1)*.74, (i%4)-1.5, .68);
  const corners = [[-3.77,-7],[3.77,-7],[3.77,7],[-3.77,7]];
  for (let j=0; j<4; j++) {
    face([surface(...corners[j]),surface(...corners[(j+1)%4]),knot],
      shift(gold,[16,-10,8,-19][j]),{outward:[dx,0,dz]});
  }
}
for (let i=0; i<6; i++) box([-8.95,-5+i*1.9,4.3],[1.15,.65,5.15],aluminum);
box([0,-8.15,-2.2],[8.4,.72,7.4],graphite);
box([0,-8.56,-2.2],[6.6,.16,5.6],[118,135,135]);

// Stepped optical barrel. The front annulus is open so the glass sits behind the baffle.
rod([0,0,7],[0,0,14.3],5.12,aluminum,20);
rod([0,0,10.4],[0,0,12.1],5.33,[110,125,128],20);
rod([0,0,13.9],[0,0,17.45],5.68,[52,62,65],28,{},false);
const circle = (r,a,z) => [Math.cos(a)*r,Math.sin(a)*r,z];
function opticalRing(outer,inner,z1,z2,color,start=0,end=tau,sides=28) {
  for (let i=0; i<sides; i++) {
    const a=start+(end-start)*i/sides, b=start+(end-start)*(i+1)/sides;
    face([circle(outer,a,z1),circle(outer,b,z1),circle(inner,b,z2),circle(inner,a,z2)],color);
  }
}
opticalRing(5.68,4.49,17.45,17.45,[159,166,162]);
opticalRing(4.49,3.94,17.45,16.66,graphite);
opticalRing(3.94,3.45,16.68,16.62,[28,76,79]);
face(Array.from({length:28},(_,i)=>circle(3.46,i*tau/28,16.63)),[25,50,57],{outward:up});
opticalRing(2.97,2.69,16.66,16.66,[94,151,150],.55,1.9,7);
opticalRing(1.53,1.23,16.68,16.68,[115,151,148],2.12,2.97,5);

for (const wing of [-1,1]) {
  rod([wing*8.3,0,0],[wing*17.15,0,0],.85,frame);
  rod([wing*11.2,0,0],[wing*13.55,0,0],1.84,graphite);
  rod([wing*13.6,0,0],[wing*14.45,0,0],1.6,gold);
  for (const edge of [-1,1])
    rod([wing*14.8,0,0],[wing*16.7,edge*7.4,0],.28,frame,6,{wing,material:'frame'});
  for (let leaf=0; leaf<3; leaf++) {
    const x=wing*(22.7+leaf*12.9);
    const structure = {wing,material:'frame'};
    for (const sign of [-1,1]) {
      box([x+sign*6.03,0,0],[.31,18.68,.63],frame,structure);
      box([x,sign*9.18,0],[12.4,.33,.63],frame,structure);
    }
    if (leaf<2) for (const y of [-5.55,5.55])
      rod([x+wing*6.42,y-.59,0],[x+wing*6.42,y+.59,0],.43,aluminum,8,structure);
    // Only the illuminated face carries clipped silicon cells and silver interconnects.
    // The reverse exposes a composite tray with bonded reinforcement and a copper harness.
    for (let column=0; column<3; column++) {
      const cx=x+(column-1)*3.92;
      face([[cx-1.94,-8.97,-.28],[cx+1.94,-8.97,-.28],[cx+1.94,8.97,-.28],[cx-1.94,8.97,-.28]],
        [95,105,100],{wing,outward:down});
      for (let row=0; row<6; row++) {
        const cy=(row-2.5)*2.92, z=.31;
        const silicon=shift([33,59,78],((column+row+leaf)%4)*3);
        const contour=[[-1.84,-1.06],[-1.59,-1.32],[1.84,-1.32],[1.84,1.05],[1.58,1.32],[-1.84,1.32]];
        face(contour.map(([a,b])=>[cx+a,cy+b,z]),silicon,{wing,material:'cell',outward:up});
      }
      for (const off of [-.62,.62]) for (let pair=0; pair<3; pair++) {
        const cy=(pair-1)*5.84, y0=cy-2.77, y1=cy+2.77;
        face([[cx+off-.045,y0,.326],[cx+off+.045,y0,.326],[cx+off+.045,y1,.326],[cx+off-.045,y1,.326]],
          [144,158,156],{wing,outward:up,fine:true});
      }
    }
    for (const sign of [-1,1]) {
      const x0=x-5.7, x1=x+5.7, y0=sign*8.49, y1=-sign*8.49;
      face([[x0,y0-.13,-.35],[x0,y0+.13,-.35],[x1,y1+.13,-.35],[x1,y1-.13,-.35]],
        [154,159,146],{wing,outward:down});
    }
    box([x,-5.2,-.55],[2.15,1.35,.48],[72,76,68],{wing});
    face([[x-5.8,-5.34,-.37],[x,-5.34,-.37],[x,-5.09,-.37],[x-5.8,-5.09,-.37]],
      [168,135,83],{wing,outward:down});
  }
}

// Shallow reflector, rolled lip and a three-leg feed suspended above its focus.
rod([1,6,-2],[3,13.9,-2],1.04,graphite);
const dish=(r,a,y=0)=>[3+Math.cos(a)*r,13.5+r*r*.038+y,-2+Math.sin(a)*r];
for (let i=0; i<24; i++) {
  const a=i*tau/24, b=(i+1)*tau/24;
  face([dish(0,0),dish(3.82,a),dish(3.82,b)], shift(aluminum,i%4*2));
  face([dish(3.82,a),dish(7.32,a),dish(7.32,b),dish(3.82,b)], shift(aluminum,i%4*2));
  face([dish(7.32,a),dish(7.53,a,-.12),dish(7.53,b,-.12),dish(7.32,b)],[154,161,155]);
  if (i%3===0) {
    face([dish(1.65,a,-.35),dish(6.95,a,-.3),dish(6.95,a+.044,-.3),dish(1.65,a+.13,-.35)],
      [103,113,110],{outward:[0,-1,0]});
  }
}
for (let i=0; i<3; i++) rod(dish(6.85,i*tau/3),[3,20.95,-2],.175,frame,5);
rod([3,19.4,-2],[3,21.32,-2],.67,gold,10);
rod([3,19.05,-2],[3,19.55,-2],1.04,graphite,12);
rod([-5,7,-3],[-8,23,-5],.21,aluminum,6);

const focalLength=235;
const points=new Float64Array(vertices.length*2);
const ordered=[];
function rotation(yaw,pitch,roll,tracking) {
  const sy=Math.sin(yaw), cy=Math.cos(yaw), sx=Math.sin(pitch), cx=Math.cos(pitch);
  const sz=Math.sin(roll), cz=Math.cos(roll), sw=Math.sin(tracking), cw=Math.cos(tracking);
  const axisX=[cz*cy-sz*sx*sy,sz*cy+cz*sx*sy,-cx*sy];
  const axisY=[-sz*cx,cz*cx,sx], axisZ=[cz*sy+sz*sx*cy,sz*sy-cz*sx*cy,cx*cy];
  return axisX.map((a,i)=>[a,axisY[i]*cw+axisZ[i]*sw,axisZ[i]*cw-axisY[i]*sw]);
}

export function drawSpacecraft(ctx,{x,y,scale=1,yaw=.42,pitch=-.36,roll=-.25,tracking=0,mono=false}) {
  const axes=[rotation(yaw,pitch,roll,tracking-.035),rotation(yaw,pitch,roll,0),rotation(yaw,pitch,roll,tracking+.035)];
  for (let i=0; i<vertices.length; i++) {
    const {point,wing}=vertices[i], [rx,ry,rz]=axes[wing+1];
    const d=focalLength/(focalLength-dot(rz,point));
    points[i*2]=dot(rx,point)*d;
    points[i*2+1]=dot(ry,point)*d;
  }
  ordered.length=0;
  for (const part of faces) {
    if (part.fine && (mono || scale<1.75)) continue;
    const [rx,ry,rz]=axes[part.wing+1], nz=dot(rz,part.normal);
    const facing=focalLength*nz-part.plane;
    if (part.closed && facing<=0) continue;
    const illumination=(-.45*dot(rx,part.normal)+.65*dot(ry,part.normal)+.61*nz)*(facing<0?-1:1);
    part.tint=Math.min(48,Math.max(0,Math.round(48*illumination)));
    part.depth=dot(rz,part.center);
    ordered.push(part);
  }
  ordered.sort((a,b)=>a.depth-b.depth);
  ctx.save();ctx.translate(x,y);ctx.scale(scale,-scale);ctx.lineJoin='round';
  for (const part of ordered) {
    ctx.fillStyle=(mono?part.colors.mono:part.colors.color)[part.tint];
    ctx.beginPath();
    const inset=mono && part.material==='cell';
    let centerX=0,centerY=0;
    if (inset) {
      for (const id of part.ids) { centerX+=points[id*2];centerY+=points[id*2+1]; }
      centerX/=part.ids.length;centerY/=part.ids.length;
    }
    for (let j=0; j<part.ids.length; j++) {
      const index=part.ids[j]*2;
      const px=inset ? .86*points[index]+.14*centerX : points[index];
      const py=inset ? .86*points[index+1]+.14*centerY : points[index+1];
      if (j===0) ctx.moveTo(px,py); else ctx.lineTo(px,py);
    }
    ctx.closePath();ctx.fill();
  }
  ctx.restore();
}
