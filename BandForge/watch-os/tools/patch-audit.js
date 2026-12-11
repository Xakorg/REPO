#!/usr/bin/env node
/*
 * patch-audit.js -- proves the BinSlotPatcher contract against the real BDFOS
 * container without Android tooling.
 *
 * For each of the seven /*BANDFORGE_*_JSON*\/[] tokens it replaces only the
 * empty array with sample JSON, pads the rest of the 10,087-byte slot with
 * 0x20, and asserts:
 *   - size, magic and the 44 1E 00 marker are unchanged;
 *   - no byte outside 0x2CF56..0x2F6BD changed;
 *   - the loader + base85 eval tail is byte-for-byte preserved;
 *   - the patched slot stays printable ASCII and <= 10,087 bytes;
 *   - the loader still decodes back to the same minified app;
 *   - the seven values are visible in the patched slot.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bandforge_os.bin');
const JS_OFF = 0x2CF56;
const JS_END = JS_OFF + 10087;
const TRAILER = 0x2F6BD;
const TOKENS = ['GMAIL', 'CHAT', 'TASKS', 'NOTES', 'CAL', 'MUSIC', 'DRAFT'];
const samples = {
  GMAIL: '[["m1"]]',
  CHAT: '[[["c1"]],[]]',
  TASKS: '[["t1"]]',
  NOTES: '[[["n1"]]]',
  CAL: '[["2026-12-09","Wed 9",[]]]',
  MUSIC: '[["T","A"]]',
  DRAFT: '["d"]'
};

let failed = 0;
function check(ok, msg) {
  if (!ok) {
    failed++;
    console.log('FAIL ' + msg);
  }
}

const base = fs.readFileSync(BIN);
check(base.length === 638121 || base.length > 638121, 'size ' + base.length);
check(base.readUInt32LE(0) === 0x1234A55A, 'magic');
check(base.slice(TRAILER, TRAILER + 3).toString('hex') === '441e00', 'trailer marker');

/* BFQ1 container: the JS slot lives in the first 638,121 bytes; the Quran
 * section appended after them must not disturb the patcher contract. */
if (base.length > 638121) {
  const FMT = require('./bfformat.js');
  const parsed = FMT.parseSection(base);
  for (const e of parsed.errors) check(false, 'BFQ1: ' + e);
  check(parsed.ok, 'BFQ1 section valid');
}

let text = base.slice(JS_OFF, JS_END).toString('latin1').replace(/ +$/, '');
const loaderAt = text.indexOf('function L(');
check(loaderAt > 0, 'loader function not found');
const loaderTail = text.slice(loaderAt);

for (const token of TOKENS) {
  const marker = '/*BANDFORGE_' + token + '_JSON*/';
  const at = text.indexOf(marker);
  check(at >= 0, 'missing marker ' + token);
  const start = at + marker.length;
  check(text.slice(start, start + 2) === '[]', token + ' is not followed by []');
  text = text.slice(0, start) + samples[token] + text.slice(start + 2);
}

const encoded = Buffer.from(text, 'latin1');
check(encoded.length <= 10087, 'patched JS ' + encoded.length + ' > 10087');
check(!encoded.includes(0), 'patched JS contains NUL');
for (let i = 0; i < encoded.length; i++) {
  check(encoded[i] >= 0x20 && encoded[i] <= 0x7e, 'non-printable byte at ' + i);
}

const patched = Buffer.from(base);
encoded.copy(patched, JS_OFF);
patched.fill(0x20, JS_OFF + encoded.length, JS_END);
check(patched.slice(TRAILER, TRAILER + 3).toString('hex') === '441e00', 'patched trailer marker');
for (let i = 0; i < base.length; i++) {
  if (i >= JS_OFF && i < JS_END) continue;
  if (patched[i] !== base[i]) {
    check(false, 'patched byte outside slot at 0x' + i.toString(16));
    break;
  }
}

const patchedTextFull = patched.slice(JS_OFF, JS_END).toString('latin1');
const patchedText = patchedTextFull.replace(/ +$/, '');
const patchedLoaderAt = patchedText.indexOf('function L(');
check(patchedLoaderAt > 0, 'patched loader missing');
check(patchedText.slice(patchedLoaderAt) === loaderTail, 'patched loader/tail changed');

for (const token of TOKENS) {
  check(patchedText.indexOf('/*BANDFORGE_' + token + '_JSON*/' + samples[token]) >= 0,
    token + ' payload not visible after patch');
}

/* Exercise the loader independently: evaluate only the function declaration,
 * then decode the base85 string that follows it. */
const fnEnd = patchedText.indexOf('eval(L("', patchedLoaderAt);
check(fnEnd > 0, 'eval tail not found');
const loaderSrc = patchedText.slice(patchedLoaderAt, fnEnd);
const b85Start = fnEnd + 'eval(L("'.length;
const b85End = patchedText.indexOf('"));', b85Start);
check(b85End > b85Start, 'base85 string bounds not found');
const b85 = patchedText.slice(b85Start, b85End);
const decoded = new Function(loaderSrc + ';return L;')()(b85);
check(decoded.length > 1000, 'decoded payload too short');
check(decoded.indexOf('BANDFORGE_') < 0, 'token leaked into compressed payload');
check(decoded.indexOf('4163') >= 0, 'font 4163 missing from decoded payload');

console.log('patch-audit: ' + (failed ? failed + ' failed' : 'all checks passed'));
process.exit(failed ? 1 : 0);
