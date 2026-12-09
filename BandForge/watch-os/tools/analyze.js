'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const fw = fs.readFileSync('C:\\Users\\ridwa\\Downloads\\mb8_cal_1.1.0 (1).bin');
const T = 0x2F6BD;
const files = {
  base: path.join(__dirname, '..', 'base.bin'),
  bdfos: path.join(__dirname, '..', 'bandforge_os.bin'),
  clicker: path.join(ROOT, '..', 'standalone-bins', 'clicker20', 'out', 'clicker20.bin'),
  salah: path.join(ROOT, '..', 'standalone-bins', 'salah-dublin', 'out', 'salah_dublin.bin')
};
function ranges(a, b) {
  const out = [];
  let start = -1;
  for (let i = T; i < a.length; i++) {
    if (a[i] !== b[i]) { if (start < 0) start = i; }
    else if (start >= 0) { out.push([start, i - 1]); start = -1; }
  }
  if (start >= 0) out.push([start, a.length - 1]);
  return out;
}
for (const [name, file] of Object.entries(files)) {
  const b = fs.readFileSync(file);
  const r = ranges(fw, b);
  let bytes = 0;
  for (const [s, e] of r) bytes += e - s + 1;
  console.log(name, 'diff ranges', r.length, 'bytes', bytes);
  for (const [s, e] of r.slice(0, 8)) console.log('  ' + s.toString(16) + '-' + e.toString(16) + ' len ' + (e - s + 1));
  if (r.length > 8) console.log('  ... last ' + r[r.length - 1][0].toString(16) + '-' + r[r.length - 1][1].toString(16));
}
const js = fs.readFileSync(files.bdfos).slice(0x2CF56, 0x2CF56 + 10087);
for (let i = 0; i < js.length; i++) {
  const c = js[i];
  if (c < 0x20 || c > 0x7e) console.log('bdfos slot nonprint at', i, '0x' + c.toString(16));
}
for (const name of ['clicker', 'salah']) {
  const b = fs.readFileSync(files[name]);
  const js2 = b.slice(0x2CF56, 0x2CF56 + 10087);
  let last = -1;
  for (let i = 0; i < js2.length; i++) if (js2[i] !== 0x20) last = i;
  console.log(name, 'js length', last + 1, 'nulls', js2.filter((x) => x === 0).length);
}
