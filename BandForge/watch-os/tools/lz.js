#!/usr/bin/env node
/*
 * lz.js -- ASCII-safe LZ string codec used by the BDFOS build.
 *
 * The watch runtime only guarantees ES5 plus `eval`, so the BDFOS payload is
 * stored as LZ-compressed base64 and expanded at boot. This module is the
 * build-side encoder plus a reference decoder; build.js embeds a compact
 * decoder with the same bit format.
 */
'use strict';

const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';

function compressToBase64(input) {
  return _compress(input, 6, (i) => ALPHA.charAt(i));
}

function compressToUint8Array(input) {
  const out = _compress(input, 8, (i) => String.fromCharCode(i));
  const buf = Buffer.alloc(out.length);
  for (let i = 0; i < out.length; i++) buf[i] = out.charCodeAt(i);
  return buf;
}

function _compress(uncompressed, bitsPerChar, getCharFromInt) {
  if (uncompressed == null) return '';
  let i, value;
  const dictionary = Object.create(null);
  const dictionaryToCreate = Object.create(null);
  let c = '';
  let wc = '';
  let w = '';
  let enlargeIn = 2;
  let dictSize = 3;
  let numBits = 2;
  const data = [];
  let dataVal = 0;
  let dataPosition = 0;

  const writeBit = (bit) => {
    dataVal = (dataVal << 1) | bit;
    if (dataPosition === bitsPerChar - 1) {
      dataPosition = 0;
      data.push(getCharFromInt(dataVal));
      dataVal = 0;
    } else {
      dataPosition++;
    }
  };

  const writeBits = (n, bits) => {
    for (let k = 0; k < bits; k++) {
      writeBit(n & 1);
      n = n >> 1;
    }
  };

  const bump = () => {
    enlargeIn--;
    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }
  };

  const emitW = () => {
    if (Object.prototype.hasOwnProperty.call(dictionaryToCreate, w)) {
      const code = w.charCodeAt(0);
      if (code < 256) {
        writeBits(0, numBits);
        writeBits(code, 8);
      } else {
        writeBits(1, numBits);
        writeBits(code, 16);
      }
      bump();
      delete dictionaryToCreate[w];
    } else {
      writeBits(dictionary[w], numBits);
    }
    bump();
  };

  for (i = 0; i < uncompressed.length; i++) {
    c = uncompressed.charAt(i);
    if (!Object.prototype.hasOwnProperty.call(dictionary, c)) {
      dictionary[c] = dictSize++;
      dictionaryToCreate[c] = true;
    }
    wc = w + c;
    if (Object.prototype.hasOwnProperty.call(dictionary, wc)) {
      w = wc;
    } else {
      emitW();
      dictionary[wc] = dictSize++;
      w = String(c);
    }
  }
  if (w !== '') emitW();

  /* end marker = 2 */
  value = 2;
  for (i = 0; i < numBits; i++) {
    writeBit(value & 1);
    value = value >> 1;
  }

  /* flush */
  for (;;) {
    dataVal = dataVal << 1;
    if (dataPosition === bitsPerChar - 1) {
      data.push(getCharFromInt(dataVal));
      break;
    }
    dataPosition++;
  }
  return data.join('');
}

/* reference decoder, mirrors the compact one embedded in the watch bundle */
function decompressFromBase64(input) {
  if (input == null) return '';
  if (input === '') return null;
  return _decompress(input.length, 32, (index) => ALPHA.indexOf(input.charAt(index)));
}

function _decompress(length, resetValue, getNextValue) {
  const dictionary = [];
  let enlargeIn = 4;
  let dictSize = 4;
  let numBits = 3;
  let entry = '';
  const result = [];
  let i, w, bits, power, resb;
  const data = { val: getNextValue(0), position: resetValue, index: 1 };

  const read = () => {
    let v = 0;
    let p = 1;
    const max = Math.pow(2, numBits);
    while (p !== max) {
      resb = data.val & data.position;
      data.position >>= 1;
      if (data.position === 0) {
        data.position = resetValue;
        data.val = getNextValue(data.index++);
      }
      v |= (resb > 0 ? 1 : 0) * p;
      p <<= 1;
    }
    return v;
  };

  const readRaw = (width) => {
    let v = 0;
    let p = 1;
    const max = Math.pow(2, width);
    while (p !== max) {
      resb = data.val & data.position;
      data.position >>= 1;
      if (data.position === 0) {
        data.position = resetValue;
        data.val = getNextValue(data.index++);
      }
      v |= (resb > 0 ? 1 : 0) * p;
      p <<= 1;
    }
    return v;
  };

  for (i = 0; i < 3; i++) dictionary[i] = i;

  bits = readRaw(2);
  if (bits === 0) {
    entry = String.fromCharCode(readRaw(8));
  } else if (bits === 1) {
    entry = String.fromCharCode(readRaw(16));
  } else {
    return '';
  }
  dictionary[3] = entry;
  w = entry;
  result.push(entry);

  for (;;) {
    if (data.index > length) return '';
    bits = readRaw(numBits);
    if (bits === 0) {
      entry = String.fromCharCode(readRaw(8));
      dictionary[dictSize++] = entry;
      bits = dictSize - 1;
      enlargeIn--;
    } else if (bits === 1) {
      entry = String.fromCharCode(readRaw(16));
      dictionary[dictSize++] = entry;
      bits = dictSize - 1;
      enlargeIn--;
    } else if (bits === 2) {
      return result.join('');
    }
    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }
    if (dictionary[bits] !== undefined) {
      entry = dictionary[bits];
    } else if (bits === dictSize) {
      entry = w + w.charAt(0);
    } else {
      return null;
    }
    result.push(entry);
    dictionary[dictSize++] = w + entry.charAt(0);
    enlargeIn--;
    w = entry;
    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }
  }
}

module.exports = { compressToBase64, decompressFromBase64, compressToUint8Array };
