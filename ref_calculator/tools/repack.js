#!/usr/bin/env node
/*
 * repack.js -- in-place patcher for Xiaomi Smart Band 8 Vela app bundles.
 *
 *   node tools/repack.js <source.bin> <patchDir> <out.bin>
 *
 * patchDir may contain, all optional, named after the resource:
 *   app.js | 2048.js   JS payload, <= 10087 bytes, padded with 0x20
 *   bg.bin             raw RGB565 payload, 192*490*2 = 188160
 *   n_2.bin            raw BGRA payload,  42*42*4   =   7056
 *   reset.bin          raw BGRA payload, 102*60*4   =  24480
 *   return.bin         raw BGRA payload,  51*68*4   =  13872
 *   ...                any other name from resources.json
 *   app.name           optional, <= 31 bytes, written at 0x68
 *
 * Nothing is ever resized: every patch overwrites bytes in place, so the
 * config section and the preview table (which hold absolute offsets) stay valid.
 */
const fs = require('fs');
const path = require('path');

const [, , srcArg, patchArg, outArg] = process.argv;
if (!srcArg || !patchArg || !outArg) {
  console.error('usage: node tools/repack.js <source.bin> <patchDir> <out.bin>');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'resources.json'), 'utf8'));
const b = fs.readFileSync(srcArg);
const orig = Buffer.from(b);

if (b.readUInt32LE(0) !== 0x1234A55A) { console.error('not a Vela bundle (bad magic)'); process.exit(2); }

const applied = [];

for (const r of manifest.resources) {
  let file = null;
  const cands = r.fmt === 'js' ? ['app.js', r.name] : [r.name];
  for (const c of cands) {
    const p = path.join(patchArg, c);
    if (fs.existsSync(p)) { file = p; break; }
  }
  if (!file) continue;

  const data = fs.readFileSync(file);

  if (r.fmt === 'js') {
    const off = parseInt(r.nameOffset, 16) + r.name.length;
    const slot = r.slotBytes;
    if (data.length > slot) {
      console.error(`JS too big: ${data.length} > ${slot}`);
      process.exit(3);
    }
    data.copy(b, off);
    b.fill(0x20, off + data.length, off + slot);
    applied.push(`${r.name.padEnd(12)} code ${String(data.length).padStart(5)}/${slot} @0x${off.toString(16)}`);
  } else {
    const off = parseInt(r.dataOffset, 16);
    const want = r.pixelBytes;
    if (data.length > want) {
      console.error(`${r.name}: ${data.length} > ${want} -- dimensions must not change`);
      process.exit(4);
    }
    data.copy(b, off);
    if (data.length < want) b.fill(0, off + data.length, off + want);
    applied.push(`${r.name.padEnd(12)} px   ${String(data.length).padStart(7)}/${want} @0x${off.toString(16)}`);
  }
}

const nameFile = path.join(patchArg, 'app.name');
if (fs.existsSync(nameFile)) {
  const name = fs.readFileSync(nameFile, 'utf8').trim().slice(0, 31);
  b.fill(0, 0x68, 0x68 + 32);
  b.write(name, 0x68, 'latin1');
  applied.push(`app name     "${name}" @0x68`);
}

/* ---- integrity ---- */
if (b.length !== orig.length) { console.error('file size changed'); process.exit(5); }
if (b.readUInt32LE(0) !== 0x1234A55A) { console.error('magic lost'); process.exit(6); }
const tr = parseInt(manifest.resources[0].trailerOffset, 16);
if (!b.subarray(tr, tr + 3).equals(orig.subarray(tr, tr + 3))) {
  console.error('JS trailer at 0x' + tr.toString(16) + ' was modified');
  process.exit(7);
}

fs.mkdirSync(path.dirname(path.resolve(outArg)), { recursive: true });
fs.writeFileSync(outArg, b);
console.log(applied.join('\n'));
console.log(`\n${srcArg}\n -> ${outArg}   ${b.length} bytes (size unchanged)`);
