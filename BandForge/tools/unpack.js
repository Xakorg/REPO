#!/usr/bin/env node
/*
 * mb8-vela-unpack — extractor for Xiaomi Smart Band 8 Vela JS app bundles (*.bin)
 * Reverse-engineered from mb8_cal_1.1.0.bin  (magic 0x1234A55A)
 *
 * Layout (as observed):
 *   0x000  header: magic, u32, ... u32@0x10 = 2048 (slot?), u16@0x1C = 2, u16@0x1E = 6,
 *          u32@0x20 = 1956, ascii app id @0x28 ("266269998"), ascii name @0x68 ("2048")
 *   0x0A8  config section: TOC of (u32 count, u32 offset) pairs, then 16-byte widget records
 *   0x2CF4F.. sequential named blobs:
 *          [u32 nameLen][12 reserved][name][12-byte image header][pixels]
 *   0x8C044 trailing table of (offset,size,id,flags) records = pre-rendered preview frames
 *
 * Image payloads are NOT png. Two encodings observed:
 *   fmt A (icons/sprites): 12-byte header + w*h*4 bytes, BGRA order (alpha = byte 3)
 *   fmt B (full background): 192*490*2 bytes, RGB565 little-endian, opaque
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/* ---------- PNG encoder ---------- */
const crcTable = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = buf => { let c = -1; for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ crcTable[(c ^ buf[i]) & 0xff]; return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function writePNG(file, w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  fs.writeFileSync(file, Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
}

/* ---------- known resource geometry (verified visually) ---------- */
// name -> { w, h, fmt }   fmt 'bgra' (4B/px, alpha) | 'rgb565' (2B/px, opaque)
const GEOM = {
  'down.bin': { w: 44, h: 44, fmt: 'bgra', role: 'chevron down (template leftover)' },
  'up.bin': { w: 44, h: 44, fmt: 'bgra', role: 'chevron up (leftover)' },
  'left.bin': { w: 44, h: 44, fmt: 'bgra', role: 'chevron left (leftover)' },
  'right.bin': { w: 44, h: 44, fmt: 'bgra', role: 'chevron right (leftover)' },
  'Info.bin': { w: 44, h: 44, fmt: 'bgra', role: 'i-button (leftover)' },
  'return.bin': { w: 51, h: 68, fmt: 'bgra', role: '\u8fd4\u56de / back  -> exit_game()' },
  'reset.bin': { w: 102, h: 60, fmt: 'bgra', role: '\u91cd\u7f6e / reset (leftover)' },
  'over.bin': { w: 166, h: 37, fmt: 'bgra', role: '"Game Over!" (leftover)' },
  'win.bin': { w: 123, h: 37, fmt: 'bgra', role: '"You Win!" (leftover)' },
  'R_67.bin': { w: 42, h: 42, fmt: 'bgra', role: 'invisible tap target (fully transparent) x17' },
  'n_2.bin': { w: 42, h: 42, fmt: 'bgra', role: '2048 tile "2" (leftover)' },
  'n_16.bin': { w: 42, h: 42, fmt: 'bgra', role: '2048 tile "16" (leftover)' },
  'n_32.bin': { w: 42, h: 42, fmt: 'bgra', role: '2048 tile "32" (leftover)' },
  'n_128.bin': { w: 42, h: 42, fmt: 'bgra', role: '2048 tile "128" (leftover)' },
  'n_256.bin': { w: 42, h: 42, fmt: 'bgra', role: '2048 tile "256" (leftover)' },
  'n_1024.bin': { w: 42, h: 42, fmt: 'bgra', role: '2048 tile "1024" (leftover)' },
  'n_2048.bin': { w: 42, h: 42, fmt: 'bgra', role: '2048 tile "2048" (leftover)' },
  'n_4.bin': { w: 21, h: 42, fmt: 'bgra', role: 'operator glyph "/"' },
  'n_8.bin': { w: 21, h: 42, fmt: 'bgra', role: 'operator glyph "-"' },
  'n_64.bin': { w: 21, h: 42, fmt: 'bgra', role: 'operator glyph "+"' },
  'n_512.bin': { w: 21, h: 42, fmt: 'bgra', role: 'operator glyph "x"' },
  'bg.bin': { w: 192, h: 490, fmt: 'rgb565', role: 'full-screen keypad background' },
  '2048.js': { fmt: 'js', role: 'application code (Vela JS)' }
};

function bgraToRGBA(buf, n) {
  const out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = buf[i * 4 + 2]; out[i * 4 + 1] = buf[i * 4 + 1];
    out[i * 4 + 2] = buf[i * 4]; out[i * 4 + 3] = buf[i * 4 + 3];
  }
  return out;
}
function rgb565ToRGBA(buf, n) {
  const out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const v = buf[i * 2] | (buf[i * 2 + 1] << 8);
    out[i * 4] = ((v >> 11) & 31) * 255 / 31 | 0;
    out[i * 4 + 1] = ((v >> 5) & 63) * 255 / 63 | 0;
    out[i * 4 + 2] = (v & 31) * 255 / 31 | 0;
    out[i * 4 + 3] = 255;
  }
  return out;
}

function main() {
  const src = process.argv[2];
  const outDir = process.argv[3] || 'unpacked';
  if (!src) { console.error('usage: node unpack.js <file.bin> [outDir]'); process.exit(1); }
  const b = fs.readFileSync(src);
  if (b.readUInt32LE(0) !== 0x1234A55A) { console.error('not a Vela app bundle (bad magic)'); process.exit(2); }

  const appId = b.toString('latin1', 0x28, 0x28 + 16).replace(/\0.*$/, '');
  const appName = b.toString('latin1', 0x68, 0x68 + 32).replace(/\0.*$/, '');
  fs.mkdirSync(path.join(outDir, 'png'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'raw'), { recursive: true });

  /* --- find every named blob: u32 nameLen at name-17 --- */
  const text = b.toString('latin1');
  const re = /[A-Za-z0-9_\-]{1,40}\.(?:bin|js)/g;
  let m; const all = [];
  while ((m = re.exec(text))) {
    const off = m.index;
    const prev = off > 0 ? text[off - 1] : '\0';
    if (/[A-Za-z0-9_\-]/.test(prev)) continue;
    if (off < 0x17) continue;
    const declared = b.readUInt32LE(off - 17);
    if (declared !== m[0].length) continue;      // only real record names
    all.push({ name: m[0], off });
  }
  // de-duplicate: consecutive hits inside the JS body share the pattern rarely; keep first of a name at its record
  const seen = new Set();
  const recs = all.filter(r => { const k = r.off; if (seen.has(k)) return false; seen.add(k); return true; });

  const manifest = { appId, appName, fileSize: b.length, magic: '0x1234A55A', resources: [] };
  for (let i = 0; i < recs.length; i++) {
    const { name, off } = recs[i];
    const g = GEOM[name] || {};
    const payload = off + name.length;
    let entry = { name, nameOffset: '0x' + off.toString(16), role: g.role || '', fmt: g.fmt || 'unknown' };

    if (g.fmt === 'js') {
      // Record layout: <code><0x20 padding><u8[3] payloadLen><u32 nextNameLen>
      const nextOff = recs[i + 1] ? recs[i + 1].off - 17 : b.length;
      const trailerOff = nextOff - 3;                  // 3-byte LE payload length
      let z = trailerOff - 1;
      while (z > payload && (b[z] === 0x20 || b[z] === 0x00)) z--;
      const code = b.subarray(payload, z + 1);
      fs.writeFileSync(path.join(outDir, '2048.js'), code);
      entry = {
        ...entry, codeBytes: code.length, slotBytes: trailerOff - payload,
        trailerOffset: '0x' + trailerOff.toString(16),
        trailerValue: b.readUIntLE(trailerOff, 3)
      };
      manifest.resources.push(entry);
      continue;
    }

    const hdr = b.subarray(payload, payload + 12);
    const data = payload + 12;
    const w = g.w, h = g.h;
    if (!w) { manifest.resources.push({ ...entry, note: 'unknown geometry' }); continue; }
    const n = w * h;
    const need = g.fmt === 'rgb565' ? n * 2 : n * 4;
    const raw = b.subarray(data, data + need);
    fs.writeFileSync(path.join(outDir, 'raw', name), raw);
    const rgba = g.fmt === 'rgb565' ? rgb565ToRGBA(raw, n) : bgraToRGBA(raw, n);
    writePNG(path.join(outDir, 'png', name.replace(/\.bin$/, '.png')), w, h, rgba);
    entry = {
      ...entry, header: [...hdr].map(x => x.toString(16).padStart(2, '0')).join(' '),
      width: w, height: h, pixelBytes: need, dataOffset: '0x' + data.toString(16)
    };
    manifest.resources.push(entry);
  }
  fs.writeFileSync(path.join(outDir, 'resources.json'), JSON.stringify(manifest, null, 2));
  console.log(`app: ${appName || '(none)'}  id: ${appId}`);
  console.log(`resources: ${manifest.resources.length}`);
  for (const r of manifest.resources) {
    console.log('  ' + r.name.padEnd(12) + (r.width ? `${r.width}x${r.height}`.padEnd(9) : ''.padEnd(9)) + (r.fmt || '').padEnd(7) + (r.role || ''));
  }
  console.log('-> ' + path.resolve(outDir));
}
main();
