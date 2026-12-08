import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createStorage } from '../electron/storage.js';
import { createSegmentStore, normalizeInterval, MAX_SEGMENT_MS, MAX_NOTE_LEN } from '../electron/segments.js';

/** 每个用例一个独立目录，互不干扰 */
async function makeStore(nowRef = { at: Date.parse('2026-12-08T12:00:00+08:00') }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studydesk-seg-'));
  const storage = createStorage({ dir, now: () => nowRef.at });
  await storage.init();
  const store = createSegmentStore({ storage, now: () => nowRef.at });
  return { dir, storage, store, nowRef, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

const at = (h, m = 0) => Date.parse(`2026-12-08T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+08:00`);

test('补录：加一段，落到 segments 且标记为 manual', async () => {
  const h = await makeStore();
  try {
    const res = await h.store.add({ startTs: at(9), endTs: at(9, 40), note: '线代第三章' });

    assert.equal(res.segment.source, 'manual', '手动补录必须和计时出来的区分开');
    assert.equal(res.segment.note, '线代第三章');
    assert.equal(res.segments.length, 1);

    // 真的写进了 data.json，不只是内存
    const raw = JSON.parse(await fs.readFile(h.storage.paths.data, 'utf8'));
    assert.equal(raw.segments.length, 1);
    assert.equal(raw.segments[0].id, res.segment.id);
  } finally {
    await h.cleanup();
  }
});

test('补录：结束时间早于开始时间被拒', async () => {
  const h = await makeStore();
  try {
    await assert.rejects(() => h.store.add({ startTs: at(10), endTs: at(9) }), /结束时间必须晚于开始时间/);
    assert.equal(h.store.activeAll().length, 0, '校验失败时不能留下半条记录');
  } finally {
    await h.cleanup();
  }
});

test('补录：超过 24 小时的段被拒（填错年份的典型症状）', async () => {
  const h = await makeStore();
  try {
    await assert.rejects(
      () => h.store.add({ startTs: at(10), endTs: at(10) + MAX_SEGMENT_MS + 1000 }),
      /不能超过 24 小时/,
    );
  } finally {
    await h.cleanup();
  }
});

test('补录：开始时间在未来被拒，但 5 分钟内的时间误差放过', async () => {
  const h = await makeStore();
  try {
    await assert.rejects(() => h.store.add({ startTs: at(20), endTs: at(21) }), /未来/);

    // now = 12:00，给一段 12:03 开始的：允许（时钟误差）
    const ok = await h.store.add({ startTs: at(12, 3), endTs: at(12, 30) });
    assert.equal(ok.segments.length, 1);
  } finally {
    await h.cleanup();
  }
});

test('备注：超长被拒，首尾空白被修掉', async () => {
  const h = await makeStore();
  try {
    await assert.rejects(
      () => h.store.add({ startTs: at(9), endTs: at(9, 30), note: 'x'.repeat(MAX_NOTE_LEN + 1) }),
      /最多/,
    );

    const ok = await h.store.add({ startTs: at(9), endTs: at(9, 30), note: '  复习  ' });
    assert.equal(ok.segment.note, '复习');
  } finally {
    await h.cleanup();
  }
});

test('改：把 40 分钟改成 20 分钟，日期不变、updatedAt 前进', async () => {
  const h = await makeStore();
  try {
    const { segment } = await h.store.add({ startTs: at(9), endTs: at(9, 40) });
    const before = segment.updatedAt;

    h.nowRef.at = at(13);
    const res = await h.store.update({ id: segment.id, endTs: at(9, 20) });

    assert.equal(res.segment.endTs, at(9, 20));
    assert.equal(res.segment.startTs, at(9));
    assert.ok(res.segment.updatedAt > before, 'updatedAt 必须变，否则同步时判断不出谁更新');
    assert.equal(res.segments.length, 1, '改不该变成两条');
  } finally {
    await h.cleanup();
  }
});

test('改：只改备注时不动时间', async () => {
  const h = await makeStore();
  try {
    const { segment } = await h.store.add({ startTs: at(9), endTs: at(9, 40) });
    const res = await h.store.update({ id: segment.id, note: '换了备注' });

    assert.equal(res.segment.startTs, segment.startTs);
    assert.equal(res.segment.endTs, segment.endTs);
    assert.equal(res.segment.note, '换了备注');
  } finally {
    await h.cleanup();
  }
});

test('改：改成比原来更长但跨到第二天，允许（跨天拆分交给统计层）', async () => {
  const h = await makeStore();
  try {
    // 把"现在"推到次日凌晨：否则 23:30 开始的段会被"未来时间"规则挡住
    h.nowRef.at = Date.parse('2026-12-09T01:00:00+08:00');
    const { segment } = await h.store.add({ startTs: at(23, 30), endTs: at(23, 50) });
    const res = await h.store.update({ id: segment.id, endTs: Date.parse('2026-12-09T00:10:00+08:00') });
    assert.equal(res.segment.endTs, Date.parse('2026-12-09T00:10:00+08:00'));
  } finally {
    await h.cleanup();
  }
});

test('删：软删留墓碑，列表里消失但文件里还在', async () => {
  const h = await makeStore();
  try {
    const { segment } = await h.store.add({ startTs: at(9), endTs: at(9, 40) });
    const res = await h.store.remove({ id: segment.id });

    assert.equal(res.segments.length, 0, '删掉的记录不该再出现在列表里');

    const raw = JSON.parse(await fs.readFile(h.storage.paths.data, 'utf8'));
    const tomb = raw.segments.find((s) => s.id === segment.id);
    assert.ok(tomb, '记录不能真的从文件里消失');
    assert.ok(Number.isFinite(tomb.deletedAt), 'deletedAt 必须有时间戳，M9 同步靠它传播删除');
  } finally {
    await h.cleanup();
  }
});

test('删：重复删同一条会报 not-found，不静默成功', async () => {
  const h = await makeStore();
  try {
    const { segment } = await h.store.add({ startTs: at(9), endTs: at(9, 40) });
    await h.store.remove({ id: segment.id });
    await assert.rejects(() => h.store.remove({ id: segment.id }), /不存在或已被删除/);
  } finally {
    await h.cleanup();
  }
});

test('改：不存在的 id 报错，不会新增一条', async () => {
  const h = await makeStore();
  try {
    await assert.rejects(() => h.store.update({ id: 'nope', endTs: at(9) }), /不存在或已被删除/);
    assert.equal(h.store.activeAll().length, 0);
  } finally {
    await h.cleanup();
  }
});

test('列表：按时间范围过滤，跨边界的那条也要算进来', async () => {
  const h = await makeStore();
  try {
    await h.store.add({ startTs: at(8, 50), endTs: at(9, 10) }); // 跨过 9:00
    await h.store.add({ startTs: at(11), endTs: at(11, 30) });

    const res = h.store.list({ fromTs: at(9), toTs: at(12) });
    assert.equal(res.segments.length, 2, '8:50–9:10 与 9:00 之后有重叠，必须算');

    const narrow = h.store.list({ fromTs: at(9, 20), toTs: at(10) });
    assert.equal(narrow.segments.length, 0);
  } finally {
    await h.cleanup();
  }
});

test('列表：按开始时间升序，界面直接渲染不用再排', async () => {
  const h = await makeStore();
  try {
    await h.store.add({ startTs: at(11), endTs: at(11, 30) });
    await h.store.add({ startTs: at(9), endTs: at(9, 30) });

    const times = h.store.list().segments.map((s) => s.startTs);
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
  } finally {
    await h.cleanup();
  }
});

test('normalizeInterval 是纯函数，不依赖 storage', () => {
  const r = normalizeInterval({ startTs: 1000, endTs: 61_000, now: 100_000 });
  assert.deepEqual(r, { startTs: 1000, endTs: 61_000 });
  // 小数被四舍五入成整数：JSON 里存浮点毫秒没有意义
  assert.deepEqual(normalizeInterval({ startTs: 1000.7, endTs: 2000.2, now: 100_000 }), { startTs: 1001, endTs: 2000 });
});

test('改完的记录仍满足 storage 的文档校验（id/字段没被写坏）', async () => {
  const h = await makeStore();
  try {
    const { segment } = await h.store.add({ startTs: at(9), endTs: at(9, 40), note: 'a' });
    await h.store.update({ id: segment.id, endTs: at(10), note: 'b' });
    await h.store.add({ startTs: at(10, 30), endTs: at(11) });

    // 再写一次空改动：如果文档结构被写坏了，这一次会在 validateDocument 处抛错
    await h.storage.mutate(() => {});
    const raw = JSON.parse(await fs.readFile(h.storage.paths.data, 'utf8'));
    assert.equal(raw.segments.length, 2);
    for (const s of raw.segments) {
      assert.equal(typeof s.id, 'string');
      assert.ok(s.endTs > s.startTs);
    }
  } finally {
    await h.cleanup();
  }
});
