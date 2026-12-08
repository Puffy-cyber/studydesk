/**
 * day.js —— 本地日历日工具（纯函数，零依赖，零 DOM）
 *
 * 铁律：判断"这是哪一天"时一律用本地时区，禁止 toISOString()。
 * 原因：东八区 08:00 以前的记录，用 UTC 计算会被算到前一天，
 *       streak 和热力图会整体错位一天，而且极难排查。
 *
 * 约定：
 *  - 时间戳一律是 UTC 毫秒（即 Date.now() 的语义），只在"按天切分"和"展示"时才转成本地日历。
 *  - dateKey 格式固定 'YYYY-MM-DD'，可以直接按字符串比较大小。
 *  - 星期用 ISO 编号：1 = 周一 … 7 = 周日（与"本周从周一起算"一致）。
 */

const MS_PER_DAY = 86_400_000;

/** 时间戳 → 本地日期键 'YYYY-MM-DD' */
export function dateKey(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 某一刻的本地日期键（默认取当前时刻） */
export function nowKey(now = Date.now()) {
  return dateKey(now);
}

/** 本地当天 00:00:00.000 的时间戳 */
export function dayStartTs(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * 下一个本地午夜的时间戳。
 * 用 setDate(+1) 而不是 +86400000：夏令时切换那天只有 23 或 25 小时，
 * 直接加毫秒会整整偏一小时，跨天记录就被切错。
 */
export function nextDayStartTs(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** 本地日期键 → 当天 00:00 的时间戳 */
export function dateKeyToTs(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

/** 日期键加减天数（跨月、跨年、夏令时都安全） */
export function addDays(key, delta) {
  const [y, m, d] = key.split('-').map(Number);
  // 取正午构造：避开"本地午夜被夏令时跳过"的极端时区
  const dt = new Date(y, m - 1, d + delta, 12, 0, 0, 0);
  return dateKey(dt.getTime());
}

/**
 * 日期键加减月份，日期超出目标月份时钳到月末（1/31 + 1 个月 → 2/28）。
 * 用本地正午构造，和 addDays 一样避开夏令时把午夜跳过的问题。
 */
export function addMonths(key, delta) {
  const [y, m, d] = key.split('-').map(Number);
  const first = new Date(y, m - 1 + delta, 1, 12, 0, 0, 0);
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12, 0, 0, 0).getDate();
  first.setDate(Math.min(d, daysInMonth));
  return dateKey(first.getTime());
}

function utcNoon(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 12);
}

/** toKey − fromKey 的天数差（可为负） */
export function diffDays(fromKey, toKey) {
  return Math.round((utcNoon(toKey) - utcNoon(fromKey)) / MS_PER_DAY);
}

/** 某天是星期几，ISO：1 = 周一 … 7 = 周日 */
export function weekdayISO(key) {
  const [y, m, d] = key.split('-').map(Number);
  const wd = new Date(y, m - 1, d, 12, 0, 0, 0).getDay(); // 0 = 周日
  return wd === 0 ? 7 : wd;
}

/** 所在周的周一 */
export function startOfWeekKey(key) {
  return addDays(key, 1 - weekdayISO(key));
}

/** 所在周的 7 个日期键，周一 → 周日 */
export function weekKeys(key) {
  const monday = startOfWeekKey(key);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** [fromKey, toKey] 闭区间内每一天，升序；from 晚于 to 时返回空数组 */
export function eachDay(fromKey, toKey) {
  const out = [];
  const span = diffDays(fromKey, toKey);
  if (span < 0) return out;
  for (let i = 0; i <= span; i += 1) out.push(addDays(fromKey, i));
  return out;
}

/**
 * 把一个时间区间按本地午夜切成 [{ dateKey, seconds }]。
 * 这是"跨天学习分到两天"的唯一实现，别在别处再写一遍。
 *
 * 例：12-08 23:50 起学 30 分钟
 *   → [{ dateKey: '2026-12-08', seconds: 600 },
 *      { dateKey: '2026-12-09', seconds: 1200 }]
 *
 * 每片四舍五入到秒，极端毫秒级区间可能合计差 1 秒，可接受。
 */
export function splitIntervalByDay(startTs, endTs) {
  const out = [];
  if (!Number.isFinite(startTs) || !Number.isFinite(endTs)) return out;
  if (endTs <= startTs) return out;

  let cursor = startTs;
  let guard = 0;

  while (cursor < endTs) {
    guard += 1;
    if (guard > 8000) break; // 防脏数据（约 22 年连续区间）导致死循环

    const key = dateKey(cursor);
    const boundary = nextDayStartTs(cursor);
    const sliceEnd = Math.min(boundary, endTs);
    const seconds = Math.round((sliceEnd - cursor) / 1000);
    if (seconds > 0) out.push({ dateKey: key, seconds });
    cursor = sliceEnd;
  }

  return out;
}

/** 两个时间戳是否落在同一个本地日历日 */
export function isSameDay(a, b) {
  return dateKey(a) === dateKey(b);
}
