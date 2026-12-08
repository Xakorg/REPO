'use strict';
const fs = require('fs');
const s = fs.readFileSync(__dirname + '/../src/assembled.js', 'utf8');
const m = s.match(/eval\(L\("([^"]*)"\)\);/);
console.log('payload chars', m[1].length);
const A = s.match(/var A="([^"]*)"/)[1];
console.log('alpha', A.length, JSON.stringify(A));
const src = m[1];
let B = '', i, j, v, n, o = '', p = 3, t = 0;
const g = function (k) {
  let x = 0;
  for (j = 0; j < k; j++) {
    x |= ((B.charCodeAt(p) >> t) & 1) << j;
    if (++t === 8) { t = 0; p++; }
  }
  return x;
};
for (i = 0; i < src.length; i += 5) {
  for (v = j = 0; j < 5; j++) v = v * 85 + A.indexOf(src.charAt(i + j));
  B += String.fromCharCode(v >> 24 & 255, v >> 16 & 255, v >> 8 & 255, v & 255);
}
n = (B.charCodeAt(0) << 16) | (B.charCodeAt(1) << 8) | B.charCodeAt(2);
console.log('len', n, 'bytes', B.length, 'b0', B.charCodeAt(0), B.charCodeAt(1), B.charCodeAt(2));
while (o.length < n) {
  if (g(1)) {
    const d = g(13) + 1, l = g(4) + 3;
    for (j = 0; j < l; j++) o += o.charAt(o.length - d);
  } else o += String.fromCharCode(g(7));
}
console.log('decoded', o.length, JSON.stringify(o.slice(0, 100)));
try { new Function(o); console.log('syntax ok'); } catch (e) { console.log('syntax', e.message); }
