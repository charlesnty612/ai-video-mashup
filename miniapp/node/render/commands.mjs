export function normalizeArgs({ input, output, width, height, fps, duration, hasAudio }) {
  const vf = 'scale=' + width + ':' + height + ':force_original_aspect_ratio=increase,crop=' + width + ':' + height + ',fps=' + fps + ',setsar=1';
  const args = ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-i', input];
  if (!hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  args.push('-vf', vf, '-map', '0:v:0');
  if (hasAudio) {
    args.push('-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-b:a', '96k');
  } else {
    args.push('-map', '1:a:0', '-c:a', 'aac', '-b:a', '64k');
  }
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-r', String(fps));
  if (duration > 0) args.push('-t', String(duration));
  args.push('-progress', 'pipe:1', '-nostats', output);
  return args;
}

export function cutArgs({ inputs, output, fps }) {
  const links = inputs.map((_, i) => '[' + i + ':v][' + i + ':a]').join('');
  const fc = links + 'concat=n=' + inputs.length + ':v=1:a=1[v][a]';
  return [
    '-y', '-nostdin', '-hide_banner', '-loglevel', 'error',
    ...inputs.flatMap((i) => ['-i', i]),
    '-filter_complex', fc, '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', output
  ];
}

export function xfadeArgs({ inputs, durations, output, fps, transition, d }) {
  const filters = [];
  let vPrev = '[0:v]', aPrev = '[0:a]';
  let acc = durations[0];
  for (let i = 1; i < inputs.length; i++) {
    const vOut = i === inputs.length - 1 ? '[v]' : '[v' + i + ']';
    const aOut = i === inputs.length - 1 ? '[a]' : '[a' + i + ']';
    const offset = acc - d;
    filters.push(vPrev + '[' + i + ':v]xfade=transition=' + transition + ':duration=' + d.toFixed(6) + ':offset=' + offset.toFixed(6) + vOut);
    filters.push(aPrev + '[' + i + ':a]acrossfade=d=' + d.toFixed(6) + ':c1=tri:c2=tri' + aOut);
    vPrev = vOut; aPrev = aOut;
    acc = acc + durations[i] - d;
  }
  return [
    '-y', '-nostdin', '-hide_banner', '-loglevel', 'error',
    ...inputs.flatMap((i) => ['-i', i]),
    '-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', output
  ];
}

// 最终合成：硬切或 xfade + 可选 BGM 混流 + 可选 mov_text 文本字幕轨。
export function finalArgs({ inputs, output, fps, mode, transition, d, durations, bgm, keepOriginal, srt }) {
  const cmd = ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error'];
  for (const i of inputs) cmd.push('-i', i);
  let bgmIdx = null, srtIdx = null;
  if (bgm) { bgmIdx = inputs.length; cmd.push('-stream_loop', '-1', '-i', bgm); }
  if (srt) { srtIdx = inputs.length + (bgm ? 1 : 0); cmd.push('-i', srt); }

  const filters = [];
  let vLabel, aLabel;
  if (mode === 'xfade' && d > 0) {
    let vPrev = '[0:v]', aPrev = '[0:a]', acc = durations[0];
    for (let i = 1; i < inputs.length; i++) {
      const last = i === inputs.length - 1;
      const vOut = last ? '[v]' : '[vx' + i + ']';
      const aOut = last ? '[a]' : '[ax' + i + ']';
      filters.push(vPrev + '[' + i + ':v]xfade=transition=' + transition + ':duration=' + d.toFixed(6) + ':offset=' + (acc - d).toFixed(6) + vOut);
      filters.push(aPrev + '[' + i + ':a]acrossfade=d=' + d.toFixed(6) + ':c1=tri:c2=tri' + aOut);
      vPrev = vOut; aPrev = aOut;
      acc = acc + durations[i] - d;
    }
    vLabel = 'v'; aLabel = 'a';
  } else {
    const links = inputs.map((_, i) => '[' + i + ':v][' + i + ':a]').join('');
    filters.push(links + 'concat=n=' + inputs.length + ':v=1:a=1[v][a]');
    vLabel = 'v'; aLabel = 'a';
  }

  let finalA = aLabel;
  if (bgm) {
    filters.push('[' + bgmIdx + ':a]volume=0.35[__bg]');
    if (keepOriginal) {
      filters.push('[' + aLabel + '][__bg]amix=inputs=2:duration=first:dropout_transition=0[__aout]');
    } else {
      filters.push('[__bg]anull[__aout]');
    }
    finalA = '__aout';
  }

  cmd.push('-filter_complex', filters.join(';'));
  cmd.push('-map', '[' + vLabel + ']', '-map', '[' + finalA + ']');
  if (srt) cmd.push('-map', srtIdx + ':0', '-c:s', 'mov_text');
  cmd.push(
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', output
  );
  return cmd;
}
