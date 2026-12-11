/**
 * BandForge .bin validator.
 *
 * The Mi Band 8 Vela bundle is a fixed-size firmware image. Only the JavaScript
 * slot may be rewritten (by the Android/desktop patcher, never by this read-only
 * website), so every BandForge-built bundle is checked against the same byte
 * contract the patcher and the desktop tools enforce:
 *
 *   size         638121 bytes
 *   magic        uint32 little-endian at 0x00 = 0x1234A55A
 *   trailer      0x2F6BD..0x2F6C0 = 44 1E 00
 *   JS slot      0x2CF56..0x2F6BD = 10087 bytes, pure ASCII, space padded
 *   tokens       7 BANDFORGE_<NAME>_JSON markers, each immediately followed by []
 *
 * This module is dependency-free and works in browsers and Node (>= 18).
 */

export const BIN_SIZE = 638121;
export const MAGIC = 0x1234a55a;
export const TRAILER_OFFSET = 0x2f6bd;
export const TRAILER_BYTES = Object.freeze([0x44, 0x1e, 0x00]);
export const JS_SLOT_START = 0x2cf56;
export const JS_SLOT_END = 0x2f6bd;
export const JS_SLOT_BYTES = JS_SLOT_END - JS_SLOT_START;
export const JSON_TOKENS = Object.freeze(['GMAIL', 'CHAT', 'TASKS', 'NOTES', 'CAL', 'MUSIC', 'DRAFT']);

const TOKEN_RE = /BANDFORGE_([A-Z0-9_]+)_JSON/g;
const TOKEN_ARRAY_RE = /^(?:\*\/)?[ ]*\[[ ]*\]/;

/** Check that no NUL byte (0x00) exists in the JS slot range 0x2CF56..0x2F6BD. */
export function checkNoNul(bytes) {
  const slot = bytes.subarray(0x2cf56, 0x2f6bd);
  const bad = slot.findIndex((b) => b === 0);
  return check(
    'js-no-nul',
    'Zero NUL bytes in 0x2CF56..0x2F6BD',
    bad === -1,
    bad === -1
      ? 'no zero bytes in JS slot'
      : 'found zero byte 0x00 at slot offset ' + bad + ' (0x' + bad.toString(16).padStart(4, '0') + ')'
  );
}

/** Convert any ArrayBuffer / typed-array view into a Uint8Array. */
export function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('Expected an ArrayBuffer, Uint8Array, or Buffer.');
}

/** Decode a byte range as Latin-1 so byte positions stay 1:1 with characters. */
export function bytesToAscii(bytes) {
  const view = toBytes(bytes);
  const chunk = 0x8000;
  let out = '';
  for (let i = 0; i < view.length; i += chunk) {
    out += String.fromCharCode.apply(null, view.subarray(i, Math.min(i + chunk, view.length)));
  }
  return out;
}

function check(id, label, ok, detail) {
  return { id, label, ok: Boolean(ok), detail: String(detail) };
}

function firstNonAscii(bytes) {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] < 0x20 || bytes[i] > 0x7e) return i;
  }
  return -1;
}

/**
 * Validate the JS slot on its own.
 * @param {ArrayBuffer|Uint8Array} slotBytes
 * @param {number} limit maximum payload size in bytes
 */
export function validateJsSlot(slotBytes, limit = JS_SLOT_BYTES) {
  const bytes = toBytes(slotBytes);
  const checks = [];
  const max = Number.isFinite(limit) ? limit : JS_SLOT_BYTES;

  checks.push(
    check(
      'js-size',
      'JS payload fits the 10,087-byte slot',
      bytes.length <= max,
      bytes.length + ' / ' + max + ' bytes'
    )
  );

  const bad = firstNonAscii(bytes);
  checks.push(
    check(
      'js-ascii',
      'JS slot is pure ASCII (0x20-0x7E) and space padded',
      bad === -1,
      bad === -1 ? 'all ' + bytes.length + ' bytes printable' : 'non-ASCII byte 0x' + bytes[bad].toString(16).padStart(2, '0') + ' at slot offset ' + bad
    )
  );

  const text = bytesToAscii(bytes);
  const names = [];
  const follows = [];
  TOKEN_RE.lastIndex = 0;
  let match = TOKEN_RE.exec(text);
  while (match) {
    names.push(match[1]);
    follows.push(TOKEN_ARRAY_RE.test(text.slice(match.index + match[0].length)));
    match = TOKEN_RE.exec(text);
  }

  const expected = [...JSON_TOKENS];
  const unique = [...new Set(names)];
  const missing = expected.filter((name) => !unique.includes(name));
  const unexpected = unique.filter((name) => !expected.includes(name));
  const duplicates = unique.filter((name) => names.filter((n) => n === name).length > 1);
  const tokenOk = names.length === expected.length && missing.length === 0 && unexpected.length === 0 && duplicates.length === 0;
  const tokenDetail = tokenOk
    ? expected.length + ' tokens: ' + expected.join(', ')
    : [
        names.length + ' found',
        missing.length ? 'missing ' + missing.join(', ') : '',
        unexpected.length ? 'unexpected ' + unexpected.join(', ') : '',
        duplicates.length ? 'duplicated ' + duplicates.join(', ') : ''
      ]
        .filter(Boolean)
        .join('; ');

  checks.push(check('js-tokens', 'Seven BANDFORGE_*_JSON tokens present', tokenOk, tokenDetail));

  const badFollow = names.filter((name, index) => !follows[index]);
  checks.push(
    check(
      'js-token-arrays',
      'Every token is followed by an empty [] array',
      names.length > 0 && badFollow.length === 0,
      badFollow.length ? 'not followed by []: ' + badFollow.join(', ') : names.length + ' / ' + names.length + ' tokens keep []'
    )
  );

  return {
    ok: checks.every((entry) => entry.ok),
    checks,
    tokens: names,
    bytes: bytes.length
  };
}

/**
 * Full binary validation.
 * @param {ArrayBuffer|Uint8Array} input
 * @param {{jsLimit?: number}} [options]
 */
export function validateBin(input, options = {}) {
  const bytes = toBytes(input);
  const checks = [];

  checks.push(
    check(
      'size',
      'File is exactly 638,121 bytes',
      bytes.length === BIN_SIZE,
      bytes.length.toLocaleString('en-US') + ' bytes (expected ' + BIN_SIZE.toLocaleString('en-US') + ')'
    )
  );

  const magic = bytes.length >= 4 ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) : null;
  checks.push(
    check(
      'magic',
      'Header magic is 0x1234A55A',
      magic === MAGIC,
      magic === null ? 'file is shorter than 4 bytes' : '0x' + magic.toString(16).toUpperCase().padStart(8, '0')
    )
  );

  const trailer = [bytes[TRAILER_OFFSET], bytes[TRAILER_OFFSET + 1], bytes[TRAILER_OFFSET + 2]];
  const trailerOk =
    bytes.length >= TRAILER_OFFSET + 3 &&
    trailer[0] === TRAILER_BYTES[0] &&
    trailer[1] === TRAILER_BYTES[1] &&
    trailer[2] === TRAILER_BYTES[2];
  checks.push(
    check(
      'trailer',
      'Trailer at 0x2F6BD is 44 1E 00',
      trailerOk,
      bytes.length >= TRAILER_OFFSET + 3
        ? trailer.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')
        : 'file ends before 0x2F6BD'
    )
  );

  const slotEnd = Math.min(JS_SLOT_END, bytes.length);
  const slot = bytes.subarray(JS_SLOT_START, Math.max(JS_SLOT_START, slotEnd));
  const slotResult = validateJsSlot(slot, options.jsLimit ?? JS_SLOT_BYTES);

  checks.push(...slotResult.checks);
  if (bytes.length >= JS_SLOT_END) {
    checks.push(checkNoNul(bytes));
  } else {
    checks.push(
      check(
        'js-no-nul',
        'Zero NUL bytes in 0x2CF56..0x2F6BD',
        false,
        'file ends before 0x2F6BD'
      )
    );
  }

  return {
    ok: checks.every((entry) => entry.ok),
    size: bytes.length,
    magic,
    checks,
    tokens: slotResult.tokens
  };
}

/** SHA-256 as lowercase hex using Web Crypto (browser and Node 18+). */
export async function sha256Hex(input) {
  const bytes = toBytes(input);
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) {
    throw new Error('Web Crypto is unavailable. Open the site on HTTPS or localhost.');
  }
  const digest = await subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const BINARY_CONTRACT = Object.freeze({
  size: BIN_SIZE,
  magic: '0x1234A55A',
  trailerOffset: '0x2F6BD',
  trailerBytes: '44 1E 00',
  slotStart: '0x2CF56',
  slotEnd: '0x2F6BD',
  slotBytes: JS_SLOT_BYTES,
  deepLink: 'bandforge://install?id='
});
