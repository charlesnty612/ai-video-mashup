import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { makeTemp } from './_tmp.mjs';
import { join, resolve } from 'node:path';
import { start } from '../miniapp/node/server.mjs';

function mockContext(dataDir, port) {
  const logs = [];
  return {
    pluginRoot: process.cwd(),
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: new AbortController().signal,
    logger: { info: (c, f) => logs.push(['info', c, f]), warn: (c, f) => logs.push(['warn', c, f]), error: (c, f) => logs.push(['error', c, f]) },
    logs
  };
}

async function freePort() {
  const { createServer } = await import('node:http');
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

test('M0: 页面可打开、任务落盘、重启后恢复任务列表', async (t) => {
  const dir = await makeTemp('avm-m0-');
  const port = await freePort();
  const ctx = mockContext(dir, port);
  let lifecycle = await start(ctx);
  t.after(async () => { await lifecycle.dispose(); await rm(dir, { recursive: true, force: true }); });

  const page = await fetch('http://127.0.0.1:' + port + '/mashup');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /二创混剪/);

  const plan = { version:1, output:{width:216,height:384,fps:15,format:'mp4'}, groups:['intro','body','outro'], pairing:'index', transition:{type:'xfade',name:'fade',durationSec:0.3}, audio:{bgm:null,keepOriginal:true}, subtitles:{enabled:false,items:[]}, maxOutputs:1 };
  const created = await fetch('http://127.0.0.1:' + port + '/api/jobs', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root: resolve('fixtures/materials'), plan })
  });
  assert.equal(created.status, 201);
  const { jobId } = await created.json();
  assert.ok(jobId);

  // 等待骨架流水线把状态推进到 done
  let job;
  for (let i = 0; i < 240; i++) {
    const r = await fetch('http://127.0.0.1:' + port + '/api/jobs/' + jobId);
    job = await r.json();
    if (job.state === 'done') break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(job.state, 'done');

  // 落盘文件存在
  const saved = JSON.parse(await readFile(join(dir, 'jobs', jobId + '.json'), 'utf8'));
  assert.equal(saved.jobId, jobId);
  assert.equal(saved.state, 'done');

  // 模拟宿主回收：dispose 后用同一 dataDir 重启
  await lifecycle.dispose();
  const port2 = await freePort();
  const ctx2 = mockContext(dir, port2);
  lifecycle = await start(ctx2);
  const list = await (await fetch('http://127.0.0.1:' + port2 + '/api/jobs')).json();
  assert.equal(list.jobs.length, 1);
  assert.equal(list.jobs[0].jobId, jobId);
  assert.equal(list.jobs[0].state, 'done');
});
