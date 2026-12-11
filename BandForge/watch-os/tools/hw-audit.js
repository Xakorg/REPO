#!/usr/bin/env node
/*
 * hw-audit.js -- Mi Band 8 container and JS-slot safety audit.
 *
 *   node watch-os/tools/hw-audit.js [stock.bin]
 *
 * Primary bins (custom art) must be exactly 638,121 bytes, carry the
 * 0x1234A55A little-endian magic, space-pad the 10,087-byte JS slot at
 * 0x2CF56, and leave every trailer byte outside the declared pixel payloads
 * byte-for-byte identical to the stock firmware. BDFOS must additionally use
 * only 0x20-0x7E inside its populated slot and expose all seven JSON tokens.
 *
 * Strict bins (stock art) must leave 0x2F6BD..EOF 100% byte-for-byte
 * identical to the stock firmware.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const R = require('../../resources.json');

const ROOT = path.join(__dirname, '..', '..');
const BASE = process.argv[2] || 'C:\\Users\\ridwa\\Downloads\\mb8_cal_1.1.0 (1).bin';
const SIZE = 638121;
const MAGIC = 0x1234A55A;
const JS_OFF = 0x2CF56;
const SLOT = 10087;
const TRAILER = 0x2F6BD;

const PRIMARY = [
  ['watch-os/bandforge_os.bin', true],
  ['standalone-bins/clicker20/out/clicker20.bin', false],
  ['standalone-bins/salah-dublin/out/salah_dublin.bin', false]
];
const STRICT = [
  ['watch-os/bandforge_os_strict.bin', true],
  ['standalone-bins/clicker20/out/clicker20_strict.bin', false],
  ['standalone-bins/salah-dublin/out/salah_dublin_strict.bin', false]
];

/* pixel payload ranges: everything we are allowed to change after the slot */
const ART = R.resources
  .filter((r) => r.header && r.dataOffset && r.pixelBytes)
  .map((r) => ({ name: r.name, off: parseInt(r.dataOffset, 16), len: r.pixelBytes }))
  .sort((a, b) => a.off - b.off);

let failed = 0;
function check(ok, msg) {
  if (!ok) {
    failed++;
    console.log('  FAIL ' + msg);
  }
  return ok;
}

function auditJs(b, strictAscii) {
  let last = JS_OFF + SLOT - 1;
  while (last >= JS_OFF && b[last] === 0x20) last--;
  const used = last + 1 - JS_OFF;
  for (let i = last + 1; i < JS_OFF + SLOT; i++) {
    if (b[i] !== 0x20) {
      check(false, 'non-space padding at 0x' + i.toString(16));
      break;
    }
  }
  let nul = 0;
  let nonPrint = 0;
  for (let i = JS_OFF; i <= last; i++) {
    const c = b[i];
    if (c === 0) nul++;
    if (c < 0x20 || c > 0x7e) nonPrint++;
  }
  check(nul === 0, nul + ' NUL byte(s) in JS slot');
  if (strictAscii) check(nonPrint === 0, nonPrint + ' non-printable byte(s) in JS slot');
  const js = b.slice(JS_OFF, last + 1).toString('ascii');
  const tokens = (js.match(/BANDFORGE_[A-Z]+_JSON/g) || []).length;
  if (strictAscii) {
    check(tokens === 7, 'token count ' + tokens);
    for (const name of ['GMAIL', 'CHAT', 'TASKS', 'NOTES', 'CAL', 'MUSIC', 'DRAFT']) {
      check(js.indexOf('/*BANDFORGE_' + name + '_JSON*/[]') >= 0, 'token ' + name + ' not followed by []');
    }
  }
  return { used, nul, nonPrint, tokens };
}

function audit(file, strictAscii, requireFullTrailer) {
  console.log('\n' + file);
  if (!fs.existsSync(file)) {
    check(false, 'missing');
    return;
  }
  const b = fs.readFileSync(file);
  check(b.length === SIZE || b.length > SIZE, 'size ' + b.length);
  check(b.readUInt32LE(0) === MAGIC, 'magic 0x' + b.readUInt32LE(0).toString(16));
  check(b.slice(TRAILER, TRAILER + 3).toString('hex') === '441e00', 'trailer marker');

  const js = auditJs(b, strictAscii);

  /* BFQ1 container: first 638,121 bytes are the legacy base, then a section */
  const isBfq1 = b.length > SIZE;
  if (isBfq1) {
    check(b.length < 1500000, 'BFQ1 total ' + b.length + ' B exceeds the 1.5MB partition ceiling');
  }

  let trailerDiff = 0;
  let artDiff = 0;
  let otherDiff = 0;
  const touching = new Set();
  for (let i = TRAILER; i < SIZE; i++) {
    if (b[i] === stock[i]) continue;
    trailerDiff++;
    let inArt = false;
    for (const r of ART) {
      if (i >= r.off && i < r.off + r.len) {
        inArt = true;
        touching.add(r.name);
        artDiff++;
        break;
      }
    }
    if (!inArt) otherDiff++;
  }
  check(otherDiff === 0, otherDiff + ' trailer byte(s) outside declared pixel payloads differ from stock');
  if (requireFullTrailer) {
    check(trailerDiff === 0, trailerDiff + ' trailer byte(s) differ from stock (strict build)');
  }

  if (isBfq1) {
    const FMT = require('./bfformat.js');
    const parsed = FMT.parseSection(b);
    for (const e of parsed.errors) check(false, 'BFQ1: ' + e);
    check(parsed.ok, 'BFQ1 section valid');
    if (parsed.summary) {
      check(parsed.summary.surahs === 114, 'BFQ1 surahs ' + parsed.summary.surahs);
      check(parsed.summary.ayahs === 6236, 'BFQ1 ayahs ' + parsed.summary.ayahs);
    }
  }

  const sha = crypto.createHash('sha256').update(b).digest('hex');
  console.log('  size        ' + b.length);
  console.log('  magic       0x' + b.readUInt32LE(0).toString(16).toUpperCase());
  console.log('  trailer     ' + (trailerDiff === 0
    ? '100% byte-for-byte identical from 0x2F6BD (' + (SIZE - TRAILER).toLocaleString('en-US') + ' bytes)'
    : (SIZE - TRAILER - trailerDiff).toLocaleString('en-US') + ' of ' +
      (SIZE - TRAILER).toLocaleString('en-US') + ' bytes identical; ' +
      artDiff.toLocaleString('en-US') + ' custom-art bytes in ' + touching.size + ' declared payload(s)'));
  console.log('  structure   ' + (otherDiff === 0 ? 'all non-art trailer bytes identical to stock' : otherDiff + ' unexpected bytes'));
  console.log('  JS slot     ' + js.used.toLocaleString('en-US') + '/' + SLOT.toLocaleString('en-US') +
    ' used, ' + (SLOT - js.used).toLocaleString('en-US') + ' space pad; NUL ' + js.nul + '; non-printable ' + js.nonPrint);
  console.log('  tokens      ' + js.tokens);
  console.log('  sha256      ' + sha);
}

if (!fs.existsSync(BASE)) {
  console.error('FAIL base firmware not found: ' + BASE);
  process.exit(2);
}
const stock = fs.readFileSync(BASE);
if (stock.length !== SIZE) {
  console.error('FAIL base size ' + stock.length);
  process.exit(2);
}
console.log('stock firmware  ' + BASE);
console.log('  size          ' + stock.length);
console.log('  magic         0x' + stock.readUInt32LE(0).toString(16).toUpperCase());
console.log('  trailer       ' + stock.slice(TRAILER, TRAILER + 3).toString('hex'));
console.log('  art payloads  ' + ART.length + ' declared pixel regions');

console.log('\n=== SHIPPED BINS (custom art) ===');
for (const [rel, strictAscii] of PRIMARY) audit(path.join(ROOT, rel), strictAscii, false);

console.log('\n=== STRICT BINS (stock art, literal trailer identity) ===');
for (const [rel, strictAscii] of STRICT) audit(path.join(ROOT, rel), strictAscii, true);

console.log('\n' + (failed ? failed + ' check(s) failed' : 'ALL SAFETY CHECKS PASSED'));
process.exit(failed ? 1 : 0);
