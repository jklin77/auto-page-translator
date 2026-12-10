#!/usr/bin/env node
/*
 * 生成扩展图标（PNG 是二进制，仓库不直接提交，克隆后跑一次即可）：
 *   node tools/make-icons.js
 * 输出：icons/icon16.png、icons/icon32.png、icons/icon48.png、icons/icon128.png
 *
 * 纯 JS 实现：自己画渐变圆角方块 + 双向箭头，再用 zlib 编码成 PNG，无第三方依赖。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SS = 4; // 超采样倍率，用来做抗锯齿

/* ------------------------------------------------------------ 形状判断 */

function insideRoundedRect(x, y, size, radius) {
  const r = radius;
  const left = r;
  const right = size - r;
  const top = r;
  const bottom = size - r;
  if (x >= left && x <= right && y >= 0 && y <= size) return true;
  if (y >= top && y <= bottom && x >= 0 && x <= size) return true;
  const cx = x < left ? left : right;
  const cy = y < top ? top : bottom;
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = x1 + t * dx;
  const y = y1 + t * dy;
  return Math.hypot(px - x, py - y);
}

function insideCapsule(px, py, x1, y1, x2, y2, r) {
  return distToSegment(px, py, x1, y1, x2, y2) <= r;
}

function insideTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/* ------------------------------------------------------------ 绘制 */

function makeIcon(size) {
  const W = size * SS;
  const accumulator = new Float64Array(W * W * 4); // r,g,b,a（颜色已乘 alpha）

  const radius = size * 0.24;
  const from = [91, 107, 255];
  const to = [127, 75, 214];

  // 双向箭头（比例为 size 的倍数）
  const stroke = size * 0.052;
  const arrows = [
    // 上：向右
    { shaft: [0.24, 0.355, 0.60, 0.355], tri: [0.595, 0.225, 0.595, 0.485, 0.775, 0.355] },
    // 下：向左
    { shaft: [0.40, 0.645, 0.76, 0.645], tri: [0.405, 0.515, 0.405, 0.775, 0.225, 0.645] }
  ];

  for (let py = 0; py < W; py++) {
    for (let px = 0; px < W; px++) {
      const x = (px + 0.5) / SS;
      const y = (py + 0.5) / SS;
      if (!insideRoundedRect(x, y, size, radius)) continue;

      const k = (x + y) / (2 * size);
      let r = from[0] + (to[0] - from[0]) * k;
      let g = from[1] + (to[1] - from[1]) * k;
      let b = from[2] + (to[2] - from[2]) * k;

      for (const arrow of arrows) {
        const [x1, y1, x2, y2] = arrow.shaft.map((v) => v * size);
        const [ax, ay, bx, by, cx, cy] = arrow.tri.map((v) => v * size);
        if (insideCapsule(x, y, x1, y1, x2, y2, stroke) || insideTriangle(x, y, ax, ay, bx, by, cx, cy)) {
          r = 255;
          g = 255;
          b = 255;
          break;
        }
      }

      const i = (py * W + px) * 4;
      accumulator[i] = r;
      accumulator[i + 1] = g;
      accumulator[i + 2] = b;
      accumulator[i + 3] = 255;
    }
  }

  // 降采样
  const out = Buffer.alloc(size * size * 4);
  const per = SS * SS;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * W + (x * SS + dx)) * 4;
          const alpha = accumulator[i + 3] / 255;
          r += accumulator[i] * alpha;
          g += accumulator[i + 1] * alpha;
          b += accumulator[i + 2] * alpha;
          a += alpha;
        }
      }
      const o = (y * size + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
        out[o + 3] = Math.round((a / per) * 255);
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------ PNG 编码 */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 位深
  ihdr[9] = 6; // 颜色类型 RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0; // 过滤器：无
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ------------------------------------------------------------ 主流程 */

const outDir = path.join(__dirname, '..', 'icons');
fs.mkdirSync(outDir, { recursive: true });

for (const size of [16, 32, 48, 128]) {
  const png = encodePng(makeIcon(size), size);
  const file = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(file, png);
  console.log('written', path.relative(process.cwd(), file), png.length + ' bytes');
}
console.log('图标生成完成');
