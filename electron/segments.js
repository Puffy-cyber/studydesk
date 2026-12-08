/**
 * segments.js —— 学习记录的增删改查（M5 历史编辑）
 *
 * 设计要点：
 *   1. 只有一张表：segments。日总时长、打卡、streak 全是派生，这里绝不写"某天多久"。
 *   2. 删除一律软删（deletedAt = 时间戳）。M9 云同步要靠墓碑，硬删的记录会被云端同步回来。
 *   3. 入参全部当不可信：手工重建对象，不整体透传（前端传个 __proto__ 也进不来）。
 *   4. 跨天不在这里拆。存原始区间，统计时按本地午夜切（day.js 的 splitIntervalByDay）。
 */
import { randomUUID } from 'node:crypto';

/** 单段上限 24 小时：一段超过一整天基本是手滑（比如把日期填成了去年） */
export const MAX_SEGMENT_MS = 24 * 60 * 60 * 1000;
/** 备注长度上限，够写"复习线代第三章" */
export const MAX_NOTE_LEN = 200;

export class SegmentError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function toInt(value, field) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new SegmentError('invalid-input', `${field} 不是有效数字`);
  return Math.round(n);
}

function toNote(value) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new SegmentError('invalid-input', '备注必须是文本');
  const text = value.trim();
  if (text.length > MAX_NOTE_LEN) {
    throw new SegmentError('invalid-input', `备注最多 ${MAX_NOTE_LEN} 个字`);
  }
  return text;
}

/**
 * 校验一段区间。
 * @returns {{ startTs: number, endTs: number }} 规范化后的整数时间戳
 */
export function normalizeInterval({ startTs, endTs, now = Date.now() } = {}) {
  const start = toInt(startTs, '开始时间');
  const end = toInt(endTs, '结束时间');

  if (end <= start) throw new SegmentError('invalid-input', '结束时间必须晚于开始时间');
  if (end - start > MAX_SEGMENT_MS) throw new SegmentError('invalid-input', '单段不能超过 24 小时');
  if (start < 0) throw new SegmentError('invalid-input', '开始时间不合法');
  // 允许 5 分钟的时钟误差，禁止"未来很久"的记录（那通常是手填年份填错了）
  if (start > now + 5 * 60_000) throw new SegmentError('invalid-input', '开始时间在未来');

  return { startTs: start, endTs: end };
}

export function createSegmentStore({ storage, now = Date.now }) {
  function requireStorage() {
    if (!storage) throw new SegmentError('no-storage', '数据层不可用');
    return storage;
  }

  /** 当前有效（未删除）的记录，按开始时间升序 */
  function activeAll() {
    const doc = requireStorage().get();
    return (doc.segments ?? []).filter((s) => s && s.deletedAt == null).sort((a, b) => a.startTs - b.startTs);
  }

  /**
   * 列出记录。可选按时间范围过滤（只要与区间有重叠就算）。
   * 数据量上限：一天 40 段 × 10 年 ≈ 14 万条，返回前请在前端按范围过滤。
   */
  function list({ fromTs = null, toTs = null } = {}) {
    let rows = activeAll();
    if (Number.isFinite(fromTs)) rows = rows.filter((s) => s.endTs > fromTs);
    if (Number.isFinite(toTs)) rows = rows.filter((s) => s.startTs < toTs);
    return { segments: rows, serverNow: now() };
  }

  async function add(input) {
    const { startTs, endTs } = normalizeInterval({ ...input, now: now() });
    const note = toNote(input && input.note);
    const at = now();

    const segment = {
      id: randomUUID(),
      startTs,
      endTs,
      note,
      taskId: null,
      // 手动补录的来源标记成 manual：界面上要和"真计时出来的"区分开
      source: 'manual',
      updatedAt: at,
      deletedAt: null,
      deviceId: null,
    };

    await requireStorage().mutate((doc) => {
      segment.deviceId = doc.deviceId ?? null;
      doc.segments.push(segment);
    });

    return { segment, ...list() };
  }

  async function update(input) {
    const id = String((input && input.id) || '');
    if (!id) throw new SegmentError('invalid-input', '缺少记录 id');

    const at = now();
    let patched = null;

    await requireStorage().mutate((doc) => {
      const target = (doc.segments ?? []).find((s) => s && s.id === id && s.deletedAt == null);
      if (!target) throw new SegmentError('not-found', '这条记录不存在或已被删除');

      // 时间给了就重新校验；只改备注时不动时间
      if (input.startTs != null || input.endTs != null) {
        const { startTs, endTs } = normalizeInterval({
          startTs: input.startTs ?? target.startTs,
          endTs: input.endTs ?? target.endTs,
          now: at,
        });
        target.startTs = startTs;
        target.endTs = endTs;
      }
      if (input.note !== undefined) target.note = toNote(input.note);

      target.updatedAt = at;
      patched = { ...target };
    });

    return { segment: patched, ...list() };
  }

  /** 软删除：留墓碑，M9 同步时靠它把删除传播出去 */
  async function remove(input) {
    const id = String((input && input.id) || '');
    if (!id) throw new SegmentError('invalid-input', '缺少记录 id');

    const at = now();
    let removed = null;

    await requireStorage().mutate((doc) => {
      const target = (doc.segments ?? []).find((s) => s && s.id === id && s.deletedAt == null);
      if (!target) throw new SegmentError('not-found', '这条记录不存在或已被删除');
      target.deletedAt = at;
      target.updatedAt = at;
      removed = { ...target };
    });

    return { segment: removed, ...list() };
  }

  return { list, add, update, remove, activeAll };
}
