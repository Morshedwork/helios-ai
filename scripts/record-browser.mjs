import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

// Store genuine browser frames during the walkthrough. Encode after the CPU-bound
// simulations and policy tests have completed so the recorder cannot delay a release.
export async function recordBrowser(context,page,run) {
  const folder=path.join(run,'capture');
  await fs.mkdir(folder);
  const cdp=await context.newCDPSession(page);
  const frames=[];
  let pending=null,last=0,failed=null,stopped=false;
  cdp.on('Page.screencastFrame',event=>{
    void cdp.send('Page.screencastFrameAck',{sessionId:event.sessionId}).catch(()=>{});
    const now=Date.now();
    if(stopped||pending||now-last<115)return;
    last=now;
    const file=path.join(folder,String(frames.length).padStart(6,'0')+'.jpg');
    pending=fs.writeFile(file,Buffer.from(event.data,'base64'))
      .then(()=>frames.push({file,at:now})).catch(e=>{failed=e;}).finally(()=>{pending=null;});
  });
  await cdp.send('Page.startScreencast',{format:'jpeg',quality:76,maxWidth:1120,maxHeight:696,everyNthFrame:2});
  async function stop(){
    if(stopped)return;
    stopped=true;await cdp.send('Page.stopScreencast').catch(()=>{});await pending;
    if(failed)throw failed;
  }
  async function save(destination){
    await stop();
    return encodeFrames(frames,destination);
  }
  return {stop,save};
}

export async function encodeFrames(frames,destination){
  if(!frames.length)throw Error('The browser produced no frames');
  const cache=process.env.PLAYWRIGHT_BROWSERS_PATH;
  const directories=(await fs.readdir(cache)).filter(x=>/^ffmpeg-\d+$/.test(x)).sort().reverse();
  if(!directories.length)throw Error('Install the Playwright FFmpeg distribution before recording');
  const distribution=path.join(cache,directories[0]);
  const binary=(await fs.readdir(distribution)).find(x=>/^ffmpeg(?:-|$)/.test(x));
  if(!binary)throw Error('The Playwright FFmpeg binary is missing');
  const fps=8;
  const encoder=spawn(path.join(distribution,binary),[
    '-loglevel','error','-f','image2pipe','-framerate',String(fps),'-probesize','32',
    '-analyzeduration','0','-c:v','mjpeg','-i','pipe:0','-y','-an','-r',String(fps),
    '-c:v','vp8','-qmin','0','-qmax','45','-crf','10','-deadline','realtime','-speed','8',
    '-b:v','1400k','-threads','1',destination
  ],{windowsHide:true,stdio:['pipe','ignore','pipe']});
  let log='';encoder.stderr.on('data',d=>{log=(log+d).slice(-2000);});
  const exit=once(encoder,'close');encoder.stdin.on('error',()=>{});
  try{
    let written=0,duration=0;
    for(let i=0;i<frames.length;i++){
      const next=frames[i+1]?.at??frames[i].at+650;
      // Preserve active animation while shortening long periods without new frames.
      duration+=Math.min(next-frames[i].at,1500);
      const target=Math.max(written+1,Math.round(duration*fps/1000));
      const img=await fs.readFile(frames[i].file);
      while(written<target){
        if(encoder.stdin.destroyed)throw Error('Video encoder closed its input: '+log);
        if(!encoder.stdin.write(img))await Promise.race([once(encoder.stdin,'drain'),exit.then(()=>{throw Error(log||'Video encoder closed');})]);
        written++;
      }
    }
    encoder.stdin.end();
    const [code]=await exit;
    if(code!==0)throw Error('Video encoding failed: '+log);
    return {capturedFrames:frames.length,videoFrames:written,framesPerSecond:fps};
  }catch(e){encoder.kill();throw e;}
}
