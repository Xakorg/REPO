#!/usr/bin/env node
/**
 * BandForge web-store binary validator tests.
 *
 * Uses Node built-ins only:
 *   node tests/validate.test.js
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  BIN_SIZE,
  MAGIC,
  TRAILER_OFFSET,
  JS_SLOT_START,
  JS_SLOT_END,
  JS_SLOT_BYTES,
  JSON_TOKENS,
  validateBin,
  validateJsSlot,
  sha256Hex
} from '../public/js/validator.js';

const VALID_JS = [
  'var GA=/*BANDFORGE_GMAIL_JSON*/[],',
  'GC=/*BANDFORGE_CHAT_JSON*/[],',
  'GT=/*BANDFORGE_TASKS_JSON*/[],',
  'GN=/*BANDFORGE_NOTES_JSON*/[],',
  'GK=/*BANDFORGE_CAL_JSON*/[],',
  'GM=/*BANDFORGE_MUSIC_JSON*/[],',
  'GD=/*BANDFORGE_DRAFT_JSON*/[];'
].join('');

function makeBin({ size = BIN_SIZE, magic = MAGIC, trailer = [0x44, 0x1e, 0x00], js = VALID_JS } = {}) {
  const buf = Buffer.alloc(size, 0x20);
  if (size >= 4) buf.writeUInt32LE(magic >>> 0, 0);
  if (size >= TRAILER_OFFSET + 3) Buffer.from(trailer).copy(buf, TRAILER_OFFSET);
  if (size >= JS_SLOT_START) {
    const code = Buffer.from(js, 'ascii');
    code.copy(buf, JS_SLOT_START, 0, Math.min(code.length, JS_SLOT_END - JS_SLOT_START));
  }
  return buf;
}

function failedIds(result) {
  return result.checks.filter((entry) => !entry.ok).map((entry) => entry.id);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('accepts a synthetic 638121-byte bundle with magic, trailer, and seven tokens', () => {
  const result = validateBin(makeBin());
  assert.equal(result.ok, true, 'expected valid bundle: ' + JSON.stringify(failedIds(result)));
  assert.equal(result.size, 638121);
  assert.equal(result.magic, 0x1234a55a);
  assert.deepEqual([...result.tokens].sort(), [...JSON_TOKENS].sort());
  assert.equal(result.checks.length, 7);
  for (const entry of result.checks) assert.equal(entry.ok, true, entry.id + ': ' + entry.detail);
});

test('rejects a bundle that is one byte short', () => {
  const result = validateBin(makeBin({ size: BIN_SIZE - 1 }));
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('size'));
});

test('rejects a bundle that is one byte long', () => {
  const result = validateBin(makeBin({ size: BIN_SIZE + 1 }));
  assert.equal(result.ok, false);
  assert.deepEqual(failedIds(result), ['size']);
});

test('rejects a wrong header magic', () => {
  const result = validateBin(makeBin({ magic: 0xdeadbeef }));
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('magic'));
});

test('rejects a corrupted trailer', () => {
  const result = validateBin(makeBin({ trailer: [0x44, 0x1e, 0x01] }));
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('trailer'));
});

test('rejects a non-ASCII JS slot (UTF-8 emoji byte)', () => {
  const js = VALID_JS.slice(0, VALID_JS.length - 1) + String.fromCharCode(0xe2, 0x9c, 0x85) + ';';
  const result = validateBin(makeBin({ js }));
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('js-ascii'));
});

test('rejects a JS slot padded with NUL bytes instead of spaces', () => {
  const bin = makeBin();
  bin[JS_SLOT_START + 400] = 0x00;
  const result = validateBin(bin);
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('js-ascii'));
});

test('rejects an oversize JS payload', () => {
  const oversize = new Uint8Array(JS_SLOT_BYTES + 1).fill(0x41);
  const result = validateJsSlot(oversize, JS_SLOT_BYTES);
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('js-size'));
});

test('rejects JS that spills past the slot into the trailer', () => {
  const bin = makeBin();
  bin.writeUInt32LE(0x41414141, TRAILER_OFFSET - 4);
  bin[TRAILER_OFFSET] = 0x41;
  bin[TRAILER_OFFSET + 1] = 0x41;
  bin[TRAILER_OFFSET + 2] = 0x41;
  const result = validateBin(bin);
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('trailer'));
});

test('rejects a bundle missing one BANDFORGE token', () => {
  const js = VALID_JS.replace(',GD=/*BANDFORGE_DRAFT_JSON*/[]', '');
  const result = validateBin(makeBin({ js }));
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('js-tokens'));
});

test('rejects a token that is not followed by []', () => {
  const js = VALID_JS.replace('/*BANDFORGE_MUSIC_JSON*/[]', '/*BANDFORGE_MUSIC_JSON*/["track"]');
  const result = validateBin(makeBin({ js }));
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('js-token-arrays'));
});

test('rejects an unknown BANDFORGE token', () => {
  const js = VALID_JS.replace('/*BANDFORGE_DRAFT_JSON*/[]', '/*BANDFORGE_EXTRA_JSON*/[]');
  const result = validateBin(makeBin({ js }));
  assert.equal(result.ok, false);
  assert.ok(failedIds(result).includes('js-tokens'));
  assert.ok(failedIds(result).includes('js-token-arrays') === false, 'the unknown token still keeps []');
});

test('rejects a slot with non-ASCII bytes but otherwise valid tokens', () => {
  const result = validateBin(makeBin({ js: VALID_JS + String.fromCharCode(0x80) }));
  assert.equal(result.ok, false);
  assert.deepEqual(failedIds(result), ['js-ascii']);
});

test('SHA-256 matches Node crypto for the same bytes', async () => {
  const bytes = new TextEncoder().encode('BandForge 638121');
  const expected = createHash('sha256').update(bytes).digest('hex');
  assert.equal(await sha256Hex(bytes), expected);
});

let failures = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log('PASS  ' + name);
  } catch (error) {
    failures += 1;
    console.error('FAIL  ' + name);
    console.error('      ' + (error && error.message ? error.message : error));
  }
}

console.log('\n' + (tests.length - failures) + '/' + tests.length + ' validator tests passed');
if (failures) {
  process.exitCode = 1;
} else {
  console.log('Binary contract: ' + BIN_SIZE + ' B, magic 0x' + MAGIC.toString(16).toUpperCase() + ', trailer 0x' + TRAILER_OFFSET.toString(16).toUpperCase());
}
