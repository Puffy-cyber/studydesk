import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createEmptyDocument, createStorage } from '../electron/storage.js';
import {
  MAX_FILE_BYTES,
  TransferError,
  checkPassword,
  describeError,
  mergeDocuments,
  openArchive,
  replaceDocument,
  sanitizeIncoming,
  sealDocument,
} from '../electron/transfer.js';

/**
 * 这里用弱一点的 KDF 参数（N=1024）跑绝大部分用例：
 * 真实的 N=2^17 每次要 0.3–1 秒，二十多次会把测试拖成十几秒。
 * 最后单独有一条用默认参数跑的用例，确保真实配置也能通。
 */
const FAST = { N: 1024, r: 8, p: 1, keyLen: 32 };
const PASSWORD = 'correct horse battery';

function makeDoc(overrides = {}) {
  const doc = createEmptyDocument({ now: 1_700_000_000_000, deviceId: 'device-local' });
  return { ...doc, ...overrides };
}

function splitArchive(buf) {
  const headerLength = buf.readUInt32BE(4);
  const headerStart = 8;
  const headerEnd = headerStart + headerLength;
  return {
    header: JSON.parse(buf.subarray(headerStart, headerEnd).toString('utf8')),
    headerLen: headerLength,
    headerStart,
    headerEnd,
  };
}

function resealHeader(buf, mutate) {
  const { header, headerEnd } = splitArchive(buf);
  const next = { ...header, ...mutate(header) };
  const headerBytes = Buffer.from(JSON.stringify(next), 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(headerBytes.length, 0);
  return Buffer.concat([buf.subarray(0, 4), lenBuf, headerBytes, buf.subarray(headerEnd)]);
}

async function seal(doc, options = {}) {
  return sealDocument({ doc, password: PASSWORD, kdfParams: FAST, now: 1_700_000_000_000, ...options });
}

const sampleSegment = (id, extra = {}) => ({
  id,
  startTs: 1_700_000_000_000,
  endTs: 1_700_001_800_000,
  note: '',
  taskId: null,
  source: 'timer',
  updatedAt: 100,
  deletedAt: null,
  deviceId: 'device-local',
  ...extra,
});

/* ---------------- 加密 / 解密 ---------------- */

test('一个来回：解出来的数据和封进去的一模一样', async () => {
  const doc = makeDoc({
    segments: [sampleSegment('s1', { note: '第三章 特征值' })],
    lists: [],
  });

  const buf = await seal(doc);
  const opened = await openArchive({ buffer: buf, password: PASSWORD });

  assert.equal(opened.doc.segments.length, 1);
  assert.equal(opened.doc.segments[0].note, '第三章 特征值');
  assert.equal(opened.doc.deviceId, 'device-local');
  assert.equal(opened.exportedAt, 1_700_000_000_000);
});

test('文件里找不到任何明文：magic、明文头、密文体各就各位', async () => {
  const doc = makeDoc({ segments: [sampleSegment('s1', { note: '机密备注 xyzzy' })] });
  const buf = await seal(doc);

  assert.equal(buf.subarray(0, 4).toString('utf8'), 'SDSK');

  const { header } = splitArchive(buf);
  assert.equal(header.format, 'studydesk-archive');
  assert.equal(header.version, 1);
  assert.equal(header.cipher, 'aes-256-gcm');
  assert.equal(header.kdf, 'scrypt');
  assert.equal(header.kdfParams.N, 1024);

  // 明文头里不许出现记录条数、备注、任务标题这类内容
  const asText = buf.toString('latin1');
  assert.ok(!asText.includes('xyzzy'), '密文里出现了明文备注');
  assert.ok(!asText.includes('segments'), '明文头里泄露了数据结构或条数');
  // deviceId 是格式里刻意放明文头的：导入前要能看出"这份文件是哪台机器导的"
  assert.ok(asText.includes('device-local'));
});

test('密码错只说一句"密码不对"，不区分"文件被改过"', async () => {
  const buf = await seal(makeDoc());
  await assert.rejects(
    () => openArchive({ buffer: buf, password: 'wrong password!' }),
    (err) => err instanceof TransferError && err.code === 'bad-password',
  );
});

test('密文体被改一个字节 → GCM 认证失败', async () => {
  const buf = await seal(makeDoc({ segments: [sampleSegment('s1')] }));
  const { headerEnd } = splitArchive(buf);
  const tampered = Buffer.from(buf);
  tampered[headerEnd + 3] ^= 0xff;

  await assert.rejects(
    () => openArchive({ buffer: tampered, password: PASSWORD }),
    (err) => err.code === 'bad-password',
  );
});

test('明文头被改（把 KDF 强度降下来）→ 解不开', async () => {
  const buf = await seal(makeDoc());
  // AAD 绑定了明文头：改 kdfParams 就等于换了一份头，认证必然失败
  const tampered = resealHeader(buf, () => ({ kdfParams: { N: 32768, r: 8, p: 1, keyLen: 32 } }));

  await assert.rejects(
    () => openArchive({ buffer: tampered, password: PASSWORD }),
    (err) => err.code === 'bad-password',
  );
});

test('不是导出文件 / 版本太新 / 文件太大，各有各的说法', async () => {
  await assert.rejects(
    () => openArchive({ buffer: Buffer.from('{"hello":"world"}'), password: PASSWORD }),
    (err) => err.code === 'not-archive',
  );

  const buf = await seal(makeDoc());
  const future = resealHeader(buf, () => ({ version: 99 }));
  await assert.rejects(
    () => openArchive({ buffer: future, password: PASSWORD }),
    (err) => err.code === 'unsupported-version',
  );

  await assert.rejects(
    () => openArchive({ buffer: Buffer.alloc(MAX_FILE_BYTES + 1), password: PASSWORD }),
    (err) => err.code === 'too-large',
  );
});

test('密码太短在加密前就被拒（不会先跑一遍 KDF 再报错）', async () => {
  assert.throws(() => checkPassword('1234567'), (err) => err.code === 'weak-password');
  assert.equal(checkPassword('12345678'), '12345678');
  await assert.rejects(() => seal(makeDoc(), { password: '123' }), (err) => err.code === 'weak-password');
});

test('默认 KDF 参数（N=2^17，约 128MB 内存）也能正常来回', async () => {
  const doc = makeDoc({ segments: [sampleSegment('real-params')] });
  const buf = await sealDocument({ doc, password: PASSWORD });
  const opened = await openArchive({ buffer: buf, password: PASSWORD });

  assert.equal(opened.header.kdfParams.N, 131072);
  assert.equal(opened.doc.segments.length, 1);
});

/* ---------------- 合并 ---------------- */

test('合并：新的进、旧的按 updatedAt 胜出、本地独有的留着', () => {
  const local = makeDoc({
    segments: [
      sampleSegment('both-new', { updatedAt: 100, note: '本机旧版' }),
      sampleSegment('local-only', { updatedAt: 100 }),
    ],
    settings: { ...createEmptyDocument().settings, checkinThresholdMin: 45 },
  });

  const incoming = makeDoc({
    deviceId: 'device-remote',
    segments: [
      sampleSegment('both-new', { updatedAt: 200, note: '远端新版' }),
      sampleSegment('remote-only', { updatedAt: 150 }),
    ],
    settings: { ...createEmptyDocument().settings, checkinThresholdMin: 5 },
  });

  const { doc, stats } = mergeDocuments(local, incoming, { now: 999 });

  assert.equal(doc.segments.length, 3);
  assert.equal(stats.segments.updated, 1);
  assert.equal(stats.segments.added, 1);
  assert.equal(doc.segments.find((s) => s.id === 'both-new').note, '远端新版');
  assert.ok(doc.segments.some((s) => s.id === 'local-only'), '本地独有的记录被吞了');

  // 设置、设备身份不跟着走
  assert.equal(doc.settings.checkinThresholdMin, 45, '合并模式不该改本机设置');
  assert.equal(doc.deviceId, 'device-local');
});

test('合并：本地更新的记录不会被旧文件打回去', () => {
  const local = makeDoc({ segments: [sampleSegment('s1', { updatedAt: 500, note: '本地新' })] });
  const incoming = makeDoc({ segments: [sampleSegment('s1', { updatedAt: 100, note: '远端旧' })] });

  const { doc, stats } = mergeDocuments(local, incoming);
  assert.equal(doc.segments[0].note, '本地新');
  assert.equal(stats.segments.kept, 1);
});

test('合并：墓碑会传播——在别处删掉的记录不会复活', () => {
  const local = makeDoc({ segments: [sampleSegment('s1', { updatedAt: 100 })] });
  const incoming = makeDoc({ segments: [sampleSegment('s1', { updatedAt: 300, deletedAt: 300 })] });

  const { doc } = mergeDocuments(local, incoming);
  assert.equal(doc.segments.length, 1, '墓碑也是一条记录，不该消失');
  assert.equal(doc.segments[0].deletedAt, 300, '删除没有传播过来');
});

test('合并是幂等的：同一份文件导两次，一条不多一条不少', () => {
  const local = makeDoc({ segments: [sampleSegment('s1', { updatedAt: 100 })] });
  const incoming = makeDoc({ segments: [sampleSegment('s1', { updatedAt: 100 }), sampleSegment('s2')] });

  const first = mergeDocuments(local, incoming);
  const second = mergeDocuments(first.doc, incoming);

  assert.equal(first.doc.segments.length, 2);
  assert.equal(second.doc.segments.length, 2);
  assert.equal(second.stats.segments.added, 0);
  assert.equal(second.stats.segments.kept, 2);
});

test('合并：时间不合法、缺标题、id 不是字符串的记录被跳过，并如实计数', () => {
  const local = makeDoc();
  const incoming = makeDoc({
    segments: [
      sampleSegment('ok'),
      { ...sampleSegment('bad-range'), endTs: 1 }, // 结束早于开始
      { ...sampleSegment('too-long'), endTs: 1_700_000_000_000 + 40 * 3600_000 }, // 超过 24 小时
      { ...sampleSegment('x'), id: 42 }, // id 不是字符串
    ],
    tasks: [
      { id: 't1', listId: 'l1', title: '正常任务', updatedAt: 10 },
      { id: 't2', listId: 'l1', title: '   ', updatedAt: 10 }, // 标题空白
      { id: 't3', title: '没有清单', updatedAt: 10 },
    ],
    lists: [{ id: 'l1', name: '数学', updatedAt: 10 }, { id: 'l2', name: '', updatedAt: 10 }],
  });

  const { doc, stats } = mergeDocuments(local, incoming);

  assert.equal(doc.segments.length, 1);
  assert.equal(stats.invalid.segments, 3);
  assert.equal(doc.tasks.length, 1);
  assert.equal(stats.invalid.tasks, 2);
  assert.equal(doc.lists.length, 1);
  assert.equal(stats.invalid.lists, 1);
});

test('白名单重建：多余字段进不来，__proto__ 污染不成立', () => {
  const evil = JSON.parse(
    '{"id":"s1","startTs":1700000000000,"endTs":1700001800000,"note":"hi",' +
      '"updatedAt":10,"__proto__":{"polluted":true},"evilField":"rm -rf","startTs2":1}',
  );

  const { segments } = sanitizeIncoming({ segments: [evil] }, { now: 1 });

  assert.equal(segments.length, 1);
  assert.ok(!('evilField' in segments[0]), '多余字段被带进来了');
  assert.ok(!('startTs2' in segments[0]));
  assert.equal({}.polluted, undefined, '原型被污染了');
  assert.deepEqual(Object.keys(segments[0]).sort(), [
    'deletedAt',
    'deviceId',
    'endTs',
    'id',
    'note',
    'source',
    'startTs',
    'stepId',
    'taskId',
    'updatedAt',
  ]);
});

/* ---------------- 覆盖 ---------------- */

test('覆盖：全量替换，但设备身份保留、计时器归零、提醒状态清空', () => {
  const local = makeDoc({
    segments: [sampleSegment('local-1')],
    timer: { status: 'paused', startedAt: 1, sessionStartedAt: 1, heartbeatTs: 1, taskId: null },
    reminders: { lastFired: { w1: '12:00' }, missed: 3, lastEvalTs: 1, lastFiredAt: 1, snoozeFireAt: null },
  });

  const incoming = makeDoc({
    deviceId: 'device-remote',
    segments: [sampleSegment('remote-1')],
    lists: [{ id: 'l1', name: '从文件来的清单', order: 1000, createdAt: 1, updatedAt: 1 }],
    settings: { ...createEmptyDocument().settings, checkinThresholdMin: 20 },
  });

  const { doc } = replaceDocument(local, incoming, { now: 5000 });

  assert.equal(doc.segments.length, 1);
  assert.equal(doc.segments[0].id, 'remote-1', '本地记录没被清掉');
  assert.equal(doc.lists.length, 1);
  assert.equal(doc.deviceId, 'device-local', '设备身份必须保留本机的');
  assert.equal(doc.timer.status, 'idle', '计时器没有归零');
  assert.deepEqual(doc.reminders.lastFired, {}, '提醒状态没有清空');
  assert.equal(doc.settings.checkinThresholdMin, 20, '覆盖模式应该连设置一起换');
});

test('覆盖：文件里的设置不合法就整单中止，本地数据一个字节不动', () => {
  const local = makeDoc({ segments: [sampleSegment('local-1')] });
  const incoming = makeDoc({
    segments: [sampleSegment('remote-1')],
    settings: { ...createEmptyDocument().settings, windows: [{ id: 'w', start: '25:00', end: '26:00', interval: 0 }] },
  });

  assert.throws(
    () => replaceDocument(local, incoming),
    (err) => err.code === 'invalid-data',
  );
  assert.equal(local.segments.length, 1);
});

test('错误码都有中文说明（界面直接拿去显示）', () => {
  for (const code of ['bad-password', 'not-archive', 'unsupported-version', 'invalid-data', 'timer-running']) {
    assert.notEqual(describeError(code), '操作失败', `${code} 没有中文说明`);
  }
});

/* ---------------- 端到端：两台机器（两个真实数据目录） ---------------- */

async function makeStorageAt(dir) {
  const storage = createStorage({ dir });
  await storage.init();
  return storage;
}

test('端到端：A 导出的文件，B 合并导入后两边记录都在，且重复导入不会变多', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studydesk-transfer-'));
  const dirA = path.join(root, 'a');
  const dirB = path.join(root, 'b');

  try {
    const a = await makeStorageAt(dirA);
    const b = await makeStorageAt(dirB);

    await a.mutate((doc) => {
      doc.segments.push(sampleSegment('a-1', { updatedAt: 100, deviceId: doc.deviceId }));
    });
    await b.mutate((doc) => {
      doc.segments.push(sampleSegment('b-1', { updatedAt: 100, deviceId: doc.deviceId }));
    });

    // A 导出
    const archive = await seal(a.snapshot(), { kdfParams: FAST });

    // B 导入
    const opened = await openArchive({ buffer: archive, password: PASSWORD });
    const merged = mergeDocuments(b.snapshot(), opened.doc);
    await b.save(merged.doc);

    assert.deepEqual(b.snapshot().segments.map((s) => s.id).sort(), ['a-1', 'b-1']);
    assert.equal(b.snapshot().deviceId, b.snapshot().deviceId);

    // 同一份文件再导一次：一条不多
    const again = mergeDocuments(b.snapshot(), opened.doc);
    await b.save(again.doc);
    assert.equal(b.snapshot().segments.length, 2);
    assert.equal(again.stats.segments.added, 0);

    // 落盘的 data.json 也是两份记录（不是只在内存里对）
    const onDisk = JSON.parse(await fs.readFile(b.paths.data, 'utf8'));
    assert.equal(onDisk.segments.length, 2);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('端到端：覆盖导入后只剩文件里的记录，且写穿到了 data.json', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studydesk-transfer-'));
  try {
    const a = await makeStorageAt(path.join(root, 'a'));
    const b = await makeStorageAt(path.join(root, 'b'));

    await a.mutate((doc) => {
      doc.segments.push(sampleSegment('a-1', { updatedAt: 100, deviceId: doc.deviceId }));
    });
    await b.mutate((doc) => {
      doc.segments.push(sampleSegment('b-1', { updatedAt: 100, deviceId: doc.deviceId }));
      doc.segments.push(sampleSegment('b-2', { updatedAt: 100, deviceId: doc.deviceId }));
    });

    const archive = await seal(a.snapshot(), { kdfParams: FAST });
    const opened = await openArchive({ buffer: archive, password: PASSWORD });
    const replaced = replaceDocument(b.snapshot(), opened.doc);
    await b.save(replaced.doc);

    const onDisk = JSON.parse(await fs.readFile(b.paths.data, 'utf8'));
    assert.deepEqual(onDisk.segments.map((s) => s.id), ['a-1']);
    assert.equal(onDisk.schemaVersion, b.snapshot().schemaVersion);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('子步骤归属跟着段一起出门：导出导入后 stepId 还在', async () => {
  const doc = makeDoc({
    segments: [
      {
        id: 'seg-step',
        startTs: 1_700_000_000_000,
        endTs: 1_700_000_600_000,
        note: '',
        taskId: 'task-1',
        stepId: 'step-9',
        source: 'timer',
        updatedAt: 1_700_000_600_000,
        deletedAt: null,
      },
    ],
  });

  const buf = await sealDocument({ doc, password: PASSWORD, kdfParams: FAST, now: 1_700_000_600_000 });
  const { doc: opened } = await openArchive({ buffer: buf, password: PASSWORD });

  assert.equal(opened.segments[0].stepId, 'step-9');
  assert.equal(opened.segments[0].taskId, 'task-1');
});
