import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { probe } from '../miniapp/node/render/ffmpeg.mjs';
import { makeTemp } from './_tmp.mjs';

function ctx(dataDir, port) {
  return { pluginRoot: process.cwd(), dataDir, listen:{host:'127.0.0.1',port}, signal:new AbortController().signal, logger:{info(){},warn(){},error(){}} };
}
async function freePort() { const {createServer}=await import('node:http'); return new Promise(r=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}); }
function plan({ sub, bgm }) {
  return {
    version:1, output:{width:216,height:384,fps:15,format:'mp4'},
    groups:['intro','body','outro'], pairing:'index',
    transition:{type:'cut',name:null,durationSec:0},
    audio:{bgm,keepOriginal:true},
    subtitles:{enabled:!!sub, items: sub ? [{startSec:0,endSec:2,text:'测试字幕'}] : []},
    maxOutputs:1
  };
}
async function runJob(sub, bgm) {
  const dataDir = await makeTemp('avm-m3');
  const port = await freePort();
  const life = await start(ctx(dataDir, port));
  try {
    const created = await fetch('http://127.0.0.1:'+port+'/api/jobs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({root:resolve('fixtures/materials'),plan:plan({sub,bgm})})});
    const {jobId} = await created.json();
    let job;
    for(let i=0;i<240;i++){ job=await (await fetch('http://127.0.0.1:'+port+'/api/jobs/'+jobId)).json(); if(job.state==='done'||job.state==='failed')break; await new Promise(r=>setTimeout(r,200)); }
    assert.equal(job.state,'done',job.message);
    assert.equal(job.outputs.length,1);
    assert.equal(job.outputs[0].ok,true,JSON.stringify(job.outputs));
    const info = await probe('ffprobe', join(dataDir,'jobs',jobId,'outputs',job.outputs[0].file), null);
    return { job, info, dataDir, jobId };
  } finally { await life.dispose(); }
}

test('M3: 开启字幕 → 成片带 mov_text 文本轨；关闭 → 无字幕轨', { timeout:120000 }, async () => {
  const withSub = await runJob(true, null);
  assert.equal(withSub.info.hasSubtitle, true, JSON.stringify(withSub.info.streamTypes));
  assert.equal(withSub.info.hasVideo, true);
  assert.equal(withSub.info.hasAudio, true);
  await rm(withSub.dataDir,{recursive:true,force:true});

  const noSub = await runJob(false, null);
  assert.equal(noSub.info.hasSubtitle, false, JSON.stringify(noSub.info.streamTypes));
  await rm(noSub.dataDir,{recursive:true,force:true});
});

test('M3: BGM 混流 → 音画时长一致且有音轨', { timeout:120000 }, async () => {
  const r = await runJob(true, 'bgm.m4a');
  assert.equal(r.info.hasAudio, true);
  assert.equal(r.info.hasSubtitle, true);
  assert.ok(r.info.duration > 2.5 && r.info.duration < 4.5, 'duration='+r.info.duration);
  // M3 完成定义：逐流比较音画时长，而不只是容器总时长区间
  assert.ok(r.info.videoDuration > 0 && r.info.audioDuration > 0,
    '应能读到逐流时长 video=' + r.info.videoDuration + ' audio=' + r.info.audioDuration);
  assert.ok(Math.abs(r.info.videoDuration - r.info.audioDuration) < 0.05,
    '音画时长应相等 video=' + r.info.videoDuration + ' audio=' + r.info.audioDuration);
  await rm(r.dataDir,{recursive:true,force:true});
});
