import test from 'node:test';
import assert from 'node:assert/strict';

import { dateKey, dateKeyToTs } from '../src/data/day.js';
import {
  activeSegments,
  averageByWeekday,
  averagePerDay,
  checkinReached,
  dailyTotals,
  findOverlaps,
  firstRecordedKey,
  formatDuration,
  splitByDay,
  stepTotals,
  streak,
  topDays,
  totalSeconds,
  weekTotals,
} from '../src/data/aggregate.js';

const MIN = 60 * 1000;

/** 造一条从本地某天某时开始的记录 */
function seg(y, m, d, hh, mm, minutes, extra = {}) {
  const startTs = new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
  return {
    id: `${y}-${m}-${d}-${hh}${mm}`,
    startTs,
    endTs: startTs + minutes * MIN,
    deletedAt: null,
    ...extra,
  };
}

/** v2 老数据 { date, seconds } → v3 segment（M2 会挪到 migrate.js） */
function legacyDayToSegment({ date, seconds }) {
  const startTs = dateKeyToTs(date);
  return { id: `legacy-${date}`, startTs, endTs: startTs + seconds * 1000, source: 'manual' };
}

/* ================================================================== *
 * 必测 1：跨天拆分（23:50 学 30 分钟）
 * ================================================================== */
test('必测1：跨天记录自动分到两天', () => {
  const s = seg(2026, 12, 8, 23, 50, 30);
  const totals = dailyTotals([s]);

  assert.equal(totals['2026-12-08'], 600);
  assert.equal(totals['2026-12-09'], 1200);
  assert.deepEqual(Object.keys(totals).sort(), ['2026-12-08', '2026-12-09']);

  // 也能从单条记录直接拿到拆分结果
  assert.deepEqual(splitByDay(s), [
    { dateKey: '2026-12-08', seconds: 600 },
    { dateKey: '2026-12-09', seconds: 1200 },
  ]);
});

/* ================================================================== *
 * 必测 2：今天只学 20 分钟 → streak 不断（今日宽限）
 * ================================================================== */
test('必测2：今天未达标时 streak 保持昨天的值，而不是归零', () => {
  const segments = [
    seg(2026, 12, 6, 9, 0, 60),
    seg(2026, 12, 7, 9, 0, 60),
    seg(2026, 12, 8, 9, 0, 20),
  ];
  const totals = dailyTotals(segments);

  // 12-06 周日、12-07 周一都达标；今天 20 分钟未达标但有宽限
  assert.equal(streak(totals, { todayKey: '2026-12-08' }), 2);

  // 关掉宽限就变成 0 —— 证明宽限逻辑真的在起作用
  assert.equal(streak(totals, { todayKey: '2026-12-08', graceToday: false }), 0);
});

test('必测2 补充：今天达标时 streak 含今天', () => {
  const segments = [
    seg(2026, 12, 6, 9, 0, 30),
    seg(2026, 12, 7, 9, 0, 30),
    seg(2026, 12, 8, 9, 0, 30),
  ];
  const totals = dailyTotals(segments);
  assert.equal(streak(totals, { todayKey: '2026-12-08' }), 3);
});

test('必测2 补充：中间断一天就只数到断点', () => {
  const segments = [
    seg(2026, 12, 5, 9, 0, 60),
    // 12-06 空
    seg(2026, 12, 7, 9, 0, 60),
    seg(2026, 12, 8, 9, 0, 60),
  ];
  const totals = dailyTotals(segments);
  assert.equal(streak(totals, { todayKey: '2026-12-08' }), 2);
});

/* ================================================================== *
 * 必测 3：0 分钟的日子要计入平均值分母
 * ================================================================== */
test('必测3：平均每日的分母包含没学习的那一天', () => {
  const segments = [
    seg(2026, 12, 6, 9, 0, 30), // 1800s
    // 12-07 完全没学
    seg(2026, 12, 8, 9, 0, 60), // 3600s
  ];
  const totals = dailyTotals(segments);

  assert.equal(firstRecordedKey(totals), '2026-12-06');

  // 5400 / 3 天 = 1800（含 12-07）
  // 若分母只数"有记录的天"，会得到 2700 —— 那是另一种口径，本项目不用
  assert.equal(averagePerDay(totals, { todayKey: '2026-12-08' }), 1800);
});

test('必测3 补充：按星期几的平均也含空白日', () => {
  const segments = [seg(2026, 12, 6, 9, 0, 30), seg(2026, 12, 8, 9, 0, 60)];
  const totals = dailyTotals(segments);
  const byWeekday = averageByWeekday(totals, { todayKey: '2026-12-08' });

  const sunday = byWeekday.find((d) => d.weekday === 7); // 12-06
  const monday = byWeekday.find((d) => d.weekday === 1); // 12-07 空白
  const tuesday = byWeekday.find((d) => d.weekday === 2); // 12-08

  assert.deepEqual(sunday, { weekday: 7, totalSeconds: 1800, days: 1, averageSeconds: 1800 });
  assert.deepEqual(monday, { weekday: 1, totalSeconds: 0, days: 1, averageSeconds: 0 });
  assert.deepEqual(tuesday, { weekday: 2, totalSeconds: 3600, days: 1, averageSeconds: 3600 });
});

/* ================================================================== *
 * 必测 4：删记录后打卡状态自动回退（派生式设计的意义）
 * ================================================================== */
test('必测4：打卡是派生状态，删掉记录就自动撤销', () => {
  const s = seg(2026, 12, 8, 9, 0, 40); // 40 分钟 > 30
  let totals = dailyTotals([s]);
  assert.equal(checkinReached(totals, '2026-12-08'), true);
  assert.equal(streak(totals, { todayKey: '2026-12-08', graceToday: false }), 1);

  // 软删除同一条记录
  const deleted = { ...s, deletedAt: Date.now() };
  totals = dailyTotals([deleted]);
  assert.equal(totals['2026-12-08'], undefined);
  assert.equal(checkinReached(totals, '2026-12-08'), false);
  assert.equal(streak(totals, { todayKey: '2026-12-08', graceToday: false }), 0);
});

test('必测4 补充：改小记录导致跌破 30 分钟，打卡同样回退', () => {
  const s = seg(2026, 12, 8, 9, 0, 40);
  assert.equal(checkinReached(dailyTotals([s]), '2026-12-08'), true);

  const shrunk = { ...s, endTs: s.startTs + 20 * MIN };
  assert.equal(checkinReached(dailyTotals([shrunk]), '2026-12-08'), false);
});

/* ================================================================== *
 * 必测 5：v2 老数据迁移后落在当天 00:00，不跨天
 * ================================================================== */
test('必测5：v2 {date, seconds} 迁到 v3 后不跨天', () => {
  const migrated = legacyDayToSegment({ date: '2026-12-08', seconds: 5400 });
  const slices = splitByDay(migrated);

  assert.equal(slices.length, 1);
  assert.deepEqual(slices[0], { dateKey: '2026-12-08', seconds: 5400 });

  const totals = dailyTotals([migrated]);
  assert.deepEqual(Object.keys(totals), ['2026-12-08']);
  assert.equal(totals['2026-12-08'], 5400);
  assert.equal(dateKey(migrated.startTs), '2026-12-08');
  assert.equal(new Date(migrated.startTs).getHours(), 0);
});

/* ================================================================== *
 * 其余派生能力
 * ================================================================== */
test('topDays 降序、排除 0 分钟的日子', () => {
  const segments = [
    seg(2026, 12, 6, 9, 0, 30),
    seg(2026, 12, 7, 9, 0, 90),
    seg(2026, 12, 8, 9, 0, 60),
  ];
  const top = topDays(dailyTotals(segments), 2);
  assert.deepEqual(top, [
    { dateKey: '2026-12-07', seconds: 5400 },
    { dateKey: '2026-12-08', seconds: 3600 },
  ]);
});

test('weekTotals 只统计当周（周一 → 周日）', () => {
  const segments = [
    seg(2026, 12, 6, 9, 0, 60), // 上周日，不算
    seg(2026, 12, 7, 9, 0, 30),
    seg(2026, 12, 8, 9, 0, 60),
  ];
  const week = weekTotals(dailyTotals(segments), '2026-12-08');

  assert.equal(week.weekStart, '2026-12-07');
  assert.equal(week.days.length, 7);
  assert.equal(week.days[0].seconds, 1800); // 周一
  assert.equal(week.days[1].seconds, 3600); // 周二
  assert.equal(week.totalSeconds, 5400);
});

test('totalSeconds 只算未删除的记录', () => {
  const a = seg(2026, 12, 8, 9, 0, 60);
  const b = { ...seg(2026, 12, 7, 9, 0, 60), id: 'b', deletedAt: 1 };
  assert.equal(totalSeconds([a, b]), 3600);
  assert.equal(activeSegments([a, b]).length, 1);
});

test('formatDuration', () => {
  assert.equal(formatDuration(0), '0 分钟');
  assert.equal(formatDuration(1800), '30 分钟');
  assert.equal(formatDuration(3600), '1 小时');
  assert.equal(formatDuration(3599), '1 小时'); // 四舍五入到分钟再进位，不显示 "60 分钟"
  assert.equal(formatDuration(5400), '1 小时 30 分钟');
});

test('findOverlaps 只报警不合并', () => {
  const a = seg(2026, 12, 8, 9, 0, 60);
  const b = { ...seg(2026, 12, 8, 9, 30, 60), id: 'b' };
  const pairs = findOverlaps([a, b]);

  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].overlapSeconds, 1800);
  // 重叠不被静默合并：总时长仍是两条之和
  assert.equal(totalSeconds([a, b]), 7200);
});

test('脏数据不会让聚合崩溃', () => {
  const dirty = [
    null,
    { id: 'x' },
    { id: 'y', startTs: 100, endTs: 100 },
    { id: 'z', startTs: 2000, endTs: 1000 },
    seg(2026, 12, 8, 9, 0, 30),
  ];
  const totals = dailyTotals(dirty);
  assert.equal(totals['2026-12-08'], 1800);
});

test('stepTotals：按 stepId 汇总，软删和没挂步骤的段不算', () => {
  const a = { ...seg(2026, 12, 8, 9, 0, 30), stepId: 's1' };
  const b = { ...seg(2026, 12, 8, 10, 0, 15), stepId: 's1', id: 'b' };
  const c = { ...seg(2026, 12, 8, 11, 0, 20), stepId: 's2', id: 'c' };
  const deleted = { ...seg(2026, 12, 8, 12, 0, 10), stepId: 's1', id: 'd', deletedAt: 1 };
  const noStep = { ...seg(2026, 12, 8, 13, 0, 10), id: 'e' };

  const totals = stepTotals([a, b, c, deleted, noStep]);
  assert.deepEqual({ ...totals }, { s1: 2700, s2: 1200 });
});
