#!/usr/bin/env node
/* contact.js -- renders watch-os/art/* into a PNG contact sheet for review. */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ART = path.join(__dirname, '..', 'art');
const ORDER = ['Info.bin', 'up.bin', 'down.bin', 'left.bin', 'right.bin', 'n_2.bin', 'n_1024.bin',
  'n_16.bin', 'n_32.bin', 'n_64.bin', 'n_128.bin', 'n_256.bin', 'n_512.bin', 'n_2048.bin',
  'R_67.bin', 'return.bin', 'over.bin', 'reset.bin'];

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', (() => { const b = Buffer.alloc(13); b.writeUInt32BE(w, 0); b.writeUInt32BE(h, 4); b[8] = 8; b[9] = 6; return b; })()),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const W = 780;
const H = 440;
const out = Buffer.alloc(W * H * 4);
for (let i = 0; i < W * H; i++) {
  out[i * 4] = 11; out[i * 4 + 1] = 15; out[i * 4 + 2] = 14; out[i * 4 + 3] = 255;
}

function put(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= W || y >= H || a === 0) return;
  const i = (y * W + x) * 4;
  const f = a / 255;
  out[i] = r * f + out[i] * (1 - f);
  out[i + 1] = g * f + out[i + 1] * (1 - f);
  out[i + 2] = b * f + out[i + 2] * (1 - f);
  out[i + 3] = 255;
}

function draw(name, dstX, dstY, scale) {
  const buf = fs.readFileSync(path.join(ART, name));
  let w, h, bgra;
  if (name === 'bg.bin') {
    w = 192; h = 490; bgra = false;
  } else if (name === 'over.bin') {
    w = 166; h = 37; bgra = true;
  } else if (name === 'reset.bin') {
    w = 102; h = 60; bgra = true;
  } else if (name === 'return.bin') {
    w = 51; h = 68; bgra = true;
  } else if (name === 'n_64.bin' || name === 'n_512.bin') {
    w = 21; h = 42; bgra = true;
  } else if (name === 'R_67.bin' || name.indexOf('n_') === 0) {
    w = 42; h = 42; bgra = true;
  } else {
    w = 44; h = 44; bgra = true;
  }
  for (let y = 0; y < h * scale; y++) {
    for (let x = 0; x < w * scale; x++) {
      const sx = (x / scale) | 0;
      const sy = (y / scale) | 0;
      let r, g, b, a;
      if (bgra) {
        const i = (sy * w + sx) * 4;
        b = buf[i]; g = buf[i + 1]; r = buf[i + 2]; a = buf[i + 3];
      } else {
        const v = buf.readUInt16LE((sy * w + sx) * 2);
        r = ((v >> 11) & 31) * 255 / 31;
        g = ((v >> 5) & 63) * 255 / 63;
        b = (v & 31) * 255 / 31;
        a = 255;
      }
      put(dstX + x, dstY + y, r, g, b, a);
    }
  }
}

/* background half scale */
draw('bg.bin', 20, 90, 0.5);

let x = 150;
let y = 70;
let row = 0;
for (const name of ORDER) {
  if (row === 7) { row = 0; x = 150; y += 130; }
  const scale = name === 'over.bin' ? 1 : name === 'reset.bin' ? 1 : name === 'return.bin' ? 1.4 : 2;
  draw(name, x, y, scale);
  x += name === 'over.bin' ? 190 : name === 'reset.bin' ? 120 : 66;
  row++;
}

fs.writeFileSync(path.join(__dirname, '..', 'contact.png'), png(W, H, out));
console.log('watch-os/contact.png', W + 'x' + H);
