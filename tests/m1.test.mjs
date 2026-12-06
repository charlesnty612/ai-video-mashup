import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { makeTemp } from './_tmp.mjs';
import { join } from 'node:path';
import { validatePlan } from '../miniapp/node/plan/validate.mjs';
import { scanMaterial } from '../miniapp/node/plan/scan.mjs';
import { buildPairs } from '../miniapp/node/plan/pair.mjs';

const BASE = {
  version: 1,
  output: { width: 1080, height: 1920, fps: 30, format: 'mp4' },
  groups: ['intro', 'body', 'outro'],
  pairing: 'index',
  transition: { type: 'xfade', name: 'fade', durationSec: 0.4 },
  audio: { bgm: null, keepOriginal: true },
  subtitles: { enabled: false, items: [] },
  maxOutputs: 20
};

test('M1: 自然序扫描 + index 配对', async (t) => {
  const root = await makeTemp('avm-m1-');
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const group of ['intro', 'body', 'outro']) await mkdir(join(root, group));
  const names = ['clip2.mp4', 'clip10.mp4', 'clip1.mp4'];
  for (const group of ['intro', 'body', 'outro']) {
    for (const n of names) await writeFile(join(root, group, n), 'x');
    await writeFile(join(root, group, 'note.txt'), 'x');
  }
  const v = validatePlan(BASE);
  assert.equal(v.ok, true);
  const scan = await scanMaterial(root, v.value.groups);
  assert.deepEqual(scan.groups.intro, ['clip1.mp4', 'clip2.mp4', 'clip10.mp4']);
  const pairs = buildPairs(scan, v.value);
  assert.equal(pairs.length, 3);
  assert.deepEqual(pairs[1].clips.map((c) => c.file), ['clip2.mp4', 'clip2.mp4', 'clip2.mp4']);
});

test('M1: explicit 配对按编排显式片段序列', async (t) => {
  const root = await makeTemp('avm-m1x-');
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const group of ['intro', 'body', 'outro']) await mkdir(join(root, group));
  for (const group of ['intro', 'body', 'outro']) {
    await writeFile(join(root, group, 'a.mp4'), 'x');
    await writeFile(join(root, group, 'b.mp4'), 'x');
  }
  const plan = { ...BASE, pairing: 'explicit', sequences: [
    [{ group: 'intro', file: 'b.mp4' }, { group: 'outro', file: 'a.mp4' }],
    [{ group: 'body', file: 'a.mp4' }]
  ]};
  const v = validatePlan(plan);
  assert.equal(v.ok, true);
  const scan = await scanMaterial(root, v.value.groups);
  const pairs = buildPairs(scan, v.value);
  assert.equal(pairs.length, 2);
  assert.deepEqual(pairs[0].clips.map((c) => c.group + '/' + c.file), ['intro/b.mp4', 'outro/a.mp4']);
  assert.deepEqual(pairs[1].clips.map((c) => c.group + '/' + c.file), ['body/a.mp4']);
});

test('M1: 编排校验拒绝非法输入', () => {
  const bad = { ...BASE, version: 2 };
  assert.equal(validatePlan(bad).ok, false);
  const bad2 = { ...BASE, groups: ['a', 'a'] };
  assert.equal(validatePlan(bad2).ok, false);
  const bad3 = { ...BASE, transition: { type: 'xfade', name: 'no-such', durationSec: 0.4 } };
  assert.equal(validatePlan(bad3).ok, false);
  const bad4 = { ...BASE, output: { ...BASE.output, fps: 0 } };
  assert.equal(validatePlan(bad4).ok, false);
});
