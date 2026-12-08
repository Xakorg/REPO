#!/usr/bin/env node
/*
 * remix/salah/build.js -- builds the SALAH prayer-times app for the
 * Xiaomi Smart Band 8 by patching mb8_cal_1.1.0.bin in place.
 *
 *   node remix\salah\build.js
 *
 * Steps
 *   1. rasterise bg.bin (192x490 RGB565), left.bin / right.bin (44x44 BGRA)
 *      and return.bin (51x68 BGRA) into remix\salah\art\, plus PNG previews
 *   2. copy app.js into art\app.js (the name repack.js looks for)
 *   3. run tools\repack.js -> out\salah.bin
 *   4. verify: size, magic, JS trailer, preview table, byte-diff containment,
 *      stub-API simulation and the solar accuracy table
 *
 * Nothing outside remix\salah\ and out\salah.bin is written.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const cp = require('child_process');
const { makeExit, makeExitCv } = require(path.join(__dirname, '..', '..', 'tools', 'make-exit.js'));

const HERE = __dirname;
const ROOT = path.resolve(HERE, '..', '..');
const ART = path.join(HERE, 'art');
const PREV = path.join(HERE, 'preview');
const SRC = process.argv[2] || 'C:\\Users\\ridwa\\Downloads\\mb8_cal_1.1.0 (1).bin';
const OUT = path.join(HERE, 'out', 'salah_dublin.bin');
const MAN = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources.json'), 'utf8'));
const RES = {};
for (const r of MAN.resources) RES[r.name] = r;

/* ====================================================================== */
/*  tiny float RGBA canvas (straight alpha, 0..1) -- same approach as     */
/*  tools/build-art.js                                                    */
/* ====================================================================== */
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
function fill(cv, x0, y0, x1, y1, cov, col) {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(cv.h, Math.ceil(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(cv.w, Math.ceil(x1)); x++) {
      const c = cov(x + 0.5, y + 0.5);
      if (c > 0.004) cv.px(x, y, col[0], col[1], col[2], c * (col[3] == null ? 1 : col[3]));
    }
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const aa = (d) => clamp01(0.5 - d);
function seg(cv, x0, y0, x1, y1, wd, col) {
  const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1;
  fill(cv, Math.min(x0, x1) - wd, Math.min(y0, y1) - wd,
    Math.max(x0, x1) + wd, Math.max(y0, y1) + wd, (px, py) => {
      const t = clamp01(((px - x0) * dx + (py - y0) * dy) / L2);
      return aa(Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy)) - wd / 2);
    }, col);
}
function vgrad(cv, y0, y1, c0, c1) {
  for (let y = y0; y < Math.min(cv.h, y1); y++) {
    const t = (y - y0) / Math.max(1, y1 - y0 - 1);
    for (let x = 0; x < cv.w; x++)
      cv.px(x, y, c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t, 1);
  }
}
const hex = (v) => [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
const rgba = (v, a) => [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, a];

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
/* from565 / fromBGRA back to a preview canvas */
function cvFrom565(buf, w, h) {
  const cv = new Cv(w, h);
  for (let i = 0; i < w * h; i++) {
    const v = buf[i * 2] | (buf[i * 2 + 1] << 8);
    cv.d[i * 4] = ((v >> 11) & 31) / 31;
    cv.d[i * 4 + 1] = ((v >> 5) & 63) / 63;
    cv.d[i * 4 + 2] = (v & 31) / 31;
    cv.d[i * 4 + 3] = 1;
  }
  return cv;
}
function cvFromBGRA(buf, w, h) {
  const cv = new Cv(w, h);
  for (let i = 0; i < w * h; i++) {
    cv.d[i * 4] = buf[i * 4 + 2] / 255;
    cv.d[i * 4 + 1] = buf[i * 4 + 1] / 255;
    cv.d[i * 4 + 2] = buf[i * 4] / 255;
    cv.d[i * 4 + 3] = buf[i * 4 + 3] / 255;
  }
  return cv;
}

/* ====================================================================== */
/*  minimal PNG writer                                                    */
/* ====================================================================== */
const crcT = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = (c >>> 8) ^ crcT[(c ^ b[i]) & 255]; return (c ^ -1) >>> 0; };
function chunk(t, d) { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const tt = Buffer.from(t, 'latin1'); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([tt, d]))); return Buffer.concat([l, tt, d, c]); }
function writePNG(file, w, h, rgbaBuf) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgbaBuf.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    (() => { const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6; return chunk('IHDR', ih); })(),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]));
}
function pngFromCv(file, cv, over) {
  const w = cv.w, h = cv.h, raw = Buffer.alloc(w * h * 4), bg = over || [0.016, 0.07, 0.055];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, a = cv.d[i + 3];
      raw[i] = Math.round((cv.d[i] * a + bg[0] * (1 - a)) * 255);
      raw[i + 1] = Math.round((cv.d[i + 1] * a + bg[1] * (1 - a)) * 255);
      raw[i + 2] = Math.round((cv.d[i + 2] * a + bg[2] * (1 - a)) * 255);
      raw[i + 3] = 255;
    }
  }
  writePNG(file, w, h, raw);
}
function upscale2(rgbaBuf, w, h, s) {
  const out = Buffer.alloc(w * s * h * s * 4);
  for (let y = 0; y < h * s; y++) for (let x = 0; x < w * s; x++) {
    const src = (((y / s) | 0) * w + ((x / s) | 0)) * 4, dst = (y * w * s + x) * 4;
    out[dst] = rgbaBuf[src]; out[dst + 1] = rgbaBuf[src + 1];
    out[dst + 2] = rgbaBuf[src + 2]; out[dst + 3] = 255;
  }
  return out;
}

/* ====================================================================== */
/*  art                                                                   */
/* ====================================================================== */
const C_GOLD = 0xF2C14E, C_BG0 = 0x04120E, C_BG1 = 0x0A2018;

/* a mihrab: pointed-ish round arch, drawn as a stroke of width wd */
function arch(cv, cx, springY, r, bottom, wd, col) {
  fill(cv, cx - r - 2, springY - r - 2, cx + r + 2, bottom + 2, (px, py) => {
    const d = py <= springY
      ? Math.abs(Math.hypot(px - cx, py - springY) - r)
      : Math.abs(Math.abs(px - cx) - r);
    return aa(d - wd / 2);
  }, col);
}

function artBG(w, h) {
  const cv = new Cv(w, h);
  vgrad(cv, 0, h, hex(C_BG0), hex(C_BG1));
  /* faint emerald glow behind the hero */
  for (let y = 70; y < 220; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot((x - 96) / 96, (y - 150) / 82);
      if (d < 1) cv.px(x, y, 0.35, 0.72, 0.55, 0.035 * (1 - d) * (1 - d));
    }
  }
  /* mihrab motif, very low contrast */
  arch(cv, 96, 160, 56, 216, 1.6, rgba(C_GOLD, 0.13));
  arch(cv, 96, 160, 46, 210, 1.1, rgba(C_GOLD, 0.085));
  /* gold hairline under the header */
  for (let x = 0; x < w; x++) {
    const a = 0.62 * Math.sin(Math.PI * (x + 0.5) / w);
    cv.px(x, 78, ...hex(C_GOLD), a);
    cv.px(x, 79, ...hex(C_GOLD), a * 0.28);
  }
  /* five thin row separators for the prayer list */
  for (let i = 0; i < 5; i++) {
    const y = 222 + i * 38;
    for (let x = 10; x < w - 10; x++) {
      const t = (x - 10) / (w - 21);
      const a = 0.20 * Math.sin(Math.PI * t);
      cv.px(x, y, ...hex(C_GOLD), a);
      cv.px(x, y + 1, ...hex(C_GOLD), a * 0.22);
    }
  }
  return cv;
}

function artChev(dir) {
  const cv = new Cv(44, 44);
  /* faint ring so the arrow reads as a button */
  for (let y = 0; y < 44; y++) for (let x = 0; x < 44; x++) {
    const d = Math.abs(Math.hypot(x + 0.5 - 22, y + 0.5 - 22) - 19.5);
    if (d < 1.6) cv.px(x, y, ...hex(C_GOLD), aa(d - 0.75) * 0.15);
  }
  const tip = 42 - 25.5;                 /* 16.5 */
  const arm = 28;
  const x0 = dir < 0 ? arm : 44 - arm, x1 = dir < 0 ? tip : 44 - tip;
  seg(cv, x0, 11.5, x1, 22, 4.6, rgba(C_GOLD, 0.97));
  seg(cv, x1, 22, x0, 32.5, 4.6, rgba(C_GOLD, 0.97));
  return cv;
}

/* ====================================================================== */
/*  app source                                                            */
/* ====================================================================== */
function loadApp() {
  const p = path.join(HERE, 'app.js');
  const src = fs.readFileSync(p, 'latin1');
  return { path: p, src };
}

/* ====================================================================== */
/*  stub API (same shape as tools/mock.js)                                */
/* ====================================================================== */
function makeApi(clockMs, withDate, withTimer) {
  let nid = 0;
  const objs = [];
  const api = {
    create_img: (l, n, x, y) => { const o = { id: ++nid, t: 'img', name: n, x, y, visible: true }; objs.push(o); return o; },
    create_label: (l, x, y, w, h) => { const o = { id: ++nid, t: 'label', x, y, w, h, text: '', visible: true }; objs.push(o); return o; },
    addEvent: (o, e, cb) => { o.ev = e; o.cb = cb; return 1; },
    set_label_text: (o, t) => { o.text = t; return 0; },
    set_label_font: (o, f) => { o.font = f; return 0; },
    set_label_color: (o, c) => { o.color = c; return 0; },
    set_label_content_align: (o, a) => { o.align = a; return 0; },
    set_obj_hidden: (o) => { o.visible = false; return 0; },
    set_obj_display: (o) => { o.visible = true; return 0; },
    set_img_src: (o, n) => { o.name = n; return 0; },
    exit_game: () => { api.exited = (api.exited || 0) + 1; return 0; }
  };
  const ctx = vm.createContext(api);
  api.__objs = objs;
  api.__clock = clockMs;
  if (withDate) {
    const D = function () { this._t = api.__clock; };
    const P = D.prototype;
    const d = (t) => new Date(t);
    P.getFullYear = function () { return d(this._t).getUTCFullYear(); };
    P.getMonth = function () { return d(this._t).getUTCMonth(); };
    P.getDate = function () { return d(this._t).getUTCDate(); };
    P.getHours = function () { return d(this._t).getUTCHours(); };
    P.getMinutes = function () { return d(this._t).getUTCMinutes(); };
    P.getSeconds = function () { return d(this._t).getUTCSeconds(); };
    P.getTime = function () { return this._t; };
    D.now = function () { return api.__clock; };
    ctx.Date = D; api.Date = D;
  } else {
    ctx.Date = undefined; api.Date = undefined;
  }
  if (withTimer) {
    ctx.setInterval = api.setInterval = (fn) => { api.tick = fn; return 1; };
  } else {
    ctx.setInterval = undefined; api.setInterval = undefined;
  }
  api.ctx = ctx;
  api.clock = (ms) => { api.__clock = ms; };
  return api;
}
function runApp(api, src) {
  try {
    new vm.Script(src, { filename: 'app.js' }).runInContext(api.ctx);
    api.threw = null;
  } catch (e) {
    api.threw = e;
  }
  return api;
}

/* ====================================================================== */
/*  checks                                                                */
/* ====================================================================== */
let passCount = 0, failCount = 0;
const fails = [];
function check(name, ok, detail) {
  if (ok) { passCount++; console.log('  PASS  ' + name + (detail ? '   ' + detail : '')); }
  else { failCount++; fails.push(name); console.log('  FAIL  ' + name + (detail ? '   ' + detail : '')); }
  return ok;
}

/* reference times: Aladhan API v1, MWL (method=3, Fajr 18 / Isha 17),
   school=0 (Shafi'i), latitudeAdjustmentMethod=ANGLE_BASED, tz Europe/Dublin.
   https://api.aladhan.com/v1/timings/<DD-MM-YYYY>?latitude=53.3498&longitude=-6.2603&method=3&school=0&latitudeAdjustmentMethod=3 */
const REF = [
  [2026, 1, 15, ['06:26', '12:34', '14:17', '16:37', '18:36']],
  [2026, 3, 29, ['05:03', '13:30', '16:57', '19:55', '21:50']],
  [2026, 4, 15, ['04:08', '13:25', '17:13', '20:26', '22:34']],
  [2026, 6, 21, ['02:51', '13:27', '17:54', '21:57', '23:56']],
  [2026, 7, 15, ['03:01', '13:31', '17:53', '21:46', '23:53']],
  [2026, 10, 15, ['05:56', '13:11', '15:54', '18:29', '20:18']],
  [2026, 10, 25, ['05:13', '12:09', '14:37', '17:07', '18:57']],
  [2026, 12, 5, ['06:14', '12:16', '13:52', '16:08', '18:10']]
];
const toMin = (s) => +s.slice(0, 2) * 60 + +s.slice(3);
const p2 = (n) => (n < 10 ? '0' : '') + n;

/* ====================================================================== */
/*  main                                                                  */
/* ====================================================================== */
function main() {
  fs.mkdirSync(ART, { recursive: true });
  fs.mkdirSync(PREV, { recursive: true });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });

  console.log('=== 1. art =================================================');
  const bg = artBG(192, 490);
  const lf = artChev(-1);
  const rt = artChev(1);
  const ex = makeExit();
  const payloads = [
    ['bg.bin', to565(bg), 188160, '192x490 RGB565'],
    ['left.bin', toBGRA(lf), 7744, '44x44 BGRA'],
    ['right.bin', toBGRA(rt), 7744, '44x44 BGRA'],
    ['return.bin', ex, 13872, '51x68 BGRA']
  ];
  for (const [name, buf, want, note] of payloads) {
    if (buf.length !== want) throw new Error(name + ' generated ' + buf.length + ' bytes, need ' + want);
    fs.writeFileSync(path.join(ART, name), buf);
    console.log('  ' + name.padEnd(10) + String(buf.length).padStart(7) + ' B  ' + note);
  }
  pngFromCv(path.join(PREV, 'art-bg.png'), bg);
  pngFromCv(path.join(PREV, 'art-left.png'), upCv(lf, 8));
  pngFromCv(path.join(PREV, 'art-right.png'), upCv(rt, 8));
  pngFromCv(path.join(PREV, 'art-return.png'), upCv(makeExitCv(), 4), [0.04, 0.10, 0.08]);

  /* app.js -> art/app.js */
  const app = loadApp();
  fs.writeFileSync(path.join(ART, 'app.js'), app.src, 'latin1');
  console.log('  app.js     ' + String(app.src.length).padStart(7) + ' B  (slot 10087)');

  /* ================= 2. repack ======================================= */
  console.log('\n=== 2. repack ==============================================');
  if (!fs.existsSync(SRC)) throw new Error('source bundle not found: ' + SRC);
  const repack = path.join(ROOT, 'tools', 'repack.js');
  const out = cp.execFileSync(process.execPath, [repack, SRC, ART, OUT], { encoding: 'latin1' });
  process.stdout.write(out.replace(/^/gm, '  '));

  const A = fs.readFileSync(SRC), B = fs.readFileSync(OUT);

  /* ================= 3. verification ================================= */
  console.log('\n=== 3. verification ========================================');

  /* (a) node --check, ascii, size */
  let syntaxOk = true, syntaxMsg = 'node --check clean';
  try { cp.execFileSync(process.execPath, ['--check', app.path], { stdio: 'pipe' }); }
  catch (e) { syntaxOk = false; syntaxMsg = String(e.stderr || e.message).split('\n')[0]; }
  check('a1 node --check app.js', syntaxOk, syntaxMsg);
  const asciiBad = [...app.src].filter((c) => c.charCodeAt(0) > 126 || c.charCodeAt(0) < 9).length;
  check('a2 app.js pure ASCII', asciiBad === 0, asciiBad + ' non-ASCII bytes');
  check('a3 app.js <= 10087 B', app.src.length <= 10087, app.src.length + ' B');

  /* (b) size + magic */
  check('b1 size === 638121', B.length === 638121, B.length + ' B');
  check('b2 magic 0x1234A55A', B.readUInt32LE(0) === 0x1234A55A,
    '0x' + B.readUInt32LE(0).toString(16).toUpperCase());

  /* (c) JS trailer */
  const tr = parseInt(RES['2048.js'].trailerOffset, 16);
  check('c  trailer 0x2F6BD..0x2F6C0 intact', B.subarray(tr, tr + 3).equals(A.subarray(tr, tr + 3)),
    '[' + [...B.subarray(tr, tr + 3)].map((v) => v.toString(16)).join(' ') + ']');

  /* (d) preview table */
  const tbl = 0x8C04C;
  check('d  0x8C04C..EOF intact', B.subarray(tbl).equals(A.subarray(tbl)),
    (B.length - tbl) + ' bytes compared');

  /* (e) every changed byte inside a patched range */
  const jsStart = parseInt(RES['2048.js'].nameOffset, 16) + '2048.js'.length;
  const ranges = [['JS slot', jsStart, jsStart + RES['2048.js'].slotBytes]];
  for (const n of ['bg.bin', 'left.bin', 'right.bin', 'return.bin']) {
    const o = parseInt(RES[n].dataOffset, 16);
    ranges.push([n, o, o + RES[n].pixelBytes]);
  }
  const per = ranges.map(() => 0);
  let stray = 0;
  for (let i = 0; i < B.length; i++) {
    if (B[i] === A[i]) continue;
    let hit = -1;
    for (let k = 0; k < ranges.length; k++) if (i >= ranges[k][1] && i < ranges[k][2]) hit = k;
    if (hit < 0) stray++; else per[hit]++;
  }
  check('e  all changed bytes inside patched ranges', stray === 0,
    ranges.map((r, i) => r[0] + '=' + per[i]).join(' ') + ' stray=' + stray);
  check('e2 image headers identical',
    ['down.bin', 'Info.bin', 'n_1024.bin', 'over.bin', 'reset.bin', 'return.bin', 'R_67.bin', 'up.bin', 'win.bin']
      .every((n) => {
        const o = parseInt(RES[n].dataOffset, 16) - 12;
        return B.subarray(o, o + 12).equals(A.subarray(o, o + 12));
      }), '12 B header of every untouched image');
  check('e3 app name @0x68 untouched', B.subarray(0x68, 0x88).equals(A.subarray(0x68, 0x88)),
    '"' + A.subarray(0x68, 0x68 + A.subarray(0x68, 0x88).indexOf(0)).toString('latin1') + '"');

  /* (f) stub simulation ------------------------------------------------ */
  console.log('\n  -- f. stub API simulation --');
  const appSrc = fs.readFileSync(path.join(ART, 'app.js'), 'latin1');

  /* f1: no Date, no setInterval at all */
  const noDate = runApp(makeApi(0, false, false), appSrc);
  check('f1 no throw with Date/setInterval undefined', noDate.threw === null,
    noDate.threw ? String(noDate.threw) : 'ok');
  const objsA = noDate.__objs;
  check('f2 object count < 40', objsA.length < 40, objsA.length + ' objects');
  const evOk = objsA.every((o) => !o.ev || (o.ev.length === 1 && o.ev[0] === 7));
  const evKind = objsA.filter((o) => o.ev).every((o) => o.ev.length === 1 && o.ev[0] === 7);
  check('f3 every event is addEvent(obj,[7],cb)', evOk && evKind,
    objsA.filter((o) => o.ev).length + ' registrations');
  const fonts = objsA.filter((o) => o.t === 'label').map((o) => o.font);
  check('f4 every label uses font 4163', fonts.every((f) => f === 4163), fonts.length + ' labels');
  const la = objsA.filter((o) => o.t === 'label').map((o) => o.text);
  check('f5 static clock when Date is missing', la[2] === '12:00', 'clock = "' + la[2] + '"');
  check('f6 five times rendered without Date',
    [7, 9, 11, 13, 15].map((i) => la[i]).join(' ') === '06:14 12:16 13:52 16:08 18:10',
    [7, 9, 11, 13, 15].map((i) => la[i]).join(' '));

  /* f7: mocked Date 2026-12-05T12:00:00Z + a timer */
  const live = runApp(makeApi(Date.UTC(2026, 11, 5, 12, 0, 0), true, true), appSrc);
  const L = () => live.__objs.filter((o) => o.t === 'label');
  check('f7 no throw with Date + setInterval', live.threw === null,
    live.threw ? String(live.threw) : 'ok');
  check('f8 setInterval registered a 1 s tick', typeof live.tick === 'function', 'tick captured');
  const rows = () => [0, 1, 2, 3, 4].map((i) => L()[6 + 2 * i].text);
  const times = () => [0, 1, 2, 3, 4].map((i) => L()[7 + 2 * i].text);
  check('f9 clock reads 12:00', L()[2].text === '12:00', L()[2].text);
  check('f10 five prayer times on screen', times().join(' ') === '06:14 12:16 13:52 16:08 18:10', times().join(' '));
  check('f11 NEXT is the prayer after 12:00', L()[3].text === 'NEXT  DHUHR',
    '"' + L()[3].text + '" (Dhuhr 12:16)');
  const c0 = L()[4].text;
  check('f12 countdown positive', c0 === '-00:16:00', c0);
  live.clock(Date.UTC(2026, 11, 5, 12, 1, 0));
  live.tick();
  const c1 = L()[4].text;
  check('f13 countdown -60 s after +60 s wall clock', c1 === '-00:15:00' && L()[2].text === '12:01',
    c0 + ' -> ' + c1 + ', clock ' + L()[2].text);
  const before = times().join(' ');
  const rightObj = live.__objs.find((o) => o.name === 'right.bin');
  const leftObj = live.__objs.find((o) => o.name === 'left.bin');
  rightObj.cb();
  const after1 = times().join(' ');
  check('f14 right.bin steps the day forward',
    L()[5].text === 'TOMORROW' && L()[16].text === '06 DEC' && after1 !== before,
    before + '  ->  ' + after1 + '  (' + L()[5].text.toLowerCase() + ', ' + L()[16].text + ')');
  const nChanged = times().filter((v, i) => v !== before.split(' ')[i]).length;
  console.log('        note: ' + nChanged + '/5 minutes differ at +1 day; in early December the');
  console.log('        sun\'s declination moves ~0.1 deg/day so several minutes are genuinely equal.');
  for (let i = 0; i < 6; i++) rightObj.cb();
  const after7 = times().join(' ');
  check('f15 right.bin at +7 shifts all five times',
    after7.split(' ').every((v, i) => v !== before.split(' ')[i]),
    before + '  ->  ' + after7);
  check('f16 day label at +7 / countdown idle', L()[5].text === '+7 DAYS' && L()[4].text === '--:--:--',
    L()[5].text + ', ' + L()[4].text);
  for (let i = 0; i < 20; i++) rightObj.cb();
  check('f17 clamp at +7', L()[5].text === '+7 DAYS', L()[5].text);
  for (let i = 0; i < 30; i++) leftObj.cb();
  check('f18 clamp at -7', L()[5].text === '-7 DAYS', L()[5].text);
  for (let i = 0; i < 7; i++) rightObj.cb();
  check('f19 back to TODAY with the countdown', L()[5].text === 'TODAY' && L()[4].text === '-00:15:00',
    L()[5].text + ', ' + L()[3].text + ', ' + L()[4].text);
  const gold = L()[9].color, muted = L()[11].color;
  check('f20 highlight follows NEXT', gold === 0xF2C14E && muted === 0x8FA39A,
    'Dhuhr name 0x' + gold.toString(16).toUpperCase() + ', Asr name 0x' + muted.toString(16).toUpperCase());
  live.__objs.find((o) => o.name === 'return.bin').cb();
  check('f21 return.bin calls exit_game', live.exited === 1, live.exited + ' call');

  /* after Isha the countdown rolls into tomorrow's Fajr */
  const night = runApp(makeApi(Date.UTC(2026, 11, 5, 22, 0, 0), true, true), appSrc);
  const NL = () => night.__objs.filter((o) => o.t === 'label');
  check('f22 after Isha: NEXT FAJR, countdown rolls over',
    NL()[3].text === 'NEXT  FAJR' && NL()[4].text === '-08:15:00',
    NL()[3].text + ' / ' + NL()[4].text + ' (Isha 18:10 -> Fajr 06:15)');

  /* a Date that throws must be survivable */
  const badApi = makeApi(0, false, false);
  badApi.ctx.Date = function () { throw new Error('no clock'); };
  const bad = runApp(badApi, appSrc);
  check('f25 a Date that throws is caught', bad.threw === null &&
    bad.__objs.filter((o) => o.t === 'label')[2].text === '12:00',
    bad.threw ? String(bad.threw) : 'fell back to 12:00');

  /* every bitmap the app asks for must exist in the container */
  const used = [...new Set(live.__objs.filter((o) => o.t === 'img').map((o) => o.name))];
  check('f26 all image names exist in resources.json', used.every((n) => RES[n]),
    used.join(', ') + ' (' + used.length + ' images)');

  /* geometry audit */
  const geo = [];
  let off = 0, overlap = 0;
  for (const o of live.__objs) {
    let w, h;
    if (o.t === 'img') { const r = RES[o.name]; w = r.width; h = r.height; }
    else { w = o.w; h = o.h; }
    if (o.x < 0 || o.y < 0 || o.x + w > 192 || o.y + h > 490) { off++; geo.push(o.t + '@' + o.x + ',' + o.y + ' ' + w + 'x' + h); }
  }
  const vis = live.__objs.filter((o) => o.t === 'label' || (o.t === 'img' && o.name !== 'bg.bin'));
  for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
    const a = vis[i], b = vis[j];
    const aw = a.t === 'img' ? RES[a.name].width : a.w, ah = a.t === 'img' ? RES[a.name].height : a.h;
    const bw = b.t === 'img' ? RES[b.name].width : b.w, bh = b.t === 'img' ? RES[b.name].height : b.h;
    const ix = Math.min(a.x + aw, b.x + bw) - Math.max(a.x, b.x);
    const iy = Math.min(a.y + ah, b.y + bh) - Math.max(a.y, b.y);
    if (ix > 0 && iy > 0) { overlap++; geo.push((a.text || a.name) + ' x ' + (b.text || b.name)); }
  }
  check('f23 all objects on screen', off === 0, geo.length ? geo.join('; ') : '0 out of bounds');
  check('f24 no visible object overlap', overlap === 0, overlap ? geo.join('; ') : '0 overlaps');

  /* (g) accuracy table -------------------------------------------------- */
  console.log('\n=== 4. solar accuracy vs Aladhan (MWL 18/17, angle-based) ===');
  console.log('  date        tz  Fajr  Dhuhr  Asr  Maghrib  Isha   ref (Fajr Dhuhr Asr Maghrib Isha)   delta min');
  let worst = 0, worstAt = '';
  for (const [y, m, d, ref] of REF) {
    const t = live.calc(y, m, d);
    const got = t.map((v) => p2(Math.floor(v / 60)) + ':' + p2(v % 60));
    const del = got.map((g, i) => toMin(g) - toMin(ref[i]));
    for (let i = 0; i < 5; i++) {
      if (Math.abs(del[i]) > worst) { worst = Math.abs(del[i]); worstAt = y + '-' + p2(m) + '-' + p2(d) + ' ' + ['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'][i]; }
    }
    const tz = live.dst(y, m, d);
    console.log('  ' + y + '-' + p2(m) + '-' + p2(d) + '  UTC' + (tz ? '+1' : '+0') + '  ' +
      got.join('  ') + '    ' + ref.join(' ') + '    ' + del.map((v) => (v > 0 ? '+' : '') + v).join(','));
  }
  check('g  every prayer within +/-4 min of Aladhan', worst <= 4, 'worst |delta| = ' + worst + ' min (' + worstAt + ')');
  check('g2 DST rule: 2026-01-15 = UTC+0, 2026-07-15 = UTC+1',
    live.dst(2026, 1, 15) === 0 && live.dst(2026, 7, 15) === 1 &&
    live.dst(2026, 3, 28) === 0 && live.dst(2026, 3, 29) === 1 &&
    live.dst(2026, 10, 24) === 1 && live.dst(2026, 10, 25) === 0,
    'last Sun Mar = 29, last Sun Oct = 25');

  /* previews from the real app objects ------------------------------- */
  console.log('\n=== 5. previews ============================================');
  renderPreviews(appSrc);
  console.log('  ' + path.join(PREV, 'screen-today.png'));
  console.log('  ' + path.join(PREV, 'screen-tomorrow.png'));
  console.log('  ' + path.join(PREV, 'screens.png'));

  console.log('\n=== summary ================================================');
  console.log('  ' + passCount + ' passed, ' + failCount + ' failed');
  console.log('  output ' + OUT + '  ' + B.length + ' bytes');
  if (failCount) { console.log('  FAILED: ' + fails.join(', ')); process.exit(1); }
  console.log('  ALL CHECKS PASSED');
}

function upCv(cv, s) {
  const o = new Cv(cv.w * s, cv.h * s);
  for (let y = 0; y < o.h; y++) for (let x = 0; x < o.w; x++) {
    const si = (((y / s) | 0) * cv.w + ((x / s) | 0)) * 4, di = (y * o.w + x) * 4;
    o.d[di] = cv.d[si]; o.d[di + 1] = cv.d[si + 1]; o.d[di + 2] = cv.d[si + 2]; o.d[di + 3] = cv.d[si + 3];
  }
  return o;
}

/* ---------------- preview compositor ---------------------------------- */
const GL = {
  A: [2, 5, 7, 5, 5], B: [6, 5, 6, 5, 6], C: [3, 4, 4, 4, 3], D: [6, 5, 5, 5, 6], E: [7, 4, 6, 4, 7],
  F: [7, 4, 6, 4, 4], G: [3, 4, 5, 5, 3], H: [5, 5, 7, 5, 5], I: [7, 2, 2, 2, 7], J: [1, 1, 1, 5, 2],
  K: [5, 5, 6, 5, 5], L: [4, 4, 4, 4, 7], M: [5, 7, 7, 5, 5], N: [6, 5, 5, 5, 5], O: [2, 5, 5, 5, 2],
  P: [6, 5, 6, 4, 4], Q: [2, 5, 5, 6, 3], R: [6, 5, 6, 5, 5], S: [3, 4, 2, 1, 6], T: [7, 2, 2, 2, 2],
  U: [5, 5, 5, 5, 7], V: [5, 5, 5, 5, 2], W: [5, 5, 7, 7, 5], X: [5, 5, 2, 5, 5], Y: [5, 5, 2, 2, 2],
  Z: [7, 1, 2, 4, 7], '0': [7, 5, 5, 5, 7], '1': [2, 6, 2, 2, 7], '2': [6, 1, 2, 4, 7], '3': [6, 1, 2, 1, 6],
  '4': [5, 5, 7, 1, 1], '5': [7, 4, 6, 1, 6], '6': [3, 4, 7, 5, 7], '7': [7, 1, 2, 2, 2], '8': [7, 5, 7, 5, 7],
  '9': [7, 5, 7, 1, 6], '+': [0, 2, 7, 2, 0], '-': [0, 0, 7, 0, 0], ':': [0, 2, 0, 2, 0], '.': [0, 0, 0, 0, 2],
  ' ': [0, 0, 0, 0, 0], '>': [4, 2, 1, 2, 4], '/': [1, 1, 2, 4, 4]
};
function drawText(dst, s, x, y, w, h, color) {
  const g = 3, adv = 10, gh = 15;
  const total = s.length * adv - (adv - g * 2);
  let cx = x + Math.max(0, ((w - total) / 2) | 0), cy = y + (((h - gh) / 2) | 0);
  const r = (color >> 16) & 255, gg = (color >> 8) & 255, b = color & 255;
  for (const ch of s) {
    const gl = GL[ch] || GL[' '];
    for (let ry = 0; ry < 5; ry++) for (let rx = 0; rx < 3; rx++) {
      if (!(gl[ry] & (4 >> rx))) continue;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const X = cx + rx * 2 + dx, Y = cy + ry * 3 + dy;
        if (X < x || X >= x + w || X < 0 || X >= 192 || Y < 0 || Y >= 490) continue;
        const i = (Y * 192 + X) * 4; dst[i] = r; dst[i + 1] = gg; dst[i + 2] = b;
      }
    }
    cx += adv;
  }
}
function blit(dst, cv, ox, oy) {
  for (let y = 0; y < cv.h; y++) for (let x = 0; x < cv.w; x++) {
    const X = ox + x, Y = oy + y;
    if (X < 0 || Y < 0 || X >= 192 || Y >= 490) continue;
    const s = (y * cv.w + x) * 4, d = (Y * 192 + X) * 4, a = cv.d[s + 3];
    dst[d] = Math.round(cv.d[s] * a * 255 + dst[d] * (1 - a));
    dst[d + 1] = Math.round(cv.d[s + 1] * a * 255 + dst[d + 1] * (1 - a));
    dst[d + 2] = Math.round(cv.d[s + 2] * a * 255 + dst[d + 2] * (1 - a));
  }
}
function renderPreviews(appSrc) {
  const art = {};
  art['bg.bin'] = cvFrom565(fs.readFileSync(path.join(ART, 'bg.bin')), 192, 490);
  art['left.bin'] = cvFromBGRA(fs.readFileSync(path.join(ART, 'left.bin')), 44, 44);
  art['right.bin'] = cvFromBGRA(fs.readFileSync(path.join(ART, 'right.bin')), 44, 44);
  art['return.bin'] = cvFromBGRA(fs.readFileSync(path.join(ART, 'return.bin')), 51, 68);

  const api = runApp(makeApi(Date.UTC(2026, 11, 5, 12, 0, 0), true, true), appSrc);
  const frames = [];
  for (let k = 0; k < 2; k++) {
    if (k) api.__objs.find((o) => o.name === 'right.bin').cb();
    const buf = Buffer.alloc(192 * 490 * 4);
    blit(buf, art['bg.bin'], 0, 0);
    for (const o of api.__objs) if (o.t === 'img' && o.name !== 'bg.bin') blit(buf, art[o.name], o.x, o.y);
    for (const o of api.__objs) if (o.t === 'label') drawText(buf, o.text, o.x, o.y, o.w, o.h, o.color == null ? 0x8FA39A : o.color);
    frames.push(buf);
    const name = k ? 'screen-tomorrow.png' : 'screen-today.png';
    writePNG(path.join(PREV, name), 384, 980, upscale2(buf, 192, 490, 2));
  }
  /* contact sheet */
  const gap = 16, sw = 2 * 384 + gap * 3, sh = 980 + gap * 2;
  const sheet = Buffer.alloc(sw * sh * 4);
  for (let i = 0; i < sheet.length; i += 4) { sheet[i] = 8; sheet[i + 1] = 14; sheet[i + 2] = 12; sheet[i + 3] = 255; }
  frames.forEach((f, k) => {
    const big = upscale2(f, 192, 490, 2), ox = gap + k * (384 + gap);
    for (let y = 0; y < 980; y++) big.copy(sheet, ((gap + y) * sw + ox) * 4, y * 384 * 4, (y + 1) * 384 * 4);
  });
  writePNG(path.join(PREV, 'screens.png'), sw, sh, sheet);
}

main();
