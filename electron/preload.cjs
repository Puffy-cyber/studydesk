/**
 * preload.cjs —— 渲染进程与主进程之间唯一的桥
 *
 * 为什么是 .cjs 而不是 .js：
 *   开启 sandbox 后，preload 只能用 CommonJS，ESM 的 import 会被拒绝。
 *   这个文件名和扩展名不能随便改成 .js，否则沙箱下会加载失败。
 *
 * 为什么不用 import 共享 CHANNELS：
 *   沙箱里的 require 只认 electron 和少数内置模块，读不到本项目的其他文件。
 *   所以这里必须重写一遍通道名 —— tests/ipc-channels.test.js 会盯着两边不许写岔。
 */
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = Object.freeze({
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

/**
 * 只暴露需要的方法。
 * 绝对不要把 ipcRenderer 整个扔出去 —— 那等于把"任意通道调用权"交给页面。
 */
/**
 * 主题要在第一帧之前定下来，否则启动时会先闪一下深色再变成浅色。
 * 主进程用 additionalArguments 把它塞进 argv（沙箱里也能读到），
 * 页面里的 theme-boot.js 拿到就直接写到 <html data-theme> 上。
 */
const BOOT_THEME = (() => {
  const arg = process.argv.find((a) => a.startsWith('--studydesk-theme='));
  return arg ? arg.slice('--studydesk-theme='.length) : 'dark';
})();

/** 这次的主题是命令行临时指定的（--theme=light）还是从 data.json 读的 */
const BOOT_THEME_FIXED = process.argv.includes('--studydesk-theme-fixed');

/** 首帧外观：主进程算好的 CSS 变量表（base64 JSON），不含背景图 */
const BOOT_APPEARANCE = (() => {
  const arg = process.argv.find((a) => a.startsWith('--studydesk-appearance='));
  return arg ? arg.slice('--studydesk-appearance='.length) : '';
})();

contextBridge.exposeInMainWorld('studyDesk', {
  version: 4,
  bootTheme: BOOT_THEME,
  bootThemeFixed: BOOT_THEME_FIXED,
  bootAppearance: BOOT_APPEARANCE,

  theme: {
    set: (key) => ipcRenderer.invoke(CHANNELS.THEME_SET, key),
    onChange: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on(CHANNELS.THEME_CHANGED, listener);
      return () => ipcRenderer.removeListener(CHANNELS.THEME_CHANGED, listener);
    },
  },

  /** 外观：点一下立刻生效，和主题一样不走整张设置表单 */
  appearance: {
    get: () => ipcRenderer.invoke(CHANNELS.APPEARANCE_GET),
    set: (payload) => ipcRenderer.invoke(CHANNELS.APPEARANCE_SET, payload),
    pickWallpaper: () => ipcRenderer.invoke(CHANNELS.WALLPAPER_PICK),
    onChange: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on(CHANNELS.APPEARANCE_CHANGED, listener);
      return () => ipcRenderer.removeListener(CHANNELS.APPEARANCE_CHANGED, listener);
    },
  },

  ping: () => ipcRenderer.invoke(CHANNELS.PING),
  info: () => ipcRenderer.invoke(CHANNELS.INFO),

  timer: {
    status: () => ipcRenderer.invoke(CHANNELS.TIMER_STATUS),
    start: (payload) => ipcRenderer.invoke(CHANNELS.TIMER_START, payload || {}),
    pause: () => ipcRenderer.invoke(CHANNELS.TIMER_PAUSE),
    stop: () => ipcRenderer.invoke(CHANNELS.TIMER_STOP),

    /**
     * 订阅主进程推来的状态。返回取消函数。
     * 回调里拿到的是纯数据副本，不是 Electron 的 event 对象——
     * event 带着 sender 引用，绝不能泄给页面。
     */
    onChange: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on(CHANNELS.TIMER_CHANGED, listener);
      return () => ipcRenderer.removeListener(CHANNELS.TIMER_CHANGED, listener);
    },
  },

  settings: {
    get: () => ipcRenderer.invoke(CHANNELS.SETTINGS_GET),
    save: (payload) => ipcRenderer.invoke(CHANNELS.SETTINGS_SAVE, payload),
  },

  reminders: {
    snooze: (minutes) => ipcRenderer.invoke(CHANNELS.REMINDER_SNOOZE, minutes),
    pauseToday: () => ipcRenderer.invoke(CHANNELS.REMINDER_PAUSE),
    resume: () => ipcRenderer.invoke(CHANNELS.REMINDER_RESUME),
  },

  // 学习记录：历史页需要改/删/补录。删除是软删（留墓碑），M9 同步靠它
  segments: {
    list: (range) => ipcRenderer.invoke(CHANNELS.SEGMENT_LIST, range || {}),
    add: (payload) => ipcRenderer.invoke(CHANNELS.SEGMENT_ADD, payload),
    update: (payload) => ipcRenderer.invoke(CHANNELS.SEGMENT_UPDATE, payload),
    remove: (id) => ipcRenderer.invoke(CHANNELS.SEGMENT_DELETE, { id }),
  },

  // 任务：清单 / 任务 / 子步骤。每个写操作都回一份完整快照，界面不用自己拼状态
  tasks: {
    board: (options) => ipcRenderer.invoke(CHANNELS.TASK_BOARD, options || {}),
    createList: (payload) => ipcRenderer.invoke(CHANNELS.TASK_LIST_CREATE, payload || {}),
    updateList: (payload) => ipcRenderer.invoke(CHANNELS.TASK_LIST_UPDATE, payload || {}),
    create: (payload) => ipcRenderer.invoke(CHANNELS.TASK_CREATE, payload || {}),
    update: (payload) => ipcRenderer.invoke(CHANNELS.TASK_UPDATE, payload || {}),
    remove: (id) => ipcRenderer.invoke(CHANNELS.TASK_DELETE, { id }),
    complete: (id, done) => ipcRenderer.invoke(CHANNELS.TASK_COMPLETE, { id, done: done !== false }),
    move: (id, beforeId) => ipcRenderer.invoke(CHANNELS.TASK_MOVE, { id, beforeId: beforeId || null }),
  },

  /**
   * 数据出门：加密导出 / 导入。
   * 文件对话框在主进程弹，这里只递一个密码进去 —— 密码不经过页面状态，
   * 也不回写任何地方；明文数据从头到尾不进渲染进程。
   */
  data: {
    exportArchive: (password) => ipcRenderer.invoke(CHANNELS.DATA_EXPORT, { password }),
    importArchive: (password, mode) => ipcRenderer.invoke(CHANNELS.DATA_IMPORT, { password, mode }),
  },
});
