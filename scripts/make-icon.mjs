/**
 * make-icon.mjs —— 生成 StudyDesk 的应用图标（零依赖）
 *
 * 为什么不用外部图片工具：仓库里不引第三方二进制，CI 上也未必装 ImageMagick。
 * 这里用纯 Node 手写一个小型光栅化器（SDF + 4~8× 超采样 + zlib 写 PNG），
 * 再按 ICO 格式把多尺寸 PNG 打包成 Windows 图标。
 *
 *   node scripts/make-icon.mjs
 *   → assets/icon.svg（矢量源）
 *     assets/icon.png（512，Linux/窗口图标）
 *     assets/tray.png（256，托盘）
 *     assets/icon.ico（16/24/32/48/64/128/256，Windows）
 *
 * 图形：暖黑圆角玻璃板 + 琥珀色计时环（270° 进度）+ 摊开的书 + 左上光子。
 * 和界面里的「透镜 / 光点 / 计时环」是同一套视觉词汇。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'assets');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mix = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const smooth = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

const C = {
  bgA: [22, 23, 31],
  bgB: [7, 8, 12],
  amberLight: [255, 216, 168],
  amberDeep: [190, 120, 50],
  amberTrack: [86, 66, 44],
  paper: [239, 233, 223],
  paperShade: [198, 188, 172],
  white: [255, 255, 255],
  dark: [0, 0, 0],
};

const RING = { cx: 0.5, cy: 0.515, r: 0.278, hw: 0.037 };
const ARC = { start: 0.05 * Math.PI, sweep: 1.5 * Math.PI };
const DOT = { x: 0.735, y: 0.255, r: 0.031 };
const BOOK = {
  left: [[0.35, 0.432], [0.49, 0.398], [0.49, 0.628], [0.35, 0.662]],
  right: [[0.51, 0.398], [0.65, 0.432], [0.65, 0.662], [0.51, 0.628]],
};
const BOOK_LINES = [0.475, 0.525, 0.575];

/** 圆角矩形的有符号距离（负=内部） */
function sdRoundRect(x, y) {
  const hx = 0.44 - 0.205;
  const qx = Math.abs(x - 0.5) - hx;
  const qy = Math.abs(y - 0.5) - hx;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 0.205;
}

function insidePoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function ringAngle(x, y) {
  let a = Math.atan2(x - RING.cx, -(y - RING.cy));
  if (a < 0) a += Math.PI * 2;
  return a;
}

function ringColor(angle) {
  const t = clamp((angle - ARC.start) / ARC.sweep, 0, 1);
  return mix(C.amberLight, C.amberDeep, t);
}

/** 单个超采样点的颜色 */
function shade(x, y) {
  const sd = sdRoundRect(x, y);

  if (sd > 0) {
    // 板外一圈极淡的投影，放在浅色任务栏上不会飘
    const alpha = sd < 0.05 ? Math.exp(-sd * 62) * 0.3 : 0;
    return [...C.dark, alpha * 255];
  }

  // 背景：左上暖、右下更黑，再叠一团极弱的琥珀环境光
  let col = mix(C.bgA, C.bgB, clamp((x + y) / 2, 0, 1));
  const glow = smooth(0.62, 0, Math.hypot(x - 0.28, y - 0.22));
  col = mix(col, C.amberLight, glow * 0.075);

  // 玻璃板内侧：只有左上有一道细反光
  const rim = smooth(0.032, 0, Math.abs(sd + 0.012)) * clamp(0.52 - (x + y) / 2 + 0.32, 0, 1);
  col = mix(col, C.white, rim * 0.2);

  // 计时环：整圈暗轨 + 270° 琥珀进度 + 两端圆帽
  const dx = x - RING.cx;
  const dy = y - RING.cy;
  const dist = Math.hypot(dx, dy);
  if (Math.abs(dist - RING.r) <= RING.hw) {
    const angle = ringAngle(x, y);
    const onArc = angle >= ARC.start && angle <= ARC.start + ARC.sweep;
    col = onArc ? ringColor(angle) : mix(C.bgB, C.amberTrack, 0.72);
  }
  for (const angle of [ARC.start, ARC.start + ARC.sweep]) {
    const px = RING.cx + RING.r * Math.sin(angle);
    const py = RING.cy - RING.r * Math.cos(angle);
    if (Math.hypot(x - px, y - py) <= RING.hw) col = ringColor(angle);
  }

  // 摊开的书：两页 + 中缝 + 几道极淡的字行
  if (insidePoly(x, y, BOOK.left) || insidePoly(x, y, BOOK.right)) {
    const page = mix(C.paper, C.paperShade, clamp((y - 0.39) / 0.28, 0, 1) * 0.35);
    col = mix(col, page, 0.94);
    for (const ly of BOOK_LINES) {
      if (Math.abs(y - ly) < 0.005 && x > 0.375 && x < 0.625 && Math.abs(x - 0.5) > 0.018) {
        col = mix(col, C.amberDeep, 0.35);
      }
    }
  }
  if (Math.abs(x - 0.5) < 0.007 && y > 0.398 && y < 0.662) col = mix(col, C.amberDeep, 0.85);

  // 光子：柔和光晕 + 一个亮核（和侧栏 brand-dot 呼应）
  const dd = Math.hypot(x - DOT.x, y - DOT.y);
  col = mix(col, C.amberLight, smooth(0.16, 0, dd) * 0.5);
  if (dd <= DOT.r) col = mix(col, C.white, 0.9);

  return [col[0], col[1], col[2], 255];
}

/** 渲染成 RGBA 缓冲：ss 倍超采样后盒式降采样 */
function render(size) {
  const ss = size <= 48 ? 8 : 4;
  const big = size * ss;
  const out = Buffer.alloc(size * size * 4);
  const cell = ss * ss;

  for (let oy = 0; oy < size; oy += 1) {
    for (let ox = 0; ox < size; ox += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const x = (ox * ss + sx + 0.5) / big;
          const y = (oy * ss + sy + 0.5) / big;
          const [pr, pg, pb, pa] = shade(x, y);
          // 透明像素按 alpha 加权，避免边缘发黑
          const w = pa / 255;
          r += pr * w;
          g += pg * w;
          b += pb * w;
          a += pa;
        }
      }
      const alpha = a / cell;
      const i = (oy * size + ox) * 4;
      out[i] = Math.round(alpha > 0 ? r / (a / 255) : 0);
      out[i + 1] = Math.round(alpha > 0 ? g / (a / 255) : 0);
      out[i + 2] = Math.round(alpha > 0 ? b / (a / 255) : 0);
      out[i + 3] = Math.round(alpha);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 最小的 PNG / ICO 编码器
 * ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Vista+ 允许 ICO 里直接放 PNG 数据，不用再折腾 BMP 位图 */
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  entries.forEach((entry, i) => {
    const at = i * 16;
    dir[at] = entry.size >= 256 ? 0 : entry.size;
    dir[at + 1] = entry.size >= 256 ? 0 : entry.size;
    dir[at + 2] = 0; // 调色板颜色数
    dir[at + 3] = 0;
    dir.writeUInt16LE(1, at + 4); // planes
    dir.writeUInt16LE(32, at + 6); // bit count
    dir.writeUInt32LE(entry.png.length, at + 8);
    dir.writeUInt32LE(offset, at + 12);
    offset += entry.png.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

/* ------------------------------------------------------------------ *
 * 矢量源（给 README / 以后改图标用），坐标和光栅版同源
 * ------------------------------------------------------------------ */

function svgSource() {
  const px = (v) => (v * 512).toFixed(1);
  const sx = RING.cx + RING.r * Math.sin(ARC.start);
  const sy = RING.cy - RING.r * Math.cos(ARC.start);
  const ex = RING.cx + RING.r * Math.sin(ARC.start + ARC.sweep);
  const ey = RING.cy - RING.r * Math.cos(ARC.start + ARC.sweep);
  const poly = (points) => points.map(([x, y]) => `${px(x)},${px(y)}`).join(' ');
  const lines = BOOK_LINES.map(
    (y) => `<path d="M${px(0.38)} ${px(y)} H${px(0.482)} M${px(0.518)} ${px(y)} H${px(0.62)}" stroke="#b5783f" stroke-opacity=".4" stroke-width="2.4"/>`,
  ).join('\n    ');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#16171f"/><stop offset="1" stop-color="#07080c"/>
    </linearGradient>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffd8a8"/><stop offset="1" stop-color="#be7832"/>
    </linearGradient>
    <linearGradient id="page" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#efe9df"/><stop offset="1" stop-color="#c6bcac"/>
    </linearGradient>
    <radialGradient id="dot" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#fff8ee"/><stop offset="1" stop-color="#ffcf99" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="30.7" y="30.7" width="450.6" height="450.6" rx="105" fill="url(#bg)"/>
  <rect x="30.7" y="30.7" width="450.6" height="450.6" rx="105" fill="none" stroke="#ffffff" stroke-opacity=".14" stroke-width="2"/>
  <circle cx="${px(RING.cx)}" cy="${px(RING.cy)}" r="${px(RING.r)}" fill="none" stroke="#56422c" stroke-width="${px(RING.hw * 2)}"/>
  <path d="M${px(sx)} ${px(sy)} A${px(RING.r)} ${px(RING.r)} 0 1 1 ${px(ex)} ${px(ey)}"
        fill="none" stroke="url(#ring)" stroke-width="${px(RING.hw * 2)}" stroke-linecap="round"/>
  <polygon points="${poly(BOOK.left)}" fill="url(#page)"/>
  <polygon points="${poly(BOOK.right)}" fill="url(#page)"/>
  ${lines}
  <path d="M${px(0.5)} ${px(0.398)} V${px(0.662)}" stroke="#b5783f" stroke-width="5"/>
  <circle cx="${px(DOT.x)}" cy="${px(DOT.y)}" r="${px(0.16)}" fill="url(#dot)"/>
  <circle cx="${px(DOT.x)}" cy="${px(DOT.y)}" r="${px(DOT.r)}" fill="#fff8ee"/>
</svg>
`;
}

/* ------------------------------------------------------------------ *
 * 输出
 * ------------------------------------------------------------------ */

fs.mkdirSync(ASSETS, { recursive: true });
fs.writeFileSync(path.join(ASSETS, 'icon.svg'), svgSource(), 'utf8');

const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
const cache = new Map();
for (const size of sizes) cache.set(size, render(size));

fs.writeFileSync(path.join(ASSETS, 'icon.png'), encodePng(512, 512, cache.get(512)));
fs.writeFileSync(path.join(ASSETS, 'tray.png'), encodePng(256, 256, cache.get(256)));

const icoEntries = [16, 24, 32, 48, 64, 128, 256].map((size) => ({
  size,
  png: encodePng(size, size, cache.get(size)),
}));
fs.writeFileSync(path.join(ASSETS, 'icon.ico'), encodeIco(icoEntries));

for (const name of ['icon.svg', 'icon.png', 'tray.png', 'icon.ico']) {
  const p = path.join(ASSETS, name);
  console.log(`${name.padEnd(10)} ${fs.statSync(p).size} bytes`);
}
