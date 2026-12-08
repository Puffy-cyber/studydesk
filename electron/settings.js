/**
 * settings.js —— 设置的清洗与保存（M4）
 *
 * 设置是唯一由用户直接输入的"配置"，也是唯一可能把应用配到不可用的地方
 * （比如把 interval 设成 0，或者时间段写成 25:00）。
 * 所以这里做三件事：**白名单重建 → 范围钳制 → 用文档校验兜最后一道**。
 *
 * 不 import electron，可以单测。
 */
import { normalizeTheme } from '../src/data/themes.js';
import { sanitizeAppearance } from '../src/data/appearance.js';
import { createDefaultSettings, validateDocument } from './storage.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MAX_WINDOWS = 12;
export const MAX_QUOTES = 200;
export const MAX_QUOTE_LEN = 200;

function clampInt(value, min, max, fallback) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function cleanDays(input) {
  if (!Array.isArray(input)) return [];
  const set = new Set();
  for (const d of input) {
    const n = Math.trunc(Number(d));
    if (n >= 1 && n <= 7) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * 把界面传来的对象重建成一个"只含已知字段"的 settings。
 * 未知字段一律丢弃：导入别人给的配置时，这条能挡住原型污染之类的脏东西。
 *
 * @returns {{ ok: boolean, errors: string[], value: object }}
 */
export function sanitizeSettings(payload, base = createDefaultSettings()) {
  const errors = [];
  const source = payload && typeof payload === 'object' ? payload : {};

  // ---- 提醒时段 ----
  const windows = [];
  const rawWindows = Array.isArray(source.windows) ? source.windows : [];

  if (rawWindows.length > MAX_WINDOWS) {
    errors.push(`最多 ${MAX_WINDOWS} 个提醒时段`);
  }

  rawWindows.slice(0, MAX_WINDOWS).forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;

    if (!HHMM.test(String(raw.start ?? ''))) errors.push(`第 ${index + 1} 个时段的开始时间格式不对（要 HH:MM）`);
    if (!HHMM.test(String(raw.end ?? ''))) errors.push(`第 ${index + 1} 个时段的结束时间格式不对（要 HH:MM）`);

    const days = cleanDays(raw.days);
    if (days.length === 0) errors.push(`第 ${index + 1} 个时段至少要选一天`);

    if (HHMM.test(String(raw.start)) && HHMM.test(String(raw.end)) && raw.end <= raw.start) {
      errors.push(`第 ${index + 1} 个时段的结束时间要晚于开始时间`);
    }

    windows.push({
      id: typeof raw.id === 'string' && raw.id && raw.id.length <= 32 ? raw.id : `w${index + 1}`,
      days,
      start: String(raw.start ?? ''),
      end: String(raw.end ?? ''),
      interval: clampInt(raw.interval, 1, 480, 30),
      enabled: raw.enabled !== false,
    });
  });

  // id 去重：两个窗口同 id 会让 lastFired 互相踩
  const seen = new Set();
  for (const win of windows) {
    let id = win.id;
    let n = 1;
    while (seen.has(id)) {
      n += 1;
      id = `${win.id}-${n}`;
    }
    win.id = id;
    seen.add(id);
  }

  // ---- 语录 ----
  const rawQuotes = Array.isArray(source.quotes) ? source.quotes : base.quotes;
  const quotes = rawQuotes
    .slice(0, MAX_QUOTES)
    .map((q, i) => {
      const text = typeof q === 'string' ? q : q && typeof q.text === 'string' ? q.text : '';
      return {
        id: typeof q?.id === 'string' && q.id ? q.id : `q${i + 1}`,
        text: text.trim().slice(0, MAX_QUOTE_LEN),
        author: typeof q?.author === 'string' ? q.author.trim().slice(0, 40) : '',
      };
    })
    .filter((q) => q.text.length > 0);

  const value = {
    ...base,
    windows,
    quotes,
    checkinThresholdMin: clampInt(source.checkinThresholdMin, 1, 600, base.checkinThresholdMin),
    snoozeMinutes: clampInt(source.snoozeMinutes, 1, 60, base.snoozeMinutes),
    theme: normalizeTheme(source.theme ?? base.theme),
    // 外观有独立通道即时保存；表单保存时也要带着走，否则一次「保存设置」
    // 会把刚换的强调色 / 背景图回滚掉。导入的配置同样在这里被白名单清洗。
    appearance: sanitizeAppearance(source.appearance ?? base.appearance),
    streakTodayGrace: source.streakTodayGrace !== false,
    respondSkipsNext: source.respondSkipsNext === true,
    // 暂停状态不跟着设置页走：它有独立的入口，避免保存设置时把"今天暂停"顺手清掉
    pausedUntil: base.pausedUntil ?? null,
  };

  return { ok: errors.length === 0, errors, value };
}

/**
 * 保存设置。先清洗，再用整份文档的校验兜底——两边都过才落盘。
 * @returns {{ ok: boolean, errors: string[] }}
 */
export async function saveSettings({ storage, payload }) {
  const doc = storage.get();
  const { ok, errors, value } = sanitizeSettings(payload, doc.settings ?? createDefaultSettings());

  if (!ok) return { ok: false, errors };

  const candidate = { ...doc, settings: value };
  const check = validateDocument(candidate);
  if (!check.ok) return { ok: false, errors: check.errors };

  await storage.mutate((d) => {
    d.settings = value;
  });

  return { ok: true, errors: [] };
}
