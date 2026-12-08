#!/usr/bin/env node
/*
 * mock.js -- renders the three screens of remix/football_tracker.js to PNG,
 * without a band. Runs the real app code against a stub Vela API, then
 * composites the same art the repack uses.
 *
 *   node tools/mock.js [outDir]
 *
 * Text is drawn with an approximate 3x5 font: layout and colour are accurate,
 * glyph shapes are not the firmware's.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const ART = path.join(ROOT, 'remix', 'art');
const RAW = path.join(ROOT, 'raw');
const OUT = process.argv[2] || path.join(ROOT, 'remix', 'preview');
const W = 192, H = 490, S = 2;

const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources.json'), 'utf8'));
const dim = {};
for (const r of man.resources) if (r.width) dim[r.name] = r;

/* ---------------- run the app against a stub ---------------- */
let nid = 0;
const objs = [];
const mk = (t, m) => { const o = Object.assign({ id: ++nid, t, visible: true }, m); objs.push(o); return o; };
const api = {
  create_img: (l, n, x, y) => mk('img', { name: n, x, y }),
  create_label: (l, x, y, w, h) => mk('label', { x, y, w, h, text: '' }),
  addEvent: (o, e, cb) => { o.cb = cb; return 1; },
  set_label_text: (o, t) => { o.text = t; return 0; },
  set_label_font: () => 0,
  set_label_color: (o, c) => { o.color = c; },
  set_label_content_align: (o, a) => { o.align = a; },
  set_obj_hidden: (o) => { o.visible = false; },
  set_obj_display: (o) => { o.visible = true; },
  set_img_src: (o, n) => { o.name = n; },
  exit_game: () => {}
};
vm.createContext(api);
new vm.Script(fs.readFileSync(path.join(ROOT, 'remix', 'football_tracker.js'), 'latin1')).runInContext(api);
const S_ = api.S;

const snaps = [];
function snap(label) { snaps.push({ label, objs: objs.map((o) => Object.assign({}, o)) }); }
const tapAt = (x, y) => objs.find((o) => o.visible && o.cb && x >= o.x && x < o.x + 42 && y >= o.y && y < o.y + 42);

snap('1 HOME');
tapAt(96, 276).cb();            // GO
tapAt(48, 261).cb();            // home +1
tapAt(48, 261).cb();            // home +1
tapAt(144, 261).cb();           // away +1
api.secs = 2232; api.refresh(); // 37:12, 1st half
snap('2 MATCH');
api.scr = 2; api.paint();       // squad screen
snap('3 SQUAD');

/* ---------------- pixel helpers ---------------- */
const crcT = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = (c >>> 8) ^ crcT[(c ^ b[i]) & 255]; return (c ^ -1) >>> 0; };
function chunk(t, d) { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const tt = Buffer.from(t, 'latin1'); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([tt, d]))); return Buffer.concat([l, tt, d, c]); }
function png(file, w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
}

const cache = {};
function loadImage(name) {
  if (cache[name]) return cache[name];
  const d = dim[name];
  if (!d) return null;
  const file = fs.existsSync(path.join(ART, name)) ? path.join(ART, name) : path.join(RAW, name);
  const buf = fs.readFileSync(file);
  const n = d.width * d.height, rgba = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    if (d.fmt === 'rgb565') {
      const v = buf[i * 2] | (buf[i * 2 + 1] << 8);
      rgba[i * 4] = ((v >> 11) & 31) * 255 / 31 | 0;
      rgba[i * 4 + 1] = ((v >> 5) & 63) * 255 / 63 | 0;
      rgba[i * 4 + 2] = (v & 31) * 255 / 31 | 0;
      rgba[i * 4 + 3] = 255;
    } else {
      rgba[i * 4] = buf[i * 4 + 2]; rgba[i * 4 + 1] = buf[i * 4 + 1];
      rgba[i * 4 + 2] = buf[i * 4]; rgba[i * 4 + 3] = buf[i * 4 + 3];
    }
  }
  return (cache[name] = { w: d.width, h: d.height, px: rgba });
}
function blit(dst, src, ox, oy) {
  for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
    const X = ox + x, Y = oy + y;
    if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
    const s = (y * src.w + x) * 4, dd = (Y * W + X) * 4, a = src.px[s + 3] / 255;
    dst[dd] = Math.round(src.px[s] * a + dst[dd] * (1 - a));
    dst[dd + 1] = Math.round(src.px[s + 1] * a + dst[dd + 1] * (1 - a));
    dst[dd + 2] = Math.round(src.px[s + 2] * a + dst[dd + 2] * (1 - a));
  }
}

/* approximate 3x5 font (layout only) */
const F = {
  A: [2, 5, 7, 5, 5], B: [6, 5, 6, 5, 6], C: [3, 4, 4, 4, 3], D: [6, 5, 5, 5, 6], E: [7, 4, 6, 4, 7],
  F: [7, 4, 6, 4, 4], G: [3, 4, 5, 5, 3], H: [5, 5, 7, 5, 5], I: [7, 2, 2, 2, 7], J: [1, 1, 1, 5, 2],
  K: [5, 5, 6, 5, 5], L: [4, 4, 4, 4, 7], M: [5, 7, 7, 5, 5], N: [6, 5, 5, 5, 5], O: [2, 5, 5, 5, 2],
  P: [6, 5, 6, 4, 4], Q: [2, 5, 5, 6, 3], R: [6, 5, 6, 5, 5], S: [3, 4, 2, 1, 6], T: [7, 2, 2, 2, 2],
  U: [5, 5, 5, 5, 7], V: [5, 5, 5, 5, 2], W: [5, 5, 7, 7, 5], X: [5, 5, 2, 5, 5], Y: [5, 5, 2, 2, 2],
  Z: [7, 1, 2, 4, 7], "0": [7, 5, 5, 5, 7], "1": [2, 6, 2, 2, 7], "2": [6, 1, 2, 4, 7], "3": [6, 1, 2, 1, 6],
  "4": [5, 5, 7, 1, 1], "5": [7, 4, 6, 1, 6], "6": [3, 4, 7, 5, 7], "7": [7, 1, 2, 2, 2], "8": [7, 5, 7, 5, 7],
  "9": [7, 5, 7, 1, 6], "+": [0, 2, 7, 2, 0], "-": [0, 0, 7, 0, 0], ":": [0, 2, 0, 2, 0], ".": [0, 0, 0, 0, 2],
  " ": [0, 0, 0, 0, 0], ">": [4, 2, 1, 2, 4], "v": [0, 5, 5, 5, 2], "/": [1, 1, 2, 4, 4]
};
function text(dst, s, x, y, w, color) {
  const g = 3, adv = 10, h = 15;
  const total = s.length * adv - (adv - g * 2);
  let cx = x + Math.max(0, (w - total) / 2 | 0), cy = y + ((30 - h) / 2 | 0);
  const r = (color >> 16) & 255, gg = (color >> 8) & 255, b = color & 255;
  for (const ch of s) {
    const gl = F[ch] || F[' '];
    for (let ry = 0; ry < 5; ry++) for (let rx = 0; rx < 3; rx++) {
      if (!(gl[ry] & (4 >> rx))) continue;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const X = cx + rx * 2 + dx, Y = cy + ry * 3 + dy;
        if (X < x || X >= x + w || X < 0 || X >= W || Y < 0 || Y >= H) continue;
        const i = (Y * W + X) * 4; dst[i] = r; dst[i + 1] = gg; dst[i + 2] = b;
      }
    }
    cx += adv;
  }
}

/* ---------------- render ---------------- */
fs.mkdirSync(OUT, { recursive: true });
const tiles = [];
for (const sn of snaps) {
  const cv = Buffer.alloc(W * H * 4);
  const bg = loadImage('bg.bin');
  blit(cv, bg, 0, 0);
  for (const o of sn.objs) {
    if (!o.visible) continue;
    if (o.t === 'img') { const im = loadImage(o.name); if (im) blit(cv, im, o.x, o.y); }
  }
  for (const o of sn.objs) {
    if (!o.visible || o.t !== 'label') continue;
    text(cv, o.text, o.x, o.y, o.w, o.color == null ? 0xAAAAAA : o.color);
  }
  /* 2x nearest upscale */
  const big = Buffer.alloc(W * S * H * S * 4);
  for (let y = 0; y < H * S; y++) for (let x = 0; x < W * S; x++) {
    const s = ((y / S | 0) * W + (x / S | 0)) * 4, d = (y * W * S + x) * 4;
    big[d] = cv[s]; big[d + 1] = cv[s + 1]; big[d + 2] = cv[s + 2]; big[d + 3] = 255;
  }
  const f = path.join(OUT, 'screen-' + sn.label.split(' ')[0] + '.png');
  png(f, W * S, H * S, big);
  tiles.push(big);
  console.log(sn.label.padEnd(9), '->', path.basename(f));
}

/* contact sheet */
const gap = 12, sw = tiles.length * W * S + gap * (tiles.length + 1), sh = H * S + gap * 2;
const sheet = Buffer.alloc(sw * sh * 4);
for (let i = 0; i < sheet.length; i += 4) { sheet[i] = 18; sheet[i + 1] = 22; sheet[i + 2] = 28; sheet[i + 3] = 255; }
tiles.forEach((t, k) => {
  const ox = gap + k * (W * S + gap);
  for (let y = 0; y < H * S; y++) t.copy(sheet, ((gap + y) * sw + ox) * 4, y * W * S * 4, (y + 1) * W * S * 4);
});
png(path.join(OUT, 'screens.png'), sw, sh, sheet);
console.log('\ncontact sheet -> ' + path.join(OUT, 'screens.png'));
