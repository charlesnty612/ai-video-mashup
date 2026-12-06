import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { makeTemp } from '../tests/_tmp.mjs';
import { resolveBinaries, probe } from '../miniapp/node/render/ffmpeg.mjs';
import { normalizeArgs, finalArgs } from '../miniapp/node/render/commands.mjs';

const input = process.argv[2];
if (!input) { console.error('用法: node tools/benchmark-real.mjs <真实素材路径>'); process.exit(2); }
const dir = await makeTemp('avm-bench-real');
const work = join(dir,'work'), out = join(dir,'out');
await mkdir(work,{recursive:true}); await mkdir(out,{recursive:true});
const bins = await resolveBinaries(process.cwd());
const ctx = { registerChild(){} };
const srcInfo = await probe(bins.ffprobe, input, ctx);
console.log('INPUT spec codec=h264 width='+srcInfo.width+' height='+srcInfo.height+' fps='+srcInfo.fps.toFixed(3)+' duration_s='+srcInfo.duration.toFixed(3)+' hasAudio='+srcInfo.hasAudio);

function run(args,label){
  return new Promise((res,rej)=>{
    const c=spawn(bins.ffmpeg,[...args,'-loglevel','info','-benchmark'],{stdio:['ignore','pipe','pipe'],windowsHide:true});
    let e=''; c.stderr.on('data',d=>e+=d.toString());
    c.on('error',rej); c.on('close',code=>{
      const m=e.match(/bench:\s*utime=([\d.]+)s\s+stime=([\d.]+)s\s+rtime=([\d.]+)s/);
      if(code!==0){ console.log(label+'_FAILED tail='+e.slice(-500)); process.exit(1); }
      res({utime:m?Number(m[1]):0,stime:m?Number(m[2]):0,rtime:m?Number(m[3]):0});
    });
  });
}

const W=1080,H=1920,FPS=30;
const nout=join(work,'norm.mp4');
const nres=await run(normalizeArgs({input,output:nout,width:W,height:H,fps:FPS,duration:srcInfo.duration,hasAudio:srcInfo.hasAudio}),'NORMALIZE');
const ni=await probe(bins.ffprobe,nout,ctx);
console.log('NORMALIZE spec width='+ni.width+' height='+ni.height+' fps='+ni.fps.toFixed(3)+' duration_s='+ni.duration.toFixed(3));
const final=join(out,'final.mp4');
const fres=await run(finalArgs({inputs:[nout],output:final,fps:FPS,mode:'cut',transition:null,d:0,durations:[ni.duration],bgm:null,keepOriginal:true,srt:null}),'FINAL');
const fi=await probe(bins.ffprobe,final,ctx);
const wall=nres.rtime+fres.rtime, cpu=nres.utime+nres.stime+fres.utime+fres.stime;
console.log('STAGE normalize rtime='+nres.rtime.toFixed(3)+'s cpu='+(nres.utime+nres.stime).toFixed(3)+'s');
console.log('STAGE final     rtime='+fres.rtime.toFixed(3)+'s cpu='+(fres.utime+fres.stime).toFixed(3)+'s');
console.log('TOTAL wall_s='+wall.toFixed(3)+' cpu_s='+cpu.toFixed(3)+' avg_cores='+(cpu/wall).toFixed(2));
console.log('OUTPUT spec width='+fi.width+' height='+fi.height+' fps='+fi.fps.toFixed(3)+' duration_s='+fi.duration.toFixed(3)+' hasAudio='+fi.hasAudio);
