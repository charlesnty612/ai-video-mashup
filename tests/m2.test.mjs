import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { makeTemp } from './_tmp.mjs';
import { join, resolve } from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { probe } from '../miniapp/node/render/ffmpeg.mjs';

function ctx(dataDir, port) {
  return {
    pluginRoot: process.cwd(), dataDir,
    listen: { host: '127.0.0.1', port },
    signal: new AbortController().signal,
    logger: { info(){}, warn(){}, error(){} }
  };
}
async function freePort() {
  const { createServer } = await import('node:http');
  return new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
}
const plan = (durationSec) => ({
  version: 1, output: { width: 216, height: 384, fps: 15, format: 'mp4' },
  groups: ['intro', 'body', 'outro'], pairing: 'index',
  transition: { type: 'xfade', name: 'fade', durationSec },
  audio: { bgm: null, keepOriginal: true },
  subtitles: { enabled: false, items: [] }, maxOutputs: 20
});

test('M2: 真实 ffmpeg 产出 9:16 成片，逐条记录 ok，规格正确', { timeout: 120000 }, async (t) => {
  const dataDir = await makeTemp('avm-m2-');
  const port = await freePort();
  const lifecycle = await start(ctx(dataDir, port));
  t.after(async () => { await lifecycle.dispose(); await rm(dataDir, { recursive: true, force: true }); });

  const created = await fetch('http://127.0.0.1:' + port + '/api/jobs', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root: resolve('fixtures/materials'), plan: plan(0.3) })
  });
  assert.equal(created.status, 201);
  const { jobId } = await created.json();

  let job;
  for (let i = 0; i < 240; i++) {
    job = await (await fetch('http://127.0.0.1:' + port + '/api/jobs/' + jobId)).json();
    if (job.state === 'done' || job.state === 'failed') break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(job.state, 'done', job.message);
  assert.equal(job.outputs.length, 2);
  assert.ok(job.outputs.every((o) => o.ok === true), JSON.stringify(job.outputs));

  for (const o of job.outputs) {
    const file = join(dataDir, 'jobs', jobId, 'outputs', o.file);
    const info = await probe('ffprobe', file, null);
    assert.equal(info.hasVideo, true);
    assert.equal(info.hasAudio, true);
    assert.equal(info.width, 216, 'width=' + info.width + ' 应等于目标 9:16 宽度');
    assert.equal(info.height, 384, 'height=' + info.height + ' 应等于目标 9:16 高度');
    assert.ok(Math.abs(info.fps - 15) < 0.01, 'fps=' + info.fps + ' 应等于目标 15');
    assert.ok(info.duration > 1.0, 'duration=' + info.duration);
    assert.ok(info.duration > 2.5 && info.duration < 3.5, 'duration=' + info.duration);
  }
});

test('M2: 转场时长超过最短片段时被最终闸门拒绝，不再静默钳制吃掉内容', { timeout: 120000 }, async (t) => {
  const dataDir = await makeTemp('avm-m2c-');
  const port = await freePort();
  const lifecycle = await start(ctx(dataDir, port));
  t.after(async () => { await lifecycle.dispose(); await rm(dataDir, { recursive: true, force: true }); });

  const created = await fetch('http://127.0.0.1:' + port + '/api/jobs', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root: resolve('fixtures/materials'), plan: plan(9.9) })
  });
  assert.equal(created.status, 201);
  const { jobId } = await created.json();
  let job;
  for (let i = 0; i < 240; i++) {
    job = await (await fetch('http://127.0.0.1:' + port + '/api/jobs/' + jobId)).json();
    if (job.state === 'done' || job.state === 'failed') break;
    await new Promise((r) => setTimeout(r, 250));
  }
  // 旧行为：钳制到 1.133s 仍渲染成功（成片从 3.6s 塌到 1.33s）。
  // 新行为：越界编排在渲染前被最终闸门整体拒绝，message 含可读原因。
  assert.equal(job.state, 'failed', job.message);
  assert.match(job.message, /转场|上限|最短片段/);
  assert.equal(job.outputs.length, 0, '闸门拒绝时不应产出成片');
});
