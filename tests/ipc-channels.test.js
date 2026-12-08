import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 因为沙箱下的 preload 只能用 CommonJS、读不到项目里的其他文件，
 * 通道名被迫写了两遍（现在是三遍：主窗口、遮罩窗口、ipc.js）。
 * 这个测试就是盯着这几份不许写岔。
 * 看着土，但比"上线后发现某个通道静默失效"划算得多。
 */

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ipcSrc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');
const maskPreloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'mask-preload.cjs'), 'utf8');
const bothPreloads = `${preloadSrc}\n${maskPreloadSrc}`;

test('所有通道名都在某个 preload 里出现过', () => {
  const channelValues = [...ipcSrc.matchAll(/:\s*'([a-z-]+:[a-z-]+)'/g)].map((m) => m[1]);

  assert.ok(channelValues.length >= 12, '未从 ipc.js 解析到通道名，正则可能要更新');
  for (const value of channelValues) {
    assert.ok(bothPreloads.includes(`'${value}'`), `两个 preload 都没有通道 '${value}'，写岔了`);
  }
});

test('两个桥互相隔离：主窗口拿不到遮罩通道，遮罩拿不到计时通道', () => {
  assert.ok(!preloadSrc.includes("'mask:ready'"), '主窗口 preload 里出现了遮罩通道');
  assert.ok(!preloadSrc.includes("'mask:respond'"), '主窗口 preload 里出现了遮罩通道');
  assert.ok(!maskPreloadSrc.includes("'timer:start'"), '遮罩 preload 里出现了计时通道');
  assert.ok(!maskPreloadSrc.includes("'settings:save'"), '遮罩 preload 里出现了设置通道');
});

test('preload 不得把 ipcRenderer 整个暴露出去', () => {
  for (const src of [preloadSrc, maskPreloadSrc]) {
    const exposed = src.slice(src.indexOf('exposeInMainWorld'));
    assert.ok(!/ipcRenderer\s*[,}]/.test(exposed), 'exposeInMainWorld 里出现了 ipcRenderer');
  }
});

test('主进程安全配置没有被改回不安全的值', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');

  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /sandbox:\s*true/);
  assert.match(mainSrc, /webSecurity:\s*true/);
  assert.ok(!/nodeIntegration:\s*true/.test(mainSrc));
});

test('遮罩窗口也用同一套安全基线', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'mask-window.js'), 'utf8');

  assert.match(src, /contextIsolation:\s*true/);
  assert.match(src, /nodeIntegration:\s*false/);
  assert.match(src, /sandbox:\s*true/);
  assert.match(src, /webSecurity:\s*true/);
  assert.match(src, /setWindowOpenHandler/, '遮罩没有禁止开新窗口');
  assert.match(src, /will-navigate/, '遮罩没有禁止导航');
});

test('每个页面都有 CSP 且不含 unsafe-inline', () => {
  for (const file of ['index.html', 'mask.html']) {
    const html = fs.readFileSync(path.join(ROOT, 'src', file), 'utf8');
    const meta = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
    assert.ok(meta, `${file} 没找到 CSP meta 标签`);
    assert.ok(!meta[1].includes('unsafe-inline'), `${file} 的 CSP 里出现了 unsafe-inline`);
    assert.ok(meta[1].includes("connect-src 'none'"), `${file} 应该禁止一切网络连接`);
  }
});

test('渲染层不使用 innerHTML / insertAdjacentHTML', () => {
  // 递归扫 src 下所有前端脚本：拆文件之后如果只盯着 app.js，这道防线就形同虚设
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return entry.name.endsWith('.js') ? [full] : [];
    });

  const files = walk(path.join(ROOT, 'src'));
  assert.ok(files.length >= 4, '没扫到前端脚本，路径可能变了');

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    assert.ok(!/\.innerHTML\s*=/.test(src), `${rel} 里给 innerHTML 赋值了`);
    assert.ok(!/insertAdjacentHTML|outerHTML|document\.write/.test(src), `${rel} 里用了危险 DOM 写入`);
  }
});

test('IPC 按页面身份授权：遮罩通道只给 mask 页', () => {
  const maskHandles = ipcSrc.match(/MASK_CHANNELS\.MASK_(READY|RESPOND)[\s\S]{0,300}?'mask'\s*[,)]/g) ?? [];
  assert.equal(maskHandles.length, 2, '遮罩的两个通道都要显式限定给 mask 页');

  assert.ok(
    !/CHANNELS\.(TIMER|SETTINGS|REMINDER)_\w+[\s\S]{0,120}?'mask'/.test(ipcSrc),
    '主窗口的通道被误授权给遮罩页了',
  );
});
