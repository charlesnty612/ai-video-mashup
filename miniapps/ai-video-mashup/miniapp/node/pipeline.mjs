import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { validatePlan } from './plan/validate.mjs';
import { scanMaterial } from './plan/scan.mjs';
import { buildPairs } from './plan/pair.mjs';
import { resolveBinaries, runProcess, probe } from './render/ffmpeg.mjs';
import { normalizeArgs, finalArgs } from './render/commands.mjs';
import { srtFromItems } from './render/srt.mjs';
import { clampTransition } from './render/clamp.mjs';
import { summarizeOutputs } from './jobs/summary.mjs';

function cleanError(err) {
  let msg = err && err.message ? String(err.message) : '渲染失败';
  msg = msg.replace(/[A-Za-z]:[\\\/][^\s"'<>|]*/g, '<path>');
  msg = msg.replace(/(^|[\s=:])\/[^\s"'<>|]+/g, '$1<path>');
  return msg.slice(0, 300);
}

export function createPipeline({ pluginRoot, dataDir, logger }) {
  const binsPromise = resolveBinaries(pluginRoot);
  return async function pipeline(job, ctx) {
    const v = validatePlan(job.plan);
    if (!v.ok) throw new Error('编排校验失败：' + v.errors.join('；'));
    if (ctx.isCancelled()) return;

    await ctx.update({ state: 'scanning', progress: 0.02, message: '扫描素材目录' });
    const scan = await scanMaterial(job.root, v.value.groups);
    if (ctx.isCancelled()) return;
    if (scan.missingGroups.length || scan.errors.length) {
      throw new Error('素材扫描失败：' + scan.errors.join('；'));
    }

    await ctx.update({ state: 'planning', progress: 0.05, message: '生成配对计划', scan, plan: v.value });
    const pairs = buildPairs(scan, v.value);
    if (pairs.length === 0) throw new Error('没有可生成的成片（各组素材数量不足）');
    if (ctx.isCancelled()) return;
    await ctx.update({ state: 'planning', progress: 0.08, message: '配对计划已生成', pairs });

    // 最终闸门：按实际参与拼接的片段时长复核转场时长。
    // 规则校验是最终闸门——越界编排在渲染前整体拒绝，不产出被转场吃掉的成片。
    const binsFirst = await binsPromise;
    const gateDurations = [];
    const gateCache = new Map();
    for (const pair of pairs) {
      for (const c of pair.clips) {
        const src = join(job.root, c.group, c.file);
        let du = gateCache.get(src);
        if (du === undefined) {
          // 损坏/不可读素材不在闸门阶段判定：跳过其时长，留给渲染循环逐条记 ok/error，
          // 保持「一条损坏不影响其它成片」的失败隔离语义。
          try {
            const gi = await probe(binsFirst.ffprobe, src, ctx);
            du = gi.duration;
          } catch {
            du = -1;
          }
          gateCache.set(src, du);
        }
        if (typeof du === 'number' && du > 0) gateDurations.push(du);
      }
    }
    if (ctx.isCancelled()) return;
    const gate = validatePlan(job.plan, { clipDurationsSec: gateDurations });
    if (!gate.ok) throw new Error('编排校验失败：' + gate.errors.join('；'));

    const bins = binsFirst;
    logger.info('mashup.render.binary', { source: bins.ffmpeg === 'ffmpeg' ? 'path' : 'vendored' });
    const jobDir = join(dataDir, 'jobs', job.jobId);
    const workDir = join(jobDir, 'work');
    const outDir = join(jobDir, 'outputs');
    await mkdir(workDir, { recursive: true });
    await mkdir(outDir, { recursive: true });

    const plan = v.value;
    const total = pairs.length;
    const outputs = Array.isArray(job.outputs) ? [...job.outputs] : [];
    let okCount = 0;

    for (let i = 0; i < total; i++) {
      if (ctx.isCancelled()) return;
      const pair = pairs[i];
      const existing = outputs.find((o) => o.index === i && o.ok === true);
      if (existing) {
        try { await stat(join(outDir, existing.file)); okCount++; continue; } catch {}
      }
      const rec = { index: i, clips: pair.clips, ok: false, file: null, durationSec: null, error: null };
      const putRec = async (patch) => {
        Object.assign(rec, patch);
        const at = outputs.findIndex((o) => o.index === i);
        if (at >= 0) outputs[at] = rec; else outputs.push(rec);
        outputs.sort((a, b) => a.index - b.index);
        await ctx.update({ outputs: [...outputs] });
      };
      const emit = async (frac) => {
        const f = Math.max(0, Math.min(1, frac));
        await ctx.update({
          state: 'rendering',
          progress: Math.min(0.99, (i + f) / total),
          message: '渲染第 ' + (i + 1) + '/' + total + ' 条'
        });
      };
      try {
        await putRec({});
        await emit(0);
        const normPaths = [];
        const durations = [];
        for (let k = 0; k < pair.clips.length; k++) {
          if (ctx.isCancelled()) return;
          const c = pair.clips[k];
          const src = join(job.root, c.group, c.file);
          const info = await probe(bins.ffprobe, src, ctx);
          if (!info.hasVideo || info.duration <= 0) throw new Error('素材缺少视频流');
          const out = join(workDir, 'p' + i + '-n' + k + '.mp4');
          const nargs = normalizeArgs({
            input: src, output: out, width: plan.output.width, height: plan.output.height,
            fps: plan.output.fps, duration: info.duration, hasAudio: info.hasAudio
          });
          const nres = await runProcess(bins.ffmpeg, nargs, ctx, (us) => {
            void emit(0.4 * ((k + Math.min(1, us / (info.duration * 1e6))) / pair.clips.length));
          });
          if (nres.code !== 0) throw new Error('素材规格统一失败');
          const ni = await probe(bins.ffprobe, out, ctx);
          if (!ni.hasVideo || !ni.hasAudio || ni.duration <= 0) throw new Error('规格统一结果异常');
          normPaths.push(out);
          durations.push(ni.duration);
        }

        let d = 0;
        if (plan.transition.type === 'xfade' && pair.clips.length > 1) {
          d = clampTransition(plan.transition.durationSec, durations, plan.output.fps);
        }
        const expected = durations.reduce((a, b) => a + b, 0) - d * Math.max(0, pair.clips.length - 1);

        // 可选 BGM：仅接受素材根目录下的文件名，避免任意路径读取
        let bgmPath = null;
        if (plan.audio.bgm) {
          bgmPath = resolve(job.root, plan.audio.bgm);
          const rootAbs = resolve(job.root) + sep;
          if (!bgmPath.startsWith(rootAbs)) throw new Error('BGM 路径不合法');
          try { await stat(bgmPath); } catch { throw new Error('BGM 文件不存在'); }
        }
        // 可选字幕：生成 SRT 文本轨（不烧录）
        let srtPath = null;
        if (plan.subtitles.enabled && Array.isArray(plan.subtitles.items) && plan.subtitles.items.length) {
          srtPath = join(workDir, 'p' + i + '.srt');
          await writeFile(srtPath, srtFromItems(plan.subtitles.items), 'utf8');
        }

        const args = finalArgs({
          inputs: normPaths, output: join(outDir, 'out-' + i + '.mp4'), fps: plan.output.fps,
          mode: d > 0 ? 'xfade' : 'cut', transition: plan.transition.name, d, durations,
          bgm: bgmPath, keepOriginal: plan.audio.keepOriginal, srt: srtPath
        });
        const fres = await runProcess(bins.ffmpeg, args, ctx, (us) => {
          void emit(0.4 + 0.6 * Math.min(1, us / ((expected || 1) * 1e6)));
        });
        if (fres.code !== 0) throw new Error('成片合成失败');
        const finalInfo = await probe(bins.ffprobe, join(outDir, 'out-' + i + '.mp4'), ctx);
        await putRec({ ok: true, file: 'out-' + i + '.mp4', durationSec: finalInfo.duration, error: null });
        okCount++;
        await emit(1);
        logger.info('mashup.render.output', { index: i, ok: true });
      } catch (err) {
        if (ctx.isCancelled()) return;
        await putRec({ ok: false, error: cleanError(err) });
        logger.warn('mashup.render.output', { index: i, ok: false });
      }
    }
    if (okCount === 0) throw new Error('全部成片失败，请检查素材与编排');
    const summary = summarizeOutputs(outputs);
    await ctx.update({ state: 'done', result: summary.result, message: summary.message });
  };
}
