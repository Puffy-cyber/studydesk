/**
 * ui/lens.js —— 跟随光标的光学透镜
 *
 * 参考 ruiqichenbiec/design-systems 的 Lens 材质规则，用 DOM 实现轻量版：
 *   - 中心通透，只有一圈细窄的定向反光和宽而弱的环境反射（不画粗亮边）
 *   - 透镜内部是下方图形的 2.6× 放大克隆，细节只在"透过玻璃看"时出现
 *   - 光表达状态：整页有一团跟着指针走的极弱暖光，不做为装饰图案
 *   - 弹簧跟随（lerp），prefers-reduced-motion 下退化为直接跟随
 *
 * 图形元素把说明写在 data-detail 上，由透镜右下角的芯片显示；
 * 这样页面平时没有解释文字，需要时才出现。
 */
const DEFAULT_SIZE = 168;
const DEFAULT_ZOOM = 2.6;
const DEFAULT_LERP = 0.18;

export function mountLens() {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const lens = document.createElement('div');
  lens.className = 'optical-lens';
  lens.setAttribute('aria-hidden', 'true');

  const magnified = document.createElement('div');
  magnified.className = 'lens-magnified';

  const detail = document.createElement('div');
  detail.className = 'lens-detail';
  detail.hidden = true;

  lens.append(magnified, detail);
  document.body.append(lens);

  /** 当前激活的图形区 */
  let area = null;
  let source = null;
  let areaRect = null;
  let zoom = DEFAULT_ZOOM;
  let size = DEFAULT_SIZE;

  let mouseX = 0;
  let mouseY = 0;
  let lensX = 0;
  let lensY = 0;
  let frame = 0;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  /** 重建放大用的克隆。图形重绘后下一次进入会重新克隆，不会拿旧帧放大 */
  function rebuildClone() {
    magnified.replaceChildren();
    if (!source) return;

    const clone = source.cloneNode(true);
    // 克隆体会带出原 DOM 的 id，必须清掉，否则页面里出现重复 ID
    clone.removeAttribute('id');
    clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
    clone.querySelectorAll('[data-lens]').forEach((node) => node.removeAttribute('data-lens'));

    const w = source.scrollWidth || source.getBoundingClientRect().width;
    const h = source.scrollHeight || source.getBoundingClientRect().height;
    clone.style.position = 'absolute';
    clone.style.left = '0px';
    clone.style.top = '0px';
    clone.style.width = `${w}px`;
    clone.style.height = `${h}px`;
    clone.style.transformOrigin = '0 0';
    clone.style.pointerEvents = 'none';

    magnified.append(clone);
    return clone;
  }

  let clone = null;

  function tick() {
    if (!area || !areaRect) return;

    const targetX = mouseX - areaRect.left;
    const targetY = mouseY - areaRect.top;
    const factor = reduceMotion ? 1 : DEFAULT_LERP;
    lensX += (targetX - lensX) * factor;
    lensY += (targetY - lensY) * factor;

    lens.style.left = `${areaRect.left + lensX}px`;
    lens.style.top = `${areaRect.top + lensY}px`;

    if (clone) {
      clone.style.transform = `scale(${zoom})`;
      clone.style.left = `${size / 2 - lensX * zoom}px`;
      clone.style.top = `${size / 2 - lensY * zoom}px`;
    }

    frame = requestAnimationFrame(tick);
  }

  function onEnter(event) {
    if (event.pointerType && event.pointerType !== 'mouse') return;
    const next = event.currentTarget;
    area = next;
    source = next.querySelector('[data-lens-source]') || next.firstElementChild;
    if (!source) return;

    areaRect = next.getBoundingClientRect();
    zoom = clamp(Number(next.dataset.lensZoom) || DEFAULT_ZOOM, 1.2, 4);
    size = DEFAULT_SIZE;
    lens.style.setProperty('--lens-size', `${size}px`);

    // 从指针当前位置起步，避免第一次进入时从左上角飞过来
    mouseX = event.clientX;
    mouseY = event.clientY;
    lensX = mouseX - areaRect.left;
    lensY = mouseY - areaRect.top;

    clone = rebuildClone();
    lens.classList.add('is-active');
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(tick);
  }

  function onMove(event) {
    if (!area || !areaRect) return;
    mouseX = event.clientX;
    mouseY = event.clientY;

    const hit = event.target instanceof Element ? event.target.closest('[data-detail]') : null;
    if (hit && hit.dataset.detail) {
      detail.textContent = hit.dataset.detail;
      detail.hidden = false;
    } else {
      detail.hidden = true;
    }
  }

  function onLeave() {
    area = null;
    source = null;
    areaRect = null;
    clone = null;
    detail.hidden = true;
    lens.classList.remove('is-active');
    cancelAnimationFrame(frame);
  }

  document.querySelectorAll('[data-lens]').forEach((node) => {
    node.addEventListener('pointerenter', onEnter);
    node.addEventListener('pointermove', onMove);
    node.addEventListener('pointerleave', onLeave);
  });

  // 整页暖光：只写两个 CSS 变量，不新增覆盖层，也不会挡住任何点击
  if (!reduceMotion) {
    window.addEventListener('pointermove', (event) => {
      document.documentElement.style.setProperty('--px', `${event.clientX}px`);
      document.documentElement.style.setProperty('--py', `${event.clientY}px`);
    }, { passive: true });
  }

  return {
    /** 图形重绘后可调用：让下一次进入拿到新克隆 */
    invalidate() {
      onLeave();
    },
    destroy() {
      onLeave();
      lens.remove();
    },
  };
}
