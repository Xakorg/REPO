#!/usr/bin/env node
/*
 * build.js -- produces bandforge_os.bin from source, art and the pristine
 * 638,121-byte container.
 *
 *   node watch-os/build.js
 *
 * The container layout is fixed: magic at 0, JS slot at 0x2CF56 (10,087
 * bytes), trailer 44 1E 00 at 0x2F6BD, preview table at 0x8C04C. Only the
 * JS slot and the pixel regions of the resources we own are rewritten.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { assemble, SLOT } = require('./tools/assemble.js');
const art = require('./tools/art.js');
const R = require('../resources.json');

const ROOT = path.join(__dirname, '..');
const BASE = path.join(__dirname, 'base.bin');
const OUT = path.join(__dirname, 'bandforge_os.bin');
const STRICT_OUT = path.join(__dirname, 'bandforge_os_strict.bin');
const ANDROID = path.join(ROOT, 'android-app', 'app', 'src', 'main', 'assets', 'bandforge_os.bin');
const MAGIC = 0x1234A55A;
const SIZE = 638121;
const JS_OFF = 0x2CF56;
const TRAILER = 0x2F6BD;
const PREVIEW = 0x8C04C;
const TOKENS = ['GMAIL', 'CHAT', 'TASKS', 'NOTES', 'CAL', 'MUSIC', 'DRAFT'];

function fail(msg) {
  console.error('FAIL ' + msg);
  process.exit(1);
}

function ensureBase() {
  if (!fs.existsSync(BASE)) {
    fail('missing watch-os/base.bin (vendor the pristine 638121-byte Mi Band 8 container there)');
  }
}

function verifyBase(buf) {
  if (buf.length !== SIZE) fail('base size ' + buf.length + ', expected ' + SIZE);
  if (buf.readUInt32LE(0) !== MAGIC) fail('base magic');
  if (buf.slice(TRAILER, TRAILER + 3).toString('hex') !== '441e00') fail('base trailer');
  for (const res of R.resources) {
    if (!res.header) continue;
    const off = parseInt(res.dataOffset, 16);
    const header = Buffer.from(res.header.replace(/ /g, ''), 'hex');
    if (!buf.slice(off - 12, off).equals(header)) fail('base header mismatch for ' + res.name);
    if (off + res.pixelBytes > buf.length) fail('base resource overruns EOF: ' + res.name);
  }
}

function audit(buf, assembled, base, strictTrailer) {
  if (buf.length !== SIZE) fail('size ' + buf.length + ', expected ' + SIZE);
  if (buf.readUInt32LE(0) !== MAGIC) fail('bad magic');
  const tr = buf.slice(TRAILER, TRAILER + 3);
  if (tr.toString('hex') !== '441e00') fail('bad trailer ' + tr.toString('hex'));
  if (buf.readUInt32LE(PREVIEW - 4) === 0xdeadbeef) fail('preview table damaged');
  if (strictTrailer && !buf.slice(TRAILER).equals(base.slice(TRAILER))) {
    fail('strict trailer differs from the stock base');
  }

  const js = buf.slice(JS_OFF, JS_OFF + SLOT).toString('ascii');
  const body = Buffer.from(assembled.final, 'ascii');
  if (!buf.slice(JS_OFF, JS_OFF + body.length).equals(body)) fail('JS slot content mismatch');
  for (let i = body.length; i < SLOT; i++) {
    if (buf[JS_OFF + i] !== 0x20) fail('JS padding byte ' + i + ' is ' + buf[JS_OFF + i]);
  }
  for (let i = 0; i < body.length; i++) {
    const b = body[i];
    if (b < 0x20 || b > 0x7e) fail('non-printable JS byte at ' + i);
  }
  const found = js.match(/BANDFORGE_[A-Z]+_JSON/g) || [];
  if (found.length !== 7) fail('token count ' + found.length);
  for (const name of TOKENS) {
    const marker = '/*BANDFORGE_' + name + '_JSON*/[]';
    if (js.indexOf(marker) < 0) fail('missing token ' + name + ' followed by []');
  }
  if (assembled.minified.indexOf('4163') < 0) fail('font 4163 missing from payload');
}

function main() {
  ensureBase();
  const base = Buffer.from(fs.readFileSync(BASE));
  verifyBase(base);
  const buf = Buffer.from(base);

  /* pixel data for every generated resource */
  const artMap = art.generate();
  for (const name of Object.keys(artMap)) {
    const res = R.resources.filter((x) => x.name === name)[0];
    if (!res) fail('resource not in container table: ' + name);
    const off = parseInt(res.dataOffset, 16);
    const header = Buffer.from(res.header.replace(/ /g, ''), 'hex');
    if (!buf.slice(off - 12, off).equals(header)) fail('header mismatch for ' + name);
    const bytes = artMap[name];
    if (bytes.length !== res.pixelBytes) fail('art size for ' + name + ': ' + bytes.length + ' != ' + res.pixelBytes);
    if (off + bytes.length > PREVIEW) fail('art for ' + name + ' overlaps the preview table');
    bytes.copy(buf, off);
    console.log('art ' + name.padEnd(12) + ' ' + bytes.length + ' @ 0x' + off.toString(16));
  }

  /* JS slot */
  const assembled = assemble();
  if (assembled.sizes.final > SLOT) fail('JS final ' + assembled.sizes.final + ' exceeds slot ' + SLOT);
  const js = Buffer.from(assembled.final, 'ascii');
  js.copy(buf, JS_OFF);
  buf.fill(0x20, JS_OFF + js.length, JS_OFF + SLOT);

  /* strict variant: stock pixels, BDFOS JS only, so 0x2F6BD..EOF stays pristine */
  const strict = Buffer.from(base);
  js.copy(strict, JS_OFF);
  strict.fill(0x20, JS_OFF + js.length, JS_OFF + SLOT);

  audit(buf, assembled, base, false);
  audit(strict, assembled, base, true);
  fs.writeFileSync(STRICT_OUT, strict);
  fs.writeFileSync(path.join(__dirname, 'src', 'assembled.js'), assembled.final);

  /* The watch-wearable container is exactly 638,121 bytes: the Mi Band 8
   * watchface partition is sized for the stock bundle, and uploading a larger
   * (BFQ1-extended) file makes Vela reboot on launch. The Quran section ships
   * only in the separate BandForge Islam container. */
  fs.writeFileSync(OUT, buf);
  fs.mkdirSync(path.dirname(ANDROID), { recursive: true });
  fs.writeFileSync(ANDROID, buf);

  /* minimal four-widget sanity container + label-tap probe: plain minified
   * JS like the stock slot (no eval/Base85 loader), so they isolate widget
   * and tap-API faults from the packed-loader path on real hardware */
  const probes = [
    ['hello_bfos.js', 'hello_bfos.bin', '4 widgets, image tap + back'],
    ['tap_label.js', 'tap_label.bin', '4 widgets, label taps']
  ];
  for (const [srcName, outName, label] of probes) {
    const asm = assemble(path.join(__dirname, 'src', srcName), { plain: true });
    if (asm.sizes.final > SLOT) fail(srcName + ' final ' + asm.sizes.final + ' exceeds slot');
    const bin = Buffer.from(base);
    Buffer.from(asm.final, 'ascii').copy(bin, JS_OFF);
    bin.fill(0x20, JS_OFF + asm.sizes.final, JS_OFF + SLOT);
    audit(bin, asm, base, true);
    fs.writeFileSync(path.join(__dirname, outName), bin);
    console.log('wrote watch-os/' + outName + ' (' + bin.length + ' B, ' + asm.sizes.final +
      ' B plain JS, ' + label + ')');
  }

  console.log('\nJS ' + assembled.sizes.final + '/' + SLOT + ' (headroom ' + assembled.sizes.headroom + ')');
  console.log('bin ' + buf.length + ' B magic 0x' + buf.readUInt32LE(0).toString(16).toUpperCase() +
    ' trailer ' + buf.slice(TRAILER, TRAILER + 3).toString('hex'));
  console.log('wrote watch-os/bandforge_os.bin (' + buf.length + ' B, exact stock size)');
  console.log('wrote watch-os/bandforge_os_strict.bin (legacy, ' + strict.length + ' B)');
  console.log('wrote android-app/app/src/main/assets/bandforge_os.bin (' + buf.length + ' B)');
}

if (require.main === module) main();
module.exports = { build: main };
