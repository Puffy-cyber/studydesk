/**
 * appearance.js —— 渲染进程里的外观应用器
 *
 * 首帧之前 theme-boot.js 已经把「不含背景图」的一串 CSS 变量写到 <html> 上
 * （背景图是 base64，塞不进 argv，所以启动后由 get() 补上）。
 * 这里负责两件事：拿到完整配置后重新应用一次，以及订阅主进程的变更广播。
 */
import { MANAGED_VARS, appearanceCssVars, sanitizeAppearance, DEFAULT_APPEARANCE } from '../data/appearance.js';

let current = sanitizeAppearance(DEFAULT_APPEARANCE);

/** 先清后写：关掉强调色 / 换材质时不会残留上一次的变量 */
export function applyAppearance(raw, root = document.documentElement) {
  current = sanitizeAppearance(raw);
  for (const name of MANAGED_VARS) root.style.removeProperty(name);
  const vars = appearanceCssVars(current);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  return { ...current };
}

export function getAppearance() {
  return { ...current };
}

export function mountAppearance({ bridge }) {
  if (!bridge || !bridge.appearance) return { destroy() {} };

  const unsubscribe = bridge.appearance.onChange((next) => applyAppearance(next));

  // 背景图只在 IPC 里传，拿到后补一次；失败就保留首帧那套（不影响使用）
  bridge.appearance.get()
    .then((res) => { if (res && res.ok) applyAppearance(res.data); })
    .catch(() => {});

  return { destroy: unsubscribe };
}
