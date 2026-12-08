/**
 * app.js —— 渲染进程入口（只负责启动和路由）
 *
 * 页面逻辑在 pages/ 下面，一个页面一个文件：
 *   pages/timer.js        计时 + 提醒的即时操作
 *   pages/settings.js     设置表单
 *   pages/diagnostics.js  诊断面板
 *
 * 加一个页面只需要三步：index.html 里加 <section id="page-x">、
 * 侧边栏加 data-page="x"、然后 registerRoute('x', …)。
 *
 * 两条全局规矩：
 *   1. 所有文本用 textContent，不用 innerHTML（有静态测试盯着）。
 *   2. 计时数字由「开始时间戳 + 当前时间」算，绝不累加。
 *
 * 全局层：图标导航 / tooltip / 滚轮调速在这里一次性装好，
 * 页面模块不需要知道它们的存在。
 */
import { $, createBanner } from './ui/dom.js';
import { paintNavIcons } from './ui/icons.js';
import { mountTooltip } from './ui/tooltip.js';
import { mountWheelGuard } from './ui/wheel-guard.js';
import { mountAppearance } from './ui/appearance.js';
import { mountDiagnostics } from './pages/diagnostics.js';
import { mountHistoryPage } from './pages/history.js';
import { mountSettingsPage } from './pages/settings.js';
import { mountStatsPage } from './pages/stats.js';
import { mountTasksPage } from './pages/tasks.js';
import { mountTimerPage } from './pages/timer.js';

const bridge = window.studyDesk;

/** 路由表：名字 → { el, onShow } */
const routes = new Map();

/* ------------------------------------------------------------------ *
 * 透镜层：导航选中态是一块滑动的玻璃，不是背景色
 * ------------------------------------------------------------------ */

const navLens = $('nav-lens');

function moveNavLens(btn) {
  if (!navLens || !btn) return;
  navLens.style.transform = `translate(-50%, ${btn.offsetTop}px)`;
  navLens.classList.add('is-ready');
}

/* ------------------------------------------------------------------ *
 * 路由
 * ------------------------------------------------------------------ */

function registerRoute(name, sectionEl, { onShow } = {}) {
  if (!sectionEl) return;
  routes.set(name, { el: sectionEl, onShow });
}

async function switchPage(name) {
  if (!routes.has(name)) return;
  for (const [key, route] of routes) route.el.hidden = key !== name;
  document.querySelectorAll('.nav-item[data-page]').forEach((btn) => {
    const active = btn.dataset.page === name;
    btn.classList.toggle('is-active', active);
    if (active) moveNavLens(btn);
  });
  const route = routes.get(name);
  if (route.onShow) await route.onShow();
}

/* ------------------------------------------------------------------ *
 * 组装
 * ------------------------------------------------------------------ */

paintNavIcons();
mountTooltip();
mountWheelGuard();
mountAppearance({ bridge });

const showBanner = createBanner($('banner'));

const timerPage = mountTimerPage({ bridge });
const tasksPage = mountTasksPage({ bridge, goToPage: switchPage });
const settingsPage = mountSettingsPage({ bridge });
const statsPage = mountStatsPage({ bridge });
const historyPage = mountHistoryPage({ bridge });
const diagnostics = mountDiagnostics({ bridge, showBanner });

// 计时页要跟着"任务"页的新建/删除刷新下拉框，否则切页回来还是旧选项
registerRoute('timer', $('page-timer'), { onShow: () => timerPage.refreshTasks() });
registerRoute('tasks', $('page-tasks'), { onShow: () => tasksPage.refresh() });
registerRoute('stats', $('page-stats'), { onShow: () => statsPage.refresh() });
registerRoute('history', $('page-history'), { onShow: () => historyPage.refresh() });
registerRoute('settings', $('page-settings'), { onShow: () => settingsPage.load() });

document.querySelectorAll('.nav-item[data-page]').forEach((btn) => {
  btn.addEventListener('click', () => switchPage(btn.dataset.page));
});

moveNavLens(document.querySelector('.nav-item.is-active'));
window.addEventListener('resize', () => moveNavLens(document.querySelector('.nav-item.is-active')));

/* ------------------------------------------------------------------ *
 * 启动
 * ------------------------------------------------------------------ */

async function boot() {
  await timerPage.boot();
  await diagnostics.run();
}

boot();
