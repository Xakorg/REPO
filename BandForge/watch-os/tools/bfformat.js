#!/usr/bin/env node
/*
 * bfformat.js -- one place that understands both BandForge container layouts.
 *
 *   LEGACY   exactly 638,121 bytes: magic 0x1234A55A, the 10,087-byte JS slot
 *            at 0x2CF56, the stock resource list at 0x2F6BD, EOF at 638,121.
 *            clicker20.bin, salah_dublin.bin and every stock-derived bundle
 *            stay in this shape.
 *
 *   BFQ1     638,121 bytes that are byte-for-byte identical to the audited
 *            base, followed by the self-describing `BFQ1` Quran resource
 *            section written by build_quran_pack.js. Nothing before byte
 *            638,121 moves, so no partition offset shifts and the stock
 *            firmware code at 0x2F6BD..0x2F6BD is untouched.
 *
 * The section header (little endian, 80 bytes):
 *
 *   +0  'BFQ1'                 +40 u32 lookup length
 *   +4  u16 version            +44 u32 index offset
 *   +6  u16 header bytes       +48 u32 index length
 *   +8  u32 section bytes      +52 u32 arabic offset
 *   +12 u32 crc32 (+80..end)   +56 u32 arabic length
 *   +16 u32 atlas offset       +60 u32 arabic raw length
 *   +20 u32 atlas length       +64 u32 english offset
 *   +24 u32 atlas raw length   +68 u32 english length
 *   +28 u32 atlas cells        +72 u32 english raw length
 *   +32 u32 cellW<<16|cellH    +76 u16 flags (1 atlas, 2 brotli)
 *   +36 u32 lookup offset      +78 u16 reserved
 */
'use strict';
const fs = require('fs');
const zlib = require('zlib');

const MAGIC = 0x1234a55a;
const BASE_SIZE = 638121;
const JS_OFF = 0x2cf56;
const SLOT = 10087;
const TRAILER = 0x2f6bd;
const TRAILER_BYTES = '441e00';
const SECT_MAGIC = 'BFQ1';
const SECT_VERSION = 1;
const SECT_HEADER = 80;
const PARTITION_CEILING = 1500000;
const TOKENS = ['GMAIL', 'CHAT', 'TASKS', 'NOTES', 'CAL', 'MUSIC', 'DRAFT'];

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/* Layout class ---------------------------------------------------------- */
function classify(buf) {
  if (buf.length === BASE_SIZE) return 'legacy';
  if (buf.length > BASE_SIZE) return 'bfq1';
  return 'truncated';
}

/* Prefix checks shared by both layouts ---------------------------------- */
function checkPrefix(buf) {
  const out = [];
  if (buf.length < BASE_SIZE) {
    out.push({ ok: false, msg: 'file is ' + buf.length + ' B, shorter than the 638,121-byte base' });
    return out;
  }
  out.push({ ok: buf.length >= BASE_SIZE, msg: 'base prefix ' + BASE_SIZE + ' B present' });
  out.push({ ok: buf.readUInt32LE(0) === MAGIC, msg: 'magic 0x' + buf.readUInt32LE(0).toString(16).toUpperCase() });
  out.push({ ok: buf.slice(TRAILER, TRAILER + 3).toString('hex') === TRAILER_BYTES, msg: 'resource list marker 44 1E 00 at 0x2F6BD' });
  const js = buf.slice(JS_OFF, JS_OFF + SLOT);
  let last = SLOT - 1;
  while (last >= 0 && js[last] === 0x20) last--;
  const used = last + 1;
  let nul = 0;
  let nonPrint = 0;
  for (let i = 0; i < used; i++) {
    const c = js[i];
    if (c === 0) nul++;
    if (c < 0x20 || c > 0x7e) nonPrint++;
  }
  out.push({ ok: used <= SLOT, msg: 'JS slot used ' + used + '/' + SLOT });
  out.push({ ok: nul === 0, msg: 'zero 0x00 bytes in the JS slot (' + nul + ')' });
  out.push({ ok: nonPrint === 0, msg: 'pure printable ASCII in the JS slot (' + nonPrint + ' off-range)' });
  for (let i = used; i < SLOT; i++) {
    if (js[i] !== 0x20) {
      out.push({ ok: false, msg: 'JS padding byte ' + i + ' is 0x' + js[i].toString(16) });
      break;
    }
  }
  return out;
}

function tokenReport(buf) {
  const js = buf.slice(JS_OFF, JS_OFF + SLOT).toString('latin1').replace(/ +$/, '');
  const found = js.match(/BANDFORGE_[A-Z]+_JSON/g) || [];
  const markers = TOKENS.filter((t) => js.indexOf('/*BANDFORGE_' + t + '_JSON*/[]') >= 0);
  return { count: found.length, markers, required: TOKENS.length };
}

/* BFQ1 section ---------------------------------------------------------- */
function parseSection(buf) {
  const res = { ok: false, errors: [], header: null, sections: null };
  const err = (m) => res.errors.push(m);
  if (buf.length <= BASE_SIZE) {
    err('no appended section (file is exactly the base)');
    return res;
  }
  const s = buf.subarray(BASE_SIZE);
  if (s.length < SECT_HEADER) {
    err('section shorter than the 80-byte header');
    return res;
  }
  if (s.slice(0, 4).toString('ascii') !== SECT_MAGIC) {
    err('section magic ' + JSON.stringify(s.slice(0, 4).toString('latin1')) + ' != BFQ1');
    return res;
  }
  const h = {
    version: s.readUInt16LE(4),
    headerBytes: s.readUInt16LE(6),
    sectionBytes: s.readUInt32LE(8),
    crc32: s.readUInt32LE(12),
    atlas: { offset: s.readUInt32LE(16), length: s.readUInt32LE(20), raw: s.readUInt32LE(24), cells: s.readUInt32LE(28), cellW: s.readUInt32LE(32) >>> 16, cellH: s.readUInt32LE(32) & 0xffff },
    lookup: { offset: s.readUInt32LE(36), length: s.readUInt32LE(40) },
    index: { offset: s.readUInt32LE(44), length: s.readUInt32LE(48) },
    arabic: { offset: s.readUInt32LE(52), length: s.readUInt32LE(56), raw: s.readUInt32LE(60) },
    english: { offset: s.readUInt32LE(64), length: s.readUInt32LE(68), raw: s.readUInt32LE(72) },
    flags: s.readUInt16LE(76),
    reserved: s.readUInt16LE(78)
  };
  res.header = h;
  if (h.version !== SECT_VERSION) err('section version ' + h.version);
  if (h.headerBytes !== SECT_HEADER) err('section header bytes ' + h.headerBytes);
  if (h.sectionBytes !== s.length) err('section bytes ' + h.sectionBytes + ' != appended ' + s.length);
  if (h.reserved !== 0) err('reserved field is not zero');
  if (h.crc32 !== crc32(s.subarray(SECT_HEADER))) err('section crc32 mismatch');
  for (const name of ['atlas', 'lookup', 'index', 'arabic', 'english']) {
    const p = h[name];
    if (p.offset < SECT_HEADER || p.offset + p.length > s.length) err(name + ' range outside the section');
  }
  if (res.errors.length) return res;

  const atlas = s.subarray(h.atlas.offset, h.atlas.offset + h.atlas.length);
  const lookup = s.subarray(h.lookup.offset, h.lookup.offset + h.lookup.length);
  const index = s.subarray(h.index.offset, h.index.offset + h.index.length);
  const arPack = s.subarray(h.arabic.offset, h.arabic.offset + h.arabic.length);
  const enPack = s.subarray(h.english.offset, h.english.offset + h.english.length);

  let atlasRaw;
  let arabic;
  let english;
  try {
    atlasRaw = h.flags & 2 ? zlib.brotliDecompressSync(atlas) : atlas;
    arabic = h.flags & 2 ? zlib.brotliDecompressSync(arPack) : arPack;
    english = h.flags & 2 ? zlib.brotliDecompressSync(enPack) : enPack;
  } catch (e) {
    err('brotli decode failed: ' + e.message);
    return res;
  }
  if (atlasRaw.length !== h.atlas.raw) err('atlas raw ' + atlasRaw.length + ' != ' + h.atlas.raw);
  if (arabic.length !== h.arabic.raw) err('arabic raw ' + arabic.length + ' != ' + h.arabic.raw);
  if (english.length !== h.english.raw) err('english raw ' + english.length + ' != ' + h.english.raw);
  if (atlasRaw.length !== h.atlas.cells * h.atlas.cellW * h.atlas.cellH) {
    err('atlas is ' + atlasRaw.length + ' B for ' + h.atlas.cells + ' cells of ' + h.atlas.cellW + 'x' + h.atlas.cellH);
  }

  /* index */
  let ip = 0;
  const surahCount = index.readUInt16LE(ip); ip += 2;
  const juzCount = index.readUInt16LE(ip); ip += 2;
  const nameBytes = index.readUInt16LE(ip); ip += 2;
  const cellCount = index.readUInt16LE(ip); ip += 2;
  const names = [];
  const nameOff = [];
  for (let i = 0; i < surahCount; i++) { nameOff.push(index.readUInt16LE(ip)); ip += 2; }
  const nameLen = [];
  for (let i = 0; i < surahCount; i++) { nameLen.push(index.readUInt8(ip)); ip += 1; }
  const ayahCounts = [];
  for (let i = 0; i < surahCount; i++) { ayahCounts.push(index.readUInt16LE(ip)); ip += 2; }
  const firstAyah = [];
  for (let i = 0; i < surahCount; i++) { firstAyah.push(index.readUInt16LE(ip)); ip += 2; }
  const arabicOffset = [];
  for (let i = 0; i < surahCount; i++) { arabicOffset.push(index.readUInt32LE(ip)); ip += 4; }
  const arabicGlyphs = [];
  for (let i = 0; i < surahCount; i++) { arabicGlyphs.push(index.readUInt32LE(ip)); ip += 4; }
  const surahJuz = [];
  for (let i = 0; i < surahCount; i++) { surahJuz.push(index.readUInt8(ip)); ip += 1; }
  const revelation = [];
  for (let i = 0; i < surahCount; i++) { revelation.push(index.readUInt8(ip)); ip += 1; }
  const juzFirstAyah = [];
  for (let i = 0; i < juzCount; i++) { juzFirstAyah.push(index.readUInt16LE(ip)); ip += 2; }
  const nameBlob = index.subarray(ip, ip + nameBytes).toString('ascii');
  for (let i = 0; i < surahCount; i++) names.push(nameBlob.substr(nameOff[i], nameLen[i]));
  const ayahsTotal = ayahCounts.reduce((a, b) => a + b, 0);

  /* lookup */
  const lookCount = lookup.readUInt16LE(0);
  const spaceId = lookup.readUInt16LE(2);
  const look = [];
  for (let i = 0, p = 4; i < lookCount; i++, p += 6) {
    look.push({ cp: lookup.readUInt32LE(p), form: lookup.readUInt8(p + 4), cell: lookup.readUInt8(p + 5) });
  }

  /* corpus */
  let seps = 0;
  let idMax = 0;
  const used = new Set();
  for (let i = 0; i < arabic.length; i++) {
    const id = arabic[i];
    if (id === 0) { seps++; continue; }
    if (id > idMax) idMax = id;
    used.add(id);
  }
  let enLines = 0;
  for (let i = 0; i < english.length; i++) if (english[i] === 0x0a) enLines++;
  let enNonAscii = 0;
  for (let i = 0; i < english.length; i++) {
    const c = english[i];
    if (c !== 0x0a && (c < 0x20 || c > 0x7e)) enNonAscii++;
  }

  if (surahCount !== 114) err('surah count ' + surahCount);
  if (juzCount !== 30) err('juz count ' + juzCount);
  if (ayahsTotal !== 6236) err('ayah total ' + ayahsTotal);
  if (seps !== ayahsTotal) err('Arabic separators ' + seps + ' != ' + ayahsTotal + ' ayahs');
  if (enLines + 1 !== ayahsTotal) err('English lines ' + (enLines + 1) + ' != ' + ayahsTotal + ' ayahs');
  if (idMax > spaceId) err('glyph id ' + idMax + ' exceeds the space id ' + spaceId);
  if (enNonAscii) err(enNonAscii + ' non-ASCII byte(s) in the English corpus');
  if (cellCount !== h.atlas.cells) err('index cell count ' + cellCount + ' != atlas cells ' + h.atlas.cells);
  if (juzFirstAyah.some((v) => v >= ayahsTotal)) err('a juz starts past the last ayah');
  if (names.some((n) => !n.length)) err('empty surah name');

  /* every glyph id the corpus uses must be addressable by the lookup table */
  const cellsInLookup = new Set(look.map((l) => l.cell + 1));
  const uncovered = [...used].filter((id) => id !== spaceId && !cellsInLookup.has(id));
  if (uncovered.length) err('corpus uses ' + uncovered.length + ' glyph id(s) the lookup table does not map');

  res.ok = res.errors.length === 0;
  res.sections = { atlasRaw, lookup, index, arabic, english, juzFirstAyah, names, ayahCounts, arabicOffset, arabicGlyphs, surahJuz, revelation, spaceId, ayahsTotal, seps, idMax, look, enNonAscii };
  res.summary = {
    surahs: surahCount,
    ayahs: ayahsTotal,
    juz: juzCount,
    names: names.length,
    atlasCells: h.atlas.cells,
    atlasBytes: atlasRaw.length,
    glyphsUsed: used.size,
    lookupEntries: lookCount,
    arabicGlyphs: arabic.length,
    englishChars: english.length,
    sectionBytes: s.length,
    totalBytes: buf.length
  };
  return res;
}

function appendSection(base, section) {
  if (base.length !== BASE_SIZE) throw new Error('base must be exactly ' + BASE_SIZE + ' bytes');
  if (section.slice(0, 4).toString('ascii') !== SECT_MAGIC) throw new Error('section is not BFQ1');
  return Buffer.concat([base, section]);
}

function loadSection(file) {
  const b = fs.readFileSync(file);
  if (b.length <= BASE_SIZE) throw new Error(file + ' is ' + b.length + ' bytes, not a section');
  return b.subarray(BASE_SIZE);
}

module.exports = {
  MAGIC, BASE_SIZE, JS_OFF, SLOT, TRAILER, TRAILER_BYTES, SECT_MAGIC, SECT_VERSION,
  SECT_HEADER, PARTITION_CEILING, TOKENS,
  crc32, classify, checkPrefix, tokenReport, parseSection, appendSection, loadSection
};
