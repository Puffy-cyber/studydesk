/**
 * transfer.js —— 数据出门：加密导出 / 合并导入（M7）
 *
 * v1 没有服务端，跨设备搬数据唯一的方式就是这个文件。所以两件事必须做对：
 *   1. **文件里不能有明文**。备注、任务标题这类内容比"学了几分钟"敏感得多。
 *   2. **合并不能丢也不能重**。同一份文件导两次，记录数不能变。
 *
 * 文件格式（和 v3 定稿一致）：
 *
 *   [4B magic "SDSK"] [4B 头长度 N] [N 字节明文头 JSON] [密文体] [16B GCM tag]
 *
 * 明文头只放解密必需的东西：{ format, version, cipher, kdf, kdfParams, salt, nonce,
 * deviceId, createdAt }。**故意不放记录条数、不放任何内容摘要**——那些能让人在不解密
 * 的情况下看出"这人存了一万多条"，属于元数据泄露。
 *
 * 明文头本身被当成 AAD 参与认证：改一个字节（比如把 kdfParams.N 从 131072 改成 1024
 * 好暴力破解）整个文件就解不开。
 *
 * ── 一处和定稿不同的地方：KDF 用 scrypt，不用 Argon2id ──
 * 定稿写的是 Argon2id(m=64MB, t=3, p=1)。但 Argon2 在 Node 里没有内置实现，
 * 要引 argon2 这个原生模块——带 C++ 编译产物，Windows 上装包常常要先装 VS Build Tools，
 * 打包体积、跨平台矩阵、"下载即用"都会跟着变差。而 scrypt 是 Node 内置（RFC 7914），
 * 用 N=2^17、r=8、p=1，内存成本约 128MB，抗 GPU 能力在同一量级。
 * 明文头里写了 kdf 字段，将来真要换 Argon2，改头上这一格即可，老文件照样能读。
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';

import { createDefaultSettings, createEmptyDocument, validateDocument } from './storage.js';
import { sanitizeSettings } from './settings.js';
import {
  describeTransferError,
  MAX_PASSWORD_LEN,
  MIN_PASSWORD_LEN,
  TRANSFER_ERROR_TEXT,
} from '../src/data/transfer-text.js';

export { MIN_PASSWORD_LEN, MAX_PASSWORD_LEN };

const scrypt = promisify(scryptCb);

export const MAGIC = Buffer.from('SDSK', 'utf8');
export const FORMAT_NAME = 'studydesk-archive';
export const FORMAT_VERSION = 1;
export const CIPHER = 'aes-256-gcm';
export const KDF = 'scrypt';

/** 单文件上限。50MB 大约能装三十万条记录，正常人一辈子也用不满 */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** N=2^17、r=8、p=1：内存约 128MB，单次约 0.3–1 秒。导出不是高频操作，值得 */
export const DEFAULT_KDF_PARAMS = Object.freeze({ N: 131072, r: 8, p: 1, keyLen: 32 });

/** scrypt 需要的内存 ≈ 128 * N * r 字节；Node 默认只给 32MB，必须显式放宽 */
const SCRYPT_MAXMEM = 256 * 1024 * 1024;

const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAX_HEADER_BYTES = 8192;

/** 记录数上限：防"解密出来一个两百万条的数组"把内存打穿 */
export const MAX_SEGMENTS = 200_000;
export const MAX_TASKS = 20_000;
export const MAX_LISTS = 2_000;

export class TransferError extends Error {
  /** expose=true 的错误会原样把 code 回给界面，其余一律回 internal-error */
  constructor(code, message, { expose = true } = {}) {
    super(message);
    this.name = 'TransferError';
    this.code = code;
    this.expose = expose;
  }
}

const fail = (code, message) => {
  throw new TransferError(code, message);
};

/* ------------------------------------------------------------------ *
 * 1. 口令与密钥
 * ------------------------------------------------------------------ */

/**
 * 密码不进任何日志、不落盘、不写进异常信息。
 * 长度下限不是"安全建议"，是硬的：<8 位的口令配 128MB 的 KDF 也挡不住字典。
 */
export function checkPassword(password) {
  if (typeof password !== 'string') fail('weak-password', '密码必须是文本');
  const len = [...password].length;
  if (len === 0) fail('weak-password', '请输入密码');
  if (len < MIN_PASSWORD_LEN) fail('weak-password', `密码至少 ${MIN_PASSWORD_LEN} 位`);
  if (len > MAX_PASSWORD_LEN) fail('weak-password', `密码最多 ${MAX_PASSWORD_LEN} 位`);
  return password;
}

/** NFC 归一：同一个中文/带重音的密码，在不同输入法下应当是同一串字节 */
function normalizePassword(password) {
  return password.normalize('NFC');
}

async function deriveKey(password, salt, params) {
  const key = await scrypt(normalizePassword(password), salt, params.keyLen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: SCRYPT_MAXMEM,
  });
  return Buffer.from(key);
}

/**
 * nonce = 8 字节随机 + 4 字节进程内计数器。
 *
 * 每次导出都用新的 salt 派生新密钥，所以"同一密钥下 nonce 唯一"本来就成立；
 * 再加计数器是为了连"同一个密钥导出两次"这种未来的改动也不会踩雷
 * （GCM 的 nonce 重用会导致明文可被异或还原，这是它最致命的一种误用）。
 */
let nonceCounter = 0;
function makeNonce() {
  const nonce = randomBytes(NONCE_BYTES);
  nonceCounter = (nonceCounter + 1) % 0xffffffff;
  nonce.writeUInt32BE(nonceCounter, NONCE_BYTES - 4);
  return nonce;
}

/** 头里读回来的参数当不可信：一个 N=2 的头能让暴力破解变成秒级，也会把进程卡死 */
function readKdfParams(raw) {
  if (!raw || typeof raw !== 'object') fail('corrupt-archive', '文件头缺少 KDF 参数');
  const N = Number(raw.N);
  const r = Number(raw.r);
  const p = Number(raw.p);
  const keyLen = Number(raw.keyLen ?? 32);

  if (!Number.isInteger(N) || N < 1024 || N > 1048576 || (N & (N - 1)) !== 0) {
    fail('corrupt-archive', '文件头的 KDF 参数不合法');
  }
  if (!Number.isInteger(r) || r < 1 || r > 32) fail('corrupt-archive', '文件头的 KDF 参数不合法');
  if (!Number.isInteger(p) || p < 1 || p > 16) fail('corrupt-archive', '文件头的 KDF 参数不合法');
  if (keyLen !== 32) fail('corrupt-archive', '文件头的密钥长度不合法');

  return { N, r, p, keyLen };
}

/* ------------------------------------------------------------------ *
 * 2. 封包 / 解包（纯函数，只吃 Buffer、只吐 Buffer，好测）
 * ------------------------------------------------------------------ */

/**
 * 把整份文档加密成一个 Buffer。
 *
 * @param {object} opts
 * @param {object} opts.doc       storage.get() 的快照
 * @param {string} opts.password
 * @param {number} [opts.now]
 * @param {object} [opts.kdfParams] 只有测试会传弱参数（真实调用一律默认值）
 * @returns {Promise<Buffer>}
 */
export async function sealDocument({ doc, password, now = Date.now(), kdfParams = DEFAULT_KDF_PARAMS }) {
  checkPassword(password);
  if (!doc || typeof doc !== 'object') fail('invalid-data', '没有可导出的数据');

  const salt = randomBytes(SALT_BYTES);
  const nonce = makeNonce();
  const encKey = await deriveKey(password, salt, kdfParams);

  const header = {
    format: FORMAT_NAME,
    version: FORMAT_VERSION,
    cipher: CIPHER,
    kdf: KDF,
    kdfParams: { N: kdfParams.N, r: kdfParams.r, p: kdfParams.p, keyLen: kdfParams.keyLen },
    salt: salt.toString('base64'),
    nonce: nonce.toString('base64'),
    deviceId: typeof doc.deviceId === 'string' ? doc.deviceId : null,
    createdAt: now,
  };

  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  if (headerBytes.length > MAX_HEADER_BYTES) fail('internal', '文件头超长', { expose: false });

  // 载荷里带一份自描述，将来文件格式升级时好判断；也方便导入后显示"导出时间"
  const payload = { format: FORMAT_NAME, version: FORMAT_VERSION, exportedAt: now, doc };

  const cipher = createCipheriv(CIPHER, encKey, nonce);
  cipher.setAAD(headerBytes); // 头被改 → 这里就解不开
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(headerBytes.length, 0);

  return Buffer.concat([MAGIC, lenBuf, headerBytes, body, tag]);
}

/**
 * 解开一个文件。密码错、被改过、截断了，都在这一个函数里挡住。
 *
 * @returns {Promise<{ header: object, doc: object, exportedAt: number|null }>}
 */
export async function openArchive({ buffer, password }) {
  if (!Buffer.isBuffer(buffer)) fail('corrupt-archive', '读到的不是文件内容');
  if (buffer.length > MAX_FILE_BYTES) fail('too-large', '文件超过 50MB');
  if (buffer.length < MAGIC.length + 4 + TAG_BYTES) fail('not-archive', '这不是 StudyDesk 导出文件');

  if (!buffer.subarray(0, MAGIC.length).equals(MAGIC)) {
    fail('not-archive', '这不是 StudyDesk 导出文件');
  }

  const headerLength = buffer.readUInt32BE(MAGIC.length);
  if (headerLength <= 0 || headerLength > MAX_HEADER_BYTES) fail('corrupt-archive', '文件头长度不对');

  const headerStart = MAGIC.length + 4;
  const headerEnd = headerStart + headerLength;
  if (headerEnd + TAG_BYTES > buffer.length) fail('corrupt-archive', '文件不完整');

  const headerBytes = buffer.subarray(headerStart, headerEnd);
  let header;
  try {
    header = JSON.parse(headerBytes.toString('utf8'));
  } catch {
    fail('corrupt-archive', '文件头不是合法 JSON');
  }

  if (!header || header.format !== FORMAT_NAME) fail('not-archive', '这不是 StudyDesk 导出文件');
  if (!Number.isInteger(header.version) || header.version < 1) fail('corrupt-archive', '文件头版本号不对');
  // 只拒绝"比我新"的版本：旧的将来要靠迁移函数读，新的这个程序读不懂
  if (header.version > FORMAT_VERSION) fail('unsupported-version', '这个文件由更新版本的 StudyDesk 导出');
  if (header.cipher !== CIPHER) fail('unsupported-version', '不认识的加密方式');
  if (header.kdf !== KDF) fail('unsupported-version', '不认识的密钥派生方式');

  checkPassword(password);
  const kdfParams = readKdfParams(header.kdfParams);

  const salt = Buffer.from(String(header.salt || ''), 'base64');
  const nonce = Buffer.from(String(header.nonce || ''), 'base64');
  if (salt.length !== SALT_BYTES) fail('corrupt-archive', '文件头的 salt 长度不对');
  if (nonce.length !== NONCE_BYTES) fail('corrupt-archive', '文件头的 nonce 长度不对');

  const body = buffer.subarray(headerEnd, buffer.length - TAG_BYTES);
  const tag = buffer.subarray(buffer.length - TAG_BYTES);

  const encKey = await deriveKey(password, salt, kdfParams);

  let plain;
  try {
    const decipher = createDecipheriv(CIPHER, encKey, nonce);
    decipher.setAAD(headerBytes);
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    // GCM 认证失败：密码错和文件被篡改在密码学上无法区分，只能说这一句
    fail('bad-password', '密码不对，或者文件已经损坏');
  }

  let payload;
  try {
    payload = JSON.parse(plain.toString('utf8'));
  } catch {
    fail('corrupt-archive', '解密后的内容不是合法 JSON');
  }

  const doc = payload && payload.doc;
  if (!doc || typeof doc !== 'object') fail('corrupt-archive', '文件里没有数据');

  const exportedAt = Number.isFinite(payload.exportedAt) ? payload.exportedAt : null;
  return { header, doc, exportedAt };
}

/* ------------------------------------------------------------------ *
 * 3. 白名单重建（导入的数据一律当敌意数据）
 * ------------------------------------------------------------------ */

const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 64;

function pickText(value, max) {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max) : value;
}

function pickInt(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

function pickBool(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * 逐条重建，**绝不 Object.assign / 展开原对象**。
 * 只要不展开，`__proto__`、`constructor` 这类键就进不来，
 * 多出来的字段也不会跟着进 data.json。
 */
function pickSegment(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isId(raw.id)) return null;

  const startTs = pickInt(raw.startTs);
  const endTs = pickInt(raw.endTs);
  // 结构校验放在这里而不是全交给 validateDocument：一条时间诡异的记录
  // 不该让三千条好记录全部导入失败。跳过的条数会如实报给用户。
  if (startTs === null || endTs === null || endTs <= startTs) return null;
  if (endTs - startTs > 24 * 3600_000) return null;

  return {
    id: raw.id,
    startTs,
    endTs,
    note: pickText(raw.note, 200),
    taskId: isId(raw.taskId) ? raw.taskId : null,
    stepId: isId(raw.stepId) ? raw.stepId : null,
    source: ['timer', 'manual', 'import'].includes(raw.source) ? raw.source : 'import',
    updatedAt: pickInt(raw.updatedAt, 0),
    deletedAt: raw.deletedAt == null ? null : pickInt(raw.deletedAt, null),
    deviceId: pickText(raw.deviceId, 64) || null,
  };
}

function pickStep(raw, at) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const text = pickText(raw.text, 120).trim();
  if (!text) return null;
  const done = pickBool(raw.done);
  return {
    id: isId(raw.id) ? raw.id : `step-${at}-${Math.random().toString(36).slice(2, 10)}`,
    text,
    done,
    doneAt: done ? pickInt(raw.doneAt, at) : null,
  };
}

function pickTask(raw, at) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isId(raw.id)) return null;

  const title = pickText(raw.title, 120).trim();
  if (!title) return null;
  if (!isId(raw.listId)) return null;

  const steps = Array.isArray(raw.steps)
    ? raw.steps.slice(0, 30).map((s) => pickStep(s, at)).filter(Boolean)
    : [];

  return {
    id: raw.id,
    listId: raw.listId,
    title,
    note: pickText(raw.note, 1000),
    estimateMin: Math.min(Math.max(pickInt(raw.estimateMin, 0), 0), 1440),
    dueDate: typeof raw.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.dueDate) ? raw.dueDate : null,
    priority: ['low', 'mid', 'high'].includes(raw.priority) ? raw.priority : 'mid',
    repeat: ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'everyN'].includes(raw.repeat) ? raw.repeat : 'none',
    repeatEvery: Math.min(Math.max(pickInt(raw.repeatEvery, 0), 0), 30),
    steps,
    order: pickInt(raw.order, 0),
    status: raw.status === 'done' ? 'done' : 'todo',
    createdAt: pickInt(raw.createdAt, at),
    updatedAt: pickInt(raw.updatedAt, 0),
    doneAt: raw.doneAt == null ? null : pickInt(raw.doneAt, null),
    deletedAt: raw.deletedAt == null ? null : pickInt(raw.deletedAt, null),
    recurredFrom: isId(raw.recurredFrom) ? raw.recurredFrom : null,
    recurredTo: isId(raw.recurredTo) ? raw.recurredTo : null,
    deviceId: pickText(raw.deviceId, 64) || null,
  };
}

function pickList(raw, at) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isId(raw.id)) return null;

  const name = pickText(raw.name, 60).trim();
  if (!name) return null;

  return {
    id: raw.id,
    name,
    autoNamed: pickBool(raw.autoNamed),
    order: pickInt(raw.order, 0),
    createdAt: pickInt(raw.createdAt, at),
    updatedAt: pickInt(raw.updatedAt, 0),
    archivedAt: raw.archivedAt == null ? null : pickInt(raw.archivedAt, null),
    deletedAt: raw.deletedAt == null ? null : pickInt(raw.deletedAt, null),
    deviceId: pickText(raw.deviceId, 64) || null,
  };
}

/** 同一个 id 出现两次时保留 updatedAt 大的那条，别让后一条随机覆盖前一条 */
function dedupe(rows, key = 'id') {
  const map = new Map();
  for (const row of rows) {
    const prev = map.get(row[key]);
    if (!prev || (row.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) map.set(row[key], row);
  }
  return [...map.values()];
}

/**
 * 把文件里的数据洗成"可以进 data.json 的形状"。
 *
 * @returns {{ segments, tasks, lists, invalid: { segments, tasks, lists } }}
 */
export function sanitizeIncoming(rawDoc, { now = Date.now() } = {}) {
  if (!rawDoc || typeof rawDoc !== 'object') fail('corrupt-archive', '文件里没有数据');

  const rawSegments = Array.isArray(rawDoc.segments) ? rawDoc.segments : [];
  const rawTasks = Array.isArray(rawDoc.tasks) ? rawDoc.tasks : [];
  const rawLists = Array.isArray(rawDoc.lists) ? rawDoc.lists : [];

  if (rawSegments.length > MAX_SEGMENTS) fail('too-many-records', '文件里的学习记录太多');
  if (rawTasks.length > MAX_TASKS) fail('too-many-records', '文件里的任务太多');
  if (rawLists.length > MAX_LISTS) fail('too-many-records', '文件里的清单太多');

  const segments = dedupe(rawSegments.map(pickSegment).filter(Boolean));
  const tasks = dedupe(rawTasks.map((t) => pickTask(t, now)).filter(Boolean));
  const lists = dedupe(rawLists.map((l) => pickList(l, now)).filter(Boolean));

  return {
    segments,
    tasks,
    lists,
    invalid: {
      segments: rawSegments.length - segments.length,
      tasks: rawTasks.length - tasks.length,
      lists: rawLists.length - lists.length,
    },
  };
}

/* ------------------------------------------------------------------ *
 * 4. 合并 / 覆盖
 * ------------------------------------------------------------------ */

/** 只有这三张表参与合并。settings / timer / reminders / logs 是本机的运行时状态，
 *  把别的机器的"上次提醒触发在 12:00"搬过来只会让调度错乱。 */
const MERGE_KEYS = ['segments', 'tasks', 'lists'];

function mergeRows(localRows, incomingRows, stats) {
  const map = new Map();
  for (const row of localRows) map.set(row.id, row);

  for (const row of incomingRows) {
    const local = map.get(row.id);
    if (!local) {
      map.set(row.id, row); // 本地没有 → 新增；顺序上排在原有记录之后
      stats.added += 1;
      continue;
    }
    // LWW：updatedAt 大者胜。墓碑（deletedAt）也是事实，会跟着一起传播，
    // 否则在 A 机器删掉的记录会被 B 机器的旧文件一直复活。
    if ((row.updatedAt ?? 0) > (local.updatedAt ?? 0)) {
      map.set(row.id, row);
      stats.updated += 1;
    } else {
      stats.kept += 1;
    }
  }

  return [...map.values()];
}

/**
 * 合并导入：逐条按 id 比对，updatedAt 大者胜。
 *
 * 这是"手动同步"的正确姿势——把另一台机器的导出文件导进来，
 * 两边的改动都能留下，同一份文件导第二次记录数不变。
 *
 * @returns {{ doc: object, stats: object }}
 */
export function mergeDocuments(local, incoming, { now = Date.now() } = {}) {
  const clean = sanitizeIncoming(incoming, { now });
  const stats = {
    segments: { added: 0, updated: 0, kept: 0 },
    tasks: { added: 0, updated: 0, kept: 0 },
    lists: { added: 0, updated: 0, kept: 0 },
    invalid: clean.invalid,
  };

  const next = { ...local };
  for (const key of MERGE_KEYS) {
    next[key] = mergeRows(Array.isArray(local[key]) ? local[key] : [], clean[key], stats[key]);
  }
  next.updatedAt = now;

  assertValid(next);
  return { doc: next, stats };
}

/**
 * 覆盖导入：把这份文件当成"全部数据"，其余一律丢掉。
 *
 * 三处例外，都是刻意的：
 *   - deviceId 用本机的。它是这台机器的身份，跟着别人的文件走会让同步元数据错乱。
 *   - timer 重置成 idle。导入前已经要求先结束计时，这里再兜一次底。
 *   - reminders 清空。提醒窗口跟着 settings 一起换掉了，旧的 lastFired 对应的是旧窗口 id，
 *     留着会让新窗口"今天已经提醒过"从而整天不弹。
 */
export function replaceDocument(local, incoming, { now = Date.now() } = {}) {
  const clean = sanitizeIncoming(incoming, { now });

  const incomingSettings = sanitizeSettings(incoming.settings || {}, createDefaultSettings());
  if (!incomingSettings.ok) fail('invalid-data', `文件里的设置不合法：${incomingSettings.errors[0]}`);

  const blank = createEmptyDocument({ now, deviceId: local.deviceId });

  const next = {
    ...local,
    schemaVersion: blank.schemaVersion,
    settings: incomingSettings.value,
    deviceId: local.deviceId,
    segments: clean.segments,
    tasks: clean.tasks,
    lists: clean.lists,
    // 日志是本机的诊断信息，不跟着数据搬家
    logs: [],
    timer: blank.timer,
    reminders: blank.reminders,
    updatedAt: now,
  };

  assertValid(next);
  return {
    doc: next,
    stats: {
      invalid: clean.invalid,
      segments: clean.segments.length,
      tasks: clean.tasks.length,
      lists: clean.lists.length,
    },
  };
}

function assertValid(doc) {
  const check = validateDocument(doc);
  if (!check.ok) fail('invalid-data', `导入的数据没通过校验：${check.errors[0]}`);
}

/* ------------------------------------------------------------------ *
 * 5. 给界面看的说明（文案放在 src/data/transfer-text.js，两个进程共用）
 * ------------------------------------------------------------------ */

export const ERROR_TEXT = TRANSFER_ERROR_TEXT;
export const describeError = describeTransferError;
