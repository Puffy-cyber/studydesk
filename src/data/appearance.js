/**
 * appearance.js —— 外观偏好的数据层（主进程 / 渲染进程 / 单测共用）
 *
 * 主题（dark/light/…）是成套的配色；这里管的是「在某一套主题之上，用户自己
 * 再拧的几个旋钮」：强调色、背景色、背景图、玻璃浓度与材质。
 *
 * 为什么是纯函数：设置要能从导入文件里读、能白名单清洗、能在首帧之前
 * 变成一串 CSS 变量塞进 argv，这三件事都不该依赖 DOM 或 electron。
 */

/** 四种玻璃质感。blur=0 表示不取景，直接实色 */
export const MATERIALS = Object.freeze([
  { key: 'liquid', name: '液态玻璃', hint: '中等模糊、边缘一道定向反光，背景带流动感', blur: 20, saturate: 1.35, brightness: 1.05, sheen: 0.09, rim: 0.1 },
  { key: 'frosted', name: '磨砂', hint: '强模糊、低饱和，背景只剩色块', blur: 36, saturate: 1.02, brightness: 1.0, sheen: 0.045, rim: 0.16 },
  { key: 'crystal', name: '通透', hint: '轻模糊、高饱和，背景几乎原样透出来', blur: 7, saturate: 1.65, brightness: 1.12, sheen: 0.18, rim: 0.22 },
  { key: 'solid', name: '实色', hint: '不取景，适合纯色底或不想被背景打扰时', blur: 0, saturate: 1, brightness: 1, sheen: 0.025, rim: 0.08 },
]);

/** 背景图上限：主进程已把图压到 1600px / JPEG 80，再留一倍余量 */
export const MAX_WALLPAPER_CHARS = 3_000_000;

/** glass 是主题默认浓度的百分比：100 = 跟随主题，0 = 全透，200 = 两倍厚 */
export const DEFAULT_APPEARANCE = Object.freeze({
  accent: null,
  bg: null,
  material: 'liquid',
  glass: 100,
  wallpaper: null,
  wallpaperDim: 35,
  wallpaperBlur: 0,
});

const HEX6 = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
const DATA_IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function clampInt(value, min, max, fallback) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function cleanHex(value) {
  if (typeof value !== 'string') return null;
  const m = HEX6.exec(value.trim());
  if (!m) return null;
  let hex = m[1].toLowerCase();
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  return `#${hex}`;
}

export function hexToRgb(hex) {
  const clean = cleanHex(hex);
  if (!clean) return null;
  return {
    r: parseInt(clean.slice(1, 3), 16),
    g: parseInt(clean.slice(3, 5), 16),
    b: parseInt(clean.slice(5, 7), 16),
  };
}

function rgbTriplet(hex) {
  const c = hexToRgb(hex);
  return c ? `${c.r}, ${c.g}, ${c.b}` : null;
}

function toHex(r, g, b) {
  const part = (n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

function mix(hexA, hexB, amount) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a || !b) return hexA;
  return toHex(
    a.r + (b.r - a.r) * amount,
    a.g + (b.g - a.g) * amount,
    a.b + (b.b - a.b) * amount,
  );
}

/** 相对亮度，用来决定「按钮上的字」是深还是浅 */
function luminance(hex) {
  const c = hexToRgb(hex);
  if (!c) return 0;
  const channel = (v) => {
    const n = v / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

export function materialOf(key) {
  return MATERIALS.find((m) => m.key === key) || MATERIALS[0];
}

/** 只保留已知字段，全部钳到合法范围；未知字段一律丢弃 */
export function sanitizeAppearance(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const wallpaper = typeof src.wallpaper === 'string'
    && src.wallpaper.length <= MAX_WALLPAPER_CHARS
    && DATA_IMAGE.test(src.wallpaper)
    ? src.wallpaper
    : null;

  return {
    accent: cleanHex(src.accent),
    bg: cleanHex(src.bg),
    material: materialOf(src.material).key,
    glass: clampInt(src.glass, 0, 200, DEFAULT_APPEARANCE.glass),
    wallpaper,
    wallpaperDim: clampInt(src.wallpaperDim, 0, 80, DEFAULT_APPEARANCE.wallpaperDim),
    wallpaperBlur: clampInt(src.wallpaperBlur, 0, 24, DEFAULT_APPEARANCE.wallpaperBlur),
  };
}

/** applyAppearance 会先清掉这些变量，避免「关掉强调色却残留旧值」 */
export const MANAGED_VARS = Object.freeze([
  '--glass-blur', '--glass-rim', '--glass-sheen', '--glass-multiplier',
  '--wallpaper-image', '--wallpaper-on', '--wallpaper-dim', '--wallpaper-blur',
  '--warm', '--warm-rgb', '--warm-soft', '--warm-deep',
  '--lit', '--lit-rgb', '--data-strong', '--data-strong-rgb',
  '--accent', '--amber', '--amber-rgb', '--amber-deep', '--on-warm',
  '--bg', '--bg-rgb',
]);

/**
 * 外观 → 一串 CSS 自定义属性。
 * 颜色值尽量引用主题里的 --*-rgb 三元组，这样换主题时材质仍然协调。
 * @returns {Record<string, string>}
 */
export function appearanceCssVars(raw) {
  const a = sanitizeAppearance(raw);
  const m = materialOf(a.material);
  const vars = {};

  vars['--glass-blur'] = m.blur > 0
    ? `blur(${m.blur}px) saturate(${m.saturate}) brightness(${m.brightness})`
    : 'none';
  vars['--glass-rim'] = `rgba(var(--paper-rgb), ${m.rim})`;
  vars['--glass-sheen'] = `linear-gradient(118deg, rgba(var(--spec-rgb), ${m.sheen}) 0%, rgba(var(--spec-rgb), 0) 28%, rgba(var(--spec-rgb), 0) 72%, rgba(var(--photon-rgb), ${(m.sheen * 0.5).toFixed(3)}) 100%)`;
  vars['--glass-multiplier'] = String(a.glass / 100);
  vars['--wallpaper-dim'] = (a.wallpaperDim / 100).toFixed(2);
  vars['--wallpaper-blur'] = `${a.wallpaperBlur}px`;
  vars['--wallpaper-on'] = a.wallpaper ? '1' : '0';
  if (a.wallpaper) vars['--wallpaper-image'] = `url("${a.wallpaper}")`;

  if (a.accent) {
    const rgb = rgbTriplet(a.accent);
    const soft = mix(a.accent, '#ffffff', 0.28);
    const deep = mix(a.accent, '#000000', 0.32);
    vars['--warm'] = a.accent;
    vars['--warm-rgb'] = rgb;
    vars['--warm-soft'] = soft;
    vars['--warm-deep'] = deep;
    vars['--lit'] = a.accent;
    vars['--lit-rgb'] = rgb;
    vars['--data-strong'] = a.accent;
    vars['--data-strong-rgb'] = rgb;
    vars['--accent'] = a.accent;
    vars['--amber'] = a.accent;
    vars['--amber-rgb'] = rgb;
    vars['--amber-deep'] = deep;
    vars['--on-warm'] = luminance(a.accent) > 0.55 ? '#241a10' : '#fff8ee';
  }

  if (a.bg) {
    vars['--bg'] = a.bg;
    vars['--bg-rgb'] = rgbTriplet(a.bg);
  }

  return vars;
}

/** 窗口底色：用户自定义背景色优先，否则用主题自己的底色 */
export function appearanceBackground(raw, themeBackgroundValue) {
  const a = sanitizeAppearance(raw);
  return a.bg || themeBackgroundValue;
}
