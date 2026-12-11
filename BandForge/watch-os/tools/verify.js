#!/usr/bin/env node
/*
 * verify.js -- behavioural test suite for BDFOS.
 *
 * Boots the packed bundle in the mock Vela runtime from sim.js, injects
 * realistic sync data, and drives every screen with taps, menu, back,
 * pager and tick events. Run from watch-os/ after tools/assemble-test.js.
 */
'use strict';
const S = require('./sim');

const NOW = new Date();
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const days = [];
for (let k = 0; k < 14; k++) {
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

function boot(fixtures) {
  const w = S.boot(fixtures);
  ok(!w.bootError, 'boot error: ' + (w.bootError && w.bootError.message));
  ok(w.problems.length === 0, 'runtime problems: ' + w.problems.join('; '));
  ok(w.objects.length === 60, 'object pool is ' + w.objects.length + ', expected 60');
  ok(w.events.length === 41, 'event count is ' + w.events.length + ', expected 41');
  ok(w.events.length <= 64, 'event budget ' + w.events.length + '/64');
  ok(w.intervals.length === 1, 'interval count ' + w.intervals.length);
  return w;
}

function pager(w, dir) {
  const o = S.clickable(w).filter((x) => x.kind === 'img' && x.src === 'R_67.bin' && x.y === 0 && x.x === (dir > 0 ? 148 : 56))[0];
  ok(!!o, 'pager ' + (dir > 0 ? 'right' : 'left') + ' not clickable');
  if (o) S.tap(w, o);
}

function back(w) { S.clickImg(w, 'return.bin', 0, 10); }

function scenario(name, fn) {
  try { fn(); } catch (e) { fails.push(name + ': ' + e.message); console.log('FAIL ' + name + ': ' + e.message); }
}

/* ------------------------------------------------------------------ */
scenario('boot', () => {
  const w = boot(FX);
  has(w, 'BANDFORGE OS');
  has(w, 'PAGE 1/2');
  ['GMAIL', 'CHAT', 'TASKS', 'NOTES'].forEach((t) => has(w, t));
  ok(S.dump(w).length > 0, 'home screen is empty');
  ok(w.events.length <= 64, 'addEvent budget exceeded');
  ok(w.objects.filter((o) => o.kind === 'label' && o.font !== 4163).length === 0, 'non-4163 font');
  /* every label has the required font, images do not */
  ok(w.objects.filter((o) => o.kind === 'img').every((o) => o.src && o.src.slice(-4) === '.bin'), 'image without .bin src');
});

scenario('home page 2', () => {
  const w = boot(FX);
  pager(w, 1);
  has(w, 'PAGE 2/2');
  ['CALENDAR', 'MUSIC', 'REMOTE', 'ARCADE'].forEach((t) => has(w, t));
  pager(w, -1);
  has(w, 'PAGE 1/2');
});

scenario('gmail read and reply', () => {
  const w = boot(FX);
  S.clickText(w, 'GMAIL');
  has(w, 'GMAIL');
  hasPart(w, 'MAIL');
  const rows = S.rows(w);
  ok(rows.length === 4, 'gmail page rows ' + rows.length);
  ok(rows[0].text.indexOf('Alice Riv') >= 0, 'first row sender: ' + rows[0].text);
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
});

scenario('gmail paging and reply from menu scribble', () => {
  const w = boot(FX);
  S.clickText(w, 'GMAIL');
  pager(w, 1);
  hasPart(w, 'PAGE 2/2');
  S.tap(w, S.rows(w)[0]);
  hasPart(w, 'Want to grab lunch');
  S.clickText(w, 'REPLY');
  S.clickText(w, 'MENU');
  has(w, 'TAP THE 4X4 GRID');
  const p = S.pads(w);
  ok(p.length === 16, 'scribble grid pads ' + p.length);
  [0, 5, 10].forEach((i) => S.tap(w, p[i]));
  S.clickText(w, 'SEND');
  hasPart(w, 'QUEUED 1');
  back(w);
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
});

scenario('tasks toggle and filter', () => {
  const w = boot(FX);
  S.clickText(w, 'TASKS');
  const rows = S.rows(w);
  ok(rows.length === 4, 'task rows ' + rows.length);
  ok(rows[0].text.indexOf('[ ] Ship BDFOS build') === 0, 'task row text: ' + rows[0].text);
  S.tap(w, rows[0]);
  hasPart(w, '[x] Ship BDFOS build');
  S.clickText(w, 'MENU');
  hasPart(w, 'Today  3');
  ok(S.rows(w).length === 3, 'filtered task rows ' + S.rows(w).length);
  S.clickText(w, 'MENU');
  hasPart(w, 'Watch  1');
  back(w);
});

scenario('notes tree, edit mode, delete and create', () => {
  const w = boot(FX);
  S.clickText(w, 'NOTES');
  has(w, 'GNOTES');
  has(w, 'OFFLINE');
  ok(S.rows(w).length === 4, 'notes root rows ' + S.rows(w).length);
  S.clickContains(w, 'Work');
  ok(S.rows(w).length === 1, 'notes folder rows ' + S.rows(w).length);
  S.tap(w, S.rows(w)[0]);
  hasPart(w, 'Notes from standup');
  back(w);
  hasPart(w, 'Work  1');
  back(w);
  S.clickText(w, 'MENU');
  hasPart(w, 'EDIT MODE');
  const del = S.rows(w).filter((r) => r.text.indexOf('Groceries') >= 0)[0];
  ok(!!del, 'Groceries row missing');
  S.tap(w, del);
  has(w, 'DELETE ITEM');
  S.clickText(w, 'DELETE ITEM');
  has(w, 'CONFIRM DELETE');
  S.clickText(w, 'CONFIRM DELETE');
  notText(w, '[N] Groceries');
  S.clickText(w, 'MENU');
  has(w, 'NEW NOTE');
  has(w, 'NEW FOLDER');
  S.clickText(w, 'NEW NOTE');
  ok(S.pads(w).length === 16, 'note scribble pads ' + S.pads(w).length);
  S.tap(w, S.pads(w)[0]);
  S.tap(w, S.pads(w)[6]);
  S.clickText(w, 'SEND');
  hasPart(w, 'QUEUED');
});

scenario('offline notes tab', () => {
  const w = boot(FX);
  S.clickText(w, 'NOTES');
  S.clickText(w, 'OFFLINE');
  hasPart(w, 'Offline');
  back(w);
  has(w, 'PAGE 1/2');
});

scenario('calendar week, days, day', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'CALENDAR');
  hasPart(w, 'WKS');
  const weeks = S.rows(w);
  ok(weeks.length === 2, 'week rows ' + weeks.length);
  S.tap(w, weeks[0]);
  hasPart(w, 'DAYS');
  ok(S.tiles(w).length === 4, 'day tiles ' + S.tiles(w).length);
  S.tap(w, S.tiles(w)[0]);
  hasPart(w, 'Standup');
  back(w);
  pager(w, 1);
  hasPart(w, 'PAGE 2/2');
  back(w);
  back(w);
  has(w, 'PAGE 2/2');
});

scenario('music transport and volume', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'MUSIC');
  has(w, 'Emerald Run');
  S.clickText(w, 'PLAY');
  has(w, 'PAUSE');
  S.clickText(w, 'NEXT TRACK');
  has(w, 'Midnight Bins');
  S.clickText(w, 'HEADPHONES  8');
  has(w, 'HEADPHONES  9');
  S.clickText(w, 'SPEAKER  12');
  has(w, 'SPEAKER  13');
  S.clickText(w, 'MENU');
  has(w, 'Emerald Run');
  back(w);
});

scenario('remote targets and popup pages', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'REMOTE');
  ['UP', 'DOWN', 'LEFT', 'RIGHT'].forEach((t) => has(w, t));
  S.clickText(w, 'UP');
  hasPart(w, 'QUEUED 1');
  S.clickText(w, 'MENU');
  has(w, 'TARGET');
  S.clickText(w, 'TARGET');
  S.clickText(w, 'MENU');
  S.clickText(w, 'PLAY');
  hasPart(w, 'QUEUED 2');
  S.clickText(w, 'MENU');
  pager(w, 1);
  has(w, 'VOL +');
  S.clickText(w, 'VOL +');
  hasPart(w, 'QUEUED 3');
  back(w);
});

scenario('arcade snake', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'ARCADE');
  has(w, 'SNAKE');
  S.clickText(w, 'SNAKE');
  hasPart(w, 'SCORE 0');
  S.tap(w, S.pads(w)[7]);
  S.tick(w, 14);
  hasPart(w, 'GAME OVER');
  S.clickText(w, 'MENU');
  hasPart(w, '4 GAMES');
});

scenario('arcade 2048', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'ARCADE');
  S.clickText(w, '2048');
  hasPart(w, 'SCORE');
  ok(/[24]/.test(S.texts(w).join(' ')), '2048 grid empty: ' + JSON.stringify(S.texts(w)));
  S.tap(w, S.pads(w)[7]);
  S.tap(w, S.pads(w)[7]);
  hasPart(w, 'HIGH');
  S.clickText(w, 'MENU');
  hasPart(w, '4 GAMES');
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
  S.clickText(w, 'MENU');
  hasPart(w, '4 GAMES');
});

scenario('arcade penalty', () => {
  const w = boot(FX);
  pager(w, 1);
  S.clickText(w, 'ARCADE');
  S.clickText(w, 'PENALTY');
  has(w, 'SHOT 1/5');
  const p = S.pads(w);
  [0, 1, 2, 0, 1].forEach((i) => S.tap(w, p[i]));
  hasPart(w, 'RESET TO PLAY AGAIN');
  hasPart(w, 'GOALS');
  S.clickText(w, 'NEW');
  has(w, 'SHOT 1/5');
  S.clickText(w, 'MENU');
  hasPart(w, '4 GAMES');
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
  has(w, 'NO CODE');
  back(w);
  has(w, 'PAGE 1/2');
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
  pager(w, 1);
  S.clickText(w, 'MUSIC');
  has(w, 'NO MUSIC DATA');
  back(w);
});

scenario('exit from home', () => {
  const w = boot(FX);
  back(w);
  ok(w.exits === 1, 'exit_game calls ' + w.exits);
});

/* ------------------------------------------------------------------ */
/* BFQ1 container layout: the 638,121-byte legacy prefix stays
 * byte-identical and the self-describing Quran section rides after it.   */

scenario('BFQ1 section layout', () => {
  const fs = require('fs');
  const path = require('path');
  const FMT = require('./bfformat.js');
  const baseBin = path.join(__dirname, '..', 'base.bin');
  const bfq1Bin = path.join(__dirname, '..', 'bandforge_os.bin');

  if (!fs.existsSync(bfq1Bin)) {
    ok(false, 'BFQ1: bandforge_os.bin missing');
    return;
  }

  const base = fs.readFileSync(baseBin);
  const bfq1 = fs.readFileSync(bfq1Bin);

  ok(base.length === FMT.BASE_SIZE, 'BFQ1 base is ' + base.length + ' bytes');
  ok(bfq1.length >= FMT.BASE_SIZE, 'BFQ1 container is ' + bfq1.length + ' bytes');
  ok(bfq1.length < 1500000, 'BFQ1 total ' + bfq1.length + ' B exceeds the 1.5MB partition ceiling');

  /* the first 638,121 bytes are the audited legacy container: the JS slot and
   * declared art payloads may differ from stock, but every other byte -- in
   * particular the stock resource list at 0x2F6BD -- must be identical. */
  const prefixChecks = FMT.checkPrefix(bfq1);
  for (const c of prefixChecks) ok(c.ok, 'BFQ1 prefix: ' + c.msg);

  const tokens = FMT.tokenReport(bfq1);
  ok(tokens.count === 7, 'BFQ1: found ' + tokens.count + ' BANDFORGE tokens, expected 7');
  ok(tokens.markers.length === 7, 'BFQ1: ' + tokens.markers.length + '/7 tokens carry the [] marker');

  const parsed = FMT.parseSection(bfq1);
  for (const e of parsed.errors) ok(false, 'BFQ1 section: ' + e);
  ok(parsed.ok, 'BFQ1 section parses cleanly');
  if (parsed.summary) {
    ok(parsed.summary.surahs === 114, 'BFQ1: ' + parsed.summary.surahs + ' surahs');
    ok(parsed.summary.ayahs === 6236, 'BFQ1: ' + parsed.summary.ayahs + ' ayahs');
    ok(parsed.summary.juz === 30, 'BFQ1: ' + parsed.summary.juz + ' juz');
    ok(parsed.summary.glyphsUsed >= 100, 'BFQ1 atlas covers ' + parsed.summary.glyphsUsed + ' glyph ids used by the corpus');
    ok(parsed.summary.lookupEntries >= 200, 'BFQ1 lookup table has ' + parsed.summary.lookupEntries + ' entries');
    ok(parsed.sections && parsed.sections.atlasRaw.length === 23430, 'BFQ1 atlas is 23,430 bytes');
    ok(parsed.sections && parsed.sections.arabic.length === 721236, 'BFQ1 Arabic corpus is 721,236 ids');
  }
});

console.log('\n' + pass + ' checks passed, ' + fails.length + ' failed');
if (fails.length) {
  fails.forEach((f) => console.log(' - ' + f));
  process.exit(1);
}
