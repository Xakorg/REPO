#!/usr/bin/env node
/*
 * art.js -- generates the BDFOS resource bitmaps.
 *
 * Output matches the 12-byte-headed Vela resources described by
 * resources.json: BGRA for icons (44x44 / 42x42 / 166x37 / 102x60 / 51x68)
 * and little-endian RGB565 for the 192x490 background. Drawing happens at
 * 4x and is box-filtered, which keeps the rounded edges clean.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const S = 4;
const INK = [243, 244, 246, 255];
const GRAY = [156, 163, 175, 255];
const EM = [16, 185, 129, 255];
const MINT = [52, 211, 153, 255];
const GOLD = [245, 158, 11, 255];
const SURF = [19, 26, 24, 255];
const LINE = [31, 46, 41, 255];
const BG = [11, 15, 14, 255];

function canvas(w, h) {
  return { w, h, W: w * S, H: h * S, b: Buffer.alloc(w * S * h * S * 4) };
}

function blend(c, x, y, col) {
  if (x < 0 || y < 0 || x >= c.W || y >= c.H) return;
  const i = ((y | 0) * c.W + (x | 0)) * 4;
  const a = col[3] / 255;
  const ia = 1 - a;
  c.b[i] = col[0] * a + c.b[i] * ia;
  c.b[i + 1] = col[1] * a + c.b[i + 1] * ia;
  c.b[i + 2] = col[2] * a + c.b[i + 2] * ia;
  c.b[i + 3] = col[3] + c.b[i + 3] * ia;
}

function fillRect(c, x, y, w, h, col) {
  for (let py = Math.floor(y * S); py < Math.ceil((y + h) * S); py++) {
    for (let px = Math.floor(x * S); px < Math.ceil((x + w) * S); px++) blend(c, px, py, col);
  }
}

function rrDist(px, py, x, y, w, h, r) {
  const dx = Math.max(x + r - px, 0, px - (x + w - r));
  const dy = Math.max(y + r - py, 0, py - (y + h - r));
  return Math.sqrt(dx * dx + dy * dy);
}

function fillRR(c, x, y, w, h, r, col, hole) {
  for (let py = Math.floor(y * S); py < Math.ceil((y + h) * S); py++) {
    for (let px = Math.floor(x * S); px < Math.ceil((x + w) * S); px++) {
      const fx = px / S;
      const fy = py / S;
      if (fx < x || fy < y || fx > x + w || fy > y + h) continue;
      const d = rrDist(fx, fy, x, y, w, h, r);
      if (d <= r && (!hole || hole(fx, fy))) blend(c, px, py, col);
    }
  }
}

function strokeRR(c, x, y, w, h, r, t, col) {
  fillRR(c, x - t / 2, y - t / 2, w + t, h + t, r + t / 2, col, (fx, fy) => rrDist(fx, fy, x, y, w, h, r) > r - t / 2);
}

function fillCircle(c, cx, cy, r, col) {
  for (let py = Math.floor((cy - r) * S); py < Math.ceil((cy + r) * S); py++) {
    for (let px = Math.floor((cx - r) * S); px < Math.ceil((cx + r) * S); px++) {
      const dx = px / S - cx;
      const dy = py / S - cy;
      if (dx * dx + dy * dy <= r * r) blend(c, px, py, col);
    }
  }
}

function ring(c, cx, cy, r, t, col) {
  for (let py = Math.floor((cy - r - t) * S); py < Math.ceil((cy + r + t) * S); py++) {
    for (let px = Math.floor((cx - r - t) * S); px < Math.ceil((cx + r + t) * S); px++) {
      const d = Math.sqrt((px / S - cx) ** 2 + (py / S - cy) ** 2);
      if (Math.abs(d - r) <= t / 2) blend(c, px, py, col);
    }
  }
}

function line(c, x1, y1, x2, y2, t, col) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const len2 = vx * vx + vy * vy;
  const r = t / 2;
  const minX = Math.floor((Math.min(x1, x2) - r) * S);
  const maxX = Math.ceil((Math.max(x1, x2) + r) * S);
  const minY = Math.floor((Math.min(y1, y2) - r) * S);
  const maxY = Math.ceil((Math.max(y1, y2) + r) * S);
  for (let py = minY; py < maxY; py++) {
    for (let px = minX; px < maxX; px++) {
      const qx = px / S;
      const qy = py / S;
      let u = len2 ? ((qx - x1) * vx + (qy - y1) * vy) / len2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const dx = qx - (x1 + u * vx);
      const dy = qy - (y1 + u * vy);
      if (dx * dx + dy * dy <= r * r) blend(c, px, py, col);
    }
  }
}

function poly(c, pts, col) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
  }
  for (let py = Math.floor(minY * S); py < Math.ceil(maxY * S); py++) {
    for (let px = Math.floor(minX * S); px < Math.ceil(maxX * S); px++) {
      const x = px / S;
      const y = py / S;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) blend(c, px, py, col);
    }
  }
}

function down(c) {
  const out = Buffer.alloc(c.w * c.h * 4);
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      let ar = 0, ag = 0, ab = 0, aa = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const i = (((y * S + sy) | 0) * c.W + ((x * S + sx) | 0)) * 4;
          const a = c.b[i + 3];
          ar += c.b[i] * a;
          ag += c.b[i + 1] * a;
          ab += c.b[i + 2] * a;
          aa += a;
        }
      }
      const o = (y * c.w + x) * 4;
      if (aa) {
        out[o] = Math.round(ar / aa);
        out[o + 1] = Math.round(ag / aa);
        out[o + 2] = Math.round(ab / aa);
      }
      out[o + 3] = Math.round(aa / (S * S));
    }
  }
  return out;
}

function icon(w, draw) {
  const c = canvas(w, w);
  draw(c);
  return down(c);
}

function iconWH(w, h, draw) {
  const c = canvas(w, h);
  draw(c);
  return down(c);
}

function envelope(c) {
  strokeRR(c, 6.5, 12.5, 31, 20, 3.5, 2.2, INK);
  line(c, 8.5, 15, 22, 24, 2, MINT);
  line(c, 35.5, 15, 22, 24, 2, MINT);
}

function bubble(c, accent) {
  fillRR(c, 7, 8, 30, 22, 9, SURF);
  strokeRR(c, 7, 8, 30, 22, 9, 2.2, INK);
  poly(c, [[13, 29], [13, 37], [22, 29]], accent);
  fillCircle(c, 15.5, 19, 1.6, MINT);
  fillCircle(c, 22, 19, 1.6, MINT);
  fillCircle(c, 28.5, 19, 1.6, MINT);
}

function checklist(c) {
  const ys = [13, 22, 31];
  ys.forEach((y, i) => {
    strokeRR(c, 7, y - 4, 8, 8, 1.5, 1.6, GRAY);
    const col = i === 2 ? GOLD : MINT;
    line(c, 8.5, y, 10.5, y + 2, 1.8, col);
    line(c, 10.5, y + 2, 13.5, y - 2.5, 1.8, col);
    line(c, 20, y, 36, y, 2, INK);
  });
}

function note(c) {
  strokeRR(c, 10, 6, 24, 32, 3, 2.2, INK);
  line(c, 25.5, 6, 34, 14.5, 2, INK);
  line(c, 25.5, 6, 25.5, 14.5, 2, INK);
  line(c, 25.5, 14.5, 34, 14.5, 2, INK);
  line(c, 14, 21, 30, 21, 2, MINT);
  line(c, 14, 26, 30, 26, 1.8, GRAY);
  line(c, 14, 31, 24, 31, 1.8, GRAY);
}

function calendar(c) {
  strokeRR(c, 6, 10, 32, 25, 4, 2.2, INK);
  line(c, 6, 17, 38, 17, 2, INK);
  line(c, 14, 5, 14, 12, 3, MINT);
  line(c, 30, 5, 30, 12, 3, MINT);
  [14, 22, 30].forEach((x) => {
    fillCircle(c, x, 23, 1.7, INK);
    fillCircle(c, x, 30, 1.7, GRAY);
  });
}

function music(c) {
  fillCircle(c, 14, 32, 4.2, MINT);
  fillCircle(c, 29, 29, 4.2, MINT);
  line(c, 18, 32, 18, 14, 2.6, INK);
  line(c, 33, 29, 33, 11, 2.6, INK);
  line(c, 18, 14, 33, 11, 4, EM);
}

function remote(c) {
  fillRR(c, 12, 4, 18, 34, 7, SURF);
  strokeRR(c, 12, 4, 18, 34, 7, 2, LINE);
  ring(c, 21, 14, 5, 2, INK);
  fillCircle(c, 21, 14, 1.8, MINT);
  fillCircle(c, 16, 26, 2.4, INK);
  fillCircle(c, 26, 26, 2.4, INK);
  fillCircle(c, 21, 31, 2.2, GOLD);
}

function gamepad(c) {
  fillRR(c, 4, 12, 34, 21, 10, SURF);
  strokeRR(c, 4, 12, 34, 21, 10, 2, INK);
  line(c, 13, 17, 13, 28, 3, INK);
  line(c, 7.5, 22.5, 18.5, 22.5, 3, INK);
  fillCircle(c, 28, 19, 3, MINT);
  fillCircle(c, 33, 25, 3, GOLD);
}

function gchat(c) {
  fillRR(c, 6, 7, 32, 23, 10, SURF);
  strokeRR(c, 6, 7, 32, 23, 10, 2.2, MINT);
  poly(c, [[13, 29], [13, 38], [23, 29]], MINT);
  line(c, 13, 15, 31, 15, 2, INK);
  line(c, 13, 21, 24, 21, 2, INK);
}

function discord(c) {
  fillRR(c, 1, 6, 19, 31, 8, SURF);
  strokeRR(c, 1.8, 6.8, 17.4, 29.4, 7, 1.8, INK);
  poly(c, [[5, 35], [5, 40], [12, 35]], INK);
  line(c, 7, 14, 7, 29, 2, MINT);
  line(c, 14, 14, 14, 29, 2, MINT);
  line(c, 4, 18, 17, 18, 1.8, MINT);
  line(c, 4, 24, 17, 24, 1.8, MINT);
}

function snake(c) {
  line(c, 12, 31, 18, 31, 5, EM);
  line(c, 18, 31, 18, 21, 5, EM);
  line(c, 18, 21, 26, 21, 5, EM);
  line(c, 26, 21, 26, 12, 5, EM);
  line(c, 26, 12, 31, 12, 5, EM);
  fillCircle(c, 31, 12, 4.2, MINT);
  fillCircle(c, 32.5, 10.5, 1.2, BG);
  fillCircle(c, 11, 31, 1.8, GOLD);
}

function bird(c) {
  fillCircle(c, 20, 23, 9, GOLD);
  fillCircle(c, 15, 22, 5, MINT);
  fillCircle(c, 23.5, 20, 2, BG);
  poly(c, [[28, 21], [36, 24], [28, 27]], [230, 140, 10, 255]);
}

function ball(c) {
  ring(c, 10.5, 21, 9, 2.2, INK);
  const pts = [];
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / 5;
    pts.push([10.5 + 4.5 * Math.cos(a), 21 + 4.5 * Math.sin(a)]);
  }
  poly(c, pts, MINT);
  [0, 1, 2].forEach((i) => {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / 3;
    line(c, 10.5 + 4 * Math.cos(a), 21 + 4 * Math.sin(a), 10.5 + 8 * Math.cos(a), 21 + 8 * Math.sin(a), 1.6, INK);
  });
}

function button(c) {
  fillRR(c, 0, 0, 42, 42, 11, SURF);
  strokeRR(c, 0.8, 0.8, 40.4, 40.4, 10.2, 1.5, LINE);
  line(c, 8, 4, 34, 4, 1.4, [31, 46, 41, 180]);
}

function over() {
  const c = canvas(166, 37);
  fillRR(c, 0, 0, 166, 37, 12, SURF);
  strokeRR(c, 0.7, 0.7, 164.6, 35.6, 11.4, 1.4, LINE);
  return down(c);
}

function reset() {
  const c = canvas(102, 60);
  fillRR(c, 0, 0, 102, 60, 15, EM);
  fillRR(c, 7, 5, 88, 20, 10, [52, 211, 153, 46]);
  strokeRR(c, 0.9, 0.9, 100.2, 58.2, 14.2, 1.8, [52, 211, 153, 210]);
  return down(c);
}

function back() {
  const c = canvas(51, 68);
  line(c, 32, 19, 18, 34, 4.4, GRAY);
  line(c, 18, 34, 32, 49, 4.4, GRAY);
  fillCircle(c, 32, 19, 2.2, GRAY);
  fillCircle(c, 32, 49, 2.2, GRAY);
  fillCircle(c, 18, 34, 2.2, GRAY);
  return down(c);
}

function background() {
  const w = 192;
  const h = 490;
  const out = Buffer.alloc(w * h * 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = y / h;
      let r = BG[0] + (19 - BG[0]) * v;
      let g = BG[1] + (26 - BG[1]) * v;
      let b = BG[2] + (24 - BG[2]) * v;
      const dx = x - 150;
      const dy = y - 40;
      const d = Math.sqrt(dx * dx + dy * dy);
      const glow = Math.max(0, 1 - d / 230) * 0.16;
      r = r * (1 - glow) + 16 * glow;
      g = g * (1 - glow) + 185 * glow;
      b = b * (1 - glow) + 129 * glow;
      const ex = Math.min(x, w - 1 - x);
      const ey = Math.min(y, h - 1 - y);
      const edge = Math.min(ex, ey);
      if (edge < 1) {
        r = LINE[0]; g = LINE[1]; b = LINE[2];
      } else if (edge < 3) {
        const f = (edge - 1) / 2;
        r = r * f + LINE[0] * (1 - f);
        g = g * f + LINE[1] * (1 - f);
        b = b * f + LINE[2] * (1 - f);
      }
      const R = (r | 0) >> 3;
      const G = (g | 0) >> 2;
      const B = (b | 0) >> 3;
      out.writeUInt16LE((R << 11) | (G << 5) | B, (y * w + x) * 2);
    }
  }
  return out;
}

function generate() {
  return {
    'bg.bin': background(),
    'over.bin': over(),
    'reset.bin': reset(),
    'return.bin': back(),
    'Info.bin': icon(44, envelope),
    'up.bin': icon(44, (c) => bubble(c, SURF)),
    'down.bin': icon(44, checklist),
    'left.bin': icon(44, note),
    'right.bin': icon(44, calendar),
    'n_2.bin': icon(42, music),
    'n_16.bin': icon(42, gamepad),
    'n_32.bin': icon(42, gchat),
    'n_64.bin': iconWH(21, 42, discord),
    'n_128.bin': icon(42, snake),
    'n_256.bin': icon(42, bird),
    'n_512.bin': iconWH(21, 42, ball),
    'n_1024.bin': icon(42, remote),
    'n_2048.bin': icon(42, (c) => {
      strokeRR(c, 6, 6, 30, 30, 4, 2.2, INK);
      line(c, 6, 21, 36, 21, 2, LINE);
      line(c, 21, 6, 21, 36, 2, LINE);
      fillRR(c, 10, 10, 8, 8, 2, MINT);
      fillRR(c, 24, 24, 8, 8, 2, GOLD);
    }),
    'R_67.bin': icon(42, button)
  };
}

module.exports = { generate };

if (require.main === module) {
  const dir = path.join(__dirname, '..', 'art');
  fs.mkdirSync(dir, { recursive: true });
  const art = generate();
  for (const name of Object.keys(art)) {
    fs.writeFileSync(path.join(dir, name), art[name]);
    const dims = name === 'bg.bin' ? '192x490 rgb565' : 'bgra';
    console.log(name.padEnd(12), String(art[name].length).padStart(7), dims);
  }
}
