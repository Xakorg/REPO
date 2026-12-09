#!/usr/bin/env node
/*
 * audit-bins.js -- hardware-safety audit for every shipped container.
 *
 *   node watch-os/tools/audit-bins.js [firmware.bin]
 *
 * Checks, per bin:
 *   - exact 638,121 bytes and magic 0x1234A55A (LE)
 *   - bytes 0x2F6BD..EOF byte-identical to the stock firmware
 *   - JS slot 0x2CF56..0x2F6BD: no 0x00, printable ASCII (BDFOS strict),
 *     0x20 padding after the script, <= 10,087 bytes
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SIZE = 638121;
const MAGIC = 0x1234A55A;
const JS_OFF = 0x2CF56;
const SLOT = 10087;
const TRAILER = 0x2F6BD;
const ROOT = path.join(__dirname, '..', '..');
const DEFAULT_FW = 'C:\\Users\\ridwa\\Downloads\\mb8_cal_1.1.0 (1).bin';

const bins = [
  ['watch-os/bandforge_os.bin', 'BDFOS', true],
  ['standalone-bins/clicker20/out/clicker20.bin', 'clicker20', false],
  ['standalone-bins/salah-dublin/out/salah_dublin.bin', 'salah_dublin', false]
];

const fwPath = process.argv[2] || DEFAULT_FW;
const fw = fs.existsSync(fwPath) ? fs.readFileSync(fwPath) : null;
if (!fw) console.log('WARN firmware not found at ' + fwPath + '; trailer comparison skipped');
else if (fw.length !== SIZE) console.log('WARN firmware size is ' + fw.length);

const fwTrailer = fw ? fw.slice(TRAILER) : null;
const fwHash = fwTrailer ? crypto.createHash('sha256').update(fwTrailer).digest('hex') : '';
console.log('firmware  ' + (fw ? fw.length + ' B  trailer sha256 ' + fwHash : 'missing'));

let failures = 0;
function bad(msg) { failures++; console.log('FAIL ' + msg); }

for (const [rel, label, strict] of bins) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) { bad(label + ': missing ' + rel); continue; }
  const b = fs.readFileSync(file);
  const js = b.slice(JS_OFF, JS_OFF + SLOT);

  let nulls = 0;
  let nonPrint = 0;
  let last = -1;
  for (let i = 0; i < js.length; i++) {
    const c = js[i];
    if (c === 0) nulls++;
    if (c < 0x20 || c > 0x7e) nonPrint++;
    if (c !== 0x20) last = i;
  }
  let padOk = true;
  for (let i = last + 1; i < js.length; i++) if (js[i] !== 0x20) padOk = false;

  const trailer = b.slice(TRAILER);
  const hash = crypto.createHash('sha256').update(trailer).digest('hex');
  const match = fwTrailer ? trailer.equals(fwTrailer) : null;

  console.log('\n' + label + '  ' + b.length + ' B  magic 0x' + b.readUInt32LE(0).toString(16).toUpperCase());
  console.log('  trailer ' + trailer.length + ' B  sha256 ' + hash.slice(0, 16) + '...  match ' + (match === null ? 'n/a' : match));
  console.log('  JS ' + (last + 1) + ' B  nulls ' + nulls + '  non-printable ' + nonPrint + '  space-padded ' + padOk);

  if (b.length !== SIZE) bad(label + ': size ' + b.length);
  if (b.readUInt32LE(0) !== MAGIC) bad(label + ': magic');
  if (fwTrailer && !trailer.equals(fwTrailer)) bad(label + ': trailer differs from firmware');
  if (last + 1 > SLOT) bad(label + ': script exceeds slot');
  if (!padOk) bad(label + ': slot tail is not 0x20 padded');
  if (nulls > 0) bad(label + ': ' + nulls + ' NUL bytes in slot');
  if (strict && nonPrint > 0) bad(label + ': ' + nonPrint + ' non-printable bytes in BDFOS slot');
  if (!strict && nonPrint > 0) console.log('  note: standalone script keeps ' + nonPrint + ' line-break bytes (still ASCII)');
}

/* base container must also carry the stock trailer */
const basePath = path.join(__dirname, '..', 'base.bin');
if (fs.existsSync(basePath)) {
  const base = fs.readFileSync(basePath);
  const ok = fwTrailer ? base.slice(TRAILER).equals(fwTrailer) : null;
  console.log('\nbase.bin  ' + base.length + ' B  trailer match ' + (ok === null ? 'n/a' : ok));
  if (ok === false) bad('base.bin trailer differs from firmware');
}

console.log(failures ? '\n' + failures + ' audit failure(s)' : '\nAll hardware-safety checks passed.');
process.exit(failures ? 1 : 0);
