/**
 * mask.js —— 全屏遮罩（M4）
 *
 * 只做三件事：显示当前时间、显示一句语录、把用户的回应发回主进程。
 * 这里不做任何计时或数据写入——遮罩是"显示器"，不是"控制器"。
 */

const api = window.studyMask;

const els = {
  kicker: document.getElementById('kicker'),
  clock: document.getElementById('clock'),
  quote: document.getElementById('quote-text'),
  author: document.getElementById('quote-author'),
  missed: document.getElementById('missed'),
  study: document.getElementById('btn-study'),
  snooze: document.getElementById('btn-snooze'),
};

let responded = false;

function paintClock() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  els.clock.textContent = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function respond(action) {
  if (responded) return; // 防止连点两次
  responded = true;
  try {
    await api.respond(action);
  } catch {
    // 主进程已经把窗口关了，报错也没人能看见，忽略
  }
}

els.study.addEventListener('click', () => respond('study'));
els.snooze.addEventListener('click', () => respond('snooze'));

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') respond('dismiss');
});

async function boot() {
  paintClock();
  setInterval(paintClock, 1000);

  let payload = {};
  try {
    // IPC 返的是 { ok, data } 包装，不是裸数据
    const res = await api.ready();
    if (res && res.ok && res.data) payload = res.data;
  } catch (err) {
    console.error('[mask] 读取提醒内容失败:', err);
  }

  const quote = payload.quote || {};

  els.quote.textContent = quote.text || '该开始了。';
  els.author.textContent = quote.author || '';
  els.snooze.textContent = `稍后 ${payload.snoozeMinutes || 5} 分钟`;

  // 错过多次就要说出来，否则用户会以为提醒坏了
  if (payload.missed > 0) {
    els.missed.hidden = false;
    els.missed.textContent = `刚才错过了 ${payload.missed} 次提醒，这里是最近一次。`;
  }

  if (payload.windowLabel) {
    els.kicker.textContent = payload.windowLabel;
  }

  els.study.focus();
}

boot();
