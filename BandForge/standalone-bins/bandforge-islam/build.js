#!/usr/bin/env node
/*
 * build.js -- BandForge Islam standalone container (BFQ1).
 *
 *   node standalone-bins/bandforge-islam/build.js
 *
 * Writes out/bandforge_islam.bin: the proven 638,121-byte base prefix with
 * the Islam JS in the 10,087-byte slot, then the BFQ1 Quran resource section
 * (quran_pack.bin) appended byte-for-byte. Nothing before byte 638,121
 * moves, so the legacy layout is a strict prefix of this container.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { assemble } = require(path.join(__dirname, '..', '..', 'watch-os', 'tools', 'assemble.js'));

const HERE = __dirname;
const ROOT = path.join(HERE, '..', '..');
const BASE = path.join(ROOT, 'watch-os', 'base.bin');
const JS = path.join(HERE, 'app.js');
const PACK = path.join(ROOT, 'watch-os', 'quran', 'quran_pack.bin');
const OUT = path.join(HERE, 'out', 'bandforge_islam.bin');

const MAGIC = 0x1234a55a;
const SIZE = 638121;
const JS_OFF = 0x2cf56;
const SLOT = 10087;
const TRAILER = 0x2f6bd;
const CEILING = 1500000;

function fail(msg) {
  console.error('FAIL ' + msg);
  process.exit(1);
}

function main() {
  const base = fs.readFileSync(BASE);
  if (base.length !== SIZE) fail('base is ' + base.length + ' bytes');
  if (base.readUInt32LE(0) !== MAGIC) fail('base magic');
  if (base.slice(TRAILER, TRAILER + 3).toString('hex') !== '441e00') fail('base trailer');

  if (!fs.existsSync(PACK)) fail('missing ' + PACK + ' -- run node watch-os/tools/build_quran_pack.js first');
  const section = fs.readFileSync(PACK);
  if (section.slice(0, 4).toString('ascii') !== 'BFQ1') fail('quran_pack.bin is not BFQ1');

  /* minify + LZSS + base85, same pipeline as the main BDFOS bundle.
   * The standalone Islam app does not carry the seven BANDFORGE tokens:
   * it is its own container, so the token line is omitted here. */
  const srcText = fs.readFileSync(JS, 'utf8');
  const hasTokens = /BANDFORGE_[A-Z]+_JSON/.test(srcText);
  let assembled;
  if (hasTokens) {
    assembled = assemble(JS);
  } else {
    /* standalone: minify and pack without the token declarations */
    const U = require('uglify-js');
    const Z = require(path.join(ROOT, 'watch-os', 'tools', 'pack.js'));
    const { DB, LB } = require(path.join(ROOT, 'watch-os', 'tools', 'assemble.js'));
    const r = U.minify(srcText, {
      compress: { passes: 10, toplevel: true, inline: true, unsafe: true, unsafe_comps: true, unsafe_math: true, collapse_vars: true, reduce_vars: true, sequences: true, dead_code: true, booleans: true, conditionals: true, evaluate: true, hoist_funs: true, hoist_vars: true, if_return: true, join_vars: true, loops: true, properties: true, side_effects: true, unused: true },
      mangle: { toplevel: true },
      output: { ascii_only: true, comments: false }
    });
    if (r.error) fail('minify: ' + r.error.message);
    const packedBytes = Z.parse(r.code, DB, LB, 256);
    const b85 = Z.encode85(packedBytes);
    const back = Z.unpack(Z.decode85(b85), DB, LB);
    if (back !== r.code) fail('roundtrip failed');
    const loader =
      'function L(s){var A="' + Z.ALPHA + '",B="",i,j,v,n,o="",p=3,t=0,' +
      'g=function(k){var x=0;for(j=0;j<k;j++){x|=((B.charCodeAt(p)>>t)&1)<<j;if(++t==8){t=0;p++}}return x};' +
      'for(i=0;i<s.length;i+=5){for(v=j=0;j<5;j++)v=v*85+A.indexOf(s.charAt(i+j));' +
      'B+=String.fromCharCode(v>>24&255,v>>16&255,v>>8&255,v&255)}' +
      'n=(B.charCodeAt(0)<<16)|(B.charCodeAt(1)<<8)|B.charCodeAt(2);' +
      'while(o.length<n){if(g(1)){var d=g(' + DB + ')+1,l=g(' + LB + ')+3;for(j=0;j<l;j++)o+=o.charAt(o.length-d)}' +
      'else o+=String.fromCharCode(g(7))}return o}';
    const final = loader + 'eval(L("' + b85 + '"));';
    assembled = { final, minified: r.code, sizes: { final: final.length, minified: r.code.length, packed: packedBytes.length } };
  }
  if (assembled.sizes.final > SLOT) fail('packed JS ' + assembled.sizes.final + ' > slot ' + SLOT);
  const packed = Buffer.from(assembled.final, 'ascii');

  const buf = Buffer.from(base);
  packed.copy(buf, JS_OFF);
  buf.fill(0x20, JS_OFF + packed.length, JS_OFF + SLOT);

  const out = Buffer.concat([buf, section]);
  if (out.length >= CEILING) fail('container ' + out.length + ' B hits the partition ceiling');

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, out);

  console.log('JS      ' + packed.length + '/' + SLOT + ' (minified ' + assembled.sizes.minified + ' B, packed ' + assembled.sizes.packed + ' B)');
  console.log('BFQ1    ' + section.length + ' B section');
  console.log('wrote   standalone-bins/bandforge-islam/out/bandforge_islam.bin (' + out.length + ' B)');
}

if (require.main === module) main();
module.exports = { main };
