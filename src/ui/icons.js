/**
 * ui/icons.js —— 内联 SVG 图标
 *
 * 用 createElementNS 生成，不拼 HTML 字符串：项目的 CSP 不允许内联，
 * 而且静态测试会盯着 innerHTML 字面量。图标本身承担导航语义，
 * 文字退到 aria-label 和 data-tip 里。
 */
const NS = 'http://www.w3.org/2000/svg';

/** 每个图标一组路径/圆，24×24 网格，统一 1.5 描边 */
const SHAPES = {
  timer: [
    ['circle', { cx: 12, cy: 13, r: 8.5 }],
    ['path', { d: 'M12 8.5V13l3 2' }],
    ['path', { d: 'M9.5 2.5h5' }],
  ],
  tasks: [
    ['path', { d: 'M12 3.2 20.5 8 12 12.8 3.5 8 12 3.2Z' }],
    ['path', { d: 'M3.5 12.6 12 17.4l8.5-4.8' }],
    ['path', { d: 'M3.5 17 12 21.8 20.5 17' }],
  ],
  stats: [
    ['path', { d: 'M3 20.5h18' }],
    ['path', { d: 'M6.5 20.5v-6' }],
    ['path', { d: 'M11.5 20.5V6' }],
    ['path', { d: 'M16.5 20.5v-9' }],
  ],
  history: [
    ['path', { d: 'M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3 8.5' }],
    ['path', { d: 'M3 4.5v4h4' }],
    ['path', { d: 'M12 7.5V12l3 2' }],
  ],
  settings: [
    ['path', { d: 'M3.5 7h9' }],
    ['path', { d: 'M17 7h3.5' }],
    ['path', { d: 'M3.5 17h3' }],
    ['path', { d: 'M11 17h9.5' }],
    ['circle', { cx: 14.5, cy: 7, r: 2.2 }],
    ['circle', { cx: 9, cy: 17, r: 2.2 }],
  ],
};

/** 生成一枚图标。name 不存在时给一个空心圆，绝不让界面出现空白按钮 */
export function icon(name) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  for (const [tag, attrs] of SHAPES[name] || [['circle', { cx: 12, cy: 12, r: 8 }]]) {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    svg.append(node);
  }
  return svg;
}

/** 把导航按钮的文字换成图标；文字留在 data-tip / aria-label */
export function paintNavIcons(root = document) {
  root.querySelectorAll('.nav-item[data-page]').forEach((btn) => {
    const label = btn.dataset.tip || btn.textContent.trim();
    btn.textContent = '';
    btn.setAttribute('aria-label', label);
    btn.append(icon(btn.dataset.page));
  });
}
