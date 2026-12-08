/*
 * football_tracker.js -- "MATCH DAY", a Football Match Tracker for the
 * Xiaomi Smart Band 8, built inside the container format of mb8_cal_1.1.0.bin.
 * ---------------------------------------------------------------------------
 * Screens
 *   0 HOME  : GO! pill, score line, SQUAD button
 *   1 MATCH : live scoreboard, automatic clock, tap a team to score
 *   2 SQUAD : line-up
 *
 * Only the API surface proven to exist on the Band 8 is used:
 *   create_img(layer,name,x,y)      create_label(layer,x,y,w,h)
 *   addEvent(obj,EV,cb)  (EV=[7] == tap)
 *   set_label_text / set_label_font / set_label_color / set_label_content_align
 *   set_obj_hidden / set_obj_display / exit_game
 *
 * Assets the bundle must contain (same names as the calculator):
 *   bg.bin     192x490 RGB565   background
 *   n_2.bin     42x42  BGRA     generic button
 *   reset.bin  102x60  BGRA     GO pill
 *   return.bin  51x68  BGRA     exit
 *   R_67.bin    42x42  BGRA     invisible tap target (alpha 51)
 *
 * Everything below is plain JS: swap HT/AT/SQ, recolor, reflow.
 */

var FONT = 4163, GREY = 0xAAAAAA, WHITE = 0xFFFFFF, ACC = 0x00C853, RED = 0xFF5A66;
var HT = "ARS", AT = "LIV";
var SQ = ["RAYA     GK", "WHITE    DF", "ODEGAARD MF", "JESUS    FW"];
var EV = [7];

var scr = 0, hs = 0, as = 0, secs = 0, run = 0, t0 = 0, und = [];
var S = [[], [], []];
var hscL, ascL, clkL, liveL, matchL;

function reg(s, o) { S[s][S[s].length] = o; return o; }

function lbl(s, x, y, w, h, t, c) {
  var o = create_label(0, x, y, w, h);
  set_label_font(o, FONT);
  set_label_color(o, c == null ? GREY : c);
  set_label_content_align(o, 3);
  set_label_text(o, t);
  return reg(s, o);
}

function img(s, nm, x, y) { return reg(s, create_img(0, nm, x, y)); }

/* one 42x42 R_67 tile per 42px cell, so any rect becomes tappable */
function zone(s, x, y, w, h, cb) {
  var i, j, o;
  for (j = 0; j * 42 < h; j++)
    for (i = 0; i * 42 < w; i++) {
      o = create_img(0, "R_67.bin", x + i * 42, y + j * 42);
      addEvent(o, EV, cb);
      reg(s, o);
    }
}

function pad2(n) { return n < 10 ? "0" + n : "" + n; }
function mmss(t) { var m = (t / 60) | 0; return pad2(m) + ":" + pad2(t - m * 60); }
function nowms() {
  try { return (typeof Date != "undefined" && Date.now) ? Date.now() : 0; }
  catch (e) { return 0; }
}

function show() {
  var s, i;
  for (s = 0; s < 3; s++)
    for (i = 0; i < S[s].length; i++)
      if (s == scr) set_obj_display(S[s][i]); else set_obj_hidden(S[s][i]);
}

function refresh() {
  var m = (secs / 60) | 0;
  if (liveL) set_label_text(liveL, m < 45 ? "1ST HALF" : m < 90 ? "2ND HALF" : "FULL TIME");
  set_label_text(clkL, mmss(secs));
  set_label_text(hscL, "" + hs);
  set_label_text(ascL, "" + as);
  set_label_text(matchL, hs + as > 0 ? HT + " " + hs + " - " + as + " " + AT : HT + "   v   " + AT);
}

function paint() { show(); refresh(); }
function go(s) { scr = s; paint(); }

function kick() { hs = 0; as = 0; secs = 0; und.length = 0; run = 1; t0 = nowms(); go(1); }

function goal(k, n) {
  if (!run) return;
  if (k == 0) hs += n; else as += n;
  und[und.length] = [k, n];
  paint();
}

function undo() {
  var u;
  if (!und.length) return;
  u = und.pop();
  if (u[0] == 0) hs = hs - u[1]; else as = as - u[1];
  if (hs < 0) hs = 0;
  if (as < 0) as = 0;
  paint();
}

function endMatch() { run = 0; go(0); }

function tick() {
  var d;
  if (run) {
    d = nowms();
    if (d && t0) secs = ((d - t0) / 1000) | 0; else secs++;
  }
  if (scr == 1) refresh();
}

function resourceInit() {
  var n, o;

  create_img(0, "bg.bin", 0, 0);
  o = create_img(0, "return.bin", 6, 6);
  addEvent(o, EV, function () { exit_game(); });

  /* ---------------- 0 : HOME ---------------- */
  img(0, "reset.bin", 45, 240);
  lbl(0, 6, 96, 180, 30, "MATCH DAY", WHITE);
  matchL = lbl(0, 6, 140, 180, 30, HT + "   v   " + AT, WHITE);
  lbl(0, 6, 186, 180, 30, "TAP GO TO KICK OFF");
  lbl(0, 6, 252, 180, 30, "GO", WHITE);
  zone(0, 54, 249, 84, 42, kick);

  img(0, "n_2.bin", 75, 400);
  lbl(0, 6, 407, 180, 30, "SQUAD", WHITE);
  zone(0, 75, 400, 42, 42, function () { go(2); });

  /* ---------------- 1 : MATCH ---------------- */
  liveL = lbl(1, 6, 86, 180, 30, "1ST HALF", ACC);
  lbl(1, 6, 120, 84, 30, HT, WHITE);
  lbl(1, 102, 120, 84, 30, AT, WHITE);
  hscL = lbl(1, 6, 150, 84, 30, "0", WHITE);
  ascL = lbl(1, 102, 150, 84, 30, "0", WHITE);
  clkL = lbl(1, 6, 196, 180, 30, "00:00", WHITE);

  img(1, "n_2.bin", 27, 240);
  lbl(1, 6, 247, 84, 30, "+1", WHITE);
  zone(1, 27, 240, 42, 42, function () { goal(0, 1); });

  img(1, "n_2.bin", 123, 240);
  lbl(1, 102, 247, 84, 30, "+1", WHITE);
  zone(1, 123, 240, 42, 42, function () { goal(1, 1); });

  img(1, "n_2.bin", 27, 300);
  lbl(1, 6, 307, 84, 30, "UNDO", WHITE);
  zone(1, 27, 300, 42, 42, undo);

  img(1, "n_2.bin", 123, 300);
  lbl(1, 102, 307, 84, 30, "END", RED);
  zone(1, 123, 300, 42, 42, endMatch);

  /* ---------------- 2 : SQUAD ---------------- */
  lbl(2, 6, 86, 180, 30, "SQUAD", WHITE);
  for (n = 0; n < 4; n++) lbl(2, 6, 140 + n * 42, 180, 30, SQ[n]);
  img(2, "n_2.bin", 75, 400);
  lbl(2, 6, 407, 180, 30, "BACK", WHITE);
  zone(2, 75, 400, 42, 42, function () { go(0); });

  paint();

  /* optional wall clock: silently skipped if the runtime has no timer */
  try { if (typeof setInterval == "function") setInterval(tick, 1000); } catch (e) {}
}

function main() { resourceInit(); }
main();
