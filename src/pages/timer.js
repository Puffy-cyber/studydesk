/**
 * pages/timer.js —— 计时页（M3 计时 + M4 提醒的即时操作）
 *
 * 三条规矩：
 *   1. 计时数字由「开始时间戳 + 当前时间」算出，绝不累加——累加会漂移。
 *   2. 每秒重绘只在 running 时开，其它状态立刻停掉定时器。
 *   3. 所有文字走 textContent。
 */
import { $, el, createBanner } from '../ui/dom.js';
import { hms, minutesText, hhmm } from '../ui/format.js';

export function mountTimerPage({ bridge }) {
  const timerApi = bridge && bridge.timer ? bridge.timer : null;
  const taskApi = bridge && bridge.tasks ? bridge.tasks : null;

  const els = {
    display: $('timer-display'),
    state: $('timer-state'),
    session: $('timer-session'),
    dot: $('timer-dot'),
    card: $('timer-card'),
    btnStart: $('btn-start'),
    btnPause: $('btn-pause'),
    btnStop: $('btn-stop'),
    today: $('stat-today'),
    streak: $('stat-streak'),
    progress: $('progress'),
    progressFill: $('progress-fill'),
    progressText: $('progress-text'),
    reminderSummary: $('reminder-summary'),
    task: $('timer-task'),
    taskNote: $('timer-task-note'),
    ring: $('timer-ring-fill'),
  };

  const showBanner = createBanner($('banner'));

  /** 最近一次从主进程拿到的状态 */
  let current = null;
  /** 每秒重绘的句柄 */
  let ticker = null;
  /** 任务 id → 标题，给「当前任务」那行字用 */
  let taskTitles = new Map();
  /** 子步骤 id → 文字：任务页给某一步单独计时时，这里要说出是哪一步 */
  let stepTitles = new Map();

  function paint() {
    if (!current) return;

    const running = current.status === 'running';
    const drift = running ? (Date.now() - current.serverNow) / 1000 : 0;

    // 当前这一段的秒数：永远用时间戳算，不累加
    const elapsed = running ? Math.max(0, (Date.now() - current.startedAt) / 1000) : 0;

    els.display.textContent = hms(elapsed);
    els.session.textContent = `本次 ${minutesText(current.sessionSeconds + drift)}`;

    const liveToday = current.todaySeconds + elapsed;
    els.today.textContent = minutesText(liveToday);
    els.streak.textContent = `${current.streak} 天`;

    const labels = { idle: '未开始', running: '计时中', paused: '已暂停' };
    els.state.textContent = labels[current.status] || current.status;
    els.card.className = `card timer-card is-${current.status}`;
    els.dot.className = `dot is-${current.status}`;

    // 按钮：只显示这个状态下能做的事
    els.btnStart.hidden = running;
    els.btnStart.textContent = current.status === 'paused' ? '继续' : '开始学习';
    els.btnPause.hidden = !running;
    els.btnStop.hidden = current.status === 'idle';

    // 正在跑的那一段不能中途换任务：换了会把整段贴到别的任务上
    if (running && current.taskId && els.task.value !== current.taskId) els.task.value = current.taskId;
    if (!running && current.status === 'idle') els.task.value = '';
    els.task.disabled = running || !taskApi;
    paintTaskNote();

    // 打卡进度：环、细线、数字读的是同一个 ratio，不另算一套
    const goal = Math.max(1, (current.thresholdMinutes || 30) * 60);
    const ratio = Math.min(1, liveToday / goal);
    els.progressFill.style.width = `${Math.round(ratio * 100)}%`;
    els.progress.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));

    if (els.ring) {
      const circumference = 2 * Math.PI * 108;
      els.ring.style.strokeDasharray = String(circumference);
      els.ring.style.strokeDashoffset = String(circumference * (1 - ratio));
    }
    els.card.classList.toggle('is-done', liveToday >= goal);

    // 只留数字，解释挂在 ? 标记上
    if (liveToday >= goal) {
      els.progressText.textContent = `${minutesText(liveToday)} · 已打卡`;
      els.progress.classList.add('is-done');
    } else {
      els.progressText.textContent = `${minutesText(liveToday)} / ${current.thresholdMinutes || 30}′`;
      els.progress.classList.remove('is-done');
    }

    // 每秒重绘只在计时中需要
    if (running && !ticker) {
      ticker = setInterval(paint, 1000);
    } else if (!running && ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  }

  function applyResult(res) {
    if (!res) return;
    if (res.ok === false) {
      showBanner(res.error === 'internal-error' ? '操作失败，详情见主进程日志' : `操作失败：${res.error}`, 'bad');
      return;
    }
    current = res.data;
    paint();
  }

  async function call(fn) {
    try {
      applyResult(await fn());
    } catch (err) {
      showBanner(`调用失败：${err && err.message ? err.message : err}`, 'bad');
    }
  }

  /* ---------------- 提醒状态摘要 ---------------- */

  async function refreshSummary() {
    if (!bridge) return;
    try {
      const [infoRes, settingsRes] = await Promise.all([bridge.info(), bridge.settings ? bridge.settings.get() : null]);
      if (!infoRes || !infoRes.ok) return;

      const { reminders } = infoRes.data;
      const settings = settingsRes && settingsRes.ok ? settingsRes.data : null;
      const now = Date.now();
      const parts = [];

      const pausedUntil = settings && settings.pausedUntil;
      if (pausedUntil && pausedUntil > now) {
        parts.push(`今天暂停中，明天 ${hhmm(pausedUntil)} 自动恢复`);
      }
      if (reminders && reminders.snoozeFireAt && reminders.snoozeFireAt > now) {
        parts.push(`已推迟到 ${hhmm(reminders.snoozeFireAt)}`);
      }
      if (reminders && reminders.lastFiredAt) {
        parts.push(`最近一次提醒 ${hhmm(reminders.lastFiredAt)}`);
      }
      if (reminders && reminders.missed > 0) {
        parts.push(`累计错过 ${reminders.missed} 次`);
      }
      if (parts.length === 0) parts.push('正常待命中');

      els.reminderSummary.textContent = parts.join(' · ');
    } catch {
      els.reminderSummary.textContent = '读取提醒状态失败';
    }
  }

  async function reminderAction(fn, okText) {
    try {
      const res = await fn();
      if (!res || res.ok === false) {
        showBanner(`操作失败：${(res && res.error) || '未知错误'}`, 'bad');
        return;
      }
      showBanner(okText, 'ok');
      setTimeout(() => showBanner(''), 4000);
      await refreshSummary();
    } catch (err) {
      showBanner(`操作失败：${err && err.message ? err.message : err}`, 'bad');
    }
  }

  /* ---------------- 当前任务（M6 联动） ---------------- */

  function paintTaskNote() {
    if (!els.taskNote) return;

    const id = current && current.taskId;
    const title = id ? taskTitles.get(id) : null;
    const step = current && current.stepId ? stepTitles.get(current.stepId) : null;
    // 有步骤就把步骤接在后面：光看任务名不知道自己在做哪一步
    const label = title ? (step ? `${title} · ${step}` : title) : null;

    if (current && current.status === 'running' && label) {
      els.taskNote.textContent = `→ ${label}`;
    } else if (label) {
      els.taskNote.textContent = label;
    } else if (id) {
      els.taskNote.textContent = '任务已删除';
    } else {
      // 什么都不写：选任务怎么生效由 ? 标记说明，不留一句常驻的空话
      els.taskNote.textContent = '';
      els.taskNote.hidden = true;
      return;
    }
    els.taskNote.hidden = false;
  }

  /**
   * 拉一次任务清单填进下拉框。
   * 只列未完成的：已完成的任务不该出现在"这次学什么"里。
   * 读失败不打扰用户——任务读不到，计时照样能用。
   */
  async function loadTasks() {
    if (!taskApi) return;

    try {
      const res = await taskApi.board({});
      if (!res || !res.ok) return;

      const { lists, tasks } = res.data;
      const keep = els.task.value;
      taskTitles = new Map();
      stepTitles = new Map();
      const grouped = new Map();

      for (const t of tasks) {
        taskTitles.set(t.id, t.title);
        for (const step of t.steps ?? []) stepTitles.set(step.id, step.text);
        if (t.status !== 'todo') continue;
        if (!grouped.has(t.listId)) grouped.set(t.listId, []);
        grouped.get(t.listId).push(t);
      }

      els.task.replaceChildren();
      const none = el('option', '', '不关联任务');
      none.value = '';
      els.task.append(none);

      for (const list of lists) {
        const rows = grouped.get(list.id) || [];
        if (rows.length === 0) continue;
        const group = el('optgroup');
        group.label = list.name;
        for (const t of rows) {
          const option = el('option', '', t.title);
          option.value = t.id;
          group.append(option);
        }
        els.task.append(group);
      }

      // 优先保留用户刚选的；其次跟随计时器当前挂着的任务
      if (keep && taskTitles.has(keep)) els.task.value = keep;
      else if (current && current.taskId && taskTitles.has(current.taskId)) els.task.value = current.taskId;
      else els.task.value = '';

      paintTaskNote();
    } catch {
      /* 忽略：任务列表只是辅助信息 */
    }
  }

  /* ---------------- 接线 ---------------- */

  els.btnStart.addEventListener('click', () => call(() => timerApi.start({ taskId: els.task.value || null })));
  els.btnPause.addEventListener('click', () => call(() => timerApi.pause()));
  els.btnStop.addEventListener('click', () => call(() => timerApi.stop()));

  $('btn-snooze-hour').addEventListener('click', () =>
    reminderAction(() => bridge.reminders.snooze(60), '已推迟 1 小时，期间不打扰。'),
  );
  $('btn-pause-day').addEventListener('click', () =>
    reminderAction(() => bridge.reminders.pauseToday(), '今天不再提醒，明天自动恢复。'),
  );
  $('btn-resume-day').addEventListener('click', () =>
    reminderAction(() => bridge.reminders.resume(), '提醒已恢复。'),
  );

  /** 页面入场：拉一次状态 + 开每秒心跳 + 定时刷新提醒摘要 */
  async function boot() {
    if (!timerApi) {
      showBanner('计时功能要在 StudyDesk 应用里用（当前是浏览器预览，没有 preload 桥）。', 'warn');
      els.btnStart.disabled = true;
      els.btnPause.disabled = true;
      els.btnStop.disabled = true;
      return;
    }

    timerApi.onChange((status) => {
      current = status;
      paint();
    });

    try {
      applyResult(await timerApi.status());
    } catch (err) {
      showBanner(`读取计时状态失败：${err && err.message ? err.message : err}`, 'bad');
    }

    await loadTasks();

    await refreshSummary();

    // 面板开着的时候也隔一会儿刷一次，否则暂停/推迟的状态会一直是旧的
    setInterval(refreshSummary, 60_000);
  }

  return { boot, refreshSummary, refreshTasks: loadTasks, applyResult, paint, showBanner, current: () => current };
}
