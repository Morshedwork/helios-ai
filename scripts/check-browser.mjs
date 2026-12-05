// Runs the compiled application with an isolated workspace. No changes reach the user's listings.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {recordBrowser} from './record-browser.mjs';
import {recordSetagaya} from './record-setagaya.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const run=path.join(root,'.runtime','browser-check',String(Date.now()));
const out=path.join(root,'artifacts');
await Promise.all([fs.mkdir(run,{recursive:true}),fs.mkdir(out,{recursive:true})]);
process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(root,'.runtime','browsers');
const {chromium}=await import('playwright-core');
const video=process.argv.includes('--record');
const mapOnly=process.argv.includes('--map-only');
const portalOnly=process.argv.includes('--portal-only');
const motionOnly=process.argv.includes('--demo-motion');
const liveMapOrigin=mapOnly&&process.env.HELIOS_MAP_TEST_ORIGIN?new URL(process.env.HELIOS_MAP_TEST_ORIGIN).origin:null;
const blenderOnly=process.argv.includes('--blender-only');
const blender=!mapOnly&&!portalOnly&&(blenderOnly||process.argv.includes('--blender'));
const tmp=path.join(run,'temp');await fs.mkdir(tmp);
const fixture=liveMapOrigin?null:await startFixture();
const origin=liveMapOrigin??fixture.origin;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const results={checks:[],pageErrors:[],started:new Date().toISOString()};
const pass=name=>{results.checks.push(name);console.log('PASS',name)};
let context,page,recorder;
async function startFixture(){
  const free=net.createServer();await new Promise(resolve=>free.listen(0,'127.0.0.1',resolve));
  const port=free.address().port;await new Promise(resolve=>free.close(resolve));
  const python=process.env.HELIOS_PYTHON||path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const stopFile=path.join(run,'shutdown');
  const bundle=path.join(run,'dist');
  await fs.cp(process.env.HELIOS_TEST_DIST || path.join(root,'frontend','dist'),bundle,{recursive:true});
  await fs.access(path.join(bundle,'index.html'));
  const serveFixture = [
    'import sys, threading, time, uvicorn',
    'from pathlib import Path',
    'from fastapi.staticfiles import StaticFiles',
    'from backend.main import app',
    'app.router.routes[:] = [r for r in app.router.routes if r.name != "web"]',
    'app.mount("/", StaticFiles(directory=sys.argv[3], html=True), name="web")',
    'server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=int(sys.argv[1])))',
    'def shutdown_when_finished():',
    '    while not Path(sys.argv[2]).is_file():',
    '        time.sleep(0.2)',
    '    server.should_exit = True',
    'threading.Thread(target=shutdown_when_finished, daemon=True).start()',
    'server.run()'
  ].join('\n');
  const proc=spawn(python,['-c',serveFixture,String(port),stopFile,bundle],{
    cwd:root,windowsHide:true,env:{...process.env,HELIOS_DATA_DIR:path.join(run,'data'),HELIOS_LLM_ROUTES:'[]',TEMP:tmp,TMP:tmp,TMPDIR:tmp},stdio:['ignore','pipe','pipe']
  });
  const fixture={proc,stopFile,origin:'http://127.0.0.1:'+port,log:''};
  proc.stderr.on('data',data=>fixture.log=(fixture.log+data.toString()).slice(-8000));
  proc.stdout.on('data',()=>{});
  return fixture;
}
async function readState(){return (await fetch(origin+'/api/state')).json();}
async function waitState(test,timeout=90000){const end=Date.now()+timeout;while(Date.now()<end){const s=await readState();if(test(s))return s;await sleep(250);}throw Error('Timed out waiting for backend state.');}
async function selectScreen(name){await page.getByRole('navigation',{name:'Workspace screens'}).getByRole('link',{name}).click();}
async function setSlider(slider,value){
  await slider.fill(String(value));
  assert.equal(await slider.inputValue(),String(value));
}
async function verifyScrollFlight(mobile=false){
  await page.getByRole('button',{name:'Scroll to fly'}).click();
  await page.locator('[data-flight-chapter="spacecraft"]').waitFor();
  const chapters=mobile?['rooftop','compute']:['region','district','rooftop','storage','compute','network'];
  for(const chapter of chapters){
    await page.getByRole('button',{name:'Fly to '+chapter,exact:true}).click();
    await page.locator('[data-flight-chapter="'+chapter+'"]').waitFor();
    if(chapter!=='region'){
      const phase=chapter==='storage'?'batteries':chapter;
      await page.locator('[data-flight-phase="'+phase+'"]').waitFor();
      assert.ok(await page.locator('.flight-stage canvas,.flight-stage svg').first().isVisible());
    }
    await page.locator('.flight-editorial h2').waitFor();
    if(!mobile&&chapter==='rooftop'){
      await sleep(650);
      await page.screenshot({path:path.join(out,'helios-flight-rooftop.png')});
    }
  }
  const lastScroll=await page.evaluate(()=>window.scrollY);
  await page.getByRole('button',{name:'Fly to spacecraft'}).click();
  await page.locator('[data-flight-chapter="spacecraft"]').waitFor();
  assert.ok(await page.evaluate(()=>window.scrollY)<lastScroll);
  await page.getByRole('button',{name:'Fly to home'}).click();
  await page.waitForFunction(()=>window.scrollY<2);
  await page.locator('[data-flight-chapter="home"]').waitFor();
  pass(mobile?'Mobile flight reached the roof and compute hall and returned to orbit':'Scroll flight visited every chapter, rendered five ground camera phases, and reversed to orbit');
}
async function verifyPublicMapFeatures(layer,views){
  await views.getByRole('button',{name:'Earth',exact:true}).click();
  await page.getByRole('button',{name:'Zoom out',exact:true}).and(page.locator(':disabled')).waitFor();
  await layer.selectOption('streets');
  const publicFeatures=page.getByRole('button',{name:'Public map features',exact:true});
  await publicFeatures.and(page.locator(':disabled')).waitFor();

  const map=page.getByLabel('Interactive Earth map',{exact:true});
  await map.scrollIntoViewIfNeeded();
  const frame=await map.boundingBox();
  const mapSize=256*2**2;
  const mercatorY=latitude=>(1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)*mapSize/2;
  const [originLatitude,originLongitude]=(await readState()).property.coordinates;
  const dx=(originLongitude+.128)*mapSize/360;
  const dy=mercatorY(originLatitude)-mercatorY(51.507);
  const x=frame.x+(frame.width-dx)/2;
  const y=frame.y+(frame.height-dy)/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+dx,y+dy,{steps:12});
  await sleep(100); // Let Leaflet's drag inertia window expire.
  await page.mouse.up();

  const zoom=page.getByRole('button',{name:'Zoom in',exact:true});
  const scale=map.locator('.leaflet-control-scale-line');
  for(let z=2;z<17;z++){
    const previous=await scale.textContent();
    await zoom.click();
    await page.waitForFunction(text=>document.querySelector('.leaflet-control-scale-line')?.textContent!==text,previous);
  }

  const featuresUrl=/\/api\/map\/features\?/;
  const requested=[];
  let failed=false;
  const intercept=route=>{
    const query=new URL(route.request().url()).searchParams;
    const [south,west,north,east]=['south','west','north','east'].map(key=>Number(query.get(key)));
    requested.push({south,west,north,east});
    if(failed) return route.fulfill({status:503,json:{detail:'Public map provider unavailable.'}});
    const lat=(south+north)/2,lon=(west+east)/2;
    const d=Math.min(north-south,east-west)/5;
    return route.fulfill({json:{type:'FeatureCollection',status:'cached',storage:'firestore',partial:false,features:[{
        type:'Feature',id:'europe-fixture',properties:{kind:'building'},geometry:{type:'Polygon',coordinates:[[
        [lon-d,lat-d],[lon+d,lat-d],[lon+d,lat+d],[lon-d,lat+d],[lon-d,lat-d],
      ]]},
    }]}});
  };
  await page.route(featuresUrl,intercept);
  try{
    const status=page.locator('.map-public-data').getByRole('status');
    await publicFeatures.click();
    await status.filter({hasText:'Showing 1 public feature (cached). Loaded from Firestore.'}).waitFor();
    const {south,west,north,east}=requested[0];
    assert.ok(south>40 && north<60 && west>-1 && east<1,JSON.stringify(requested[0]));
    assert.ok(north>south && east>west && north-south<.08 && east-west<.08);
    await page.getByRole('link',{name:'© OpenMapTiles',exact:true}).waitFor();
    await page.waitForFunction(()=>{
      const canvas=document.querySelector('.leaflet-publicFeatures-pane canvas');
      return canvas?.getContext('2d').getImageData(canvas.width>>1,canvas.height>>1,1,1).data[3]>0;
    });
    pass('Public features drew a building outside the study cities and showed source credits and Firestore cache status');

    await publicFeatures.click();
    failed=true;
    await publicFeatures.click();
    await status.filter({hasText:'Public map features are unavailable. Try again.'}).waitFor();
    failed=false;
    await publicFeatures.click();
    await status.filter({hasText:'Showing 1 public feature (cached).'}).waitFor();
    await zoom.click();
    await status.filter({hasText:'Load buildings, roads, railways and waterways for this view.'}).waitFor();
    assert.equal(requested.length,3);
    pass('Public features retried after an outage and waited for user input after the viewport changed');

    await layer.selectOption('gsi');
    await page.getByText('Japan aerial imagery is available at neighborhood zoom in Japan.',{exact:false}).waitFor();
    pass('Japan imagery displayed geographic fallback outside its coverage');
  }finally{
    await page.unroute(featuresUrl,intercept);
  }
}
async function verifyEarthMap(){
  const remoteTiles=/^https:\/\/(?:gibs\.earthdata\.nasa\.gov|tile\.openstreetmap\.org|tiles\.maps\.eox\.at|cyberjapandata\.gsi\.go\.jp)\//;
  const blockTile=route=>route.abort();
  await page.route(remoteTiles,blockTile);
  try{
    await page.goto(origin+'/#map',{waitUntil:'commit',timeout:45000});
    const layer=page.getByRole('combobox',{name:'Map layer',exact:true});
    await layer.waitFor();
    assert.equal(await layer.inputValue(),'gsi');
    const localAerial=page.locator('.leaflet-container img[src$="/assets/setagaya-gsi-aerial.jpg"]');
    assert.ok(await localAerial.evaluate(async image=>{
      await image.decode();
      return image.naturalWidth===512&&image.naturalHeight===512;
    }));
    const selected=await readState();
    assert.equal(selected.property.id,'tokyo-footprint-2364');
    assert.equal(selected.property.footprint_area_m2,69.03);
    const roof=selected.property;
    assert.equal(roof.measurement_date,'2024-06-15');
    assert.match(roof.source_name,/NASA POWER/);
    assert.equal(roof.roof_model.footprint_id,roof.footprint_id);
    assert.equal(roof.roof_model.roof_fit.facet_count,4);
    assert.ok(roof.roof_model.panel_layout.length>0);
    assert.equal(roof.panel_count,roof.roof_model.panel_layout.length);
    assert.ok(Math.abs(roof.capacity_kw-roof.panel_count*.4)<.00001);
    assert.ok(Math.abs(roof.daily_generation_kwh-roof.solar_profile.reduce((sum,h)=>sum+h,0))<.001);
    const calculation=page.getByRole('region',{name:'Solar calculation',exact:true});
    const views=calculation.getByRole('group',{name:'Map zoom shortcuts',exact:true});
    const frame=page.locator('.map-survey .map-frame');
    const zoomIn=frame.getByRole('button',{name:'Zoom in',exact:true});
    const frameSize=await frame.boundingBox();
    const workspaceSize=await page.locator('.map-survey-body').boundingBox();
    assert.ok(frameSize.width>workspaceSize.width*.65&&frameSize.height>workspaceSize.height*.7);
    await page.getByRole('button',{name:'Enter full screen',exact:true}).click();
    const exitFullScreen=page.getByRole('button',{name:'Exit full screen',exact:true});
    await exitFullScreen.waitFor();
    await page.locator('.map-survey:fullscreen,.map-survey-expanded').waitFor();
    await exitFullScreen.click();
    await page.getByRole('button',{name:'Enter full screen',exact:true}).waitFor();
    await views.getByRole('button',{name:'District',exact:true}).click();
    await zoomIn.and(page.locator(':enabled')).waitFor();
    await views.getByRole('button',{name:'Roof',exact:true}).click();
    await zoomIn.and(page.locator(':disabled')).waitFor();
    assert.equal(await layer.inputValue(),'gsi');
    pass('Map workspace fills the viewport, enters full screen and reaches maximum roof zoom');

    const hour=calculation.getByRole('slider',{name:'Solar calculation hour',exact:true});
    const hourlyYield=calculation.getByLabel('Estimated hourly generation',{exact:true});
    await calculation.getByText('NASA POWER · Jun 15, 2024',{exact:true}).waitFor();
    const dailyYield=new Intl.NumberFormat('en-US',{maximumFractionDigits:1}).format(roof.daily_generation_kwh)+' kWh';
    await calculation.getByText(dailyYield,{exact:true}).waitFor();
    await setSlider(hour,13);
    const formatHour=value=>new Intl.NumberFormat('en-US',{maximumFractionDigits:3}).format(value)+' kWh';
    const expectedYield=formatHour(selected.property.solar_profile[13]);
    await hourlyYield.filter({hasText:expectedYield}).waitFor();
    assert.equal((await hourlyYield.innerText()).trim(),expectedYield);
    assert.equal(await hour.getAttribute('aria-valuetext'),'13:00 local solar time');
    const mapHour=frame.locator('.map-hour-readout');
    await mapHour.getByText('13:00 LST',{exact:true}).waitFor();
    await mapHour.getByText(selected.property.solar_profile[13].toFixed(2)+' kWh',{exact:false}).waitFor();
    assert.equal(await page.getByRole('dialog').count(),0);
    pass('Map displayed the Setagaya aerial fallback and inline NASA POWER hourly solar calculation');

    const analyzeUrl=origin+'/api/property/analyze';
    const analyzeFixture=route=>route.fulfill({json:{...selected,analyzed:true}});
    if(liveMapOrigin)await page.route(analyzeUrl,analyzeFixture);
    try{
      const [request]=await Promise.all([
        page.waitForRequest(r=>r.url()===analyzeUrl&&r.method()==='POST'),
        calculation.getByRole('button',{name:'Analyze this roof',exact:true}).click(),
      ]);
      assert.deepEqual(request.postDataJSON(),{city:'Tokyo',footprint_id:2364,date:'2024-06-15'});
      await calculation.getByRole('status').filter({hasText:'Calculation complete'}).waitFor();
      assert.equal(await calculation.locator('[data-step="done"]').count(),3);
      assert.equal(await page.getByRole('dialog').count(),0);
      await page.screenshot({path:path.join(run,'setagaya-map-calculation.png')});
      pass('Roof analysis submitted the selected Tokyo site and completed all inline steps');
    }finally{
      if(liveMapOrigin)await page.unroute(analyzeUrl,analyzeFixture);
    }

    await views.getByRole('button',{name:'Earth',exact:true}).click();
    await frame.getByRole('button',{name:'Zoom out',exact:true}).and(page.locator(':disabled')).waitFor();
    assert.equal(await layer.inputValue(),'blueMarble');
    const mosaic=page.locator('.leaflet-container img[src$="/assets/nasa-blue-marble-mercator.jpg"]').first();
    assert.ok(await mosaic.evaluate(async image=>{
      await image.decode();
      return image.naturalWidth>=1000&&image.naturalHeight>=1000;
    }), 'The bundled NASA mosaic should decode as a full-size map image');
    pass('Earth map rendered the bundled NASA Blue Marble imagery');

    await Promise.all([
      page.waitForRequest(/gibs\.earthdata\.nasa\.gov\/.*\/VIIRS_NOAA20_CorrectedReflectance_TrueColor\/default\/\d{4}-\d{2}-\d{2}\/GoogleMapsCompatible_Level9\//),
      layer.selectOption('viirs')
    ]);
    await page.getByText('Showing the bundled Blue Marble mosaic',{exact:false}).waitFor();
    const historicalDate='2025-05-27';
    await Promise.all([
      page.waitForRequest(request=>request.url().includes(`/default/${historicalDate}/GoogleMapsCompatible_Level9/`)),
      page.getByLabel('Satellite imagery date',{exact:true}).fill(historicalDate)
    ]);
    assert.ok(await mosaic.isVisible());
    pass('NASA daily imagery requested the selected observation date and kept the bundled fallback visible');

    await Promise.all([
      page.waitForRequest(/tiles\.maps\.eox\.at\/wmts\/1\.0\.0\/s2cloudless_3857\/default\/g\//),
      layer.selectOption('sentinel')
    ]);
    pass('Copernicus Sentinel-2 requested EOX Web Mercator imagery');

    await layer.selectOption('streets');
    await Promise.all([
      page.waitForRequest(/tile\.openstreetmap\.org\/1[6-9]\/\d+\/\d+\.png$/),
      page.getByRole('button',{name:'Center on rooftop',exact:true}).click()
    ]);
    await page.getByText('Street tiles unavailable',{exact:false}).waitFor();
    await page.getByRole('button',{name:/^(Detected|Mapped) footprint$/}).waitFor();
    pass('OpenStreetMap requested street tiles at rooftop zoom and retained the house outline when tiles failed');
    await Promise.all([
      page.waitForRequest(/cyberjapandata\.gsi\.go\.jp\/xyz\/seamlessphoto\/1[4-8]\/\d+\/\d+\.jpg$/),
      layer.selectOption('gsi')
    ]);
    pass('Tokyo map requested high-resolution aerial tiles from the Geospatial Information Authority of Japan');

    const desktopSize=page.viewportSize();
    await page.setViewportSize({width:390,height:844});
    await views.getByRole('button',{name:'Roof',exact:true}).click();
    await zoomIn.and(page.locator(':disabled')).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    await page.getByRole('button',{name:'Solar calculation',exact:true}).click();
    await setSlider(hour,11);
    await mapHour.getByText('11:00 LST',{exact:true}).waitFor();
    await page.screenshot({path:path.join(run,'setagaya-map-calculation-mobile.png'),fullPage:true});
    await page.setViewportSize(desktopSize);
    pass('Mobile map and inline solar calculation fit the viewport and share the selected hour');
    await verifyPublicMapFeatures(layer,views);
  }finally{
    await page.unroute(remoteTiles,blockTile);
  }
}
async function verifyDemoMotion(){
  await page.goto(origin+'/#atlas',{waitUntil:'domcontentloaded'});
  const hero=page.getByRole('region',{name:'Energy Atlas',exact:true});
  const orbit=hero.locator('.orbit-canvas');
  await orbit.waitFor();
  const originalOrbit=await orbit.elementHandle();
  await hero.getByRole('button',{name:'District',exact:true}).click();
  const district=hero.locator('.atlas-art-layer').nth(1);
  await district.and(page.locator('[data-visible="true"]')).waitFor();
  await hero.getByRole('button',{name:'Spacecraft',exact:true}).click();
  await orbit.waitFor();
  assert.ok(await originalOrbit.evaluate(canvas=>canvas.isConnected&&canvas.closest('.atlas-art-layer').dataset.visible==='true'));
  await hero.getByRole('button',{name:'Orbit',exact:true}).click();
  pass('Atlas switches between orbit, spacecraft and a painted district without rebuilding the orbital canvas');

  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.locator('[data-workspace-view="market"]').evaluate(view=>getComputedStyle(view).animationName),'none');
  assert.ok(await hero.locator('.atlas-art-layer').first().evaluate(layer=>
    getComputedStyle(layer).transitionDuration.split(',').every(duration=>parseFloat(duration)<=.001)));
  await page.emulateMedia({reducedMotion:'no-preference'});
  pass('Reduced motion disables workspace and Atlas scene transitions');

  await page.goto(origin+'/#assessment');
  const assessment=page.getByRole('dialog',{name:'3D rooftop assessment'});
  await assessment.waitFor();
  await assessment.getByRole('button',{name:'Yield',exact:true}).click();
  const assessmentHour=assessment.getByLabel('Assessment hour',{exact:true});
  await setSlider(assessmentHour,20);
  await assessment.getByRole('button',{name:'Play daylight',exact:true}).click();
  await assessment.getByRole('button',{name:'Pause daylight',exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('[aria-label="Assessment hour"]')?.value==='23');
  await assessment.getByRole('button',{name:'Play daylight',exact:true}).waitFor();
  assert.equal(await assessmentHour.inputValue(),'23');
  await assessment.getByRole('button',{name:'Close assessment',exact:true}).click();
  await assessment.waitFor({state:'hidden'});
  await page.waitForURL('**/#atlas');
  pass('Rooftop daylight playback advances and closing the deep link returns to the Atlas');

  await page.goto(origin+'/#map');
  const mapHour=page.getByLabel('Solar calculation hour',{exact:true});
  await setSlider(mapHour,22);
  await page.getByRole('button',{name:'Play solar day',exact:true}).click();
  await page.locator('.map-hour-readout').getByText('23:00 LST',{exact:true}).waitFor();
  assert.equal(await mapHour.inputValue(),'23');
  await page.getByRole('button',{name:'Play solar day',exact:true}).waitFor();
  pass('Map solar playback keeps the time, chart and map readout synchronized');

  await page.getByRole('button',{name:'Run site mission',exact:true}).click();
  await page.getByRole('link',{name:/^(Follow|Review) in Agent Factory$/}).click();
  await page.waitForURL('**/#factory');
  const mission=page.getByRole('region',{name:'Mission workspace',exact:true});
  const views=mission.getByRole('navigation',{name:'Mission views',exact:true});
  await mission.getByRole('button',{name:'Following run',exact:true}).waitFor();
  const finished=await waitState(state=>state.run.id&&state.run.status!=='running');
  assert.equal(finished.run.status,'completed',finished.run.error||finished.run.decision);
  await mission.getByRole('heading',{name:'Policy released to the digital twin',exact:true}).waitFor();
  assert.equal(await views.getByRole('button',{name:'Verify & release',exact:true}).getAttribute('aria-pressed'),'true');
  await views.getByRole('button',{name:'Compute & grid',exact:true}).click();
  await mission.locator('.mission-handoff').getByText('Compute Agent',{exact:true}).waitFor();
  assert.equal(await mission.locator('.mission-activity').getAttribute('data-status'),'complete');
  await mission.getByRole('button',{name:'Follow run',exact:true}).click();
  await mission.getByRole('heading',{name:'Policy released to the digital twin',exact:true}).waitFor();
  pass('The map hands off to a real site mission and the agent view follows, inspects and rejoins the completed run');
}
async function verifyPortal(){
  const session=async()=>{
    const response=await page.request.get(origin+'/api/session');
    assert.ok(response.ok());
    return response.json();
  };
  const dashboard=page.getByRole('heading',{name:'Dashboard',exact:true});
  const local=await readState();
  await page.goto(origin+'/#home',{waitUntil:'domcontentloaded',timeout:60000});
  await page.getByRole('button',{name:'Try free demo',exact:true}).click();
  await dashboard.waitFor();
  assert.equal((await session()).mode,'demo');
  const demo=await (await page.request.get(origin+'/api/state')).json();
  assert.equal(demo.property.id,'tokyo-footprint-2364');
  assert.equal(demo.property.panel_count,13);
  const updated=await page.request.post(origin+'/api/energy/optimize',{data:{household_kwh:demo.conditions.household_kwh+1}});
  assert.ok(updated.ok(),await updated.text());
  assert.equal((await updated.json()).conditions.household_kwh,demo.conditions.household_kwh+1);
  assert.equal((await readState()).conditions.household_kwh,local.conditions.household_kwh);
  assert.ok((await context.cookies(origin)).some(cookie=>cookie.httpOnly));
  await page.screenshot({path:path.join(run,'free-demo-dashboard.png')});
  pass('Free demo opens a full, isolated Setagaya workspace and never changes the local workspace');

  await page.getByRole('button',{name:'Exit demo',exact:true}).click();
  await page.waitForURL('**/#home');
  assert.equal((await session()).mode,'local');
  await page.goto(origin+'/#login',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Create an account',exact:true}).click();
  const user='portal-test';
  const password='test-only-portal-2026';
  const usernameField=page.getByLabel('Username',{exact:true});
  const passwordField=page.getByLabel('Password',{exact:true});
  await usernameField.fill(user);
  await passwordField.fill(password);
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await dashboard.waitFor();
  const account=await session();
  assert.equal(account.mode,'account');
  assert.equal(account.user.username,user);
  const privateState=await (await page.request.get(origin+'/api/state')).json();
  assert.equal(privateState.conditions.household_kwh,demo.conditions.household_kwh);
  await page.getByRole('button',{name:'Sign out',exact:true}).click();
  await page.waitForURL('**/#home');
  await page.goto(origin+'/#login',{waitUntil:'domcontentloaded'});
  await usernameField.fill(user);
  await passwordField.fill(password);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await dashboard.waitFor();
  assert.equal((await session()).user.username,user);
  pass('Account creation, sign-out, and returning sign-in use a separate workspace');

  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
  await page.screenshot({path:path.join(run,'workspace-dashboard-mobile.png')});
  pass('Dashboard fits the mobile viewport');

  await page.getByRole('link',{name:'Browse 3D models',exact:true}).click();
  await page.getByRole('heading',{name:/^3D models$/i}).waitFor();
  for(const hash of ['#map?view=3d','#map?view=neighborhood','#spacecraft']) {
    assert.ok(await page.locator('main a[href="'+hash+'"]').first().isVisible());
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
  await page.screenshot({path:path.join(run,'workspace-models-mobile.png')});
  pass('3D model picker exposes the house, neighborhood, and spacecraft views');
}

async function verify(){
try{
  const startupDeadline=Date.now()+150000;
  while(true){
    try{if((await fetch(origin+'/api/health',{signal:AbortSignal.timeout(4000)})).ok)break;}catch{}
    if(fixture?.proc.exitCode!=null||Date.now()>startupDeadline)throw Error('Service failed to start. '+(fixture?.log??origin));
    await sleep(300);
  }
  let precomputedTrace;
  if(blender){
    // Capture the costly cold trace before encoding video. The UI uses the same
    // real geometry/directions and independently recalculates the hourly yields.
    const start=Date.now();
    const response=await fetch(origin+'/api/property/blender-analysis',{method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({tilt_deg:23,azimuth_deg:90,nearby_obstructions:true})});
    precomputedTrace=await response.json();
    assert.ok(response.ok,JSON.stringify(precomputedTrace).slice(0,350));
    assert.equal(precomputedTrace.engine,'Blender');
    results.blenderColdTraceMs=Date.now()-start;
    pass('Fresh backend executed a cold Blender geometry trace');
  }
  const candidates=[process.env.HELIOS_BROWSER,'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  const exe=candidates.find(existsSync);
  context=await chromium.launchPersistentContext(path.join(run,'profile'),{executablePath:exe,headless:true,viewport:{width:1400,height:870},deviceScaleFactor:1,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-networking'],env:{...process.env,TEMP:tmp,TMP:tmp,TMPDIR:tmp}});
  page=context.pages()[0]||await context.newPage();page.setDefaultTimeout(35000);
  page.on('pageerror',e=>{results.pageErrors.push(e.message);console.error('PAGE ERROR',e.message)});
  if(portalOnly){
    await verifyPortal();
    assert.deepEqual(results.pageErrors,[]);
    results.finished=new Date().toISOString();
    await fs.writeFile(path.join(run,'verification.json'),JSON.stringify(results,null,2)+'\n');
    console.log('Browser evidence:',run);
    return;
  }
  if(process.argv.includes('--roof-demo')){
    await recordSetagaya({context,page,origin,out,run});
    assert.deepEqual(results.pageErrors,[]);
    return;
  }
  if(mapOnly){
    if(liveMapOrigin)await page.route(url=>url.origin===origin&&url.pathname.startsWith('/api/'),route=>{
      return ['GET','HEAD'].includes(route.request().method())?route.fallback():route.abort();
    });
    await verifyEarthMap();
    assert.deepEqual(results.pageErrors,[]);
    results.finished=new Date().toISOString();
    await fs.writeFile(path.join(run,'verification.json'),JSON.stringify(results,null,2)+'\n');
    console.log('Browser evidence:',run);
    return;
  }
  if(motionOnly){
    await verifyDemoMotion();
    assert.deepEqual(results.pageErrors,[]);
    return;
  }
  if(process.argv.includes('--hackathon-only')){
    await page.goto(origin+'/#home',{waitUntil:'domcontentloaded'});
    const launch=page.getByRole('button',{name:'Play 2-minute mission',exact:true});
    await launch.waitFor({timeout:90000});
    const [opened]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/hackathon')&&r.request().method()==='POST',{timeout:90000}),
      launch.click({timeout:90000}),
    ]);
    assert.ok(opened.ok(),await opened.text());
    const mission=(await opened.json()).id;
    assert.ok(mission);
    const overlay=page.getByLabel('Autonomous Infrastructure Mission');
    await overlay.getByRole('button',{name:'Pause',exact:true}).click();
    const chapters=page.getByRole('navigation',{name:'Autonomous mission chapters'});
    await chapters.getByRole('button',{name:/Investment intelligence/}).click();
    await overlay.getByRole('button',{name:'Approve & Activate',exact:true}).click();
    await overlay.getByRole('heading',{name:'Power follows the workload.'}).waitFor();
    await overlay.getByRole('button',{name:'Inspect hour 12',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.flight-stage')?.dataset.flightHour==='12');
    await chapters.getByRole('button',{name:/Cloud front/}).click();
    await overlay.getByRole('heading',{name:'The sun drops. Dispatch adapts.'}).waitFor();
    await chapters.getByRole('button',{name:/Software Factory/}).click();
    const graph=overlay.getByRole('group',{name:'Factory execution and task dependencies'});
    await graph.getByRole('button',{name:/Testing/}).click();
    await overlay.getByText(/Only 6 kWh remain after household load and charging/).waitFor({timeout:90000});
    await graph.getByRole('button',{name:/Repair/}).click();
    await overlay.locator('pre').filter({hasText:/subtract_battery_charge/}).waitFor();
    await graph.getByRole('button',{name:/Validation/}).click();
    await overlay.getByText(/\d+ \/ \d+ tests passed/).waitFor({timeout:90000});
    await page.screenshot({path:path.join(run,'hackathon-factory.png')});
    await chapters.getByRole('button',{name:/Measured impact/}).click();
    await overlay.getByRole('rowheader',{name:'Completed GPU work'}).waitFor();
    const data=await (await fetch(origin+'/api/hackathon/'+mission)).json();
    assert.equal(data.artifacts.candidate.meter.allocated,26);
    assert.equal(data.artifacts.deployment.meter.allocated,20);
    assert.equal(data.artifacts.deployment.version,'policy-0003');
    await page.screenshot({path:path.join(run,'hackathon-impact.png')});
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    await overlay.getByRole('button',{name:'Explore the 3D survey',exact:true}).click();
    await page.waitForURL(url=>url.hash==='#map?view=3d');
    await page.getByRole('button',{name:'3D house',exact:true}).and(page.locator('[aria-pressed=true]')).waitFor();
    const guest=await (await page.request.get(origin+'/api/session')).json();
    assert.equal(guest.mode,'demo');
    assert.equal(guest.user,null);
    assert.deepEqual(results.pageErrors,[]);
    pass('Home mission repaired and released a verified policy, then opened the 3D survey as a guest');
    return;
  }
  if(process.argv.includes('--mission-only')){
    await page.goto(origin+'/#factory');
    await page.getByLabel('Map city').selectOption('Tokyo');
    await waitState(state=>state.property.city==='Tokyo');
    const detect=page.getByRole('button',{name:'Detect nearest rooftop',exact:true});
    await detect.click();
    const selected=await waitState(state=>state.analyzed&&state.property.footprint_id!=null);
    await page.getByRole('button',{name:/^(Detected|Mapped) footprint$/}).waitFor();
    await page.getByRole('button',{name:'Zoom in',exact:true}).click();
    await page.screenshot({path:path.join(run,'mission-map.png')});
    await selectScreen('Energy Atlas');
    await page.getByRole('button',{name:'Test an energy plan',exact:true}).click();
    await page.waitForURL('**/#factory');
    const result=await waitState(state=>state.run.id&&state.run.status!=='running',180000);
    assert.equal(result.run.status,'completed',JSON.stringify(result.run));
    assert.equal(result.run.site.id,selected.property.id);
    await page.getByRole('heading',{name:'Policy released to the digital twin'}).waitFor();
    await page.getByRole('button',{name:'Compute & grid',exact:true}).click();
    await page.getByRole('heading',{name:'25% less solar',exact:true}).waitFor();
    await page.getByRole('heading',{name:'Mapped roof model',exact:true}).waitFor();
    assert.equal(result.network.resource.selected_roof.id,selected.property.id);
    const hourly=page.locator('details.op-roof-hours');
    await hourly.locator('summary').click();
    assert.equal(await hourly.getAttribute('open'),'');
    assert.ok((await hourly.locator('thead th').allTextContents()).includes('Primary face'));
    await page.screenshot({path:path.join(run,'mission-compute.png')});
    await page.getByRole('button',{name:'Open workload queue',exact:true}).click();
    await page.waitForURL('**/#computing');
    await page.locator('#gpu-workload-queue').waitFor();
    await selectScreen('Agent Factory');
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'Map & solar',exact:true}).click();
    await page.getByLabel('Interactive Earth map').waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    assert.deepEqual(results.pageErrors,[]);
    pass('Detected and zoomed a real rooftop, ran its mission, followed release, and opened the matching GPU queue');
    return;
  }
  await page.goto(origin,{waitUntil:'commit',timeout:90000});
  // The editorial landing experience and operational Atlas are separate entry points.
  const entry=page.getByRole('heading',{name:/discover energy from space/i});
  const atlasHeading=page.getByRole('heading',{name:/^energy atlas\.?$/i});
  await entry.or(atlasHeading).first().waitFor();
  const editorial=await entry.isVisible();
  assert.ok(editorial || !video,'The production recording requires the editorial home');
  if(video)recorder=await recordBrowser(context,page,run);
  if(editorial){
    await page.evaluate(()=>document.fonts.ready);
    await sleep(1200);
    await page.screenshot({path:path.join(out,'helios-home.png')});
    pass('Editorial home rendered with its animated hero');
    await verifyScrollFlight();
  }else{
    await page.locator('.orbit-canvas').waitFor();
    await page.evaluate(()=>document.fonts.ready);await sleep(900);
    await page.screenshot({path:path.join(out,'energy-atlas.png')});
  }
  await page.goto(origin+'/#assessment',{waitUntil:'commit'});
  const dialog=page.getByRole('dialog',{name:'3D rooftop assessment'});await dialog.waitFor();
  await dialog.getByRole('heading',{name:'Solar yield assessment'}).waitFor({timeout:30000});
  await setSlider(dialog.getByLabel('Assessment hour'),13);
  const solar=await waitState(s=>s.property.solar_profile?.length===24);
  const siteSun=solar.property.plane_irradiation??solar.property.irradiation;
  assert.ok(Math.abs(solar.property.solar_profile[13]-siteSun[13]*solar.property.capacity_kw*.8)<.0001);
  await sleep(700);await page.screenshot({path:path.join(out,'rooftop-assessment.png')});pass('Orbital descent and selected-hour PV calculation');
  if(blender){
    await dialog.getByText('Blender solar analysis',{exact:true}).click();
    const completed=page.waitForResponse(r=>r.url().endsWith('/api/property/blender-analysis')&&r.request().method()==='POST',{timeout:120000});
    await dialog.getByRole('button',{name:'Run Blender analysis'}).click();
    const response=await completed;const report=await response.json();
    assert.ok(response.ok(),JSON.stringify(report).slice(0,350));assert.equal(report.engine,'Blender');
    assert.equal(report.hours.length,24);
    assert.equal(report.modeled_kwh,precomputedTrace.modeled_kwh);
    assert.ok(report.hours.some(r=>r.modeled_kwh>0));
    assert.ok(report.hours.every(r=>r.modeled_kwh<=r.unshaded_kwh+1e-5));
    await dialog.getByText('Blender analysis complete.').waitFor();
    await dialog.locator('.blender-chart').scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(out,'blender-assessment.png')});
    results.blenderVersion=report.blender_version;
    pass('Browser displayed the verified Blender trace and 24 hourly shade-adjusted yields');
    if(blenderOnly){
      results.report={city:report.city,date:report.date,modeledKwh:report.modeled_kwh,unshadedKwh:report.unshaded_kwh,shadeLossPct:report.shade_loss_pct};
      results.finished=new Date().toISOString();
      assert.deepEqual(results.pageErrors,[]);
      await fs.writeFile(path.join(out,'blender-verification.json'),JSON.stringify(results,null,2)+'\n');
      return;
    }
    await dialog.getByText('Blender solar analysis',{exact:true}).click();
  }
  await dialog.getByRole('button',{name:'Register rooftop'}).click();await page.getByRole('button',{name:'Save rooftop listing'}).click();
  await waitState(s=>s.listing?.id);await page.getByRole('button',{name:'Evaluate investment'}).click();
  await page.getByLabel('Investment budget ($)',{exact:true}).fill('1');await page.getByRole('button',{name:'Evaluate match'}).click();
  await page.getByText('Investment rejected',{exact:true}).waitFor();pass('Inadequate investor budget rejected');
  await page.getByLabel('Investment budget ($)',{exact:true}).fill('100000');
  await page.getByLabel('Installation cost ($)',{exact:true}).fill('5000');
  await page.getByRole('button',{name:'Evaluate match'}).click();
  await page.getByRole('button',{name:'Commit simulated investment'}).click();
  await waitState(s=>s.match?.committed);await page.getByRole('button',{name:'Close dialog'}).click();pass('Rooftop listing and simulated investment commitment');
  await selectScreen('Energy Fabric');
  await page.getByRole('button',{name:'Neighborhood',exact:true}).click();
  await page.getByRole('heading',{name:'Energy Fabric',exact:true}).first().waitFor();await sleep(1100);
  const fabric=await readState(),network=fabric.network;
  assert.equal(network.rooftops.length,20);assert.equal(network.batteries.length,3);assert.equal(network.data_centers.length,1);
  await page.getByRole('heading',{name:'Neighborhood digital twin'}).waitFor();
  await page.screenshot({path:path.join(out,'energy-fabric.png')});
  const picker=page.getByLabel('Inspect 3D asset',{exact:true});
  assert.equal(await picker.locator('option').count(),25);
  await picker.selectOption('roof:19');await page.locator('.op-scene-readouts').getByText('PV-20').waitFor();
  await picker.selectOption('battery:2');await page.locator('.op-scene-readouts').getByText('BESS-03').waitFor();
  await picker.selectOption('center');await page.locator('.op-scene-readouts').getByText(/Running/).waitFor();
  await picker.selectOption('district');
  await page.getByRole('button',{name:'Baseline',exact:true}).click();
  await setSlider(page.getByLabel('Simulation hour'),11);
  await page.getByRole('button',{name:'Helios optimized',exact:true}).click();
  const jobs=page.getByRole('heading',{name:'Flexible GPU workload schedule'});await jobs.scrollIntoViewIfNeeded();
  await jobs.waitFor();await page.getByRole('button',{name:/Model evaluation 11:00/}).click();
  pass('Three-dimensional neighborhood, 20 roofs, three batteries, data center and GPU schedules verified');
  await page.getByRole('combobox',{name:/^Sky conditions/}).selectOption('cloudy');
  const cloudy=await waitState(s=>s.network.inputs.weather==='cloudy');
  assert.ok(cloudy.network.optimized.summary.generation<network.optimized.summary.generation);
  await page.getByLabel('GPU deadline (exclusive hour)',{exact:true}).fill('1');
  await page.getByLabel('GPU deadline (exclusive hour)',{exact:true}).press('Tab');
  const limited=await waitState(s=>s.network.inputs.deadline_hour===1);
  assert.ok(limited.network.optimized.summary.unserved_gpu_hours>0);
  await page.getByText('This plan has problems',{exact:true}).waitFor();pass('Weather and deadline edits replan the neighborhood and expose GPU shortfall');
  await page.getByLabel('GPU deadline (exclusive hour)',{exact:true}).fill('24');
  await page.getByLabel('GPU deadline (exclusive hour)',{exact:true}).press('Tab');
  await waitState(s=>s.network.inputs.deadline_hour===24);
  await page.getByRole('combobox',{name:/^Sky conditions/}).selectOption('clear');
  await waitState(s=>s.network.inputs.weather==='clear');
  await page.getByRole('button',{name:'Rooftop analysis'}).click();
  const dataset=page.getByRole('combobox',{name:'Solar dataset',exact:true});
  await dataset.scrollIntoViewIfNeeded();
  const [fixtureResponse]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/api/energy/optimize')&&r.request().method()==='POST'),
    dataset.selectOption('fixture')
  ]);
  assert.ok(fixtureResponse.ok(),await fixtureResponse.text());
  const rooftopFixture=await waitState(s=>s.conditions.scenario==='fixture');
  const b=rooftopFixture.simulation.baseline.summary,o=rooftopFixture.simulation.optimized.summary;
  assert.ok(Math.abs(b.utilization_pct-70)<.001&&Math.abs(o.utilization_pct-99)<.001);assert.ok(Math.abs(o.gross_value-3.102)<.001);
  pass('Reference day reproduced 70% to 99% utilization and $2.14 to $3.102 gross value');
  await selectScreen('Agent Factory');
  await page.getByRole('button',{name:/inject (software )?fault/i}).first().click();
  const broken=await waitState(s=>s.factory.tests.some(t=>!t.passed));assert.equal(broken.factory.preview.allocated,24);
  await page.getByRole('heading',{name:'Repair evidence'}).scrollIntoViewIfNeeded();
  await page.getByText('test_export_deducts_charging',{exact:true}).first().waitFor();
  await sleep(600);pass('Injected export defect produced a real failing pytest report');
  await page.getByRole('button',{name:/verify (and|&) repair/i}).first().click();
  const fixed=await waitState(s=>s.factory.status==='deployed');assert.equal(fixed.factory.preview.allocated,20);assert.ok(fixed.factory.tests.at(-1).passed);
  pass('Corrected policy passed independent tests and deployed');
  await page.getByLabel('Review planning').selectOption('deterministic');
  await page.getByRole('button',{name:/run autonomous agents/i}).first().click();
  const done=await waitState(s=>s.run.status==='completed');assert.ok(done.factory.deployed_version);
  assert.equal(done.run.planning,'deterministic');
  assert.equal(done.run.phase,'verify');
  assert.deepEqual(done.events.findLast(e=>e.run_id===done.run.id&&e.tool==='choose_review').output.attempts,[]);
  await page.getByText('Reported tokens',{exact:true}).waitFor();
  await page.getByRole('heading',{name:'Policy released to the digital twin'}).waitFor();
  await page.getByRole('button',{name:'Compute & grid',exact:true}).click();
  await page.getByRole('heading',{name:'25% less solar',exact:true}).waitFor();
  await page.getByRole('button',{name:'Open workload queue',exact:true}).click();
  await page.waitForURL('**/#computing');
  await page.locator('#gpu-workload-queue').waitFor();
  await selectScreen('Agent Factory');
  await sleep(700);await page.screenshot({path:path.join(out,'agent-factory.png')});pass('Autonomous workflow completed with timestamped tool events');
  assert.ok(done.events.some(e=>e.agent==='Grid Agent'));
  assert.ok(done.events.some(e=>e.agent==='Compute Agent'));
  await selectScreen('Energy Atlas');
  await atlasHeading.waitFor();await page.locator('.orbit-canvas').waitFor();await sleep(550);
  await page.screenshot({path:path.join(out,'energy-atlas.png')});pass('Atlas globe, dashboard and local map rendered');
  await waitState(s=>s.property.id==='tokyo-footprint-2364');pass('Atlas retained the selected Setagaya house and its regional solar profile');
  if(blender){
    const calculated=page.waitForResponse(r=>r.url().endsWith('/api/property/blender-analysis')&&r.request().method()==='POST',{timeout:120000});
    await page.goto(origin+'/#assessment',{waitUntil:'commit'});
    await dialog.getByRole('button',{name:'Yield',exact:true}).click();
    await dialog.getByText('Blender solar analysis',{exact:true}).click();
    await dialog.getByRole('button',{name:'Run Blender analysis',exact:true}).click();
    const mapped=await waitState(s=>s.property.city==='Tokyo'&&s.property.footprint_id!=null);
    const response=await calculated, report=await response.json();
    assert.ok(response.ok(),JSON.stringify(report).slice(0,350));
    assert.equal(report.footprint_id,mapped.property.footprint_id);
    assert.ok(mapped.property.roof_outline.length>=4&&report.modeled_roof_area_m2>report.footprint_area_m2);
    await dialog.getByText('Blender analysis complete.').waitFor();
    await page.screenshot({path:path.join(out,'mapped-rooftop-analysis.png')});
    await dialog.getByRole('button',{name:'Close assessment'}).click();
    await page.getByRole('button',{name:'Detected footprint',exact:true}).waitFor();
    pass('Map detection automatically calculated the selected building outline in Blender');

    await selectScreen('Agent Factory');
    await page.getByLabel('Review planning').selectOption('deterministic');
    await page.getByRole('checkbox',{name:/run blender rooftop physics/i}).check();
    await page.getByRole('button',{name:/run autonomous agents/i}).first().click();
    const reviewed=await waitState(s=>s.run.id!==done.run.id&&s.run.status!=='running',120000);
    assert.equal(reviewed.run.status,'completed',JSON.stringify(reviewed.run));
    const events=reviewed.events.filter(e=>e.run_id===reviewed.run.id);
    assert.equal(events.find(e=>e.tool==='blender_rooftop_physics').output.footprint_id,report.footprint_id);
    assert.ok(events.find(e=>e.tool==='audit_rooftop_physics_dispatch').output.passed);
    await page.getByText('Rooftop physics review',{exact:true}).waitFor();
    pass('Agents calculated, compared dispatch, and verified the mapped rooftop profile');
  }
  await recorder?.stop();
  if(recorder)results.recording=await recorder.save(path.join(out,'helios-demo.webm'));
  await page.setViewportSize({width:390,height:844});await page.evaluate(()=>window.scrollTo(0,0));await sleep(350);
  for(const name of ['Energy Atlas','Energy Fabric','Agent Factory']){
    await selectScreen(name);await sleep(300);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'Mobile overflow on '+name);
  }
  if(editorial){
    await page.goto(origin+'/#home');await entry.waitFor();await sleep(600);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'Mobile overflow on home');
    await page.screenshot({path:path.join(out,'helios-home-mobile.png')});
    await verifyScrollFlight(true);
    await page.getByRole('button',{name:'Pause orbital animation'}).click();
    await page.getByRole('button',{name:'Play orbital animation'}).waitFor();
    pass('Mobile landing page and reduced-motion control verified');
  }
  pass('All three screens fit a 390px mobile viewport');
  await page.setViewportSize({width:1400,height:870});
  await verifyEarthMap();
  assert.deepEqual(results.pageErrors,[]);pass('No uncaught browser errors');
  results.solarSource=solar.property.source;results.policy=done.factory.deployed_version;results.pytest=done.factory.tests.at(-1).test_count;
  await context.close();context=null;
  results.finished=new Date().toISOString();await fs.writeFile(path.join(out,'verification.json'),JSON.stringify(results,null,2)+'\n');
}catch(error){
  if(page)await page.screenshot({path:path.join(run,'failure.png'),timeout:8000}).catch(()=>{});
  console.error('Browser evidence:',run);throw error;
}finally{
  await context?.close().catch(()=>{});
  if(fixture?.proc.exitCode===null){
    const closed=new Promise(resolve=>fixture.proc.once('exit',resolve));
    await fs.writeFile(fixture.stopFile,'');
    await Promise.race([closed,sleep(4000)]);
    if(fixture.proc.exitCode===null)fixture.proc.kill();
  }
}
}
await verify();
