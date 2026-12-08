/**
 * security.js —— 安全基线
 *
 * 这一层的存在意义：把"默认不安全"的 Electron 掰回安全默认值。
 * 开源之后这些配置会被逐条审，所以每一条都写清"为什么"。
 */
import { app, session, shell } from 'electron';

/** 允许用系统浏览器打开的外链域名（只放 https） */
const ALLOWED_EXTERNAL_HOSTS = Object.freeze([
  'github.com',
  'electronjs.org',
  'www.electronjs.org',
]);

/**
 * 进程级加固：所有 webContents 一创建就套上。
 * 这样即使将来新增窗口/预览页，也不会漏配。
 */
export function applyProcessHardening() {
  app.on('web-contents-created', (_event, contents) => {
    // 1) 禁止应用内跳转到外部页面（防止被诱导导航到钓鱼页）
    contents.on('will-navigate', (event, url) => {
      if (url !== contents.getURL()) event.preventDefault();
    });

    // 2) 禁止 window.open 开新窗口；https 外链交给系统浏览器
    contents.setWindowOpenHandler(({ url }) => {
      openExternalSafely(url);
      return { action: 'deny' };
    });

    // 3) 禁止 webview 标签（历史上是提权入口）
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

/** 权限：默认全拒。将来要加通知，只在这里开 Notification 一个口子 */
export function applyPermissionDefaults() {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);
}

/**
 * 给 http(s) 响应补 CSP 头（file:// 不走这里，靠 index.html 里的 meta）。
 * 现在没有远程页面，留着是为了以后加"检查更新"之类时不用重新想一遍。
 */
export function applyCspHeaders() {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
        ],
      },
    });
  });
}

/**
 * 只允许 https + 白名单域名走系统浏览器。
 * 防止 file:// 、自定义协议、或者恶意域名借 shell.openExternal 打本地程序。
 */
export function openExternalSafely(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;

  const host = parsed.hostname.toLowerCase();
  const allowed = ALLOWED_EXTERNAL_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  if (!allowed) return false;

  shell.openExternal(parsed.toString());
  return true;
}

/**
 * 页面白名单：只有这两个页面算"我们自己的页面"。
 * 值同时是"页面身份"，IPC 层按身份授权——遮罩页不能调计时器，主窗口不能调遮罩通道。
 * 两层的桥已经隔离了，这里在服务端再隔离一次：桥被绕过也拿不到越权能力。
 */
const TRUSTED_PAGES = Object.freeze({
  'index.html': 'main',
  'mask.html': 'mask',
});

/**
 * 判断 IPC 调用来自哪个页面：'main' | 'mask' | null（不可信）。
 * 渲染进程一旦被 XSS 控制，这一层能挡住"任意读写文件"的越权调用。
 */
export function senderPage(event) {
  const frame = event && event.senderFrame;
  if (!frame) return null;

  try {
    const url = new URL(frame.url);
    if (url.protocol !== 'file:') return null;
    const name = url.pathname.split('/').pop() || '';
    return TRUSTED_PAGES[name] ?? null;
  } catch {
    return null;
  }
}

/** 只要来自我们自己的页面就算可信（具体能力再按页面身份细分） */
export function isTrustedSender(event) {
  return senderPage(event) !== null;
}
