#!/usr/bin/env node
/*
 * lzss.js -- tiny bit-packed LZSS codec for the BDFOS watch bundle.
 *
 * Stream (LSB-first bits inside each byte):
 *   u8[3]      uncompressed length, big endian
 *   item      1 bit: 0 = literal, 1 = match
 *   literal   7 bits: ASCII code (source is pure ASCII)
 *   match     12 bits: distance-1, 4 bits: length-3
 *
 * The build base64-encodes the stream; the watch decoder is a few hundred
 * bytes of ES5 and only needs charCodeAt.
 */
'use strict';

const MIN_MATCH = 3;
const MAX_MATCH = 18;
const WINDOW = 8192;
const MAX_CHAIN = 128;

function compress(src) {
  const n = src.length;
  const head = new Map();
  const prev = new Int32Array(n);
  prev.fill(-1);
  const bytes = [(n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  let cur = 0;
  let bit = 0;

  const put = (value, count) => {
    for (let k = 0; k < count; k++) {
      if (value & (1 << k)) cur |= 1 << bit;
      if (++bit === 8) {
        bytes.push(cur);
        cur = 0;
        bit = 0;
      }
    }
  };

  const insert = (pos) => {
    if (pos + 2 >= n) return;
    const key = src.charCodeAt(pos) + ',' + src.charCodeAt(pos + 1) + ',' + src.charCodeAt(pos + 2);
    prev[pos] = head.has(key) ? head.get(key) : -1;
    head.set(key, pos);
  };

  const find = (pos) => {
    let bestLen = 0;
    let bestDist = 0;
    let j = prev[pos];
    let chain = 0;
    const maxLen = Math.min(MAX_MATCH, n - pos);
    while (j >= 0 && pos - j <= WINDOW && chain++ < MAX_CHAIN) {
      if (src.charCodeAt(j + bestLen) === src.charCodeAt(pos + bestLen)) {
        let l = 0;
        while (l < maxLen && src.charCodeAt(j + l) === src.charCodeAt(pos + l)) l++;
        if (l > bestLen) {
          bestLen = l;
          bestDist = pos - j;
          if (l === maxLen) break;
        }
      }
      j = prev[j];
    }
    return bestLen >= MIN_MATCH ? [bestDist, bestLen] : null;
  };

  let i = 0;
  while (i < n) {
    insert(i);
    const m = find(i);
    let useLen = 0;
    let useDist = 0;
    if (m) {
      useLen = m[1];
      useDist = m[0];
      if (useLen < MAX_MATCH && i + 1 < n) {
        insert(i + 1);
        const m2 = find(i + 1);
        if (m2 && m2[1] > useLen) {
          put(0, 1);
          put(src.charCodeAt(i), 7);
          i++;
          useLen = m2[1];
          useDist = m2[0];
        }
      }
    }
    if (useLen) {
      put(1, 1);
      put(useDist - 1, 13);
      put(useLen - MIN_MATCH, 4);
      for (let k = 1; k < useLen; k++) if (i + k < n) insert(i + k);
      i += useLen;
    } else {
      put(0, 1);
      put(src.charCodeAt(i), 7);
      i++;
    }
  }
  if (bit) bytes.push(cur);
  return Buffer.from(bytes);
}

function decompress(buf) {
  const n = (buf[0] << 16) | (buf[1] << 8) | buf[2];
  let p = 3;
  let bit = 0;
  let out = '';
  const get = (count) => {
    let v = 0;
    for (let k = 0; k < count; k++) {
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
      const dist = get(13) + 1;
      const len = get(4) + 3;
      for (let k = 0; k < len; k++) out += out.charAt(out.length - dist);
    } else {
      out += String.fromCharCode(get(7));
    }
  }
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(buf) {
  let out = '';
  for (let i = 0; i < buf.length; i += 3) {
    const a = buf[i];
    const b = i + 1 < buf.length ? buf[i + 1] : 0;
    const c = i + 2 < buf.length ? buf[i + 2] : 0;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < buf.length ? B64[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < buf.length ? B64[c & 63] : '=';
  }
  return out;
}

function fromBase64(s) {
  const out = Buffer.alloc((s.length / 4) * 3);
  let o = 0;
  let v = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '=') break;
    const d = B64.indexOf(c);
    if (d < 0) continue;
    v = (v << 6) | d;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (v >> bits) & 255;
    }
  }
  return out.subarray(0, o);
}

module.exports = { compress, decompress, toBase64, fromBase64 };
