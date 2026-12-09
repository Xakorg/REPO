'use strict';
const fs = require('fs');
const R = require('../../resources.json');
const stock = fs.readFileSync('C:/Users/ridwa/Downloads/mb8_cal_1.1.0 (1).bin');
const files = [
  'watch-os/bandforge_os.bin',
  'standalone-bins/clicker20/out/clicker20.bin',
  'standalone-bins/salah-dublin/out/salah_dublin.bin',
  'watch-os/base.bin'
];
const regions = R.resources
  .map((r) => ({ name: r.name, off: parseInt(r.dataOffset, 16), len: r.pixelBytes }))
  .sort((a, b) => a.off - b.off);

for (const f of files) {
  if (!fs.existsSync(f)) continue;
  const b = fs.readFileSync(f);
  console.log('\n' + f + '  ' + b.length + ' bytes');
  let trailerDiff = 0;
  for (let i = 0x2F6BD; i < stock.length; i++) if (b[i] !== stock[i]) trailerDiff++;
  console.log('  trailer 0x2F6BD..EOF differing bytes: ' + trailerDiff);
  let accounted = 0;
  for (const r of regions) {
    let d = 0;
    for (let i = r.off; i < r.off + r.len && i < b.length; i++) if (b[i] !== stock[i]) d++;
    if (d) {
      console.log('  ' + r.name.padEnd(12) + ' 0x' + r.off.toString(16) + ' len ' + r.len + ' diff ' + d);
      accounted += d;
    }
  }
  console.log('  art-region differing bytes: ' + accounted);
  console.log('  non-art trailer differing bytes: ' + (trailerDiff - accounted));
}
