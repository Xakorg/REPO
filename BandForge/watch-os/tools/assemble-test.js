#!/usr/bin/env node
/*
 * assemble-test.js -- build the BDFOS final JS and report slot usage.
 *
 * Layout of the generated file:
 *   var GA= (BANDFORGE_GMAIL_JSON comment) [], ... ;  <- Android patch tokens
 *   function L(s){...}                                 <- base85 + LZSS decoder
 *   eval(L("<base85 payload>"));
 *
 * The tokens stay outside the compressed payload so BinSlotPatcher can
 * replace `[]` in place without touching the compressor.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { assemble } = require('./assemble.js');

const r = assemble();
fs.writeFileSync(path.join(__dirname, '..', 'src', 'assembled.js'), r.final);
console.log('tokens      ', r.sizes.tokens);
console.log('minified    ', r.sizes.minified);
console.log('lzss        ', r.sizes.packed, (100 * r.sizes.packed / r.sizes.minified).toFixed(1) + '%');
console.log('base85      ', r.sizes.base85);
console.log('loader      ', r.sizes.loader);
console.log('FINAL       ', r.sizes.final);
console.log('headroom    ', r.sizes.headroom);
if (r.sizes.headroom < 0) process.exit(1);
