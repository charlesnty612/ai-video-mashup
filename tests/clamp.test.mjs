import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampTransition } from '../miniapp/node/render/clamp.mjs';

test('M2 边界: 转场时长在常规范围内保持请求值', () => {
  assert.equal(clampTransition(0.4, [2, 3], 30), 0.4);
});

test('M2 边界: 转场长于最短片段时钳制到最短片段减一帧', () => {
  const got = clampTransition(2.0, [0.5, 3], 30);
  assert.ok(Math.abs(got - 14 / 30) < 1e-9, 'got=' + got);
  assert.ok(got < 0.5, '必须小于最短片段');
});

test('M2 边界: 最短片段不足以容纳转场时返回 0（硬切）', () => {
  assert.equal(clampTransition(0.4, [0.02, 0.02], 30), 0);
  assert.equal(clampTransition(0.4, [0.0333333, 1], 30), 0);
});

test('M2 边界: 单片段或非法请求返回 0', () => {
  assert.equal(clampTransition(0.4, [1], 30), 0);
  assert.equal(clampTransition(0, [1, 1], 30), 0);
  assert.equal(clampTransition(-1, [1, 1], 30), 0);
  assert.equal(clampTransition(0.4, [1, 1], 0), 0);
});
