/**
 * pages/stats.js —— 统计页（M5）
 *
 * 数据来源：主进程只负责给"原始记录"，一切数字都在这里用 data/aggregate.js 算出来。
 * 这么做的好处是——统计口径只有一份实现，改口径只改 aggregate.js，
 * 而且它已经被 27 条纯函数测试盯着。
 */
import { $, el } from '../ui/dom.js';
import { formatDuration, dailyTotals, streak, averagePerDay, weekTotals, topDays, totalSeconds, averageByWeekday } from '../data/aggregate.js';
import { addDays, dateKey, startOfWeekKey, weekdayISO } from '../data/day.js';
import { dayLabel } from '../ui/format.js';

/** 热力图最少/最多画几周；实际周数按卡片宽度算，见 weeksForWidth */
const WEEKS = 17;
const HEAT_CELL = 16;
const HEAT_GAP = 5;
const HEAT_MIN_WEEKS = 13;
const HEAT_MAX_WEEKS = 53;

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

/**
 * 按可用宽度反算能铺几周。
 *
 * 原来是写死的 17 周：格子总宽 352px，卡片内容区 745px，于是左右各空 190px，
 * 看上去像图没画完。改成跟着宽度走——窗口多宽就铺多宽，上下限防止太挤或无限长。
 * 页面还没显示（display:none）时 clientWidth 是 0，退回默认周数。
 */
function weeksForWidth(width) {
  if (!Number.isFinite(width) || width <= 0) return WEEKS;
  const fit = Math.floor((width + HEAT_GAP) / (HEAT_CELL + HEAT_GAP));
  return Math.min(HEAT_MAX_WEEKS, Math.max(HEAT_MIN_WEEKS, fit));
}

/** 分钟数 → 热力等级。0 单独一档，否则"没学"和"学了 1 分钟"看起来一样 */
function levelOf(seconds) {
  const minutes = seconds / 60;
  if (seconds <= 0) return 0;
  if (minutes < 30) return 1;
  if (minutes < 60) return 2;
  if (minutes < 120) return 3;
  return 4;
}

/**
 * 统计卡片用的紧凑写法："80 小时 15 分"。
 * 卡片只有四分之一宽，formatDuration 的"80 小时 15 分钟"会折行把四张卡片挤得高低不齐。
 */
function compactDuration(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const mins = Math.round(total / 60);
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
}

export function mountStatsPage({ bridge }) {
  const els = {
    total: $('stat-total'),
    average: $('stat-average'),
    streak: $('stat-streak-big'),
    week: $('stat-week'),
    heatmap: $('heatmap'),
    heatMonths: $('heat-months'),
    heatRange: $('heat-range'),
    weekBars: $('week-bars'),
    weekdayBars: $('weekday-bars'),
    topList: $('top-days'),
    empty: $('stats-empty'),
  };

  /** 记住上一次的数据：窗口缩放时用它重画，不必再往主进程要一遍 */
  let latest = null;
  /** 上一次实际画了几周，避免每像素缩放都重排 300 个格子 */
  let heatWeeks = 0;

  function renderHeatmap(totals, todayKey) {
    const weeks = weeksForWidth(els.heatmap.clientWidth);
    heatWeeks = weeks;
    els.heatmap.replaceChildren();
    const thisWeekStart = startOfWeekKey(todayKey);
    const firstKey = addDays(thisWeekStart, -7 * (weeks - 1));
    if (els.heatRange) els.heatRange.textContent = `最近 ${weeks} 周`;

    for (let w = 0; w < weeks; w += 1) {
      for (let d = 0; d < 7; d += 1) {
        const key = addDays(firstKey, w * 7 + d);
        const cell = el('div', `heat-cell l${levelOf(totals[key] ?? 0)}`);
        cell.dataset.key = key;
        if (key > todayKey) {
          cell.classList.add('is-future');
          cell.title = `${dayLabel(key)} · 还没到`;
          cell.dataset.detail = cell.title;
        } else {
          const seconds = totals[key] ?? 0;
          cell.title = `${dayLabel(key)} · ${seconds > 0 ? formatDuration(seconds) : '没学'}`;
          cell.dataset.detail = cell.title;
        }
        if (key === todayKey) cell.classList.add('is-today');
        els.heatmap.append(cell);
      }
    }

    renderHeatMonths(firstKey, weeks);
  }

  /**
   * 月份刻度。铺满宽度后一屏有三十多列，没有月份标记就只看到一片格子。
   * 只在"这一周的周一进入新月份"时打一个标，位置按列宽算，和格子严格对齐。
   */
  function renderHeatMonths(firstKey, weeks) {
    if (!els.heatMonths) return;
    els.heatMonths.replaceChildren();

    const step = HEAT_CELL + HEAT_GAP;
    const width = els.heatMonths.clientWidth || 745;
    // 「12 月」大约 32px 宽；右边放不下就不画，免得贴着卡片边缘被裁
    const maxLeft = Math.max(0, width - 36);
    let lastMonth = null;
    let lastLeft = -Infinity;
    for (let w = 0; w < weeks; w += 1) {
      const month = addDays(firstKey, w * 7).slice(5, 7);
      if (month === lastMonth) continue;
      lastMonth = month;
      const left = w * step;
      // 周数多时相邻两个月份可能只差 21px，两个标会叠成一团；只保留间隔够的
      if (left - lastLeft < 46 || left > maxLeft) continue;
      lastLeft = left;
      const label = el('span', 'heat-month', `${Number(month)} 月`);
      label.style.left = `${left}px`;
      els.heatMonths.append(label);
    }
  }

  function renderWeek(totals, todayKey) {
    const week = weekTotals(totals, todayKey);
    els.weekBars.replaceChildren();

    const max = Math.max(1, ...week.days.map((d) => d.seconds));
    week.days.forEach((day, index) => {
      const col = el('div', 'bar-col');
      const isToday = todayKey === day.dateKey;

      // 数值放在柱子外侧：柱子高矮不同，数字跟着柱子浮动会一行高一行低，读不出比较
      const value = el('span', 'bar-value', day.seconds > 0 ? compactDuration(day.seconds) : '');
      if (isToday) value.classList.add('is-today');

      const track = el('div', 'bar-track');
      const bar = el('div', 'bar');
      if (day.seconds > 0) {
        // 高度用百分比：不用内联 style 也做得到，但这里只调高度，允许
        bar.style.height = `${Math.round((day.seconds / max) * 100)}%`;
      } else {
        // 0 分钟不画柱子。原来 .bar 的 min-height:3px 会让"没学"出现一条绿柱，
        // 看起来像学了 1 分钟；改成一条贴基线的灰线，明确是零。
        bar.classList.add('is-zero');
      }
      if (isToday) bar.classList.add('is-today');
      track.append(bar);

      const label = el('span', 'bar-label', WEEKDAY_LABELS[index]);
      if (isToday) label.classList.add('is-today');

      col.append(value, track, label);
      col.title = `${dayLabel(day.dateKey)} · ${day.seconds > 0 ? formatDuration(day.seconds) : '没学'}`;
      col.dataset.detail = col.title;
      els.weekBars.append(col);
    });

    return week.totalSeconds;
  }

  function renderWeekdays(totals, todayKey) {
    const rows = averageByWeekday(totals, { todayKey });
    els.weekdayBars.replaceChildren();

    const max = Math.max(1, ...rows.map((r) => r.averageSeconds));
    for (const row of rows) {
      const line = el('div', 'hbar');
      const label = el('span', 'hbar-label', `周${WEEKDAY_LABELS[row.weekday - 1]}`);

      const track = el('div', 'hbar-track');
      const fill = el('div', 'hbar-fill');
      fill.style.width = `${Math.round((row.averageSeconds / max) * 100)}%`;
      track.append(fill);

      const value = el('span', 'hbar-value', row.days > 0 ? compactDuration(row.averageSeconds) : '—');
      line.append(label, track, value);
      line.title = `样本 ${row.days} 天，其中 0 分钟的日子也算进分母`;
      line.dataset.detail = `周${WEEKDAY_LABELS[row.weekday - 1]} · ${row.days > 0 ? compactDuration(row.averageSeconds) : '无样本'}`;
      els.weekdayBars.append(line);
    }
  }

  function renderTop(totals) {
    const list = topDays(totals, 5);
    els.topList.replaceChildren();

    if (list.length === 0) {
      els.topList.append(el('li', 'empty-line', '还没有记录'));
      return;
    }

    list.forEach((row, index) => {
      const li = el('li', 'top-item');
      li.append(
        el('span', 'top-rank', String(index + 1)),
        el('span', 'top-date', dayLabel(row.dateKey)),
        el('span', 'top-value', formatDuration(row.seconds)),
      );
      li.dataset.detail = `${dayLabel(row.dateKey)} · ${formatDuration(row.seconds)}`;
      els.topList.append(li);
    });
  }

  async function refresh() {
    if (!bridge || !bridge.segments) return;

    const [segRes, settingsRes] = await Promise.all([bridge.segments.list({}), bridge.settings.get()]);
    if (!segRes || !segRes.ok) return;

    const segments = segRes.data.segments;
    const settings = settingsRes && settingsRes.ok ? settingsRes.data : {};
    const thresholdMinutes = settings.checkinThresholdMin ?? 30;
    const graceToday = settings.streakTodayGrace !== false;

    const nowTs = segRes.data.serverNow ?? Date.now();
    const todayKey = dateKey(nowTs);
    const totals = dailyTotals(segments);

    els.empty.hidden = segments.length > 0;

    els.total.textContent = compactDuration(totalSeconds(segments));
    els.average.textContent = compactDuration(averagePerDay(totals, { todayKey }));
    els.streak.textContent = `${streak(totals, { todayKey, thresholdMinutes, graceToday })} 天`;

    const weekSeconds = renderWeek(totals, todayKey);
    els.week.textContent = compactDuration(weekSeconds);

    latest = { totals, todayKey };

    renderHeatmap(totals, todayKey);
    renderWeekdays(totals, todayKey);
    renderTop(totals);
  }

  // 窗口拉宽/缩窄后重算周数。只在"能放的周数真的变了"时才重排，
  // 否则拖一下窗口就会重建三百个格子。
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!latest) return;
      const width = els.heatmap.clientWidth;
      if (width > 0 && weeksForWidth(width) !== heatWeeks) {
        renderHeatmap(latest.totals, latest.todayKey);
      }
    }, 150);
  });

  /** 供测试/调试：暴露当前热力等级规则 */
  return { refresh, levelOf, todayIsoWeekday: () => weekdayISO(dateKey(Date.now())) };
}
