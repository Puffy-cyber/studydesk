/**
 * 启动器：绕开 ELECTRON_RUN_AS_NODE 这个坑。
 *
 * 背景：WorkBuddy / VS Code 这类"本身是 Electron 应用"的程序，会给子进程
 * 设 ELECTRON_RUN_AS_NODE=1。electron.exe 读到它就退化成纯 Node 运行，
 * 于是 `require('electron')` 只拿到一个路径字符串，主进程报
 * "does not provide an export named 'app'"——看起来像代码写错了，其实是环境。
 *
 * 这里显式删掉那个变量再拉起真正的可执行文件，这样 bash / PowerShell / cmd
 * 三种终端下 `npm start` 行为一致，不用记 `env -u` 这种偏方。
 *
 * 用法：
 *   npm start                     正常启动
 *   npm run smoke                 = node scripts/start.mjs --smoke
 *   npm start -- --shot=a.png     额外参数原样透传
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const passthrough = process.argv.slice(2);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

// electron 包在纯 Node 下的默认导出就是可执行文件的绝对路径，
// 比走 node_modules/.bin 的 shell shim 更可靠（Windows 上尤其）。
let electronPath;
try {
  ({ default: electronPath } = await import('electron'));
} catch {
  console.error('[StudyDesk] 找不到 electron。先在 study-desk 目录执行：npm install');
  process.exit(1);
}

if (typeof electronPath !== 'string') {
  // 走到这里说明我们其实是在 Electron 里跑的，不是纯 Node
  console.error('[StudyDesk] 请用 node scripts/start.mjs 启动，不要用 electron 启动这个文件');
  process.exit(1);
}

const child = spawn(electronPath, ['.', ...passthrough], {
  cwd: ROOT,
  env,
  stdio: 'inherit',
});

child.on('error', (err) => {
  console.error(`[StudyDesk] 启动失败：${err.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
