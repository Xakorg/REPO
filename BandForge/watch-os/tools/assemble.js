#!/usr/bin/env node
/* assemble.js -- minify, pack and wrap the BDFOS watch bundle. */
'use strict';
const fs = require('fs');
const path = require('path');
const U = require('uglify-js');
const Z = require('./pack.js');

const DB = 13;
const LB = 4;
const SLOT = 10087;
const SRC = path.join(__dirname, '..', 'src', 'bandforge_os.js');

function assemble(srcFile, opts) {
  const src = fs.readFileSync(srcFile || SRC, 'utf8');
  const lines = src.split(/\r?\n/);
  const tokenLine = lines.filter((l) => l.indexOf('BANDFORGE_') >= 0).join('').trim();
  const body = lines.filter((l) => l.indexOf('BANDFORGE_') < 0).join('\n');
  if (!/BANDFORGE_[A-Z]+_JSON/.test(tokenLine)) throw new Error('no token declarations');
  if (/BANDFORGE_[A-Z]+_JSON/.test(body)) throw new Error('token leaked into payload');

  const r = U.minify(body, {
    compress: {
      passes: 10, toplevel: true, inline: true, unsafe: true, unsafe_comps: true,
      unsafe_math: true, collapse_vars: true, reduce_vars: true, sequences: true,
      dead_code: true, booleans: true, conditionals: true, evaluate: true,
      hoist_funs: true, hoist_vars: true, if_return: true, join_vars: true,
      loops: true, properties: true, side_effects: true, unused: true
    },
    mangle: { toplevel: true },
    output: { ascii_only: true, comments: false }
  });
  if (r.error) throw r.error;

  /* plain mode: a single minified line, exactly like the stock slot, so a
   * diagnostic app can run without the eval/Base85 loader */
  if (opts && opts.plain) {
    const final = tokenLine + r.code;
    return {
      final,
      tokenLine,
      loader: '',
      tail: '',
      b85: '',
      minified: r.code,
      packed: Buffer.alloc(0),
      sizes: {
        tokens: tokenLine.length,
        minified: r.code.length,
        final: final.length,
        headroom: SLOT - final.length
      }
    };
  }

  const packed = Z.parse(r.code, DB, LB, 256);
  const b85 = Z.encode85(packed);
  const back = Z.unpack(Z.decode85(b85), DB, LB);
  if (back !== r.code) throw new Error('roundtrip failed');

  const loader =
    'function L(s){var A="' + Z.ALPHA + '",B="",i,j,v,n,o="",p=3,t=0,' +
    'g=function(k){var x=0;for(j=0;j<k;j++){x|=((B.charCodeAt(p)>>t)&1)<<j;if(++t==8){t=0;p++}}return x};' +
    'for(i=0;i<s.length;i+=5){for(v=j=0;j<5;j++)v=v*85+A.indexOf(s.charAt(i+j));' +
    'B+=String.fromCharCode(v>>24&255,v>>16&255,v>>8&255,v&255)}' +
    'n=(B.charCodeAt(0)<<16)|(B.charCodeAt(1)<<8)|B.charCodeAt(2);' +
    'while(o.length<n){if(g(1)){var d=g(' + DB + ')+1,l=g(' + LB + ')+3;for(j=0;j<l;j++)o+=o.charAt(o.length-d)}' +
    'else o+=String.fromCharCode(g(7))}return o}';

  /* one physical line: the slot must contain only 0x20-0x7E */
  const tail = 'eval(L("' + b85 + '"));';
  const final = tokenLine + loader + tail;

  return {
    final,
    tokenLine,
    loader,
    tail,
    b85,
    minified: r.code,
    packed,
    sizes: {
      tokens: tokenLine.length,
      minified: r.code.length,
      packed: packed.length,
      base85: b85.length,
      loader: loader.length,
      final: final.length,
      headroom: SLOT - final.length
    }
  };
}

module.exports = { assemble, DB, LB, SLOT };
