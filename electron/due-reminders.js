/**
 * due-reminders.js —— 任务到期提醒的判定（纯函数，可单测）
 *
 * 和「学习提醒」分开：那边是按时间窗弹全屏遮罩，这边只是到期的任务
 * 该被看见一眼，所以走系统通知，不抢焦点、不打断正在计时的人。
 *
 * 去重按「任务 + 日期」记：同一条任务今天提醒过就不再提醒；
 * 明天它还在逾期名单里，会重新提醒一次——这正是逾期该有的样子。
 */
import { dateKey } from '../src/data/day.js';

/** 通知正文最多列几条，剩下用「等 N 项」带过 */
export const DUE_NOTIFY_LIMIT = 3;

/**
 * @param {object} input
 * @param {Array}  input.tasks
 * @param {Array}  input.lists
 * @param {number} [input.now]
 * @param {object} [input.notified]  { taskId: 'YYYY-MM-DD' }
 * @returns {{ todayKey: string, tasks: Array, patch: object }}
 */
export function dueTasksToNotify({ tasks = [], lists = [], now = Date.now(), notified = {} } = {}) {
  const todayKey = dateKey(now);
  const visible = new Set(
    (Array.isArray(lists) ? lists : [])
      .filter((l) => l && l.deletedAt == null && l.archivedAt == null)
      .map((l) => l.id),
  );

  const due = (Array.isArray(tasks) ? tasks : []).filter(
    (t) => t
      && t.deletedAt == null
      && t.status !== 'done'
      && typeof t.dueDate === 'string'
      && t.dueDate <= todayKey
      && visible.has(t.listId)
      && notified[t.id] !== todayKey,
  );

  // 先按截止日期，再按优先级，最急的排前面
  const weight = { high: 0, mid: 1, low: 2 };
  due.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) ||
      (weight[a.priority] ?? 1) - (weight[b.priority] ?? 1) ||
      (a.order ?? 0) - (b.order ?? 0),
  );

  const patch = {};
  for (const task of due) patch[task.id] = todayKey;
  return { todayKey, tasks: due, patch };
}

/** 通知文案：短、能一眼看出是什么事 */
export function dueNotificationText(tasks) {
  const count = tasks.length;
  if (count === 0) return null;
  const names = tasks.slice(0, DUE_NOTIFY_LIMIT).map((t) => t.title);
  const rest = count > DUE_NOTIFY_LIMIT ? ` 等 ${count} 项` : '';
  return {
    title: count === 1 ? 'StudyDesk · 有 1 个任务到期' : `StudyDesk · ${count} 个任务到期`,
    body: `${names.join('、')}${rest} · 点开看「今天 · 全清单」`,
  };
}
