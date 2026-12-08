/**
 * scheduler.js —— 提醒调度（M4）
 *
 * 这块最容易出错的地方不是"弹窗"，是"什么时候不该弹"。所以拆成两层：
 *
 *   纯函数层（evaluate / decide）：给定设置、上次触发记录、当前时间和各种抑制条件，
 *     算出"现在该不该弹、弹哪个窗口、错过了几次"。不碰 Electron、不碰磁盘，可单测。
 *
 *   运行时层（createScheduler）：每 20 秒跑一次纯函数，把结果落到 storage，然后弹遮罩/通知。
 *
 * 三条容易踩错、这里已经定死的规则：
 *   1. 槽位从**窗口自己的 start** 起算，第一个槽 = start + interval。
 *      否则"07:10 开始、间隔 30"到底第一个是 07:10 还是 07:40 会永远说不清。
 *   2. lastFired **按窗口 id 分开记**。共用一个时间戳，上午的提醒会把下午的槽吃掉。
 *   3. 首次见到某个窗口时只登记不弹（action='init'）。
 *      否则早上九点打开程序，会被 7:40 那个早就过去的槽位追着弹一下。
 */
import { dateKey, dayStartTs, nextDayStartTs, weekdayISO } from '../src/data/day.js';

/** 暂停后多久恢复提醒：暂停着忘了，不该一整天都不响 */
export const PAUSE_GRACE_MS = 10 * 60_000;

/** 轮询间隔。30 秒够了：槽位是分钟级的，没必要 1 秒一次 */
export const TICK_MS = 20_000;

function minutesOf(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

/**
 * 某一天该窗口的全部槽位时间戳（升序）。
 * 第一个槽是 start + interval，之后每 interval 一个，直到不超过 end。
 *
 * 用 Date.setHours 逐点构造而不是"日初 + 毫秒"，是因为夏令时切换那天
 * 一天可能是 23 或 25 小时，按毫秒加会整体偏一小时。
 */
export function slotTimestamps(win, dayStart) {
  const out = [];
  const interval = Number(win.interval);
  const startMin = minutesOf(win.start);
  const endMin = minutesOf(win.end);

  if (!(interval > 0) || endMin <= startMin) return out;

  for (let m = startMin + interval; m <= endMin; m += interval) {
    const d = new Date(dayStart);
    d.setHours(0, m, 0, 0);
    out.push(d.getTime());
    if (out.length > 2000) break; // 防 interval=1 的极端配置把内存打满
  }
  return out;
}

/** 当前时刻之前（含）最近的一个槽位；今天不启用返回 null */
export function latestSlot(win, at) {
  const key = dateKey(at);
  if (!Array.isArray(win.days) || !win.days.includes(weekdayISO(key))) return null;

  const slots = slotTimestamps(win, dayStartTs(at));
  let found = null;
  for (const ts of slots) {
    if (ts <= at) found = ts;
    else break;
  }
  return found;
}

/** (fromTs, toTs] 区间内的所有槽位，可跨天 */
export function slotsBetween(win, fromTs, toTs) {
  const out = [];
  let cursor = dayStartTs(fromTs);
  const last = dayStartTs(toTs);
  let guard = 0;

  while (cursor <= last && guard < 60) {
    guard += 1;
    if (win.days.includes(weekdayISO(dateKey(cursor)))) {
      for (const ts of slotTimestamps(win, cursor)) {
        if (ts > fromTs && ts <= toTs) out.push(ts);
      }
    }
    cursor = nextDayStartTs(cursor);
  }
  return out;
}

/**
 * 纯计算：现在有哪些窗口"该响了"。
 * @returns {{ fires: Array, inits: Array }}
 *   fires: [{ windowId, slotTs, prevFiredTs, missed }]  按 slotTs 倒序
 *   inits: [{ windowId, slotTs }]  第一次见到这个窗口，只登记
 */
export function evaluate(settings, reminders, at) {
  const lastFired = (reminders && reminders.lastFired) || {};
  const fires = [];
  const inits = [];

  for (const win of settings?.windows ?? []) {
    if (!win.enabled) continue;

    const slot = latestSlot(win, at);
    if (slot == null) continue;

    const last = lastFired[win.id];
    if (last == null) {
      inits.push({ windowId: win.id, slotTs: slot });
      continue;
    }
    if (slot > last) {
      const between = slotsBetween(win, last, slot);
      fires.push({
        windowId: win.id,
        slotTs: slot,
        prevFiredTs: last,
        missed: Math.max(0, between.length - 1),
      });
    }
  }

  fires.sort((a, b) => b.slotTs - a.slotTs);
  return { fires, inits };
}

/**
 * 纯决策：把"该响"和"不该响的理由"合到一起。
 *
 * @param {object} input
 * @param {object} input.settings
 * @param {object} input.reminders
 * @param {number} input.at
 * @param {boolean} [input.maskOpen]   遮罩已经开着，不叠第二层
 * @param {object}  [input.timer]      timer.status() 的结果
 * @returns {{
 *   action: 'none'|'init'|'fire'|'suppressed',
 *   fire: object|null,
 *   patch: Record<string, number>,   lastFired 要写入的值
 *   missedDelta: number,
 *   reason: string|null,
 *   clearSnooze: boolean,
 * }}
 */
export function decide({ settings, reminders = {}, at, maskOpen = false, timer = null }) {
  const { fires, inits } = evaluate(settings, reminders, at);

  const patch = {};
  for (const init of inits) patch[init.windowId] = init.slotTs;

  // 所有"该响"的窗口都要前移，哪怕最后只弹一个：
  // 否则关掉这一层，下一次 tick 又会把同批槽位当成新的再弹一遍。
  for (const f of fires) patch[f.windowId] = Math.max(patch[f.windowId] ?? 0, f.slotTs);

  const missedDelta = fires.reduce((sum, f) => sum + f.missed, 0);

  const snoozeDue = Number.isFinite(reminders.snoozeFireAt) && reminders.snoozeFireAt <= at;
  if (!fires.length && !snoozeDue) {
    return { action: inits.length ? 'init' : 'none', fire: null, patch, missedDelta: 0, reason: null, clearSnooze: false };
  }

  // 优先弹窗口槽位；没有窗口槽位但有"稍后提醒"到期，就走独立通道
  const fire = fires[0] ?? { windowId: null, slotTs: reminders.snoozeFireAt, missed: 0, snoozed: true };

  let reason = null;
  // 「今天暂停」是用户设置，存在 settings 里；也兼容放在 reminders 里的写法
  const pausedUntil = settings?.pausedUntil ?? reminders.pausedUntil;
  if (Number.isFinite(pausedUntil) && pausedUntil > at) reason = 'paused-today';
  else if (Number.isFinite(reminders.snoozeFireAt) && reminders.snoozeFireAt > at) reason = 'snoozed';
  else if (maskOpen) reason = 'mask-open';
  else if (timer && timer.status === 'running') reason = 'timing';
  else if (
    timer &&
    timer.status === 'paused' &&
    Number.isFinite(timer.pausedAt) &&
    at - timer.pausedAt < PAUSE_GRACE_MS
  ) {
    // 刚暂停 10 分钟内算"正在学习中"，别打断；超过 10 分钟就当人已经走了，该提醒
    reason = 'paused-short';
  }

  if (reason) {
    return {
      action: 'suppressed',
      fire: null,
      suppressedFire: fire,
      patch,
      missedDelta,
      reason,
      clearSnooze: false,
    };
  }

  return { action: 'fire', fire, patch, missedDelta, reason: null, clearSnooze: true };
}

/* ------------------------------------------------------------------ *
 * 运行时
 * ------------------------------------------------------------------ */

/**
 * @param {object} deps
 * @param {object} deps.storage
 * @param {object} deps.timer
 * @param {(fire: object) => Promise<void>|void} deps.onFire  真正弹窗的地方（主进程注入）
 * @param {() => boolean} [deps.isMaskOpen]
 * @param {number} [deps.now]
 */
export function createScheduler({
  storage,
  timer,
  onFire,
  isMaskOpen = () => false,
  now = Date.now,
  tickMs = TICK_MS,
  log = console,
} = {}) {
  let handle = null;
  let ticking = false;
  let lastResult = { action: 'none', at: null, reason: null };

  function readReminders() {
    const doc = storage.get();
    const r = doc.reminders;
    return r && typeof r === 'object' ? { lastFired: {}, missed: 0, ...r } : { lastFired: {}, missed: 0 };
  }

  /**
   * 跑一次决策并落盘。可被测试直接调用，不用等 interval。
   *
   * @param {number} at
   * @param {{ coldStart?: boolean }} [opts]
   *   coldStart=true：刚启动，把所有窗口的 lastFired 直接推到当前最新槽，一个都不弹。
   *   否则早上九点打开程序，会被 7:40 那个早就过去的槽追着弹一下。
   */
  async function tick(at = now(), { coldStart = false } = {}) {
    if (ticking) return lastResult;
    ticking = true;
    try {
      const doc = storage.get();
      const reminders = readReminders();
      let decision = decide({
        settings: doc.settings,
        reminders,
        at,
        maskOpen: isMaskOpen(),
        timer: timer ? timer.status(at) : null,
      });

      if (coldStart) {
        const patch = { ...decision.patch };
        for (const win of doc.settings?.windows ?? []) {
          if (!win.enabled) continue;
          const slot = latestSlot(win, at);
          if (slot != null) patch[win.id] = Math.max(patch[win.id] ?? 0, slot);
        }
        decision = { action: 'init', fire: null, patch, missedDelta: 0, reason: 'cold-start', clearSnooze: false };
      }

      const hasPatch = Object.keys(decision.patch).length > 0;
      const needWrite = hasPatch || decision.action === 'fire' || decision.missedDelta > 0;

      if (needWrite) {
        await storage.mutate(
          (d) => {
            if (!d.reminders || typeof d.reminders !== 'object') d.reminders = { lastFired: {}, missed: 0 };
            Object.assign(d.reminders.lastFired, decision.patch);
            d.reminders.missed = (d.reminders.missed ?? 0) + decision.missedDelta;
            d.reminders.lastEvalTs = at;

            if (decision.action === 'fire') {
              d.reminders.lastFiredAt = at;
              if (decision.clearSnooze) d.reminders.snoozeFireAt = null;
            }

            // 抑制也要留痕：不然后台看数据，会以为是提醒坏了
            if (decision.action === 'suppressed') {
              d.logs.push({
                id: `r-${at}-${Math.random().toString(36).slice(2, 8)}`,
                ts: at,
                type: 'reminder-suppressed',
                detail: { reason: decision.reason, windowId: decision.suppressedFire?.windowId ?? null },
              });
            }
            if (decision.missedDelta > 0) {
              d.logs.push({
                id: `m-${at}-${Math.random().toString(36).slice(2, 8)}`,
                ts: at,
                type: 'reminder-missed',
                detail: { count: decision.missedDelta },
              });
            }
            if (d.logs.length > 500) d.logs.splice(0, d.logs.length - 500);
          },
          { backup: false },
        );
      }

      if (decision.action === 'fire') {
        await onFire?.(decision.fire);
      }

      lastResult = { action: decision.action, at, reason: decision.reason, fire: decision.fire };
      return lastResult;
    } catch (err) {
      log.error?.('[scheduler] tick 失败:', err);
      lastResult = { action: 'error', at, reason: err.code || err.message };
      return lastResult;
    } finally {
      ticking = false;
    }
  }

  function start() {
    if (handle) return;
    // 启动时先跑一次冷启动：把窗口的 lastFired 登记好，避免开机就被追着弹
    tick(now(), { coldStart: true });
    handle = setInterval(() => {
      tick();
    }, tickMs);
    handle.unref?.();
  }

  function stop() {
    if (handle) clearInterval(handle);
    handle = null;
  }

  /** 「稍后 5 分钟」：不是把槽位往后挪，而是走独立通道到点再弹一次 */
  async function snooze(minutes = 5, at = now()) {
    const fireAt = at + Math.max(1, minutes) * 60_000;
    await storage.mutate((d) => {
      if (!d.reminders) d.reminders = { lastFired: {}, missed: 0 };
      d.reminders.snoozeFireAt = fireAt;
      d.reminders.lastEvalTs = at;
    });
    return fireAt;
  }

  async function snoozeCancel() {
    await storage.mutate((d) => {
      if (d.reminders) d.reminders.snoozeFireAt = null;
    });
  }

  /** 「今天暂停」：到明天 00:00 为止都不提醒 */
  async function pauseToday(at = now()) {
    const until = nextDayStartTs(at);
    await storage.mutate((d) => {
      if (!d.settings) d.settings = {};
      d.settings.pausedUntil = until;
      if (!d.reminders) d.reminders = { lastFired: {}, missed: 0 };
      d.reminders.lastEvalTs = at;
    });
    return until;
  }

  async function resumeToday() {
    await storage.mutate((d) => {
      if (d.settings) d.settings.pausedUntil = null;
    });
  }

  return Object.freeze({
    tick,
    start,
    stop,
    snooze,
    snoozeCancel,
    pauseToday,
    resumeToday,
    state: () => lastResult,
  });
}
