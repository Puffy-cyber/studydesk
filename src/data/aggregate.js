/**
 * aggregate.js —— 派生层（纯函数，零依赖，零 DOM，零存储）
 *
 * 唯一事实来源是 segments，这里只做派生：日总时长、打卡、streak、平均、排行。
 * 任何地方都不允许再单独存一份"今天学了多久"——否则删记录时会和打卡打架。
 *
 * segment 形状：
 *   { id, startTs, endTs, note?, taskId?, stepId?, source?, updatedAt?, deletedAt? }
 */
import {
  addDays,
  dateKey,
  diffDays,
  eachDay,
  splitIntervalByDay,
  startOfWeekKey,
  weekKeys,
  weekdayISO,
} from './day.js';

const DEFAULT_THRESHOLD_MIN = 30;

/* ------------------------------------------------------------------ *
 * 基础
 * ------------------------------------------------------------------ */

/** 过滤掉软删除的、以及时间区间非法的记录 */
export function activeSegments(segments = []) {
  return segments.filter(
    (s) =>
      s &&
      !s.deletedAt &&
      Number.isFinite(s.startTs) &&
      Number.isFinite(s.endTs) &&
      s.endTs > s.startTs,
  );
}

/** 单条记录按天拆分（对外的统一入口，内部委托给 day.js） */
export function splitByDay(segment) {
  if (!segment) return [];
  return splitIntervalByDay(segment.startTs, segment.endTs);
}

/**
 * 按天汇总秒数：{ '2026-12-08': 1800, ... }
 * 只包含真正有学习记录的日期；0 分钟的日子不出现。
 */
export function dailyTotals(segments = []) {
  const totals = Object.create(null);
  for (const seg of activeSegments(segments)) {
    for (const slice of splitIntervalByDay(seg.startTs, seg.endTs)) {
      totals[slice.dateKey] = (totals[slice.dateKey] ?? 0) + slice.seconds;
    }
  }
  return totals;
}

/** 所有有效记录的总秒数 */
export function totalSeconds(segments = []) {
  return activeSegments(segments).reduce((sum, s) => sum + Math.round((s.endTs - s.startTs) / 1000), 0);
}

/** 最早一条有效记录的日期键，没有记录时返回 null */
export function firstRecordedKey(totals) {
  const keys = Object.keys(totals);
  if (keys.length === 0) return null;
  // 'YYYY-MM-DD' 可以直接按字符串比较
  return keys.reduce((a, b) => (a < b ? a : b));
}

/* ------------------------------------------------------------------ *
 * 打卡
 * ------------------------------------------------------------------ */

/** 某天是否达到打卡线（默认 30 分钟） */
export function checkinReached(totals, key, thresholdMinutes = DEFAULT_THRESHOLD_MIN) {
  return (totals[key] ?? 0) >= thresholdMinutes * 60;
}

/**
 * 已连续打卡天数。
 *
 * @param {object} totals  dailyTotals 的返回值
 * @param {object} opts
 * @param {string} opts.todayKey   今天的日期键（必须由调用方传入，便于测试）
 * @param {number} [opts.thresholdMinutes=30]
 * @param {boolean} [opts.graceToday=true]
 *        今日宽限：当天还没达标时不算断，从昨天开始数。
 *        关掉它 = 只要今天没达标就返回 0。
 */
export function streak(
  totals,
  { todayKey, thresholdMinutes = DEFAULT_THRESHOLD_MIN, graceToday = true } = {},
) {
  if (!todayKey) return 0;

  const met = (key) => checkinReached(totals, key, thresholdMinutes);
  let cursor = todayKey;

  if (!met(cursor)) {
    if (!graceToday) return 0;
    cursor = addDays(cursor, -1);
  }

  let count = 0;
  while (met(cursor)) {
    count += 1;
    cursor = addDays(cursor, -1);
  }
  return count;
}

/* ------------------------------------------------------------------ *
 * 平均
 * ------------------------------------------------------------------ */

/**
 * 平均每日学习秒数。
 * 分母 = 从最早有记录的那天到今天的天数，**含 0 分钟的日子**。
 * 例：12-06 学 30 分钟、12-07 没学、12-08 学 60 分钟 → 5400 / 3 = 1800
 */
export function averagePerDay(totals, { todayKey } = {}) {
  const first = firstRecordedKey(totals);
  if (!first || !todayKey) return 0;

  const span = diffDays(first, todayKey) + 1;
  if (span <= 0) return 0;

  const total = Object.values(totals).reduce((a, b) => a + b, 0);
  return Math.round(total / span);
}

/**
 * 按星期几的平均（1=周一 … 7=周日）。
 * 分母同样含 0 分钟的日子：从最早记录日到今天，该星期几出现过几次。
 */
export function averageByWeekday(totals, { todayKey } = {}) {
  const sums = new Array(8).fill(0);
  const counts = new Array(8).fill(0);
  const first = firstRecordedKey(totals);

  if (first && todayKey && diffDays(first, todayKey) >= 0) {
    for (const key of eachDay(first, todayKey)) {
      const w = weekdayISO(key);
      sums[w] += totals[key] ?? 0;
      counts[w] += 1;
    }
  }

  return Array.from({ length: 7 }, (_, i) => {
    const weekday = i + 1;
    return {
      weekday,
      totalSeconds: sums[weekday],
      days: counts[weekday],
      averageSeconds: counts[weekday] ? Math.round(sums[weekday] / counts[weekday]) : 0,
    };
  });
}

/* ------------------------------------------------------------------ *
 * 排行
 * ------------------------------------------------------------------ */

/** 学习时长最高的若干天（0 分钟的日子不入选） */
export function topDays(totals, limit = 10) {
  return Object.entries(totals)
    .filter(([, seconds]) => seconds > 0)
    .map(([dateKeyValue, seconds]) => ({ dateKey: dateKeyValue, seconds }))
    .sort((a, b) => b.seconds - a.seconds || (a.dateKey < b.dateKey ? -1 : 1))
    .slice(0, limit);
}

/** 以某天所在周（周一 → 周日）的每日时长 */
export function weekTotals(totals, anchorKey) {
  const keys = weekKeys(anchorKey);
  const days = keys.map((key) => ({ dateKey: key, seconds: totals[key] ?? 0 }));
  return {
    weekStart: startOfWeekKey(anchorKey),
    days,
    totalSeconds: days.reduce((sum, d) => sum + d.seconds, 0),
  };
}

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */

/** 秒 → "X 小时 Y 分钟" */
export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const mins = Math.round(total / 60); // 先归到分钟，避免 3599s 显示成 "60 分钟"
  const h = Math.floor(mins / 60);
  const m = mins % 60;

  if (h === 0) return `${m} 分钟`;
  if (m === 0) return `${h} 小时`;
  return `${h} 小时 ${m} 分钟`;
}

/**
 * 找出互相重叠的记录对。
 * 只报警、不自动合并：重叠通常是"手动补录"和"自动计时"撞了，
 * 静默合并会把用户的数据悄悄改掉，不如让他自己看一眼。
 */
export function findOverlaps(segments = []) {
  const list = activeSegments(segments).slice().sort((a, b) => a.startTs - b.startTs);
  const pairs = [];
  for (let i = 1; i < list.length; i += 1) {
    const prev = list[i - 1];
    const curr = list[i];
    if (curr.startTs < prev.endTs) {
      pairs.push({
        a: prev.id,
        b: curr.id,
        overlapSeconds: Math.round((Math.min(prev.endTs, curr.endTs) - curr.startTs) / 1000),
      });
    }
  }
  return pairs;
}

/** 今天的日期键（供 UI 层调用，避免各处自己算） */
export function todayKeyOf(now = Date.now()) {
  return dateKey(now);
}

/**
 * 按任务汇总实际投入秒数：{ taskId: seconds }
 *
 * 用整段的长度，不按天拆——任务关心的是"这件事一共花了多久"，
 * 和"今天学了多久"是两套口径。没挂 taskId 的段直接跳过。
 */
/**
 * 按步骤汇总秒数：{ [stepId]: seconds }
 *
 * 步骤时长不单独存：它和任务时长一样，都是 segments 的派生值。
 * 只要段上带着 stepId，删记录/改记录时这里自然跟着变，不会出现"对不上"。
 */
export function stepTotals(segments = []) {
  const totals = Object.create(null);
  for (const s of activeSegments(segments)) {
    if (typeof s.stepId !== 'string' || !s.stepId) continue;
    totals[s.stepId] = (totals[s.stepId] ?? 0) + Math.round((s.endTs - s.startTs) / 1000);
  }
  return totals;
}

export function taskTotals(segments = []) {
  const totals = Object.create(null);
  for (const s of activeSegments(segments)) {
    if (typeof s.taskId !== 'string' || !s.taskId) continue;
    totals[s.taskId] = (totals[s.taskId] ?? 0) + Math.round((s.endTs - s.startTs) / 1000);
  }
  return totals;
}
