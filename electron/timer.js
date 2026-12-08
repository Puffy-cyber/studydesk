/**
 * timer.js —— 计时器状态机（M3）
 *
 * 三条设计决定，全都是为了"数据准"：
 *
 * 1. **暂停即闭合一个 segment**。
 *    不另存一个 accumulatedMs 累加器。这样"暂停的时间天然不计入"、
 *    "跨天由 day.js 拆分"、"崩溃恢复只需要知道当前段何时开始"——三件事同时成立。
 *
 * 2. **时长永远由时间戳算，不用累加**。
 *    UI 每秒 tick 是 `now - startedAt`，不是 `elapsed += 1000`。
 *    setInterval 会漂移、窗口被遮住会被节流，累加式的误差能到分钟级。
 *
 * 3. **每 30 秒把 heartbeatTs 落盘**。
 *    崩溃后按最后一次心跳补记（宁可少记 30 秒，也不虚记几小时）。
 *    心跳写跳过备份（storage 的 backup:false），否则备份会被心跳刷穿。
 */
import { randomUUID } from 'node:crypto';

import { dailyTotals, checkinReached, streak } from '../src/data/aggregate.js';
import { nowKey } from '../src/data/day.js';

/** 短于 1 秒的段直接丢弃：误点两下不该在历史里留垃圾 */
export const MIN_SEGMENT_MS = 1000;

/** 日志上限，防止 logs 无限膨胀拖慢每次保存 */
const MAX_LOGS = 500;

export const DEFAULT_TIMER = Object.freeze({
  status: 'idle', // 'idle' | 'running' | 'paused'
  startedAt: null, // 当前这一段的开始时间（仅 running 时有值）
  sessionStartedAt: null, // 本次学习会话第一次开始的时间（暂停后保留，用于"本次累计"）
  heartbeatTs: null, // 最后一次心跳落盘的时间
  taskId: null,
  stepId: null, // 子步骤：挂在任务下面再细一层，段落下班时一起带走
});

/** 把文档里的 timer 补成完整结构（老文件没有这个字段） */
export function getTimerState(doc) {
  const raw = doc && typeof doc.timer === 'object' && doc.timer ? doc.timer : {};
  return { ...DEFAULT_TIMER, ...raw };
}

function pushLog(doc, entry) {
  if (!Array.isArray(doc.logs)) doc.logs = [];
  doc.logs.push(entry);
  if (doc.logs.length > MAX_LOGS) doc.logs.splice(0, doc.logs.length - MAX_LOGS);
}

/**
 * 把当前正在跑的段闭合掉（内部函数，必须在 storage.mutate 的草稿里调用）。
 * @returns {object|null} 闭合出来的 segment；太短或本来没在跑时返回 null
 */
function closeRunningSegment(doc, endTs, at) {
  const t = getTimerState(doc);
  if (t.status !== 'running' || !Number.isFinite(t.startedAt)) return null;

  const end = Math.max(endTs, t.startedAt);
  if (end - t.startedAt < MIN_SEGMENT_MS) return null;

  const segment = {
    id: randomUUID(),
    startTs: t.startedAt,
    endTs: end,
    note: '',
    taskId: t.taskId ?? null,
    stepId: t.stepId ?? null,
    source: 'timer',
    updatedAt: at,
    deletedAt: null,
    deviceId: doc.deviceId ?? null,
  };

  doc.segments.push(segment);
  return segment;
}

export function createTimer({ storage, now = Date.now, heartbeatMs = 30_000, log = console } = {}) {
  let chain = Promise.resolve();
  let ticker = null;
  const listeners = new Set();

  function enqueue(task) {
    const run = chain.then(task);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function emit() {
    const s = status();
    for (const fn of listeners) {
      try {
        fn(s);
      } catch (err) {
        log.error?.('[timer] 监听器出错:', err);
      }
    }
    return s;
  }

  /** 今日累计（秒）——由 segments 派生，不存 */
  function todaySeconds(doc = storage.get(), at = now()) {
    const totals = dailyTotals(doc.segments);
    return totals[nowKey(at)] ?? 0;
  }

  /** 当前这一段已经跑了多久（秒）；没在跑就是 0 */
  function runningSeconds(at = now()) {
    const t = getTimerState(storage.get());
    if (t.status !== 'running' || !Number.isFinite(t.startedAt)) return 0;
    return Math.max(0, Math.floor((at - t.startedAt) / 1000));
  }

  /** 本次会话（从第一次开始到现在，含已落库的段）已累计的秒数 */
  function sessionSeconds(at = now()) {
    const doc = storage.get();
    const t = getTimerState(doc);
    if (!Number.isFinite(t.sessionStartedAt)) return 0;

    const committed = doc.segments
      .filter((s) => s.source === 'timer' && s.deletedAt == null && s.startTs >= t.sessionStartedAt)
      .reduce((sum, s) => sum + (s.endTs - s.startTs), 0);

    const running = t.status === 'running' ? Math.max(0, at - t.startedAt) : 0;
    return Math.floor((committed + running) / 1000);
  }

  /** 给界面用的完整状态 */
  function status(at = now()) {
    const doc = storage.get();
    const t = getTimerState(doc);
    const key = nowKey(at);
    const totals = dailyTotals(doc.segments);
    const threshold = doc.settings?.checkinThresholdMin ?? 30;

    return {
      status: t.status,
      startedAt: t.startedAt,
      sessionStartedAt: t.sessionStartedAt,
      taskId: t.taskId,
      stepId: t.stepId,
      heartbeatTs: t.heartbeatTs,
      // 暂停起点：调度器用它判断"暂停多久了"，超过 10 分钟就恢复提醒
      pausedAt: t.status === 'paused' ? t.heartbeatTs : null,
      runningSeconds: runningSeconds(at),
      sessionSeconds: sessionSeconds(at),
      todaySeconds: totals[key] ?? 0,
      todayKey: key,
      checkedIn: checkinReached(totals, key, threshold),
      streak: streak(totals, {
        todayKey: key,
        thresholdMinutes: threshold,
        graceToday: doc.settings?.streakTodayGrace !== false,
      }),
      thresholdMinutes: threshold,
      serverNow: at,
    };
  }

  /**
   * 开始 / 继续。
   *
   * taskId / stepId 的三种写法（和 taskId 的既有约定保持一致）：
   *   不传      → 沿用上一次
   *   传 null   → 显式解除
   *   传合法值  → 换成它
   * 换任务时如果没指定步骤，步骤必须一起清掉——否则时长会记到上一个任务的步骤上。
   */
  function start({ taskId, stepId } = {}) {
    return enqueue(async () => {
      const t = getTimerState(storage.get());
      if (t.status === 'running') return status(); // 幂等：重复点不该重置开始时间

      const at = now();
      const nextTaskId = taskId === undefined ? (t.taskId ?? null) : taskId;
      const nextStepId =
        nextTaskId == null ? null : stepId === undefined ? (taskId === undefined ? (t.stepId ?? null) : null) : stepId;

      await storage.mutate((d) => {
        d.timer = {
          status: 'running',
          startedAt: at,
          // 暂停后继续不重置会话起点，界面上的"本次累计"才连续
          sessionStartedAt: t.sessionStartedAt ?? at,
          heartbeatTs: at,
          taskId: nextTaskId,
          stepId: nextStepId,
        };
      });

      return emit();
    });
  }

  /** 暂停：闭合当前段 */
  function pause() {
    return enqueue(async () => {
      const before = getTimerState(storage.get());
      if (before.status !== 'running') return status();

      const at = now();
      let dropped = false;

      await storage.mutate((d) => {
        const segment = closeRunningSegment(d, at, at);
        dropped = !segment;
        d.timer = {
          status: 'paused',
          startedAt: null,
          sessionStartedAt: before.sessionStartedAt ?? before.startedAt,
          heartbeatTs: at,
          taskId: before.taskId ?? null,
          stepId: before.stepId ?? null,
        };
        if (!segment) {
          pushLog(d, {
            id: randomUUID(),
            ts: at,
            type: 'timer-too-short',
            detail: { startedAt: before.startedAt, endTs: at },
          });
        }
      });

      if (dropped) log.warn?.('[timer] 不足 1 秒的段已丢弃');
      return emit();
    });
  }

  /** 结束本次会话：在跑就先闭合，然后把计时器清干净 */
  function stop() {
    return enqueue(async () => {
      const before = getTimerState(storage.get());
      if (before.status === 'idle' && before.sessionStartedAt == null) return status();

      const at = now();
      await storage.mutate((d) => {
        closeRunningSegment(d, at, at);
        d.timer = { ...DEFAULT_TIMER };
      });

      return emit();
    });
  }

  /**
   * 崩溃恢复：上一次退出时还在计时。
   * 用最后一次心跳当结束时间——心跳之前的都算学过，之后的（关机/休眠）不算。
   * 恢复成 paused 而不是 running：不能让用户第二天打开就发现"计时器还在跑"。
   */
  function recover() {
    return enqueue(async () => {
      const doc = storage.get();
      const t = getTimerState(doc);

      if (t.status === 'idle') return { recovered: false };
      if (t.status === 'paused') return { recovered: false, status: 'paused' };

      const at = now();
      const startedAt = Number.isFinite(t.startedAt) ? t.startedAt : null;
      if (startedAt == null) return { recovered: false };

      // 心跳缺失（很老的版本或刚点开始就崩）→ 不补记，避免虚记
      const heartbeat = Number.isFinite(t.heartbeatTs) ? t.heartbeatTs : startedAt;
      const endTs = Math.min(Math.max(heartbeat, startedAt), at);

      let recoveredMs = 0;
      await storage.mutate((d) => {
        const segment = closeRunningSegment(d, endTs, at);
        recoveredMs = segment ? segment.endTs - segment.startTs : 0;

        d.timer = segment
          ? {
              status: 'paused',
              startedAt: null,
              sessionStartedAt: t.sessionStartedAt ?? startedAt,
              heartbeatTs: endTs,
              taskId: t.taskId ?? null,
              stepId: t.stepId ?? null,
            }
          : { ...DEFAULT_TIMER };

        pushLog(d, {
          id: randomUUID(),
          ts: at,
          type: 'crash-recovery',
          detail: { startedAt, endTs, recoveredMs, skipped: !segment },
        });
      });

      log.warn?.(`[timer] 检测到上次异常退出，已补记 ${Math.round(recoveredMs / 1000)} 秒`);

      const s = emit();
      return { recovered: recoveredMs > 0, recoveredMs, status: s.status };
    });
  }

  /** 心跳：只更新 heartbeatTs，跳过备份 */
  function heartbeatOnce() {
    return enqueue(async () => {
      const t = getTimerState(storage.get());
      if (t.status !== 'running') return false;

      const at = now();
      await storage.mutate(
        (d) => {
          d.timer = { ...getTimerState(d), heartbeatTs: at };
        },
        { backup: false },
      );
      return true;
    }).catch((err) => {
      // 心跳失败不该弹窗打扰用户，但要留日志
      log.error?.('[timer] 心跳写入失败:', err);
      return false;
    });
  }

  /** 启动心跳。必须在 storage.init() 之后调用 */
  function startHeartbeat() {
    if (ticker) return;
    ticker = setInterval(() => {
      heartbeatOnce();
    }, heartbeatMs);
    // 别让心跳把进程钉死（Node 环境下 unref；Electron 主进程同样适用）
    ticker.unref?.();
  }

  function dispose() {
    if (ticker) clearInterval(ticker);
    ticker = null;
    listeners.clear();
  }

  /** 注册变更回调，返回取消函数 */
  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return Object.freeze({
    status,
    start,
    pause,
    stop,
    recover,
    todaySeconds,
    runningSeconds,
    sessionSeconds,
    heartbeatOnce,
    startHeartbeat,
    dispose,
    onChange,
    isRunning: () => getTimerState(storage.get()).status === 'running',
  });
}
