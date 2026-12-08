/**
 * pages/tasks.js —— 任务页（M6）
 *
 * 三级结构在这个文件里的落法：
 *   左栏 = 清单，右栏 = 选中清单里的任务，行内展开 = 子步骤。
 *   一次只渲染一个清单，任务再多也不会把页面拖慢。
 *
 * 四条设计决定：
 *   1. **每个写操作都用主进程回来的完整快照重绘**。不在前端自己改数组——
 *      于是"完成重复任务生成了下一条"这种副作用不需要前端知道细节，
 *      界面也不会出现"本地改了、文件里没改"的假象。
 *   2. **拖拽只做"插到某一行前面"**。不猜用户是想放前面还是后面，
 *      也不做跨清单拖动——跨清单应该用编辑改归属，不该靠一次手滑。
 *   3. **完成用勾选框，删除要二次确认**。完成是可逆的一步操作，
 *      删除虽然也是软删，但用户不该在"手滑"和"数据没了"之间只隔一次点击。
 *   4. **所有文字走 textContent**（有静态测试盯着）。
 */
import { $, el, createBanner } from '../ui/dom.js';
import { formatDuration } from '../data/aggregate.js';
import { addDays, dateKey, diffDays, startOfWeekKey } from '../data/day.js';

const PRIORITY_LABEL = { high: '高', mid: '中', low: '低' };
const REPEAT_KEYS = ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'everyN'];
const REPEAT_LABEL = {
  none: '不重复',
  daily: '每天',
  weekdays: '工作日',
  weekly: '每周',
  monthly: '每月',
  everyN: '隔 N 天',
};

/** 徽标上的短文案：隔 N 天要把 N 写出来，光写"重复"看不出节奏 */
function repeatLabel(task) {
  if (task.repeat === 'everyN') return `隔 ${task.repeatEvery || 2} 天`;
  return REPEAT_LABEL[task.repeat] || '重复';
}

/** 'YYYY-MM-DD' → 人看的短日期；今天/明天单独说 */
function dueText(key, today) {
  if (!key) return '';
  if (key === today) return '今天';
  const delta = diffDays(today, key);
  if (delta === 1) return '明天';
  if (delta === -1) return '昨天';
  if (delta < 0) return `逾期 ${Math.abs(delta)} 天`;
  return key.slice(5);
}

export function mountTasksPage({ bridge, goToPage = () => {} }) {
  const api = bridge && bridge.tasks ? bridge.tasks : null;
  const timerApi = bridge && bridge.timer ? bridge.timer : null;

  const els = {
    banner: $('tasks-banner'),
    listItems: $('list-items'),
    newListName: $('new-list-name'),
    newListBtn: $('btn-new-list'),
    showArchived: $('show-archived-lists'),
    archivedCount: $('archived-list-count'),
    openCount: $('task-open-count'),
    todayCount: $('task-today-count'),
    listName: $('task-list-name'),
    listSum: $('task-list-sum'),
    rows: $('task-rows'),
    emptyHint: $('task-empty-hint'),
    newTitle: $('new-task-title'),
    newEstimate: $('new-task-estimate'),
    newDue: $('new-task-due'),
    newPriority: $('new-task-priority'),
    newRepeat: $('new-task-repeat'),
    newEvery: $('new-task-every'),
    addBtn: $('btn-add-task'),
    filters: $('task-filters'),
  };

  const message = createBanner(els.banner);

  let board = { lists: [], tasks: [], totals: {}, stepTotals: {}, archivedLists: 0 };
  let selectedListId = null;
  let showArchived = false;
  /** 当前筛选档：all | today | week | late | todayAll（跨清单的今天） */
  let filter = 'all';
  /** 计时器此刻挂着谁——子步骤上的"计时中"指示灯要用 */
  let timerState = null;
  /** 正在行内编辑的任务 id */
  let editingId = null;
  /** 展开了子步骤的任务 id */
  const expanded = new Set();
  /** 重绘后要把焦点放回子步骤输入框的任务 id */
  let focusStepFor = null;
  /** 正在拖的任务 id（dragover 时 dataTransfer 拿不到数据，只能自己记） */
  let draggingId = null;

  const today = () => dateKey(Date.now());
  const listOf = (id) => board.lists.find((l) => l.id === id) ?? null;
  const activeTasks = () =>
    board.tasks.filter((t) => t.status === 'todo' && listOf(t.listId) && !listOf(t.listId).archivedAt);
  const spentOf = (id) => board.totals[id] ?? 0;
  const stepSpentOf = (id) => (board.stepTotals ? board.stepTotals[id] ?? 0 : 0);
  const selectedList = () => listOf(selectedListId);

  /**
   * 四档筛选的判定。
   * 「本周」按周一到周日整周算，而不是"截止到今天"——周三看本周，
   * 周五到期的任务应该还在视野里；「逾期」只算未完成的，完成的不该红着。
   */
  function matchFilter(task, key) {
    if (filter === 'all') return true;
    if (task.status === 'done' || !task.dueDate) return false;
    if (filter === 'today') return task.dueDate === key;
    if (filter === 'late') return task.dueDate < key;
    const weekStart = startOfWeekKey(key);
    return task.dueDate >= weekStart && task.dueDate <= addDays(weekStart, 6);
  }

  /**
   * 给筛选条上的数字：前四档按当前清单算，跨清单档按所有可见清单算。
   * 跨清单「今天」把逾期也算进来——今天该处理的不该因为昨天没做就消失。
   */
  function filterCounts(list, key) {
    const visible = new Set(board.lists.filter((l) => !l.archivedAt).map((l) => l.id));
    const tasks = list ? board.tasks.filter((t) => t.listId === list.id) : [];
    const open = tasks.filter((t) => t.status === 'todo');
    const weekStart = startOfWeekKey(key);
    const weekEnd = addDays(weekStart, 6);
    return {
      all: tasks.length,
      today: open.filter((t) => t.dueDate === key).length,
      week: open.filter((t) => t.dueDate && t.dueDate >= weekStart && t.dueDate <= weekEnd).length,
      late: open.filter((t) => t.dueDate && t.dueDate < key).length,
      todayAll: board.tasks.filter(
        (t) => t.status === 'todo' && visible.has(t.listId) && t.dueDate && t.dueDate <= key,
      ).length,
    };
  }

  /** 跨清单「今天」：所有未归档清单里，今天到期或已逾期的未完成任务 */
  function crossTodayTasks(key) {
    const visible = new Set(board.lists.filter((l) => !l.archivedAt).map((l) => l.id));
    return board.tasks
      .filter((t) => t.status === 'todo' && visible.has(t.listId) && t.dueDate && t.dueDate <= key)
      .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '') || (a.order ?? 0) - (b.order ?? 0));
  }

  function showError(res, fallback) {
    const text = res && res.ok === false ? res.error : fallback;
    message(text === 'internal-error' ? '操作失败，详情见主进程日志' : `操作失败：${text}`, 'bad');
  }

  /** 主进程回了完整快照 → 直接换掉本地状态再重绘 */
  function apply(res) {
    if (!res || res.ok === false) {
      showError(res, '未知错误');
      return false;
    }
    board = res.data;
    if (!board.lists.some((l) => l.id === selectedListId)) {
      selectedListId = board.lists[0]?.id ?? null;
      editingId = null;
    }
    message('');
    render();
    return true;
  }

  async function run(fn, okText = '') {
    try {
      const res = await fn();
      if (apply(res) && okText) message(okText, 'ok');
      return res;
    } catch (err) {
      message(`操作失败：${err && err.message ? err.message : err}`, 'bad');
      return null;
    }
  }

  /* ---------------- 左栏：清单 ---------------- */

  function listRow(list) {
    const open = board.tasks.filter((t) => t.listId === list.id && t.status === 'todo').length;

    const row = el('div', `list-item${list.id === selectedListId ? ' is-active' : ''}${list.archivedAt ? ' is-archived' : ''}`);

    const pick = el('button', 'list-pick');
    pick.type = 'button';
    const name = el('span', 'list-name', list.name);
    const count = el('span', 'list-count', String(open));
    pick.append(name, count);
    pick.addEventListener('click', () => {
      selectedListId = list.id;
      editingId = null;
      render();
    });

    const actions = el('div', 'list-actions');
    const rename = el('button', 'btn btn-mini btn-ghost', '改名');
    rename.type = 'button';
    rename.addEventListener('click', () => enterRenameList(row, list));

    const archive = el('button', 'btn btn-mini btn-ghost', list.archivedAt ? '恢复' : '归档');
    archive.type = 'button';
    archive.addEventListener('click', async () => {
      const res = await run(() => api.updateList({ id: list.id, archived: !list.archivedAt }));
      if (res && res.ok) message(list.archivedAt ? '清单已恢复。' : '清单已归档，随时可以恢复。', 'ok');
    });

    actions.append(rename, archive);
    row.append(pick, actions);
    return row;
  }

  function enterRenameList(row, list) {
    row.replaceChildren();
    const input = el('input', 'list-rename');
    input.type = 'text';
    input.maxLength = 60;
    input.value = list.name;

    const save = el('button', 'btn btn-mini btn-primary', '保存');
    save.type = 'button';
    save.addEventListener('click', () => run(() => api.updateList({ id: list.id, name: input.value })));

    const cancel = el('button', 'btn btn-mini btn-ghost', '取消');
    cancel.type = 'button';
    cancel.addEventListener('click', render);

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') save.click();
      if (event.key === 'Escape') render();
    });

    row.append(input, save, cancel);
    input.focus();
    input.select();
  }

  /* ---------------- 右栏：任务 ---------------- */

  function stepRow(task, step) {
    const row = el('div', `step-row${step.done ? ' is-done' : ''}`);
    const isCurrent =
      timerState && timerState.status === 'running' && timerState.taskId === task.id && timerState.stepId === step.id;
    if (isCurrent) row.classList.add('is-timing');

    const check = el('input', 'step-check');
    check.type = 'checkbox';
    check.checked = step.done;
    check.addEventListener('change', () => {
      const steps = task.steps.map((s) => (s.id === step.id ? { ...s, done: check.checked } : s));
      run(() => api.update({ id: task.id, steps }));
    });

    const text = el('span', 'step-text', step.text);

    const spent = stepSpentOf(step.id);
    const time = el('span', 'step-time', spent > 0 ? formatDuration(spent) : '');
    if (spent > 0) time.title = `这条子步骤累计 ${formatDuration(spent)}`;

    // 指示灯：只有"正在计时的那一条"亮，不做额外的选中态
    const lamp = el('span', 'step-lamp');
    lamp.setAttribute('aria-hidden', 'true');

    const play = el('button', 'step-play', isCurrent ? '■' : '▶');
    play.type = 'button';
    play.title = isCurrent ? '结束这一段并回到计时页' : '只给这一步计时';
    play.addEventListener('click', () => startStep(task, step));

    const del = el('button', 'btn btn-mini btn-ghost step-del', '×');
    del.type = 'button';
    del.title = '删掉这条子步骤';
    del.addEventListener('click', () => {
      const steps = task.steps.filter((s) => s.id !== step.id);
      run(() => api.update({ id: task.id, steps }));
    });

    row.append(check, text, lamp, time, play, del);
    return row;
  }

  function stepsBox(task) {
    const box = el('div', 'steps');
    const done = task.steps.filter((s) => s.done).length;
    box.append(el('p', 'steps-head', `子步骤 ${done}/${task.steps.length}`));

    for (const step of task.steps) box.append(stepRow(task, step));

    const input = el('input', 'step-input');
    input.type = 'text';
    input.maxLength = 120;
    input.placeholder = '加一条子步骤，回车保存';
    input.addEventListener('keydown', async (event) => {
      if (event.key !== 'Enter') return;
      const text = input.value.trim();
      if (!text) return;
      focusStepFor = task.id;
      await run(() => api.update({ id: task.id, steps: [...task.steps, { text }] }));
    });
    box.append(input);

    if (focusStepFor === task.id) {
      queueMicrotask(() => input.focus());
    }

    return box;
  }

  function editBox(task) {
    const box = el('div', 'task-edit');

    const title = el('input', 'task-edit-title');
    title.type = 'text';
    title.maxLength = 120;
    title.value = task.title;

    const note = el('input', 'task-edit-note');
    note.type = 'text';
    note.maxLength = 1000;
    note.placeholder = '备注（选填）';
    note.value = task.note || '';

    const estimate = el('input', 'task-edit-estimate');
    estimate.type = 'number';
    estimate.min = '0';
    estimate.max = '1440';
    estimate.step = '5';
    estimate.placeholder = '预估分钟';
    estimate.value = task.estimateMin ? String(task.estimateMin) : '';

    const due = el('input', 'task-edit-due');
    due.type = 'date';
    due.value = task.dueDate || '';

    const priority = el('select', 'task-edit-select');
    for (const key of ['high', 'mid', 'low']) {
      const option = el('option', '', `${PRIORITY_LABEL[key]}优先`);
      option.value = key;
      if (task.priority === key) option.selected = true;
      priority.append(option);
    }

    const repeat = el('select', 'task-edit-select');
    for (const key of REPEAT_KEYS) {
      const option = el('option', '', REPEAT_LABEL[key]);
      option.value = key;
      if (task.repeat === key) option.selected = true;
      repeat.append(option);
    }

    const every = el('input', 'task-edit-every');
    every.type = 'number';
    every.min = '2';
    every.max = '30';
    every.step = '1';
    every.value = String(task.repeatEvery || 3);
    every.hidden = task.repeat !== 'everyN';
    repeat.addEventListener('change', () => { every.hidden = repeat.value !== 'everyN'; });

    const save = el('button', 'btn btn-mini btn-primary', '保存');
    save.type = 'button';
    save.addEventListener('click', async () => {
      const res = await run(() =>
        api.update({
          id: task.id,
          title: title.value,
          note: note.value,
          estimateMin: estimate.value === '' ? 0 : estimate.value,
          dueDate: due.value || null,
          priority: priority.value,
          repeat: repeat.value,
          repeatEvery: every.value,
        }),
      );
      if (res && res.ok) {
        editingId = null;
        render();
      }
    });

    const cancel = el('button', 'btn btn-mini btn-ghost', '取消');
    cancel.type = 'button';
    cancel.addEventListener('click', () => {
      editingId = null;
      render();
    });

    const actions = el('div', 'task-edit-actions');
    actions.append(save, cancel);

    const top = el('div', 'task-edit-row');
    top.append(title, estimate, due);

    const bottom = el('div', 'task-edit-row');
    bottom.append(note, priority, repeat, every);

    box.append(top, bottom, actions);
    queueMicrotask(() => title.focus());
    return box;
  }

  /** 二次确认删除：第一次点变成"确认删？"，4 秒没动就复位 */
  function confirmDelete(button, task) {
    if (button.dataset.armed !== '1') {
      button.dataset.armed = '1';
      button.textContent = '确认删？';
      button.classList.add('is-armed');
      setTimeout(() => {
        if (button.isConnected) {
          button.dataset.armed = '0';
          button.textContent = '删';
          button.classList.remove('is-armed');
        }
      }, 4000);
      return;
    }
    run(() => api.remove(task.id), '已删除。');
  }

  async function startTask(task) {
    if (!timerApi) return;
    try {
      const res = await timerApi.start({ taskId: task.id });
      if (!res || res.ok === false) {
        showError(res, '启动计时失败');
        return;
      }
      // 已经在计时：start 是幂等的，不会把正在跑的那一段换任务，如实告诉用户
      if (res.data.status === 'running' && res.data.taskId !== task.id) {
        message('正在计时中。先暂停，再换任务开始新的一段。', 'warn');
        return;
      }
      goToPage('timer');
    } catch (err) {
      message(`启动计时失败：${err && err.message ? err.message : err}`, 'bad');
    }
  }

  /** 只给一条子步骤计时：带上 taskId，时长才能同时归到任务和步骤上 */
  async function startStep(task, step) {
    if (!timerApi) return;
    try {
      if (timerState && timerState.status === 'running' && timerState.stepId === step.id) {
        goToPage('timer');
        return;
      }
      const res = await timerApi.start({ taskId: task.id, stepId: step.id });
      if (!res || res.ok === false) {
        showError(res, '启动计时失败');
        return;
      }
      if (res.data.status === 'running' && res.data.stepId !== step.id) {
        message('正在计时别的任务。先暂停，再给这一步开始新的一段。', 'warn');
        return;
      }
      goToPage('timer');
    } catch (err) {
      message(`启动计时失败：${err && err.message ? err.message : err}`, 'bad');
    }
  }

  function taskItem(task, { crossList = false } = {}) {
    const item = el('div', `task-item${task.status === 'done' ? ' is-done' : ''}`);
    item.dataset.id = task.id;
    // 跨清单视图里行不属于同一个清单，拖拽排序没有意义
    item.draggable = editingId !== task.id && !crossList;

    if (editingId === task.id) {
      item.append(editBox(task));
      return item;
    }

    const row = el('div', 'task-row');

    const handle = el('span', 'task-handle', '⋮⋮');
    handle.title = '拖住这里调整顺序';

    const check = el('input', 'task-check');
    check.type = 'checkbox';
    check.checked = task.status === 'done';
    check.title = task.status === 'done' ? '取消完成' : '标记完成';
    check.addEventListener('change', async () => {
      const res = await run(() => api.complete(task.id, check.checked));
      if (res && res.ok && res.data.nextTask) {
        message(`已完成。重复任务的下一条排到了 ${res.data.nextTask.dueDate || '（未设日期）'}。`, 'ok');
      }
    });

    const body = el('div', 'task-body');

    const titleLine = el('div', 'task-title-line');
    titleLine.append(el('span', 'task-title', task.title));

    // 徽标是带字的小胶囊：颜色区分语义，文字直接把含义说出来，悬停再补完整说明
    const glyph = (className, tip, text = '') => {
      const node = el('span', className, text);
      if (tip) {
        node.dataset.tip = tip;
        node.title = tip;
      }
      return node;
    };

    if (task.priority === 'high') titleLine.append(glyph('badge badge-high', '高优先级', '高'));
    if (task.priority === 'low') titleLine.append(glyph('badge badge-low', '低优先级', '低'));
    if (task.repeat && task.repeat !== 'none') {
      titleLine.append(glyph('badge badge-repeat', `重复 · ${repeatLabel(task)}`, repeatLabel(task)));
    }

    const delta = task.dueDate ? diffDays(today(), task.dueDate) : null;
    if (task.status === 'todo' && delta != null && delta < 0) {
      titleLine.append(glyph('badge badge-late', `逾期 ${-delta} 天`, `逾期 ${-delta} 天`));
    } else if (task.status === 'todo' && delta === 0) {
      titleLine.append(glyph('badge badge-today', '今天到期', '今天'));
    }

    const meta = el('div', 'task-meta');
    const estimate = glyph('', task.estimateMin ? `预估 ${task.estimateMin} 分钟` : '未估时');
    estimate.textContent = task.estimateMin ? `${task.estimateMin}′` : '—';
    const spent = glyph('task-spent', `实际投入 ${formatDuration(spentOf(task.id))}`);
    spent.textContent = formatDuration(spentOf(task.id));
    meta.append(estimate, el('span', 'sep', '·'), spent);
    if (crossList) {
      const tag = glyph('task-list-tag', '所属清单');
      tag.textContent = listOf(task.listId)?.name || '已删除清单';
      meta.append(el('span', 'sep', '·'), tag);
    }
    if (task.dueDate) {
      const due = glyph('', `截止 ${dueText(task.dueDate, today())}`);
      due.textContent = dueText(task.dueDate, today());
      meta.append(el('span', 'sep', '·'), due);
    }

    const stepCount = task.steps.length;
    const stepDone = task.steps.filter((s) => s.done).length;
    const stepToggle = el('button', 'link-btn', stepCount ? `子步骤 ${stepDone}/${stepCount}` : '加子步骤');
    stepToggle.type = 'button';
    stepToggle.addEventListener('click', () => {
      if (expanded.has(task.id)) expanded.delete(task.id);
      else expanded.add(task.id);
      render();
    });
    meta.append(el('span', 'sep', '·'), stepToggle);

    body.append(titleLine, meta);
    if (task.note) body.append(el('p', 'task-note', task.note));

    const actions = el('div', 'task-actions');

    if (task.status === 'todo') {
      const start = el('button', 'btn btn-mini btn-primary', '开始');
      start.type = 'button';
      start.addEventListener('click', () => startTask(task));
      actions.append(start);
    }

    const edit = el('button', 'btn btn-mini btn-ghost', '改');
    edit.type = 'button';
    edit.addEventListener('click', () => {
      editingId = task.id;
      render();
    });

    const del = el('button', 'btn btn-mini btn-ghost', '删');
    del.type = 'button';
    del.addEventListener('click', () => confirmDelete(del, task));

    actions.append(edit, del);
    row.append(handle, check, body, actions);
    item.append(row);

    if (expanded.has(task.id)) item.append(stepsBox(task));

    /* ---- 拖拽：只处理"放到这一行前面" ---- */
    item.addEventListener('dragstart', (event) => {
      draggingId = task.id;
      item.classList.add('is-dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', task.id); // Firefox 需要
    });

    item.addEventListener('dragend', () => {
      draggingId = null;
      item.classList.remove('is-dragging');
      clearDropMarks();
    });

    item.addEventListener('dragover', (event) => {
      if (!draggingId || draggingId === task.id) return;
      event.preventDefault();
      clearDropMarks();
      item.classList.add('is-drop-target');
    });

    item.addEventListener('drop', async (event) => {
      event.preventDefault();
      const id = event.dataTransfer.getData('text/plain') || draggingId;
      clearDropMarks();
      if (!id || id === task.id) return;
      await run(() => api.move(id, task.id));
    });

    return item;
  }

  function clearDropMarks() {
    els.rows.querySelectorAll('.is-drop-target').forEach((node) => node.classList.remove('is-drop-target'));
  }

  /* ---------------- 渲染 ---------------- */

  function render() {
    const key = today();
    const list = selectedList();
    const isCross = filter === 'todayAll';
    const counts = filterCounts(list, key);

    els.openCount.textContent = String(activeTasks().length);
    els.todayCount.textContent = String(activeTasks().filter((t) => t.dueDate === key).length);
    els.archivedCount.textContent = String(board.archivedLists ?? 0);

    /* 左栏 */
    els.listItems.replaceChildren();
    if (board.lists.length === 0) {
      els.listItems.append(el('p', 'empty-line', '还没有清单。下面新建一个，它就是任务的容器。'));
    }
    for (const list of board.lists) els.listItems.append(listRow(list));

    /* 右栏标题：跨清单视图是一个"虚拟清单"，不指向任何一条真实清单 */
    els.listName.textContent = isCross ? '今天 · 全部清单' : list ? list.name : '未选择清单';
    const openInList = list ? board.tasks.filter((t) => t.listId === list.id && t.status === 'todo').length : 0;
    els.listSum.textContent = isCross
      ? `${counts.todayAll} 项待办 · 含逾期`
      : list
        ? `${openInList} 个未完成${list.archivedAt ? ' · 已归档' : ''}`
        : '先建一个清单';

    /* 输入区：跨清单视图下不知道该把新任务放进哪个清单，先禁用 */
    const canAdd = Boolean(list) && !list.archivedAt && !isCross;
    for (const node of [els.newTitle, els.newEstimate, els.newDue, els.newPriority, els.newRepeat, els.newEvery, els.addBtn]) {
      node.disabled = !canAdd;
    }
    els.newTitle.placeholder = isCross
      ? '先在左边选一个清单，再添加任务'
      : canAdd
        ? '要做什么？回车添加'
        : list && list.archivedAt
          ? '这个清单已归档，恢复后才能加任务'
          : '先新建一个清单';

    /* 筛选条：数字按当前清单算（跨清单档除外），选中档位只影响下面的行 */
    for (const btn of els.filters.querySelectorAll('.filter-pill')) {
      const name = btn.dataset.filter;
      btn.classList.toggle('is-active', name === filter);
      btn.setAttribute('aria-pressed', name === filter ? 'true' : 'false');
      const badge = btn.querySelector('.filter-count');
      if (badge) badge.textContent = String(counts[name] ?? 0);
      // 没有逾期的就把它按灰，别让一个永远是 0 的档位抢注意力
      const empty = (name === 'late' && counts.late === 0) || (name === 'todayAll' && counts.todayAll === 0);
      btn.classList.toggle('is-quiet', empty);
    }

    /* 任务列表 */
    els.rows.replaceChildren();
    const rows = isCross
      ? crossTodayTasks(key)
      : list
        ? board.tasks.filter((t) => t.listId === list.id && matchFilter(t, key))
        : [];
    for (const task of rows) els.rows.append(taskItem(task, { crossList: isCross }));

    // 没有清单时右栏什么都不提示：左栏已经说了"先建一个"，两边各说一遍很吵
    const showEmpty = (isCross || Boolean(list)) && rows.length === 0;
    els.emptyHint.hidden = !showEmpty;
    if (showEmpty) {
      els.emptyHint.textContent = isCross
        ? '今天没有到期或逾期的任务。'
        : list.archivedAt
          ? '这个清单已归档，恢复之后才能加任务。'
          : filter !== 'all'
            ? '这个筛选下没有任务。'
            : '这个清单还没有任务。在上面加一条。';
    }

    focusStepFor = null;
  }

  /* ---------------- 新建 ---------------- */

  async function createList() {
    const res = await run(() => api.createList({ name: els.newListName.value }));
    if (res && res.ok) {
      els.newListName.value = '';
      selectedListId = res.data.list ? res.data.list.id : selectedListId;
      render();
    }
  }

  async function createTask() {
    const list = selectedList();
    if (!list) {
      message('先新建一个清单。', 'warn');
      return;
    }
    const title = els.newTitle.value.trim();
    if (!title) {
      message('先写一下要做什么。', 'warn');
      els.newTitle.focus();
      return;
    }

    const res = await run(() =>
      api.create({
        listId: list.id,
        title,
        estimateMin: els.newEstimate.value === '' ? 0 : els.newEstimate.value,
        dueDate: els.newDue.value || null,
        priority: els.newPriority.value,
        repeat: els.newRepeat.value,
        repeatEvery: els.newEvery.value,
      }),
    );

    if (res && res.ok) {
      // 只清标题和预估；日期、优先级、重复规则留着——连着加几条通常是一个语境
      els.newTitle.value = '';
      els.newEstimate.value = '';
      els.newTitle.focus();
    }
  }

  /* ---------------- 接线 ---------------- */

  els.newListBtn.addEventListener('click', createList);
  els.newListName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') createList();
  });

  els.addBtn.addEventListener('click', createTask);
  els.newTitle.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') createTask();
  });
  els.newRepeat.addEventListener('change', () => {
    els.newEvery.hidden = els.newRepeat.value !== 'everyN';
  });

  els.showArchived.addEventListener('change', async () => {
    showArchived = els.showArchived.checked;
    await load();
  });

  async function load() {
    try {
      const res = await api.board({ includeArchived: showArchived });
      apply(res);
    } catch (err) {
      message(`读取任务失败：${err && err.message ? err.message : err}`, 'bad');
    }
  }

  els.filters.addEventListener('click', (event) => {
    const btn = event.target.closest('.filter-pill');
    if (!btn) return;
    filter = btn.dataset.filter || 'all';
    render();
  });

  // 计时器换了任务/步骤，子步骤上的指示灯要跟着亮灭
  bridge?.timer?.onChange?.((state) => {
    timerState = state;
    render();
  });

  async function refresh() {
    if (!api) {
      message('任务要在 StudyDesk 应用里用（当前是浏览器预览，没有 preload 桥）。', 'warn');
      return;
    }
    // 勾选状态在本次运行内保留：用户刚看过归档，切页回来不该又藏起来
    els.showArchived.checked = showArchived;
    await load();

    // 计时器可能是在别处启动的：进页面时对齐一次，指示灯才不会错
    if (timerApi) {
      try {
        const res = await timerApi.status();
        if (res && res.ok) {
          timerState = res.data;
          render();
        }
      } catch {
        /* 只是指示灯，读不到就不亮 */
      }
    }
  }

  return { refresh };
}
