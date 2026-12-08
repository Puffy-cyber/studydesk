/**
 * wheel-guard.js —— 让「设置时间」的滚轮慢下来
 *
 * 时间 / 数字 / 日期 / 下拉控件在 Chromium 里滚轮经过就会改值，而且改得飞快。
 * 这里在捕获阶段拦一道：
 *   - 未聚焦：拦下改值，把这一段滚动交给真正能滚的祖先（.main 等），
 *     所以把鼠标停在输入框上滚页面依旧正常，不会「卡住」；
 *   - 已聚焦：累计够一格 + 距上次超过 160ms 才放行一次原生改值。
 *
 * Ctrl + 滚轮是浏览器缩放，不碰。
 */
import { wheelDecision } from '../data/wheel.js';

const VALUE_TYPES = new Set([
  'number', 'time', 'date', 'datetime-local', 'month', 'week',
]);

function isValueControl(el) {
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'select') return true;
  if (tag !== 'input') return false;
  return VALUE_TYPES.has((el.type || '').toLowerCase());
}

/** 找最近一个真的能纵向滚动的祖先：没聚焦时把滚轮还给它 */
function scrollableAncestor(el) {
  let node = el.parentElement;
  while (node) {
    const style = window.getComputedStyle(node);
    const scrollable = /(auto|scroll)/.test(style.overflowY);
    if (scrollable && node.scrollHeight > node.clientHeight + 1) return node;
    node = node.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}

export function mountWheelGuard() {
  let lastAt = 0;
  let accumulated = 0;
  let lastTarget = null;

  function onWheel(event) {
    if (event.ctrlKey || event.metaKey) return;

    const target = event.target instanceof Element ? event.target.closest('input, select') : null;
    if (!isValueControl(target)) return;

    const focused = document.activeElement === target;
    if (lastTarget !== target) accumulated = 0;
    lastTarget = target;

    const now = Date.now();
    const decision = wheelDecision({ focused, now, lastAt, deltaY: event.deltaY, accumulated });
    accumulated = decision.accumulated;
    if (decision.record) lastAt = now;

    if (decision.block) {
      event.preventDefault();
      // 没聚焦时不要把页面滚动一并吃掉
      if (!focused) scrollableAncestor(target).scrollTop += event.deltaY;
    }
  }

  document.addEventListener('wheel', onWheel, { passive: false, capture: true });
  return {
    destroy() {
      document.removeEventListener('wheel', onWheel, { capture: true });
    },
  };
}
