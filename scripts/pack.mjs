#!/usr/bin/env node
/**
 * pack.mjs —— 打一个「解压即用」的便携包（不联网、不依赖 electron-builder）
 *
 * 为什么不用 electron-builder：
 *   它把真正干活的二进制（app-builder-bin、winCodeSign、nsis…）放在运行时下载，
 *   离线或访问不了 GitHub 的机器上会静静地卡在 "packaging" 那一步——
 *   既没有报错也没有产物，比直接失败更难查。而我们要的东西非常朴素：
 *   一份 Electron 运行时 + 我们的源码 + 一个 portable.flag，压成一个 zip。
 *
 * 产物结构（以 Windows 为例）：
 *   release/StudyDesk-0.1.0-win-x64/
 *     StudyDesk.exe          ← 由 electron.exe 改名而来
 *     portable.flag          ← 有它才把数据写到同级的 data/，否则用系统标准目录
 *     resources/app/…        ← 我们的代码（electron/ src/ assets/ package.json）
 *
 * 用法：
 *   node scripts/pack.mjs           # 出目录 + zip
 *   node scripts/pack.mjs --no-zip  # 只出目录（调试最快）
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const NO_ZIP = process.argv.includes('--no-zip');

/** 进包的东西只有这些——node_modules 一个字节都不带（运行时零依赖） */
const PAYLOAD = ['electron', 'src', 'assets', 'package.json', 'LICENSE'];

const PLATFORM = process.platform;
const ARCH = process.arch;
const DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
const OUT_ROOT = path.join(ROOT, 'release');
const FOLDER_NAME = `StudyDesk-${pkg.version}-${PLATFORM === 'win32' ? 'win' : PLATFORM}-${ARCH}`;
const OUT_DIR = path.join(OUT_ROOT, FOLDER_NAME);
const ZIP_PATH = `${OUT_DIR}.zip`;

function step(msg) {
  process.stdout.write(`· ${msg}\n`);
}

function fail(msg) {
  process.stderr.write(`\n✗ ${msg}\n`);
  process.exit(1);
}

if (!fs.existsSync(DIST)) {
  fail(`找不到 Electron 运行时：${DIST}\n  先跑 npm install。`);
}

/* 1. 干净重建输出目录：残留文件会让"这次打的包"和"上次的"混在一起 */
step(`清空 ${path.relative(ROOT, OUT_DIR)}`);
fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

/* 2. 铺运行时。排除 Electron 自带的默认应用壳和体积大又用不上的调试符号 */
step('拷贝 Electron 运行时');
fs.cpSync(DIST, OUT_DIR, {
  recursive: true,
  dereference: true,
  filter: (src) => {
    const rel = path.relative(DIST, src);
    if (!rel) return true;
    const base = path.basename(rel);
    // default_app.asar：Electron 的"没带应用"占位壳，留着只会让人怀疑哪个才是入口
    if (base === 'default_app.asar') return false;
    // *.pdb 是调试符号，几十 MB，用户不会看
    if (base.endsWith('.pdb')) return false;
    return true;
  },
});

/* 3. 应用代码进 resources/app/ ——Electron 默认就在这儿找 package.json */
step('铺应用代码到 resources/app');
const APP_DIR = path.join(OUT_DIR, 'resources', 'app');
fs.mkdirSync(APP_DIR, { recursive: true });
for (const name of PAYLOAD) {
  const from = path.join(ROOT, name);
  if (!fs.existsSync(from)) fail(`缺少要打包的文件：${name}`);
  fs.cpSync(from, path.join(APP_DIR, name), { recursive: true });
}

/* 4. 便携开关：和 exe 放一起，appBaseDir() 一探就知道数据该落哪 */
fs.writeFileSync(
  path.join(OUT_DIR, 'portable.flag'),
  '存在本文件即启用便携模式：学习记录写到同级的 data/ 目录，整个文件夹拷走就搬家。\n',
  'utf8',
);

/* 5. 改 exe 的名字。改了名 Electron 仍然能跑，userData 也按新名字取 */
if (PLATFORM === 'win32') {
  const from = path.join(OUT_DIR, 'electron.exe');
  const to = path.join(OUT_DIR, 'StudyDesk.exe');
  if (!fs.existsSync(from)) fail(`运行时里没有 electron.exe，无法改名`);
  fs.renameSync(from, to);
  step('electron.exe → StudyDesk.exe');

  // 改名换不掉 exe 里嵌的图标和版本信息：资源管理器里看到的还是 Electron 的图标，
  // 属性里写着 "Electron"。这里直接改 PE 资源段（resedit，纯 JS，不联网）。
  // 注意：改了资源，Electron 自带的代码签名就失效了——我们本来也没签名。
  const icoPath = path.join(ROOT, 'assets', 'icon.ico');
  if (!fs.existsSync(icoPath)) {
    step('跳过图标嵌入：缺少 assets/icon.ico（npm run icons 可生成）');
  } else {
    try {
      const { createRequire } = await import('node:module');
      const require = createRequire(import.meta.url);
      const ResEdit = require('resedit');
      const buffer = fs.readFileSync(to);
      const exe = ResEdit.NtExecutable.from(buffer, { ignoreCert: true });
      const res = ResEdit.NtExecutableResource.from(exe);
      const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
      ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
        res.entries,
        1,
        1033,
        iconFile.icons.map((item) => item.data),
      );

      const [info] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
      if (info) {
        // 版本号是 4 段：0.1.0 → 0.1.0.0，属性面板、安装器、崩溃报告都读它
        const parts = pkg.version.split('.').map((n) => Number.parseInt(n, 10) || 0);
        while (parts.length < 4) parts.push(0);
        const [major, minor, build, revision] = parts;
        info.fixedInfo.fileVersionMS = (major << 16) | minor;
        info.fixedInfo.fileVersionLS = (build << 16) | revision;
        info.fixedInfo.productVersionMS = (major << 16) | minor;
        info.fixedInfo.productVersionLS = (build << 16) | revision;
        info.setStringValues({ lang: 1033, codepage: 1200 }, {
          ProductName: 'StudyDesk',
          FileDescription: 'StudyDesk —— 本地优先的学习计时',
          CompanyName: pkg.author || 'StudyDesk contributors',
          FileVersion: parts.slice(0, 3).join('.'),
          ProductVersion: parts.slice(0, 3).join('.'),
          InternalName: 'StudyDesk.exe',
          OriginalFilename: 'StudyDesk.exe',
          LegalCopyright: 'MIT',
        });
        info.outputToResourceEntries(res.entries);
      }

      res.outputResource(exe);
      fs.writeFileSync(to, Buffer.from(exe.generate()));
      step(`exe 图标与版本信息已写入（v${pkg.version}）`);
    } catch (err) {
      // 嵌图标失败不该让整个打包失败：程序照样能跑，只是图标丑
      step(`图标嵌入失败（不影响运行）：${err.message}`);
    }
  }
}

const sizeOf = (dir) => {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? sizeOf(p) : fs.statSync(p).size;
  }
  return total;
};
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
step(`目录完成：${path.relative(ROOT, OUT_DIR)}（${mb(sizeOf(OUT_DIR))}）`);

/* 6. 压 zip。用系统自带的 bsdtar（libarchive，唯一能写 zip 的 tar）：
      - Compress-Archive 对 350MB/上万个文件慢到不可用；
      - PATH 里的 tar 很可能是 Git 附带的 GNU tar，它根本不会写 zip，
        而且会把 "C:\…" 当成"远程主机 C"，报 Cannot connect to C: resolve failed。
      所以要显式挑 System32 下那个 bsdtar。 */
if (!NO_ZIP) {
  step('压缩…');
  fs.rmSync(ZIP_PATH, { force: true });

  const systemTar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  const tarExe = fs.existsSync(systemTar) ? systemTar : 'tar';
  try {
    // cwd + 相对路径：即使拿到的是 GNU tar，也不会再把盘符当主机名解析
    execFileSync(tarExe, ['-a', '-c', '-f', ZIP_PATH, FOLDER_NAME], {
      cwd: OUT_ROOT,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch (err) {
    fail(
      `压缩失败：${err.message}\n  目录已经生成（${path.relative(ROOT, OUT_DIR)}），可以直接双击 exe 用。`,
    );
  }
  step(`zip 完成：${path.relative(ROOT, ZIP_PATH)}（${mb(fs.statSync(ZIP_PATH).size)}）`);
}

process.stdout.write('\n可以发给别人了：解压后双击 StudyDesk.exe。\n');
