#!/usr/bin/env node
/*
 * make-exit.js -- the one true exit glyph, shared by all three remixes.
 *
 *   return.bin is 51x68 BGRA8888. This emits a centred coral X (#FF5A66)
 *   on a fully transparent field, which reads on any dark background.
 *
 *   node tools/make-exit.js [out.bin]      (default: remix/art/return.bin)
 *
 * Exports:
 *   makeExit()     -> Buffer(13872)  raw BGRA payload, ready for repack
 *   makeExitCv()   -> { w, h, d }    float RGBA canvas, for PNG previews
 *   EXIT_W / EXIT_H / EXIT_BYTES
 *
 * The rasteriser is deliberately identical to the one in build-art.js so the
 * matchday bundle stays byte-for-byte reproducible.
 */
const fs = require('fs');
const path = require('path');

const EXIT_W = 51, EXIT_H = 68, EXIT_BYTES = EXIT_W * EXIT_H * 4;
const CORAL = 0xFF5A66;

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
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const aa = (d) => clamp01(0.5 - d);
function fill(cv, x0, y0, x1, y1, cov, col) {
  const a0 = col[3] == null ? 1 : col[3];
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(cv.h, Math.ceil(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(cv.w, Math.ceil(x1)); x++) {
      const c = cov(x + 0.5, y + 0.5);
      if (c > 0.004) cv.px(x, y, col[0], col[1], col[2], c * a0);
    }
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
function toBGRA(cv) {
  const n = cv.w * cv.h, out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = Math.round(cv.d[i * 4 + 2] * 255);
    out[i * 4 + 1] = Math.round(cv.d[i * 4 + 1] * 255);
    out[i * 4 + 2] = Math.round(cv.d[i * 4] * 255);
    out[i * 4 + 3] = Math.round(cv.d[i * 4 + 3] * 255);
  }
  return out;
}

function makeExitCv() {
  const cv = new Cv(EXIT_W, EXIT_H);
  const c = [((CORAL >> 16) & 255) / 255, ((CORAL >> 8) & 255) / 255, (CORAL & 255) / 255, 1];
  seg(cv, 16, 25, 35, 43, 6, c);
  seg(cv, 35, 25, 16, 43, 6, c);
  return cv;
}
function makeExit() { return toBGRA(makeExitCv()); }

module.exports = { makeExit, makeExitCv, EXIT_W, EXIT_H, EXIT_BYTES };

if (require.main === module) {
  const out = process.argv[2] || path.join(__dirname, '..', 'remix', 'art', 'return.bin');
  const buf = makeExit();
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, buf);
  console.log(out + '  ' + buf.length + ' bytes  ' + EXIT_W + 'x' + EXIT_H + ' BGRA');
  if (buf.length !== EXIT_BYTES) process.exit(1);
}
