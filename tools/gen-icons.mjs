/**
 * 纯 Node 图标生成器（无第三方依赖）
 * 绘制深空能量球图标：favicon.ico / PNG 多尺寸 / apple-touch-icon / og 分享图 / favicon.svg
 * 用法：node tools/gen-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = 'D:/zhishiku2026/dianmingxitong';

/* ---------------- PNG 编码 ---------------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------------- 绘图画布（float RGBA + 超采样） ---------------- */
class Canvas {
  constructor(w, h, ss = 3) {
    this.w = w; this.h = h; this.ss = ss;
    this.W = w * ss; this.H = h * ss;
    this.buf = new Float32Array(this.W * this.H * 4);
  }
  blend(i, r, g, b, a) {
    if (a <= 0) return;
    const br = this.buf[i], bg = this.buf[i + 1], bb = this.buf[i + 2], ba = this.buf[i + 3];
    const na = a + ba * (1 - a);
    if (na <= 0) return;
    this.buf[i] = (r * a + br * ba * (1 - a)) / na;
    this.buf[i + 1] = (g * a + bg * ba * (1 - a)) / na;
    this.buf[i + 2] = (b * a + bb * ba * (1 - a)) / na;
    this.buf[i + 3] = na;
  }
  // 径向渐变圆
  radial(cx, cy, r, stops) {
    const { W, H, ss } = this;
    const x0 = Math.max(0, Math.floor((cx - r) * ss)), x1 = Math.min(W, Math.ceil((cx + r) * ss));
    const y0 = Math.max(0, Math.floor((cy - r) * ss)), y1 = Math.min(H, Math.ceil((cy + r) * ss));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const dx = (x + 0.5) / ss - cx, dy = (y + 0.5) / ss - cy;
        const d = Math.sqrt(dx * dx + dy * dy) / r;
        if (d > 1) continue;
        const [col, alpha] = sampleStops(stops, d);
        this.blend((y * W + x) * 4, col[0], col[1], col[2], alpha);
      }
    }
  }
  // 圆角矩形
  roundRect(x, y, w, h, radius, color, alpha = 1) {
    const { W, ss } = this;
    const H = this.H;
    const px0 = Math.max(0, Math.floor(x * ss)), px1 = Math.min(W, Math.ceil((x + w) * ss));
    const py0 = Math.max(0, Math.floor(y * ss)), py1 = Math.min(H, Math.ceil((y + h) * ss));
    for (let py = py0; py < py1; py++) {
      for (let px = px0; px < px1; px++) {
        const fx = (px + 0.5) / ss, fy = (py + 0.5) / ss;
        // 到圆角矩形的距离
        const cx = Math.min(Math.max(fx, x + radius), x + w - radius);
        const cy = Math.min(Math.max(fy, y + radius), y + h - radius);
        const d = Math.hypot(fx - cx, fy - cy);
        if (fx < x || fx > x + w || fy < y || fy > y + h) continue;
        if (d > radius) continue;
        // 半径 0（直角矩形）时覆盖率必须是 1，否则整体会变成半透明
        const cov = radius <= 0 ? 1 : Math.min(1, radius - d + 0.5);
        this.blend((py * W + px) * 4, color[0], color[1], color[2], alpha * cov);
      }
    }
  }
  // 椭圆环（可旋转）
  ellipseRing(cx, cy, rx, ry, thickness, rot, color, alpha = 1, glow = 0) {
    const { W, ss } = this;
    const maxR = Math.max(rx, ry) + thickness + glow;
    const x0 = Math.max(0, Math.floor((cx - maxR) * ss)), x1 = Math.min(W, Math.ceil((cx + maxR) * ss));
    const y0 = Math.max(0, Math.floor((cy - maxR) * ss)), y1 = Math.min(this.H, Math.ceil((cy + maxR) * ss));
    const cos = Math.cos(-rot), sin = Math.sin(-rot);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const dx = (x + 0.5) / ss - cx, dy = (y + 0.5) / ss - cy;
        const rxr = dx * cos - dy * sin, ryr = dx * sin + dy * cos;
        const norm = Math.sqrt((rxr / rx) ** 2 + (ryr / ry) ** 2);
        if (norm === 0) continue;
        // 到椭圆周长的近似距离
        const dist = Math.abs(norm - 1) * Math.min(rx, ry);
        if (dist > thickness / 2 + glow) continue;
        let a;
        if (dist <= thickness / 2) a = alpha;
        else a = alpha * Math.max(0, 1 - (dist - thickness / 2) / glow) * 0.35;
        this.blend((y * W + x) * 4, color[0], color[1], color[2], a);
      }
    }
  }
  // 实心小圆点（带光晕）
  dot(cx, cy, r, color, alpha = 1) {
    this.radial(cx, cy, r, [[0, [...color, alpha]], [0.55, [...color, alpha * 0.9]], [1, [...color, 0]]]);
  }
  toPNG() {
    const { w, h, ss, W } = this;
    const out = Buffer.alloc(w * h * 4);
    const n = ss * ss;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let sy = 0; sy < ss; sy++) {
          for (let sx = 0; sx < ss; sx++) {
            const i = (((y * ss + sy) * W) + (x * ss + sx)) * 4;
            const pa = this.buf[i + 3];
            r += this.buf[i] * pa; g += this.buf[i + 1] * pa; b += this.buf[i + 2] * pa; a += pa;
          }
        }
        const o = (y * w + x) * 4;
        if (a > 0) {
          out[o] = Math.round(Math.min(255, (r / a) * 255));
          out[o + 1] = Math.round(Math.min(255, (g / a) * 255));
          out[o + 2] = Math.round(Math.min(255, (b / a) * 255));
          out[o + 3] = Math.round(Math.min(255, (a / n) * 255));
        }
      }
    }
    return encodePNG(w, h, out);
  }
}
function sampleStops(stops, t) {
  // stops: [[pos, [r,g,b,a]], ...] 值为 0..1
  for (let i = 0; i < stops.length - 1; i++) {
    const [p0, c0] = stops[i], [p1, c1] = stops[i + 1];
    if (t >= p0 && t <= p1) {
      const k = (t - p0) / Math.max(1e-6, p1 - p0);
      const col = [0, 1, 2].map(j => c0[j] + (c1[j] - c0[j]) * k);
      const a = c0[3] + (c1[3] - c0[3]) * k;
      return [col, a];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1].slice(0, 3), last[1][3]];
}

/* ---------------- 图标绘制 ---------------- */
function drawIcon(size, opts = {}) {
  const { bubble = true } = opts;
  const c = new Canvas(size, size, size <= 64 ? 4 : 3);
  const S = size;
  const bgR = size * 0.235;

  if (bubble) {
    // 深色圆角底
    c.roundRect(0, 0, S, S, bgR, [0.035, 0.055, 0.11], 1);
    // 顶部微光
    c.radial(S * 0.5, S * 0.12, S * 0.75, [[0, [0.09, 0.28, 0.45, 0.55]], [0.5, [0.04, 0.12, 0.22, 0.25]], [1, [0, 0, 0, 0]]]);
  }

  const cx = S * 0.5, cy = S * 0.5, R = S * 0.245;

  // 外层大范围光晕
  c.radial(cx, cy, S * 0.5, [
    [0, [0.05, 0.55, 0.85, 0.34]],
    [0.35, [0.03, 0.35, 0.7, 0.16]],
    [0.7, [0.02, 0.15, 0.45, 0.05]],
    [1, [0, 0, 0, 0]],
  ]);

  // 轨道环（紫、青各一，倾斜）
  c.ellipseRing(cx, cy, R * 1.62, R * 0.58, Math.max(1, S * 0.012), -0.42, [0.55, 0.42, 1], 0.95, S * 0.05);
  c.ellipseRing(cx, cy, R * 1.5, R * 0.48, Math.max(1, S * 0.009), 1.05, [0.18, 0.85, 1], 0.8, S * 0.04);

  // 球体
  c.radial(cx, cy, R, [
    [0, [0.85, 1, 1, 1]],
    [0.18, [0.42, 0.94, 1, 1]],
    [0.45, [0.06, 0.62, 0.98, 1]],
    [0.75, [0.03, 0.28, 0.75, 0.96]],
    [1, [0.02, 0.09, 0.3, 0]],
  ]);
  // 球体高光
  c.radial(cx - R * 0.32, cy - R * 0.36, R * 0.55, [
    [0, [1, 1, 1, 0.85]],
    [0.5, [0.7, 0.98, 1, 0.25]],
    [1, [1, 1, 1, 0]],
  ]);
  // 球心火花
  c.radial(cx, cy, R * 0.16, [[0, [1, 1, 1, 0.95]], [0.5, [0.6, 1, 1, 0.5]], [1, [0.5, 1, 1, 0]]]);

  // 环绕小星点
  const stars = size >= 128 ? 10 : 6;
  for (let i = 0; i < stars; i++) {
    const ang = (i / stars) * Math.PI * 2 + 0.4;
    const rr = S * (0.36 + (i % 3) * 0.032);
    const px = cx + Math.cos(ang) * rr;
    const py = cy + Math.sin(ang) * rr * 0.92;
    c.dot(px, py, Math.max(0.7, S * 0.011), i % 2 ? [0.72, 0.9, 1] : [0.8, 0.66, 1], 0.9);
  }
  return c.toPNG();
}

/* ---------------- ICO 封装（PNG-in-ICO） ---------------- */
function makeICO(images) {
  // images: [{ size, png }]
  const count = images.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);   // type icon
  header.writeUInt16LE(count, 4);
  let offset = 6 + count * 16;
  const entries = [];
  for (const img of images) {
    const e = Buffer.alloc(16);
    e[0] = img.size >= 256 ? 0 : img.size;
    e[1] = img.size >= 256 ? 0 : img.size;
    e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4);      // planes
    e.writeUInt16LE(32, 6);     // bpp
    e.writeUInt32LE(img.png.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += img.png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map(i => i.png)]);
}

/* ---------------- SVG 矢量版 ---------------- */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <defs>
    <radialGradient id="g" cx="42%" cy="38%" r="62%">
      <stop offset="0" stop-color="#eaffff"/>
      <stop offset="0.25" stop-color="#6fe9ff"/>
      <stop offset="0.55" stop-color="#0f9dff"/>
      <stop offset="0.85" stop-color="#0b4bd0"/>
      <stop offset="1" stop-color="#07205c" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="halo" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#18c8ff" stop-opacity="0.5"/>
      <stop offset="0.6" stop-color="#0a5cff" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#000" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="64" height="64" rx="15" fill="#070d1c"/>
  <circle cx="32" cy="32" r="31" fill="url(#halo)"/>
  <ellipse cx="32" cy="32" rx="26" ry="9.5" fill="none" stroke="#8f76ff" stroke-width="1.4" transform="rotate(-24 32 32)" opacity="0.9"/>
  <ellipse cx="32" cy="32" rx="24" ry="7.6" fill="none" stroke="#2fd9ff" stroke-width="1.1" transform="rotate(60 32 32)" opacity="0.75"/>
  <circle cx="32" cy="32" r="15.5" fill="url(#g)"/>
  <circle cx="26.5" cy="26" r="4.2" fill="#ffffff" opacity="0.55"/>
</svg>`;

/* ---------------- 分享图（1200x630） ---------------- */
function drawOG() {
  const W = 1200, H = 630;
  const c = new Canvas(W, H, 2);
  // 底色
  c.roundRect(0, 0, W, H, 0, [0.02, 0.035, 0.075], 1);
  // 星云
  c.radial(W * 0.16, H * 0.18, W * 0.42, [[0, [0.02, 0.5, 0.85, 0.42]], [0.55, [0.02, 0.2, 0.45, 0.14]], [1, [0, 0, 0, 0]]]);
  c.radial(W * 0.9, H * 0.86, W * 0.4, [[0, [0.45, 0.2, 0.9, 0.36]], [0.6, [0.2, 0.08, 0.4, 0.12]], [1, [0, 0, 0, 0]]]);
  // 网格地面
  for (let i = 0; i <= 26; i++) {
    const x = (i / 26) * W;
    for (let y = H * 0.72; y < H; y += 1) {
      const t = (y - H * 0.72) / (H * 0.28);
      if (Math.abs(((x - W / 2) * (0.6 + t * 2.2)) % (W / 13)) < 1.2) {
        c.blend(((Math.floor(y) * c.W) + Math.floor(x * c.ss)) * 4, 0.1, 0.6, 0.9, 0.05 * t);
      }
    }
  }
  // 主球（偏左）
  const cx = W * 0.27, cy = H * 0.5, R = 128;
  c.radial(cx, cy, R * 2.2, [[0, [0.05, 0.55, 0.9, 0.4]], [0.4, [0.03, 0.3, 0.65, 0.15]], [1, [0, 0, 0, 0]]]);
  c.ellipseRing(cx, cy, R * 1.65, R * 0.56, 2.6, -0.42, [0.6, 0.45, 1], 0.95, 16);
  c.ellipseRing(cx, cy, R * 1.5, R * 0.46, 2, 1.05, [0.2, 0.85, 1], 0.8, 12);
  c.radial(cx, cy, R, [[0, [0.88, 1, 1, 1]], [0.18, [0.42, 0.94, 1, 1]], [0.46, [0.06, 0.6, 0.98, 1]], [0.76, [0.03, 0.26, 0.72, 0.95]], [1, [0.02, 0.08, 0.28, 0]]]);
  c.radial(cx - R * 0.32, cy - R * 0.36, R * 0.55, [[0, [1, 1, 1, 0.8]], [0.55, [0.7, 0.98, 1, 0.2]], [1, [1, 1, 1, 0]]]);
  // 右侧文字用色块示意（不依赖字体）：三条渐隐光条 + 强调块
  const tx = W * 0.52;
  c.roundRect(tx, H * 0.36, 430, 26, 13, [0.75, 0.95, 1], 0.95);
  c.roundRect(tx, H * 0.46, 330, 14, 7, [0.4, 0.75, 0.95], 0.55);
  c.roundRect(tx, H * 0.53, 380, 14, 7, [0.4, 0.75, 0.95], 0.4);
  c.roundRect(tx, H * 0.63, 150, 34, 17, [0.06, 0.72, 0.85], 1);
  // 星点
  for (let i = 0; i < 70; i++) {
    const px = Math.random() * W, py = Math.random() * H;
    c.dot(px, py, 0.9 + Math.random() * 1.4, [0.6, 0.9, 1], 0.25 + Math.random() * 0.5);
  }
  return c.toPNG();
}

/* ---------------- 输出 ---------------- */
mkdirSync(OUT, { recursive: true });
const sizes = [16, 32, 48, 180, 192, 512];
const pngs = {};
for (const s of sizes) pngs[s] = drawIcon(s);

writeFileSync(join(OUT, 'favicon-16.png'), pngs[16]);
writeFileSync(join(OUT, 'favicon-32.png'), pngs[32]);
writeFileSync(join(OUT, 'favicon-48.png'), pngs[48]);
writeFileSync(join(OUT, 'apple-touch-icon.png'), drawIcon(180, { bubble: true }));
writeFileSync(join(OUT, 'icon-192.png'), pngs[192]);
writeFileSync(join(OUT, 'icon-512.png'), pngs[512]);
writeFileSync(join(OUT, 'favicon.ico'), makeICO([
  { size: 16, png: pngs[16] }, { size: 32, png: pngs[32] }, { size: 48, png: pngs[48] },
]));
writeFileSync(join(OUT, 'favicon.svg'), SVG);
writeFileSync(join(OUT, 'og-image.png'), drawOG());

console.log('done:', sizes.join(','), '+ico +svg +og');
