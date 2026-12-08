/**
 * ipc.js —— IPC 通道定义与注册
 *
 * 规则：
 *  1. 通道名集中在这里，两个 preload 都从这里取，禁止在别处写字面量。
 *  2. 每个 handler 先校验来源（isTrustedSender），再校验入参，最后才干活。
 *  3. 只暴露"渲染进程真的需要"的能力；宁可加一次，不要多给一个。
 *
 * 这里有两组通道，对应两个窗口：
 *  - 主窗口（preload.cjs）：应用信息、计时器、设置、提醒操作
 *  - 遮罩窗口（mask-preload.cjs）：只读一次提醒内容 + 回应一个动作
 */
import { app, dialog, ipcMain, nativeImage } from 'electron';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { dateKey } from '../src/data/day.js';
import { normalizeTheme, themeBackground } from '../src/data/themes.js';
import { appearanceBackground, sanitizeAppearance } from '../src/data/appearance.js';
import { senderPage } from './security.js';
import { saveSettings } from './settings.js';
import {
  MAX_FILE_BYTES,
  TransferError,
  checkPassword,
  mergeDocuments,
  openArchive,
  replaceDocument,
  sealDocument,
} from './transfer.js';

export const CHANNELS = Object.freeze({
  PING: 'app:ping',
  INFO: 'app:info',
  TIMER_STATUS: 'timer:status',
  TIMER_START: 'timer:start',
  TIMER_PAUSE: 'timer:pause',
  TIMER_STOP: 'timer:stop',
  TIMER_CHANGED: 'timer:changed',
  SETTINGS_GET: 'settings:get',
  SETTINGS_SAVE: 'settings:save',
  THEME_SET: 'theme:set',
  THEME_CHANGED: 'theme:changed',
  APPEARANCE_GET: 'appearance:get',
  APPEARANCE_SET: 'appearance:set',
  APPEARANCE_CHANGED: 'appearance:changed',
  WALLPAPER_PICK: 'wallpaper:pick',
  REMINDER_SNOOZE: 'reminder:snooze',
  REMINDER_PAUSE: 'reminder:pause',
  REMINDER_RESUME: 'reminder:resume',
  SEGMENT_LIST: 'segment:list',
  SEGMENT_ADD: 'segment:add',
  SEGMENT_UPDATE: 'segment:update',
  SEGMENT_DELETE: 'segment:delete',
  TASK_BOARD: 'task:board',
  TASK_LIST_CREATE: 'task:list-create',
  TASK_LIST_UPDATE: 'task:list-update',
  TASK_CREATE: 'task:create',
  TASK_UPDATE: 'task:update',
  TASK_DELETE: 'task:delete',
  TASK_COMPLETE: 'task:complete',
  TASK_MOVE: 'task:move',
  DATA_EXPORT: 'data:export',
  DATA_IMPORT: 'data:import',
});

export const MASK_CHANNELS = Object.freeze({
  MASK_READY: 'mask:ready',
  MASK_RESPOND: 'mask:respond',
});

/**
 * 统一包一层：校验来源页面 + 捕获异常，避免把堆栈原样回传给渲染进程。
 *
 * @param {string} channel
 * @param {Function} handler
 * @param {'main'|'mask'} page  只允许哪个页面调这条通道
 */
function handle(channel, handler, page = 'main') {
  ipcMain.handle(channel, async (event, ...args) => {
    const from = senderPage(event);
    if (from !== page) {
      // 遮罩页调计时器、或外部页面调任何东西，都在这里被挡住
      return { ok: false, error: from ? 'forbidden-page' : 'untrusted-sender' };
    }
    try {
      return { ok: true, data: await handler(...args) };
    } catch (err) {
      // 只回一句人能看懂的话，细节留在主进程日志里
      console.error(`[ipc] ${channel} failed:`, err);
      // 少数错误是"用户需要知道原因"的（密码不对、文件版本太新），它们自带 expose 标记
      if (err && err.expose === true && typeof err.code === 'string') {
        return { ok: false, error: err.code };
      }
      return { ok: false, error: 'internal-error' };
    }
  });
}

/**
 * 只取 taskId，且区分三种情况：
 *   没传 → undefined（沿用上一次关联的任务）
 *   传 null / 空串 → null（显式解除关联）
 *   传合法 id → 原样
 */
function pickTaskId(payload) {
  if (!payload || typeof payload !== 'object') return undefined;
  if (!('taskId' in payload)) return undefined;
  const { taskId } = payload;
  if (taskId === null || taskId === '') return null;
  if (typeof taskId !== 'string' || taskId.length > 64) return undefined;
  return taskId;
}

/** 和 pickTaskId 同一套约定：不传 / null / 合法 id */
function pickStepId(payload) {
  if (!payload || typeof payload !== 'object') return undefined;
  if (!('stepId' in payload)) return undefined;
  const { stepId } = payload;
  if (stepId === null || stepId === '') return null;
  if (typeof stepId !== 'string' || stepId.length > 64) return undefined;
  return stepId;
}

function pickMinutes(payload) {
  const n = Math.trunc(Number(payload));
  if (!Number.isFinite(n)) return null;
  return Math.min(120, Math.max(1, n));
}

const MASK_ACTIONS = new Set(['study', 'snooze', 'dismiss']);

/** 只接受两个数字，其余字段一律丢弃 */
function readRange(range) {
  if (!range || typeof range !== 'object') return {};
  return {
    fromTs: Number.isFinite(range.fromTs) ? Math.round(range.fromTs) : null,
    toTs: Number.isFinite(range.toTs) ? Math.round(range.toTs) : null,
  };
}

/**
 * @param {object} deps
 * @param {() => object} deps.getRuntimeInfo
 * @param {object} [deps.timer]
 * @param {object} [deps.storage]
 * @param {object} [deps.segments]
 * @param {object} [deps.tasks]   M6 任务模块
 * @param {object} [deps.scheduler]
 * @param {object} [deps.mask]   { isOpen(), payload(), close(), handleResponse(action) }
 * @param {() => (object|null)} [deps.getWindow]  主窗口，给文件对话框当父窗口用
 * @param {(channel: string, payload: unknown) => void} [deps.broadcast]
 */
export function registerIpcHandlers({
  getRuntimeInfo,
  timer = null,
  storage = null,
  scheduler = null,
  mask = null,
  segments = null,
  tasks = null,
  getWindow = () => null,
  broadcast = () => {},
}) {
  handle(CHANNELS.PING, () => ({ ts: Date.now() }));

  handle(CHANNELS.INFO, () => ({
    ...getRuntimeInfo(),
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
    appVersion: app.getVersion(),
  }));

  function requireTimer() {
    if (!timer) throw new Error('数据层不可用，计时器已禁用');
    return timer;
  }

  function requireStorage() {
    if (!storage) throw new Error('数据层不可用');
    return storage;
  }

  /** 记录改了 → 今日时长、streak 都变了，得让计时页跟着刷 */
  function broadcastChanged() {
    if (timer) broadcast(CHANNELS.TIMER_CHANGED, timer.status());
  }

  /* ---------------- 计时器 ---------------- */

  handle(CHANNELS.TIMER_STATUS, () => requireTimer().status());
  handle(CHANNELS.TIMER_START, (payload) =>
    requireTimer().start({ taskId: pickTaskId(payload), stepId: pickStepId(payload) }),
  );
  handle(CHANNELS.TIMER_PAUSE, () => requireTimer().pause());
  handle(CHANNELS.TIMER_STOP, () => requireTimer().stop());

  // 主进程主动推状态：遮罩、托盘都靠这条
  timer?.onChange((status) => broadcast(CHANNELS.TIMER_CHANGED, status));

  /* ---------------- 设置 ---------------- */

  handle(CHANNELS.SETTINGS_GET, () => requireStorage().get().settings);

  handle(CHANNELS.SETTINGS_SAVE, async (payload) => {
    const result = await saveSettings({ storage: requireStorage(), payload });
    if (result.ok) {
      // 时段可能变了：立刻重算一次，新窗口会走"只登记不弹"的分支
      await scheduler?.tick();
      broadcast(CHANNELS.TIMER_CHANGED, requireTimer().status());
    }
    return result;
  });

  /**
   * 换主题：只改显示偏好，所以单独一条通道，不用走整张设置表单
   * （否则界面上没保存的时段改动会被顺手一起提交）。
   * 三件事必须一起做：落盘、改窗口底色、告诉其他窗口——少一件就会出现
   * "设置里是浅色、窗口边框还是黑的"。
   */
  handle(CHANNELS.THEME_SET, async (key) => {
    const theme = normalizeTheme(key);
    await requireStorage().mutate((d) => {
      d.settings = { ...d.settings, theme };
    });

    const win = getWindow?.();
    if (win && !win.isDestroyed()) win.setBackgroundColor(currentWindowBackground());
    broadcast?.(CHANNELS.THEME_CHANGED, theme);

    return { theme };
  });

  /* ---------------- 外观（自定义颜色 / 背景图 / 玻璃质感） ---------------- */

  /** 窗口底色要跟着自定义背景色走，否则拉伸窗口时边上会露出一条主题原色 */
  function currentWindowBackground() {
    const settings = requireStorage().get().settings || {};
    return appearanceBackground(settings.appearance, themeBackground(normalizeTheme(settings.theme)));
  }

  handle(CHANNELS.APPEARANCE_GET, () => sanitizeAppearance(requireStorage().get().settings?.appearance));

  handle(CHANNELS.APPEARANCE_SET, async (payload) => {
    const next = sanitizeAppearance(payload);
    await requireStorage().mutate((d) => {
      d.settings = { ...d.settings, appearance: next };
    });
    const win = getWindow?.();
    if (win && !win.isDestroyed()) win.setBackgroundColor(currentWindowBackground());
    broadcast?.(CHANNELS.APPEARANCE_CHANGED, next);
    return next;
  });

  /**
   * 选图这一段放在主进程：文件对话框要有父窗口，图片要压到 1600px / JPEG，
   * 最后以 data: URL 回给页面（CSP 里 data: 是放行的，file:// 反而会被挡）。
   */
  handle(CHANNELS.WALLPAPER_PICK, async () => {
    const options = {
      title: '选择背景图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }],
    };
    const win = getWindow?.();
    const picked = win && !win.isDestroyed()
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { canceled: true };

    let image = nativeImage.createFromPath(picked.filePaths[0]);
    if (image.isEmpty()) return { canceled: false, error: 'unreadable-image' };

    const size = image.getSize();
    const scale = Math.min(1, 1600 / Math.max(1, size.width, size.height));
    if (scale < 1) image = image.resize({ width: Math.max(1, Math.round(size.width * scale)) });

    const jpeg = image.toJPEG(80);
    if (jpeg.length > 3_000_000) return { canceled: false, error: 'image-too-large' };
    return { canceled: false, dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}` };
  });

  /* ---------------- 提醒的即时操作 ---------------- */

  handle(CHANNELS.REMINDER_SNOOZE, async (minutes) => {
    if (!scheduler) throw new Error('提醒未启用');
    const fallback = requireStorage().get().settings?.snoozeMinutes ?? 5;
    const fireAt = await scheduler.snooze(pickMinutes(minutes) ?? fallback);
    return { snoozeFireAt: fireAt };
  });

  handle(CHANNELS.REMINDER_PAUSE, async () => {
    if (!scheduler) throw new Error('提醒未启用');
    return { pausedUntil: await scheduler.pauseToday() };
  });

  handle(CHANNELS.REMINDER_RESUME, async () => {
    if (!scheduler) throw new Error('提醒未启用');
    await scheduler.resumeToday();
    return { pausedUntil: null };
  });

  /* ---------------- 学习记录（历史编辑） ---------------- */

  function requireSegments() {
    if (!segments) throw new Error('数据层不可用');
    return segments;
  }

  handle(CHANNELS.SEGMENT_LIST, (range) => requireSegments().list(readRange(range)));

  handle(CHANNELS.SEGMENT_ADD, async (payload) => {
    const result = await requireSegments().add(payload);
    broadcastChanged();
    return result;
  });

  handle(CHANNELS.SEGMENT_UPDATE, async (payload) => {
    const result = await requireSegments().update(payload);
    broadcastChanged();
    return result;
  });

  handle(CHANNELS.SEGMENT_DELETE, async (payload) => {
    const result = await requireSegments().remove(payload);
    broadcastChanged();
    return result;
  });

  /* ---------------- 任务（M6） ---------------- */

  function requireTasks() {
    if (!tasks) throw new Error('数据层不可用');
    return tasks;
  }

  handle(CHANNELS.TASK_BOARD, (options) =>
    requireTasks().board({ includeArchived: Boolean(options && options.includeArchived) }),
  );

  handle(CHANNELS.TASK_LIST_CREATE, (payload) => requireTasks().createList(payload || {}));
  handle(CHANNELS.TASK_LIST_UPDATE, (payload) => requireTasks().updateList(payload || {}));

  handle(CHANNELS.TASK_CREATE, (payload) => requireTasks().createTask(payload || {}));

  handle(CHANNELS.TASK_UPDATE, (payload) => requireTasks().updateTask(payload || {}));

  handle(CHANNELS.TASK_DELETE, (payload) => requireTasks().removeTask(payload || {}));

  handle(CHANNELS.TASK_COMPLETE, async (payload) => {
    const result = await requireTasks().complete({ id: payload && payload.id, done: payload ? payload.done !== false : true });
    // 完成/取消完成会改"任务投入"的展示，但不改学习记录本身；顺手推一次计时状态，页面上的数字不会停在旧值
    broadcastChanged();
    return result;
  });

  handle(CHANNELS.TASK_MOVE, (payload) => requireTasks().move(payload || {}));

  /* ---------------- 数据出门（M7：加密导出 / 合并导入） ---------------- */

  const ARCHIVE_FILTERS = [{ name: 'StudyDesk 导出文件', extensions: ['studydesk'] }];

  /** 密码只在这一层存在，不落盘、不进日志、不进返回值 */
  function readPassword(payload) {
    const value = payload && typeof payload === 'object' ? payload.password : null;
    checkPassword(value);
    return value;
  }

  function parentWindow() {
    const win = getWindow();
    return win && !win.isDestroyed() ? win : null;
  }

  async function showSave(options) {
    const win = parentWindow();
    return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options);
  }

  async function showOpen(options) {
    const win = parentWindow();
    return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
  }

  /**
   * 覆盖导入前把现有数据存一份到 backups/pre-import-<时间>.json。
   * 这一步不能省：覆盖是唯一能让"昨天的记录"彻底消失的操作，
   * 必须留一个不依赖用户手速的后悔药。
   */
  async function backupBeforeImport(snapshot, at) {
    const dir = requireStorage().paths.backups;
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, `pre-import-${new Date(at).toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`);
    await fsp.writeFile(file, JSON.stringify(snapshot, null, 2), 'utf8');
    return file;
  }

  handle(CHANNELS.DATA_EXPORT, async (payload) => {
    const password = readPassword(payload);
    const s = requireStorage();
    const at = Date.now();
    const doc = s.snapshot();

    const picked = await showSave({
      title: '导出加密数据',
      defaultPath: path.join(s.paths.exports, `studydesk-${dateKey(at)}.studydesk`),
      filters: ARCHIVE_FILTERS,
    });
    if (picked.canceled || !picked.filePath) throw new TransferError('cancelled', '已取消导出');

    // 加密在主进程做：渲染进程从头到尾拿不到明文数据，也拿不到密钥
    const buffer = await sealDocument({ doc, password, now: at });
    await fsp.mkdir(path.dirname(picked.filePath), { recursive: true });
    await fsp.writeFile(picked.filePath, buffer);

    return {
      path: picked.filePath,
      bytes: buffer.length,
      segments: doc.segments.length,
      tasks: doc.tasks.length,
      lists: doc.lists.length,
    };
  });

  handle(CHANNELS.DATA_IMPORT, async (payload) => {
    const mode = payload && payload.mode === 'replace' ? 'replace' : 'merge';
    const password = readPassword(payload);

    // 计时中导入会让"这一段还没闭合的记录"落到新数据上，行为很难解释清楚，直接挡住
    if (timer && timer.status().status === 'running') {
      throw new TransferError('timer-running', '正在计时，先结束这一段再导入');
    }

    const picked = await showOpen({
      title: mode === 'replace' ? '选择要覆盖导入的文件' : '选择要合并导入的文件',
      properties: ['openFile'],
      filters: ARCHIVE_FILTERS,
    });
    if (picked.canceled || !picked.filePaths || picked.filePaths.length === 0) {
      throw new TransferError('cancelled', '已取消导入');
    }

    const file = picked.filePaths[0];
    const stat = await fsp.stat(file);
    if (stat.size > MAX_FILE_BYTES) throw new TransferError('too-large', '文件超过 50MB');

    const buffer = await fsp.readFile(file);
    const opened = await openArchive({ buffer, password });

    const s = requireStorage();
    const at = Date.now();
    const local = s.snapshot();

    if (mode === 'replace') {
      const backup = await backupBeforeImport(local, at);
      const { doc, stats } = replaceDocument(local, opened.doc, { now: at });
      await s.save(doc);
      // 提醒重启一轮：窗口跟着文件换了，旧的 lastFired 已经清空
      await scheduler?.tick();
      broadcastChanged();
      return { mode, path: file, backup, exportedAt: opened.exportedAt, stats };
    }

    const { doc, stats } = mergeDocuments(local, opened.doc, { now: at });
    await s.save(doc);
    await scheduler?.tick();
    broadcastChanged();
    return { mode, path: file, exportedAt: opened.exportedAt, stats };
  });

  /* ---------------- 遮罩窗口（只给 mask.html 用） ---------------- */

  handle(MASK_CHANNELS.MASK_READY, () => (mask && mask.isOpen() ? mask.payload() : null), 'mask');

  handle(
    MASK_CHANNELS.MASK_RESPOND,
    (action) => {
      const value = String(action || '');
      if (!MASK_ACTIONS.has(value)) throw new Error('未知的遮罩动作');
      mask?.handleResponse(value);
      return { action: value };
    },
    'mask',
  );
}
