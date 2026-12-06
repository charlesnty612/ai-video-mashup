import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { validatePlan } from '../miniapp/node/plan/validate.mjs';
import { transitionUpperBound } from '../miniapp/node/render/clamp.mjs';
import { start } from '../miniapp/node/server.mjs';
import { makeTemp } from './_tmp.mjs';

function plan(durationSec, type = 'xfade') {
  return {
    version: 1, output: { width: 216, height: 384, fps: 15, format: 'mp4' },
    groups: ['intro', 'body', 'outro'], pairing: 'index',
    transition: { type, name: type === 'xfade' ? 'fade' : null, durationSec },
    audio: { bgm: null, keepOriginal: true },
    subtitles: { enabled: false, items: [] }, maxOutputs: 20
  };
}

// 运行时用 ffmpeg 自造测试片段，不依赖任何随仓库分发的素材；写入临时目录，测试结束清理。
function makeClip(path, durationSec) {
  const r = spawnSync('ffmpeg', [
    '-y', '-nostdin', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=steelblue:s=216x384:d=' + durationSec + ':r=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=' + durationSec,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', path
  ], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'ffmpeg 生成测试素材失败：' + (r.stderr || '').slice(0, 200));
}

async function makeMaterialRoot(t) {
  const root = await makeTemp('avm-gate-mat-');
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  for (const g of ['intro', 'body', 'outro']) await mkdir(join(root, g), { recursive: true });
  // 最短片段 2 秒：@15fps 上限 = 2 - 1/15 ≈ 1.933s，6s 越界应被拒。
  makeClip(join(root, 'intro', 'clip1.mp4'), 2);
  makeClip(join(root, 'body', 'clip1.mp4'), 3);
  makeClip(join(root, 'outro', 'clip1.mp4'), 2);
  return root;
}

test('闸门-单测: transitionUpperBound 取最短片段减一帧', () => {
  assert.ok(Math.abs(transitionUpperBound([2, 3, 2], 30) - (2 - 1 / 30)) < 1e-9);
  assert.equal(transitionUpperBound([2], 30), 0, '单片段无转场');
  assert.equal(transitionUpperBound([0.02, 1], 30), 0, '短于一帧返回 0');
});

test('闸门-单测: 提供真实时长时越界转场被拒，给出可读原因', () => {
  const r = validatePlan(plan(6), { clipDurationsSec: [2, 3, 2] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /超过最短片段|上限/.test(e)), JSON.stringify(r.errors));
  assert.ok(r.errors.some((e) => /6s/.test(e)), JSON.stringify(r.errors));
});

test('闸门-单测: 合法转场通过；无时长参数时保持原 0..10 行为', () => {
  assert.equal(validatePlan(plan(0.4), { clipDurationsSec: [2, 3, 2] }).ok, true);
  assert.equal(validatePlan(plan(6)).ok, true, '无时长信息时维持原校验，兼容 assist 阶段');
  assert.equal(validatePlan(plan(11)).ok, false, '原 0..10 上限仍在');
});

test('闸门-端到端: 越界转场被整体拒绝（failed + 零成片），合法 cut 正常产出约 7 秒成片', async (t) => {
  const materialRoot = await makeMaterialRoot(t);
  const dataDir = await makeTemp('avm-gate-e2e-');
  t.after(async () => { await rm(dataDir, { recursive: true, force: true }); });
  const { createServer } = await import('node:http');
  const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const ctx = { pluginRoot: process.cwd(), dataDir, listen: { host: '127.0.0.1', port }, signal: new AbortController().signal, logger: { info(){}, warn(){}, error(){} } };
  const life = await start(ctx);
  t.after(async () => { await life.dispose(); });

  async function submit(p) {
    const created = await fetch('http://127.0.0.1:' + port + '/api/jobs', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: materialRoot, plan: p })
    });
    assert.equal(created.status, 201);
    const { jobId } = await created.json();
    let job;
    for (let i = 0; i < 300; i++) {
      job = await (await fetch('http://127.0.0.1:' + port + '/api/jobs/' + jobId)).json();
      if (job.state === 'done' || job.state === 'failed') break;
      await new Promise((r) => setTimeout(r, 200));
    }
    return job;
  }

  // 1) 越界：xfade 6s > 最短片段 2s 的上限 → 必须 failed、message 可读、零成片。
  const bad = await submit(plan(6));
  assert.equal(bad.state, 'failed', '越界转场应使任务失败，实测 ' + bad.state + ' / ' + bad.message);
  assert.match(bad.message, /转场|上限|最短片段|相邻片段/);
  assert.equal(bad.outputs.length, 0, '闸门拒绝时不应产出成片');

  // 2) 合法：cut 无转场 → 三条 2/3/2 秒片段应拼成约 7 秒成片（闸门不应误伤）。
  const good = await submit(plan(0, 'cut'));
  assert.equal(good.state, 'done', good.message);
  assert.equal(good.outputs.length, 1, JSON.stringify(good.outputs));
  assert.equal(good.outputs[0].ok, true, JSON.stringify(good.outputs));
  assert.ok(good.outputs[0].durationSec > 6.5 && good.outputs[0].durationSec < 7.5,
    '合法成片应约 7 秒，实测 ' + good.outputs[0].durationSec);
});
