import test from 'node:test';
import assert from 'node:assert/strict';
import { wheelDecision, WHEEL_MIN_INTERVAL_MS, WHEEL_DELTA_THRESHOLD } from '../src/data/wheel.js';

const base = { focused: true, now: 10000, lastAt: 0, deltaY: 100, accumulated: 0 };

test('未聚焦：一律拦下改值，累计量清零', () => {
  const d = wheelDecision({ ...base, focused: false, accumulated: 55 });
  assert.equal(d.block, true);
  assert.equal(d.accumulated, 0);
  assert.equal(d.record, false);
});

test('聚焦 + 一格标准滚轮：放行', () => {
  const d = wheelDecision(base);
  assert.equal(d.block, false);
  assert.equal(d.record, true);
  assert.equal(d.accumulated, 0);
});

test('触控板的碎步要累计够一格才放行', () => {
  let acc = 0;
  for (let i = 0; i < 2; i += 1) {
    const d = wheelDecision({ ...base, deltaY: 20, accumulated: acc });
    assert.equal(d.block, true);
    acc = d.accumulated;
  }
  assert.equal(acc, 40);
  // 第三次累计到 60，刚好一格，放行
  const last = wheelDecision({ ...base, deltaY: 20, accumulated: acc });
  assert.equal(last.block, false);
  assert.equal(last.accumulated, 0);
});

test('刚放行过就要等满最小间隔，不管位移多大', () => {
  const d = wheelDecision({ ...base, now: 10050, lastAt: 10000, deltaY: 1000 });
  assert.equal(d.block, true);
  assert.equal(d.record, false);
});

test('间隔够了才放行', () => {
  const d = wheelDecision({ ...base, now: 10000 + WHEEL_MIN_INTERVAL_MS, lastAt: 10000 });
  assert.equal(d.block, false);
  assert.equal(d.record, true);
});

test('deltaY 不是数字时不当作位移，但仍遵守最小间隔', () => {
  const d = wheelDecision({ ...base, deltaY: NaN });
  assert.equal(d.block, true, 'NaN 位移累计不到一格');
  assert.equal(d.accumulated, 0);
});

test('阈值常量本身合理：标准滚轮一格能立即通过', () => {
  assert.ok(WHEEL_DELTA_THRESHOLD <= 100);
  assert.ok(WHEEL_MIN_INTERVAL_MS >= 100);
});
