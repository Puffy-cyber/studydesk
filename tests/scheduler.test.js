import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  slotTimestamps,
  latestSlot,
  slotsBetween,
  evaluate,
  decide,
  createScheduler,
  PAUSE_GRACE_MS,
} from '../electron/scheduler.js';
import { createStorage, createDefaultSettings } from '../electron/storage.js';
import { createTimer } from '../electron/timer.js';
import { dateKeyToTs } from '../src/data/day.js';

/**
 * 调度的难点全在"什么时候不该弹"，所以这里大部分用例是抑制条件。
 * 时间一律用 2026-12-08（周二）为基准，days 含 2 才能触发。
 */

const DAY = dateKeyToTs('2026-12-08');
const at = (h, m = 0) => DAY + h * 3600_000 + m * 60_000;

const workWindow = { id: 'w1', days: [1, 2, 3, 4, 5], start: '07:00', end: '12:00', interval: 30, enabled: true };
const settingsOf = (...windows) => ({ windows });

/* ------------------------------------------------------------------ *
 * 槽位计算
 * ------------------------------------------------------------------ */

test('槽位从窗口自己的 start 起算，第一个是 start + interval', () => {
  const slots = slotTimestamps(workWindow, DAY);

  assert.equal(slots.length, 10, '07:00-12:00 每 30 分钟应该有 10 个槽');
  assert.equal(slots[0], at(7, 30), '第一个槽是 07:30，不是 07:00');
  assert.equal(slots[slots.length - 1], at(12, 0), '最后一个槽正好是 end');
});

test('latestSlot：取当前之前最近的一个，早于第一个槽返回 null', () => {
  assert.equal(latestSlot(workWindow, at(7, 0)), null);
  assert.equal(latestSlot(workWindow, at(7, 29)), null);
  assert.equal(latestSlot(workWindow, at(7, 30)), at(7, 30));
  assert.equal(latestSlot(workWindow, at(8, 5)), at(8, 0));
  assert.equal(latestSlot(workWindow, at(12, 30)), at(12, 0), '窗口结束后仍停在最后一个槽');
});

test('latestSlot：今天不在 days 里就不该有槽', () => {
  const weekendOnly = { ...workWindow, days: [6, 7] };
  assert.equal(latestSlot(weekendOnly, at(9, 0)), null, '周二不该命中只在周末的窗口');
});

test('interval 非法 / end 早于 start 时返回空，不抛错', () => {
  assert.deepEqual(slotTimestamps({ ...workWindow, interval: 0 }, DAY), []);
  assert.deepEqual(slotTimestamps({ ...workWindow, start: '12:00', end: '07:00' }, DAY), []);
});

test('slotsBetween 能跨天统计', () => {
  const slots = slotsBetween(workWindow, at(11, 0), dateKeyToTs('2026-12-09') + 8 * 3600_000);
  // 12-08 还有 11:30 12:00，12-09 有 07:30 08:00
  assert.deepEqual(slots, [at(11, 30), at(12, 0), dateKeyToTs('2026-12-09') + 7.5 * 3600_000, dateKeyToTs('2026-12-09') + 8 * 3600_000]);
});

/* ------------------------------------------------------------------ *
 * 决策：该弹
 * ------------------------------------------------------------------ */

test('第一次见到窗口只登记不弹（打开程序不该被早上的槽追着弹）', () => {
  const d = decide({ settings: settingsOf(workWindow), reminders: { lastFired: {} }, at: at(9, 0) });

  assert.equal(d.action, 'init');
  assert.equal(d.fire, null);
  assert.equal(d.patch.w1, at(9, 0), '登记为当前最新槽 09:00');
});

test('槽位前进就弹，且只弹最近一个', () => {
  const d = decide({
    settings: settingsOf(workWindow),
    reminders: { lastFired: { w1: at(9, 0) } },
    at: at(10, 5),
  });

  assert.equal(d.action, 'fire');
  assert.equal(d.fire.slotTs, at(10, 0), '弹 10:00，不是 09:30');
  assert.equal(d.fire.missed, 1, '09:30 那次错过了，要计数');
  assert.equal(d.patch.w1, at(10, 0));
});

test('休眠 3 小时醒来：只弹 1 次，错过次数如实记', () => {
  const d = decide({
    settings: settingsOf(workWindow),
    reminders: { lastFired: { w1: at(7, 30) } },
    at: at(10, 40),
  });

  assert.equal(d.action, 'fire');
  assert.equal(d.fire.slotTs, at(10, 30));
  assert.equal(d.fire.missed, 5, '08:00 08:30 09:00 09:30 10:00 五次没弹到');
});

test('多个窗口同时到点：只弹一个，但所有窗口的 lastFired 都要前移', () => {
  const a = { ...workWindow, id: 'a' };
  const b = { ...workWindow, id: 'b', start: '08:00', interval: 45 }; // 08:45 09:30 10:15 11:00

  const d = decide({
    settings: settingsOf(a, b),
    reminders: { lastFired: { a: at(9, 0), b: at(9, 30) } },
    at: at(10, 16),
  });

  assert.equal(d.action, 'fire');
  assert.equal(d.fire.windowId, 'b', '取槽位更晚的那个（b 的 10:15 > a 的 10:00）');
  assert.equal(d.patch.a, at(10, 0));
  assert.equal(d.patch.b, at(10, 15), '不一起前移，关掉遮罩后会立刻再弹一次');
});

/* ------------------------------------------------------------------ *
 * 决策：不该弹
 * ------------------------------------------------------------------ */

test('计时中不弹，但记"因学习中跳过"', () => {
  const d = decide({
    settings: settingsOf(workWindow),
    reminders: { lastFired: { w1: at(9, 0) } },
    at: at(9, 31),
    timer: { status: 'running', pausedAt: null },
  });

  assert.equal(d.action, 'suppressed');
  assert.equal(d.reason, 'timing');
  assert.equal(d.patch.w1, at(9, 30), '还是要把槽位吃掉，否则暂停后会补弹');
});

test('暂停 10 分钟内算学习中；超过 10 分钟就恢复提醒', () => {
  const base = {
    settings: settingsOf(workWindow),
    reminders: { lastFired: { w1: at(9, 0) } },
    at: at(9, 31),
  };

  const fresh = decide({ ...base, timer: { status: 'paused', pausedAt: at(9, 25) } });
  assert.equal(fresh.action, 'suppressed');
  assert.equal(fresh.reason, 'paused-short');

  const stale = decide({ ...base, timer: { status: 'paused', pausedAt: at(9, 31) - PAUSE_GRACE_MS - 1000 } });
  assert.equal(stale.action, 'fire', '暂停太久说明人走了，该提醒');
});

test('遮罩已经开着：不叠第二层', () => {
  const d = decide({
    settings: settingsOf(workWindow),
    reminders: { lastFired: { w1: at(9, 0) } },
    at: at(9, 31),
    maskOpen: true,
  });

  assert.equal(d.action, 'suppressed');
  assert.equal(d.reason, 'mask-open');
});

test('今天暂停：到明天零点前都不弹', () => {
  const d = decide({
    settings: settingsOf(workWindow),
    reminders: { lastFired: { w1: at(9, 0) }, pausedUntil: dateKeyToTs('2026-12-09') },
    at: at(9, 31),
  });

  assert.equal(d.action, 'suppressed');
  assert.equal(d.reason, 'paused-today');
});

test('稍后提醒未到期时，普通槽位也不弹', () => {
  const d = decide({
    settings: settingsOf(workWindow),
    reminders: { lastFired: { w1: at(9, 0) }, snoozeFireAt: at(9, 40) },
    at: at(9, 31),
  });

  assert.equal(d.action, 'suppressed');
  assert.equal(d.reason, 'snoozed');
});

test('稍后提醒到期：即使没有窗口槽位也要弹一次，并清掉 snooze', () => {
  const d = decide({
    settings: settingsOf(workWindow),
    reminders: { lastFired: { w1: at(12, 0) }, snoozeFireAt: at(13, 0) },
    at: at(13, 0),
  });

  assert.equal(d.action, 'fire');
  assert.equal(d.fire.snoozed, true);
  assert.equal(d.fire.windowId, null);
  assert.equal(d.clearSnooze, true);
});

/* ------------------------------------------------------------------ *
 * 运行时：落盘、日志、弹窗
 * ------------------------------------------------------------------ */

async function makeRuntime({ startAt = at(9, 0), clock } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studydesk-sched-'));
  let t = startAt;
  const now = clock ?? (() => t);
  const advance = (ms) => {
    t += ms;
  };

  const storage = createStorage({ dir, now });
  await storage.init();

  // 换成固定窗口，避免默认值随时间漂移
  await storage.mutate((d) => {
    d.settings.windows = [workWindow];
    d.reminders = { lastFired: {}, missed: 0, lastEvalTs: null, lastFiredAt: null, snoozeFireAt: null };
  });

  const timer = createTimer({ storage, now, log: { warn() {}, error() {} } });
  const fired = [];
  const scheduler = createScheduler({
    storage,
    timer,
    now,
    onFire: async (fire) => fired.push(fire),
    log: { error() {} },
  });

  return { dir, storage, timer, scheduler, fired, advance, now };
}

test('第一次 tick 只登记，不弹；槽位前进后再 tick 才弹', async () => {
  const r = await makeRuntime();

  await r.scheduler.tick();
  assert.equal(r.fired.length, 0, '打开程序时不该被追着弹');
  assert.equal(r.storage.get().reminders.lastFired.w1, at(9, 0));

  r.advance(31 * 60_000); // 09:31
  const res = await r.scheduler.tick();

  assert.equal(res.action, 'fire');
  assert.equal(r.fired.length, 1);
  assert.equal(r.storage.get().reminders.lastFiredAt, at(9, 31));
});

test('抑制时也要写日志，否则后台看数据会以为提醒坏了', async () => {
  const r = await makeRuntime();
  await r.scheduler.tick(); // 登记 09:00

  await r.timer.start();
  r.advance(31 * 60_000);
  const res = await r.scheduler.tick();

  assert.equal(res.action, 'suppressed');
  const logs = r.storage.get().logs.filter((l) => l.type === 'reminder-suppressed');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].detail.reason, 'timing');
  assert.equal(r.fired.length, 0);
});

test('错过的提醒累计进 reminders.missed 并留日志', async () => {
  const r = await makeRuntime();
  await r.scheduler.tick();

  r.advance(2 * 3600_000); // 直接跳到 11:00，中间错过 3 个槽
  await r.scheduler.tick();

  const doc = r.storage.get();
  assert.equal(doc.reminders.missed, 3);
  assert.equal(doc.logs.filter((l) => l.type === 'reminder-missed').length, 1);
});

test('「稍后 5 分钟」走独立通道，到点补弹一次', async () => {
  const r = await makeRuntime();
  await r.scheduler.tick();

  const fireAt = await r.scheduler.snooze(5);
  assert.equal(fireAt, at(9, 5));

  r.advance(4 * 60_000);
  await r.scheduler.tick();
  assert.equal(r.fired.length, 0, '还没到 5 分钟，不该弹');

  r.advance(60_000);
  await r.scheduler.tick();
  assert.equal(r.fired.length, 1);
  assert.equal(r.fired[0].snoozed, true);
  assert.equal(r.storage.get().reminders.snoozeFireAt, null, '弹过就要清掉，否则会一直补弹');
});

test('「今天暂停」写到明天零点，且能取消', async () => {
  const r = await makeRuntime();
  await r.scheduler.tick(); // 先登记槽位（真实启动时 start() 也是先跑一次 tick）

  const until = await r.scheduler.pauseToday();
  assert.equal(until, dateKeyToTs('2026-12-09'));
  assert.equal(r.storage.get().settings.pausedUntil, until);

  r.advance(60 * 60_000);
  const res = await r.scheduler.tick();
  assert.equal(res.action, 'suppressed');
  assert.equal(res.reason, 'paused-today');

  await r.scheduler.resumeToday();
  assert.equal(r.storage.get().settings.pausedUntil, null);
});

test('调度不会因为数据层写入失败而崩掉整个 tick', async () => {
  const r = await makeRuntime();
  await r.scheduler.tick();

  // 直接把 storage 换成一个必抛的对象，模拟磁盘满
  const broken = {
    get: () => r.storage.get(),
    mutate: async () => {
      throw new Error('disk full');
    },
  };
  // now 必须跟着测试时钟走：不传就会用真实时间，凌晨跑这条会在窗口开始前，判定成 none
  const s = createScheduler({ storage: broken, timer: r.timer, now: r.now, onFire: () => {}, log: { error() {} } });

  r.advance(31 * 60_000);
  const res = await s.tick();
  assert.equal(res.action, 'error');
});

test('默认设置在 07:00-12:00 每 30 分钟给 10 个槽，且第一个是 07:30', () => {
  const settings = createDefaultSettings();
  const w1 = settings.windows.find((w) => w.id === 'w1');
  const slots = slotTimestamps(w1, DAY);
  assert.equal(slots.length, 10);
  assert.equal(slots[0], at(7, 30));
});
