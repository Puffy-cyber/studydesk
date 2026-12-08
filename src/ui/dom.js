/**
 * ui/dom.js —— DOM 小工具
 *
 * 规矩：全项目禁用直接写 HTML 的几个口子（给 innerHTML 赋值、
 * insertAdjacent 系列、document 的 write 方法）。
 * 用户能输入的文字（语录、备注）都要走 textContent，
 * 否则一个带 onerror 的 img 标签就能在渲染进程里执行脚本。
 * 这条有静态测试盯着（tests/ipc-channels.test.js），注释里别写那些字面量。
 */

/** 按 id 取元素。比 document.getElementById 短，且缺失时错误信息更早暴露 */
export function $(id) {
  return document.getElementById(id);
}

/**
 * 造一个元素。
 * el('div', 'check is-ok') / el('span', '', '文字')
 */
export function el(tag, className = '', text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = String(text);
  return node;
}

/**
 * 绑定到某个 banner 元素的"提示条控制器"。
 * 每一步单独用一个 banner，互不覆盖：计时页的提示不该出现在设置页上。
 */
export function createBanner(target) {
  if (!target) return () => {};

  return function showBanner(text, tone = 'warn') {
    if (!text) {
      target.hidden = true;
      target.textContent = '';
      return;
    }
    target.hidden = false;
    target.textContent = text;
    target.className = `banner is-${tone}`;
  };
}
