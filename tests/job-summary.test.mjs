import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { summarizeOutputs } from '../miniapp/node/jobs/summary.mjs';
import { start } from '../miniapp/node/server.mjs';
import { makeTemp } from './_tmp.mjs';

test('状态表述-单测: 全部成功/部分成功/全部失败/空', () => {
  assert.deepEqual(summarizeOutputs([]), { result: null, message: '完成' });
  assert.equal(summarizeOutputs([{ok:true},{ok:true}]).result, 'all_ok');
  assert.match(summarizeOutputs([{ok:true},{ok:true}]).message, /全部成功 2\/2/);
  const p = summarizeOutputs([{ok:true},{ok:false}]);
  assert.equal(p.result, 'partial');
  assert.match(p.message, /部分成功 1\/2/);
  assert.match(p.message, /失败 1 条/);
  const f = summarizeOutputs([{ok:false},{ok:false}]);
  assert.equal(f.result, 'all_failed');
  assert.match(f.message, /全部失败 0\/2/);
});

function ctx(dataDir, port) {
  return { pluginRoot: process.cwd(), dataDir, listen:{host:'127.0.0.1',port}, signal:new AbortController().signal, logger:{info(){},warn(){},error(){}} };
}
async function freePort() { const {createServer}=await import('node:http'); return new Promise(r=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});}); }

test('状态表述-端到端: 部分成功任务顶层 message 与 result 均为部分', async (t) => {
  const dataDir = await makeTemp('avm-summary-partial');
  const port = await freePort();
  const life = await start(ctx(dataDir, port));
  t.after(async () => { await life.dispose(); await rm(dataDir, {recursive:true,force:true}); });
  const plan = { version:1, output:{width:216,height:384,fps:15,format:'mp4'}, groups:['intro','body','outro'], pairing:'index',
    transition:{type:'xfade',name:'fade',durationSec:0.3}, audio:{bgm:null,keepOriginal:true},
    subtitles:{enabled:false,items:[]}, maxOutputs:20 };
  const created = await fetch('http://127.0.0.1:'+port+'/api/jobs',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({root:resolve('fixtures/fail-materials'),plan})});
  assert.equal(created.status,201);
  const {jobId} = await created.json();
  let job;
  for(let i=0;i<240;i++){ job=await (await fetch('http://127.0.0.1:'+port+'/api/jobs/'+jobId)).json(); if(job.state==='done'||job.state==='failed')break; await new Promise(r=>setTimeout(r,200)); }
  assert.equal(job.state,'done',job.message);
  assert.equal(job.result,'partial');
  assert.match(job.message, /部分成功 1\/2/);
  assert.equal(job.outputs.filter(o=>o.ok===true).length,1);
  assert.equal(job.outputs.filter(o=>o.ok!==true).length,1);
});

test('状态表述-页面: 前端含三种表述与 result 判定', async () => {
  const { readFile } = await import('node:fs/promises');
  const js = await readFile('miniapp/client/app.js','utf8');
  assert.match(js, /全部成功/);
  assert.match(js, /部分成功/);
  assert.match(js, /全部失败/);
  assert.match(js, /job\.result/);
});
