'use strict';
const fs = require('fs');
const stock = fs.readFileSync('C:/Users/ridwa/Downloads/mb8_cal_1.1.0 (1).bin');
const files = [
  'watch-os/bandforge_os.bin',
  'standalone-bins/clicker20/out/clicker20.bin',
  'standalone-bins/salah-dublin/out/salah_dublin.bin'
];
for (const f of files) {
  const b = fs.readFileSync(f);
  const ranges = [];
  let start = -1;
  for (let i = 0x2F6BD; i < stock.length; i++) {
    if (b[i] !== stock[i]) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      ranges.push([start, i - 1]);
      start = -1;
    }
  }
  if (start >= 0) ranges.push([start, stock.length - 1]);
  console.log(f, 'diff ranges', ranges.length);
  let total = 0;
  for (const r of ranges) {
    total += r[1] - r[0] + 1;
    if (total <= 400000) console.log('  0x' + r[0].toString(16) + '..0x' + r[1].toString(16), r[1] - r[0] + 1, 'bytes');
  }
  console.log('  total differing bytes', total);
}
