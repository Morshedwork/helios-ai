import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {recordBrowser} from './record-browser.mjs';

export async function recordSetagaya({context,page,origin,out,run}){
  await page.setViewportSize({width:1440,height:900});
  await page.goto(origin+'/#map',{waitUntil:'commit',timeout:90000});
  const map=page.getByLabel('Interactive Earth map',{exact:true});
  await map.waitFor();
  // Leaflet paints the selected outline into a canvas. The initial aerial
  // camera is centered on the selected building's geographic centroid.
  await map.locator('canvas').first().waitFor({state:'attached'});
  const aerial=map.locator('img[src$="/assets/setagaya-gsi-aerial.jpg"]');
  await aerial.first().evaluate(image=>image.decode());
  await page.evaluate(()=>document.fonts.ready);
  await map.scrollIntoViewIfNeeded();
  const recorder=await recordBrowser(context,page,run);
  const wait=ms=>page.waitForTimeout(ms);
  try{
    await wait(1400);
    const box=await map.boundingBox();
    assert.ok(box&&box.width>5&&box.height>5);
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x-55,y+30);
    await page.mouse.move(x,y,{steps:12});
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url().includes('/api/map/identify-roof?')&&r.request().method()==='GET'),
      page.mouse.click(x,y)
    ]);
    assert.equal(response.status(),200);
    const identified=await response.json();
    assert.equal(identified.site_id,'tokyo-footprint-2364');
    console.log('PASS Polygon click identified the mapped Setagaya house');
    const open=page.getByRole('link',{name:'Open 3D roof',exact:true});
    await open.waitFor();await wait(1100);await open.click();
    const dialog=page.getByRole('dialog',{name:'3D rooftop assessment'});
    await dialog.waitFor();
    const panels=dialog.getByRole('checkbox',{name:'Proposed panels',exact:true});
    const lidar=dialog.getByRole('checkbox',{name:'LiDAR points',exact:true});
    await panels.waitFor();
    await dialog.locator('canvas, .solar-view svg').first().waitFor({state:'attached'});
    const site=(await (await fetch(origin+'/api/state')).json()).property;
    assert.equal(site.id,identified.site_id);
    assert.equal(site.roof_model.panel_layout.length,13);
    const roofData=dialog.locator('dl').first();
    assert.match(await roofData.innerText(),/Proposed panels\s+13/i);
    await wait(1100);
    await panels.uncheck();await wait(1200);
    await lidar.check();await wait(1700);
    assert.equal(await panels.isChecked(),false);
    assert.equal(await lidar.isChecked(),true);
    const viewport=dialog.locator('.solar-viewport:visible').first();
    const view=await viewport.boundingBox();
    assert.ok(view&&view.width>100&&view.height>100);
    const cx=view.x+.5*view.width,cy=view.y+.55*view.height;
    await page.mouse.move(cx,cy);await page.mouse.down();
    await page.mouse.move(cx+48,cy-3,{steps:18});await page.mouse.up();await wait(650);
    await lidar.uncheck();await panels.check();await wait(1300);
    await page.mouse.move(12,12);
    await page.screenshot({path:path.join(out,'setagaya-measured-roof.png')});
    console.log('PASS Measured roof, laser returns, and thirteen proposed modules');
    await dialog.getByRole('button',{name:'Yield',exact:true}).click();
    const hour=dialog.getByRole('slider',{name:'Assessment hour'});
    await hour.waitFor();
    const hourly=[];
    for(const h of [8,12,16]){
      await hour.fill(String(h));
      const number=await dialog.getByText('Estimated hourly yield',{exact:true}).locator('..').locator('dd').innerText();
      assert.ok(Math.abs(parseFloat(number.replaceAll(',',''))-site.solar_profile[h])<=.00051,
                'Rendered yield at '+h+' should match the fitted-model hourly estimate');
      hourly.push({hour:h,kwh:site.solar_profile[h]});
      await wait(1050);
    }
    await hour.fill('12');await wait(1200);
    await recorder.stop();
    const recording=await recorder.save(path.join(run,'roof-demo.webm'));
    await fs.copyFile(path.join(run,'roof-demo.webm'),path.join(out,'setagaya-roof-demo.webm'));
    await fs.writeFile(path.join(out,'setagaya-demo-verification.json'),JSON.stringify({
      building:site.roof_model.building_id,site:site.id,clicked:[x,y],
      panelCount:site.roof_model.panel_layout.length,capacityKwp:site.capacity_kw,hourly,recording
    },null,2)+'\n');
    console.log('PASS 3D roof walkthrough and independently checked hourly yield',recording);
  }finally{await recorder.stop();}
}
