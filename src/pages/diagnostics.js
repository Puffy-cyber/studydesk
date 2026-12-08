/**
 * pages/diagnostics.js —— 诊断面板（M0 安全自检 + M2 数据状态）
 *
 * 面板只读、不改任何数据。它存在的意义是：出现问题时不用猜，
 * 也不用让用户去翻主进程日志。
 */
import { $, el } from '../ui/dom.js';

const SOURCE_LABEL = {
  data: '正常读取',
  bak: '已从 data.bak.json 恢复',
  snapshot: '已从快照恢复',
  fresh: '新建（首次启动或数据丢失）',
};

function describeStorage(s) {
  if (!s) return '未初始化';
  if (s.mode === 'error') return (s.notes && s.notes[0]) || '初始化失败';
  if (s.mode === 'read-only') return '只读模式：数据文件版本比程序新，已拒绝写入';
  const source = SOURCE_LABEL[s.source] || s.source || '未知';
  const migrated = s.migratedFrom != null ? `，已从 v${s.migratedFrom} 升级` : '';
  const rescued = s.quarantined ? '，坏文件已隔离' : '';
  return `${source}${migrated}${rescued}｜${s.segments} 条记录`;
}

export function mountDiagnostics({ bridge, showBanner }) {
  const checksEl = $('checks');
  const runtimeEl = $('runtime');

  function renderCheck(pass, label, detail = '') {
    const li = el('li', `check ${pass ? 'is-ok' : 'is-bad'}`);

    li.append(el('span', 'check-mark', pass ? '✓' : '✕'), el('span', 'check-text', label));

    if (detail) li.append(el('span', 'check-detail', detail));

    checksEl.append(li);
  }

  function renderRow(label, value) {
    const row = el('div', 'kv-row');
    row.append(el('dt', '', label), el('dd', '', value));
    runtimeEl.append(row);
  }

  async function run() {
    checksEl.replaceChildren();
    runtimeEl.replaceChildren();

    const requireGone = typeof window.require === 'undefined';
    const processGone = typeof window.process === 'undefined';

    renderCheck(requireGone, 'nodeIntegration 已关闭', requireGone ? 'window.require = undefined' : 'window.require 仍然存在，危险');
    renderCheck(processGone, 'sandbox 已开启', processGone ? 'window.process = undefined' : 'window.process 可见');
    renderCheck(!!bridge, 'preload 桥可用', bridge ? `contextBridge version ${bridge.version}` : 'window.studyDesk 缺失');

    if (!bridge) {
      renderRow('状态', '桥不可用，跳过 IPC 检测');
      return;
    }

    try {
      const res = await bridge.info();
      if (!res || !res.ok) {
        renderRow('状态', `读取失败：${res && res.error}`);
        return;
      }
      const { data } = res;
      renderRow('Electron', data.versions.electron);
      renderRow('平台', data.platform);
      renderRow('模式', data.portable.enabled ? '便携模式' : '标准模式');
      renderRow('数据文件', data.storage ? data.storage.dataFile : '未初始化');
      renderRow('数据状态', describeStorage(data.storage));

      // 崩溃恢复过就必须说出来，不能让用户以为一切正常
      if (data.timerRecovery && data.timerRecovery.recovered) {
        const mins = Math.round(data.timerRecovery.recoveredMs / 60000);
        showBanner(`上次退出时还在计时，已按心跳补记约 ${mins} 分钟（可以在历史里改）。`, 'warn');
      } else if (data.storage && data.storage.mode === 'read-only') {
        showBanner('数据文件版本比程序新，已进入只读模式：不写入任何数据。', 'bad');
      } else if (data.storage && data.storage.mode === 'error') {
        showBanner(`数据层不可用：${(data.storage.notes && data.storage.notes[0]) || '未知错误'}`, 'bad');
      }
    } catch (err) {
      renderRow('状态', String(err && err.message ? err.message : err));
    }
  }

  return { run };
}
