import test from 'node:test';
import assert from 'node:assert/strict';
import { dueTasksToNotify, dueNotificationText, DUE_NOTIFY_LIMIT } from '../electron/due-reminders.js';

const NOW = Date.parse('2026-12-08T12:00:00+08:00');

const list = (id, extra = {}) => ({ id, name: id, deletedAt: null, archivedAt: null, ...extra });
const task = (id, dueDate, extra = {}) => ({
  id,
  listId: 'l1',
  title: id,
  status: 'todo',
  dueDate,
  deletedAt: null,
  priority: 'mid',
  order: 0,
  ...extra,
});

test('只挑今天到期或已逾期的未完成任务', () => {
  const r = dueTasksToNotify({
    now: NOW,
    lists: [list('l1')],
    tasks: [
      task('今天', '2026-12-08'),
      task('逾期', '2026-12-01'),
      task('将来', '2026-12-09'),
      task('无日期', null),
      task('已完成', '2026-12-08', { status: 'done' }),
      task('已删除', '2026-12-08', { deletedAt: 1 }),
    ],
  });
  assert.deepEqual(r.tasks.map((t) => t.id), ['逾期', '今天'], '逾期要排在今天前面');
  assert.equal(r.todayKey, '2026-12-08');
});

test('归档清单 / 已删清单里的任务不提醒', () => {
  const r = dueTasksToNotify({
    now: NOW,
    lists: [list('l1'), list('l2', { archivedAt: 1 }), list('l3', { deletedAt: 1 })],
    tasks: [
      task('正常', '2026-12-08'),
      task('归档', '2026-12-08', { listId: 'l2' }),
      task('已删清单', '2026-12-08', { listId: 'l3' }),
      task('孤儿', '2026-12-08', { listId: 'nope' }),
    ],
  });
  assert.deepEqual(r.tasks.map((t) => t.id), ['正常']);
});

test('同一天只提醒一次，第二天还在逾期会再提醒', () => {
  const notified = { 逾期: '2026-12-08', 今天: '2026-12-07' };
  const r = dueTasksToNotify({
    now: NOW,
    lists: [list('l1')],
    tasks: [task('逾期', '2026-12-01'), task('今天', '2026-12-08')],
  });
  // 这里没传 notified，先验证基线
  assert.equal(r.tasks.length, 2);

  const again = dueTasksToNotify({
    now: NOW,
    lists: [list('l1')],
    tasks: [task('逾期', '2026-12-01'), task('今天', '2026-12-08')],
    notified,
  });
  assert.deepEqual(again.tasks.map((t) => t.id), ['今天'], '今天这条昨天提醒过，今天该再提醒');

  const tomorrow = dueTasksToNotify({
    now: Date.parse('2026-12-09T09:00:00+08:00'),
    lists: [list('l1')],
    tasks: [task('逾期', '2026-12-01')],
    notified,
  });
  assert.deepEqual(tomorrow.tasks.map((t) => t.id), ['逾期']);
});

test('patch 把所有被挑中的任务都记成今天，避免同一批漏记', () => {
  const r = dueTasksToNotify({
    now: NOW,
    lists: [list('l1')],
    tasks: [task('a', '2026-12-01'), task('b', '2026-12-08')],
  });
  assert.deepEqual(r.patch, { a: '2026-12-08', b: '2026-12-08' });
});

test('通知文案：单条不啰嗦，多条截断', () => {
  assert.equal(dueNotificationText([]), null);
  assert.deepEqual(dueNotificationText([task('数学', '2026-12-08')]), {
    title: 'StudyDesk · 有 1 个任务到期',
    body: '数学 · 点开看「今天 · 全清单」',
  });

  const many = Array.from({ length: DUE_NOTIFY_LIMIT + 2 }, (_, i) => task(`任务${i}`, '2026-12-08'));
  const text = dueNotificationText(many);
  assert.equal(text.title, `StudyDesk · ${DUE_NOTIFY_LIMIT + 2} 个任务到期`);
  assert.ok(text.body.includes(`等 ${DUE_NOTIFY_LIMIT + 2} 项`));
  assert.ok(!text.body.includes('任务4'), '超出上限的标题不该塞进正文');
});

test('脏输入不炸：tasks / lists 不是数组时返回空结果', () => {
  const r = dueTasksToNotify({ now: NOW, tasks: null, lists: 'x' });
  assert.deepEqual(r.tasks, []);
  assert.deepEqual(r.patch, {});
});
