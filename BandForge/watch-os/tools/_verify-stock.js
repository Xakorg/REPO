'use strict';
const fs = require('fs');
const R = require('../../resources.json');
const stock = fs.readFileSync('C:/Users/ridwa/Downloads/mb8_cal_1.1.0 (1).bin');
let bad = 0;
console.log('stock size', stock.length, 'magic 0x' + stock.readUInt32LE(0).toString(16).toUpperCase());
console.log('trailer marker', stock.slice(0x2F6BD, 0x2F6C0).toString('hex'));
for (const r of R.resources) {
  if (!r.header) continue;
  const off = parseInt(r.dataOffset, 16);
  const header = Buffer.from(r.header.replace(/ /g, ''), 'hex');
  if (!stock.slice(off - 12, off).equals(header)) {
    bad++;
    console.log('HEADER MISMATCH', r.name, stock.slice(off - 12, off).toString('hex'), '!=', header.toString('hex'));
  }
  if (off + r.pixelBytes > stock.length) {
    bad++;
    console.log('OVERRUN', r.name, off + r.pixelBytes);
  }
}
console.log(bad ? bad + ' header/offset problem(s)' : 'all ' + R.resources.length + ' resource headers match stock');
