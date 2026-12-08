/**
 * wheel.js —— 表单控件的滚轮决策（纯函数，可单测）
 *
 * Chromium 的 number / time / date / select 控件在滚轮经过时会直接改值，
 * 高分辨率触控板一次轻扫能发几十个 wheel 事件，于是「设个时间」一滚就
 * 跳掉十几分钟。两条规矩：
 *   1. 只有**已聚焦**的控件才允许滚轮改值（没聚焦时滚轮应该滚页面）；
 *   2. 改值要节流：既限制两次之间的最小间隔，也要求累计位移够一个刻度。
 *
 * 把判断和 DOM 分开，是为了能用 node --test 直接测边界。
 */

/** 两次生效之间至少隔这么久：一次物理滚轮大约会发 3~8 个事件 */
export const WHEEL_MIN_INTERVAL_MS = 160;

/** 累计 |deltaY| 达到这个量才算「一格」。标准滚轮一格是 100，触控板是碎步 */
export const WHEEL_DELTA_THRESHOLD = 60;

/**
 * @param {object} input
 * @param {boolean} input.focused     控件是不是当前焦点
 * @param {number}  input.now         当前时间（ms）
 * @param {number}  input.lastAt      上一次放行的时刻
 * @param {number}  input.deltaY      本次滚轮位移
 * @param {number}  input.accumulated 之前被拦下的累计位移
 * @param {number} [input.minInterval]
 * @param {number} [input.threshold]
 * @returns {{ block: boolean, accumulated: number, record: boolean }}
 *   block=true 要 preventDefault；record=true 表示本次放行，应记下时刻。
 */
export function wheelDecision(input) {
  const {
    focused,
    now,
    lastAt = 0,
    deltaY = 0,
    accumulated = 0,
    minInterval = WHEEL_MIN_INTERVAL_MS,
    threshold = WHEEL_DELTA_THRESHOLD,
  } = input;

  if (!focused) return { block: true, accumulated: 0, record: false };

  const next = accumulated + Math.abs(Number.isFinite(deltaY) ? deltaY : 0);
  if (now - lastAt < minInterval || next < threshold) {
    return { block: true, accumulated: next, record: false };
  }
  return { block: false, accumulated: 0, record: true };
}
