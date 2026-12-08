/**
 * themes.js —— 主题清单（渲染进程与主进程共用）
 *
 * 这个文件不 import 任何东西：主进程要拿它校验 theme:set 的入参和窗口底色，
 * 渲染进程要拿它画设置页的色卡。两边的"有哪些主题"必须来自同一处，
 * 否则主进程会拒掉一个界面能选的主题。
 *
 * plate 里的四个颜色只用于设置页那块小色卡，不参与实际渲染——
 * 实际渲染的颜色全在 src/styles/themes.css。
 */

export const THEMES = Object.freeze([
  {
    key: 'dark',
    name: '夜珀',
    hint: '暖黑底，琥珀光',
    plate: { bg: '#08080b', glass: 'rgba(239,233,223,.14)', accent: '#ffcf99', dim: 'rgba(239,233,223,.22)' },
    windowBg: '#08080b',
  },
  {
    key: 'light',
    name: '日光',
    hint: '暖纸白，柔和阴影',
    plate: { bg: '#f2efe8', glass: 'rgba(255,255,255,.9)', accent: '#b06a2c', dim: 'rgba(33,29,24,.18)' },
    windowBg: '#f2efe8',
  },
  {
    key: 'dusk',
    name: '暮蓝',
    hint: '深蓝底，冷光',
    plate: { bg: '#0a1020', glass: 'rgba(180,205,255,.16)', accent: '#ffc286', dim: 'rgba(223,231,247,.2)' },
    windowBg: '#0a1020',
  },
  {
    key: 'sepia',
    name: '旧纸',
    hint: '羊皮纸底，墨褐字',
    plate: { bg: '#ece0c9', glass: 'rgba(255,250,238,.85)', accent: '#8f5a24', dim: 'rgba(45,36,25,.2)' },
    windowBg: '#ece0c9',
  },
  {
    key: 'noir',
    name: '墨黑',
    hint: '纯黑，只靠光分层',
    plate: { bg: '#000000', glass: 'rgba(245,245,245,.14)', accent: '#ffd79a', dim: 'rgba(245,245,245,.24)' },
    windowBg: '#000000',
  },
]);

export const DEFAULT_THEME = 'dark';

export const THEME_KEYS = Object.freeze(THEMES.map((t) => t.key));

/** 未知值一律退回默认主题：主题是显示偏好，不值得为它报错 */
export function normalizeTheme(value) {
  if (typeof value !== 'string') return DEFAULT_THEME;
  // 手改过 data.json、或者从别处粘贴过来的值常带空白，顺手容错一下
  const key = value.trim();
  return THEME_KEYS.includes(key) ? key : DEFAULT_THEME;
}

export function themeMeta(key) {
  return THEMES.find((t) => t.key === normalizeTheme(key));
}

/** 窗口底色。比 CSS 早一步生效，避免启动/拉伸时闪一下另一套主题的底色 */
export function themeBackground(key) {
  return themeMeta(key).windowBg;
}
