#!/usr/bin/env node
/*
 * build.js -- builds "20-UPGRADE CLICKER" into the mb8_cal_1.1.0 container.
 *
 *   node remix/clicker20/build.js
 *
 * Steps
 *   1. rasterise bg.bin (192x490 RGB565), reset.bin (102x60 BGRA)
 *      and return.bin (51x68 BGRA)
 *   2. validate + copy app.js into art/ (the repack patch folder)
 *   3. run tools/repack.js  (never resizes, never rewrites headers)
 *   4. integrity checks (size / magic / trailer / preview table / stray bytes)
 *   5. stub-API simulation of the app in a vm (behavioural checks)
 *   6. PNG previews into remix/clicker20/preview/
 *
 * Writes only: remix/clicker20/{art,preview}/* and out/clicker20.bin
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const vm = require('vm');
const cp = require('child_process');
const { makeExit } = require(path.join(__dirname, '..', '..', 'tools', 'make-exit.js'));

const WS = __dirname;
const ROOT = path.join(WS, '..', '..');
const ART = path.join(WS, 'art');
const PREV = path.join(WS, 'preview');
const SRC = process.env.MB8_SRC || 'C:\\Users\\ridwa\\Downloads\\mb8_cal_1.1.0 (1).bin';
const OUT = path.join(ROOT, 'out', 'clicker20.bin');
const REPACK = path.join(ROOT, 'tools', 'repack.js');

/* ======================================================================== */
/* tiny float RGBA canvas + SDF rasteriser (same approach as build-art.js)  */
/* ======================================================================== */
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
function sdRound(cx, cy, hx, hy, r, px, py) {
  const qx = Math.abs(px - cx) - hx + r, qy = Math.abs(py - cy) - hy + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}
function roundRect(cv, x, y, w, h, r, col) {
  const cx = x + w / 2, cy = y + h / 2;
  fill(cv, x - 1, y - 1, x + w + 1, y + h + 1, (px, py) => aa(sdRound(cx, cy, w / 2, h / 2, r, px, py)), col);
}
function roundRectGrad(cv, x, y, w, h, r, c0, c1) {
  const cx = x + w / 2, cy = y + h / 2;
  fill(cv, x - 1, y - 1, x + w + 1, y + h + 1, (px, py) => {
    const t = clamp01((py - y) / Math.max(1, h - 1));
    const rr = c0[0] + (c1[0] - c0[0]) * t, gg = c0[1] + (c1[1] - c0[1]) * t, bb = c0[2] + (c1[2] - c0[2]) * t;
    const s = aa(sdRound(cx, cy, w / 2, h / 2, r, px, py));
    if (s <= 0.004) return 0;
    cv.px(px - 0.5 | 0, py - 0.5 | 0, rr, gg, bb, s);
    return 0;
  }, [0, 0, 0, 1]);
}
function circle(cv, cx, cy, r, col) {
  fill(cv, cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1, (px, py) => aa(Math.hypot(px - cx, py - cy) - r), col);
}
function ring(cv, cx, cy, r, wd, col) {
  fill(cv, cx - r - wd, cy - r - wd, cx + r + wd, cy + r + wd, (px, py) => aa(Math.abs(Math.hypot(px - cx, py - cy) - r) - wd / 2), col);
}
function rect(cv, x, y, w, h, col) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) cv.px(xx, yy, col[0], col[1], col[2], col[3] == null ? 1 : col[3]);
}
function line(cv, x, y, w, h, col) { rect(cv, x, y, w, h, col); }
function vgrad(cv, y0, y1, c0, c1) {
  for (let y = y0; y < Math.min(cv.h, y1); y++) {
    const t = (y - y0) / Math.max(1, y1 - y0 - 1);
    const r = c0[0] + (c1[0] - c0[0]) * t, g = c0[1] + (c1[1] - c0[1]) * t, b = c0[2] + (c1[2] - c0[2]) * t;
    for (let x = 0; x < cv.w; x++) cv.px(x, y, r, g, b, 1);
  }
}
function glow(cv, cx, cy, r, col, a) {
  for (let y = Math.max(0, cy - r); y < Math.min(cv.h, cy + r); y++)
    for (let x = Math.max(0, cx - r); x < Math.min(cv.w, cx + r); x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d >= r) continue;
      const t = 1 - d / r;
      cv.px(x, y, col[0], col[1], col[2], a * t * t);
    }
}
function ell(cv, cx, cy, rx, ry, col, a) {
  for (let y = Math.max(0, cy - ry); y < Math.min(cv.h, cy + ry); y++)
    for (let x = Math.max(0, cx - rx); x < Math.min(cv.w, cx + rx); x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry, d = dx * dx + dy * dy;
      if (d >= 1) continue;
      cv.px(x, y, col[0], col[1], col[2], a * (1 - Math.sqrt(d)));
    }
}
const hex = (v) => [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
const C = (v, a) => [hex(v)[0], hex(v)[1], hex(v)[2], a == null ? 1 : a];

/* ------------------------------- encoders -------------------------------- */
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
function to565(cv) {
  const n = cv.w * cv.h, out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const r = Math.round(cv.d[i * 4] * 255), g = Math.round(cv.d[i * 4 + 1] * 255), b = Math.round(cv.d[i * 4 + 2] * 255);
    const v = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
    out[i * 2] = v & 255; out[i * 2 + 1] = v >> 8;
  }
  return out;
}

/* ----------------------------- PNG writer -------------------------------- */
const crcT = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = (c >>> 8) ^ crcT[(c ^ b[i]) & 255]; return (c ^ -1) >>> 0; };
function chunk(t, d) { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const tt = Buffer.from(t, 'latin1'); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([tt, d]))); return Buffer.concat([l, tt, d, c]); }
function pngRGBA(file, w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
}
function pngCv(file, cv, over, scale) {
  const S = scale || 1, W = cv.w * S, H = cv.h * S, out = Buffer.alloc(W * H * 4);
  const bg = over || [0.05, 0.07, 0.09];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (((y / S) | 0) * cv.w + ((x / S) | 0)) * 4, a = cv.d[i + 3], o = (y * W + x) * 4;
    out[o] = Math.round((cv.d[i] * a + bg[0] * (1 - a)) * 255);
    out[o + 1] = Math.round((cv.d[i + 1] * a + bg[1] * (1 - a)) * 255);
    out[o + 2] = Math.round((cv.d[i + 2] * a + bg[2] * (1 - a)) * 255);
    out[o + 3] = 255;
  }
  pngRGBA(file, W, H, out);
}

/* ======================================================================== */
/* art                                                                      */
/* ======================================================================== */
const INK = 0x0E141B, DEEP = 0x16202B;
const CARD = 0x16202C, BORD = 0x2A6B4F, PAD = 0x1C3A2D;
const GCARD = 0x22190F, GBORD = 0x6B4F2A, GPAD = 0x332615;
const NEON = 0x00C853, MINT = 0x7CFFB2, AMBER = 0xFFB84D, LEAF = 0x2E7D5B;

const ROWS = [260, 306, 352, 398];
const ORB_X = 45, ORB_Y = 168, ORB_W = 102, ORB_H = 60;
const BAR_Y = 444;

/* one shop row: rounded card + a square 42px buy pad that matches the
   R_67 tap tile exactly, so the 20% white wash lands on the pad only */
function rowCard(cv, y, h, fill, bord, pad, glyph) {
  roundRect(cv, 6, y, 180, h, 10, C(bord, 0.9));
  roundRect(cv, 7, y + 1, 178, h - 2, 9, C(fill, 1));
  const px0 = 144;
  rect(cv, px0, y, 42, h, C(pad, 1));
  line(cv, px0, y + 7, 1, h - 14, C(bord, 0.75));
  line(cv, px0, y, 42, 1, C(bord, 0.9));
  line(cv, px0, y + h - 1, 42, 1, C(bord, 0.9));
  line(cv, 185, y, 1, h, C(bord, 0.9));
  const gx = 165, gy = y + h / 2;
  roundRect(cv, gx - 6, gy - 1.5, 12, 3, 1.5, C(glyph, 0.85));
  roundRect(cv, gx - 1.5, gy - 6, 3, 12, 1.5, C(glyph, 0.85));
}

function artBG(w, h) {
  const cv = new Cv(w, h);
  vgrad(cv, 0, h, hex(INK), hex(DEEP));
  /* header band + hairline */
  for (let y = 0; y < 76; y++) for (let x = 0; x < w; x++) cv.px(x, y, 1, 1, 1, 0.035);
  line(cv, 0, 76, w, 1, C(BORD, 0.55));
  line(cv, 0, 77, w, 1, C(0x000000, 0.35));
  /* back-plate for the return glyph, centred on the coral X at screen y=40 */
  roundRect(cv, 9, 15, 48, 50, 13, C(0x131C26, 1));
  roundRect(cv, 10, 16, 46, 48, 12, C(0x18232F, 0.55));
  /* orb socket glow, centred on the orb image (96,198) */
  glow(cv, 96, 198, 88, hex(LEAF), 0.20);
  ring(cv, 96, 198, 70, 1.5, C(BORD, 0.32));
  ring(cv, 96, 198, 77, 1, C(BORD, 0.16));
  ring(cv, 96, 198, 62, 1, C(LEAF, 0.10));
  /* shop separator */
  line(cv, 6, 230, 180, 1, C(BORD, 0.18));
  /* 4 shop rows + prestige bar */
  for (let i = 0; i < 4; i++) rowCard(cv, ROWS[i], 42, CARD, BORD, PAD, MINT);
  rowCard(cv, BAR_Y, 42, GCARD, GBORD, GPAD, AMBER);
  /* faint floor shading under the prestige bar */
  for (let y = 486; y < h; y++) for (let x = 0; x < w; x++) cv.px(x, y, 0, 0, 0, 0.25);
  return cv;
}

function artOrb(w, h) {
  const cv = new Cv(w, h);
  /* mint rim, then the green body inset 1px */
  roundRect(cv, 0, 0, w, h, 9, C(MINT, 0.40));
  roundRect(cv, 1, 1, w - 2, h - 2, 8, C(MINT, 0.95));
  roundRectGrad(cv, 2, 2, w - 4, h - 4, 7, hex(0x27EA7A), hex(0x00913F));
  /* dome + specular so it reads as an orb, not a card */
  ell(cv, 51, 10, 46, 26, hex(0xFFFFFF), 0.16);
  ell(cv, 33, 11, 20, 8, hex(0xFFFFFF), 0.22);
  ell(cv, 51, 55, 46, 12, hex(0x00301A), 0.18);
  /* inset face: exactly the 84x42 tap-zone rect (9,9)-(93,51) */
  rect(cv, 9, 9, 84, 42, C(0xFFFFFF, 0.05));
  line(cv, 9, 9, 84, 1, C(MINT, 0.30));
  line(cv, 9, 50, 84, 1, C(0x003018, 0.30));
  line(cv, 9, 9, 1, 42, C(0x003018, 0.25));
  line(cv, 92, 9, 1, 42, C(0x003018, 0.25));
  /* power-button style ring + dot in the middle of the face */
  ring(cv, 51, 30, 12, 2, C(0xFFFFFF, 0.22));
  circle(cv, 51, 30, 3, C(0xFFFFFF, 0.38));
  return cv;
}

/* ======================================================================== */
/* build art + app.js                                                        */
/* ======================================================================== */
fs.mkdirSync(ART, { recursive: true });
fs.mkdirSync(PREV, { recursive: true });

const bgCv = artBG(192, 490);
const orbCv = artOrb(102, 60);
const bgBuf = to565(bgCv);
const orbBuf = toBGRA(orbCv);
const exBuf = makeExit();

const artJobs = [
  ['bg.bin', bgBuf, 188160, '192x490 RGB565'],
  ['reset.bin', orbBuf, 24480, '102x60 BGRA'],
  ['return.bin', exBuf, 13872, '51x68 BGRA']
];
let artBad = 0;
for (const [name, buf, want, note] of artJobs) {
  if (buf.length !== want) { console.error('ART SIZE MISMATCH', name, buf.length, '!=', want); artBad++; }
  fs.writeFileSync(path.join(ART, name), buf);
  console.log('art', name.padEnd(11), String(buf.length).padStart(7), 'bytes ', note);
}

/* app.js: validate, then copy into the patch folder as app.js */
const appSrc = fs.readFileSync(path.join(WS, 'app.js'), 'latin1');
let nonAscii = 0;
for (let i = 0; i < appSrc.length; i++) { const c = appSrc.charCodeAt(i); if (c < 9 || c > 126) nonAscii++; }
fs.writeFileSync(path.join(ART, 'app.js'), appSrc, 'latin1');
console.log('art', 'app.js'.padEnd(11), String(appSrc.length).padStart(7), 'bytes  slot 10087, non-ascii', nonAscii);
if (artBad) { console.error('art failed'); process.exit(1); }

/* ======================================================================== */
/* repack                                                                   */
/* ======================================================================== */
console.log('\n--- repack ---');
console.log(cp.execFileSync(process.execPath, [REPACK, SRC, ART, OUT], { encoding: 'utf8' }));

/* ======================================================================== */
/* integrity checks                                                         */
/* ======================================================================== */
const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources.json'), 'utf8'));
const src = fs.readFileSync(SRC);
const out = fs.readFileSync(OUT);
const js = man.resources.find((r) => r.fmt === 'js');
const jsOff = parseInt(js.nameOffset, 16) + js.name.length;
const jsEnd = jsOff + js.slotBytes;
const trailerOff = parseInt(js.trailerOffset, 16);
const bgR = man.resources.find((r) => r.name === 'bg.bin');
const rsR = man.resources.find((r) => r.name === 'reset.bin');
const rtR = man.resources.find((r) => r.name === 'return.bin');
const ranges = [
  [jsOff, jsEnd, 'js slot'],
  [parseInt(bgR.dataOffset, 16), parseInt(bgR.dataOffset, 16) + bgR.pixelBytes, 'bg.bin'],
  [parseInt(rsR.dataOffset, 16), parseInt(rsR.dataOffset, 16) + rsR.pixelBytes, 'reset.bin'],
  [parseInt(rtR.dataOffset, 16), parseInt(rtR.dataOffset, 16) + rtR.pixelBytes, 'return.bin']
];

const results = [];
const chk = (name, ok, detail) => { results.push({ name, ok, detail }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name.padEnd(34) + detail); };

/* a) js */
let syntaxOk = true, syntaxMsg = 'node --check ok';
try { cp.execFileSync(process.execPath, ['--check', path.join(WS, 'app.js')], { stdio: 'pipe' }); }
catch (e) { syntaxOk = false; syntaxMsg = String(e.stderr || e.message).split('\n')[0]; }
chk('a1 js syntax', syntaxOk, syntaxMsg);
chk('a2 js slot size', appSrc.length <= js.slotBytes, appSrc.length + ' <= ' + js.slotBytes);
chk('a3 js ascii', nonAscii === 0, nonAscii + ' non-ascii bytes');

/* b) container */
chk('b1 file size', out.length === 638121, out.length + ' bytes (want 638121)');
chk('b2 magic', out.readUInt32LE(0) === 0x1234A55A, '0x' + out.readUInt32LE(0).toString(16).toUpperCase());

/* a4/a5: the patched regions hold exactly what we generated */
const codeOut = out.subarray(jsOff, jsOff + appSrc.length);
const padOut = out.subarray(jsOff + appSrc.length, jsEnd);
chk('a4 js payload + 0x20 pad', codeOut.equals(Buffer.from(appSrc, 'latin1')) && padOut.every((b) => b === 0x20),
  appSrc.length + ' code + ' + padOut.length + ' pad bytes of 0x20');
chk('a5 art bytes in place', out.subarray(parseInt(bgR.dataOffset, 16), parseInt(bgR.dataOffset, 16) + bgR.pixelBytes).equals(bgBuf) &&
  out.subarray(parseInt(rsR.dataOffset, 16), parseInt(rsR.dataOffset, 16) + rsR.pixelBytes).equals(orbBuf) &&
  out.subarray(parseInt(rtR.dataOffset, 16), parseInt(rtR.dataOffset, 16) + rtR.pixelBytes).equals(exBuf),
  'bg.bin + reset.bin + return.bin payloads byte-identical to art/');

/* c) trailer */
const trSame = out.subarray(trailerOff, trailerOff + 3).equals(src.subarray(trailerOff, trailerOff + 3));
chk('c  js trailer 3 bytes', trSame, '@0x' + trailerOff.toString(16) + ' = ' + [...out.subarray(trailerOff, trailerOff + 3)].map((b) => b.toString(16).padStart(2, '0')).join(' '));

/* d) preview table tail */
const tailOff = parseInt(bgR.dataOffset, 16) + bgR.pixelBytes;
const tailSame = out.subarray(tailOff).equals(src.subarray(tailOff));
chk('d  preview table 0x' + tailOff.toString(16) + '..EOF', tailSame, (out.length - tailOff) + ' bytes identical');

/* e) stray diff bytes */
const inside = (i) => ranges.some(([a, b]) => i >= a && i < b);
let diff = 0, stray = 0, strayAt = -1;
for (let i = 0; i < out.length; i++) if (out[i] !== src[i]) { diff++; if (!inside(i)) { stray++; if (strayAt < 0) strayAt = i; } }
chk('e  stray modified bytes', stray === 0, stray + ' stray / ' + diff + ' changed total' + (stray ? ' first @0x' + strayAt.toString(16) : ''));
for (const [a, b, n] of ranges) {
  let d = 0;
  for (let i = a; i < b; i++) if (out[i] !== src[i]) d++;
  console.log('      ' + n.padEnd(11) + ' 0x' + a.toString(16) + '..0x' + b.toString(16) + '  ' + d + ' bytes changed');
}

/* ======================================================================== */
/* stub-API simulation                                                      */
/* ======================================================================== */
function runApp(noDate, fakeDate) {
  let nid = 0;
  const objs = [];
  const mk = (t, m) => { const o = Object.assign({ id: ++nid, t, visible: true }, m); objs.push(o); return o; };
  const api = {
    create_img: (l, n, x, y) => mk('img', { name: n, x, y, w: 42, h: 42 }),
    create_label: (l, x, y, w, h) => mk('label', { x, y, w, h, text: '' }),
    addEvent: (o, e, cb) => { o.cb = cb; o.ev = e; return 1; },
    set_label_text: (o, t) => { o.text = t; return 0; },
    set_label_font: (o, f) => { o.font = f; return 0; },
    set_label_color: (o, c) => { o.color = c; return 0; },
    set_label_content_align: (o, a) => { o.align = a; return 0; },
    set_obj_hidden: (o) => { o.visible = false; return 0; },
    set_obj_display: (o) => { o.visible = true; return 0; },
    set_img_src: (o, n) => { o.name = n; return 0; },
    exit_game: () => { api.exited = true; return 0; }
  };
  if (noDate) api.Date = undefined;
  else if (fakeDate) api.Date = fakeDate;
  vm.createContext(api);
  const err = [];
  try { new vm.Script(appSrc).runInContext(api); } catch (e) { err.push(String(e && e.stack || e)); }
  return { api, objs, err };
}

const R = runApp(false);
const total = R.objs.length;
const labels = R.objs.filter((o) => o.t === 'label');
const evObjs = R.objs.filter((o) => o.cb);
const badEv = evObjs.filter((o) => !(Array.isArray(o.ev) && o.ev.length === 1 && o.ev[0] === 7));
const imgW = (o) => (o.name === 'reset.bin' ? { w: 102, h: 60 } : o.name === 'return.bin' ? { w: 51, h: 68 } : o.name === 'up.bin' || o.name === 'down.bin' ? { w: 44, h: 44 } : o.name === 'bg.bin' ? { w: 192, h: 490 } : { w: 42, h: 42 });
const oob = R.objs.filter((o) => {
  if (o.name === 'bg.bin') return false;
  const s = o.t === 'img' ? imgW(o) : o;
  return o.x < 2 || o.y < 2 || o.x + s.w > 190 || o.y + s.h > 488;
});

const tap = (x, y) => {
  const o = evObjs.find((o) => x >= o.x && x < o.x + imgW(o).w && y >= o.y && y < o.y + imgW(o).h);
  if (!o) throw new Error('no tap target at ' + x + ',' + y);
  o.cb();
  return o;
};
const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-6 : e);

let flowErr = '';
const flow = [];
try {
  /* 1. five orb taps == 5 * cpc */
  R.api.paint();
  const c0 = R.api.cpc();
  const s0 = R.api.sc;
  for (let i = 0; i < 5; i++) tap(75, 190);
  flow.push(['5 orb taps', near(R.api.sc - s0, 5 * c0), 'score ' + (s0) + ' -> ' + R.api.sc.toFixed(3) + ' (cpc ' + c0 + ')']);

  /* 2. buy upgrade 0 */
  R.api.sc = 100; R.api.paint();
  tap(150, 270);
  flow.push(['buy SPRING (15)', R.api.lv[0] === 1 && near(R.api.sc, 85), 'score 100 -> ' + R.api.sc + ', lv0=' + R.api.lv[0] + ', cpc=' + R.api.cpc()]);

  /* 3. page down x5 wraps to 1 */
  for (let i = 0; i < 5; i++) tap(150, 28);
  flow.push(['page down x5 wraps', R.api.pg === 0, 'page ' + (R.api.pg + 1) + '/5']);

  /* 4. prestige at 1e6 */
  R.api.sc = 1e6; R.api.paint();
  tap(150, 460);
  const afterPc = R.api.cpc();
  flow.push(['prestige at 1e6', R.api.pc === 1 && near(R.api.sc, 0, 1e-6) && R.api.lv.every((v) => v === 0) && near(afterPc, 1.25),
    'pc=' + R.api.pc + ' score=' + R.api.sc + ' lvSum=' + R.api.lv.reduce((a, b) => a + b, 0) + ' cpc=' + afterPc]);

  /* 5. prestige does nothing below 1e6 */
  R.api.sc = 10; R.api.paint();
  tap(150, 460);
  flow.push(['prestige blocked <1e6', R.api.pc === 1 && near(R.api.sc, 10, 1e-6), 'pc=' + R.api.pc + ' score=' + R.api.sc]);

  /* 6. tap after prestige pays the multiplier */
  const s1 = R.api.sc;
  tap(75, 190);
  flow.push(['tap pays x1.25', near(R.api.sc - s1, 1.25), 'delta ' + (R.api.sc - s1).toFixed(3)]);

  /* 7. every page label is set in place (no 20 labels) */
  flow.push(['labels <= 12 / objects < 40', labels.length <= 12 && total < 40, total + ' objects, ' + labels.length + ' labels, ' + evObjs.length + ' events']);

  /* 8. exit */
  tap(20, 40);
  flow.push(['return.bin -> exit_game', R.api.exited === true, 'exit_game called: ' + R.api.exited]);
} catch (e) { flowErr = String(e && e.message || e); }

/* no-Date run: must still work, passive income simply 0 */
let ndErr = '', ndOk = false;
try {
  const R2 = runApp(true);
  if (R2.err.length) throw new Error(R2.err[0]);
  const s = R2.api.sc;
  const o = R2.objs.filter((x) => x.cb).find((x) => x.x === 54 && x.y === 177);
  o.cb(); o.cb();
  ndOk = near(R2.api.sc - s, 2) && R2.api.cps() === 0 && R2.api.nowms() === 0;
  if (!ndOk) ndErr = 'score delta ' + (R2.api.sc - s) + ' cps ' + R2.api.cps();
} catch (e) { ndErr = String(e && e.message || e); }

/* controllable clock: lazy CPS must be exactly cps * elapsed */
let clk = 1e12, lazyOk = false, lazyMsg = '';
try {
  const R3 = runApp(false, { now: () => clk });
  if (R3.err.length) throw new Error(R3.err[0]);
  R3.api.lv[10] = 1;                 /* COIL: +1 cps */
  R3.api.sc = 0;
  R3.api.paint();
  clk += 10000;                      /* 10 s pass */
  const orb = R3.objs.filter((x) => x.cb).find((x) => x.x === 54 && x.y === 177);
  orb.cb();                          /* sync +10, tap +1 */
  lazyOk = near(R3.api.sc, 11);
  lazyMsg = 'cps 1 for 10 s + 1 tap -> ' + R3.api.sc.toFixed(3) + ' (want 11)';

  /* unaffordable buy must not change score or level */
  R3.api.sc = 0; R3.api.paint();
  const gear = R3.objs.filter((x) => x.cb).find((x) => x.x === 144 && x.y === 398);
  gear.cb();
  lazyOk = lazyOk && R3.api.lv[3] === 0 && near(R3.api.sc, 0);
  lazyMsg += ', GEAR(5000) refused at 0';
} catch (e) { lazyMsg = String(e && e.message || e); }

const simOk = R.err.length === 0 && total < 40 && badEv.length === 0 && oob.length === 0 && !flowErr && flow.every((f) => f[1]);
chk('f1 stub run, no throw', R.err.length === 0, R.err.length ? R.err[0].split('\n')[0] : 'main() completed');
chk('f2 object count < 40', total < 40, total + ' objects created');
chk('f3 events all [7]', badEv.length === 0, evObjs.length + ' events, ' + badEv.length + ' bad');
chk('f4 fonts == 4163', labels.every((o) => o.font === 4163), labels.length + ' labels, all font 4163');
chk('f5 labels ascii/short', labels.every((o) => /^[\x20-\x7e]{0,15}$/.test(o.text)), 'max len ' + Math.max(...labels.map((o) => o.text.length)));
chk('f6 layout inside 2px margin', oob.length === 0, oob.length + ' objects out of bounds');
const rectOf = (o) => { const s = o.t === 'img' ? imgW(o) : o; return { x: o.x, y: o.y, w: s.w, h: s.h }; };
const ovl = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
let zc = 0, lc = 0;
for (let i = 0; i < evObjs.length; i++) for (let j = i + 1; j < evObjs.length; j++) if (ovl(rectOf(evObjs[i]), rectOf(evObjs[j])) > 0) zc++;
for (const l of labels) for (const e of evObjs) if (ovl(rectOf(l), rectOf(e)) > 0) lc++;
chk('f10 no overlapping hit boxes', zc === 0 && lc === 0, zc + ' zone/zone, ' + lc + ' label/zone overlaps');
chk('f7 no-Date fallback', ndOk, ndErr || '2 taps = +2 score, cps 0');
chk('f9 lazy CPS + refused buy', lazyOk, lazyMsg);
for (const [n, ok, d] of flow) chk('f8 ' + n, ok, d);
if (flowErr) chk('f8 flow', false, flowErr);

/* ======================================================================== */
/* previews                                                                 */
/* ======================================================================== */
const FONT = {
  A: [2, 5, 7, 5, 5], B: [6, 5, 6, 5, 6], C: [3, 4, 4, 4, 3], D: [6, 5, 5, 5, 6], E: [7, 4, 6, 4, 7],
  F: [7, 4, 6, 4, 4], G: [3, 4, 5, 5, 3], H: [5, 5, 7, 5, 5], I: [7, 2, 2, 2, 7], J: [1, 1, 1, 5, 2],
  K: [5, 5, 6, 5, 5], L: [4, 4, 4, 4, 7], M: [5, 7, 7, 5, 5], N: [6, 5, 5, 5, 5], O: [2, 5, 5, 5, 2],
  P: [6, 5, 6, 4, 4], Q: [2, 5, 5, 6, 3], R: [6, 5, 6, 5, 5], S: [3, 4, 2, 1, 6], T: [7, 2, 2, 2, 2],
  U: [5, 5, 5, 5, 7], V: [5, 5, 5, 5, 2], W: [5, 5, 7, 7, 5], X: [5, 5, 2, 5, 5], Y: [5, 5, 2, 2, 2],
  Z: [7, 1, 2, 4, 7], "0": [7, 5, 5, 5, 7], "1": [2, 6, 2, 2, 7], "2": [6, 1, 2, 4, 7], "3": [6, 1, 2, 1, 6],
  "4": [5, 5, 7, 1, 1], "5": [7, 4, 6, 1, 6], "6": [3, 4, 7, 5, 7], "7": [7, 1, 2, 2, 2], "8": [7, 5, 7, 5, 7],
  "9": [7, 5, 7, 1, 6], "+": [0, 2, 7, 2, 0], "-": [0, 0, 7, 0, 0], ":": [0, 2, 0, 2, 0], ".": [0, 0, 0, 0, 2],
  " ": [0, 0, 0, 0, 0], "/": [1, 1, 2, 4, 4]
};
function drawText(dst, s, x, y, w, h, color) {
  const adv = 10, gh = 15;
  const total = s.length * adv - (adv - 6);
  let cx = x + Math.max(0, ((w - total) / 2) | 0), cy = y + (((h - gh) / 2) | 0);
  const r = (color >> 16) & 255, g = (color >> 8) & 255, b = color & 255;
  for (const ch of s) {
    const key = ch === 'x' ? 'X' : ch;
    const gl = FONT[key] || FONT[' '];
    for (let ry = 0; ry < 5; ry++) for (let rx = 0; rx < 3; rx++) {
      if (!(gl[ry] & (4 >> rx))) continue;
      for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 2; dx++) {
        const X = cx + rx * 2 + dx, Y = cy + ry * 3 + dy;
        if (X < x || X >= x + w || X < 0 || X >= 192 || Y < 0 || Y >= 490) continue;
        const i = (Y * 192 + X) * 4; dst[i] = r; dst[i + 1] = g; dst[i + 2] = b;
      }
    }
    cx += adv;
  }
}
function fromBGRA(buf, w, h) {
  const n = w * h, a = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    a[i * 4] = buf[i * 4 + 2]; a[i * 4 + 1] = buf[i * 4 + 1];
    a[i * 4 + 2] = buf[i * 4]; a[i * 4 + 3] = buf[i * 4 + 3];
  }
  return { w, h, px: a };
}
function makeImages() {
  const imgs = {};
  imgs['bg.bin'] = { w: 192, h: 490, px: (() => {
    const n = 192 * 490, a = Buffer.alloc(n * 4);
    for (let i = 0; i < n; i++) {
      const v = bgBuf[i * 2] | (bgBuf[i * 2 + 1] << 8);
      a[i * 4] = ((v >> 11) & 31) * 255 / 31 | 0;
      a[i * 4 + 1] = ((v >> 5) & 63) * 255 / 63 | 0;
      a[i * 4 + 2] = (v & 31) * 255 / 31 | 0;
      a[i * 4 + 3] = 255;
    }
    return a;
  })() };
  imgs['reset.bin'] = fromBGRA(orbBuf, 102, 60);
  imgs['return.bin'] = fromBGRA(exBuf, 51, 68);
  for (const [n, w, h] of [['up.bin', 44, 44], ['down.bin', 44, 44]]) {
    const o = parseInt(man.resources.find((r) => r.name === n).dataOffset, 16);
    imgs[n] = fromBGRA(src.subarray(o, o + w * h * 4), w, h);
  }
  /* R_67 as measured on the device: white, alpha 51, 42x42 */
  imgs['R_67.bin'] = { w: 42, h: 42, px: (() => {
    const n = 42 * 42, a = Buffer.alloc(n * 4);
    for (let i = 0; i < n; i++) { a[i * 4] = 255; a[i * 4 + 1] = 255; a[i * 4 + 2] = 255; a[i * 4 + 3] = 51; }
    return a;
  })() };
  return imgs;
}
const IMGS = makeImages();
function blit(dst, src, ox, oy) {
  for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
    const X = ox + x, Y = oy + y;
    if (X < 0 || Y < 0 || X >= 192 || Y >= 490) continue;
    const s = (y * src.w + x) * 4, d = (Y * 192 + X) * 4, a = src.px[s + 3] / 255;
    dst[d] = Math.round(src.px[s] * a + dst[d] * (1 - a));
    dst[d + 1] = Math.round(src.px[s + 1] * a + dst[d + 1] * (1 - a));
    dst[d + 2] = Math.round(src.px[s + 2] * a + dst[d + 2] * (1 - a));
  }
}
function renderScreen(file, objs) {
  const S = 2, buf = Buffer.alloc(192 * 490 * 4);
  blit(buf, IMGS['bg.bin'], 0, 0);
  for (const o of objs) if (o.t === 'img' && o.visible && IMGS[o.name]) blit(buf, IMGS[o.name], o.x, o.y);
  for (const o of objs) if (o.t === 'label' && o.visible) drawText(buf, o.text, o.x, o.y, o.w, o.h, o.color == null ? 0xAAAAAA : o.color);
  const big = Buffer.alloc(192 * S * 490 * S * 4);
  for (let y = 0; y < 490 * S; y++) for (let x = 0; x < 192 * S; x++) {
    const s = (((y / S) | 0) * 192 + ((x / S) | 0)) * 4, d = (y * 192 * S + x) * 4;
    big[d] = buf[s]; big[d + 1] = buf[s + 1]; big[d + 2] = buf[s + 2]; big[d + 3] = 255;
  }
  pngRGBA(file, 192 * S, 490 * S, big);
}

pngCv(path.join(PREV, 'bg.png'), bgCv, null, 2);
pngCv(path.join(PREV, 'orb.png'), orbCv, [0.05, 0.07, 0.09], 3);

/* demo state so the screenshot shows a lived-in shop */
const P = runApp(false);
P.api.sc = 1234.5;
P.api.lv[0] = 3; P.api.lv[1] = 1; P.api.lv[10] = 2; P.api.lv[11] = 1;
P.api.paint();
renderScreen(path.join(PREV, 'screen-1.png'), P.objs.map((o) => Object.assign({}, o)));
for (let i = 0; i < 4; i++) { const d = P.objs.filter((o) => o.cb).find((o) => o.x === 136 && o.y === 6); d.cb(); }
renderScreen(path.join(PREV, 'screen-5.png'), P.objs.map((o) => Object.assign({}, o)));
console.log('\npreviews -> ' + PREV + '\\{bg,orb,screen-1,screen-5}.png');

/* ======================================================================== */
/* summary                                                                  */
/* ======================================================================== */
const bad = results.filter((r) => !r.ok);
console.log('\n' + '='.repeat(70));
console.log('app.js        ' + appSrc.length + ' / ' + js.slotBytes + ' bytes');
console.log('container     ' + out.length + ' bytes, magic 0x' + out.readUInt32LE(0).toString(16).toUpperCase());
console.log('objects       ' + total + ' (incl. bg), ' + labels.length + ' labels, ' + evObjs.length + ' events');
console.log('checks        ' + (results.length - bad.length) + '/' + results.length + ' passed');
if (bad.length) { console.log('FAILED: ' + bad.map((b) => b.name).join(', ')); process.exit(1); }
console.log('PASS');
