/**
 * main.js —— 主进程入口（M0 骨架 + M2 存储 + M3 计时 + M4 提醒）
 *
 * 职责：
 *   1. 决定 userData 落在哪（便携模式优先）
 *   2. 单实例锁（防两个进程同时跑，那会变成双份提醒）
 *   3. 用安全默认值开窗口
 *   4. 初始化数据层、计时器、提醒调度，把状态如实告诉界面
 *
 * 还没做：托盘图标、开机自启（M5）。
 */
import { app, BrowserWindow, Menu, Notification } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { dueTasksToNotify, dueNotificationText } from './due-reminders.js';
import { registerIpcHandlers } from './ipc.js';
import { createMaskController } from './mask-window.js';
import { createScheduler } from './scheduler.js';
import { createSegmentStore } from './segments.js';
import { createStorage } from './storage.js';
import { createTaskStore } from './tasks.js';
import { createTimer } from './timer.js';
import { mergeDocuments, openArchive, sealDocument } from './transfer.js';
import { normalizeTheme, themeBackground } from '../src/data/themes.js';
import { appearanceBackground, appearanceCssVars, sanitizeAppearance } from '../src/data/appearance.js';
import { applyAutostart, createTrayController, isAutostartEnabled } from './tray.js';
import { applyCspHeaders, applyPermissionDefaults, applyProcessHardening } from './security.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(HERE, '..');
const RENDERER_ENTRY = path.join(PROJECT_ROOT, 'src', 'index.html');
const MASK_ENTRY = path.join(PROJECT_ROOT, 'src', 'mask.html');
const MASK_PRELOAD = path.join(HERE, 'mask-preload.cjs');

/**
 * --smoke：无窗口启动一次，自检通过就退出 0。
 * 给 CI 和"改完配置想确认没崩"用，不会在屏幕上留窗口。
 */
const SMOKE_TEST = process.argv.includes('--smoke');

/**
 * --shot=<path>：自检通过后把窗口截一张图再退出。
 * 纯开发用（改完 CSS 想确认渲染没崩），不参与业务逻辑。
 */
const SHOT_PATH = (() => {
  const arg = process.argv.find((a) => a.startsWith('--shot='));
  return arg ? arg.slice('--shot='.length) : null;
})();

/** --shot-page=settings：截图前先切到某个页面（同理，纯开发用） */
const SHOT_PAGE = (() => {
  const arg = process.argv.find((a) => a.startsWith('--shot-page='));
  return arg ? arg.slice('--shot-page='.length) : null;
})();

/**
 * --shot-scroll=<px>：截图前先往下滚这么多（纯开发用）。
 * 长页面一屏截不完，靠它看下半截。
 */
const SHOT_SCROLL = (() => {
  const arg = process.argv.find((a) => a.startsWith('--shot-scroll='));
  if (!arg) return 0;
  const n = Number(arg.slice('--shot-scroll='.length));
  return Number.isFinite(n) ? n : 0;
})();

/** --shot-click=<selector>：截图前先点一下某个元素（纯开发用，展开子步骤之类） */
const SHOT_CLICK = (() => {
  const arg = process.argv.find((a) => a.startsWith('--shot-click='));
  return arg ? arg.slice('--shot-click='.length) : null;
})();

/**
 * --hidden：开机自启时用。不显示窗口，直接待在托盘里。
 * 开机弹一个窗出来很烦，用户会顺手关掉，然后就再也不提醒了。
 */
const HIDDEN_START = process.argv.includes('--hidden');

/** --theme=light：只在这次运行里换主题，不落盘（纯开发/截图用） */
const THEME_OVERRIDE = (() => {
  const arg = process.argv.find((a) => a.startsWith('--theme='));
  return arg ? normalizeTheme(arg.slice('--theme='.length)) : null;
})();

/**
 * 开发时默认不开 DevTools：detached 会多弹一个窗口，正常用的时候很碍事。
 * 需要时加 --devtools。
 */
const OPEN_DEVTOOLS = process.argv.includes('--devtools');

let mainWindow = null;

/** M2：数据层。初始化失败不阻断启动——窗口照开，把错误显示出来 */
let storage = null;
let storageStatus = null;

/** M3：计时器 */
let timer = null;
let timerRecovery = null;

/** M5：学习记录（历史编辑） */
let segments = null;

/** M6：任务（清单 / 任务 / 子步骤） */
let tasks = null;

/** M5：托盘 */
let tray = null;

/** M4：提醒调度 + 遮罩 */
let scheduler = null;
let mask = null;
/** 上一次弹的语录，避免连着两次同一句 */
let lastQuoteId = null;
/** 关窗时只提示过一次"程序还在跑" */
let closeHintShown = false;
/** 真的在退出（区分"关窗"和"退出"） */
let quitting = false;

/** 主进程 → 所有窗口。窗口可能一个都没有（关窗到托盘之后），所以逐个判空 */
function broadcast(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
  // 托盘菜单里的"今日 X 分钟"跟着变
  tray?.refresh();
}

/**
 * --data-dir=<path>：把数据目录指到别处（纯开发用）。
 * 用来给截图/演示准备一份"有历史数据"的目录，不碰你自己的真实数据。
 */
const DATA_DIR = (() => {
  const arg = process.argv.find((a) => a.startsWith('--data-dir='));
  return arg ? path.resolve(arg.slice('--data-dir='.length)) : null;
})();

/**
 * 初始化数据层。
 * --smoke 时用临时目录：自检不该往真实用户目录里写东西。
 */
async function initStorage() {
  const dir = SMOKE_TEST ? path.join(os.tmpdir(), 'studydesk-smoke') : DATA_DIR || app.getPath('userData');

  storage = createStorage({ dir });

  try {
    storageStatus = await storage.init();
    if (storageStatus.notes.length > 0) {
      console.log('[StudyDesk] 数据层:', storageStatus.notes.join(' / '));
    }
    segments = createSegmentStore({ storage });
    tasks = createTaskStore({ storage });
  } catch (err) {
    // 这里失败通常是磁盘满/无权限。不静默：界面要能看到，用户才知道该备份了
    console.error('[StudyDesk] 数据初始化失败:', err);
    storageStatus = {
      ok: false,
      mode: 'error',
      source: null,
      dataFile: storage.paths.data,
      notes: [`初始化失败：${err.code || err.message}`],
    };
  }
}

/* ------------------------------------------------------------------ *
 * 1b. 提醒：调度 + 遮罩 + 系统通知
 * ------------------------------------------------------------------ */

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/* ------------------------------------------------------------------ *
 * 1c. 托盘与开机自启（M5）
 * ------------------------------------------------------------------ */

/** 托盘上那行状态字：让人不用打开窗口就知道今天学了多久 */
function trayStatusText() {
  if (!timer) return '数据层未就绪';
  const s = timer.status();
  const minutes = Math.floor(s.todaySeconds / 60);
  const state = s.status === 'running' ? '计时中' : s.status === 'paused' ? '已暂停' : '待命';
  const today = minutes >= 60 ? `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分` : `${minutes} 分钟`;
  return `今日 ${today} · 连续 ${s.streak} 天 · ${state}`;
}

function isPausedToday() {
  const until = storage?.get()?.settings?.pausedUntil;
  return Number.isFinite(until) && until > Date.now();
}

/**
 * 开关开机自启：先写系统登录项，成功了再落盘。
 * 反过来（先落盘再写系统）会出现"界面显示已开启、实际没生效"的假象。
 */
async function setAutostart(enabled) {
  if (!applyAutostart(enabled)) {
    console.warn('[StudyDesk] 当前平台不支持开机自启');
    return false;
  }
  if (storage) {
    await storage.mutate((doc) => {
      doc.settings = { ...doc.settings, autostart: Boolean(enabled) };
    });
  }
  tray?.refresh();
  return true;
}

function initTray() {
  if (SMOKE_TEST || SHOT_PATH) return null;

  tray = createTrayController({
    iconPath: path.join(PROJECT_ROOT, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    getStatusText: trayStatusText,
    actions: {
      show: showMainWindow,
      snoozeHour: () => scheduler?.snooze(60),
      pauseToday: () => scheduler?.pauseToday().then(() => tray?.refresh()),
      resumeToday: () => scheduler?.resumeToday().then(() => tray?.refresh()),
      isPausedToday,
      isAutostartOn: () => Boolean(storage?.get()?.settings?.autostart) && isAutostartEnabled(),
      setAutostart,
      quit: () => {
        quitting = true;
        app.quit();
      },
    },
  });

  tray.create();

  // 每次启动都按当前 exe 路径重写一次登录项：搬走整个文件夹后自启才不会失效
  if (storage?.get()?.settings?.autostart) applyAutostart(true);

  return tray;
}

/** 随机挑一条语录，避开上一次那句 */
function pickQuote() {
  const quotes = storage?.get()?.settings?.quotes ?? [];
  const pool = quotes.filter((q) => q && q.text && q.id !== lastQuoteId);
  const list = pool.length > 0 ? pool : quotes.filter((q) => q && q.text);
  if (list.length === 0) return { text: '该坐下来了。', author: '' };

  const quote = list[Math.floor(Math.random() * list.length)];
  lastQuoteId = quote.id;
  return quote;
}

/** 到点了：弹系统通知 + 全屏遮罩（两条腿，通知负责"人在别的窗口"的情况） */
async function announce(fire) {
  const settings = storage?.get()?.settings ?? {};
  const quote = pickQuote();
  const missed = fire?.missed ?? 0;

  if (Notification.isSupported()) {
    try {
      const notification = new Notification({
        title: missed > 0 ? `该学习了（错过 ${missed} 次）` : '该学习了',
        body: quote.text,
        silent: false,
      });
      notification.on('click', showMainWindow);
      notification.show();
    } catch (err) {
      console.warn('[StudyDesk] 系统通知失败:', err.message);
    }
  }

  mask?.open({
    quote,
    missed,
    snoozeMinutes: settings.snoozeMinutes ?? 5,
    windowLabel: fire?.snoozed ? '刚才说稍后，到了' : '该坐下来了',
    at: Date.now(),
  });
}

/**
 * 任务到期提醒：启动查一次，之后每 15 分钟查一次。
 * 只发系统通知，不弹遮罩——正在计时的人不该被一个待办打断。
 * 「今天提醒过」记在 reminders.dueNotified 里，重启也不会重复轰炸。
 */
async function checkDueReminders() {
  if (!storage || SMOKE_TEST || SHOT_PATH) return;
  try {
    const doc = storage.get();
    const { tasks, patch } = dueTasksToNotify({
      tasks: doc.tasks ?? [],
      lists: doc.lists ?? [],
      notified: doc.reminders?.dueNotified ?? {},
    });
    if (tasks.length === 0) return;

    await storage.mutate((d) => {
      d.reminders = { ...(d.reminders || {}), dueNotified: { ...(d.reminders?.dueNotified || {}), ...patch } };
    }, { backup: false });

    if (!Notification.isSupported()) return;
    const text = dueNotificationText(tasks);
    const notification = new Notification({ title: text.title, body: text.body, silent: false });
    notification.on('click', () => {
      showMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.executeJavaScript(
          `(document.querySelector('.nav-item[data-page="tasks"]') || { click() {} }).click()`,
        ).catch(() => {});
      }
    });
    notification.show();
  } catch (err) {
    console.warn('[StudyDesk] 任务到期提醒失败:', err.message);
  }
}

/** 遮罩上按了什么 */
async function onMaskAction(action) {
  const at = Date.now();

  try {
    await storage?.mutate(
      (d) => {
        d.logs.push({
          id: `resp-${at}-${Math.random().toString(36).slice(2, 8)}`,
          ts: at,
          type: 'reminder-responded',
          detail: { action },
        });
        if (d.logs.length > 500) d.logs.splice(0, d.logs.length - 500);
      },
      { backup: false },
    );
  } catch (err) {
    console.warn('[StudyDesk] 记录遮罩回应失败:', err.message);
  }

  if (action === 'study') {
    // 按你的决定：点"开始学习"只关遮罩、跳到主窗口，不自动开始计时
    showMainWindow();
    return;
  }

  if (action === 'snooze') {
    const minutes = storage?.get()?.settings?.snoozeMinutes ?? 5;
    await scheduler?.snooze(minutes);
  }
}

async function initReminders() {
  if (!storageStatus?.ok) {
    console.warn('[StudyDesk] 数据层不可用，提醒调度已禁用');
    return;
  }

  mask = createMaskController({
    entryFile: MASK_ENTRY,
    preloadFile: MASK_PRELOAD,
    onAction: onMaskAction,
  });

  scheduler = createScheduler({
    storage,
    timer,
    onFire: announce,
    isMaskOpen: () => mask?.isOpen() ?? false,
  });

  scheduler.start();
}

/* ------------------------------------------------------------------ *
 * 1c. 菜单：给"退出"一个明确入口（关窗只是最小化，不然用户会以为退不掉）
 * ------------------------------------------------------------------ */

function setupMenu() {
  const isMac = process.platform === 'darwin';

  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '应用',
      submenu: [
        { label: '打开主窗口', click: showMainWindow },
        { label: '推迟 1 小时', click: () => scheduler?.snooze(60) },
        { label: '今天暂停提醒', click: () => scheduler?.pauseToday() },
        { type: 'separator' },
        { role: 'quit', label: '退出 StudyDesk' },
      ],
    },
    {
      label: '视图',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------------------------------------------ *
 * 2. 便携模式：必须在 app ready 之前决定 userData
 * ------------------------------------------------------------------ */

/** 打包后 exe 所在目录；macOS 要跳过 .app/Contents/MacOS 三层 */
function appBaseDir() {
  if (!app.isPackaged) return PROJECT_ROOT;
  if (process.platform === 'darwin') {
    return path.dirname(path.dirname(path.dirname(app.getPath('exe'))));
  }
  return path.dirname(app.getPath('exe'));
}

/** 真写一个文件来探测可写性——只查 existsSync 骗自己 */
function assertWritable(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const probe = path.join(dir, `.write-probe-${process.pid}`);
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);
}

const portable = (() => {
  const base = appBaseDir();
  if (!fs.existsSync(path.join(base, 'portable.flag'))) {
    return { enabled: false, dataDir: null, reason: 'no-flag' };
  }
  const dataDir = path.join(base, 'data');
  try {
    assertWritable(dataDir);
    app.setPath('userData', dataDir);
    // Chromium 默认把自己的整个 profile（Cache / GPU Cache / Local Storage / DIPS…）
    // 摊进 userData 根目录，会把「一个文件夹装下所有数据」变成几十个看不懂的目录。
    // 把会话数据挪进 .runtime/，根目录就只剩 data.json + backups + exports。
    app.setPath('sessionData', path.join(dataDir, '.runtime'));
    app.setPath('crashDumps', path.join(dataDir, '.runtime', 'crash'));
    return { enabled: true, dataDir, reason: null };
  } catch (err) {
    // 目录不可写（Program Files、只读 U 盘）→ 回退标准目录，不硬崩
    console.warn('[StudyDesk] 便携目录不可写，回退到标准目录:', err.message);
    return { enabled: false, dataDir: null, reason: 'not-writable' };
  }
})();

if (process.platform === 'win32') {
  // 托盘通知需要，且必须早于 ready
  app.setAppUserModelId('com.studydesk.app');
}

/* ------------------------------------------------------------------ *
 * 2. 单实例
 * ------------------------------------------------------------------ */

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  // 已有实例在跑：直接退出，把请求交给那个实例处理
  app.quit();
} else {
  bootstrap();
}

function bootstrap() {
  applyProcessHardening();

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    applyPermissionDefaults();
    applyCspHeaders();

    // 先有数据层再开窗口，界面上来就能显示真实的数据文件位置
    await initStorage();
    await initTimer();
    // 归档只在启动时算一次：读接口不偷偷写文件
    await archiveStaleLists();
    // 提醒要在注册 IPC 之前建好：不然 REMINDER_* 通道拿到的是 null
    await initReminders();

    registerIpcHandlers({
      getRuntimeInfo: () => ({
        userData: app.getPath('userData'),
        portable,
        isPackaged: app.isPackaged,
        platform: process.platform,
        storage: storageStatus,
        timerRecovery,
        reminders: storage ? storage.get().reminders ?? null : null,
      }),
      timer,
      storage,
      scheduler,
      mask,
      segments,
      getWindow: () => mainWindow,
      tasks,
      broadcast,
    });

    createWindow();
    setupMenu();
    initTray();

    // 到期任务：启动查一次，之后每 15 分钟查一次（新加的任务最迟一刻钟内会被提醒到）
    if (!SMOKE_TEST && !SHOT_PATH) {
      await checkDueReminders();
      const timer = setInterval(() => { checkDueReminders(); }, 15 * 60 * 1000);
      timer.unref?.();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    // macOS 习惯是关窗不退进程；其他平台由 close 事件拦住（最小化到任务栏），
    // 所以这里只在真的没有窗口（比如遮罩被销毁）时兜底
    if (process.platform !== 'darwin' && !scheduler) app.quit();
  });

  /**
   * 退出前等写完。保存是串行的，还有排队的写就等它落盘再走。
   * 这是"计时中直接退出"也不丢数据的前提。
   */
  let flushing = false;
  app.on('before-quit', (event) => {
    quitting = true;
    if (flushing || !storage) return;
    event.preventDefault();
    flushing = true;
    timer?.dispose();
    scheduler?.stop();
    storage
      .idle()
      .catch((err) => console.error('[StudyDesk] 退出前写入失败:', err))
      .finally(() => app.quit());
  });
}

/**
 * 启动时归档"任务全部完成、且最后一条完成于 30 天前"的清单。
 * 只在启动时算一次，没有候选就不写盘——读接口不该顺手改数据。
 */
async function archiveStaleLists() {
  if (!tasks) return;
  try {
    const result = await tasks.autoArchiveLists();
    if (result.archived > 0) {
      console.log(`[StudyDesk] 已自动归档 ${result.archived} 个完成已久的清单`);
    }
  } catch (err) {
    // 归档失败不影响任何核心功能，留个日志就够了
    console.warn('[StudyDesk] 自动归档失败:', err.message);
  }
}

/**
 * 初始化计时器。必须在 storage.init() 之后。
 * 数据层只读或失败时不启用——宁可没有计时器，也不能让用户记了半天的时长写不进去。
 */
async function initTimer() {
  if (!storageStatus?.ok) {
    console.warn('[StudyDesk] 数据层不可用，计时器已禁用');
    return;
  }

  timer = createTimer({ storage });

  try {
    // 上次是不是还在计时？如果是，按心跳补记（这是"强杀进程不丢时长"的落点）
    timerRecovery = await timer.recover();
    if (timerRecovery.recovered) {
      console.log(`[StudyDesk] 已补记上次异常退出前的 ${Math.round(timerRecovery.recoveredMs / 1000)} 秒`);
    }
  } catch (err) {
    console.error('[StudyDesk] 崩溃恢复失败:', err);
    timerRecovery = { recovered: false, error: err.code || err.message };
  }

  timer.startHeartbeat();
}

/**
 * 开发用：把当前界面截一张图。--shot-page=mask 会真的弹一次遮罩再截。
 * 注意窗口必须是显示状态——隐藏窗口不重绘，capturePage 会拿到旧帧。
 */
async function captureShot() {
  if (SHOT_PAGE === 'mask') {
    await announce({ missed: 2 });
    await new Promise((resolve) => setTimeout(resolve, 900));
    const maskWin = mask?.window();
    if (maskWin && !maskWin.isDestroyed()) {
      const image = await maskWin.webContents.capturePage();
      fs.writeFileSync(SHOT_PATH, image.toPNG());
      console.log(`SHOT ${SHOT_PATH}`);
    }
    mask?.close();
    return;
  }

  if (SHOT_PAGE) {
    // 路由是 ES 模块里注册的，截图可能在模块执行完之前就跑 —— 那时点 nav 是
    // 空操作，截出来还是计时页。点一次、等页面真的显现，最多重试 20 次。
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await mainWindow.webContents.executeJavaScript(
        `(document.querySelector('.nav-item[data-page="${SHOT_PAGE}"]') || {click(){}}).click()`,
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
      const shown = await mainWindow.webContents.executeJavaScript(
        `(() => { const el = document.getElementById('page-${SHOT_PAGE}'); return Boolean(el) && !el.hidden; })()`,
      );
      if (shown) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 450));
  }

  if (SHOT_CLICK) {
    await mainWindow.webContents.executeJavaScript(
      `(document.querySelector(${JSON.stringify(SHOT_CLICK)}) || { click() {} }).click()`,
    );
    await new Promise((resolve) => setTimeout(resolve, 450));
  }

  if (SHOT_SCROLL > 0) {
    // 滚动容器是 .main（body 是 overflow:hidden），window.scrollTo 没用
    await mainWindow.webContents.executeJavaScript(
      `(() => { const box = document.querySelector('.main') || document.scrollingElement; box.scrollTop = ${SHOT_SCROLL}; return box.scrollTop; })()`,
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  const image = await mainWindow.webContents.capturePage();
  fs.writeFileSync(SHOT_PATH, image.toPNG());
  console.log(`SHOT ${SHOT_PATH}`);
}

function createWindow() {
  // 主题在第一帧之前就要定下来：additionalArguments 进 preload 的 argv，
  // theme-boot.js 拿它直接写到 <html data-theme>，不会闪一下深色
  const theme = THEME_OVERRIDE ?? normalizeTheme(storage?.get()?.settings?.theme);
  const appearance = sanitizeAppearance(storage?.get()?.settings?.appearance);
  // 首帧变量里不带背景图（base64 塞不进 argv），启动后由 ui/appearance.js 补
  const bootVars = appearanceCssVars({ ...appearance, wallpaper: null });
  const bootAppearance = Buffer.from(JSON.stringify(bootVars), 'utf8').toString('base64');

  mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 880,
    minHeight: 560,
    show: false,
    icon: path.join(PROJECT_ROOT, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: appearanceBackground(appearance, themeBackground(theme)),
    autoHideMenuBar: true,
    title: 'StudyDesk',
    webPreferences: {
      preload: path.join(HERE, 'preload.cjs'),
      // 下面四项是安全地基，任何一个改掉都可能导致提权
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      additionalArguments: [
        `--studydesk-theme=${theme}`,
        `--studydesk-appearance=${bootAppearance}`,
        ...(THEME_OVERRIDE ? ['--studydesk-theme-fixed'] : []),
      ],
    },
  });

  mainWindow.once('ready-to-show', () => {
    // 截图模式必须真的显示窗口：隐藏窗口不重绘，capturePage 会拿到旧帧
    if (SHOT_PATH) mainWindow.show();
    // --hidden（开机自启）不弹窗，直接待在托盘里
    else if (!SMOKE_TEST && !HIDDEN_START) mainWindow.show();
  });

  /**
   * 关窗 = 收进托盘，不是退出。
   * 直接退出的话提醒就永久消失了，而用户以为程序还在跑——这是这类应用最常见的事故。
   * 真正退出走托盘菜单或「应用 → 退出 StudyDesk」（Ctrl+Q）。
   */
  mainWindow.on('close', (event) => {
    if (quitting || !scheduler || SMOKE_TEST) return;
    event.preventDefault();
    // 有托盘就隐藏（任务栏也干净），没有托盘才退回最小化
    if (tray && tray.isReady()) mainWindow.hide();
    else mainWindow.minimize();

    if (!closeHintShown && Notification.isSupported()) {
      closeHintShown = true;
      new Notification({
        title: 'StudyDesk 还在运行',
        body: tray && tray.isReady()
          ? '窗口已收进托盘，提醒照常。托盘图标右键可以退出。'
          : '窗口已最小化，提醒照常。要退出请用菜单「应用 → 退出」（Ctrl+Q）。',
      }).show();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(RENDERER_ENTRY);

  if (SMOKE_TEST) {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        // 五项：桥在、两个危险全局都不在、数据层起来了、计时器能跑完一个来回
        const result = await mainWindow.webContents.executeJavaScript(`(async () => {
          if (typeof window.studyDesk !== 'object') return 'bridge-missing';
          if (typeof window.require !== 'undefined') return 'require-visible';
          if (typeof window.process !== 'undefined') return 'process-visible';

          const res = await window.studyDesk.info();
          if (!res || !res.ok) return 'ipc-failed';
          const s = res.data.storage;
          if (!s || !s.ok) return 'storage-failed:' + (s && s.notes && s.notes[0]);

          // 计时器：开始 → 等 1.2 秒 → 暂停 → 结束
          const t = window.studyDesk.timer;
          const a = await t.start({});
          if (!a.ok || a.data.status !== 'running') return 'timer-start-failed';
          await new Promise((r) => setTimeout(r, 1200));
          const b = await t.pause();
          if (!b.ok || b.data.status !== 'paused') return 'timer-pause-failed';
          if (b.data.todaySeconds < 1) return 'timer-no-seconds';
          const c = await t.stop();
          if (!c.ok || c.data.status !== 'idle') return 'timer-stop-failed';

          // M6：任务 → 带任务计时 → 实际耗时归到任务 → 完成重复任务生成下一条
          const tk = window.studyDesk.tasks;
          if (!tk) return 'tasks-bridge-missing';
          const list = await tk.createList({ name: 'smoke' });
          if (!list.ok) return 'tasks-list-failed';
          const made = await tk.create({
            listId: list.data.list.id,
            title: '冒烟任务',
            repeat: 'daily',
            estimateMin: 5,
            steps: [{ text: '第一步' }],
          });
          if (!made.ok) return 'tasks-create-failed';

          const taskId = made.data.task.id;
          const stepId = made.data.task.steps[0].id;
          const s2 = await t.start({ taskId, stepId });
          if (!s2.ok || s2.data.taskId !== taskId) return 'tasks-timer-start-failed';
          if (s2.data.stepId !== stepId) return 'tasks-timer-step-failed';
          await new Promise((r) => setTimeout(r, 1200));
          const p2 = await t.pause();
          if (!p2.ok) return 'tasks-timer-pause-failed';

          const board = await tk.board({});
          if (!board.ok) return 'tasks-board-failed';
          if ((board.data.totals[taskId] ?? 0) < 1) return 'tasks-total-missing';
          if ((board.data.stepTotals[stepId] ?? 0) < 1) return 'tasks-step-total-missing';

          const fin = await tk.complete(taskId, true);
          if (!fin.ok || !fin.data.nextTask) return 'tasks-repeat-failed';
          await t.stop();

          return 'ok:' + s.source + ':' + s.mode + ':' + b.data.todaySeconds + 's';
        })()`);

        // M7：数据出门走一遍真文件——加密 → 落盘 → 读回 → 解密 → 合并
        // （文件对话框没法在自检里点，所以绕过它直接调同一对函数）
        let transfer = 'ok';
        try {
          const archivePath = path.join(path.dirname(storage.paths.data), 'smoke.studydesk');
          const sealed = await sealDocument({
            doc: storage.snapshot(),
            password: 'smoke-password',
            kdfParams: { N: 1024, r: 8, p: 1, keyLen: 32 },
          });
          fs.writeFileSync(archivePath, sealed);

          const opened = await openArchive({ buffer: fs.readFileSync(archivePath), password: 'smoke-password' });
          if (opened.doc.segments.length !== storage.get().segments.length) transfer = 'transfer-roundtrip-mismatch';

          const merged = mergeDocuments(storage.snapshot(), opened.doc);
          if (merged.doc.segments.length !== storage.get().segments.length) transfer = 'transfer-merge-duplicated';

          fs.rmSync(archivePath, { force: true });
        } catch (err) {
          transfer = 'transfer-threw:' + (err.code || err.message);
        }

        const ok = String(result).startsWith('ok:') && transfer === 'ok';
        console.log(ok ? `SMOKE_OK ${result} transfer:${transfer}` : `SMOKE_FAIL: ${result} transfer:${transfer}`);
        if (SHOT_PATH) await captureShot();

        app.exit(ok ? 0 : 1);
      } catch (err) {
        console.log(`SMOKE_FAIL: ${err.message}`);
        app.exit(1);
      }
    });
    return;
  }

  /**
   * 只截图、不跑自检（--shot 单独用）：走真实的 userData，
   * 所以它能顺带验证「便携模式到底生效没有」。
   */
  if (SHOT_PATH) {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        await new Promise((resolve) => setTimeout(resolve, 900)); // 等界面把数据渲染出来
        await captureShot();
        await storage?.idle?.();
        app.exit(0);
      } catch (err) {
        console.log(`SHOT_FAIL: ${err.message}`);
        app.exit(1);
      }
    });
  }

  if (!app.isPackaged && OPEN_DEVTOOLS) mainWindow.webContents.openDevTools({ mode: 'detach' });
}
