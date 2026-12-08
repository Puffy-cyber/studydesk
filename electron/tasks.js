/**
 * tasks.js —— 任务模块（M6）
 *
 * 三级结构：清单（list）→ 任务（task）→ 子步骤（step）。
 *
 * 五个设计决定：
 *
 * 1. **两张表 + 内嵌步骤**。清单和任务各自是数组，步骤直接挂在任务上。
 *    步骤会被单独计时（段上带 stepId），但它不被单独指派、也不单独排序，
 *    做成独立表只会让每次渲染多一次 join。
 *
 * 2. **重复任务完成时生成"下一条"，不把原任务改回未完成**。
 *    原任务留着当完成记录，实际耗时也按条归集；否则每次重复都会抹掉上一次的证据。
 *
 * 3. **拖拽后整组重排 order（1000 间隔）**。几十条的任务量，重排比
 *    "间隔耗尽再补一次重排"少一个分支，也少一类边界 bug。
 *
 * 4. **归档只写 archivedAt，不删**。自动归档在启动时算一次，不在读的时候顺手写——
 *    "读接口偷偷改数据"是排查噩梦。
 *
 * 5. **入参一律当不可信**：字段逐个校验后重建对象，不透传前端传来的结构。
 *
 * 任务和计时的接口只有两条：segment.taskId 与 segment.stepId。计时器启动时带上它们，
 * 暂停闭合出来的段就自动带上了，实际耗时由 aggregate.taskTotals / stepTotals 派生——
 * 步骤时长不单独存一份，否则删段、改段时两边一定会对不上。
 */
import { randomUUID } from 'node:crypto';

import { stepTotals, taskTotals } from '../src/data/aggregate.js';
import { addDays, addMonths, dateKey, diffDays, weekdayISO } from '../src/data/day.js';

export const MAX_TITLE_LEN = 120;
export const MAX_NOTE_LEN = 1000;
export const MAX_STEP_LEN = 120;
export const MAX_STEPS = 30;
export const MAX_LIST_NAME_LEN = 60;
export const MAX_ESTIMATE_MIN = 1440; // 一天；超过基本是把分钟填成了秒
export const ORDER_GAP = 1000;
/** 全部完成超过这么多天的清单自动归档 */
export const ARCHIVE_AFTER_DAYS = 30;

export const PRIORITIES = Object.freeze(['low', 'mid', 'high']);
export const REPEATS = Object.freeze(['none', 'daily', 'weekdays', 'weekly', 'monthly', 'everyN']);
/** 隔 N 天的 N：2..30。太长的间隔用「每月」更直观 */
export const REPEAT_EVERY_MIN = 2;
export const REPEAT_EVERY_MAX = 30;
export const TASK_STATUS = Object.freeze(['todo', 'done']);

export class TaskError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TaskError';
    this.code = code;
  }
}

const fail = (message, code = 'invalid-input') => {
  throw new TaskError(code, message);
};

/* ------------------------------------------------------------------ *
 * 1. 入参规范化（全部重建，不透传）
 * ------------------------------------------------------------------ */

function toText(value, field, max, { required = false, fallback = '' } = {}) {
  if (value == null) {
    if (required) fail(`${field}不能为空`);
    return fallback;
  }
  if (typeof value !== 'string') fail(`${field}必须是文本`);
  const text = value.trim();
  if (required && !text) fail(`${field}不能为空`);
  if (text.length > max) fail(`${field}最多 ${max} 个字`);
  return text;
}

function toEstimate(value) {
  if (value == null || value === '') return 0;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0) fail('预估分钟必须是不小于 0 的数字');
  if (n > MAX_ESTIMATE_MIN) fail(`预估分钟最多 ${MAX_ESTIMATE_MIN}（一天）`);
  return n;
}

/** 截止日期只认 'YYYY-MM-DD'，并且必须是真实存在的日子（2026-02-30 不行） */
function toDueDate(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('截止日期必须是 YYYY-MM-DD');
  const [y, m, d] = value.split('-').map(Number);
  const probe = new Date(y, m - 1, d, 12, 0, 0, 0);
  if (probe.getFullYear() !== y || probe.getMonth() !== m - 1 || probe.getDate() !== d) {
    fail('截止日期不是真实存在的日子');
  }
  return value;
}

function toPriority(value) {
  if (value == null || value === '') return 'mid';
  if (!PRIORITIES.includes(value)) fail('优先级只能是 high / mid / low');
  return value;
}

function toRepeat(value) {
  if (value == null || value === '') return 'none';
  if (!REPEATS.includes(value)) fail(`重复规则只能是 ${REPEATS.join(' / ')}`);
  return value;
}

/** 只有 everyN 用到；其它规则一律存 0，避免一条没人用的字段到处漂 */
function toRepeatEvery(value, repeat) {
  if (repeat !== 'everyN') return 0;
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n < REPEAT_EVERY_MIN || n > REPEAT_EVERY_MAX) {
    fail(`「隔 N 天」的 N 要在 ${REPEAT_EVERY_MIN}–${REPEAT_EVERY_MAX} 之间`);
  }
  return n;
}

function toSteps(value, at) {
  if (value == null) return [];
  if (!Array.isArray(value)) fail('子步骤必须是数组');
  if (value.length > MAX_STEPS) fail(`子步骤最多 ${MAX_STEPS} 条`);

  const out = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('子步骤格式不对');
    const done = raw.done === true;
    out.push({
      // id 由前端带回来就沿用（否则每次保存都会换 id，界面上的展开状态会跳）
      id: typeof raw.id === 'string' && raw.id && raw.id.length <= 64 ? raw.id : randomUUID(),
      text: toText(raw.text, '子步骤', MAX_STEP_LEN, { required: true }),
      done,
      doneAt: done ? (Number.isFinite(raw.doneAt) ? Math.round(raw.doneAt) : at) : null,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 2. 重复日期（纯函数，单测直接打这里）
 * ------------------------------------------------------------------ */

function nextWeekday(key) {
  let cursor = addDays(key, 1);
  let guard = 0;
  while (weekdayISO(cursor) > 5 && guard < 10) {
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  return cursor;
}

/**
 * 下一次的截止日期。
 *
 * 规则：从"上一个日期"和"今天"里靠后的那个往后走一步，
 * 保证结果**晚于今天**——隔了五天再点完成，不该生成一条已经过期、
 * 或者今天就又得交一次的任务。
 *
 * 五种重复都直接算，不做"逐天往后试"的循环：
 * 一条 2023 年的每日任务拖到 2026 年完成，逐天试要循环一千多次。
 *
 * @param {number} [every] repeat='everyN' 时的间隔天数（2..30）
 */
export function nextRepeatDate(fromKey, repeat, todayKey = fromKey, every = 2) {
  if (!REPEATS.includes(repeat) || repeat === 'none') return null;

  if (repeat === 'daily') {
    return addDays(fromKey > todayKey ? fromKey : todayKey, 1);
  }

  if (repeat === 'weekly' || repeat === 'everyN') {
    const step = repeat === 'weekly'
      ? 7
      : Math.min(REPEAT_EVERY_MAX, Math.max(REPEAT_EVERY_MIN, Math.trunc(Number(every)) || REPEAT_EVERY_MIN));
    const gap = diffDays(fromKey, todayKey);
    const periods = gap >= 0 ? Math.floor(gap / step) + 1 : 1;
    return addDays(fromKey, periods * step);
  }

  if (repeat === 'monthly') {
    // 始终从原始日期按整月数往后跳，保留「每月 31 号」这种语义；
    // 如果先跳一个月再从钳过的月末继续跳，31 → 28 → 28 就丢了原来的日子。
    let months = 1;
    let cursor = addMonths(fromKey, months);
    while (cursor <= todayKey && months < 2400) {
      months += 1;
      cursor = addMonths(fromKey, months);
    }
    return cursor;
  }

  // 工作日：从较晚的那天开始，跳过周末
  return nextWeekday(fromKey > todayKey ? fromKey : todayKey);
}

/* ------------------------------------------------------------------ *
 * 3. store
 * ------------------------------------------------------------------ */

function byOrder(a, b) {
  return (a.order ?? 0) - (b.order ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0);
}

function maxOrder(rows) {
  return rows.reduce((max, row) => Math.max(max, Number.isFinite(row.order) ? row.order : 0), 0);
}

export function createTaskStore({ storage, now = Date.now } = {}) {
  function requireStorage() {
    if (!storage) throw new TaskError('no-storage', '数据层不可用');
    return storage;
  }

  function liveLists(doc) {
    return (doc.lists ?? []).filter((l) => l && l.deletedAt == null);
  }

  function liveTasks(doc) {
    return (doc.tasks ?? []).filter((t) => t && t.deletedAt == null);
  }

  /**
   * 界面上要的全部东西一次给全：清单、任务、每个任务的实际投入秒数。
   * 一次 IPC 换一次完整快照，比"列表一个通道、计数另一个通道"少一半竞态。
   */
  function board({ includeArchived = false } = {}) {
    const doc = requireStorage().get();
    const lists = liveLists(doc)
      .filter((l) => includeArchived || l.archivedAt == null)
      .slice()
      .sort(byOrder);

    const visible = new Set(lists.map((l) => l.id));
    const tasks = liveTasks(doc)
      .filter((t) => visible.has(t.listId))
      .slice()
      .sort(byOrder);

    return {
      lists,
      tasks,
      totals: taskTotals(doc.segments ?? []),
      // 子步骤时长同样是派生的：界面上直接读，不需要再算一遍
      stepTotals: stepTotals(doc.segments ?? []),
      archivedLists: liveLists(doc).filter((l) => l.archivedAt != null).length,
      serverNow: now(),
    };
  }

  /* ---------------- 清单 ---------------- */

  async function createList({ name = '' } = {}) {
    const at = now();
    const doc = requireStorage().get();
    const typed = toText(name, '清单名称', MAX_LIST_NAME_LEN);

    const list = {
      id: randomUUID(),
      // 一次性自动命名：不填就给个默认名，用户改过之后不再覆盖
      name: typed || `任务清单 #${liveLists(doc).length + 1} · ${dateKey(at).slice(5)}`,
      autoNamed: typed === '',
      order: maxOrder(doc.lists ?? []) + ORDER_GAP,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      deletedAt: null,
      deviceId: doc.deviceId ?? null,
    };

    await storage.mutate((draft) => {
      if (!Array.isArray(draft.lists)) draft.lists = [];
      draft.lists.push(list);
    });

    return { list, ...board() };
  }

  async function updateList({ id, name, archived } = {}) {
    const listId = String(id || '');
    if (!listId) fail('缺少清单 id');
    const at = now();
    let patched = null;

    await storage.mutate((doc) => {
      const target = (doc.lists ?? []).find((l) => l && l.id === listId && l.deletedAt == null);
      if (!target) fail('这个清单不存在或已被删除', 'not-found');

      if (name !== undefined) {
        target.name = toText(name, '清单名称', MAX_LIST_NAME_LEN, { required: true });
        target.autoNamed = false; // 手动改过名：以后不再自动覆盖
      }
      if (archived !== undefined) {
        target.archivedAt = archived ? at : null;
      }
      target.updatedAt = at;
      patched = { ...target };
    });

    return { list: patched, ...board() };
  }

  /* ---------------- 任务 ---------------- */

  async function createTask(payload = {}) {
    const at = now();
    const doc = requireStorage().get();
    const listId = String(payload.listId || '');

    const list = liveLists(doc).find((l) => l.id === listId);
    if (!list) fail('清单不存在或已被删除', 'not-found');
    if (list.archivedAt != null) fail('这个清单已归档，先恢复再添加任务');

    const task = {
      id: randomUUID(),
      listId,
      title: toText(payload.title, '任务标题', MAX_TITLE_LEN, { required: true }),
      note: toText(payload.note, '备注', MAX_NOTE_LEN),
      estimateMin: toEstimate(payload.estimateMin),
      dueDate: toDueDate(payload.dueDate),
      priority: toPriority(payload.priority),
      repeat: toRepeat(payload.repeat),
      repeatEvery: toRepeatEvery(payload.repeatEvery ?? REPEAT_EVERY_MIN, toRepeat(payload.repeat)),
      steps: toSteps(payload.steps, at),
      order: maxOrder((doc.tasks ?? []).filter((t) => t && t.listId === listId && t.deletedAt == null)) + ORDER_GAP,
      status: 'todo',
      createdAt: at,
      updatedAt: at,
      doneAt: null,
      deletedAt: null,
      recurredFrom: null,
      recurredTo: null,
      deviceId: doc.deviceId ?? null,
    };

    await storage.mutate((draft) => {
      if (!Array.isArray(draft.tasks)) draft.tasks = [];
      draft.tasks.push(task);
    });

    return { task, ...board() };
  }

  /** 只改传进来的字段；没传的不动（前端只提交改过的输入框） */
  async function updateTask(payload = {}) {
    const id = String(payload.id || '');
    if (!id) fail('缺少任务 id');
    const at = now();
    let patched = null;

    await storage.mutate((doc) => {
      const target = (doc.tasks ?? []).find((t) => t && t.id === id && t.deletedAt == null);
      if (!target) fail('这个任务不存在或已被删除', 'not-found');

      if (payload.title !== undefined) {
        target.title = toText(payload.title, '任务标题', MAX_TITLE_LEN, { required: true });
      }
      if (payload.note !== undefined) target.note = toText(payload.note, '备注', MAX_NOTE_LEN);
      if (payload.estimateMin !== undefined) target.estimateMin = toEstimate(payload.estimateMin);
      if (payload.dueDate !== undefined) target.dueDate = toDueDate(payload.dueDate);
      if (payload.priority !== undefined) target.priority = toPriority(payload.priority);
      if (payload.repeat !== undefined) target.repeat = toRepeat(payload.repeat);
      if (payload.repeat !== undefined || payload.repeatEvery !== undefined) {
        const raw = payload.repeatEvery !== undefined
          ? payload.repeatEvery
          : (target.repeatEvery || REPEAT_EVERY_MIN);
        target.repeatEvery = toRepeatEvery(raw, target.repeat);
      }
      if (payload.steps !== undefined) target.steps = toSteps(payload.steps, at);

      target.updatedAt = at;
      patched = { ...target };
    });

    return { task: patched, ...board() };
  }

  /** 软删除：留墓碑，M9 同步靠它传播删除 */
  async function removeTask({ id } = {}) {
    const taskId = String(id || '');
    if (!taskId) fail('缺少任务 id');
    const at = now();
    let removed = null;

    await storage.mutate((doc) => {
      const target = (doc.tasks ?? []).find((t) => t && t.id === taskId && t.deletedAt == null);
      if (!target) fail('这个任务不存在或已被删除', 'not-found');

      target.deletedAt = at;
      target.updatedAt = at;
      removed = { ...target };

      // 计时器正挂着这个任务：运行中不动（否则正在跑的那一段会被贴错任务），
      // 停下来的时候再清，避免下一条记录挂到一个已经删掉的任务上
      const timer = doc.timer;
      if (timer && timer.taskId === taskId && timer.status !== 'running') {
        doc.timer = { ...timer, taskId: null };
      }
    });

    return { task: removed, ...board() };
  }

  /** 在草稿里造出重复任务的下一条（不走校验，字段全部来自已经合法的原任务） */
  function buildNextOccurrence(doc, source, at) {
    const todayKey = dateKey(at);
    const base = source.dueDate ?? todayKey;

    return {
      id: randomUUID(),
      listId: source.listId,
      title: source.title,
      note: source.note,
      estimateMin: source.estimateMin,
      dueDate: nextRepeatDate(base, source.repeat, todayKey, source.repeatEvery || REPEAT_EVERY_MIN),
      priority: source.priority,
      repeat: source.repeat,
      repeatEvery: source.repeatEvery || 0,
      // 步骤保留文本、清掉勾：新的一次要从头做
      steps: (source.steps ?? []).map((s) => ({
        id: randomUUID(),
        text: s.text,
        done: false,
        doneAt: null,
      })),
      order: maxOrder((doc.tasks ?? []).filter((t) => t && t.listId === source.listId && t.deletedAt == null)) + ORDER_GAP,
      status: 'todo',
      createdAt: at,
      updatedAt: at,
      doneAt: null,
      deletedAt: null,
      recurredFrom: source.id,
      recurredTo: null,
      deviceId: doc.deviceId ?? null,
    };
  }

  /**
   * 勾完成 / 取消完成。
   * 重复任务在这里生成下一条——不是"把原任务改回未完成"，
   * 否则上一次的完成时间和投入时长都会被抹掉。
   */
  async function complete({ id, done = true } = {}) {
    const taskId = String(id || '');
    if (!taskId) fail('缺少任务 id');
    const at = now();
    let finished = null;
    let nextTask = null;

    await storage.mutate((doc) => {
      const target = (doc.tasks ?? []).find((t) => t && t.id === taskId && t.deletedAt == null);
      if (!target) fail('这个任务不存在或已被删除', 'not-found');

      if (!done) {
        if (target.status !== 'done') return;
        target.status = 'todo';
        target.doneAt = null;
        target.updatedAt = at;
        finished = { ...target };
        return;
      }

      if (target.status === 'done') return; // 幂等：重复点不该生成两条下一条
      target.status = 'done';
      target.doneAt = at;
      target.updatedAt = at;

      if (target.repeat && target.repeat !== 'none') {
        nextTask = buildNextOccurrence(doc, target, at);
        if (!Array.isArray(doc.tasks)) doc.tasks = [];
        doc.tasks.push(nextTask);
        target.recurredTo = nextTask.id;
      }

      // 快照放在最后：recurredTo 也要带回界面，否则前端不知道下一条已经生成了
      finished = { ...target };
    });

    return { task: finished, nextTask, ...board() };
  }

  /**
   * 拖拽排序：把 id 插到 beforeId 前面；beforeId 为空表示放到最后。
   * 整组重排（1000、2000、3000…），比"两数取中间"少一类间隔耗尽的分支。
   */
  async function move({ id, beforeId = null } = {}) {
    const taskId = String(id || '');
    if (!taskId) fail('缺少任务 id');
    const at = now();
    const result = { moved: false, listId: null };

    await storage.mutate((doc) => {
      const target = (doc.tasks ?? []).find((t) => t && t.id === taskId && t.deletedAt == null);
      if (!target) fail('这个任务不存在或已被删除', 'not-found');

      const siblings = liveTasks(doc)
        .filter((t) => t.listId === target.listId && t.id !== taskId)
        .sort(byOrder);

      let index = siblings.length;
      if (beforeId) {
        const found = siblings.findIndex((t) => t.id === beforeId);
        if (found >= 0) index = found;
      }
      siblings.splice(index, 0, target);

      siblings.forEach((row, i) => {
        const order = (i + 1) * ORDER_GAP;
        if (row.order !== order) {
          row.order = order;
          row.updatedAt = at; // order 也是要同步的字段，改了就得推进时间戳
        }
      });

      result.moved = true;
      result.listId = target.listId;
    });

    return { ...result, ...board() };
  }

  /**
   * 自动归档：清单里的任务全部完成、且最后一条完成于 ARCHIVE_AFTER_DAYS 天前。
   * 由 main.js 在启动时调用一次。返回归档了几个，0 就是没动过磁盘。
   */
  async function autoArchiveLists({ days = ARCHIVE_AFTER_DAYS } = {}) {
    const at = now();
    const cutoff = at - days * 86_400_000;
    const doc = requireStorage().get();

    const candidates = [];
    for (const list of liveLists(doc)) {
      if (list.archivedAt != null) continue;
      const rows = liveTasks(doc).filter((t) => t.listId === list.id);
      if (rows.length === 0) continue;
      if (rows.some((t) => t.status !== 'done')) continue;
      const lastDone = rows.reduce((max, t) => Math.max(max, Number.isFinite(t.doneAt) ? t.doneAt : 0), 0);
      if (lastDone > 0 && lastDone < cutoff) candidates.push(list.id);
    }

    if (candidates.length === 0) return { archived: 0, lists: [] };

    const set = new Set(candidates);
    await storage.mutate((draft) => {
      for (const list of draft.lists ?? []) {
        if (!set.has(list.id)) continue;
        list.archivedAt = at;
        list.autoArchived = true;
        list.updatedAt = at;
      }
    });

    return { archived: candidates.length, archivedIds: candidates, ...board() };
  }

  return { board, createList, updateList, createTask, updateTask, removeTask, complete, move, autoArchiveLists };
}
