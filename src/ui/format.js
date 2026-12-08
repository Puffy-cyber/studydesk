/**
 * ui/format.js —— 只做格式化，不碰 DOM
 *
 * 这类函数看着琐碎，但每条都有明确的取舍，
 * 以后想改口径改这里一处就够（改完记得同步 tests/format.test.js）。
 */

const pad2 = (n) => String(n).padStart(2, '0');

/** 3600 → "01:00:00"（计时器大数字） */
export function hms(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds || 0));
  return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
}

/**
 * 90 → "1 分钟"、30 → "30 秒"
 * 不足 1 分钟显示秒：刚点开始全是"0 分钟"，会让人以为没在计时。
 */
export function minutesText(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds || 0));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分钟`;
}

/** 时间戳 → "07:30"（本地时间，不要用 UTC） */
export function hhmm(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 'YYYY-MM-DD' → "12月8日 周二" */
export function dayLabel(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const weekday = '日一二三四五六'[date.getDay()];
  return `${m}月${d}日 周${weekday}`;
}
