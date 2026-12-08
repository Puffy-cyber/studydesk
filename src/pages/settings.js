/**
 * pages/settings.js —— 设置页（M4）+ 数据导出导入（M7）
 *
 * 表单里的东西一律「读出来 → 交给主进程清洗」，不在前端做校验：
 * 前端校验只是提示，真正的白名单重建和范围钳制在 electron/settings.js。
 *
 * 数据出门这一段同理：密码在页面里只活到点按钮那一刻，
 * 加密、解密、合并全在主进程，明文数据从不进渲染进程。
 */
import { $, el, createBanner } from '../ui/dom.js';
import { THEMES, normalizeTheme } from '../data/themes.js';
import { MATERIALS, sanitizeAppearance } from '../data/appearance.js';
import { applyAppearance, getAppearance } from '../ui/appearance.js';
import { describeTransferError, MIN_PASSWORD_LEN } from '../data/transfer-text.js';

const DAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

/** 覆盖导入的二次确认窗口：第一次点变红，4 秒内再点一次才真做 */
const OVERWRITE_CONFIRM_MS = 4000;

export function mountSettingsPage({ bridge }) {
  const els = {
    list: $('win-list'),
    threshold: $('input-threshold'),
    snooze: $('input-snooze'),
    grace: $('input-grace'),
    quotes: $('input-quotes'),
    exportPassword: $('input-export-password'),
    exportPassword2: $('input-export-password2'),
    importPassword: $('input-import-password'),
    importMode: $('select-import-mode'),
    btnExport: $('btn-export'),
    btnImport: $('btn-import'),
    themeGrid: $('theme-grid'),
    accent: $('input-accent'),
    bg: $('input-bg'),
    btnAccentReset: $('btn-accent-reset'),
    btnBgReset: $('btn-bg-reset'),
    wallpaperPreview: $('wallpaper-preview'),
    btnPickWallpaper: $('btn-pick-wallpaper'),
    btnClearWallpaper: $('btn-clear-wallpaper'),
    wallpaperName: $('wallpaper-name'),
    wallpaperDim: $('input-wallpaper-dim'),
    wallpaperDimValue: $('wallpaper-dim-value'),
    wallpaperBlur: $('input-wallpaper-blur'),
    wallpaperBlurValue: $('wallpaper-blur-value'),
    glass: $('input-glass'),
    glassValue: $('glass-value'),
    materialGrid: $('material-grid'),
  };

  const message = createBanner($('settings-banner'));

  /** 背景图的 data URL 不进表单控件，单独存一份 */
  let currentWallpaper = null;
  let activeMaterial = 'liquid';

  function buildWindowRow(win) {
    const row = el('div', 'win-row');
    row.dataset.id = win.id || '';

    const enabled = el('input', 'win-enabled');
    enabled.type = 'checkbox';
    enabled.checked = win.enabled !== false;
    enabled.title = '启用这个时段';

    const days = el('div', 'day-picker');
    DAY_LABELS.forEach((label, index) => {
      const day = index + 1;
      const btn = el('button', 'day-btn', label);
      btn.type = 'button';
      btn.dataset.day = String(day);
      btn.classList.toggle('is-on', Array.isArray(win.days) && win.days.includes(day));
      btn.addEventListener('click', () => btn.classList.toggle('is-on'));
      days.append(btn);
    });

    const start = el('input', 'win-start');
    start.type = 'time';
    start.value = win.start || '07:00';

    const end = el('input', 'win-end');
    end.type = 'time';
    end.value = win.end || '12:00';

    const interval = el('input', 'win-interval');
    interval.type = 'number';
    interval.min = '1';
    interval.max = '480';
    interval.value = String(win.interval ?? 30);

    const intervalWrap = el('span', 'field-inline');
    intervalWrap.append(interval, document.createTextNode('分钟'));

    const remove = el('button', 'btn btn-ghost win-remove', '删除');
    remove.type = 'button';
    remove.addEventListener('click', () => row.remove());

    row.append(enabled, days, start, document.createTextNode('→'), end, intervalWrap, remove);
    return row;
  }

  function collectWindows() {
    return [...els.list.children].map((row) => ({
      id: row.dataset.id || undefined,
      days: [...row.querySelectorAll('.day-btn.is-on')].map((b) => Number(b.dataset.day)),
      start: row.querySelector('.win-start').value,
      end: row.querySelector('.win-end').value,
      interval: Number(row.querySelector('.win-interval').value),
      enabled: row.querySelector('.win-enabled').checked,
    }));
  }

  /* ---------------- 外观 ---------------- */

  /**
   * 主题色卡：颜色由 THEMES 里的 plate 提供（与 themes.css 同源），
   * 点一下立刻换，不需要点保存——换主题是最该"所见即所得"的设置。
   */
  function markActiveTheme(key) {
    for (const btn of els.themeGrid.querySelectorAll('.theme-option')) {
      btn.classList.toggle('is-active', btn.dataset.theme === key);
      btn.setAttribute('aria-pressed', btn.dataset.theme === key ? 'true' : 'false');
    }
  }

  async function applyTheme(key) {
    const theme = normalizeTheme(key);
    // 先改 DOM：即使落盘失败，界面也已经变了，不会出现"点了没反应"
    document.documentElement.dataset.theme = theme;
    markActiveTheme(theme);
    refreshComputedColors();

    if (!bridge || !bridge.theme) return;
    try {
      const res = await bridge.theme.set(theme);
      if (!res || !res.ok) message('已切换，但没能保存：下次启动会回到原来的外观。', 'warn');
    } catch (err) {
      message(`已切换，但保存失败：${err && err.message ? err.message : err}`, 'warn');
    }
  }

  function renderThemeOptions() {
    els.themeGrid.replaceChildren();
    for (const theme of THEMES) {
      const btn = el('button', 'theme-option');
      btn.type = 'button';
      btn.dataset.theme = theme.key;
      btn.setAttribute('aria-pressed', 'false');

      const plate = el('span', 'theme-plate');
      for (let i = 0; i < 3; i += 1) plate.append(el('span'));
      plate.style.setProperty('--swatch-bg', theme.plate.bg);
      plate.style.setProperty('--swatch-glass', theme.plate.glass);
      plate.style.setProperty('--swatch-accent', theme.plate.accent);
      plate.style.setProperty('--swatch-dim', theme.plate.dim);

      const name = el('span', 'theme-name', theme.name);
      btn.append(plate, name);
      btn.title = theme.hint;
      btn.setAttribute('data-tip', theme.hint);
      btn.addEventListener('click', () => applyTheme(theme.key));
      els.themeGrid.append(btn);
    }
    markActiveTheme(normalizeTheme(document.documentElement.dataset.theme));
  }

  /* ---------------- 外观：自定义颜色 / 背景图 / 玻璃质感 ---------------- */

  /** 取主题当前的有效颜色，给"跟随主题"的颜色框当一个合理的起始值 */
  function computedColor(varName, fallback) {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return /^#[0-9a-f]{6}$/i.test(raw) ? raw : fallback;
  }

  function refreshComputedColors() {
    if (els.accent.dataset.follow === '1') els.accent.value = computedColor('--warm', '#ffcf99');
    if (els.bg.dataset.follow === '1') els.bg.value = computedColor('--bg', '#08080b');
  }

  function markActiveMaterial(key) {
    for (const btn of els.materialGrid.querySelectorAll('.material-option')) {
      const active = btn.dataset.material === key;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function renderMaterialOptions() {
    els.materialGrid.replaceChildren();
    for (const material of MATERIALS) {
      const btn = el('button', 'material-option');
      btn.type = 'button';
      btn.dataset.material = material.key;
      btn.setAttribute('aria-pressed', 'false');
      btn.setAttribute('data-tip', material.hint);
      btn.append(
        el('span', 'material-name', material.name),
        el('span', 'material-hint', material.hint),
      );
      btn.addEventListener('click', () => {
        activeMaterial = material.key;
        markActiveMaterial(material.key);
        commitAppearance();
      });
      els.materialGrid.append(btn);
    }
    markActiveMaterial(activeMaterial);
  }

  function appearanceForm() {
    return {
      ...getAppearance(),
      accent: els.accent.dataset.follow === '1' ? null : els.accent.value,
      bg: els.bg.dataset.follow === '1' ? null : els.bg.value,
      material: activeMaterial,
      glass: Number(els.glass.value),
      wallpaper: currentWallpaper,
      wallpaperDim: Number(els.wallpaperDim.value),
      wallpaperBlur: Number(els.wallpaperBlur.value),
    };
  }

  function paintAppearanceForm(a) {
    const clean = sanitizeAppearance(a);
    currentWallpaper = clean.wallpaper;
    activeMaterial = clean.material;

    els.accent.dataset.follow = clean.accent ? '0' : '1';
    els.bg.dataset.follow = clean.bg ? '0' : '1';
    els.accent.value = clean.accent || computedColor('--warm', '#ffcf99');
    els.bg.value = clean.bg || computedColor('--bg', '#08080b');
    els.glass.value = String(clean.glass);
    els.wallpaperDim.value = String(clean.wallpaperDim);
    els.wallpaperBlur.value = String(clean.wallpaperBlur);
    els.glassValue.textContent = `${clean.glass}%`;
    els.wallpaperDimValue.textContent = `${clean.wallpaperDim}%`;
    els.wallpaperBlurValue.textContent = `${clean.wallpaperBlur}px`;
    markActiveMaterial(clean.material);

    if (clean.wallpaper) {
      els.wallpaperPreview.classList.remove('is-empty');
      els.wallpaperPreview.textContent = '';
      els.wallpaperPreview.style.backgroundImage = `url("${clean.wallpaper}")`;
      els.wallpaperName.textContent = '已设置';
    } else {
      els.wallpaperPreview.classList.add('is-empty');
      els.wallpaperPreview.textContent = '—';
      els.wallpaperPreview.style.backgroundImage = 'none';
      els.wallpaperName.textContent = '未设置';
    }
  }

  /** 只改 DOM，立刻见效；滑杆拖动时不写盘 */
  function previewAppearance() {
    const next = appearanceForm();
    applyAppearance(next);
    els.glassValue.textContent = `${next.glass}%`;
    els.wallpaperDimValue.textContent = `${next.wallpaperDim}%`;
    els.wallpaperBlurValue.textContent = `${next.wallpaperBlur}px`;
    return next;
  }

  /** 落盘。失败也要讲清楚：界面已经变了，只是下次启动会回去 */
  function commitAppearance() {
    const next = previewAppearance();
    if (!bridge || !bridge.appearance) return;
    try {
      Promise.resolve(bridge.appearance.set(next))
        .then((res) => {
          if (!res || !res.ok) message('已生效，但没能保存：下次启动会回到原来的外观。', 'warn');
        })
        .catch((err) => message(`已生效，但保存失败：${err && err.message ? err.message : err}`, 'warn'));
    } catch (err) {
      message(`已生效，但保存失败：${err && err.message ? err.message : err}`, 'warn');
    }
  }

  async function pickWallpaper() {
    if (!bridge || !bridge.appearance) {
      message('选择背景图需要在 StudyDesk 应用里做。', 'warn');
      return;
    }
    const done = busy(els.btnPickWallpaper, '读取中…');
    try {
      const res = await bridge.appearance.pickWallpaper();
      if (!res || !res.ok) {
        message(`读取图片失败：${(res && res.error) || '未知错误'}`, 'bad');
        return;
      }
      const d = res.data || {};
      if (d.canceled) return;
      if (d.error) {
        message(d.error === 'image-too-large' ? '这张图太大了，换一张小一点的。' : '读不出这张图，换一张试试。', 'bad');
        return;
      }
      currentWallpaper = d.dataUrl || null;
      commitAppearance();
      message('背景图已应用。', 'ok');
    } catch (err) {
      message(`读取图片失败：${err && err.message ? err.message : err}`, 'bad');
    } finally {
      done();
    }
  }

  function render(settings) {
    els.list.replaceChildren();
    (settings.windows ?? []).forEach((win) => els.list.append(buildWindowRow(win)));
    els.threshold.value = String(settings.checkinThresholdMin ?? 30);
    els.snooze.value = String(settings.snoozeMinutes ?? 5);
    els.grace.checked = settings.streakTodayGrace !== false;
    els.quotes.value = (settings.quotes ?? []).map((q) => q.text).join('\n');

    // 覆盖导入会把文件里的 settings 整个换掉：主题可能和当前窗口不一致，跟着改过来。
    // 但命令行临时指定的主题（--theme=light）要赢——那是开发/截图时明确要求的。
    const theme = normalizeTheme(settings.theme);
    const fixed = document.documentElement.dataset.themeFixed === '1';
    if (!fixed && document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
    markActiveTheme(document.documentElement.dataset.theme);
    paintAppearanceForm(settings.appearance);
  }

  async function load() {
    if (!bridge) {
      message('设置需要在 StudyDesk 应用里改。', 'warn');
      return;
    }
    try {
      const res = await bridge.settings.get();
      if (!res || !res.ok) {
        message(`读取设置失败：${(res && res.error) || '未知错误'}`, 'bad');
        return;
      }
      render(res.data);
      message('');
    } catch (err) {
      message(`读取设置失败：${err && err.message ? err.message : err}`, 'bad');
    }
  }

  async function save() {
    const payload = {
      windows: collectWindows(),
      checkinThresholdMin: Number(els.threshold.value),
      snoozeMinutes: Number(els.snooze.value),
      streakTodayGrace: els.grace.checked,
      quotes: els.quotes.value
        .split('\n')
        .map((text, i) => ({ id: `q${i + 1}`, text }))
        .filter((q) => q.text.trim().length > 0),
      // 外观有独立通道即时保存，这里也要带上，否则一次「保存设置」会把它回滚
      appearance: appearanceForm(),
    };

    try {
      const res = await bridge.settings.save(payload);
      if (!res || !res.ok) {
        message(`保存失败：${(res && res.error) || '未知错误'}`, 'bad');
        return false;
      }
      if (!res.data.ok) {
        message(res.data.errors.join('；'), 'bad');
        return false;
      }
      message('已保存。', 'ok');
      await load();
      return true;
    } catch (err) {
      message(`保存失败：${err && err.message ? err.message : err}`, 'bad');
      return false;
    }
  }

  /* ---------------- 数据出门（M7） ---------------- */

  /** 导出/导入期间把按钮按住，别让手快的用户点两次 KDF */
  function busy(button, label) {
    const previous = button.textContent;
    button.disabled = true;
    button.textContent = label;
    return () => {
      button.disabled = false;
      button.textContent = previous;
    };
  }

  function dataApi() {
    return bridge && bridge.data ? bridge.data : null;
  }

  function bytesText(bytes) {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  async function exportArchive() {
    const api = dataApi();
    if (!api) {
      message('导出需要在 StudyDesk 应用里做。', 'warn');
      return;
    }

    const password = els.exportPassword.value;
    if ([...password].length < MIN_PASSWORD_LEN) {
      message(`密码至少 ${MIN_PASSWORD_LEN} 位——这个密码是唯一的钥匙。`, 'bad');
      return;
    }
    if (password !== els.exportPassword2.value) {
      message('两次输入的密码不一样。', 'bad');
      return;
    }

    const done = busy(els.btnExport, '正在加密…');
    message('正在加密，大约一两秒…', 'warn');
    try {
      const res = await api.exportArchive(password);
      // 无论成败都清掉输入框：密码不该在界面上多留一秒
      els.exportPassword.value = '';
      els.exportPassword2.value = '';

      if (!res || !res.ok) {
        message(`导出失败：${describeTransferError(res && res.error)}`, 'bad');
        return;
      }
      const d = res.data;
      message(
        `已导出 ${d.segments} 条记录、${d.tasks} 个任务（${bytesText(d.bytes)}）到 ${d.path}。密码丢了就打不开了，请自己记住。`,
        'ok',
      );
    } catch (err) {
      message(`导出失败：${err && err.message ? err.message : err}`, 'bad');
    } finally {
      done();
    }
  }

  /** 覆盖模式的二次确认：按钮变红、改字，4 秒内再点才执行 */
  let overwriteArmed = 0;
  function disarmOverwrite() {
    overwriteArmed = 0;
    els.btnImport.classList.remove('btn-danger');
    els.btnImport.textContent = '选择文件导入…';
  }

  async function importArchive() {
    const api = dataApi();
    if (!api) {
      message('导入需要在 StudyDesk 应用里做。', 'warn');
      return;
    }

    const mode = els.importMode.value === 'replace' ? 'replace' : 'merge';

    if (mode === 'replace' && Date.now() > overwriteArmed) {
      overwriteArmed = Date.now() + OVERWRITE_CONFIRM_MS;
      els.btnImport.classList.add('btn-danger');
      els.btnImport.textContent = '确认覆盖？再点一次';
      message('覆盖会清空现有的全部记录和任务（会先自动备份一份）。4 秒内再点一次才执行。', 'warn');
      setTimeout(() => {
        if (Date.now() >= overwriteArmed) disarmOverwrite();
      }, OVERWRITE_CONFIRM_MS + 200);
      return;
    }
    disarmOverwrite();

    const password = els.importPassword.value;
    if (!password) {
      message('请输入这个文件的密码。', 'bad');
      return;
    }

    const done = busy(els.btnImport, '正在导入…');
    message('正在解密并合并…', 'warn');
    try {
      const res = await api.importArchive(password, mode);
      els.importPassword.value = '';

      if (!res || !res.ok) {
        message(`导入失败：${describeTransferError(res && res.error)}`, 'bad');
        return;
      }

      const d = res.data;
      if (d.mode === 'replace') {
        message(
          `覆盖完成：现在有 ${d.stats.segments} 条记录、${d.stats.tasks} 个任务、${d.stats.lists} 个清单。原数据已备份到 ${d.backup}。`,
          'ok',
        );
      } else {
        const s = d.stats;
        const skipped = s.invalid.segments + s.invalid.tasks + s.invalid.lists;
        message(
          `合并完成：记录新增 ${s.segments.added}、更新 ${s.segments.updated}、保留本地 ${s.segments.kept}；` +
            `任务新增 ${s.tasks.added}、清单新增 ${s.lists.added}。` +
            (skipped > 0 ? `跳过 ${skipped} 条不完整的数据。` : ''),
          skipped > 0 ? 'warn' : 'ok',
        );
      }

      // 导入会改设置和记录：重新读一遍表单，别让页面显示的还是旧值
      await load();
    } catch (err) {
      message(`导入失败：${err && err.message ? err.message : err}`, 'bad');
    } finally {
      done();
    }
  }

  renderThemeOptions();
  renderMaterialOptions();
  paintAppearanceForm(getAppearance());

  /* 颜色与滑杆：拖动时只预览，松手才落盘 */
  for (const input of [els.accent, els.bg]) {
    input.addEventListener('input', () => {
      input.dataset.follow = '0';
      previewAppearance();
    });
    input.addEventListener('change', commitAppearance);
  }

  for (const [input, label, suffix] of [
    [els.glass, els.glassValue, '%'],
    [els.wallpaperDim, els.wallpaperDimValue, '%'],
    [els.wallpaperBlur, els.wallpaperBlurValue, 'px'],
  ]) {
    input.addEventListener('input', () => {
      label.textContent = `${input.value}${suffix}`;
      previewAppearance();
    });
    input.addEventListener('change', commitAppearance);
  }

  els.btnAccentReset.addEventListener('click', () => {
    els.accent.dataset.follow = '1';
    els.accent.value = computedColor('--warm', '#ffcf99');
    commitAppearance();
  });
  els.btnBgReset.addEventListener('click', () => {
    els.bg.dataset.follow = '1';
    els.bg.value = computedColor('--bg', '#08080b');
    commitAppearance();
  });
  els.btnPickWallpaper.addEventListener('click', pickWallpaper);
  els.btnClearWallpaper.addEventListener('click', () => {
    currentWallpaper = null;
    paintWallpaperPreviewOnly();
    commitAppearance();
  });

  /** 只刷缩略图，不动其他控件（清除按钮用） */
  function paintWallpaperPreviewOnly() {
    els.wallpaperPreview.classList.add('is-empty');
    els.wallpaperPreview.textContent = '—';
    els.wallpaperPreview.style.backgroundImage = 'none';
    els.wallpaperName.textContent = '未设置';
  }

  els.btnExport.addEventListener('click', exportArchive);
  els.btnImport.addEventListener('click', importArchive);
  els.importMode.addEventListener('change', disarmOverwrite);

  $('btn-add-window').addEventListener('click', () => {
    els.list.append(buildWindowRow({ days: [1, 2, 3, 4, 5], start: '19:00', end: '21:00', interval: 60, enabled: true }));
  });

  $('btn-save-settings').addEventListener('click', save);
  $('btn-reload-settings').addEventListener('click', load);

  return { load, save, showMessage: message };
}
