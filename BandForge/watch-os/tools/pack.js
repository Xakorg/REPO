#!/usr/bin/env node
/*
 * pack.js -- BDFOS payload packer.
 *
 * The watch JS slot is 10,087 bytes, so the app source is stored as
 * base85-encoded LZSS and expanded with eval() at boot.
 *
 * LZSS stream (LSB-first bits):
 *   u8[3]    uncompressed length, big endian
 *   item     1 bit : 0 = literal, 1 = match
 *   literal  7 bits: ASCII code
 *   match   db bits: distance - 1
 *           lb bits: length - 3
 *
 * The parser is a dynamic program over bit costs, which beats greedy
 * matching by 2-4% on JS source.
 */
'use strict';

/* 85 printable characters; quotes, ampersand, angle brackets and the
 * backslash are excluded so the payload is safe inside a JS string. */
const ALPHA = (() => {
  const skip = { 34: 1, 38: 1, 39: 1, 60: 1, 62: 1, 92: 1 };
  let s = '';
  for (let c = 33; c < 127; c++) if (!skip[c]) s += String.fromCharCode(c);
  return s.slice(0, 85);
})();

function parse(src, db, lb, chainLimit) {
  const n = src.length;
  const MIN = 3;
  const MAX = (1 << lb) + 2;
  const WIN = 1 << db;
  const len = new Int32Array(n);
  const dist = new Int32Array(n);
  const head = new Map();
  const prev = new Int32Array(n).fill(-1);

  for (let i = 0; i < n; i++) {
    if (i + 2 < n) {
      const key = src.charCodeAt(i) + ',' + src.charCodeAt(i + 1) + ',' + src.charCodeAt(i + 2);
      prev[i] = head.has(key) ? head.get(key) : -1;
      head.set(key, i);
    }
    let bl = 0;
    let bd = 0;
    let j = prev[i];
    let c = 0;
    const ml = Math.min(MAX, n - i);
    while (j >= 0 && i - j <= WIN && c++ < chainLimit) {
      if (src.charCodeAt(j + bl) === src.charCodeAt(i + bl)) {
        let l = 0;
        while (l < ml && src.charCodeAt(j + l) === src.charCodeAt(i + l)) l++;
        if (l > bl) {
          bl = l;
          bd = i - j;
          if (l === ml) break;
        }
      }
      j = prev[j];
    }
    if (bl >= MIN) {
      len[i] = bl;
      dist[i] = bd;
    }
  }

  const litCost = 8;
  const matchCost = 1 + db + lb;
  const cost = new Float64Array(n + 1);
  const pick = new Uint8Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let best = litCost + cost[i + 1];
    let pl = 0;
    const ml = len[i];
    for (let l = MIN; l <= ml; l++) {
      const v = matchCost + cost[i + l];
      if (v < best) {
        best = v;
        pl = l;
      }
    }
    cost[i] = best;
    pick[i] = pl;
  }

  const bytes = [(n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  let cur = 0;
  let bit = 0;
  const put = (v, cnt) => {
    for (let k = 0; k < cnt; k++) {
      if (v & (1 << k)) cur |= 1 << bit;
      if (++bit === 8) {
        bytes.push(cur);
        cur = 0;
        bit = 0;
      }
    }
  };

  let i = 0;
  while (i < n) {
    const l = pick[i];
    if (l) {
      put(1, 1);
      put(dist[i] - 1, db);
      put(l - MIN, lb);
      i += l;
    } else {
      put(0, 1);
      put(src.charCodeAt(i), 7);
      i++;
    }
  }
  if (bit) bytes.push(cur);
  return Buffer.from(bytes);
}

function unpack(buf, db, lb) {
  const n = (buf[0] << 16) | (buf[1] << 8) | buf[2];
  let p = 3;
  let bit = 0;
  let out = '';
  const get = (cnt) => {
    let v = 0;
    for (let k = 0; k < cnt; k++) {
      v |= ((buf[p] >> bit) & 1) << k;
      if (++bit === 8) {
        bit = 0;
        p++;
      }
    }
    return v;
  };
  while (out.length < n) {
    if (get(1)) {
      const d = get(db) + 1;
      const l = get(lb) + 3;
      for (let k = 0; k < l; k++) out += out.charAt(out.length - d);
    } else {
      out += String.fromCharCode(get(7));
    }
  }
  return out;
}

function encode85(buf) {
  let out = '';
  for (let i = 0; i < buf.length; i += 4) {
    const a = buf[i];
    const b = i + 1 < buf.length ? buf[i + 1] : 0;
    const c = i + 2 < buf.length ? buf[i + 2] : 0;
    const d = i + 3 < buf.length ? buf[i + 3] : 0;
    let v = ((a * 256 + b) * 256 + c) * 256 + d;
    let s = '';
    for (let k = 0; k < 5; k++) {
      s = ALPHA.charAt(v % 85) + s;
      v = Math.floor(v / 85);
    }
    out += s;
  }
  return out;
}

function decode85(s) {
  const bytes = [];
  for (let i = 0; i + 4 < s.length; i += 5) {
    let v = 0;
    for (let k = 0; k < 5; k++) {
      const c = ALPHA.indexOf(s.charAt(i + k));
      if (c < 0) return Buffer.from(bytes);
      v = v * 85 + c;
    }
    bytes.push(Math.floor(v / 16777216) & 255, Math.floor(v / 65536) & 255, Math.floor(v / 256) & 255, v & 255);
  }
  return Buffer.from(bytes);
}

module.exports = { ALPHA, parse, unpack, encode85, decode85 };

if (require.main === module) {
  const fs = require('fs');
  const src = fs.readFileSync(__dirname + '/../src/bandforge_os.js', 'utf8')
    .split('\n').filter((l) => l.indexOf('BANDFORGE_') < 0).join('\n');
  const U = require('uglify-js');
  const r = U.minify(src, {
    compress: { passes: 10, toplevel: true, inline: true, unsafe: true, unsafe_comps: true,
      unsafe_math: true, collapse_vars: true, reduce_vars: true, sequences: true, dead_code: true,
      booleans: true, conditionals: true, evaluate: true, hoist_funs: true, hoist_vars: true,
      if_return: true, join_vars: true, loops: true, properties: true, side_effects: true, unused: true },
    mangle: { toplevel: true },
    output: { ascii_only: true }
  });
  if (r.error) throw r.error;
  console.log('minified', r.code.length);
  for (const [db, lb] of [[11, 4], [12, 4], [13, 4], [14, 4], [11, 5], [12, 5], [13, 5], [14, 5], [12, 6], [13, 6]]) {
    const buf = parse(r.code, db, lb, 256);
    const b85 = encode85(buf);
    const back = unpack(decode85(b85), db, lb);
    console.log(`db${db} lb${lb}: ${buf.length} b85 ${b85.length} ok ${back === r.code} final ${212 + 545 + b85.length}`);
  }
}
