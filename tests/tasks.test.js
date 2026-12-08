import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createStorage } from '../electron/storage.js';
import { createTaskStore, nextRepeatDate, MAX_TITLE_LEN, MAX_ESTIMATE_MIN } from '../electron/tasks.js';
import { taskTotals } from '../src/data/aggregate.js';

/** 每个用例一份独立目录 + 可控时钟 */
async function makeStore(nowRef = { at: Date.parse('2026-12-08T12:00:00+08:00') }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studydesk-task-'));
  const storage = createStorage({ dir, now: () => nowRef.at });
  await storage.init();
  const store = createTaskStore({ storage, now: () => nowRef.at });
  return { dir, storage, store, nowRef, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

const at = (h, m = 0) => Date.parse(`2026-12-08T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+08:00`);

async function seed(h) {
  const { list } = await h.store.createList({ name: '考研' });
  return list;
}

/* ---------------- 清单 ---------------- */

test('清单：不填名字就用「任务清单 #序号 · MM-DD」，填了就尊重填的', async () => {
  const h = await makeStore();
  try {
    const auto = await h.store.createList({});
    assert.equal(auto.list.name, '任务清单 #1 · 12-08');
    assert.equal(auto.list.autoNamed, true);

    const named = await h.store.createList({ name: '  英语  ' });
    assert.equal(named.list.name, '英语', '首尾空白要被修掉');
    assert.equal(named.list.autoNamed, false);
  } finally {
    await h.cleanup();
  }
});

test('清单：改名后 autoNamed 变 false，归档/恢复只动 archivedAt', async () => {
  const h = await makeStore();
  try {
    const { list } = await h.store.createList({});
    const renamed = await h.store.updateList({ id: list.id, name: '线代' });
    assert.equal(renamed.list.name, '线代');
    assert.equal(renamed.list.autoNamed, false);

    const archived = await h.store.updateList({ id: list.id, archived: true });
    assert.ok(Number.isFinite(archived.list.archivedAt));
    assert.equal(archived.lists.length, 0, '归档清单默认不出现在 board 里');
    assert.equal(archived.archivedLists, 1);

    const shown = h.store.board({ includeArchived: true });
    assert.equal(shown.lists.length, 1, '勾「显示已归档」后要能看到');

    const restored = await h.store.updateList({ id: list.id, archived: false });
    assert.equal(restored.list.archivedAt, null);
  } finally {
    await h.cleanup();
  }
});

/* ---------------- 任务 ---------------- */

test('任务：默认值（中优先级、不重复、未估时），order 按 1000 递增', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const a = await h.store.createTask({ listId: list.id, title: '背单词' });
    const b = await h.store.createTask({ listId: list.id, title: '做真题' });

    assert.equal(a.task.priority, 'mid');
    assert.equal(a.task.repeat, 'none');
    assert.equal(a.task.estimateMin, 0);
    assert.equal(a.task.dueDate, null);
    assert.equal(a.task.status, 'todo');
    assert.ok(b.task.order > a.task.order, '同清单里新任务排在后面');
  } finally {
    await h.cleanup();
  }
});

test('任务：标题为空/超长、预估超一天、假日期、未知优先级都被拒', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const base = { listId: list.id, title: 'x' };

    await assert.rejects(() => h.store.createTask({ listId: list.id, title: '   ' }), /不能为空/);
    await assert.rejects(
      () => h.store.createTask({ ...base, title: 'x'.repeat(MAX_TITLE_LEN + 1) }),
      /最多/,
    );
    await assert.rejects(() => h.store.createTask({ ...base, estimateMin: MAX_ESTIMATE_MIN + 1 }), /最多/);
    await assert.rejects(() => h.store.createTask({ ...base, dueDate: '2026-02-30' }), /真实存在/);
    await assert.rejects(() => h.store.createTask({ ...base, dueDate: '2026/12/08' }), /YYYY-MM-DD/);
    await assert.rejects(() => h.store.createTask({ ...base, priority: 'urgent' }), /优先级/);
    await assert.rejects(() => h.store.createTask({ ...base, repeat: 'hourly' }), /重复规则/);

    assert.equal(h.store.board().tasks.length, 0, '校验失败不能留下半条任务');
  } finally {
    await h.cleanup();
  }
});

test('任务：改只动传进来的字段，不传的保持不变', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const { task } = await h.store.createTask({
      listId: list.id,
      title: '线代',
      estimateMin: 45,
      dueDate: '2026-12-10',
      priority: 'high',
    });

    h.nowRef.at = at(13);
    const res = await h.store.updateTask({ id: task.id, title: '线代第三章' });

    assert.equal(res.task.title, '线代第三章');
    assert.equal(res.task.estimateMin, 45, '没传预估就不该被清成 0');
    assert.equal(res.task.dueDate, '2026-12-10');
    assert.equal(res.task.priority, 'high');
    assert.ok(res.task.updatedAt > task.updatedAt);

    const cleared = await h.store.updateTask({ id: task.id, dueDate: null });
    assert.equal(cleared.task.dueDate, null);
  } finally {
    await h.cleanup();
  }
});

test('任务：子步骤保留前端带来的 id，勾上时补 doneAt', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const { task } = await h.store.createTask({
      listId: list.id,
      title: '写论文',
      steps: [{ id: 's1', text: '列提纲' }, { text: '写引言' }],
    });

    assert.equal(task.steps.length, 2);
    assert.equal(task.steps[0].id, 's1');
    assert.equal(task.steps[0].done, false);
    assert.ok(task.steps[1].id, '没带 id 的步骤要补一个');

    h.nowRef.at = at(14);
    const res = await h.store.updateTask({
      id: task.id,
      steps: task.steps.map((s) => (s.id === 's1' ? { ...s, done: true, doneAt: null } : s)),
    });

    assert.equal(res.task.steps[0].done, true);
    assert.equal(res.task.steps[0].doneAt, at(14), 'doneAt 由主进程补，不信前端传的值');
    assert.equal(res.task.steps[1].done, false);
  } finally {
    await h.cleanup();
  }
});

/* ---------------- 完成与重复 ---------------- */

test('完成：勾上写 doneAt，取消完成清掉', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const { task } = await h.store.createTask({ listId: list.id, title: '一章' });

    h.nowRef.at = at(15);
    const done = await h.store.complete({ id: task.id });
    assert.equal(done.task.status, 'done');
    assert.equal(done.task.doneAt, at(15));
    assert.equal(done.nextTask, null, '不重复的任务不该生成下一条');

    const undone = await h.store.complete({ id: task.id, done: false });
    assert.equal(undone.task.status, 'todo');
    assert.equal(undone.task.doneAt, null);
  } finally {
    await h.cleanup();
  }
});

test('重复（每天）：完成时生成下一条，日期 +1、步骤重置、原任务留着当记录', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const { task } = await h.store.createTask({
      listId: list.id,
      title: '背单词',
      repeat: 'daily',
      dueDate: '2026-12-08',
      steps: [{ text: 'List 1' }],
    });

    const res = await h.store.complete({ id: task.id });

    assert.equal(res.task.status, 'done', '原来那条要保持完成状态');
    assert.ok(res.task.recurredTo, '要记下后续那条的 id');
    assert.equal(res.nextTask.dueDate, '2026-12-09');
    assert.equal(res.nextTask.status, 'todo');
    assert.equal(res.nextTask.repeat, 'daily');
    assert.equal(res.nextTask.recurredFrom, task.id);
    assert.equal(res.nextTask.steps[0].done, false, '新一次的子步骤要从头做');
    assert.equal(res.nextTask.steps[0].text, 'List 1');
    assert.notEqual(res.nextTask.steps[0].id, task.steps[0].id, '步骤 id 要换，否则勾选状态会串');

    assert.equal(h.store.board().tasks.length, 2);
  } finally {
    await h.cleanup();
  }
});

test('重复：同一条重复点完成不会生成两条下一条（幂等）', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const { task } = await h.store.createTask({ listId: list.id, title: '跑步', repeat: 'daily' });

    await h.store.complete({ id: task.id });
    await h.store.complete({ id: task.id });

    assert.equal(h.store.board().tasks.length, 2, '一条原任务 + 一条下一条');
  } finally {
    await h.cleanup();
  }
});

test('重复日期：工作日跳过周末，落下的次数会补到不早于今天', () => {
  // 2026-12-11 是周五
  assert.equal(nextRepeatDate('2026-12-11', 'weekdays', '2026-12-11'), '2026-12-14');
  assert.equal(nextRepeatDate('2026-12-11', 'daily', '2026-12-11'), '2026-12-12');
  assert.equal(nextRepeatDate('2026-12-08', 'weekly', '2026-12-08'), '2026-12-15');
  // 12-01 的任务拖到 12-08 才完成：下一条应当是 12-09，而不是已经过期的 12-02
  assert.equal(nextRepeatDate('2026-12-01', 'daily', '2026-12-08'), '2026-12-09');
  assert.equal(nextRepeatDate('2026-12-01', 'none', '2026-12-08'), null);

  // 隔了好几年才完成也不能靠循环硬试：结果必须落在今天之后
  assert.equal(nextRepeatDate('2023-01-01', 'daily', '2026-12-08'), '2026-12-09');
  const weekly = nextRepeatDate('2023-01-01', 'weekly', '2026-12-08');
  assert.ok(weekly > '2026-12-08' && weekly <= '2026-12-15', `weekly 落点不对：${weekly}`);
});

test('每月重复：按原始日号往后跳，月末自动钳到当月最后一天', () => {
  assert.equal(nextRepeatDate('2026-12-08', 'monthly', '2026-12-08'), '2027-01-08');
  // 1/31 的月度任务：2 月只有 28 天，下一条落在 2/28，但 3 月要回到 31
  assert.equal(nextRepeatDate('2026-01-31', 'monthly', '2026-01-31'), '2026-02-28');
  assert.equal(nextRepeatDate('2026-01-31', 'monthly', '2026-02-28'), '2026-03-31');
  // 拖了半年才完成：不能生成一条已经过期的
  const late = nextRepeatDate('2026-01-31', 'monthly', '2026-07-15');
  assert.ok(late > '2026-07-15' && late.endsWith('-31'), `落点不对：${late}`);
});

test('隔 N 天：累计到最近的将来那次，N 被钳在 2..30', () => {
  assert.equal(nextRepeatDate('2026-12-08', 'everyN', '2026-12-08', 3), '2026-12-11');
  assert.equal(nextRepeatDate('2026-12-08', 'everyN', '2026-12-09', 3), '2026-12-11');
  assert.equal(nextRepeatDate('2026-12-08', 'everyN', '2026-12-20', 3), '2026-12-23');
  // 脏 N：0/负数按最小值 2，超大按 30
  assert.equal(nextRepeatDate('2026-12-08', 'everyN', '2026-12-08', 0), '2026-12-10');
  assert.equal(nextRepeatDate('2026-12-08', 'everyN', '2026-12-08', 999), '2027-01-07');
});

test('重复规则写进任务：everyN 存 N，其它规则不存', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const every = await h.store.createTask({ listId: list.id, title: '背单词', repeat: 'everyN', repeatEvery: 4 });
    assert.equal(every.task.repeatEvery, 4);

    const monthly = await h.store.createTask({ listId: list.id, title: '交房租', repeat: 'monthly' });
    assert.equal(monthly.task.repeatEvery, 0);

    await assert.rejects(
      () => h.store.createTask({ listId: list.id, title: 'x', repeat: 'everyN', repeatEvery: 1 }),
      /N 要在/,
    );

    // 改成 everyN 但不给 N：用默认的 2，而不是留个 0 以后算不出来
    const res = await h.store.updateTask({ id: monthly.task.id, repeat: 'everyN' });
    assert.equal(res.task.repeatEvery, 2);
  } finally {
    await h.cleanup();
  }
});

/* ---------------- 排序 / 删除 ---------------- */

test('拖拽：把第三条拖到第一条前面，顺序真的变了', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const a = (await h.store.createTask({ listId: list.id, title: 'A' })).task;
    const b = (await h.store.createTask({ listId: list.id, title: 'B' })).task;
    const c = (await h.store.createTask({ listId: list.id, title: 'C' })).task;

    const res = await h.store.move({ id: c.id, beforeId: a.id });
    assert.deepEqual(res.tasks.map((t) => t.title), ['C', 'A', 'B']);

    // 拖到最后
    const tail = await h.store.move({ id: c.id, beforeId: null });
    assert.deepEqual(tail.tasks.map((t) => t.title), ['A', 'B', 'C']);

    // order 仍是递增的整数，不靠小数夹缝
    for (const t of tail.tasks) assert.ok(Number.isInteger(t.order));
    assert.ok(b.order > 0);
  } finally {
    await h.cleanup();
  }
});

test('删除：软删留墓碑，board 里消失但文件里还在', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const { task } = await h.store.createTask({ listId: list.id, title: '要删的' });
    await h.store.removeTask({ id: task.id });

    assert.equal(h.store.board().tasks.length, 0);

    const raw = JSON.parse(await fs.readFile(h.storage.paths.data, 'utf8'));
    const tomb = raw.tasks.find((t) => t.id === task.id);
    assert.ok(tomb, '任务不能真的从文件里消失');
    assert.ok(Number.isFinite(tomb.deletedAt));
  } finally {
    await h.cleanup();
  }
});

test('自动归档：全部完成且超过 30 天才归档；刚完成的、还有未完成的都不动', async () => {
  const h = await makeStore();
  try {
    const oldList = (await h.store.createList({ name: '上学期' })).list;
    const oldTask = (await h.store.createTask({ listId: oldList.id, title: '早就做完的' })).task;
    await h.store.complete({ id: oldTask.id });

    // 推到 20 天后：再完成一批，让它们和"上学期"拉开时间差
    h.nowRef.at += 20 * 86_400_000;

    const freshList = (await h.store.createList({ name: '这周' })).list;
    const freshTask = (await h.store.createTask({ listId: freshList.id, title: '刚做完的' })).task;
    await h.store.complete({ id: freshTask.id });

    const mixedList = (await h.store.createList({ name: '进行中' })).list;
    const mixedTask = (await h.store.createTask({ listId: mixedList.id, title: '做完了' })).task;
    await h.store.complete({ id: mixedTask.id });
    await h.store.createTask({ listId: mixedList.id, title: '还没做' });

    // 再推 15 天：上学期 35 天前完成，另外两个 15 天前
    h.nowRef.at += 15 * 86_400_000;
    const res = await h.store.autoArchiveLists();

    assert.equal(res.archived, 1);
    assert.deepEqual(res.archivedIds, [oldList.id]);
    assert.equal(res.lists.length, 2, '另外两个清单还在');

    const again = await h.store.autoArchiveLists();
    assert.equal(again.archived, 0, '已经归档的不该重复计数');

    // 归档只写 archivedAt，任务一条没少（上学期 1 + 这周 1 + 进行中 2）
    const raw = JSON.parse(await fs.readFile(h.storage.paths.data, 'utf8'));
    assert.equal(raw.tasks.length, 4);
    assert.ok(raw.lists.find((l) => l.id === oldList.id).autoArchived);
  } finally {
    await h.cleanup();
  }
});

/* ---------------- 与计时的接口 ---------------- */

test('taskTotals：按 taskId 汇总，跳过软删和没挂任务的段', () => {
  const base = Date.parse('2026-12-08T09:00:00+08:00');
  const segments = [
    { id: 'a', startTs: base, endTs: base + 30 * 60_000, taskId: 't1' },
    { id: 'b', startTs: base + 3_600_000, endTs: base + 3_600_000 + 900_000, taskId: 't1' },
    { id: 'c', startTs: base + 7_200_000, endTs: base + 7_200_000 + 600_000, taskId: 't2' },
    { id: 'd', startTs: base + 10_800_000, endTs: base + 10_800_000 + 600_000, taskId: null },
    { id: 'e', startTs: base + 14_400_000, endTs: base + 14_400_000 + 600_000, taskId: 't1', deletedAt: base },
  ];

  // taskTotals 返回的是无原型对象（防止 __proto__ 这种键污染），展开后再比
  assert.deepEqual({ ...taskTotals(segments) }, { t1: 2700, t2: 600 });
});

test('写完一轮操作后文档仍过校验（字段没被写坏）', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const { task } = await h.store.createTask({
      listId: list.id,
      title: '综合',
      steps: [{ text: '一' }],
      repeat: 'weekly',
      dueDate: '2026-12-08',
    });
    await h.store.complete({ id: task.id });
    await h.store.move({ id: task.id, beforeId: null });
    await h.store.updateList({ id: list.id, name: '综合清单' });

    // 再写一次空改动：结构被写坏的话会在 validateDocument 处抛错
    await h.storage.mutate(() => {});
    const raw = JSON.parse(await fs.readFile(h.storage.paths.data, 'utf8'));
    assert.equal(raw.lists.length, 1);
    assert.equal(raw.tasks.length, 2);
  } finally {
    await h.cleanup();
  }
});

test('board：子步骤时长按 stepId 汇总，和任务时长一起派生', async () => {
  const h = await makeStore();
  try {
    const list = await seed(h);
    const { task } = await h.store.createTask({
      listId: list.id,
      title: '线代',
      steps: [{ text: '特征值' }, { text: '对角化' }],
    });
    const [s1, s2] = task.steps;

    await h.storage.mutate((d) => {
      d.segments.push(
        { id: 'x1', startTs: at(9), endTs: at(9) + 600_000, note: '', taskId: task.id, stepId: s1.id, source: 'timer', updatedAt: at(9), deletedAt: null },
        { id: 'x2', startTs: at(10), endTs: at(10) + 1_800_000, note: '', taskId: task.id, stepId: s2.id, source: 'timer', updatedAt: at(10), deletedAt: null },
      );
    });

    const b = h.store.board();
    assert.equal(b.stepTotals[s1.id], 600);
    assert.equal(b.stepTotals[s2.id], 1800);
    assert.equal(b.totals[task.id], 2400, '任务时长仍然是它自己的段之和');
  } finally {
    await h.cleanup();
  }
});
