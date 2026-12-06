const XFADE_NAMES = new Set([
  'fade','wipeleft','wiperight','wipeup','wipedown','slideleft','slideright','slideup','slidedown',
  'circlecrop','rectcrop','distance','fadeblack','fadewhite','radial','smoothleft','smoothright',
  'smoothup','smoothdown','circleopen','circleclose','vertopen','vertclose','horzopen','horzclose',
  'dissolve','pixelize','diagtl','diagtr','diagbl','diagbr','hlslice','hrslice','vuslice','vdslice',
  'hblur','fadegrays','wipetl','wipetr','wipebl','wipebr','splash','hlwind','hrwind'
]);
const SAFE_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_FILE = /^[A-Za-z0-9._ -]{1,200}$/;
import { transitionUpperBound } from '../render/clamp.mjs';

export function validatePlan(raw, options = {}) {
  const errors = [];
  const fail = (m) => errors.push(m);

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, value: null, errors: ['编排必须是 JSON 对象'] };
  }
  if (raw.version !== 1) fail('version 必须为 1');

  const out = raw.output;
  if (!out || typeof out !== 'object') fail('output 缺失');
  const width = out?.width, height = out?.height, fps = out?.fps, format = out?.format;
  if (!Number.isInteger(width) || width < 16 || width > 4096) fail('output.width 必须为 16..4096 的整数');
  if (!Number.isInteger(height) || height < 16 || height > 4096) fail('output.height 必须为 16..4096 的整数');
  if (typeof fps !== 'number' || !isFinite(fps) || fps <= 0 || fps > 120) fail('output.fps 必须为 0..120 的数');
  if (format !== 'mp4') fail('output.format 首版仅支持 mp4');

  const groups = raw.groups;
  if (!Array.isArray(groups) || groups.length === 0) fail('groups 必须是非空数组');
  else {
    const seen = new Set();
    for (const g of groups) {
      if (typeof g !== 'string' || !SAFE_NAME.test(g) || g === '.' || g === '..') {
        fail('groups 含非法组名：' + String(g));
      } else if (seen.has(g)) fail('groups 重复：' + g);
      seen.add(g);
    }
  }

  const pairing = raw.pairing;
  if (pairing !== 'index' && pairing !== 'explicit') fail('pairing 必须为 index 或 explicit');

  const tr = raw.transition;
  if (!tr || typeof tr !== 'object') fail('transition 缺失');
  else {
    if (tr.type !== 'xfade' && tr.type !== 'cut') fail('transition.type 必须为 xfade 或 cut');
    if (tr.type === 'xfade' && !XFADE_NAMES.has(String(tr.name))) fail('transition.name 不是支持的 xfade 转场');
    if (typeof tr.durationSec !== 'number' || !isFinite(tr.durationSec) || tr.durationSec < 0 || tr.durationSec > 10) {
      fail('transition.durationSec 必须为 0..10 的数');
    }
    // 硬闸门：若提供实际参与拼接的片段时长，转场不得超过最短片段减一帧。
    // 这是「规则校验是最终闸门」的落点；渲染侧 clampTransition 仅作兜底。
    if (tr.type === 'xfade' && Array.isArray(options.clipDurationsSec)) {
      const upper = transitionUpperBound(options.clipDurationsSec, fps);
      if (upper <= 0) {
        fail('片段不足或过短：转场不可用（最短片段须大于一帧且至少两段）');
      } else if (typeof tr.durationSec === 'number' && isFinite(tr.durationSec) && tr.durationSec > upper + 1e-9) {
        fail('transition.durationSec ' + tr.durationSec + 's 超过最短片段允许的上限 ' + upper.toFixed(3) + 's（最短片段减一帧），会吃掉成片内容；请减小转场时长或改用 cut');
      }
    }
  }

  const audio = raw.audio;
  if (!audio || typeof audio !== 'object') fail('audio 缺失');
  else {
    if (audio.bgm !== null && (typeof audio.bgm !== 'string' || !SAFE_FILE.test(audio.bgm))) fail('audio.bgm 必须为 null 或安全文件名');
    if (typeof audio.keepOriginal !== 'boolean') fail('audio.keepOriginal 必须为布尔值');
  }

  const sub = raw.subtitles;
  if (!sub || typeof sub !== 'object') fail('subtitles 缺失');
  else {
    if (typeof sub.enabled !== 'boolean') fail('subtitles.enabled 必须为布尔值');
    if (!Array.isArray(sub.items)) fail('subtitles.items 必须是数组');
    else {
      for (const [i, it] of sub.items.entries()) {
        if (!it || typeof it !== 'object') { fail('字幕项 ' + i + ' 非法'); continue; }
        if (typeof it.startSec !== 'number' || it.startSec < 0) fail('字幕项 ' + i + ' startSec 非法');
        if (typeof it.endSec !== 'number' || it.endSec <= it.startSec) fail('字幕项 ' + i + ' endSec 必须大于 startSec');
        if (typeof it.text !== 'string' || it.text.length === 0 || it.text.length > 500) fail('字幕项 ' + i + ' text 非法');
      }
    }
  }

  const max = raw.maxOutputs;
  if (!Number.isInteger(max) || max < 1 || max > 1000) fail('maxOutputs 必须为 1..1000 的整数');

  let sequences = null;
  if (pairing === 'explicit') {
    if (!Array.isArray(raw.sequences) || raw.sequences.length === 0) fail('explicit 配对需要 sequences 非空数组');
    else {
      sequences = [];
      for (const [i, seq] of raw.sequences.entries()) {
        if (!Array.isArray(seq) || seq.length === 0) { fail('sequences[' + i + '] 必须是非空数组'); continue; }
        const clips = [];
        for (const c of seq) {
          if (!c || typeof c !== 'object' || !groups.includes(c.group) || typeof c.file !== 'string' || !SAFE_FILE.test(c.file)) {
            fail('sequences[' + i + '] 含非法片段');
          } else clips.push({ group: c.group, file: c.file });
        }
        sequences.push(clips);
      }
    }
  }

  if (errors.length) return { ok: false, value: null, errors };
  return {
    ok: true,
    value: {
      version: 1,
      output: { width, height, fps, format },
      groups: [...groups],
      pairing,
      transition: { type: tr.type, name: tr.type === 'xfade' ? tr.name : null, durationSec: tr.durationSec },
      audio: { bgm: audio.bgm, keepOriginal: audio.keepOriginal },
      subtitles: { enabled: sub.enabled, items: sub.items.map((it) => ({ startSec: it.startSec, endSec: it.endSec, text: it.text })) },
      maxOutputs: max,
      ...(sequences ? { sequences } : {})
    },
    errors: []
  };
}
