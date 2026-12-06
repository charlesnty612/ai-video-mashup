import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { assistPlan } from '../miniapp/node/agent/assist.mjs';
import { makeTemp } from './_tmp.mjs';

const ROOT = resolve('fixtures/materials');
const VALID = {
  version: 1, output: { width: 216, height: 384, fps: 15, format: 'mp4' },
  groups: ['intro', 'body', 'outro'], pairing: 'index',
  transition: { type: 'cut', name: null, durationSec: 0 },
  audio: { bgm: null, keepOriginal: true }, subtitles: { enabled: false, items: [] }, maxOutputs: 2
};
const BAD = { ...VALID, version: 2 };

function agentCtx(overrides = {}) {
  const agent = {
    models: async () => ({ models: [{ providerId: 'mock', modelId: 'm1' }], default: { providerId: 'mock', modelId: 'm1' } }),
    run: async () => ({ status: 'finished', text: '' }),
    reply: async () => {},
    ...overrides
  };
  return { context: { agent, capabilities: { has: () => true } }, agent };
}

test('LLM 用例1: 非法 plan + mock 返回合法 plan → ok:true，changes 非空', async () => {
  const { context } = agentCtx({
    run: async () => ({ status: 'finished', text: JSON.stringify({
      plan: VALID, changes: [{ path: 'version', from: '2', to: '1', reason: '首版只支持 version 1' }]
    }) })
  });
  const r = await assistPlan({ context, root: ROOT, planRaw: JSON.stringify(BAD) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(Array.isArray(r.changes) && r.changes.length > 0);
  assert.equal(r.plan.version, 1);
});

test('LLM 用例2: mock 返回仍非法的 plan → ok:false / invalid_output，不带 plan', async () => {
  const { context } = agentCtx({
    run: async () => ({ status: 'finished', text: JSON.stringify({ plan: BAD, changes: [] }) })
  });
  const r = await assistPlan({ context, root: ROOT, planRaw: JSON.stringify(BAD) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'invalid_output');
  assert.equal(r.plan, undefined);
});

test('LLM 用例3: mock 返回引用不存在素材的 explicit 序列 → invalid_output', async () => {
  const plan = { ...VALID, pairing: 'explicit', sequences: [[{ group: 'intro', file: 'MISSING.mp4' }]] };
  const { context } = agentCtx({
    run: async () => ({ status: 'finished', text: JSON.stringify({ plan, changes: [] }) })
  });
  const r = await assistPlan({ context, root: ROOT, planRaw: JSON.stringify(BAD) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'invalid_output');
  assert.equal(r.plan, undefined);
});

test('LLM 用例4: mock 抛错/超时/非 JSON → unavailable / timeout / parse_failed，且原因非空', async () => {
  const errCtx = agentCtx({
    run: async () => { throw Object.assign(new Error('agent down'), { code: 'AGENT_UNAVAILABLE' }); }
  }).context;
  const r1 = await assistPlan({ context: errCtx, root: ROOT, planRaw: JSON.stringify(BAD) });
  assert.equal(r1.reason, 'unavailable');
  assert.ok((r1.warnings || []).length > 0 || r1.reason);

  const hangCtx = agentCtx({ run: () => new Promise(() => {}) }).context;
  const r2 = await assistPlan({ context: hangCtx, root: ROOT, planRaw: JSON.stringify(BAD), timeoutMs: 200 });
  assert.equal(r2.reason, 'timeout');
  assert.ok((r2.warnings || []).length > 0 || r2.reason);

  let calls = 0;
  const badCtx = agentCtx({
    run: async () => { calls++; return { status: 'finished', text: 'this is not json' }; }
  }).context;
  const r3 = await assistPlan({ context: badCtx, root: ROOT, planRaw: JSON.stringify(BAD) });
  assert.equal(r3.reason, 'parse_failed');
  assert.ok((r3.warnings || []).length > 0 || r3.reason);
  assert.ok(calls <= 3, '最多首次 + 2 次重试，实测 ' + calls);
});

test('LLM 用例5: 无 context.agent → HTTP 503 且 reason:no_agent', async (t) => {
  const dataDir = await makeTemp('avm-llm-noagent');
  const { createServer } = await import('node:http');
  const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const ctx = { pluginRoot: process.cwd(), dataDir, listen: { host: '127.0.0.1', port }, signal: new AbortController().signal, logger: { info(){}, warn(){}, error(){} } };
  const life = await start(ctx);
  t.after(async () => { await life.dispose(); await import('node:fs/promises').then((fs) => fs.rm(dataDir, { recursive: true, force: true })); });
  const res = await fetch('http://127.0.0.1:' + port + '/api/plan/assist', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root: ROOT, planRaw: JSON.stringify(BAD) })
  });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.reason, 'no_agent');
  assert.ok((body.warnings || []).length > 0);
});

test('LLM 用例6: 页面与脚本包含能力边界与失败提示文案', async () => {
  const html = await readFile('miniapp/client/index.html', 'utf8');
  const js = await readFile('miniapp/client/app.js', 'utf8');
  assert.match(html, /看不到画面内容/);
  assert.match(js, /看不到画面内容/);
  assert.match(js, /规则校验结果照常显示/);
  assert.match(js, /AI 纠偏未完成/);
});


test('LLM 用例7: mock 返回合法 plan 但不带 changes → 兜底只列真实变化字段且 to 非空', async () => {
  // 原始 plan 仅 version 错误；AI 修正后应与原 plan 只有 version 一处不同。
  const original = { ...BAD };
  const fixed = { ...VALID };
  const { context } = agentCtx({
    run: async () => ({ status: 'finished', text: JSON.stringify({ plan: fixed }) })
  });
  const r = await assistPlan({ context, root: ROOT, planRaw: JSON.stringify(original) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(Array.isArray(r.changes) && r.changes.length >= 1, '兜底应给出至少一条真实改动');
  assert.equal(r.changes.length, 1, '只应有一条真实变化字段，实测 ' + JSON.stringify(r.changes));
  assert.equal(r.changes[0].path, 'version');
  assert.ok(r.changes[0].to && r.changes[0].to.length > 0, 'to 必须非空');
  assert.ok(r.changes[0].from && r.changes[0].from.length > 0, 'from 必须非空');
  // 未变化的字段不应被列出
  for (const ch of r.changes) assert.notEqual(ch.path, 'groups');
});
