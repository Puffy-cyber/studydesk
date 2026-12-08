import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createStorage } from '../electron/storage.js';
import { createTimer, getTimerState, MIN_SEGMENT_MS } from '../electron/timer.js';
import { dailyTotals } from '../src/data/aggregate.js';
import { dateKeyToTs } from '../src/data/day.js';

/**
 * M3 的验收重点：
 *  - 暂停即闭合段，时长由时间戳算出来，不是累加
 *  - 崩溃后按心跳补记，且绝不虚记
 *  - 跨午夜的一条段能被拆到两天
 *  - 心跳写盘不能把备份刷穿
 */

const silent = { warn() {}, error() {} };

async function makeDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'studydesk-timer-'));
}

/** 可控时钟 + 一套 storage/timer */
function harness(dir, startMs = dateKeyToTs('2026-12-08') + 9 * 3600_000) {
  let t = startMs;
  const clock = () => t;
  const advance = (ms) => {
    t += ms;
    return t;
  };
  const storage = createStorage({ dir, now: clock });
  const timer = createTimer({ storage, now: clock, log: silent });
  return { storage, timer, clock, advance, dir };
}

test('点开始：进入 running，时长从 0 起算', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  const s = await h.timer.start();

  assert.equal(s.status, 'running');
  assert.equal(s.startedAt, h.clock());
  assert.equal(s.runningSeconds, 0);
  assert.equal(s.todaySeconds, 0);
  assert.equal(s.segments ?? h.storage.get().segments.length, 0);
  assert.equal(h.storage.get().segments.length, 0, '开始不该产生段');
});

test('重复点开始是幂等的（不会重置开始时间）', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start();
  const first = getTimerState(h.storage.get()).startedAt;

  h.advance(5 * 60_000);
  await h.timer.start(); // 又点了一次

  assert.equal(getTimerState(h.storage.get()).startedAt, first, 'startedAt 被重置了，时长就丢了');
  assert.equal(h.timer.runningSeconds(), 300);
});

test('暂停即闭合一个段，时长由时间戳算', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start();
  h.advance(25 * 60_000);
  const s = await h.timer.pause();

  assert.equal(s.status, 'paused');
  assert.equal(s.startedAt, null, '暂停后不该还有 startedAt');

  const segs = h.storage.get().segments;
  assert.equal(segs.length, 1);
  assert.equal(segs[0].endTs - segs[0].startTs, 25 * 60_000);
  assert.equal(segs[0].source, 'timer');
  assert.equal(s.todaySeconds, 25 * 60);
});

test('继续 → 再暂停：产生第二段，本次会话累计连续', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start();
  h.advance(10 * 60_000);
  await h.timer.pause();

  h.advance(3 * 60_000); // 休息 3 分钟，不该算进学习时长
  await h.timer.start();
  h.advance(20 * 60_000);
  const s = await h.timer.pause();

  const segs = h.storage.get().segments;
  assert.equal(segs.length, 2);
  assert.equal(s.todaySeconds, 30 * 60, '休息的 3 分钟被算进去了');
  assert.equal(s.sessionSeconds, 30 * 60, '本次会话累计应为两段之和');
});

test('结束会话：闭合当前段并清空计时器', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start();
  h.advance(45 * 60_000);
  const s = await h.timer.stop();

  assert.equal(s.status, 'idle');
  assert.equal(s.sessionStartedAt, null);
  assert.equal(s.todaySeconds, 45 * 60);
  assert.equal(h.storage.get().segments.length, 1);
});

test('不足 1 秒的段丢弃，但留下日志', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start();
  h.advance(MIN_SEGMENT_MS - 200);
  const s = await h.timer.pause();

  assert.equal(h.storage.get().segments.length, 0, '误点不该在历史里留垃圾');
  assert.equal(s.todaySeconds, 0);
  const log = h.storage.get().logs.find((l) => l.type === 'timer-too-short');
  assert.ok(log, '丢弃要留痕，否则用户会以为计时器坏了');
});

test('暂停两次只产生一条段（重复点击不重复记账）', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start();
  h.advance(60_000);
  await h.timer.pause();
  await h.timer.pause();
  await h.timer.pause();

  assert.equal(h.storage.get().segments.length, 1);
});

test('跨午夜：一条段被拆到两天，各算各的', async () => {
  const midnight = dateKeyToTs('2026-12-08') + 23 * 3600_000 + 50 * 60_000;
  const h = harness(await makeDir(), midnight);
  await h.storage.init();

  await h.timer.start();
  h.advance(30 * 60_000); // 23:50 → 00:20
  await h.timer.pause();

  const segs = h.storage.get().segments;
  assert.equal(segs.length, 1, '计时器不拆段，拆是聚合层的事');

  const totals = dailyTotals(segs);
  assert.equal(totals['2026-12-08'], 600, '昨天应得 10 分钟');
  assert.equal(totals['2026-12-09'], 1200, '今天应得 20 分钟');
});

/* ------------------------------------------------------------------ *
 * 崩溃恢复
 * ------------------------------------------------------------------ */

test('崩溃恢复：按最后一次心跳补记，状态回到 paused', async () => {
  const dir = await makeDir();
  const startAt = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  // 第一次运行：开始 → 心跳 → "断电"
  const a = harness(dir, startAt);
  await a.storage.init();
  await a.timer.start();
  a.advance(12 * 60_000);
  await a.timer.heartbeatOnce();
  const heartbeat = a.clock();

  // 第二次运行：开机
  const b = harness(dir, heartbeat + 8 * 3600_000); // 8 小时后才打开
  await b.storage.init();

  assert.equal(getTimerState(b.storage.get()).status, 'running', '应该读到"上次还在计时"');

  const res = await b.timer.recover();

  assert.equal(res.recovered, true);
  assert.equal(res.recoveredMs, 12 * 60_000, '只补记到心跳那一刻，关机后的 8 小时不能算');

  const segs = b.storage.get().segments;
  assert.equal(segs.length, 1);
  assert.equal(segs[0].endTs, heartbeat);

  const after = b.timer.status();
  assert.equal(after.status, 'paused', '恢复成 paused，不能让用户第二天看到计时器还在跑');
  assert.equal(after.todaySeconds, 12 * 60);

  const log = b.storage.get().logs.find((l) => l.type === 'crash-recovery');
  assert.ok(log, '补记必须留日志，用户要能查到');
  assert.equal(log.detail.recoveredMs, 12 * 60_000);
});

test('崩溃恢复：本来只是暂停，原样保持，不产生段', async () => {
  const dir = await makeDir();
  const a = harness(dir);
  await a.storage.init();
  await a.timer.start();
  a.advance(5 * 60_000);
  await a.timer.pause();

  const b = harness(dir, a.clock() + 3600_000);
  await b.storage.init();
  const res = await b.timer.recover();

  assert.equal(res.recovered, false);
  assert.equal(b.storage.get().segments.length, 1);
  assert.equal(b.timer.status().status, 'paused');
});

test('崩溃恢复：心跳早于开始时间（脏数据）不虚记', async () => {
  const dir = await makeDir();
  const a = harness(dir);
  await a.storage.init();
  await a.timer.start();

  // 手动把心跳改成一个更早的时间，模拟脏数据
  await a.storage.mutate((d) => {
    d.timer.heartbeatTs = d.timer.startedAt - 60_000;
  });

  const b = harness(dir, a.clock() + 10 * 60_000);
  await b.storage.init();
  const res = await b.timer.recover();

  assert.equal(res.recovered, false);
  assert.equal(b.storage.get().segments.length, 0, '宁可不记，也不能凭脏数据记出几个小时');
  assert.equal(b.timer.status().status, 'idle');
});

/* ------------------------------------------------------------------ *
 * 心跳
 * ------------------------------------------------------------------ */

test('心跳只改 heartbeatTs，不动备份', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start();
  h.advance(60_000);
  await h.timer.pause(); // 这时 bak 已经有内容了

  // 再开一次（这次保存会正常刷 bak），从这儿开始比对
  await h.timer.start();
  h.advance(30_000);
  const bakBefore = await fs.readFile(h.storage.paths.bak, 'utf8');

  await h.timer.heartbeatOnce();
  h.advance(30_000);
  await h.timer.heartbeatOnce();

  const bakAfter = await fs.readFile(h.storage.paths.bak, 'utf8');
  assert.equal(bakAfter, bakBefore, '心跳不该刷新备份，否则 20 份快照只覆盖 10 分钟');

  const doc = JSON.parse(await fs.readFile(h.storage.paths.data, 'utf8'));
  assert.equal(doc.timer.heartbeatTs, h.clock());
});

test('心跳在非 running 状态下不写盘', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  const before = await fs.readFile(h.storage.paths.data, 'utf8');
  const wrote = await h.timer.heartbeatOnce();

  assert.equal(wrote, false);
  assert.equal(await fs.readFile(h.storage.paths.data, 'utf8'), before);
});

/* ------------------------------------------------------------------ *
 * 状态与派生
 * ------------------------------------------------------------------ */

test('打卡状态由 segments 派生：删掉记录就回退', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start();
  h.advance(31 * 60_000);
  let s = await h.timer.pause();
  assert.equal(s.checkedIn, true);
  assert.equal(s.streak, 1);

  // 用户手动删掉这条段（M5 会做界面，这里直接改数据）
  await h.storage.mutate((d) => {
    d.segments[0].deletedAt = h.clock();
  });

  s = h.timer.status();
  assert.equal(s.checkedIn, false, '记录没了打卡还在，就是假数据');
  assert.equal(s.todaySeconds, 0);
});

/* ---------------- 子步骤计时 ---------------- */

test('子步骤：段落上留下 taskId 和 stepId，暂停后继续仍挂在同一步', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  const started = await h.timer.start({ taskId: 't1', stepId: 's1' });
  assert.equal(started.taskId, 't1');
  assert.equal(started.stepId, 's1');

  h.advance(3 * 60_000);
  const paused = await h.timer.pause();

  const seg = h.storage.get().segments[0];
  assert.equal(seg.taskId, 't1');
  assert.equal(seg.stepId, 's1', '段上必须带步骤，否则时长会被算到整个任务上');
  assert.equal(paused.stepId, 's1', '暂停不等于脱离这一步');

  h.advance(60_000);
  const resumed = await h.timer.start();
  assert.equal(resumed.stepId, 's1', '继续计时沿用同一步');
  assert.equal(h.storage.get().segments.length, 1);
});

test('换任务时没指定步骤：stepId 必须清空，不能记到上一步头上', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start({ taskId: 't1', stepId: 's1' });
  h.advance(2 * 60_000);
  await h.timer.pause();

  const switched = await h.timer.start({ taskId: 't2' });
  assert.equal(switched.taskId, 't2');
  assert.equal(switched.stepId, null);
});

test('显式解除任务时步骤一起清掉（不相关任务不允许单独挂步骤）', async () => {
  const h = harness(await makeDir());
  await h.storage.init();

  await h.timer.start({ taskId: 't1', stepId: 's1' });
  await h.timer.pause();

  const s = await h.timer.start({ taskId: null, stepId: 's1' });
  assert.equal(s.taskId, null);
  assert.equal(s.stepId, null, '没有任务就不可能有步骤');
});
