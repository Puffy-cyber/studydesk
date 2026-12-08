/**
 * storage.js —— 本地数据持久化（M2）
 *
 * 目标只有一个：**任何一次断电、蓝屏、强杀进程，都不能让学习记录消失。**
 * 这件事在代码里的全部内容就是四样东西：
 *   1. 原子写：写 .tmp → fsync → rename（rename 在同一分区上是原子的）
 *   2. 回滚副本：data.bak.json 永远保存"上一次确认写过的好数据"
 *   3. 快照轮转：backups/snap-*.json 保留最近 N 份，挡"逻辑性事故"（误删、误导入）
 *   4. 启动校验 + 版本迁移：坏文件绝不静默覆盖，先隔离再修复
 *
 * 这个文件**不 import electron**，只依赖 node:fs，所以可以用 `node --test` 直接跑，
 * 不需要开窗口。这是刻意的：数据层是最该被测试覆盖的部分。
 *
 * 目录结构（dir 由 main.js 决定，标准模式 = userData，便携模式 = exe 同级 data/）：
 *   dir/
 *   ├── data.json                 主数据（可见、可拷、可手改）
 *   ├── data.bak.json             上一份好数据
 *   ├── backups/
 *   │   ├── snap-<stamp>.json         自动快照（轮转，默认留 20 份）
 *   │   ├── premigrate-v1-<stamp>.json 升级前的原样备份（永不自动删）
 *   │   └── corrupt-<stamp>-data.json  解析失败被隔离的坏文件（永不自动删）
 *   └── exports/                  导出目录（M7 用）
 */
import path from 'node:path';
import * as nodeFsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

import { dateKeyToTs, nextDayStartTs } from '../src/data/day.js';
import { DEFAULT_APPEARANCE } from '../src/data/appearance.js';

/** 当前数据版本。改动 schema 必须 +1 并补一个迁移函数，否则老用户数据会读不出来。 */
export const CURRENT_SCHEMA = 2;

/** 打卡门槛（分钟）。数据层只读这个默认值，真正的口径在 settings 里。 */
const DEFAULT_CHECKIN_MIN = 30;

export class StorageError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    this.details = details;
  }
}

/* ------------------------------------------------------------------ *
 * 1. 文档形状：默认值、校验、迁移
 * ------------------------------------------------------------------ */

/** 默认提醒时段（v3 定的：多个窗口，槽位从各自 start 起算） */
export function createDefaultSettings() {
  return {
    windows: [
      { id: 'w1', days: [1, 2, 3, 4, 5], start: '07:00', end: '12:00', interval: 30, enabled: true },
      { id: 'w2', days: [1, 2, 3, 4, 5], start: '14:00', end: '18:00', interval: 60, enabled: true },
      { id: 'w3', days: [6, 7], start: '09:00', end: '11:00', interval: 45, enabled: false },
    ],
    checkinThresholdMin: DEFAULT_CHECKIN_MIN,
    streakTodayGrace: true, // 今天还没满 30 分钟不算断
    respondSkipsNext: false, // 点了"开始学习"是否跳过下一轮提醒（默认不跳）
    pausedUntil: null, // 「今天暂停」到什么时候
    theme: 'dark', // 外观：dark / light / dusk / sepia / noir（真正的颜色在 styles/themes.css）
    appearance: { ...DEFAULT_APPEARANCE }, // 主题之上的自定义颜色 / 背景图 / 玻璃质感
    autostart: false, // 开机后自动待在托盘（M5，默认关：不打招呼就自启很讨人厌）
    snoozeMinutes: 5, // 「稍后」默认几分钟
    quotes: [
      { id: 'q1', text: '开始做，比做得完美更重要。', author: '' },
      { id: 'q2', text: '你现在做的事，会变成将来的你。', author: '' },
      { id: 'q3', text: '专注 30 分钟，胜过焦虑 3 小时。', author: '' },
      { id: 'q4', text: '不必等有状态，先坐下来就会有了。', author: '' },
      { id: 'q5', text: '进一寸有一寸的欢喜。', author: '胡适' },
    ],
  };
}

export function createEmptyDocument({ now = Date.now(), deviceId = randomUUID() } = {}) {
  return {
    schemaVersion: CURRENT_SCHEMA,
    deviceId,
    createdAt: now,
    updatedAt: now,
    settings: createDefaultSettings(),
    segments: [],
    lists: [],
    tasks: [],
    logs: [],
    // 计时器状态。放主数据里而不是内存里，是为了"计时中强杀进程"之后还能补记
    timer: { status: 'idle', startedAt: null, sessionStartedAt: null, heartbeatTs: null, taskId: null },
    // 提醒调度状态：每个窗口上次触发的槽位。必须持久化，否则每次重启都会把整个上午算成"错过"
    reminders: { lastFired: {}, missed: 0, lastEvalTs: null, lastFiredAt: null, snoozeFireAt: null },
  };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const SOURCES = new Set(['timer', 'manual', 'import']);

/**
 * 校验文档是否可以落盘。**保存前必过这一关**：
 * 宁可这一次写失败报错，也不要把坏数据写进去——写进去之后再想修就晚了。
 *
 * @returns {{ ok: boolean, errors: string[] }} errors 最多 5 条（够定位，不至于刷屏）
 */
export function validateDocument(doc) {
  const errors = [];
  const bad = (msg) => {
    if (errors.length < 5) errors.push(msg);
  };

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, errors: ['顶层不是对象'] };
  }

  if (!Number.isInteger(doc.schemaVersion) || doc.schemaVersion < 1) {
    bad('schemaVersion 必须是 ≥1 的整数');
  }
  if (typeof doc.deviceId !== 'string' || !doc.deviceId) {
    bad('deviceId 缺失');
  }

  // --- segments ---
  if (!Array.isArray(doc.segments)) {
    bad('segments 必须是数组');
  } else {
    doc.segments.forEach((s, i) => {
      const at = `segments[${i}]`;
      if (!s || typeof s !== 'object') return bad(`${at} 不是对象`);
      if (typeof s.id !== 'string' || !s.id) bad(`${at}.id 缺失`);
      if (!Number.isFinite(s.startTs)) bad(`${at}.startTs 不是数字`);
      if (!Number.isFinite(s.endTs)) bad(`${at}.endTs 不是数字`);
      if (Number.isFinite(s.startTs) && Number.isFinite(s.endTs) && s.endTs <= s.startTs) {
        bad(`${at} 的 endTs 必须大于 startTs`);
      }
      if (s.deletedAt != null && !Number.isFinite(s.deletedAt)) bad(`${at}.deletedAt 必须是数字或 null`);
      if (s.updatedAt != null && !Number.isFinite(s.updatedAt)) bad(`${at}.updatedAt 必须是数字`);
      if (s.source != null && !SOURCES.has(s.source)) bad(`${at}.source 只能是 timer/manual/import`);
      if (s.taskId != null && typeof s.taskId !== 'string') bad(`${at}.taskId 必须是字符串或 null`);
      if (s.note != null && typeof s.note !== 'string') bad(`${at}.note 必须是字符串`);
    });
  }

  // --- settings.windows ---
  const settings = doc.settings;
  if (!settings || typeof settings !== 'object') {
    bad('settings 缺失');
  } else {
    if (!Array.isArray(settings.windows)) {
      bad('settings.windows 必须是数组');
    } else {
      settings.windows.forEach((w, i) => {
        const at = `settings.windows[${i}]`;
        if (!w || typeof w !== 'object') return bad(`${at} 不是对象`);
        if (typeof w.id !== 'string' || !w.id) bad(`${at}.id 缺失`);
        if (!HHMM.test(w.start || '')) bad(`${at}.start 必须是 HH:MM`);
        if (!HHMM.test(w.end || '')) bad(`${at}.end 必须是 HH:MM`);
        if (!Number.isInteger(w.interval) || w.interval < 1) bad(`${at}.interval 必须是正整数`);
        if (!Array.isArray(w.days) || w.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
          bad(`${at}.days 必须是 1..7 的整数数组`);
        }
      });
    }
    if (!Number.isInteger(settings.checkinThresholdMin) || settings.checkinThresholdMin < 1) {
      bad('settings.checkinThresholdMin 必须是正整数');
    }
  }

  // --- 任务与清单（M6）：形状对就行，业务规则在 tasks.js ---
  // lists 是 M6 新增的字段，老文件没有它 —— 由 withDefaults 补，不算损坏
  if (doc.lists !== undefined) {
    if (!Array.isArray(doc.lists)) {
      bad('lists 必须是数组');
    } else {
      doc.lists.forEach((l, i) => {
        const at = `lists[${i}]`;
        if (!l || typeof l !== 'object') return bad(`${at} 不是对象`);
        if (typeof l.id !== 'string' || !l.id) bad(`${at}.id 缺失`);
        if (typeof l.name !== 'string') bad(`${at}.name 必须是文本`);
        if (!Number.isFinite(l.order)) bad(`${at}.order 必须是数字`);
        if (l.archivedAt != null && !Number.isFinite(l.archivedAt)) bad(`${at}.archivedAt 必须是数字或 null`);
        if (l.deletedAt != null && !Number.isFinite(l.deletedAt)) bad(`${at}.deletedAt 必须是数字或 null`);
      });
    }
  }

  if (!Array.isArray(doc.tasks)) {
    bad('tasks 必须是数组');
  } else {
    doc.tasks.forEach((t, i) => {
      const at = `tasks[${i}]`;
      if (!t || typeof t !== 'object') return bad(`${at} 不是对象`);
      if (typeof t.id !== 'string' || !t.id) bad(`${at}.id 缺失`);
      if (typeof t.listId !== 'string' || !t.listId) bad(`${at}.listId 缺失`);
      if (typeof t.title !== 'string') bad(`${at}.title 必须是文本`);
      if (!['todo', 'done'].includes(t.status)) bad(`${at}.status 只能是 todo/done`);
      if (!Array.isArray(t.steps)) bad(`${at}.steps 必须是数组`);
      if (t.deletedAt != null && !Number.isFinite(t.deletedAt)) bad(`${at}.deletedAt 必须是数字或 null`);
      if (t.doneAt != null && !Number.isFinite(t.doneAt)) bad(`${at}.doneAt 必须是数字或 null`);
    });
  }

  if (!Array.isArray(doc.logs)) bad('logs 必须是数组');

  // --- timer：可选（老文件没有），有就检查 ---
  if (doc.timer != null) {
    const t = doc.timer;
    if (typeof t !== 'object' || Array.isArray(t)) {
      bad('timer 必须是对象');
    } else {
      if (!['idle', 'running', 'paused'].includes(t.status)) bad('timer.status 只能是 idle/running/paused');
      if (t.status === 'running' && !Number.isFinite(t.startedAt)) bad('timer 处于 running 但没有 startedAt');
      for (const key of ['startedAt', 'sessionStartedAt', 'heartbeatTs']) {
        if (t[key] != null && !Number.isFinite(t[key])) bad(`timer.${key} 必须是数字或 null`);
      }
    }
  }

  // --- reminders：可选，有就检查（lastFired 是同步与调度的关键，坏了会乱弹/不弹） ---
  if (doc.reminders != null) {
    const r = doc.reminders;
    if (typeof r !== 'object' || Array.isArray(r)) {
      bad('reminders 必须是对象');
    } else {
      if (r.lastFired != null && (typeof r.lastFired !== 'object' || Array.isArray(r.lastFired))) {
        bad('reminders.lastFired 必须是对象');
      }
      for (const key of ['missed', 'lastEvalTs', 'lastFiredAt', 'snoozeFireAt']) {
        if (r[key] != null && !Number.isFinite(r[key])) bad(`reminders.${key} 必须是数字或 null`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * 给老文件补上后来新增的字段。
 *
 * 为什么不用升 schemaVersion：加一个可选字段不属于"数据结构变了"，
 * 升版本会逼所有用户走一次迁移，风险和收益不匹配。
 * 但**必须补**——否则老 data.json 里没有 quotes 字段，遮罩就只能显示兜底文案。
 */
export function withDefaults(doc) {
  const base = createEmptyDocument({ now: 0, deviceId: doc.deviceId || 'unknown-device' });
  const defaultSettings = createDefaultSettings();
  const settings = { ...defaultSettings, ...(doc.settings || {}) };

  if (!Array.isArray(settings.quotes) || settings.quotes.length === 0) settings.quotes = defaultSettings.quotes;
  if (!Number.isFinite(settings.snoozeMinutes)) settings.snoozeMinutes = defaultSettings.snoozeMinutes;
  if (settings.pausedUntil === undefined) settings.pausedUntil = null;

  return {
    ...base,
    ...doc,
    settings,
    timer: { ...base.timer, ...(doc.timer || {}) },
    reminders: { ...base.reminders, ...(doc.reminders || {}) },
    segments: Array.isArray(doc.segments) ? doc.segments : [],
    lists: Array.isArray(doc.lists) ? doc.lists : [],
    tasks: Array.isArray(doc.tasks) ? doc.tasks : [],
    logs: Array.isArray(doc.logs) ? doc.logs : [],
  };
}

/**
 * 迁移表：键 = 从哪个版本升级。函数必须是纯的（返回新对象，不改入参）。
 * 每加一个版本，就在这儿加一格，并在 tests/storage.test.js 里补一条用例。
 */
const MIGRATIONS = new Map();

/** v1（按天记 {date, seconds}）→ v2（按时间段记 segments，落在当天 00:00 起） */
MIGRATIONS.set(1, (doc, { now }) => {
  const entries = Array.isArray(doc.days) ? doc.days : Array.isArray(doc.sessions) ? doc.sessions : [];
  const segments = [];

  for (const entry of entries) {
    if (!entry || typeof entry.date !== 'string') continue;
    const seconds = Number(entry.seconds);
    if (!Number.isFinite(seconds) || seconds <= 0) continue;

    const startTs = dateKeyToTs(entry.date);
    // 兜一层：秒数超过一天就截到当天 23:59:59.999，不让一条脏数据横跨到明天
    const endTs = Math.min(startTs + Math.round(seconds * 1000), nextDayStartTs(startTs) - 1);
    segments.push({
      id: randomUUID(),
      startTs,
      endTs,
      note: typeof entry.note === 'string' ? entry.note : '',
      taskId: null,
      source: 'import',
      updatedAt: now,
      deletedAt: null,
    });
  }

  segments.sort((a, b) => a.startTs - b.startTs);

  return {
    schemaVersion: 2,
    deviceId: doc.deviceId || randomUUID(),
    createdAt: doc.createdAt || now,
    updatedAt: now,
    // 老设置能留就留，缺的用默认值补
    settings: { ...createDefaultSettings(), ...(doc.settings || {}) },
    segments,
    tasks: Array.isArray(doc.tasks) ? doc.tasks : [],
    logs: Array.isArray(doc.logs) ? doc.logs : [],
  };
});

/**
 * 把文档升到当前版本。**不改入参**（structuredClone 一份再动）。
 * @returns {{ doc: object, from: number, applied: number[] }}
 */
export function migrateDocument(input, { now = Date.now() } = {}) {
  if (!input || typeof input !== 'object') {
    throw new StorageError('not-object', '迁移失败：文档不是对象');
  }

  let doc = structuredClone(input);
  const from = Number.isInteger(doc.schemaVersion) ? doc.schemaVersion : 1;
  const applied = [];

  if (doc.schemaVersion == null) doc.schemaVersion = 1;

  let guard = 0;
  while (doc.schemaVersion < CURRENT_SCHEMA) {
    const step = MIGRATIONS.get(doc.schemaVersion);
    if (!step) {
      throw new StorageError('no-migration', `缺少 v${doc.schemaVersion} → v${doc.schemaVersion + 1} 的迁移函数`);
    }
    doc = step(doc, { now });
    applied.push(doc.schemaVersion);
    guard += 1;
    if (guard > 20) throw new StorageError('migration-loop', '迁移陷入循环，检查版本号是否被写回');
  }

  return { doc, from, applied };
}

/* ------------------------------------------------------------------ *
 * 2. storage 本体
 * ------------------------------------------------------------------ */

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function stamp(ts) {
  const d = new Date(ts);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`
  );
}

function isEnoent(err) {
  return err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');
}

/**
 * Windows 上 rename 会被杀毒软件、搜索索引器、同步盘短暂占用，报 EPERM/EBUSY/EACCES。
 * 这不是 bug，是常态——必须重试，否则一次偶然的扫描就能让保存失败。
 */
const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);

export function createStorage(options = {}) {
  const {
    dir,
    fsp = nodeFsp,
    now = Date.now,
    sleep = defaultSleep,
    keepBackups = 20,
    backupIntervalMs = 10 * 60_000, // 快照节流：10 分钟一份，否则计时中每 5 秒一次会把历史挤没
    deviceId,
  } = options;

  if (typeof dir !== 'string' || !dir) {
    throw new StorageError('no-dir', 'createStorage 需要 dir 参数');
  }

  const paths = Object.freeze({
    dir,
    data: path.join(dir, 'data.json'),
    bak: path.join(dir, 'data.bak.json'),
    backups: path.join(dir, 'backups'),
    exports: path.join(dir, 'exports'),
  });

  /** 内存里的权威文档。外部只读，改动一律走 mutate()。 */
  let doc = null;
  /** 磁盘上"确认好"的那份原始字节，用于写 bak——绝不用可能已损坏的当前文件去备份 */
  let lastGoodRaw = null;
  /** 'read-write' | 'read-only'（遇到更高版本的数据文件时进只读，防止降级毁数据） */
  let mode = 'read-write';
  let lastSnapshotAt = 0;

  const state = {
    ok: false,
    mode,
    source: null, // 'data' | 'bak' | 'snapshot' | 'fresh' | null
    dataFile: paths.data,
    segments: 0,
    migratedFrom: null,
    quarantined: null, // 被隔离的坏文件名
    notes: [],
  };

  /** 串行队列：两次保存不会交错，也不会互相覆盖 */
  let queue = Promise.resolve();
  let initialized = false;

  function enqueue(task) {
    const run = queue.then(task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function note(msg) {
    state.notes.push(msg);
    if (state.notes.length > 10) state.notes.shift();
  }

  /* ---------------- 底层读写 ---------------- */

  async function syncDir(dirPath) {
    // Windows 不支持对目录 fsync（open 目录直接报错），跳过即可；
    // POSIX 上这一步是"rename 真的落盘"的必要条件。
    if (process.platform === 'win32') return;
    let fh = null;
    try {
      fh = await fsp.open(dirPath, 'r');
      await fh.sync();
    } catch {
      /* 尽力而为，失败不影响正确性 */
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }

  async function renameWithRetry(from, to) {
    const delays = [0, 30, 80, 200];
    let lastErr = null;

    for (const wait of delays) {
      if (wait) await sleep(wait);
      try {
        await fsp.rename(from, to);
        return;
      } catch (err) {
        lastErr = err;
        if (!RETRYABLE.has(err.code)) throw err;
      }
    }
    throw lastErr;
  }

  /** 原子写：tmp + fsync + rename。不写 bak、不快照，供内部复用。 */
  async function writeFileAtomic(file, buf) {
    const tmp = `${file}.tmp`;
    let fh = null;

    try {
      fh = await fsp.open(tmp, 'w');
      await fh.writeFile(buf);
      await fh.sync(); // 关键：不 fsync 的话，断电后 rename 成功但内容可能是空的
    } finally {
      if (fh) await fh.close().catch(() => {});
    }

    try {
      await renameWithRetry(tmp, file);
    } catch (err) {
      await fsp.unlink(tmp).catch(() => {}); // 别留下半成品
      throw err;
    }

    await syncDir(path.dirname(file));
  }

  /**
   * 读一个 JSON 文件，区分"不存在"和"坏了"——这两种情况的处理完全不同。
   *
   * 关键顺序：**先迁移，再校验**。
   * 反过来的话，v1 的老文件（没有 segments 字段）会被判成"损坏"，
   * 于是永远进不了迁移分支，用户升级一次就丢数据。
   *
   * 返回：{ status: 'ok' | 'missing' | 'unreadable' | 'corrupt', value, raw, original, migratedFrom, ahead }
   */
  async function readJsonFile(file) {
    let raw;
    try {
      raw = await fsp.readFile(file);
    } catch (err) {
      if (isEnoent(err)) return { status: 'missing' };
      return { status: 'unreadable', reason: err.code || err.message };
    }

    if (!raw || raw.length === 0) return { status: 'corrupt', reason: '文件是空的', raw };

    let parsed;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch (err) {
      return { status: 'corrupt', reason: `JSON 解析失败：${err.message}`, raw };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'corrupt', reason: '顶层不是对象', raw };
    }

    const version = Number.isInteger(parsed.schemaVersion) ? parsed.schemaVersion : 1;

    // 更高版本：本程序不认识，交给 adopt 切只读，绝不动它
    if (version > CURRENT_SCHEMA) {
      return { status: 'ok', value: parsed, raw, original: parsed, ahead: true, migratedFrom: null };
    }

    let value = parsed;
    let migratedFrom = null;
    if (version < CURRENT_SCHEMA) {
      try {
        const result = migrateDocument(parsed, { now: now() });
        value = result.doc;
        migratedFrom = result.from;
      } catch (err) {
        return { status: 'corrupt', reason: `迁移失败：${err.message}`, raw };
      }
    }

    const check = validateDocument(value);
    if (!check.ok) {
      return { status: 'corrupt', reason: `字段校验失败：${check.errors[0]}`, raw };
    }

    return { status: 'ok', value: withDefaults(value), raw, original: parsed, migratedFrom, ahead: false };
  }

  /* ---------------- 备份与隔离 ---------------- */

  async function pruneSnapshots() {
    let names;
    try {
      names = await fsp.readdir(paths.backups);
    } catch {
      return;
    }

    const snaps = names
      .filter((n) => /^snap-.*\.json$/.test(n))
      .sort()
      .reverse(); // 文件名带定宽时间戳，字典序 = 时间序

    for (const name of snaps.slice(keepBackups)) {
      await fsp.unlink(path.join(paths.backups, name)).catch(() => {});
    }
  }

  /** 写 bak + 按节流写快照。都用上次的"好字节"，绝不备份坏内容。 */
  async function backupPrevious(raw) {
    if (!raw) return;

    try {
      await writeFileAtomic(paths.bak, raw);
    } catch (err) {
      // 回滚副本写失败不该阻断主保存，但必须留痕
      note(`写回滚副本失败：${err.code || err.message}`);
    }

    const ts = now();
    if (ts - lastSnapshotAt < backupIntervalMs) return;

    try {
      await writeFileAtomic(path.join(paths.backups, `snap-${stamp(ts)}.json`), raw);
      lastSnapshotAt = ts;
      await pruneSnapshots();
    } catch (err) {
      note(`写快照失败：${err.code || err.message}`);
    }
  }

  /** 坏文件不删，改名挪进 backups/ —— 用户的原始数据哪怕坏了也算证据 */
  async function quarantine(file, label) {
    const target = path.join(paths.backups, `corrupt-${stamp(now())}-${label}`);
    try {
      await fsp.rename(file, target);
      state.quarantined = path.basename(target);
      return true;
    } catch (err) {
      note(`隔离坏文件失败（${err.code || err.message}），已跳过自动修复以免覆盖原始数据`);
      return false;
    }
  }

  async function cleanStaleTmp() {
    for (const file of [`${paths.data}.tmp`, `${paths.bak}.tmp`]) {
      await fsp.unlink(file).catch(() => {});
    }
  }

  /* ---------------- 写入 ---------------- */

  /**
   * @param {object} next
   * @param {{ backup?: boolean }} opts
   *   backup=false 用于心跳这类"高频但不重要"的写：跳过 bak 和快照，
   *   否则计时中每 30 秒把备份刷一遍，20 份快照只覆盖 10 分钟。
   */
  async function writeDocument(next, { backup = true } = {}) {
    if (mode === 'read-only') {
      throw new StorageError('read-only', `数据文件版本比本程序新，已进入只读模式，拒绝写入`);
    }

    const check = validateDocument(next);
    if (!check.ok) {
      throw new StorageError('invalid-document', `拒绝写入不合法的数据：${check.errors[0]}`, check.errors);
    }

    const buf = Buffer.from(`${JSON.stringify(next, null, 2)}\n`, 'utf8');

    // 顺序很重要：先备份旧的好数据，再落新数据。
    // 反过来的话，一旦中途崩了就没有可回滚的东西了。
    if (backup && lastGoodRaw) await backupPrevious(lastGoodRaw);

    await writeFileAtomic(paths.data, buf);

    doc = next;
    lastGoodRaw = buf;
    state.segments = next.segments.length;
    state.ok = true;
    return next;
  }

  /* ---------------- 启动流程 ---------------- */

  async function loadFresh(source) {
    const fresh = createEmptyDocument({ now: now(), deviceId: deviceId || undefined });
    // 首次启动也落一份文件，这样"数据目录里有东西"对用户是可见的
    doc = fresh;
    lastGoodRaw = null;
    state.source = source;
    await writeDocument(fresh);
    state.source = source;
    return fresh;
  }

  async function adopt(loaded, source) {
    const parsed = loaded.value;

    if (loaded.ahead) {
      // 降级保护：更高版本写的文件，这一版不认识，绝不覆盖
      mode = 'read-only';
      state.mode = mode;
      state.ok = false;
      note(`数据文件版本 v${parsed.schemaVersion} 高于本程序支持的 v${CURRENT_SCHEMA}，已切只读模式`);
      doc = parsed;
      return parsed;
    }

    doc = parsed;
    lastGoodRaw = Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
    state.source = source;
    state.segments = parsed.segments.length;
    state.migratedFrom = loaded.migratedFrom ?? null;

    // 迁移过：先把原始文件原样存一份（永不自动删），再写新版
    if (loaded.migratedFrom != null) {
      const backupName = `premigrate-v${loaded.migratedFrom}-${stamp(now())}.json`;
      try {
        await writeFileAtomic(
          path.join(paths.backups, backupName),
          Buffer.from(`${JSON.stringify(loaded.original, null, 2)}\n`, 'utf8'),
        );
        note(`升级前的原始文件已存为 backups/${backupName}`);
      } catch (err) {
        // 原始内容还会留在 data.bak.json 里（下面这次写不覆盖它），所以不算没退路
        note(`升级前备份失败：${err.code || err.message}`);
      }

      // 这次写不备份：要备份的是"升级前"的内容，已经进 premigrate 了
      lastGoodRaw = null;
      await writeDocument(doc);
    }

    state.ok = true;
    return doc;
  }

  async function newestSnapshot() {
    let names;
    try {
      names = await fsp.readdir(paths.backups);
    } catch {
      return null;
    }

    const snaps = names.filter((n) => /^snap-.*\.json$/.test(n)).sort().reverse();

    for (const name of snaps) {
      const result = await readJsonFile(path.join(paths.backups, name));
      // 快照可能也是坏文件或更高版本，逐份往下试，别在第一份就放弃
      if (result.status === 'ok' && !result.ahead) return { ...result, name };
    }
    return null;
  }

  async function init() {
    if (initialized) return { ...state };

    return enqueue(async () => {
      await fsp.mkdir(paths.dir, { recursive: true });
      await fsp.mkdir(paths.backups, { recursive: true });
      await fsp.mkdir(paths.exports, { recursive: true });
      await cleanStaleTmp();

      // ① 主文件
      const main = await readJsonFile(paths.data);
      if (main.status === 'ok') {
        await adopt(main, 'data');
        initialized = true;
        return { ...state };
      }

      if (main.status === 'missing') {
        // 主文件没了，但 bak 还在 → 多半是"复制目录漏了文件"或"被误删"，先救
        const bak = await readJsonFile(paths.bak);
        if (bak.status === 'ok') {
          note('data.json 缺失，已从 data.bak.json 恢复');
          await adopt(bak, 'bak');
          await writeDocument(doc);
          initialized = true;
          return { ...state };
        }
        await loadFresh('fresh');
        initialized = true;
        return { ...state };
      }

      // ② 主文件坏了：解析不了或字段不合法 → 尝试 bak
      note(`data.json 无法使用：${main.reason}`);
      const bak = await readJsonFile(paths.bak);
      if (bak.status === 'ok') {
        await adopt(bak, 'bak');
        const moved = await quarantine(paths.data, 'data.json');
        if (moved) await writeDocument(doc); // 修复主文件；隔离失败就不动它，以免覆盖原始证据
        initialized = true;
        return { ...state };
      }

      // ③ bak 也不行 → 试最新快照
      const snap = await newestSnapshot();
      if (snap) {
        note(`data.bak.json 也不可用，已从快照 ${snap.name} 恢复`);
        await adopt(snap, 'snapshot');
        const moved = await quarantine(paths.data, 'data.json');
        if (moved) await writeDocument(doc);
        initialized = true;
        return { ...state };
      }

      // ④ 全完了：隔离坏文件，起一份空的，但绝不假装"没事发生"
      note('没有可用备份，已隔离坏文件并新建空数据');
      const moved = await quarantine(paths.data, 'data.json');
      await loadFresh('fresh');
      if (!moved) state.ok = false; // 连隔离都失败，说明磁盘有问题，要显式暴露
      initialized = true;
      return { ...state };
    });
  }

  /* ---------------- 对外 API ---------------- */

  /** 只读引用。想改数据请用 mutate()，不要直接动它。 */
  function get() {
    if (!doc) throw new StorageError('not-initialized', '请先 await storage.init()');
    return doc;
  }

  function snapshotDoc() {
    return structuredClone(get());
  }

  /** 整体替换并落盘（导入、撤销这类操作用） */
  function save(next) {
    return enqueue(async () => {
      if (!doc) throw new StorageError('not-initialized', '请先 await storage.init()');
      const prepared = { ...structuredClone(next), updatedAt: now() };
      return writeDocument(prepared);
    });
  }

  /**
   * 读-改-写：fn 拿到的是副本，随便改。
   * 返回值约定：返回一个普通对象 → 用它当新文档；返回别的东西（undefined、push 的长度、true…）
   * → 视为"就改副本"。这条兜底很关键：`d => d.segments.push(x)` 是最自然的写法，
   * 而 push 返回的是数组长度，不兜住就会把数字当文档存进去。
   */
  function mutate(fn, opts = {}) {
    return enqueue(async () => {
      if (!doc) throw new StorageError('not-initialized', '请先 await storage.init()');
      const draft = structuredClone(doc);
      const result = fn(draft);
      const isDoc = result && typeof result === 'object' && !Array.isArray(result);
      const prepared = { ...(isDoc ? result : draft), updatedAt: now() };
      return writeDocument(prepared, { backup: opts.backup !== false });
    });
  }

  async function idle() {
    await enqueue(() => undefined);
  }

  return Object.freeze({
    paths,
    init,
    get,
    snapshot: snapshotDoc,
    save,
    mutate,
    idle,
    status: () => ({ ...state, notes: [...state.notes] }),
  });
}
