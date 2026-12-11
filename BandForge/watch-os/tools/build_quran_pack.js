#!/usr/bin/env node
/*
 * build_quran_pack.js -- builds the BandForge Islam offline Quran resource.
 *
 *   node watch-os/tools/build_quran_pack.js             (fetch if cache cold)
 *   node watch-os/tools/build_quran_pack.js --offline   (cache only, no net)
 *
 * Produces, under watch-os/quran/:
 *
 *   quran_pack.bin          the BFQ1 resource section appended to the watch
 *                           container: 64-byte self-describing header, the
 *                           Arabic glyph atlas (8-bit alpha cells), the
 *                           codepoint -> cell lookup table, the surah/juz
 *                           index and one Brotli stream holding the complete
 *                           114-surah Arabic glyph corpus plus the complete
 *                           pure-ASCII English translation.
 *   quran_manifest.json     114 surahs, 6,236 ayahs, per-surah offset/length,
 *                           juz markers, atlas cells, provenance.
 *   quran_layout.json       exact total size, every section offset/length/
 *                           CRC32, and the SHA-256 of the 638,121-byte base
 *                           prefix it must be appended to.
 *   quran_ascii.json.gz     the English corpus (per surah, per ayah).
 *   quran_ascii.txt.gz      the English corpus as one newline-joined blob.
 *   quran_arabic_ids.bin.gz the Arabic corpus as glyph-cell ids.
 *   quran_atlas.bin         the atlas, 8-bit alpha, 11x15 cells.
 *   quran_atlas_bgra.bin    the atlas expanded to BGRA8888 for phone/web.
 *
 * Sources (public domain / openly redistributed JSON):
 *   Arabic  api.alquran.cloud /quran/quran-uthmani      (Uthmani script)
 *   English api.alquran.cloud /quran/en.pickthall       (Pickthall, 1930)
 *   meta    api.alquran.cloud /surah                    (114 surah records)
 *
 * Every fetch is cached under watch-os/quran/cache/ so --offline rebuilds are
 * byte-for-byte reproducible.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');

const atlas = require('./quran_atlas.js');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(__dirname, '..', 'quran');
const CACHE = path.join(OUT, 'cache');
const BASE_BIN = path.join(__dirname, '..', 'base.bin');
const OFFLINE = process.argv.indexOf('--offline') > 0;

const MAGIC = 'BFQ1';
const VERSION = 1;
const HEADER = 80;
const BASE_SIZE = 638121;
const PARTITION_CEILING = 1500000;

const ENGLISH_EDITIONS = {
  'en.shakir': { file: 'en_shakir.json', label: 'en.shakir (M. H. Shakir) -- concise, faithful, pure ASCII' },
  'en.pickthall': { file: 'en_pickthall.json', label: 'en.pickthall (M. M. Pickthall 1930) -- public domain' }
};
const EN_FLAG = (() => {
  const hit = process.argv.filter((a) => a.indexOf('--english=') === 0)[0];
  const id = hit ? hit.split('=')[1] : 'en.shakir';
  if (!ENGLISH_EDITIONS[id]) fail('unknown English edition ' + id);
  return id;
})();

const SOURCES = [
  ['https://api.alquran.cloud/v1/quran/quran-uthmani', 'ar_uthmani.json'],
  ['https://api.alquran.cloud/v1/quran/' + EN_FLAG, ENGLISH_EDITIONS[EN_FLAG].file],
  ['https://api.alquran.cloud/v1/surah', 'surah_meta.json']
];

function fail(msg) {
  console.error('FAIL ' + msg);
  process.exit(1);
}

/* ------------------------------------------------------------------ fetch */
function download(url) {
  return new Promise((resolve, reject) => {
    const get = (u, hops) => {
      https
        .get(u, { headers: { 'accept-encoding': 'identity', 'user-agent': 'BandForge-quran-pack/1' } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
            res.resume();
            return get(res.headers.location, hops + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error('HTTP ' + res.statusCode + ' for ' + u));
          }
          const chunks = [];
          res.on('data', (d) => chunks.push(d));
          res.on('end', () => resolve(Buffer.concat(chunks)));
        })
        .on('error', reject);
    };
    get(url, 0);
  });
}

async function ensureCache() {
  fs.mkdirSync(CACHE, { recursive: true });
  for (const [url, file] of SOURCES) {
    const dest = path.join(CACHE, file);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 1024) {
      console.log('cache   ' + file + ' (' + fs.statSync(dest).size + ' B)');
      continue;
    }
    if (OFFLINE) fail('--offline but the cache is missing ' + file + ' (' + url + ')');
    process.stdout.write('fetch   ' + url + ' ... ');
    const buf = await download(url);
    fs.writeFileSync(dest, buf);
    console.log(buf.length + ' B');
  }
}

/* --------------------------------------------------------------- helpers */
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

function ascii(s) {
  return String(s)
    .replace(/[\u2018\u2019\u02bc\u201a\u2032]/g, "'")
    .replace(/[\u201c\u201d\u2033]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .trim();
}

/* Arabic joining analysis ------------------------------------------------ */

/* letters that attach on their left (i.e. to the FOLLOWING letter) */
function joinsNext(def) {
  return def && def.j === 'D';
}
/* letters that attach on their right (to the PRECEDING letter) */
function joinsPrev(def) {
  return def && (def.j === 'D' || def.j === 'R');
}

/*
 * Encode one ayah into glyph-cell ids.
 *   0                 = ayah separator
 *   1..cells          = atlas cell + 1
 *   SPACE_ID          = advance only, no ink
 * Marks resolve against their own mark cell and are emitted after the letter
 * they belong to, so the reader can lay them over the same glyph box.
 */
function encodeAyah(text, look, cells, SPACE_ID, stats, unmapped) {
  const cps = Array.from(text).map((c) => c.codePointAt(0));
  const out = [];
  /* classify each codepoint */
  const slot = cps.map((cp) => {
    const r = atlas.resolve(cp);
    if (r.kind === 'letter') return { kind: 'L', cp, def: r.def };
    if (r.kind === 'mark') return { kind: 'M', cp: r.cp };
    if (r.kind === 'space') return { kind: 'S', cp };
    return { kind: 'I', cp };
  });
  for (let i = 0; i < slot.length; i++) {
    const s = slot[i];
    if (s.kind === 'S') {
      out.push(SPACE_ID);
      stats.spaces++;
      continue;
    }
    if (s.kind === 'I') continue;
    if (s.kind === 'M') {
      const cell = look[s.cp + ':m'];
      if (cell === undefined) {
        unmapped.push(s.cp);
        continue;
      }
      out.push(cell + 1);
      stats.marks++;
      continue;
    }
    /* letter: find the nearest neighbouring letters, skipping marks */
    let pi = i - 1;
    while (pi >= 0 && slot[pi].kind === 'M') pi--;
    let ni = i + 1;
    while (ni < slot.length && slot[ni].kind === 'M') ni++;
    const prev = pi >= 0 && slot[pi].kind === 'L' ? slot[pi].def : null;
    const next = ni < slot.length && slot[ni].kind === 'L' ? slot[ni].def : null;
    const p = joinsNext(prev);
    const n = joinsPrev(next);
    let form = 'x';
    if (p && n) form = 'm';
    else if (p) form = 'f';
    else if (n) form = 'i';
    let cell = look[s.cp + ':' + form];
    if (cell === undefined) cell = look[s.cp + ':x'];
    if (cell === undefined) {
      unmapped.push(s.cp);
      continue;
    }
    out.push(cell + 1);
    stats.letters++;
  }
  return out;
}

/* ------------------------------------------------------------------ build */
async function main() {
  await ensureCache();

  const arJson = JSON.parse(fs.readFileSync(path.join(CACHE, 'ar_uthmani.json'), 'utf8'));
  const enJson = JSON.parse(fs.readFileSync(path.join(CACHE, ENGLISH_EDITIONS[EN_FLAG].file), 'utf8'));
  const metaJson = JSON.parse(fs.readFileSync(path.join(CACHE, 'surah_meta.json'), 'utf8'));

  if (arJson.code !== 200 || enJson.code !== 200) fail('source JSON is not an OK response');
  const arSurahs = arJson.data.surahs;
  const enSurahs = enJson.data.surahs;
  const metaSurahs = metaJson.data;
  if (arSurahs.length !== 114) fail('Arabic source has ' + arSurahs.length + ' surahs');
  if (enSurahs.length !== 114) fail('English source has ' + enSurahs.length + ' surahs');
  if (metaSurahs.length !== 114) fail('meta source has ' + metaSurahs.length + ' surah records');

  /* ---- atlas ---------------------------------------------------------- */
  const A = atlas.build();
  const CELLS = A.cells;
  const SPACE_ID = CELLS + 1;
  if (SPACE_ID > 255) fail('atlas has ' + CELLS + ' cells, id space is 8-bit');

  /* ---- corpus --------------------------------------------------------- */
  const stats = { letters: 0, marks: 0, spaces: 0 };
  const unmapped = [];
  const arabicIds = [];
  const englishLines = [];
  const perSurah = [];
  const nameBlob = [];
  let nameBytes = 0;
  let totalAyahs = 0;
  let arabicOffset = 0;

  /* juz index: api.alquran.cloud exposes it per ayah, and a juz almost never
   * starts on ayah 1, so detect transitions across the whole stream */
  const juzFirstAyah = new Array(31).fill(0xffff);
  let lastJuz = 0;

  for (let si = 0; si < 114; si++) {
    const surah = arSurahs[si];
    const en = enSurahs[si];
    if (surah.number !== si + 1) fail('surah order mismatch at ' + si);
    if (surah.ayahs.length !== en.ayahs.length) fail('ayah count mismatch surah ' + (si + 1));
    const name = ascii(metaSurahs[si].englishName || surah.englishName).slice(0, 22) || 'Surah ' + (si + 1);
    const nameOff = nameBytes;
    for (const ch of name) {
      const c = ch.charCodeAt(0);
      if (c < 0x20 || c > 0x7e) fail('non-ASCII surah name');
      nameBlob.push(c);
      nameBytes++;
    }
    const firstAyah = totalAyahs;
    const revType = /Meccan/i.test(metaSurahs[si].revelationType || surah.revelationType) ? 0 : 1;
    let juzFirst = 0;
    for (let ai = 0; ai < surah.ayahs.length; ai++) {
      const a = surah.ayahs[ai];
      if (a.numberInSurah !== ai + 1) fail('ayah numbering broken at ' + surah.number + ':' + (ai + 1));
      if (ai === 0) juzFirst = a.juz || 1;
      if (a.juz && a.juz !== lastJuz) {
        juzFirstAyah[a.juz] = totalAyahs;
        lastJuz = a.juz;
      }
      const ids = encodeAyah(a.text, A.lookup, CELLS, SPACE_ID, stats, unmapped);
      if (!ids.length) fail('empty Arabic ayah ' + surah.number + ':' + (ai + 1));
      for (const id of ids) arabicIds.push(id);
      arabicIds.push(0);
      const line = ascii(en.ayahs[ai].text);
      if (!line) fail('empty English ayah ' + surah.number + ':' + (ai + 1));
      englishLines.push(line);
      totalAyahs++;
    }
    const arLen = arabicIds.length - arabicOffset;
    perSurah.push({
      n: si + 1,
      name,
      nameOffset: nameOff,
      nameBytes: name.length,
      ayahs: surah.ayahs.length,
      firstAyah,
      juz: juzFirst,
      revelation: revType === 0 ? 'Meccan' : 'Medinan',
      arabicOffset,
      arabicGlyphs: arLen,
      englishOffset: 0,
      englishChars: 0
    });
    arabicOffset = arabicIds.length;
  }

  if (totalAyahs !== 6236) fail('ayah total ' + totalAyahs + ' != 6236');
  if (unmapped.length) {
    const uniq = [...new Set(unmapped)].map((c) => 'U+' + c.toString(16).toUpperCase().padStart(4, '0'));
    fail('atlas does not cover ' + uniq.length + ' codepoint(s): ' + uniq.slice(0, 12).join(' '));
  }
  for (let j = 1; j <= 30; j++) if (juzFirstAyah[j] === 0xffff) fail('juz ' + j + ' has no start ayah');

  /* English offsets (newline separators) */
  const englishText = englishLines.join('\n');
  let eo = 0;
  for (let i = 0; i < perSurah.length; i++) {
    const s = perSurah[i];
    s.englishOffset = eo;
    for (let k = 0; k < s.ayahs; k++) eo += englishLines[perSurah[i].firstAyah + k].length + 1;
    s.englishChars = eo - s.englishOffset - 1;
  }
  if (eo - 1 !== englishText.length) fail('English offset table mismatch');

  /* ---- atlas ordering ---------------------------------------------------
   * The sheet keeps its natural build order (letters, then combining marks).
   * A frequency-sorted alphabet was measured 0.6% LARGER on this corpus
   * because Brotli's context model already exploits the letter grouping. */
  const sheet = A.sheet;
  const bgra = A.bgra;
  const lookupRemap = A.lookup;

  const arBuf = Buffer.from(arabicIds);
  const enBuf = Buffer.from(englishText, 'ascii');

  const packParams = (b) => ({
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length
    }
  });
  /* Two independent streams: Arabic glyph ids and English text share almost no
   * context, and brotli models each better on its own (measured 2.4% smaller
   * than one concatenated stream on the same corpus). */
  const dataAr = zlib.brotliCompressSync(arBuf, packParams(arBuf));
  const dataEn = zlib.brotliCompressSync(enBuf, packParams(enBuf));
  const aria = zlib.brotliCompressSync(sheet, packParams(sheet));

  /* ---- lookup table --------------------------------------------------- */
  const lookKeys = Object.keys(lookupRemap).sort();
  const lookup = Buffer.alloc(4 + lookKeys.length * 6);
  lookup.writeUInt16LE(lookKeys.length, 0);
  lookup.writeUInt16LE(SPACE_ID, 2);
  let lp = 4;
  for (const k of lookKeys) {
    const parts = k.split(':');
    lookup.writeUInt32LE(Number(parts[0]), lp);
    lookup.writeUInt8(parts[1] === 'm' ? 0xff : 'ximf'.indexOf(parts[1]), lp + 4);
    lookup.writeUInt8(lookupRemap[k], lp + 5);
    lp += 6;
  }

  /* ---- index ---------------------------------------------------------- */
  const IDX_FIXED = 2 + 2 + 2 + 2 + 114 * 2 + 114 + 114 * 2 + 114 * 2 + 114 * 4 + 114 * 4 + 114 + 114 + 30 * 2;
  const index = Buffer.alloc(IDX_FIXED + nameBytes);
  let ip = 0;
  index.writeUInt16LE(114, ip); ip += 2;
  index.writeUInt16LE(30, ip); ip += 2;
  index.writeUInt16LE(nameBytes, ip); ip += 2;
  index.writeUInt16LE(CELLS, ip); ip += 2;
  for (const s of perSurah) { index.writeUInt16LE(s.nameOffset, ip); ip += 2; }
  for (const s of perSurah) { index.writeUInt8(s.nameBytes, ip); ip += 1; }
  for (const s of perSurah) { index.writeUInt16LE(s.ayahs, ip); ip += 2; }
  for (const s of perSurah) { index.writeUInt16LE(s.firstAyah, ip); ip += 2; }
  for (const s of perSurah) { index.writeUInt32LE(s.arabicOffset, ip); ip += 4; }
  for (const s of perSurah) { index.writeUInt32LE(s.arabicGlyphs, ip); ip += 4; }
  for (const s of perSurah) { index.writeUInt8(s.juz, ip); ip += 1; }
  for (const s of perSurah) { index.writeUInt8(s.revelation === 'Meccan' ? 0 : 1, ip); ip += 1; }
  for (let j = 1; j <= 30; j++) { index.writeUInt16LE(juzFirstAyah[j], ip); ip += 2; }
  Buffer.from(nameBlob).copy(index, ip); ip += nameBytes;
  if (ip !== index.length) fail('index layout ' + ip + ' != ' + index.length);

  /* ---- assemble ------------------------------------------------------- */
  const align = (n) => (n + 3) & ~3;
  const atlasOff = HEADER;
  const lookupOff = align(atlasOff + aria.length);
  const indexOff = align(lookupOff + lookup.length);
  const arOff = align(indexOff + index.length);
  const enOff = align(arOff + dataAr.length);
  const total = align(enOff + dataEn.length);

  const section = Buffer.alloc(total);
  section.write(MAGIC, 0, 'ascii');
  section.writeUInt16LE(VERSION, 4);
  section.writeUInt16LE(HEADER, 6);
  section.writeUInt32LE(total, 8);
  section.writeUInt32LE(0, 12);
  section.writeUInt32LE(atlasOff, 16);
  section.writeUInt32LE(aria.length, 20);
  section.writeUInt32LE(A.sheet.length, 24);
  section.writeUInt32LE(CELLS, 28);
  section.writeUInt32LE(A.cw | (A.ch << 16), 32);
  section.writeUInt32LE(lookupOff, 36);
  section.writeUInt32LE(lookup.length, 40);
  section.writeUInt32LE(indexOff, 44);
  section.writeUInt32LE(index.length, 48);
  section.writeUInt32LE(arOff, 52);
  section.writeUInt32LE(dataAr.length, 56);
  section.writeUInt32LE(arBuf.length, 60);
  section.writeUInt32LE(enOff, 64);
  section.writeUInt32LE(dataEn.length, 68);
  section.writeUInt32LE(enBuf.length, 72);
  section.writeUInt16LE(1 | 2, 76);
  section.writeUInt16LE(0, 78);
  aria.copy(section, atlasOff);
  lookup.copy(section, lookupOff);
  index.copy(section, indexOff);
  dataAr.copy(section, arOff);
  dataEn.copy(section, enOff);
  section.writeUInt32LE(crc32(section.subarray(HEADER)), 12);

  if (total + BASE_SIZE >= PARTITION_CEILING) {
    fail('section ' + total + ' pushes the container past the partition ceiling');
  }

  /* ---- self verification --------------------------------------------- */
  const arBack = zlib.brotliDecompressSync(section.subarray(arOff, arOff + dataAr.length));
  const enBack = zlib.brotliDecompressSync(section.subarray(enOff, enOff + dataEn.length)).toString('ascii');
  if (arBack.length !== arBuf.length) fail('Arabic round-trip length');
  if (!arBack.equals(arBuf)) fail('Arabic round-trip mismatch');
  if (enBack !== englishText) fail('English round-trip mismatch');
  if (crc32(section.subarray(HEADER)) !== section.readUInt32LE(12)) fail('CRC self-check');
  /* every id is either the separator, the space advance, or a real cell */
  let idMax = 0;
  for (const id of arBack) if (id > idMax) idMax = id;
  if (idMax > SPACE_ID) fail('glyph id ' + idMax + ' out of range');
  /* ayah separator count == 6236 */
  let seps = 0;
  for (const id of arBack) if (id === 0) seps++;
  if (seps !== 6236) fail('separator count ' + seps);

  /* ---- write artifacts ------------------------------------------------ */
  fs.mkdirSync(OUT, { recursive: true });
  const prefixSha = fs.existsSync(BASE_BIN)
    ? crypto.createHash('sha256').update(fs.readFileSync(BASE_BIN)).digest('hex')
    : null;

  fs.writeFileSync(path.join(OUT, 'quran_pack.bin'), section);
  fs.writeFileSync(path.join(OUT, 'quran_atlas.bin'), sheet);
  fs.writeFileSync(path.join(OUT, 'quran_atlas_bgra.bin'), bgra);

  const asciiSurahs = arSurahs.map((s, i) => ({
    n: s.number,
    name: perSurah[i].name,
    ayahs: englishLines.slice(perSurah[i].firstAyah, perSurah[i].firstAyah + s.ayahs.length)
  }));
  fs.writeFileSync(
    path.join(OUT, 'quran_ascii.json.gz'),
    zlib.gzipSync(Buffer.from(JSON.stringify({ edition: EN_FLAG, surahs: asciiSurahs }), 'utf8'), { level: 9 })
  );
  fs.writeFileSync(path.join(OUT, 'quran_ascii.txt.gz'), zlib.gzipSync(enBuf, { level: 9 }));
  fs.writeFileSync(path.join(OUT, 'quran_arabic_ids.bin.gz'), zlib.gzipSync(arBuf, { level: 9 }));

  const layout = {
    format: 'BFQ1',
    version: VERSION,
    basePrefixBytes: BASE_SIZE,
    basePrefixSha256: prefixSha,
    sectionBytes: total,
    containerBytes: BASE_SIZE + total,
    partitionCeiling: PARTITION_CEILING,
    header: { offset: 0, length: HEADER, magic: MAGIC },
    sections: [
      { name: 'atlas', offset: atlasOff, length: aria.length, crc32: crc32(aria), encoding: 'brotli', rawBytes: sheet.length, cells: CELLS, cellWidth: A.cw, cellHeight: A.ch, format: 'A8' },
      { name: 'lookup', offset: lookupOff, length: lookup.length, crc32: crc32(lookup), entries: lookKeys.length, spaceId: SPACE_ID, recordBytes: 6 },
      { name: 'index', offset: indexOff, length: index.length, crc32: crc32(index), surahs: 114, juz: 30, nameBytes },
      { name: 'arabic', offset: arOff, length: dataAr.length, crc32: crc32(dataAr), encoding: 'brotli', rawBytes: arBuf.length, records: 'glyph ids, 0 = ayah separator' },
      { name: 'english', offset: enOff, length: dataEn.length, crc32: crc32(dataEn), encoding: 'brotli', rawBytes: enBuf.length, records: 'ASCII, newline = ayah separator' }
    ],
    sectionCrc32: crc32(section.subarray(HEADER)),
    surahs: 114,
    ayahs: totalAyahs,
    juz: 30,
    glyphs: { cells: CELLS, letters: Object.keys(A.forms).length, marks: Object.keys(A.marks).length, lookups: lookKeys.length, spaceId: SPACE_ID },
    embeddedInJs: {
      note: 'The 10,087-byte watch JS slot cannot carry 715,001 Arabic codepoints. The JS ships the complete 114-surah index and the ayah bodies listed here; every other ayah body is carried by this BFQ1 section.',
      surahs: [1, 103, 108, 110, 112, 113, 114]
    }
  };
  fs.writeFileSync(path.join(OUT, 'quran_layout.json'), JSON.stringify(layout, null, 2) + '\n');

  const manifest = {
    format: 'BFQ1',
    generatedBy: 'watch-os/tools/build_quran_pack.js',
    editions: {
      arabic: 'quran-uthmani (api.alquran.cloud)',
      english: ENGLISH_EDITIONS[EN_FLAG].label,
      englishId: EN_FLAG
    },
    glyphSet: {
      provenance:
        'Generated from a built-in stroke skeleton of the 28 Arabic letters in isolated/initial/medial/final form plus 34 combining-mark classes. Deterministic, no font file, no network, no font licence. It is a legible 11x15 reading face, not a calligraphic Uthmani typeface.',
      cellWidth: A.cw,
      cellHeight: A.ch,
      cells: CELLS,
      alpha: 'A8',
      atlasBytes: sheet.length,
      atlasBgraBytes: bgra.length,
      spaceId: SPACE_ID,
      separatorId: 0
    },
    totals: { surahs: 114, ayahs: totalAyahs, juz: 30, arabicGlyphs: arBuf.length, englishChars: enBuf.length, letters: stats.letters, marks: stats.marks, spaces: stats.spaces },
    juzFirstAyah: juzFirstAyah.slice(1),
    surahs: perSurah.map((s) => ({
      n: s.n,
      name: s.name,
      ayahs: s.ayahs,
      firstAyah: s.firstAyah,
      juz: s.juz,
      revelation: s.revelation,
      arabicOffset: s.arabicOffset,
      arabicGlyphs: s.arabicGlyphs,
      englishOffset: s.englishOffset,
      englishChars: s.englishChars
    }))
  };
  fs.writeFileSync(path.join(OUT, 'quran_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  console.log('');
  console.log('atlas       ' + CELLS + ' cells, ' + A.cw + 'x' + A.ch + ' A8, ' + sheet.length + ' B raw -> ' + aria.length + ' B brotli');
  console.log('atlas BGRA  ' + bgra.length + ' B (phone/web expansion)');
  console.log('lookup      ' + lookKeys.length + ' entries, ' + lookup.length + ' B');
  console.log('index       ' + index.length + ' B, 114 surahs, 30 juz, ' + nameBytes + ' name bytes');
  console.log('corpus      ' + arBuf.length + ' Arabic glyph ids -> ' + dataAr.length + ' B brotli');
  console.log('            ' + enBuf.length + ' English chars -> ' + dataEn.length + ' B brotli  (' + EN_FLAG + ')');
  console.log('BFQ1        ' + total + ' B section  crc32 0x' + crc32(section.subarray(HEADER)).toString(16).toUpperCase().padStart(8, '0'));
  console.log('container   ' + BASE_SIZE + ' + ' + total + ' = ' + (BASE_SIZE + total) + ' B  (ceiling ' + PARTITION_CEILING + ')');
  console.log('verified    114 surahs / ' + totalAyahs + ' ayahs / 30 juz / ' + seps + ' separators / ids <= ' + idMax);
  console.log('base prefix sha256 ' + (prefixSha || '(base.bin not present)'));
  console.log('');
  console.log('wrote watch-os/quran/quran_pack.bin');
  console.log('wrote watch-os/quran/quran_layout.json');
  console.log('wrote watch-os/quran/quran_manifest.json');
  console.log('wrote watch-os/quran/quran_ascii.json.gz / quran_ascii.txt.gz / quran_arabic_ids.bin.gz');
}

if (require.main === module) {
  main().catch((e) => fail(e && e.stack ? e.stack : e));
}
module.exports = { crc32, ascii, encodeAyah, MAGIC, VERSION, HEADER };
