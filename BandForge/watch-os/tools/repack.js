#!/usr/bin/env node
/*
 * repack.js -- injects JS and image assets into the 638,121-byte container.
 *
 *   node watch-os/tools/repack.js
 *       rebuilds watch-os/bandforge_os.bin and audits every shipped bin.
 *
 *   node watch-os/tools/repack.js --js <script.js> --out <app.bin>
 *       packs an arbitrary ASCII script into watch-os/base.bin (or --base).
 *
 *   node watch-os/tools/repack.js --assets <dir>
 *       also replaces the pixel data of resources whose file name exists in
 *       <dir> (bg.bin, over.bin, reset.bin, return.bin, icons).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const R = require('../../resources.json');

const MAGIC = 0x1234A55A;
const SIZE = 638121;
const JS_OFF = 0x2CF56;
const SLOT = 10087;
const TRAILER = 0x2F6BD;
const PREVIEW = 0x8C04C;
const ROOT = path.join(__dirname, '..', '..');

function die(msg) {
  console.error('FAIL ' + msg);
  process.exit(1);
}

function audit(file, label) {
  const b = fs.readFileSync(file);
  if (b.length < SIZE) die((label || file) + ': size ' + b.length);
  if (b.readUInt32LE(0) !== MAGIC) die((label || file) + ': magic');
  if (b.slice(TRAILER, TRAILER + 3).toString('hex') !== '441e00') die((label || file) + ': trailer');
  const js = b.slice(JS_OFF, JS_OFF + SLOT);
  for (let i = 0; i < js.length; i++) {
    const c = js[i];
    if (c !== 9 && c !== 10 && c !== 13 && (c < 32 || c > 126)) die((label || file) + ': JS byte ' + i + ' = ' + c);
  }
  const s = js.toString('ascii');
  let pad = s.length;
  while (pad > 0 && s.charCodeAt(pad - 1) === 32) pad--;
  const text = s.slice(0, pad);
  const tokens = (text.match(/BANDFORGE_[A-Z]+_JSON/g) || []).length;
  const kind = b.length === SIZE ? 'legacy ' : 'BFQ1   ';
  console.log('OK   ' + (label || file) + '  ' + b.length + ' B  magic 0x' + b.readUInt32LE(0).toString(16).toUpperCase() +
    '  trailer ' + b.slice(TRAILER, TRAILER + 3).toString('hex') + '  JS ' + pad + ' B  tokens ' + tokens + '  ' + kind.trim());
  return b;
}

function patchAssets(buf, dir) {
  for (const name of fs.readdirSync(dir)) {
    const res = R.resources.filter((x) => x.name === name)[0];
    if (!res) continue;
    const bytes = fs.readFileSync(path.join(dir, name));
    const off = parseInt(res.dataOffset, 16);
    const header = Buffer.from(res.header.replace(/ /g, ''), 'hex');
    if (!buf.slice(off - 12, off).equals(header)) die('header mismatch for ' + name);
    if (bytes.length !== res.pixelBytes) die('asset size for ' + name + ': ' + bytes.length + ' != ' + res.pixelBytes);
    if (off + bytes.length > PREVIEW) die('asset ' + name + ' overlaps preview table');
    bytes.copy(buf, off);
    console.log('art  ' + name);
  }
}

function pack(jsFile, baseFile, outFile, assetsDir) {
  const buf = Buffer.from(fs.readFileSync(baseFile));
  if (buf.length !== SIZE) die('base is ' + buf.length + ' bytes');
  if (assetsDir) patchAssets(buf, assetsDir);
  const src = fs.readFileSync(jsFile);
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c !== 9 && c !== 10 && c !== 13 && (c < 32 || c > 126)) die('script is not ASCII at byte ' + i);
  }
  if (src.length > SLOT) die('script ' + src.length + ' > slot ' + SLOT);
  src.copy(buf, JS_OFF);
  buf.fill(0x20, JS_OFF + src.length, JS_OFF + SLOT);
  fs.writeFileSync(outFile, buf);
  audit(outFile, outFile);
  return buf;
}

function flag(name, dflt) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : dflt;
}

function buildStrict(jsFile, outFile, label) {
  const baseFile = path.join(__dirname, '..', 'base.bin');
  const base = fs.readFileSync(baseFile);
  const out = pack(jsFile, baseFile, outFile, null);
  if (!out.slice(TRAILER).equals(base.slice(TRAILER))) {
    die(label + ': 0x2F6BD..EOF is not byte-identical to the stock base');
  }
  console.log('OK   ' + label + ' strict trailer 100% identical');
}

function main() {
  const jsFile = flag('--js');
  if (jsFile) {
    const base = flag('--base', path.join(__dirname, '..', 'base.bin'));
    const out = flag('--out', path.join(__dirname, '..', 'custom.bin'));
    const assets = flag('--assets');
    console.log('packing ' + jsFile + ' from ' + base);
    pack(jsFile, base, out, assets);
    return;
  }

  const { build } = require('../build.js');
  build();
  buildStrict(
    path.join(__dirname, '..', 'src', 'assembled.js'),
    path.join(ROOT, 'watch-os', 'bandforge_os_strict.bin'),
    'BDFOS strict'
  );
  buildStrict(
    path.join(ROOT, 'standalone-bins', 'clicker20', 'app.js'),
    path.join(ROOT, 'standalone-bins', 'clicker20', 'out', 'clicker20_strict.bin'),
    'clicker20 strict'
  );
  buildStrict(
    path.join(ROOT, 'standalone-bins', 'salah-dublin', 'app.js'),
    path.join(ROOT, 'standalone-bins', 'salah-dublin', 'out', 'salah_dublin_strict.bin'),
    'salah_dublin strict'
  );
  /* BandForge Islam standalone: legacy base + BFQ1 Quran section appended.
   * Built by its own build.js because it carries the appended section. */
  const islamBuild = path.join(ROOT, 'standalone-bins', 'bandforge-islam', 'build.js');
  if (fs.existsSync(islamBuild)) require(islamBuild).main();
  const bins = [
    ['watch-os/bandforge_os.bin', 'BDFOS'],
    ['watch-os/bandforge_os_strict.bin', 'BDFOS strict'],
    ['standalone-bins/clicker20/out/clicker20.bin', 'clicker20'],
    ['standalone-bins/clicker20/out/clicker20_strict.bin', 'clicker20 strict'],
    ['standalone-bins/salah-dublin/out/salah_dublin.bin', 'salah_dublin'],
    ['standalone-bins/salah-dublin/out/salah_dublin_strict.bin', 'salah_dublin strict'],
    ['standalone-bins/bandforge-islam/out/bandforge_islam.bin', 'bandforge_islam']
  ];
  console.log('');
  for (const [p, label] of bins) audit(path.join(ROOT, p), label);
}

if (require.main === module) main();
module.exports = { pack, audit, patchAssets, constants: { MAGIC, SIZE, JS_OFF, SLOT, TRAILER, PREVIEW } };
