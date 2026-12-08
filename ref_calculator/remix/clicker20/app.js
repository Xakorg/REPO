/*
 * clicker20.js -- "CLICKER", a 20-upgrade idle clicker for the
 * Xiaomi Smart Band 8, hosted inside the mb8_cal_1.1.0 container.
 * Single screen + 5-page shop. Only the on-device proven API is used:
 *   create_img / create_label / addEvent(o,[7],cb) / set_label_text /
 *   set_label_font / set_label_color / set_label_content_align /
 *   set_obj_hidden / set_obj_display / set_img_src / exit_game
 * Date is optional: without it passive income is 0 and everything else works.
 */
var F = 4163, EV = [7];
var WH = 0xFFFFFF, GR = 0x8FA3B8, AC = 0x00C853, GD = 0x7CFFB2, AM = 0xFFB84D;
var N = 20;
/* name, baseCost, cpc, cps, growth */
var U = [
  ["SPRING",  15,      1,     0,     1.15],
  ["GLOVE",   110,     3,     0,     1.17],
  ["MAGNET",  800,     9,     0,     1.19],
  ["GEAR",    5000,    26,    0,     1.21],
  ["SERVO",   30000,   75,    0,     1.23],
  ["PISTON",  190000,  220,   0,     1.25],
  ["TURBO",   1200000, 650,   0,     1.27],
  ["QUANT",   8000000, 2000,  0,     1.29],
  ["RELIC",   5e7,     6500,  0,     1.31],
  ["NEXUS",   3e8,     20000, 0,     1.33],
  ["COIL",    40,      0,     1,     1.19],
  ["DYNAMO",  380,     0,     4,     1.21],
  ["PANEL",   3000,    0,     14,    1.23],
  ["REACTOR", 24000,   0,     48,    1.25],
  ["FUSION",  160000,  0,     160,   1.27],
  ["PLASMA",  1.3e6,   0,     550,   1.29],
  ["STELLAR", 1e7,     0,     1900,  1.31],
  ["NOVA",    8e7,     0,     7000,  1.33],
  ["VOID",    6e8,     0,     25000, 1.35],
  ["OMEGA",   4e9,     0,     90000, 1.40]
];

var lv = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
var sc = 0, pg = 0, pc = 0, last = 0, OBJ = [], L = { row: [] };

function reg(o) { OBJ[OBJ.length] = o; return o; }
function lb(x, y, w, h, t, c) {
  var o = create_label(0, x, y, w, h);
  set_label_font(o, F);
  set_label_color(o, c);
  set_label_content_align(o, 3);
  set_label_text(o, t);
  return reg(o);
}
function im(n, x, y) { return reg(create_img(0, n, x, y)); }
/* one 42x42 R_67 tile per 42px cell -- the wash is kept inside its slot */
function zn(x, y, w, h, cb) {
  var i, j, o;
  for (j = 0; j * 42 < h; j++)
    for (i = 0; i * 42 < w; i++) {
      o = reg(create_img(0, "R_67.bin", x + i * 42, y + j * 42));
      addEvent(o, EV, cb);
    }
}

function nowms() {
  try { return (typeof Date != "undefined" && Date.now) ? Date.now() : 0; }
  catch (e) { return 0; }
}
function mul() { return 1 + 0.25 * pc; }
function cpc() { var s = 1, i; for (i = 0; i < N; i++) s = s + U[i][2] * lv[i]; return s * mul(); }
function cps() { var s = 0, i; for (i = 0; i < N; i++) s = s + U[i][3] * lv[i]; return s * mul(); }
function cost(i) { return Math.ceil(U[i][1] * Math.pow(U[i][4], lv[i])); }

/* compact 1.2K / 34M / 5.6B -- max 5 chars, always fits 136px */
function fm(v) {
  var s = "KMGTP", i = -1, x = v;
  if (!(v > 0)) return "0";
  if (v < 1000) return "" + (v | 0);
  if (x > 1e17) x = 1e17;
  while (x >= 1000 && i < 4) { x = x / 1000; i++; }
  if (x > 999) x = 999;
  return (x < 10 ? x.toFixed(1) : "" + (x | 0)) + s.charAt(i);
}

/* lazy passive income: only ever evaluated from a timestamp delta */
function sync() {
  var t = nowms(), d;
  if (t && last) {
    d = (t - last) / 1000;
    if (d > 0 && d < 3600) sc = sc + cps() * d;
  }
  if (t) last = t;
}

function paint() {
  var i, k, c;
  set_label_text(L.title, "CLICKER x" + mul().toFixed(2));
  set_label_text(L.score, fm(sc));
  set_label_text(L.cpc, "CPC " + fm(cpc()));
  set_label_text(L.cps, "CPS " + fm(cps()));
  set_label_text(L.shop, "SHOP " + (pg + 1) + "/5");
  set_label_text(L.page, (pg + 1) + "/5");
  for (i = 0; i < 4; i++) {
    k = pg * 4 + i;
    c = cost(k);
    set_label_text(L.row[i], U[k][0] + " " + fm(c));
    set_label_color(L.row[i], sc >= c ? AC : GR);
  }
  set_label_text(L.pre, sc >= 1e6 ? "PRESTIGE +25%" : "PRESTIGE 1.0M");
  set_label_color(L.pre, sc >= 1e6 ? AM : GR);
}

function tap() { sync(); sc = sc + cpc(); paint(); }
function buy(r) {
  var k = pg * 4 + r, c;
  sync();
  if (k >= N) return;
  c = cost(k);
  if (sc >= c) { sc = sc - c; lv[k]++; paint(); }
}
function nav(d) { sync(); pg = (pg + d + 5) % 5; paint(); }
function pres() {
  var i;
  sync();
  if (sc < 1e6) return;
  pc++;
  sc = 0;
  for (i = 0; i < N; i++) lv[i] = 0;
  last = nowms();
  paint();
}

function resourceInit() {
  var i, o;
  create_img(0, "bg.bin", 0, 0);
  o = im("return.bin", 6, 6);
  addEvent(o, EV, function () { try { exit_game(); } catch (e) {} });
  o = im("up.bin", 64, 6);
  addEvent(o, EV, function () { nav(-1); });
  o = im("down.bin", 136, 6);
  addEvent(o, EV, function () { nav(1); });

  im("reset.bin", 45, 168);
  zn(54, 177, 84, 42, tap);

  for (i = 0; i < 4; i++) {
    L.row[i] = lb(6, 266 + i * 46, 136, 30, "", GR);
  }
  zn(144, 260, 42, 42, function () { buy(0); });
  zn(144, 306, 42, 42, function () { buy(1); });
  zn(144, 352, 42, 42, function () { buy(2); });
  zn(144, 398, 42, 42, function () { buy(3); });

  zn(144, 444, 42, 42, pres);

  L.title = lb(6, 78, 180, 26, "CLICKER x1.00", WH);
  L.score = lb(6, 106, 180, 34, "0", WH);
  L.cpc = lb(6, 142, 84, 24, "CPC 1", AC);
  L.cps = lb(102, 142, 84, 24, "CPS 0", AC);
  L.shop = lb(6, 232, 180, 24, "SHOP 1/5", GD);
  L.page = lb(108, 13, 28, 30, "1/5", GR);
  L.pre = lb(6, 450, 132, 30, "PRESTIGE 1.0M", GR);

  last = nowms();
  paint();
}

function main() { try { resourceInit(); } catch (e) {} }
main();
