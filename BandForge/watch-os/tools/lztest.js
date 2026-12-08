'use strict';
const fs = require('fs');

function encode(src, DB, LB, chainLimit) {
  const MIN = 3;
  const MAX = (1 << LB) + 2;
  const WIN = 1 << DB;
  const n = src.length;
  const head = new Map();
  const prev = new Int32Array(n).fill(-1);
  const bytes = [(n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  let cur = 0, bit = 0;
  const put = (v, c) => {
    for (let k = 0; k < c; k++) {
      if (v & (1 << k)) cur |= 1 << bit;
      if (++bit === 8) { bytes.push(cur); cur = 0; bit = 0; }
    }
  };
  const insert = (p) => {
    if (p + 2 >= n) return;
    const key = src.charCodeAt(p) + ',' + src.charCodeAt(p + 1) + ',' + src.charCodeAt(p + 2);
    prev[p] = head.has(key) ? head.get(key) : -1;
    head.set(key, p);
  };
  const find = (p) => {
    let bl = 0, bd = 0, j = prev[p], c = 0;
    const ml = Math.min(MAX, n - p);
    while (j >= 0 && p - j <= WIN && c++ < chainLimit) {
      if (src.charCodeAt(j + bl) === src.charCodeAt(p + bl)) {
        let l = 0;
        while (l < ml && src.charCodeAt(j + l) === src.charCodeAt(p + l)) l++;
        if (l > bl) { bl = l; bd = p - j; if (l === ml) break; }
      }
      j = prev[j];
    }
    return bl >= 3 ? [bd, bl] : null;
  };
  let i = 0;
  while (i < n) {
    insert(i);
    const m = find(i);
    let ul = 0, ud = 0;
    if (m) {
      ul = m[1]; ud = m[0];
      if (ul < MAX && i + 1 < n) {
        insert(i + 1);
        const m2 = find(i + 1);
        if (m2 && m2[1] > ul) { put(0, 1); put(src.charCodeAt(i), 7); i++; ul = m2[1]; ud = m2[0]; }
      }
    }
    if (ul) {
      put(1, 1); put(ud - 1, DB); put(ul - 3, LB);
      for (let k = 1; k < ul; k++) insert(i + k);
      i += ul;
    } else {
      put(0, 1); put(src.charCodeAt(i), 7); i++;
    }
  }
  if (bit) bytes.push(cur);
  return bytes.length;
}

const src = fs.readFileSync(process.argv[2] || 'watch-os/src/bandforge_os.min.js', 'utf8');
for (const [db, lb, ch] of [[12,4,128],[13,4,128],[14,4,128],[12,5,128],[11,5,256],[13,5,256],[14,5,256],[12,6,256]]) {
  const n = encode(src, db, lb, ch);
  console.log(`db${db} lb${lb} chain${ch}: ${n} (${(100*n/src.length).toFixed(1)}%) b64 ${Math.ceil(n/3)*4}`);
}
