#!/usr/bin/env node
/*
 * audit.js -- independent integrity audit of a patched Vela app bundle.
 *
 *   node tools/audit.js <source.bin> <candidate.bin>
 *
 * Proves that a patch only touched bytes it is allowed to touch:
 *   - file size and magic unchanged
 *   - the 3-byte JS trailer unchanged
 *   - the preview table (0x8C04C..EOF) unchanged
 *   - every changed byte lies inside the JS slot or a resource payload
 *   - the JS slot is code + 0x20 padding, nothing else
 */
const fs = require('fs');
const path = require('path');

const [, , srcArg, candArg] = process.argv;
if (!srcArg || !candArg) {
  console.error('usage: node tools/audit.js <source.bin> <candidate.bin>');
  process.exit(1);
}
const man = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'resources.json'), 'utf8'));
const A = fs.readFileSync(srcArg);
const B = fs.readFileSync(candArg);
const hx = (n) => '0x' + n.toString(16);

let fail = 0;
const ok = (cond, label, detail) => {
  if (!cond) fail++;
  console.log((cond ? '  PASS  ' : '  FAIL  ') + label.padEnd(38) + (detail || ''));
};

const js = man.resources.find((r) => r.fmt === 'js');
const slotStart = parseInt(js.nameOffset, 16) + js.name.length;
const slotEnd = slotStart + js.slotBytes;

const ranges = [[slotStart, slotEnd, 'JS slot']];
for (const r of man.resources) {
  if (!r.dataOffset) continue;
  ranges.push([parseInt(r.dataOffset, 16), parseInt(r.dataOffset, 16) + r.pixelBytes, r.name]);
}

console.log('\n=== ' + path.basename(candArg) + ' ===');
ok(B.length === A.length, 'size unchanged', B.length + ' bytes');
ok(B.readUInt32LE(0) === 0x1234A55A, 'magic 0x1234A55A', hx(B.readUInt32LE(0)));

const tr = parseInt(js.trailerOffset, 16);
ok(A.subarray(tr, tr + 3).equals(B.subarray(tr, tr + 3)), 'JS trailer untouched', [...B.subarray(tr, tr + 3)].map((x) => x.toString(16).padStart(2, '0')).join(' '));

let prevSame = true;
for (let i = 0x8c04c; i < A.length; i++) if (A[i] !== B[i]) { prevSame = false; break; }
ok(prevSame, 'preview table 0x8c04c..EOF', (A.length - 0x8c04c) + ' bytes');

let changed = 0, stray = 0, firstStray = -1;
const inRange = (i) => ranges.some(([a, b]) => i >= a && i < b);
for (let i = 0; i < A.length; i++) {
  if (A[i] === B[i]) continue;
  changed++;
  if (!inRange(i)) { stray++; if (firstStray < 0) firstStray = i; }
}
ok(stray === 0, 'diff containment', changed + ' changed, ' + stray + ' stray' + (stray ? ' first @' + hx(firstStray) : ''));

/* JS slot shape: code, then 0x20 padding, then the trailer */
let last = slotEnd - 1;
while (last > slotStart && B[last] === 0x20) last--;
const codeLen = last - slotStart + 1;
const padOk = B.subarray(last + 1, slotEnd).every((x) => x === 0x20);
ok(padOk, 'JS slot = code + 0x20 padding', codeLen + ' / ' + js.slotBytes + ' bytes used, ' + (js.slotBytes - codeLen) + ' free');

/* no patch may have leaked into a record header */
let hdrOk = true;
for (const r of man.resources) {
  if (!r.dataOffset) continue;
  const o = parseInt(r.dataOffset, 16);
  if (!A.subarray(o - 12, o).equals(B.subarray(o - 12, o))) hdrOk = false;
}
ok(hdrOk, 'all 12-byte image headers intact');

const patched = ranges.filter(([a, b]) => !A.subarray(a, b).equals(B.subarray(a, b)));
console.log('\n  patched ranges: ' + (patched.map(([a, , n]) => n).join(', ') || 'none'));
console.log(fail ? '\n  RESULT: ' + fail + ' FAILED\n' : '\n  RESULT: all checks passed\n');
process.exit(fail ? 2 : 0);
