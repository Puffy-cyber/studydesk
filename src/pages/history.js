/**
 * pages/history.js —— 历史编辑页（M5）
 *
 * 用户能改、能删、能补录。三条设计决定：
 *   1. 跨天的记录挂在"开始那天"，但日总时长用 dailyTotals 算（按本地午夜拆），
 *      所以 23:50 开始的那段会同时出现在两天的数字里。
 *   2. 时间一律用 datetime-local 编辑，不用两个 time 输入——
 *      跨天的段用 time 编辑会把日期悄悄改掉。
 *   3. 补录的段（source=manual）在列表上有"补录"标记，不和真计时的混在一起假装。
 */
import { $, el, createBanner } from '../ui/dom.js';
import { dailyTotals, findOverlaps, formatDuration } from '../data/aggregate.js';
import { dateKey } from '../data/day.js';
import { dayLabel } from '../ui/format.js';

const pad2 = (n) => String(n).padStart(2, '0');

/** 时间戳 → datetime-local 的值（本地时间，别用 toISOString） */
function toLocalValue(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 'YYYY-MM-DD' + 'HH:MM' → 本地时间戳 */
function localTs(dateValue, timeValue) {
  const [y, m, d] = String(dateValue).split('-').map(Number);
  const [hh, mm] = String(timeValue).split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
}

function timeText(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function mountHistoryPage({ bridge }) {
  const els = {
    list: $('history-list'),
    addDate: $('add-date'),
    addStart: $('add-start'),
    addEnd: $('add-end'),
    addNote: $('add-note'),
    addBtn: $('btn-add-segment'),
  };

  const message = createBanner($('history-banner'));

  /** 当前缓存的全量记录，避免每次重绘都往主进程要一遍 */
  let segments = [];
  /** taskId → 标题。M6 之后计时出来的段会挂任务，列表上要能看出是哪条 */
  let taskTitles = new Map();

  function showError(res, fallback) {
    const text = res && res.ok === false ? res.error : fallback;
    message(text === 'internal-error' ? '操作失败，详情见主进程日志' : `操作失败：${text}`, 'bad');
  }

  function applyResponse(res) {
    if (!res || res.ok === false) {
      showError(res, '未知错误');
      return false;
    }
    segments = res.data.segments;
    message('');
    render();
    return true;
  }

  /* ---------------- 渲染 ---------------- */

  function segmentRow(segment) {
    const row = el('div', 'seg-row');
    row.dataset.id = segment.id;

    // 用 endTs - 1 判断：00:00 整点结束不算跨天
    const cross = dateKey(segment.startTs) !== dateKey(segment.endTs - 1);
    const time = el('span', 'seg-time', `${timeText(segment.startTs)}–${timeText(segment.endTs)}`);
    if (cross) {
      time.append(el('span', 'seg-cross', ' 跨天'));
      time.title = '这段跨过了午夜，统计时按本地午夜拆到两天';
    }

    const seconds = Math.round((segment.endTs - segment.startTs) / 1000);
    const duration = el('span', 'seg-duration', formatDuration(seconds));

    const note = el('span', 'seg-note', segment.note || '');
    if (segment.source === 'manual') note.prepend(el('span', 'seg-tag', '补录'));
    // 挂过任务的段：把任务名放在备注前面，扫一眼就知道这 40 分钟花在哪儿
    const taskTitle = segment.taskId ? taskTitles.get(segment.taskId) : null;
    if (taskTitle) note.prepend(el('span', 'seg-tag seg-tag-task', taskTitle));

    const actions = el('div', 'seg-actions');
    const editBtn = el('button', 'btn btn-mini', '改');
    editBtn.type = 'button';
    const delBtn = el('button', 'btn btn-mini btn-ghost', '删');
    delBtn.type = 'button';
    actions.append(editBtn, delBtn);

    // 时长用一条细线表达：扫一眼就能比出哪段最长，不必逐个读数字
    const gauge = el('div', 'seg-gauge');
    const gaugeFill = el('div', 'seg-gauge-fill');
    gaugeFill.style.width = `${Math.max(2, Math.min(100, (seconds / 7200) * 100))}%`;
    gauge.append(gaugeFill);
    gauge.dataset.detail = `${timeText(segment.startTs)}–${timeText(segment.endTs)} · ${formatDuration(seconds)}`;

    editBtn.addEventListener('click', () => enterEdit(row, segment));
    delBtn.addEventListener('click', () => confirmDelete(delBtn, segment));

    row.append(time, duration, note, actions, gauge);
    return row;
  }

  /** 二次确认：第一次点变红，第二次才真删。比 confirm() 弹窗省事，也不打断手 */
  function confirmDelete(button, segment) {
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
    remove(segment);
  }

  function enterEdit(row, segment) {
    row.replaceChildren();

    const start = el('input', 'seg-input');
    start.type = 'datetime-local';
    start.value = toLocalValue(segment.startTs);

    const end = el('input', 'seg-input');
    end.type = 'datetime-local';
    end.value = toLocalValue(segment.endTs);

    const note = el('input', 'seg-input seg-input-note');
    note.type = 'text';
    note.maxLength = 200;
    note.placeholder = '备注（选填）';
    note.value = segment.note || '';

    const save = el('button', 'btn btn-mini btn-primary', '保存');
    save.type = 'button';
    const cancel = el('button', 'btn btn-mini btn-ghost', '取消');
    cancel.type = 'button';

    const actions = el('div', 'seg-actions');
    actions.append(save, cancel);
    row.append(start, end, note, actions);

    cancel.addEventListener('click', render);
    save.addEventListener('click', async () => {
      const startTs = new Date(start.value).getTime();
      const endTs = new Date(end.value).getTime();
      if (!Number.isFinite(startTs) || !Number.isFinite(endTs)) {
        message('时间格式不对', 'bad');
        return;
      }
      try {
        applyResponse(await bridge.segments.update({ id: segment.id, startTs, endTs, note: note.value }));
      } catch (err) {
        message(`保存失败：${err && err.message ? err.message : err}`, 'bad');
      }
    });
  }

  async function remove(segment) {
    try {
      if (applyResponse(await bridge.segments.remove(segment.id))) {
        message('已删除，可撤销：点下面的「撤销删除」', 'ok');
        showUndo(segment);
      }
    } catch (err) {
      message(`删除失败：${err && err.message ? err.message : err}`, 'bad');
    }
  }

  /** 删错了得能救回来：把刚删的那条原样补录一次（新 id，内容一致） */
  let undoBar = null;
  function showUndo(segment) {
    if (undoBar) undoBar.remove();
    undoBar = el('div', 'undo-bar');
    const text = el('span', '', `已删除 ${timeText(segment.startTs)}–${timeText(segment.endTs)}`);
    const btn = el('button', 'btn btn-mini', '撤销删除');
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      try {
        const res = await bridge.segments.add({
          startTs: segment.startTs,
          endTs: segment.endTs,
          note: segment.note || '',
        });
        if (applyResponse(res)) {
          undoBar.remove();
          undoBar = null;
          message('已恢复。', 'ok');
        }
      } catch (err) {
        message(`恢复失败：${err && err.message ? err.message : err}`, 'bad');
      }
    });
    undoBar.append(text, btn);
    els.list.prepend(undoBar);
  }

  function render() {
    els.list.replaceChildren();
    if (undoBar) undoBar = null;

    if (segments.length === 0) {
      els.list.append(el('p', 'empty-line', '还没有任何记录。上面补录一段，或者回计时页点「开始学习」。'));
      return;
    }

    const totals = dailyTotals(segments);

    // 按开始那天分组，日期倒序（最近的在上）
    const groups = new Map();
    for (const s of segments) {
      const key = dateKey(s.startTs);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    }

    for (const key of [...groups.keys()].sort().reverse()) {
      const day = el('div', 'day-group');

      const head = el('div', 'day-head');
      const title = el('span', 'day-title', dayLabel(key));
      const sum = el('span', 'day-sum', formatDuration(totals[key] ?? 0));
      head.append(title, sum);

      const box = el('div', 'day-body');
      groups.get(key).forEach((s) => box.append(segmentRow(s)));

      day.append(head, box);
      els.list.append(day);
    }

    // 重叠只提示不自动合并：静默改用户数据比不合并更糟
    const overlaps = findOverlaps(segments);
    if (overlaps.length > 0) {
      const warn = el('p', 'hint hint-warn', `有 ${overlaps.length} 处时间重叠，统计会重复计时长。建议看一眼。`);
      els.list.prepend(warn);
    }
  }

  /* ---------------- 补录 ---------------- */

  async function addSegment() {
    const dateValue = els.addDate.value || dateKey(Date.now());
    const startTs = localTs(dateValue, els.addStart.value || '09:00');
    let endTs = localTs(dateValue, els.addEnd.value || '10:00');

    // 结束时间早于等于开始时间 → 当作跨过午夜，自动推到第二天
    if (endTs <= startTs) endTs += 24 * 60 * 60 * 1000;

    try {
      els.addBtn.disabled = true;
      if (applyResponse(await bridge.segments.add({ startTs, endTs, note: els.addNote.value }))) {
        els.addNote.value = '';
        message('已补录。', 'ok');
      }
    } catch (err) {
      message(`补录失败：${err && err.message ? err.message : err}`, 'bad');
    } finally {
      els.addBtn.disabled = false;
    }
  }

  els.addBtn.addEventListener('click', addSegment);

  async function refresh() {
    if (!bridge || !bridge.segments) {
      message('历史记录要在 StudyDesk 应用里看（当前是浏览器预览，没有 preload 桥）。', 'warn');
      return;
    }
    // 默认日期填今天
    if (!els.addDate.value) els.addDate.value = dateKey(Date.now());

    try {
      const [res, taskRes] = await Promise.all([
        bridge.segments.list({}),
        bridge.tasks ? bridge.tasks.board({ includeArchived: true }) : null,
      ]);
      if (!res || !res.ok) {
        showError(res, '读取失败');
        return;
      }
      segments = res.data.segments;
      if (taskRes && taskRes.ok) {
        taskTitles = new Map(taskRes.data.tasks.map((t) => [t.id, t.title]));
      }
      render();
    } catch (err) {
      message(`读取失败：${err && err.message ? err.message : err}`, 'bad');
    }
  }

  return { refresh };
}
