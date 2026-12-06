import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { makeTemp } from '../tests/_tmp.mjs';
import { resolveBinaries, probe } from '../miniapp/node/render/ffmpeg.mjs';
import { normalizeArgs, finalArgs } from '../miniapp/node/render/commands.mjs';
import { clampTransition } from '../miniapp/node/render/clamp.mjs';

const dir = await makeTemp('avm-bench2');
const work = join(dir,'work'); const out = join(dir,'out');
await mkdir(work,{recursive:true}); await mkdir(out,{recursive:true});
const bins = await resolveBinaries(process.cwd());
const W=1080,H=1920,FPS=30;
const root = resolve('fixtures/materials');
const groups = ['intro','body','outro'];
const ctx = { registerChild(){} };

function run(bin,args){
  return new Promise((res,rej)=>{
    const c=spawn(bin,[...args,'-loglevel','info','-benchmark'],{stdio:['ignore','pipe','pipe'],windowsHide:true});
    let e=''; c.stderr.on('data',d=>e+=d.toString());
    c.on('error',rej); c.on('close',code=>{
      const m=e.match(/bench:\s*utime=([\d.]+)s\s+stime=([\d.]+)s\s+rtime=([\d.]+)s/);
      res({code, utime:m?Number(m[1]):0, stime:m?Number(m[2]):0, elapsed:m?Number(m[3]):0, tail:e.slice(-300)});
    });
  });
}

let totalU=0,totalS=0,totalE=0;
const norm=[],durs=[];
for(let k=0;k<groups.length;k++){
  const src=join(root,groups[k],'clip1.mp4');
  const info=await probe(bins.ffprobe,src,ctx);
  const nout=join(work,'n'+k+'.mp4');
  const r=await run(bins.ffmpeg, normalizeArgs({input:src,output:nout,width:W,height:H,fps:FPS,duration:info.duration,hasAudio:info.hasAudio}));
  if(r.code!==0){console.log('NORM_FAIL',k,r.tail);process.exit(1);}
  totalU+=r.utime;totalS+=r.stime;totalE+=r.elapsed;
  const ni=await probe(bins.ffprobe,nout,ctx); norm.push(nout);durs.push(ni.duration);
}
const d=clampTransition(0.4,durs,FPS);
const args=finalArgs({inputs:norm,output:join(out,'final.mp4'),fps:FPS,mode:'xfade',transition:'fade',d,durations:durs,bgm:null,keepOriginal:true,srt:null});
const fr=await run(bins.ffmpeg,args);
if(fr.code!==0){console.log('FINAL_FAIL',fr.tail);process.exit(1);}
totalU+=fr.utime;totalS+=fr.stime;totalE+=fr.elapsed;
const cpu=totalU+totalS;
console.log('BENCH2 processes=4 (3 normalize + 1 xfade)');
console.log('BENCH2 wall_elapsed_sum_s='+totalE.toFixed(2));
console.log('BENCH2 cpu_utime_s='+totalU.toFixed(2)+' stime_s='+totalS.toFixed(2));
console.log('BENCH2 cpu_total_s='+cpu.toFixed(2));
console.log('BENCH2 avg_cpu_cores='+(cpu/totalE).toFixed(2));
const fi=await probe(bins.ffprobe,join(out,'final.mp4'),ctx);
console.log('BENCH2 output_duration_s='+fi.duration+' transition_clamped_s='+d);
