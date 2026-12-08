/**
 * ui/tooltip.js —— 唯一一处解释性文字的出口
 *
 * 界面上凡是"不写就看不懂"的地方挂一个 ? 标记（data-tip），
 * 文字只在悬停 / 键盘聚焦时出现。图形和数值本身不进 tooltip。
 */
export function mountTooltip() {
  const tip = document.getElementById('tooltip');
  if (!tip) return { destroy() {} };

  let current = null;

  function place(target) {
    const r = target.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    let x;
    let y;

    if (target.classList.contains('nav-item') || r.top < 90) {
      // 侧栏只有 84px 宽；页面顶部的标记上方也没有空间，一律往右放
      x = r.right + 12;
      y = r.top + r.height / 2 - h / 2;
    } else {
      x = r.left + r.width / 2 - w / 2;
      y = r.top - h - 9;
      if (y < 8) y = r.bottom + 9;
    }

    tip.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
    tip.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`;
  }

  function show(target) {
    const text = target.dataset.tip;
    if (!text) return;
    current = target;
    tip.textContent = text;
    tip.hidden = false;
    place(target);
    // 同步加可见类：依赖 rAF 会跟随后到达的 pointerout 抢时序，偶发不显示
    tip.classList.add('is-visible');
  }

  function hide(target) {
    if (target && current !== target) return;
    current = null;
    tip.classList.remove('is-visible');
    // 等淡出结束再真正隐藏，避免下次出现时闪烁
    setTimeout(() => {
      if (!current) tip.hidden = true;
    }, 180);
  }

  function onOver(event) {
    const target = event.target instanceof Element ? event.target.closest('[data-tip]') : null;
    if (target && target !== current) show(target);
  }

  function onOut(event) {
    const target = event.target instanceof Element ? event.target.closest('[data-tip]') : null;
    if (!target) return;
    const next = event.relatedTarget instanceof Element ? event.relatedTarget.closest('[data-tip]') : null;
    if (next === target) return;

    // 合成事件（CDP / 某些触控）的 relatedTarget 会是 null，但指针其实还在元素上；
    // 用坐标复核一次，避免刚显示就被自己关掉。
    if (!event.relatedTarget && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      const r = target.getBoundingClientRect();
      if (
        event.clientX >= r.left && event.clientX <= r.right &&
        event.clientY >= r.top && event.clientY <= r.bottom
      ) return;
    }
    hide(target);
  }

  document.addEventListener('pointerover', onOver);
  document.addEventListener('pointerout', onOut);
  document.addEventListener('focusin', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-tip]') : null;
    if (target) show(target);
  });
  document.addEventListener('focusout', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-tip]') : null;
    if (target) hide(target);
  });
  window.addEventListener('scroll', () => hide(current), true);

  return {
    destroy() {
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerout', onOut);
    },
  };
}
