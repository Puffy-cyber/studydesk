import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  createStorage,
  createEmptyDocument,
  migrateDocument,
  validateDocument,
  StorageError,
  CURRENT_SCHEMA,
} from '../electron/storage.js';
import { dateKeyToTs } from '../src/data/day.js';

/**
 * M2 的验收重点不是"能存能读"，而是"出事之后数据还在"。
 * 所以这里大量的用例是在模拟事故：文件坏了、文件没了、rename 失败、进程被强杀留下 .tmp。
 */

/** 每次调用前进 1 秒的假时钟：让快照文件名可预测、不撞车 */
function stepClock(start = Date.UTC(2026, 11, 8, 2, 0, 0)) {
  let t = start;
  return () => {
    t += 1000;
    return t;
  };
}

async function makeDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'studydesk-'));
}

function makeStorage(dir, extra = {}) {
  return createStorage({ dir, now: stepClock(), ...extra });
}

function seg(startTs, minutes, id = `s-${startTs}`) {
  return {
    id,
    startTs,
    endTs: startTs + minutes * 60_000,
    note: '',
    taskId: null,
    source: 'timer',
    updatedAt: startTs,
    deletedAt: null,
  };
}

const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const exists = async (file) =>
  fs.access(file).then(
    () => true,
    () => false,
  );

/* ------------------------------------------------------------------ *
 * 正常路径
 * ------------------------------------------------------------------ */

test('首次启动：自建目录与默认文档，且不留 .tmp', async () => {
  const dir = await makeDir();
  const target = path.join(dir, 'nested', 'data');
  const storage = makeStorage(target);

  const status = await storage.init();

  assert.equal(status.ok, true);
  assert.equal(status.source, 'fresh');
  assert.equal(status.mode, 'read-write');

  const doc = await readJson(storage.paths.data);
  assert.equal(doc.schemaVersion, CURRENT_SCHEMA);
  assert.deepEqual(doc.segments, []);
  assert.ok(doc.deviceId.length > 10, 'deviceId 应该自动生成');
  // windows 默认值要真的在，否则 M4 提醒调度没东西可用
  assert.equal(doc.settings.windows.length, 3);
  assert.equal(doc.settings.checkinThresholdMin, 30);

  assert.equal(await exists(`${storage.paths.data}.tmp`), false);
  assert.equal(await exists(storage.paths.backups), true);
});

test('写入后重新打开，数据完全一致', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  const a = makeStorage(dir);
  await a.init();
  await a.mutate((d) => {
    d.segments.push(seg(base, 30));
    d.segments.push({ ...seg(base + 3600_000, 45, 's-2'), note: '复习线代' });
  });

  const b = makeStorage(dir);
  const status = await b.init();

  assert.equal(status.source, 'data');
  const doc = b.get();
  assert.equal(doc.segments.length, 2);
  assert.equal(doc.segments[1].note, '复习线代');
  // 时间戳原样保留，没有被"字符串化"之类的操作磨掉精度
  assert.equal(doc.segments[0].startTs, base);
});

test('data.bak.json 存的是上一版，不是刚写的那版', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  const s = makeStorage(dir, { backupIntervalMs: 60 * 60_000 });
  await s.init();
  await s.mutate((d) => d.segments.push(seg(base, 30)));
  await s.mutate((d) => d.segments.push(seg(base + 3600_000, 30, 's-2')));

  const bak = await readJson(s.paths.bak);
  assert.equal(bak.segments.length, 1, 'bak 应该落后主文件一版');
  assert.equal((await readJson(s.paths.data)).segments.length, 2);
});

/* ------------------------------------------------------------------ *
 * 事故恢复
 * ------------------------------------------------------------------ */

test('主文件坏了：从 bak 恢复，坏文件被隔离而不是删掉', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  const s = makeStorage(dir, { backupIntervalMs: 60 * 60_000 });
  await s.init();
  await s.mutate((d) => d.segments.push(seg(base, 30)));
  await s.mutate((d) => d.segments.push(seg(base + 3600_000, 30, 's-2')));
  assert.equal(await exists(s.paths.bak), true);

  await fs.writeFile(s.paths.data, '{ 这不是 json', 'utf8');

  const s2 = makeStorage(dir);
  const status = await s2.init();

  assert.equal(status.source, 'bak');
  assert.equal(s2.get().segments.length, 1, '应该回到 bak 里那一版（1 条）');
  assert.ok(status.quarantined, '坏文件应该被隔离');
  assert.equal(await exists(path.join(s.paths.backups, status.quarantined)), true);

  // 主文件已被修复成合法 JSON
  const repaired = await readJson(s.paths.data);
  assert.equal(repaired.schemaVersion, CURRENT_SCHEMA);
  assert.equal(repaired.segments.length, 1);
});

test('主文件被删了，但 bak 还在：直接从 bak 救回来', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  const s = makeStorage(dir, { backupIntervalMs: 60 * 60_000 });
  await s.init();
  await s.mutate((d) => d.segments.push(seg(base, 30)));
  await s.mutate((d) => d.segments.push(seg(base + 3600_000, 30, 's-2')));

  await fs.unlink(s.paths.data);

  const s2 = makeStorage(dir);
  const status = await s2.init();

  assert.equal(status.source, 'bak');
  assert.equal(s2.get().segments.length, 1);
  assert.equal(await exists(s.paths.data), true, '应该顺手把主文件重建出来');
});

test('主文件与 bak 都坏：退到最近的快照', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  // backupIntervalMs: 0 → 每次保存都留快照
  const s = makeStorage(dir, { backupIntervalMs: 0 });
  await s.init();
  await s.mutate((d) => d.segments.push(seg(base, 30)));
  await s.mutate((d) => d.segments.push(seg(base + 3600_000, 30, 's-2')));
  await s.mutate((d) => d.segments.push(seg(base + 7200_000, 30, 's-3')));

  await fs.writeFile(s.paths.data, 'broken', 'utf8');
  await fs.writeFile(s.paths.bak, 'broken too', 'utf8');

  const s2 = makeStorage(dir);
  const status = await s2.init();

  assert.equal(status.source, 'snapshot');
  assert.ok(s2.get().segments.length >= 1, '快照里至少要有一条记录');
});

test('全都不见了：起空文档，但把坏文件留着并明确报告', async () => {
  const dir = await makeDir();
  const s = makeStorage(dir);
  await s.init();
  await fs.writeFile(s.paths.data, 'garbage', 'utf8');

  const s2 = makeStorage(dir);
  const status = await s2.init();

  assert.equal(status.source, 'fresh');
  assert.equal(s2.get().segments.length, 0);
  assert.ok(status.quarantined, '坏文件必须被隔离');
  // 空文件也要能用
  assert.equal((await readJson(s.paths.data)).schemaVersion, CURRENT_SCHEMA);
});

test('残留的 .tmp（上次崩溃留下的）不会被误认成数据', async () => {
  const dir = await makeDir();
  const s = makeStorage(dir);
  await s.init();

  await fs.writeFile(`${s.paths.data}.tmp`, '{ 半截', 'utf8');

  const s2 = makeStorage(dir);
  const status = await s2.init();

  assert.equal(status.source, 'data');
  assert.equal(await exists(`${s.paths.data}.tmp`), false, '.tmp 应该被清理');
});

/* ------------------------------------------------------------------ *
 * 写入的边界
 * ------------------------------------------------------------------ */

test('不合法的数据拒绝落盘，磁盘上的旧内容一个字节都不变', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  const s = makeStorage(dir);
  await s.init();
  await s.mutate((d) => d.segments.push(seg(base, 30)));

  const before = await fs.readFile(s.paths.data);

  await assert.rejects(
    () => s.mutate((d) => d.segments.push({ ...seg(base, 30, 'bad'), endTs: base - 1000 })),
    (err) => err instanceof StorageError && err.code === 'invalid-document',
  );

  assert.deepEqual(await fs.readFile(s.paths.data), before);
  assert.equal(s.get().segments.length, 1, '内存里也不该留下脏数据');
});

test('rename 失败（Windows 被杀毒软件占用）：保存报错，原文件完好', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  const good = makeStorage(dir);
  await good.init();
  await good.mutate((d) => d.segments.push(seg(base, 30)));

  const before = await fs.readFile(good.paths.data);

  // 注入一个 rename 永远 EPERM 的 fs，模拟文件被独占
  const { default: nodeFsp } = await import('node:fs/promises');
  const flaky = {
    ...nodeFsp,
    rename: async () => {
      const err = new Error('EPERM: operation not permitted');
      err.code = 'EPERM';
      throw err;
    },
  };

  const s = createStorage({ dir, fsp: flaky, now: stepClock(), sleep: async () => {} });
  await s.init(); // 只读，不写盘，所以能起来

  await assert.rejects(() => s.mutate((d) => d.segments.push(seg(base + 3600_000, 30, 's-2'))));

  assert.deepEqual(await fs.readFile(s.paths.data), before, '写失败不能破坏原文件');
  assert.equal(await exists(`${s.paths.data}.tmp`), false, '失败的临时文件要清掉');
});

test('并发保存被串行化，不会互相覆盖', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  const s = makeStorage(dir, { backupIntervalMs: 60 * 60_000 });
  await s.init();

  await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      s.mutate((d) => d.segments.push(seg(base + i * 3600_000, 30, `s-${i}`))),
    ),
  );

  const doc = await readJson(s.paths.data);
  assert.equal(doc.segments.length, 5, '5 次并发写应该都生效');
  assert.equal(await exists(`${s.paths.data}.tmp`), false);
});

test('未知字段原样保留（给以后加字段、做同步留的余量）', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  const s = makeStorage(dir);
  await s.init();
  await s.mutate((d) => {
    d.segments.push({ ...seg(base, 30), mood: '还不错', syncedAt: 123 });
    d.experimental = { whatever: true };
  });

  const s2 = makeStorage(dir);
  await s2.init();
  assert.equal(s2.get().segments[0].mood, '还不错');
  assert.equal(s2.get().experimental.whatever, true);
});

/* ------------------------------------------------------------------ *
 * 版本迁移
 * ------------------------------------------------------------------ */

test('v1（按天记）迁移到 v2（按时间段记），且升级前原样备份', async () => {
  const dir = await makeDir();
  const v1 = {
    schemaVersion: 1,
    days: [
      { date: '2026-12-01', seconds: 5400 },
      { date: '2026-12-02', seconds: 1800 },
    ],
  };
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'data.json'), JSON.stringify(v1), 'utf8');

  const s = makeStorage(dir);
  const status = await s.init();

  assert.equal(status.migratedFrom, 1);
  const doc = s.get();
  assert.equal(doc.schemaVersion, CURRENT_SCHEMA);
  assert.equal(doc.segments.length, 2);
  // 落在当天 00:00，不跨天
  assert.equal(doc.segments[0].startTs, dateKeyToTs('2026-12-01'));
  assert.equal(doc.segments[0].endTs - doc.segments[0].startTs, 5400 * 1000);

  // 主文件已被升级
  assert.equal((await readJson(s.paths.data)).schemaVersion, CURRENT_SCHEMA);

  // 原始 v1 文件留了一份，永不自动删
  const names = await fs.readdir(s.paths.backups);
  assert.ok(names.some((n) => n.startsWith('premigrate-v1-')), `没找到升级前备份：${names}`);
});

test('迁移是纯函数：不改入参', () => {
  const input = { schemaVersion: 1, days: [{ date: '2026-12-01', seconds: 600 }] };
  const snapshot = JSON.stringify(input);
  const { doc } = migrateDocument(input, { now: 1 });
  assert.equal(JSON.stringify(input), snapshot);
  assert.equal(doc.segments.length, 1);
});

test('数据文件版本比程序新：进只读模式，绝不被旧版本覆盖', async () => {
  const dir = await makeDir();
  await fs.mkdir(dir, { recursive: true });
  const future = { schemaVersion: CURRENT_SCHEMA + 1, segments: [], settings: {}, tasks: [], logs: [] };
  const raw = JSON.stringify(future, null, 2);
  await fs.writeFile(path.join(dir, 'data.json'), raw, 'utf8');

  const s = makeStorage(dir);
  const status = await s.init();

  assert.equal(status.mode, 'read-only');
  assert.equal(status.ok, false);

  await assert.rejects(
    () => s.mutate((d) => d.segments.push(seg(Date.now(), 30))),
    (err) => err instanceof StorageError && err.code === 'read-only',
  );

  assert.equal(await fs.readFile(s.paths.data, 'utf8'), raw, '一个字节都不能动');
});

/* ------------------------------------------------------------------ *
 * 备份轮转
 * ------------------------------------------------------------------ */

test('快照超过 keepBackups 份时删最旧的', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  const s = makeStorage(dir, { backupIntervalMs: 0, keepBackups: 3 });
  await s.init();
  for (let i = 0; i < 6; i += 1) {
    await s.mutate((d) => d.segments.push(seg(base + i * 3600_000, 30, `s-${i}`)));
  }

  const snaps = (await fs.readdir(s.paths.backups)).filter((n) => n.startsWith('snap-'));
  assert.equal(snaps.length, 3, `应只保留 3 份，实际 ${snaps.length}：${snaps}`);
});

test('快照按时间节流：短时间内多次保存只留一份', async () => {
  const dir = await makeDir();
  const base = dateKeyToTs('2026-12-08') + 9 * 3600_000;

  // 10 分钟节流；假时钟每调用一次 +1 秒，所以 5 次保存只跨了 5 秒
  const s = makeStorage(dir, { backupIntervalMs: 10 * 60_000, keepBackups: 20 });
  await s.init();
  for (let i = 0; i < 5; i += 1) {
    await s.mutate((d) => d.segments.push(seg(base + i * 3600_000, 30, `s-${i}`)));
  }

  const snaps = (await fs.readdir(s.paths.backups)).filter((n) => n.startsWith('snap-'));
  assert.equal(snaps.length, 1, `节流后应只有 1 份，实际 ${snaps.length}`);
});

/* ------------------------------------------------------------------ *
 * 校验器本身
 * ------------------------------------------------------------------ */

test('validateDocument 能挑出常见的坏数据', () => {
  const base = createEmptyDocument({ now: 1, deviceId: 'dev' });

  assert.equal(validateDocument(base).ok, true);
  assert.equal(validateDocument(null).ok, false);
  assert.equal(validateDocument([]).ok, false);

  const badVersion = { ...base, schemaVersion: 0 };
  assert.equal(validateDocument(badVersion).ok, false);

  const badSegment = structuredClone(base);
  badSegment.segments.push({ id: 'x', startTs: 100, endTs: 50 });
  assert.equal(validateDocument(badSegment).ok, false);

  const badWindow = structuredClone(base);
  badWindow.settings.windows[0].start = '25:00';
  assert.equal(validateDocument(badWindow).ok, false);

  const badInterval = structuredClone(base);
  badInterval.settings.windows[0].interval = 0;
  assert.equal(validateDocument(badInterval).ok, false);

  // 错误信息不至于刷屏，但至少给一条能定位的
  const many = structuredClone(base);
  for (let i = 0; i < 10; i += 1) many.segments.push({ id: '', startTs: 1, endTs: 0 });
  const res = validateDocument(many);
  assert.equal(res.ok, false);
  assert.ok(res.errors.length <= 5);
});

test('老文件缺新字段时自动补默认值（不用升 schemaVersion）', async () => {
  const dir = await makeDir();
  // 模拟"上一版写出的 data.json"：没有 quotes / timer / reminders
  const legacy = {
    schemaVersion: CURRENT_SCHEMA,
    deviceId: 'dev-legacy',
    createdAt: 1,
    updatedAt: 1,
    settings: { windows: [{ id: 'w1', days: [1], start: '07:00', end: '08:00', interval: 30, enabled: true }], checkinThresholdMin: 30 },
    segments: [],
    tasks: [],
    logs: [],
  };
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'data.json'), JSON.stringify(legacy), 'utf8');

  const s = makeStorage(dir);
  await s.init();
  const doc = s.get();

  assert.ok(Array.isArray(doc.settings.quotes) && doc.settings.quotes.length > 0, 'quotes 没补上，遮罩就没有语录可用');
  assert.equal(doc.settings.snoozeMinutes, 5);
  assert.equal(doc.timer.status, 'idle');
  assert.deepEqual(doc.reminders.lastFired, {});
  // 用户自己配的东西不能被默认值覆盖
  assert.equal(doc.settings.windows.length, 1);
  assert.equal(doc.settings.checkinThresholdMin, 30);
});
