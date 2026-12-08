import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addDays,
  dateKey,
  dateKeyToTs,
  dayStartTs,
  diffDays,
  eachDay,
  isSameDay,
  nextDayStartTs,
  splitIntervalByDay,
  startOfWeekKey,
  weekKeys,
  weekdayISO,
} from '../src/data/day.js';

const MIN = 60 * 1000;

test('dateKey 用本地日历，不是 UTC', () => {
  // 本地 00:30 必须还是当天。若误用 toISOString()，东八区会得到前一天 16:30 的 UTC 日期。
  const ts = new Date(2026, 11, 8, 0, 30, 0, 0).getTime();
  assert.equal(dateKey(ts), '2026-12-08');
});

test('dayStartTs / nextDayStartTs 落在本地午夜', () => {
  const ts = new Date(2026, 11, 8, 13, 45, 0, 0).getTime();
  const start = dayStartTs(ts);
  assert.equal(dateKey(start), '2026-12-08');
  assert.equal(new Date(start).getHours(), 0);
  assert.equal(new Date(start).getMinutes(), 0);

  const next = nextDayStartTs(ts);
  assert.equal(dateKey(next), '2026-12-09');
  assert.equal(new Date(next).getHours(), 0);
  assert.equal(next - start, 24 * 60 * MIN);
});

test('addDays 跨月、跨年正确', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2024-03-01', -1), '2024-02-29'); // 闰年
  assert.equal(addDays('2026-12-08', 0), '2026-12-08');
});

test('diffDays 含负数', () => {
  assert.equal(diffDays('2026-12-06', '2026-12-08'), 2);
  assert.equal(diffDays('2026-12-08', '2026-12-06'), -2);
  assert.equal(diffDays('2026-12-08', '2026-12-08'), 0);
  assert.equal(diffDays('2026-12-31', '2027-01-02'), 2);
});

test('weekdayISO：1=周一 … 7=周日', () => {
  assert.equal(weekdayISO('2026-12-08'), 2); // 周二
  assert.equal(weekdayISO('2026-12-07'), 1); // 周一
  assert.equal(weekdayISO('2026-12-06'), 7); // 周日
});

test('本周从周一起算', () => {
  assert.equal(startOfWeekKey('2026-12-08'), '2026-12-07');
  assert.equal(startOfWeekKey('2026-12-13'), '2026-12-07'); // 周日仍算这一周
  assert.deepEqual(weekKeys('2026-12-08'), [
    '2026-12-07',
    '2026-12-08',
    '2026-12-09',
    '2026-12-10',
    '2026-12-11',
    '2026-12-12',
    '2026-12-13',
  ]);
});

test('eachDay 闭区间升序，反向返回空', () => {
  assert.deepEqual(eachDay('2026-12-07', '2026-12-09'), ['2026-12-07', '2026-12-08', '2026-12-09']);
  assert.equal(eachDay('2026-12-07', '2026-12-07').length, 1);
  assert.deepEqual(eachDay('2026-12-09', '2026-12-07'), []);
});

test('splitIntervalByDay：同一天不拆', () => {
  const start = new Date(2026, 11, 8, 9, 0, 0, 0).getTime();
  const slices = splitIntervalByDay(start, start + 45 * MIN);
  assert.deepEqual(slices, [{ dateKey: '2026-12-08', seconds: 2700 }]);
});

test('splitIntervalByDay：23:50 学 30 分钟 → 昨天 10 分钟、今天 20 分钟', () => {
  const start = new Date(2026, 11, 8, 23, 50, 0, 0).getTime();
  const slices = splitIntervalByDay(start, start + 30 * MIN);

  assert.equal(slices.length, 2);
  assert.deepEqual(slices[0], { dateKey: '2026-12-08', seconds: 600 });
  assert.deepEqual(slices[1], { dateKey: '2026-12-09', seconds: 1200 });
  assert.equal(
    slices.reduce((sum, s) => sum + s.seconds, 0),
    1800,
  );
});

test('splitIntervalByDay：跨三天也能拆干净', () => {
  const start = new Date(2026, 11, 8, 23, 0, 0, 0).getTime();
  const slices = splitIntervalByDay(start, start + 26 * 60 * MIN); // 26 小时
  assert.deepEqual(
    slices.map((s) => s.dateKey),
    ['2026-12-08', '2026-12-09', '2026-12-10'],
  );
  assert.equal(slices[0].seconds, 3600);
  assert.equal(slices[1].seconds, 86400);
  assert.equal(slices[2].seconds, 3600);
});

test('splitIntervalByDay：非法输入返回空数组', () => {
  assert.deepEqual(splitIntervalByDay(1000, 1000), []);
  assert.deepEqual(splitIntervalByDay(2000, 1000), []);
  assert.deepEqual(splitIntervalByDay(NaN, 1000), []);
});

test('dateKeyToTs 与 isSameDay', () => {
  const ts = dateKeyToTs('2026-12-08');
  assert.equal(new Date(ts).getHours(), 0);
  assert.equal(dateKey(ts), '2026-12-08');
  assert.equal(isSameDay(ts + 12 * 60 * MIN, ts), true);
  assert.equal(isSameDay(ts + 25 * 60 * MIN, ts), false);
});
