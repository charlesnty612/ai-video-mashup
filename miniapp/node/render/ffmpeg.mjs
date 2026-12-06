import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';

async function resolveBinary(pluginRoot, envName, candidates, fallback) {
  const fromEnv = process.env[envName];
  if (fromEnv) return fromEnv;
  for (const rel of candidates) {
    const p = join(pluginRoot, rel);
    try { await access(p); return p; } catch {}
  }
  return fallback;
}

export async function resolveBinaries(pluginRoot) {
  const ffmpeg = await resolveBinary(pluginRoot, 'AVM_FFMPEG', [
    'miniapp/node/vendor/ffmpeg/ffmpeg.exe', 'miniapp/node/vendor/ffmpeg/ffmpeg'
  ], 'ffmpeg');
  const ffprobe = await resolveBinary(pluginRoot, 'AVM_FFPROBE', [
    'miniapp/node/vendor/ffmpeg/ffprobe.exe', 'miniapp/node/vendor/ffmpeg/ffprobe'
  ], 'ffprobe');
  return { ffmpeg, ffprobe };
}

export function runProcess(bin, args, ctx, onProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    ctx?.registerChild?.(child);
    let out = '', err = '', lastUs = 0;
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      out += text;
      if (onProgress) {
        for (const line of text.split(/\r?\n/)) {
          const m = line.match(/^out_time_us=(\d+)$/);
          if (m) { lastUs = Number(m[1]); onProgress(lastUs); }
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      err += chunk.toString('utf8');
      if (err.length > 20000) err = err.slice(-20000);
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: out, stderr: err }));
  });
}

export async function probe(ffprobe, file, ctx) {
  const res = await runProcess(ffprobe, [
    '-v', 'error',
    '-show_entries', 'format=duration:stream=index,codec_type,width,height,r_frame_rate,duration,nb_frames',
    '-of', 'json', file
  ], ctx, null);
  if (res.code !== 0) throw new Error('ffprobe 无法读取素材');
  const data = JSON.parse(res.stdout || '{}');
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const videos = streams.filter((s) => s.codec_type === 'video');
  const audios = streams.filter((s) => s.codec_type === 'audio');
  const v = videos[0] || {};
  const a = audios[0] || {};
  const rate = (s) => {
    if (typeof s !== 'string' || !s.includes('/')) return Number(s) || 0;
    const [n, d] = s.split('/');
    const den = Number(d);
    return den > 0 ? Number(n) / den : 0;
  };
  return {
    duration: Number(data.format?.duration) || 0,
    hasVideo: videos.length > 0,
    hasAudio: audios.length > 0,
    hasSubtitle: streams.some((s) => s.codec_type === 'subtitle'),
    streamTypes: streams.map((s) => s.codec_type),
    width: Number(v.width) || 0,
    height: Number(v.height) || 0,
    fps: rate(v.r_frame_rate),
    frameCount: Number(v.nb_frames) || 0,
    videoDuration: Number(v.duration) || 0,
    audioDuration: Number(a.duration) || 0
  };
}

// 启动时探测二进制是否真正可执行（不只看路径是否存在）。
export function detectBinary(bin) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, ['-version'], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    } catch { resolve(false); return; }
    let done = false;
    const finish = (ok) => { if (done) return; done = true; clearTimeout(timer); resolve(ok); };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(false); }, 3000);
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

export async function detectBinaries(pluginRoot) {
  const bins = await resolveBinaries(pluginRoot);
  const [ffmpeg, ffprobe] = await Promise.all([detectBinary(bins.ffmpeg), detectBinary(bins.ffprobe)]);
  return { ffmpeg, ffprobe };
}
