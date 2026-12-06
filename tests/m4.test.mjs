import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { probe } from '../miniapp/node/render/ffmpeg.mjs';
import { makeTemp } from './_tmp.mjs';

function ctx(dataDir, port) {
  return { pluginRoot: process.cwd(), dataDir, listen:{host:'127.0.0.1',port}, signal:new AbortController().signal, logger:{info(){},warn(){},error(){}} };
}
async function freePort() { const {createServer}=await import('node:http'); return new Promise(r=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}); }
function basePlan(root, extra) {
  return { version:1, output:{width:216,height:384,fps:15,format:'mp4'}, groups:['intro','body','outro'], pairing:'index',
    transition:{type:'xfade',name:'fade',durationSec:0.3}, audio:{bgm:null,keepOriginal:true},
    subtitles:{enabled:false,items:[]}, maxOutputs:20, ...extra };
}
async function createJob(port, root, plan) {
  const r = await fetch('http://127.0.0.1:'+port+'/api/jobs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({root,plan})});
  assert.equal(r.status,201); return (await r.json()).jobId;
}
async function getJob(port, id) { return (await fetch('http://127.0.0.1:'+port+'/api/jobs/'+id)).json(); }

test('M4: 失败隔离——一条素材损坏不影响其它成片，逐条记录 ok/error', { timeout:120000 }, async () => {
  const dataDir = await makeTemp('avm-m4-fail');
  const port = await freePort();
  const life = await start(ctx(dataDir, port));
  try {
    const id = await createJob(port, resolve('fixtures/fail-materials'), basePlan('', {}));
    let job;
    for(let i=0;i<240;i++){ job=await getJob(port,id); if(job.state==='done'||job.state==='failed')break; await new Promise(r=>setTimeout(r,200)); }
    assert.equal(job.state,'done',job.message);
    assert.equal(job.outputs.length,2);
    const oks = job.outputs.filter(o=>o.ok===true), errs = job.outputs.filter(o=>o.ok!==true);
    assert.equal(oks.length,1,JSON.stringify(job.outputs));
    assert.equal(errs.length,1,JSON.stringify(job.outputs));
    assert.ok(errs[0].error && errs[0].error.length>0);
    const info = await probe('ffprobe', join(dataDir,'jobs',id,'outputs',oks[0].file), null);
    assert.equal(info.hasVideo,true);
  } finally { await life.dispose(); await rm(dataDir,{recursive:true,force:true}); }
});

test('M4: 无音轨片段补静音轨，成片仍有音轨', { timeout:120000 }, async () => {
  const dataDir = await makeTemp('avm-m4-noaudio');
  const port = await freePort();
  const life = await start(ctx(dataDir, port));
  try {
    const id = await createJob(port, resolve('fixtures/noaudio-materials'), basePlan('', {maxOutputs:1}));
    let job;
    for(let i=0;i<240;i++){ job=await getJob(port,id); if(job.state==='done'||job.state==='failed')break; await new Promise(r=>setTimeout(r,200)); }
    assert.equal(job.state,'done',job.message);
    assert.equal(job.outputs[0].ok,true,JSON.stringify(job.outputs));
    const info = await probe('ffprobe', join(dataDir,'jobs',id,'outputs',job.outputs[0].file), null);
    assert.equal(info.hasAudio,true,'应补静音轨');
  } finally { await life.dispose(); await rm(dataDir,{recursive:true,force:true}); }
});

test('M4: 中断后续跑，已完成成片不重复渲染', { timeout:180000 }, async () => {
  const dataDir = await makeTemp('avm-m4-resume');
  const port = await freePort();
  const life = await start(ctx(dataDir, port));
  try {
    const id = await createJob(port, resolve('fixtures/many-materials'), basePlan('', {maxOutputs:6}));
    // 等待至少一条完成
    let job, firstFile;
    for(let i=0;i<240;i++){
      job=await getJob(port,id);
      const done = (job.outputs||[]).find(o=>o.ok===true);
      if(done){ firstFile=done.file; break; }
      if(job.state==='failed') break;
      await new Promise(r=>setTimeout(r,100));
    }
    assert.ok(firstFile,'应至少完成一条');
    const before = await stat(join(dataDir,'jobs',id,'outputs',firstFile));
    const beforeMtime = before.mtimeMs;

    const cancel = await fetch('http://127.0.0.1:'+port+'/api/jobs/'+id+'/cancel',{method:'POST'});
    assert.equal(cancel.status,200);
    job = await getJob(port,id);
    assert.equal(job.state,'interrupted',job.state);

    const resume = await fetch('http://127.0.0.1:'+port+'/api/jobs/'+id+'/resume',{method:'POST'});
    assert.equal(resume.status,200);
    for(let i=0;i<400;i++){ job=await getJob(port,id); if(job.state==='done'||job.state==='failed')break; await new Promise(r=>setTimeout(r,150)); }
    assert.equal(job.state,'done',job.message);
    assert.equal(job.outputs.filter(o=>o.ok===true).length,6,JSON.stringify(job.outputs.map(o=>({i:o.index,ok:o.ok}))));
    const after = await stat(join(dataDir,'jobs',id,'outputs',firstFile));
    assert.equal(after.mtimeMs,beforeMtime,'已完成成片不应被重写');
  } finally { await life.dispose(); await rm(dataDir,{recursive:true,force:true}); }
});

test('M4: 宿主回收后，运行中的任务明确标记为 interrupted', async () => {
  const dataDir = await makeTemp('avm-m4-reclaim');
  const port = await freePort();
  let life = await start(ctx(dataDir, port));
  const id = await createJob(port, resolve('fixtures/many-materials'), basePlan('', {maxOutputs:6}));
  // 等到状态进入 rendering/planning 即停止
  for(let i=0;i<100;i++){ const j=await getJob(port,id); if(j.state==='rendering'||j.state==='planning')break; await new Promise(r=>setTimeout(r,50)); }
  await life.dispose();
  // 重启同一 dataDir
  const port2 = await freePort();
  life = await start(ctx(dataDir, port2));
  try {
    const job = await getJob(port2,id);
    assert.equal(job.state,'interrupted',job.state);
    assert.equal(job.cancelRequested,true);
  } finally { await life.dispose(); await rm(dataDir,{recursive:true,force:true}); }
});
