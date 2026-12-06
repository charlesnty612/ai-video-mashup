import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { validatePlan } from '../plan/validate.mjs';
import { scanMaterial } from '../plan/scan.mjs';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.flv', '.avi', '.webm', '.m4v', '.ts']);
const SAFE_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const MAX_CALLS = 3; // 首次 + 最多重试 2 次
const DEFAULT_TIMEOUT_MS = 60000;

function clampText(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

// 只读列出素材根目录下的轨道组与文件名；提示词只用这些元数据，不含绝对路径。
async function listRootGroups(root) {
  const groups = [];
  let entries = [];
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return groups; }
  for (const e of entries) {
    if (!e.isDirectory() || !SAFE_NAME.test(e.name)) continue;
    let files = [];
    try {
      files = (await readdir(join(root, e.name), { withFileTypes: true }))
        .filter((f) => f.isFile() && VIDEO_EXT.has(f.name.slice(f.name.lastIndexOf('.')).toLowerCase()))
        .map((f) => f.name)
        .sort(collator.compare);
    } catch {}
    groups.push({ name: e.name, count: files.length, files: files.slice(0, 50) });
  }
  return groups;
}

function buildPrompt({ rawText, errors, metadata }) {
  const lines = [
    '你是编排 JSON 纠偏助手。只输出一个 JSON 对象，不要输出解释、Markdown 或代码块。',
    '输出格式：{"plan": <合法编排对象>, "changes": [{"path": string, "from": string, "to": string, "reason": string}]}',
    '只修结构与引用错误：字段名/类型、非法组名或文件名、组名与实际目录不一致、explicit 引用不存在的素材、各组数量悬殊、maxOutputs 与实际可配对数不符。',
    '转场时长无法从文件名判断秒数，务必保守：优先用 cut 或 ≤0.5 秒的 xfade；渲染前会按真实最短片段时长复核，超限编排会被最终闸门拒绝。',
    '不得选择内容、不得编造素材、不得引入未列出的组名或文件名。',
    '素材元数据（仅文件名与数量，看不到画面内容）：'
  ];
  for (const g of metadata) {
    lines.push('- 组 ' + g.name + '：' + g.count + ' 个文件 [' + g.files.join(', ') + ']');
  }
  if (metadata.length === 0) lines.push('- （未发现可用轨道组）');
  lines.push('原始编排：' + rawText.slice(0, 4000));
  lines.push('规则校验错误：' + (errors.length ? errors.join('；') : '无'));
  lines.push('请输出修正后的 JSON。');
  return lines.join('\n');
}

function parseAssistantJson(text) {
  if (typeof text !== 'string') throw new Error('empty_reply');
  let trimmed = text.trim();
  if (trimmed.startsWith('```')) {
    trimmed = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  }
  const obj = JSON.parse(trimmed);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('bad_shape');
  return obj;
}

function sanitizeChanges(changes, planRaw, planAfter) {
  if (Array.isArray(changes) && changes.length) {
    return changes.slice(0, 50).map((c) => ({
      path: clampText(c?.path, 120),
      from: clampText(c?.from, 300),
      to: clampText(c?.to, 300),
      reason: clampText(c?.reason, 300)
    }));
  }
  // 未返回 changes 时，只对通过二次校验的 plan 做真实前后差异，不谎报未变字段。
  const out = [];
  const before = planRaw && typeof planRaw === 'object' ? planRaw : {};
  const after = planAfter && typeof planAfter === 'object' ? planAfter : {};
  for (const key of ['version', 'output', 'groups', 'pairing', 'transition', 'audio', 'subtitles', 'maxOutputs', 'sequences']) {
    const from = JSON.stringify(before[key]);
    const to = JSON.stringify(after[key]);
    if (from !== to) {
      out.push({ path: key, from: clampText(from, 300), to: clampText(to, 300), reason: 'AI 修正了该字段' });
    }
  }
  return out;
}

// 二次校验硬闸门：LLM 输出必须过 validatePlan 且引用的素材真实存在。
function gateOutput(candidate, scan, metadata) {
  const v = validatePlan(candidate);
  if (!v.ok) return { ok: false, errors: v.errors };
  const plan = v.value;
  const names = new Set(metadata.map((g) => g.name));
  const fileSet = {};
  for (const g of metadata) fileSet[g.name] = new Set(g.files);
  for (const g of plan.groups) {
    if (!names.has(g)) return { ok: false, errors: ['组 ' + g + ' 在素材目录中不存在'] };
    // 索引配对需要每组至少有一个文件
    if (plan.pairing === 'index' && (!fileSet[g] || fileSet[g].size === 0)) {
      return { ok: false, errors: ['组 ' + g + ' 无可用素材'] };
    }
  }
  if (plan.pairing === 'explicit') {
    for (const [i, seq] of plan.sequences.entries()) {
      for (const c of seq) {
        if (!names.has(c.group) || !fileSet[c.group] || !fileSet[c.group].has(c.file)) {
          return { ok: false, errors: ['sequences[' + i + '] 引用了不存在的素材 ' + c.group + '/' + c.file] };
        }
      }
    }
  }
  return { ok: true, plan };
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('assist_timeout'), { code: 'TIMEOUT' })), ms);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

export async function assistPlan({ context, root, planRaw, timeoutMs = DEFAULT_TIMEOUT_MS, deps = {} }) {
  const agent = context?.agent;
  const has = typeof context?.capabilities?.has === 'function' ? context.capabilities.has('agent.run') : true;
  if (!agent || typeof agent.run !== 'function' || !has) {
    return { ok: false, reason: 'no_agent', errors: [], warnings: ['AI 纠偏不可用：未检测到可用的宿主 Agent，规则校验结果照常显示。'] };
  }

  let rawObj = null;
  let rawText = '';
  if (typeof planRaw === 'string') {
    rawText = planRaw;
    try { rawObj = JSON.parse(rawText); } catch { rawObj = null; }
  } else if (planRaw && typeof planRaw === 'object') {
    rawObj = planRaw;
    rawText = JSON.stringify(rawObj, null, 2);
  }
  const v = validatePlan(rawObj);
  const errors = v.ok ? [] : v.errors;
  const listErr = v.ok ? null : (Array.isArray(rawObj?.groups) ? null : 'groups 不可用');
  if (listErr) errors.push(listErr);
  const metadata = await listRootGroups(root);
  if (v.ok) {
    const scan = await scanMaterial(root, v.value.groups);
    for (const g of Object.keys(scan.groups)) {
      const found = metadata.find((m) => m.name === g);
      if (found) { found.files = scan.groups[g] || []; found.count = found.files.length; }
    }
  }
  const text = buildPrompt({ rawText, errors, metadata });

  let model;
  try {
    const catalog = await agent.models();
    model = catalog?.default;
    if (!model) throw new Error('no_default_model');
  } catch (e) {
    return { ok: false, reason: 'unavailable', errors: [], warnings: ['AI 纠偏不可用：模型列表不可用（' + clampText(e?.code || e?.message || 'unknown', 120) + '）。'] };
  }

  let lastText = '';
  let parseFailed = false;
  let timedOut = false;
  let unavailable = null;
  for (let call = 0; call < MAX_CALLS; call++) {
    const onEvent = (event) => {
      if (event?.type === 'permission.requested') {
        try {
          void agent.reply({ sessionId: event.sessionId, requestId: event.requestId, decision: 'deny' }).catch(() => {});
        } catch {}
      }
    };
    try {
      const result = await withTimeout(
        Promise.resolve(agent.run({ text, model }, { onEvent })),
        timeoutMs
      );
      if (result?.status === 'error') {
        unavailable = result?.error || 'turn_error';
        break;
      }
      if (result?.status === 'aborted') {
        timedOut = true;
        break;
      }
      lastText = result?.text || '';
      const parsed = parseAssistantJson(lastText);
      // 二次校验：硬闸门
      const gated = gateOutput(parsed.plan, null, metadata);
      if (!gated.ok) {
        return { ok: false, reason: 'invalid_output', errors: gated.errors, warnings: ['AI 输出未通过二次校验，已丢弃，不会写入页面或进入渲染。'] };
      }
      const changes = sanitizeChanges(parsed.changes, rawObj, gated.plan);
      return { ok: true, plan: gated.plan, changes, warnings: [] };
    } catch (e) {
      const code = e?.code || '';
      if (code === 'TIMEOUT') { timedOut = true; break; }
      if (['NOT_PERMITTED','PERMISSION_DENIED','AGENT_UNAVAILABLE','BUSY','INVALID_ARGUMENTS','SESSION_NOT_FOUND'].includes(code)) {
        unavailable = code; break;
      }
      if (e instanceof SyntaxError || /JSON|json|bad_shape|empty_reply/.test(e?.message || '')) {
        parseFailed = true;
        continue; // 最多重试 2 次
      }
      unavailable = clampText(e?.code || e?.message || 'agent_error', 120);
      break;
    }
  }
  if (timedOut) return { ok: false, reason: 'timeout', errors: [], warnings: ['AI 纠偏超时（' + Math.round(timeoutMs / 1000) + ' 秒），规则校验结果照常显示。'] };
  if (unavailable) return { ok: false, reason: 'unavailable', errors: [], warnings: ['AI 纠偏不可用：' + String(unavailable) + '，规则校验结果照常显示。'] };
  if (parseFailed) return { ok: false, reason: 'parse_failed', errors: [], warnings: ['AI 返回内容无法解析为合法 JSON（已重试 2 次），原编排未被修改。'] };
  return { ok: false, reason: 'unavailable', errors: [], warnings: ['AI 纠偏未完成，规则校验结果照常显示。'] };
}
