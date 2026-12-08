#!/usr/bin/env node
/*
 * build-art.js -- generates placeholder art for the Football Match Tracker
 * in the exact pixel formats the Band 8 decodes.
 *
 *   bg.bin      192x490  RGB565 LE, opaque   full-screen background
 *   n_2.bin      42x42   BGRA8888            generic button skin
 *   reset.bin   102x60   BGRA8888            "GO" pill
 *   return.bin   51x68   BGRA8888            exit glyph
 *
 * Writes raw payloads (no record header) into <out>, plus PNG previews.
 * Usage: node tools/build-art.js [outDir]
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { makeExitCv } = require('./make-exit');

/* ---------------- tiny RGBA canvas (straight alpha, 0..1 floats) ------- */
function Cv(w, h) { this.w = w; this.h = h; this.d = new Float32Array(w * h * 4); }
Cv.prototype.px = function (x, y, r, g, b, a) {
  if (a <= 0.0005 || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
  const i = (y * this.w + x) * 4, d = this.d;
  const da = d[i + 3], na = a + da * (1 - a);
  if (na <= 0) return;
  d[i] = (r * a + d[i] * da * (1 - a)) / na;
  d[i + 1] = (g * a + d[i + 1] * da * (1 - a)) / na;
  d[i + 2] = (b * a + d[i + 2] * da * (1 - a)) / na;
  d[i + 3] = na;
};
/* iterate a bbox, calling cov(x,y) -> 0..1 */
function fill(cv, x0, y0, x1, y1, cov, col) {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(cv.h, Math.ceil(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(cv.w, Math.ceil(x1)); x++) {
      const c = cov(x + 0.5, y + 0.5);
      if (c > 0.004) cv.px(x, y, col[0], col[1], col[2], c * (col[3] == null ? 1 : col[3]));
    }
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
/* signed distance -> 1px antialiased coverage */
const aa = (d) => clamp01(0.5 - d);

function sdRound(cx, cy, hx, hy, r, px, py) {
  const qx = Math.abs(px - cx) - hx + r, qy = Math.abs(py - cy) - hy + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}
function roundRect(cv, x, y, w, h, r, col) {
  const cx = x + w / 2, cy = y + h / 2;
  fill(cv, x - 1, y - 1, x + w + 1, y + h + 1, (px, py) => aa(sdRound(cx, cy, w / 2, h / 2, r, px, py)), col);
}
function circle(cv, cx, cy, r, col) {
  fill(cv, cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1, (px, py) => aa(Math.hypot(px - cx, py - cy) - r), col);
}
function ring(cv, cx, cy, r, wd, col) {
  fill(cv, cx - r - wd, cy - r - wd, cx + r + wd, cy + r + wd, (px, py) => aa(Math.abs(Math.hypot(px - cx, py - cy) - r) - wd / 2), col);
}
function seg(cv, x0, y0, x1, y1, wd, col) {
  const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1;
  const lo = Math.min(x0, x1) - wd, hi = Math.max(x0, x1) + wd;
  const to = Math.min(y0, y1) - wd, bo = Math.max(y0, y1) + wd;
  fill(cv, lo, to, hi, bo, (px, py) => {
    const t = clamp01(((px - x0) * dx + (py - y0) * dy) / L2);
    return aa(Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy)) - wd / 2);
  }, col);
}
function vgrad(cv, y0, y1, c0, c1) {
  for (let y = y0; y < Math.min(cv.h, y1); y++) {
    const t = (y - y0) / Math.max(1, y1 - y0 - 1);
    const r = c0[0] + (c1[0] - c0[0]) * t, g = c0[1] + (c1[1] - c0[1]) * t, b = c0[2] + (c1[2] - c0[2]) * t;
    for (let x = 0; x < cv.w; x++) cv.px(x, y, r, g, b, 1);
  }
}
const hex = (v) => [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];

/* ---------------- encoders --------------------------------------------- */
function toBGRA(cv) {
  const n = cv.w * cv.h, out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const a = cv.d[i * 4 + 3];
    out[i * 4] = Math.round(cv.d[i * 4 + 2] * 255);
    out[i * 4 + 1] = Math.round(cv.d[i * 4 + 1] * 255);
    out[i * 4 + 2] = Math.round(cv.d[i * 4] * 255);
    out[i * 4 + 3] = Math.round(a * 255);
  }
  return out;
}
function to565(cv) {
  const n = cv.w * cv.h, out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const r = Math.round(cv.d[i * 4] * 255), g = Math.round(cv.d[i * 4 + 1] * 255), b = Math.round(cv.d[i * 4 + 2] * 255);
    const v = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
    out[i * 2] = v & 255; out[i * 2 + 1] = v >> 8;
  }
  return out;
}

/* ---------------- minimal PNG writer (previews only) -------------------- */
const crcT = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = (c >>> 8) ^ crcT[(c ^ b[i]) & 255]; return (c ^ -1) >>> 0; };
function chunk(t, d) { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const tt = Buffer.from(t, 'latin1'); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([tt, d]))); return Buffer.concat([l, tt, d, c]); }
function png(file, cv, over) {
  const w = cv.w, h = cv.h, raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * 4 + 1);
    raw[o] = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, a = cv.d[i + 3];
      const bg = over || [0.09, 0.11, 0.14];
      raw[o + 1 + x * 4] = Math.round((cv.d[i] * a + bg[0] * (1 - a)) * 255);
      raw[o + 2 + x * 4] = Math.round((cv.d[i + 1] * a + bg[1] * (1 - a)) * 255);
      raw[o + 3 + x * 4] = Math.round((cv.d[i + 2] * a + bg[2] * (1 - a)) * 255);
      raw[o + 4 + x * 4] = 255;
    }
  }
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
}

/* ---------------- assets ------------------------------------------------ */
const INK = 0x05080E, DEEP = 0x0C1A13, SLATE = 0x16202C, LEAF = 0x2E7D5B;
const NEON = 0x00C853, MINT = 0x7CFFB2, CORAL = 0xFF5A66;

function artBG(w, h) {
  const cv = new Cv(w, h);
  vgrad(cv, 0, h, hex(INK), hex(DEEP));
  /* pitch stripes, lower two thirds */
  for (let y = 150; y < h; y++)
    for (let x = 0; x < w; x++)
      if (((x / 24) | 0) % 2 === 0) cv.px(x, y, 1, 1, 1, 0.018);
  /* centre circle behind the GO pill */
  ring(cv, w / 2, 270, 78, 2, [hex(LEAF)[0], hex(LEAF)[1], hex(LEAF)[2], 0.22]);
  ring(cv, w / 2, 270, 71, 1, [hex(LEAF)[0], hex(LEAF)[1], hex(LEAF)[2], 0.1]);
  /* header band + hairline */
  for (let y = 0; y < 80; y++) for (let x = 0; x < w; x++) cv.px(x, y, 1, 1, 1, 0.03);
  for (let x = 0; x < w; x++) for (let y = 78; y < 81; y++) cv.px(x, y, hex(LEAF)[0], hex(LEAF)[1], hex(LEAF)[2], 0.7);
  return cv;
}

function artButton() {
  const cv = new Cv(42, 42);
  roundRect(cv, 1, 1, 40, 40, 11, [hex(LEAF)[0], hex(LEAF)[1], hex(LEAF)[2], 0.85]);
  roundRect(cv, 2.5, 2.5, 37, 37, 10, hex(SLATE).concat(1));
  roundRect(cv, 4, 4, 34, 14, 8, [1, 1, 1, 0.06]);
  roundRect(cv, 15, 35, 12, 2, 1, [hex(LEAF)[0], hex(LEAF)[1], hex(LEAF)[2], 0.45]);
  return cv;
}

function artGo() {
  const cv = new Cv(102, 60);
  roundRect(cv, 1, 1, 100, 58, 29, [hex(MINT)[0], hex(MINT)[1], hex(MINT)[2], 0.5]);
  roundRect(cv, 3, 3, 96, 54, 27, hex(NEON).concat(1));
  roundRect(cv, 6, 6, 90, 24, 21, [1, 1, 1, 0.22]);
  return cv;
}

/* shared with remix/salah and remix/clicker20 so all three bundles match */
function artExit() { return makeExitCv(); }

/* ---------------- main -------------------------------------------------- */
function main() {
  const out = process.argv[2] || path.join(__dirname, '..', 'remix', 'art');
  fs.mkdirSync(out, { recursive: true });

  const jobs = [
    ['bg.bin', artBG(192, 490), to565, 188160, '192x490 RGB565'],
    ['n_2.bin', artButton(), toBGRA, 7056, '42x42 BGRA'],
    ['reset.bin', artGo(), toBGRA, 24480, '102x60 BGRA'],
    ['return.bin', artExit(), toBGRA, 13872, '51x68 BGRA']
  ];
  let bad = 0;
  for (const [name, cv, enc, want, note] of jobs) {
    const buf = enc(cv);
    if (buf.length !== want) { console.error('SIZE MISMATCH', name, buf.length, '!=', want); bad++; }
    fs.writeFileSync(path.join(out, name), buf);
    png(path.join(out, 'preview-' + name.replace('.bin', '.png')), cv);
    console.log(name.padEnd(12), String(buf.length).padStart(7), 'bytes  ', note);
  }

  /* the app code travels with the art so repack has one input folder */
  const js = path.join(__dirname, '..', 'remix', 'football_tracker.js');
  if (fs.existsSync(js)) {
    const src = fs.readFileSync(js, 'latin1');
    fs.writeFileSync(path.join(out, 'app.js'), src, 'latin1');
    console.log('app.js      ', String(src.length).padStart(7), 'bytes   (JS slot is 10087)');
    if (src.length > 10087) { console.error('JS TOO BIG'); bad++; }
  }
  console.log(bad ? '\nFAILED' : '\n-> ' + path.resolve(out));
  if (bad) process.exit(1);
}
main();
