/**
 * tray.js —— 托盘图标与开机自启（M5）
 *
 * 托盘存在的理由：关窗之后提醒还得继续。没有托盘的话，"关掉窗口"和"退出程序"
 * 在用户眼里没区别，而实际后果是提醒彻底消失。
 *
 * 开机自启只做一件事，但有三个必须同时成立的细节：
 *   1. 带 --hidden 启动 → 开机不弹窗，直接待在托盘里；
 *   2. 单实例锁 → 否则自启一份 + 手点一份 = 同一分钟弹两次提醒；
 *   3. 每次启动都按当前 exe 路径重写一次登录项 → 整个文件夹搬走后自启才不会失效。
 */
import { app, Menu, Tray, nativeImage } from 'electron';

/**
 * 把开机自启同步到系统。返回 false 表示这个平台不支持（Linux 桌面环境差异太大）。
 * @param {boolean} enabled
 */
export function applyAutostart(enabled) {
  if (process.platform === 'linux') return false;
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      openAsHidden: true,
      // 打包后 exe 路径可能变（便携模式搬文件夹），每次都重写就等于自动修复
      args: ['--hidden'],
    });
    return true;
  } catch (err) {
    console.warn('[StudyDesk] 设置开机自启失败:', err.message);
    return false;
  }
}

export function isAutostartEnabled() {
  if (process.platform === 'linux') return false;
  try {
    return Boolean(app.getLoginItemSettings().openAtLogin);
  } catch {
    return false;
  }
}

/**
 * @param {object} deps
 * @param {string} deps.iconPath
 * @param {() => string} deps.getStatusText  托盘 tooltip 与菜单第一行
 * @param {object} deps.actions  { show, snoozeHour, pauseToday, resumeToday, setAutostart, quit }
 */
export function createTrayController({ iconPath, getStatusText, actions }) {
  let tray = null;

  function buildMenu() {
    const status = getStatusText();
    const pausedToday = actions.isPausedToday();

    return Menu.buildFromTemplate([
      { label: status, enabled: false },
      { type: 'separator' },
      { label: '打开 StudyDesk', click: actions.show },
      { type: 'separator' },
      { label: '推迟 1 小时', click: actions.snoozeHour },
      pausedToday
        ? { label: '恢复今天的提醒', click: actions.resumeToday }
        : { label: '今天暂停提醒', click: actions.pauseToday },
      { type: 'separator' },
      {
        label: app.isPackaged ? '开机后自动待命' : '开机后自动待命（打包后可用）',
        type: 'checkbox',
        checked: actions.isAutostartOn(),
        enabled: app.isPackaged,
        click: (item) => actions.setAutostart(item.checked),
      },
      { type: 'separator' },
      { label: '退出 StudyDesk', click: actions.quit },
    ]);
  }

  function refresh() {
    if (!tray || tray.isDestroyed()) return;
    tray.setToolTip(`StudyDesk · ${getStatusText()}`);
    tray.setContextMenu(buildMenu());
  }

  function create() {
    if (tray && !tray.isDestroyed()) return tray;

    const image = nativeImage.createFromPath(iconPath);
    tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);
    tray.setToolTip('StudyDesk');
    refresh();

    // 左键点图标 = 打开主窗口（Windows 上 click 事件对左键有效）
    tray.on('click', actions.show);
    tray.on('double-click', actions.show);

    return tray;
  }

  function destroy() {
    if (tray && !tray.isDestroyed()) tray.destroy();
    tray = null;
  }

  return { create, refresh, destroy, isReady: () => Boolean(tray && !tray.isDestroyed()) };
}
