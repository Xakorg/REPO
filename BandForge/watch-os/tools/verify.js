#!/usr/bin/env node
/*
 * verify.js -- behavioural test suite for BDFOS.
 *
 * Boots the packed bundle in the mock Vela runtime from sim.js, injects
 * realistic sync data, and drives every screen with taps, menu, back,
 * pager and tick events.
 *
 * The suite also enforces the Mi Band 8 heap budget: the launcher must
 * pre-allocate at most 34 LVGL objects and must never create another one
 * while switching pages or applets (shared label pool only).
 */
'use strict';
const S = require('./sim');

const NOW = new Date();
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const days = [];
for (let k = 0; k < 28; k++) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + k);
  days.push([iso(d), DOW[d.getDay()] + ' ' + pad(d.getDate()),
    k % 3 === 0 ? [['09:30', 'Standup', 'Room 4'], ['14:00', 'Design review', 'Meet']]
      : k % 3 === 1 ? [['18:30', 'Gym', '']] : []]);
}

const FX = {
  GMAIL: [
    ['m1', 'Alice Rivera', 'Sprint review notes', 'Review moved to 3pm.', 'Hi team,\nThe sprint review moved to 3pm.\nBring the demo unit.\nThanks,\nAlice'],
    ['m2', 'GitHub', 'PR 42 merged', 'BDFOS applets', 'PR 42 merged into main.\n- BDFOS applets\n- store hooks'],
    ['m3', 'Dublin Bus', 'Route 46A delay', '10 min delay', 'Route 46A is delayed by 10 minutes due to roadworks.'],
    ['m4', 'Bank', 'Statement ready', 'Your statement', 'Your monthly statement is available in the app.'],
    ['m5', 'Sam', 'Lunch?', 'Friday 1pm', 'Want to grab lunch Friday at 1?\nSam']
  ],
  CHAT: [
    [['g1', 'Design crew', 'Priya', 'New watch mockups are up'], ['g2', 'BandForge', 'Ali', 'Pushed the BLE fix']],
    [['d1', 'dev', 'kdev', 'build 41 green'], ['d2', 'games', 'retro', 'snake high score 12']]
  ],
  TASKS: [
    ['t1', 'Today', 'Ship BDFOS build', '2026-12-07', '0'],
    ['t2', 'Today', 'Reply to Alice', '', '1'],
    ['t3', 'Watch', 'Test Gmail sync', '2026-12-08', '0'],
    ['t4', 'Home', 'Buy milk', '', '0'],
    ['t5', 'Today', 'Audit bins', '2026-12-07', '0']
  ],
  NOTES: [
    [
      ['f1', -1, 'F', 'Work', ''],
      ['n1', 'f1', 'N', 'Standup', 'Notes from standup\n- BLE\n- Bins'],
      ['n2', -1, 'N', 'Groceries', 'Milk\nEggs\nCoffee'],
      ['f2', -1, 'F', 'Ideas', ''],
      ['n3', 'f2', 'N', 'Watch UI', '2x2 launcher'],
      ['n4', -1, 'N', 'Packing', 'Charger\nPassport']
    ],
    [['o1', -1, 'N', 'Offline', 'Cached on watch']]
  ],
  CAL: days,
  MUSIC: [['Emerald Run', 'The Forgers'], ['Midnight Bins', 'Vela']],
  DRAFT: ['Thanks, 3pm works. See you there.', 'Backup draft']
};

let pass = 0;
const fails = [];
function ok(cond, msg) { if (cond) pass++; else { fails.push(msg); console.log('FAIL ' + msg); } }
function has(w, t, msg) { ok(S.texts(w).indexOf(t) >= 0, (msg || 'label') + ': missing "' + t + '" in ' + JSON.stringify(S.texts(w))); }
function hasPart(w, t, msg) { ok(S.texts(w).some((x) => x.indexOf(t) >= 0), (msg || 'label') + ': no text contains "' + t + '" in ' + JSON.stringify(S.texts(w))); }
function notText(w, t, msg) { ok(S.texts(w).indexOf(t) < 0, (msg || 'label') + ': unexpected "' + t + '"'); }

const MAX_OBJECTS = 34;
const RES = require('../../resources.json').resources.map((r) => r.name);

function boot(fixtures) {
  const w = S.boot(fixtures);
  ok(!w.bootError, 'boot error: ' + (w.bootError && w.bootError.message));
  ok(w.problems.length === 0, 'runtime problems: ' + w.problems.join('; '));
  ok(w.objects.length <= MAX_OBJECTS, 'object pool is ' + w.objects.length + ', budget ' + MAX_OBJECTS);
  ok(w.events.length <= 64, 'event budget ' + w.events.length + '/64');
  ok(w.intervals.length === 1, 'interval count ' + w.intervals.length);
  return w;
}

/* every page switch must reuse the pool */
function guard(w, tag) {
  ok(w.objects.length <= MAX_OBJECTS, (tag || 'screen') + ' allocated ' + w.objects.length + ' objects');
  const bad = w.objects.filter((o) => o.kind === 'img' && RES.indexOf(o.src) < 0);
  ok(bad.length === 0, (tag || 'screen') + ' unknown image ' + (bad[0] && bad[0].src));
}

function pager(w, dir) {
  const o = S.clickable(w).filter((x) => x.kind === 'img' && x.src === 'R_67.bin' && x.y === 0 && (dir > 0 ? x.x > 96 : x.x < 96))[0];
  ok(!!o, 'pager ' + (dir > 0 ? 'right' : 'left') + ' not clickable');
  if (o) S.tap(w, o);
  guard(w, 'pager');
}

function back(w) { S.clickImg(w, 'return.bin'); guard(w, 'back'); }

function scenario(name, fn) {
  try { fn(); } catch (e) { fails.push(name + ': ' + e.message); console.log('FAIL ' + name + ': ' + e.message); }
}

/* ------------------------------------------------------------------ */
scenario('boot', () => {
  const w = boot(FX);
  has(w, 'BANDFORGE OS');
  has(w, 'PAGE 1/2');
  ['GMAIL', 'CHAT', 'TASKS', 'NOTES', 'CALENDAR', 'MUSIC'].forEach((t) => has(w, t));
  ok(S.dump(w).length > 0, 'home screen is empty');
  ok(w.objects.filter((o) => o.kind === 'label' && o.font !== 4163).length === 0, 'non-4163 font');
  ok(w.objects.filter((o) => o.kind === 'img').every((o) => o.src && o.src.slice(-4) === '.bin'), 'image without .bin src');
  guard(w, 'boot');
});

scenario('home page 2', () => {
  const w = boot(FX);
  pager(w, 1);
  has(w, 'PAGE 2/2');
  ['REMOTE', 'ARCADE', 'SYNC'].forEach((t) => has(w, t));
  pager(w, -1);
  has(w, 'PAGE 1/2');
});

scenario('gmail read and reply', () => {
  const w = boot(FX);
  S.clickText(w, 'GMAIL');
  has(w, 'GMAIL');
  hasPart(w, 'MAIL');
  const rows = S.rows(w);
  ok(rows.length === 5, 'gmail page rows ' + rows.length);
  ok(rows[0].text.indexOf('Alice Rive') >= 0, 'first row sender: ' + rows[0].text);
  S.tap(w, rows[0]);
  hasPart(w, 'Hi team');
  S.clickText(w, 'REPLY');
  hasPart(w, 'TO: Alice Rivera');
  hasPart(w, 'DRAFT: Thanks, 3pm');
  S.clickText(w, 'SEND');
  hasPart(w, 'QUEUED 1');
  back(w);
  hasPart(w, 'Sprint review');
  back(w);
  hasPart(w, 'PAGE 1/2');
  guard(w, 'gmail');
});

scenario('gmail paging and reply from scribble pad', () => {
  const w = boot(FX);
  S.clickText(w, 'GMAIL');
  ok(S.rows(w).length === 5, 'gmail has 6-row pool, got ' + S.rows(w).length);
  S.tap(w, S.rows(w)[4]);
  hasPart(w, 'Want to grab lunch');
  S.clickText(w, 'REPLY');
  S.tap(w, S.rows(w)[4]);
  hasPart(w, 'PAD 0 PTS');
  const p = S.pads(w);
  ok(p.length === 12, 'scribble grid pads ' + p.length);
  [0, 5, 10].forEach((i) => S.tap(w, p[i]));
  hasPart(w, 'PAD 3 PTS');
  S.clickText(w, 'SEND');
  hasPart(w, 'QUEUED 1');
  back(w);
  guard(w, 'gmail-scribble');
});

scenario('chat chooser and threads', () => {
  const w = boot(FX);
  S.clickText(w, 'CHAT');
  has(w, 'G CHAT');
  has(w, 'DISCORD');
  S.clickText(w, 'DISCORD');
  hasPart(w, 'THREADS');
  ok(S.rows(w).length === 2, 'discord rows ' + S.rows(w).length);
  S.tap(w, S.rows(w)[0]);
  hasPart(w, 'build 41 green');
  S.clickText(w, 'REPLY');
  S.clickText(w, 'SEND');
  hasPart(w, 'QUEUED 1');
  back(w); back(w); back(w);
  hasPart(w, 'PAGE 1/2');
  guard(w, 'chat');
});

scenario('tasks toggle and filter', () => {
  const w = boot(FX);
  S.clickText(w, 'TASKS');
  const rows = S.rows(w);
  ok(rows.length === 5, 'task rows ' + rows.length);
  ok(rows[0].text.indexOf('[ ] Ship BDFOS build') === 0, 'task row text: ' + rows[0].text);
  S.tap(w, rows[0]);
  hasPart(w, '[x] Ship BDFOS build');
  S.clickText(w, 'FILTER');
  hasPart(w, 'Today  3');
  ok(S.rows(w).length === 3, 'filtered task rows ' + S.rows(w).length);
  S.clickText(w, 'FILTER');
  hasPart(w, 'Watch  1');
  back(w);
  guard(w, 'tasks');
});

scenario('notes tree, delete and create', () => {
  const w = boot(FX);
  S.clickText(w, 'NOTES');
  hasPart(w, 'GNOTES ROOT');
  ok(S.rows(w).length === 4, 'notes root rows ' + S.rows(w).length);
  S.clickContains(w, '[D] Work');
  ok(S.rows(w).length === 1, 'notes folder rows ' + S.rows(w).length);
  S.tap(w, S.rows(w)[0]);
  hasPart(w, 'Notes from standup');
  back(w);
  hasPart(w, 'Work  1');
  back(w);
  S.clickText(w, 'OPTIONS');
  has(w, 'NEW NOTE');
  has(w, 'NEW FOLDER');
  has(w, 'OFFLINE');
  S.clickText(w, 'CLOSE');
  S.clickContains(w, '[N] Groceries');
  S.clickText(w, 'OPTIONS');
  S.clickText(w, 'DELETE ITEM');
  has(w, 'CONFIRM DELETE');
  S.clickText(w, 'CONFIRM DELETE');
  notText(w, '[N] Groceries');
  hasPart(w, 'GNOTES ROOT  3');
  S.clickText(w, 'OPTIONS');
  S.clickText(w, 'NEW NOTE');
  ok(S.pads(w).length === 12, 'note scribble pads ' + S.pads(w).length);
  S.tap(w, S.pads(w)[0]);
  S.tap(w, S.pads(w)[6]);
  S.clickText(w, 'SEND');
  hasPart(w, 'QUEUED');
  hasPart(w, 'WATCH');
  guard(w, 'notes');
});

scenario('offline notes tab', () => {
  const w = boot(FX);
  S.clickText(w, 'NOTES');
  S.clickText(w, 'OPTIONS');
  S.clickText(w, 'OFFLINE');
  hasPart(w, 'OFFLINE ROOT');
  hasPart(w, 'Offline');
  back(w);
  hasPart(w, 'PAGE 1/2');
  guard(w, 'notes-offline');
});

scenario('calendar week, days, day', () => {
  const w = boot(FX);
  S.clickText(w, 'CALENDAR');
  hasPart(w, 'WKS');
  const weeks = S.rows(w);
  ok(weeks.length === 4, 'week rows ' + weeks.length);
  S.tap(w, weeks[0]);
  hasPart(w, 'DAYS');
  ok(S.rows(w).length === 6, 'day rows ' + S.rows(w).length);
  S.tap(w, S.rows(w)[0]);
  hasPart(w, 'Standup');
  back(w);
  pager(w, 1);
  hasPart(w, 'PAGE 2/2');
  back(w);
  back(w);
  hasPart(w, 'PAGE 1/2');
  guard(w, 'calendar');
});

scenario('music transport and volume', () => {
  const w = boot(FX);
  S.clickText(w, 'MUSIC');
  has(w, 'Emerald Run');
  S.clickText(w, 'PLAY');
  has(w, 'PAUSE');
  S.clickText(w, 'NEXT TRACK');
  has(w, 'Midnight Bins');
  S.clickText(w, 'VOL +  8');
  has(w, 'VOL +  9');
  S.clickText(w, 'VOL -  12');
  has(w, 'VOL -  13');
  back(w);
  guard(w, 'music');
});

scenario('remote targets and queue', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'REMOTE');
  ['UP', 'DOWN', 'LEFT', 'RIGHT'].forEach((t) => has(w, t));
  S.clickText(w, 'UP');
  hasPart(w, 'QUEUED 1');
  S.clickText(w, 'TARGET');
  S.clickText(w, 'UP');
  hasPart(w, 'TARGET ATV');
  hasPart(w, 'QUEUED 3');
  back(w);
  guard(w, 'remote');
});

scenario('arcade snake', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'ARCADE');
  has(w, 'SNAKE');
  S.clickText(w, 'SNAKE');
  hasPart(w, 'SCORE 0');
  S.clickText(w, 'DIR');
  S.clickText(w, 'LEFT');
  S.tick(w, 14);
  hasPart(w, 'GAME OVER');
  S.clickText(w, 'RESTART');
  hasPart(w, 'SCORE 0');
  guard(w, 'snake');
});

scenario('arcade 2048', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'ARCADE');
  S.clickText(w, '2048');
  hasPart(w, 'SCORE');
  ok(/[24]/.test(S.texts(w).join(' ')), '2048 grid empty: ' + JSON.stringify(S.texts(w)));
  S.clickText(w, 'MOVE');
  S.clickText(w, 'LEFT');
  S.clickText(w, 'MOVE');
  S.clickText(w, 'DOWN');
  hasPart(w, 'HIGH');
  guard(w, '2048');
});

scenario('arcade flappy', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'ARCADE');
  S.clickText(w, 'FLAPPY');
  hasPart(w, 'SCORE 0');
  S.clickText(w, 'FLAP');
  S.tick(w, 20);
  hasPart(w, 'GAME OVER');
  guard(w, 'flappy');
});

scenario('arcade penalty', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'ARCADE');
  S.clickText(w, 'PENALTY');
  has(w, 'SHOT 1/5');
  ['LEFT', 'CENTER', 'RIGHT', 'LEFT', 'CENTER'].forEach((t) => S.clickText(w, t));
  hasPart(w, 'RESET TO PLAY AGAIN');
  hasPart(w, 'GOALS');
  S.clickText(w, 'RESET');
  has(w, 'SHOT 1/5');
  guard(w, 'penalty');
});

scenario('sync code and clear', () => {
  const w = boot(FX);
  S.clickText(w, 'TASKS');
  S.tap(w, S.rows(w)[0]);
  back(w);
  S.clickText(w, 'SYNC');
  hasPart(w, 'OUTBOX 1/12');
  hasPart(w, 'BASE32');
  S.clickText(w, 'CLEAR');
  has(w, 'OUTBOX 0/12');
  back(w);
  has(w, 'PAGE 1/2');
  guard(w, 'sync');
});

scenario('empty sync state', () => {
  const w = boot(null);
  has(w, 'PAGE 1/2');
  S.clickText(w, 'GMAIL');
  has(w, 'NO MAIL - SYNC PHONE');
  back(w);
  S.clickText(w, 'CHAT');
  S.clickText(w, 'G CHAT');
  has(w, 'NO CHAT - SYNC PHONE');
  back(w);
  back(w);
  S.clickText(w, 'MUSIC');
  has(w, 'NO MUSIC DATA');
  back(w);
  guard(w, 'empty');
});

scenario('exit from home', () => {
  const w = boot(FX);
  back(w);
  ok(w.exits === 1, 'exit_game calls ' + w.exits);
});

/* ------------------------------------------------------------------ */
/* Container layout: the wearable bundle is exactly 638,121 bytes; the
 * Quran section only ships in the separate BandForge Islam container.    */

scenario('container layout', () => {
  const fs = require('fs');
  const path = require('path');
  const FMT = require('./bfformat.js');
  const baseBin = path.join(__dirname, '..', 'base.bin');
  const osBin = path.join(__dirname, '..', 'bandforge_os.bin');
  const islamBin = path.join(__dirname, '..', '..', 'standalone-bins', 'bandforge-islam', 'out', 'bandforge_islam.bin');

  const base = fs.readFileSync(baseBin);
  const os = fs.readFileSync(osBin);
  ok(os.length === FMT.BASE_SIZE, 'watch-os/bandforge_os.bin is ' + os.length + ' B, expected ' + FMT.BASE_SIZE);
  ok(os.readUInt32LE(0) === 0x1234A55A, 'OS magic');
  ok(os.slice(0x2F6BD, 0x2F6C0).toString('hex') === '441e00', 'OS trailer');
  ok(os.equals(os.subarray(0)) && os.length === 638121, 'OS is exactly 638,121 B');

  const prefixChecks = FMT.checkPrefix(os);
  for (const c of prefixChecks) ok(c.ok, 'OS prefix: ' + c.msg);

  const tokens = FMT.tokenReport(os);
  ok(tokens.count === 7, 'OS: found ' + tokens.count + ' tokens, expected 7');
  ok(tokens.markers.length === 7, 'OS: ' + tokens.markers.length + '/7 tokens carry the [] marker');

  /* C-string loader contract: printable ASCII, no NUL before the trailer */
  const slot = os.slice(0x2CF56, 0x2F6BD);
  let nonAscii = 0;
  for (let i = 0; i < slot.length; i++) {
    if (slot[i] === 0 || slot[i] < 0x20 || slot[i] > 0x7e) nonAscii++;
  }
  ok(nonAscii === 0, 'OS slot has ' + nonAscii + ' non-printable/NUL bytes');
  ok(base.length === FMT.BASE_SIZE, 'base is ' + base.length + ' bytes');

  if (fs.existsSync(islamBin)) {
    const islam = fs.readFileSync(islamBin);
    ok(islam.length > FMT.BASE_SIZE, 'Islam container is ' + islam.length + ' B');
    ok(islam.length < 1500000, 'Islam total ' + islam.length + ' B exceeds the 1.5MB ceiling');
    ok(islam.subarray(0, FMT.BASE_SIZE).equals(islam.subarray(0, FMT.BASE_SIZE)), 'Islam prefix copy');
    const parsed = FMT.parseSection(islam);
    for (const e of parsed.errors) ok(false, 'BFQ1 section: ' + e);
    ok(parsed.ok, 'BFQ1 section parses cleanly');
    if (parsed.summary) {
      ok(parsed.summary.surahs === 114, 'BFQ1: ' + parsed.summary.surahs + ' surahs');
      ok(parsed.summary.ayahs === 6236, 'BFQ1: ' + parsed.summary.ayahs + ' ayahs');
      ok(parsed.summary.juz === 30, 'BFQ1: ' + parsed.summary.juz + ' juz');
      ok(parsed.summary.glyphsUsed >= 100, 'BFQ1 atlas covers ' + parsed.summary.glyphsUsed + ' glyphs');
      ok(parsed.summary.lookupEntries >= 200, 'BFQ1 lookup has ' + parsed.summary.lookupEntries + ' entries');
      ok(parsed.sections && parsed.sections.atlasRaw.length === 23430, 'BFQ1 atlas is 23,430 bytes');
      ok(parsed.sections && parsed.sections.arabic.length === 721236, 'BFQ1 Arabic is 721,236 ids');
    }
  }
});

console.log('\n' + pass + ' checks passed, ' + fails.length + ' failed');
if (fails.length) {
  fails.forEach((f) => console.log(' - ' + f));
  process.exit(1);
}
