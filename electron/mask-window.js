/**
 * mask-window.js —— 全屏提醒遮罩的窗口管理
 *
 * 单独一个模块，因为它有三件容易写错的事：
 *   1. 只允许存在一个遮罩（否则连点两次提醒会叠两层，关掉一层还有一层）
 *   2. 必须铺在鼠标所在的那块屏上（多显示器时铺主屏会让人以为没反应）
 *   3. 安全配置不能因为"这是个临时窗口"就放松
 */
import { BrowserWindow, screen } from 'electron';
import path from 'node:path';

export function createMaskController({ entryFile, preloadFile, onAction = () => {} }) {
  let win = null;
  let payload = null;

  function isOpen() {
    return Boolean(win && !win.isDestroyed());
  }

  function open(data) {
    payload = data;

    // 已经开着就只把它提到前面，不新建窗口（也绝不叠第二层）
    if (isOpen()) {
      win.show();
      win.focus();
      return;
    }

    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const { x, y, width, height } = display.bounds;

    win = new BrowserWindow({
      x,
      y,
      width,
      height,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: '#080a0e',
      title: '该学习了',
      webPreferences: {
        preload: preloadFile,
        // 和主窗口同一套安全基线：这是全屏页面，更不能给 Node
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        devTools: false,
      },
    });

    // 'screen-saver' 级别才能盖住任务栏
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      win.show();
      win.focus();
    });

    win.on('closed', () => {
      win = null;
    });

    // 遮罩里不该有任何导航
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    win.loadFile(path.join(entryFile));
  }

  function close() {
    if (!isOpen()) return;
    const target = win;
    win = null;
    target.destroy();
  }

  function handleResponse(action) {
    const data = payload;
    close();
    onAction(action, data);
  }

  return Object.freeze({
    open,
    close,
    isOpen,
    payload: () => payload,
    handleResponse,
    /** 开发用：截图/调试时需要拿到真实窗口 */
    window: () => win,
  });
}
