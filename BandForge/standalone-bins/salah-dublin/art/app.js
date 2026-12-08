/*
 * SALAH -- prayer times and a live next-prayer countdown for Dublin.
 * Xiaomi Smart Band 8 (Vela JS), patched into the mb8_cal_1.1.0 container.
 *
 * Sun model: PrayTimes-style. Julian day -> solar declination + equation of
 * time -> solar noon -> hour angles. MWL angles 18/17, Asr with shadow
 * factor 1, Maghrib = sunset (+0). High latitude uses the angle-based night
 * portion because Dublin never drops below -18 deg around midsummer.
 * Europe/Dublin DST follows the EU rule (last Sun Mar 01:00 UTC until last
 * Sun Oct 01:00 UTC), so winter is UTC+0 and summer UTC+1.
 *
 * Only the API surface proven on the band is used:
 *   create_img create_label addEvent(obj,[7],cb)
 *   set_label_text / font / color / content_align, set_obj_hidden /
 *   set_obj_display / set_img_src / exit_game
 * Date and setInterval are optional; every access is guarded and the app
 * falls back to 2026-12-05 12:00 with a static clock when Date is missing.
 */

var FONT = 4163, GOLD = 0xF2C14E, MUTE = 0x8FA39A, EV = [7];
var LAT = 53.3498, LNG = -6.2603, D2R = Math.PI / 180;
var NM = ["FAJR", "DHUHR", "ASR", "MAGHRIB", "ISHA"];
var MO = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
var FB = [2026, 12, 5, 43200];          /* fixed reference: 2026-12-05 12:00 */

var OFF = 0, S = [], nameL = [], timeL = [];
var clockL, nextL, cntL, dayL, dateL;

function reg(o) { S[S.length] = o; return o; }
function lbl(x, y, w, h, t, c) {
  var o = create_label(0, x, y, w, h);
  set_label_font(o, FONT);
  set_label_color(o, c);
  set_label_content_align(o, 3);
  set_label_text(o, t);
  return reg(o);
}
function p2(n) { return n < 10 ? "0" + n : "" + n; }

/* ---------------- sun ---------------- */
function sn(a) { return Math.sin(a * D2R); }
function cs(a) { return Math.cos(a * D2R); }
function fx(a, b) { return ((a % b) + b) % b; }

/* days since 1970-01-01, proleptic Gregorian (Hinnant) */
function days(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  var e = Math.floor(y / 400), yo = y - e * 400;
  return e * 146097 + yo * 365 + ((yo / 4) | 0) - ((yo / 100) | 0)
    + (((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) | 0) + d - 1 - 719468;
}
/* declination (deg) and equation of time (hours) at jd + t hours */
function sun(jd, t) {
  var D = jd + t / 24 - 2451545, g = fx(357.529 + 0.98560028 * D, 360),
    q = fx(280.459 + 0.98564736 * D, 360),
    L = fx(q + 1.915 * sn(g) + 0.020 * sn(2 * g), 360),
    e = 23.439 - 0.00000036 * D,
    ra = fx(Math.atan2(cs(e) * sn(L), cs(L)) / D2R / 15, 24);
  return [Math.asin(sn(e) * sn(L)) / D2R, fx(q / 15 - ra, 24)];
}
/* time (h) when the sun sits at altitude -deg, before (back) or after noon */
function ang(deg, t, jd, back) {
  var p = sun(jd, t), n = fx(12 - p[1], 24),
    x = (-sn(deg) - sn(p[0]) * sn(LAT)) / (cs(p[0]) * cs(LAT));
  x = x > 1 ? 1 : x < -1 ? -1 : x;
  var h = Math.acos(x) / D2R / 15;
  return n + (back ? -h : h);
}
/* EU DST: +1 from the last Sunday of March to the last Sunday of October */
function dst(y, m, d) {
  if (m > 3 && m < 10) return 1;
  var l = 31 - fx(days(y, m, 31) + 4, 7);
  if (m == 3) return d >= l ? 1 : 0;
  if (m == 10) return d < l ? 1 : 0;
  return 0;
}
/* five prayer times in minutes after local midnight */
function calc(y, m, d) {
  var jd = days(y, m, d) + 2440587.5 - LNG / 360,
    f = 5, r = 6, z = 12, a = 13, s = 18, i = 19, k, aa;
  for (k = 0; k < 2; k++) {
    aa = -Math.atan(1 / (1 + Math.tan(Math.abs(LAT - sun(jd, a)[0]) * D2R))) / D2R;
    f = ang(18, f, jd, 1);
    r = ang(0.833, r, jd, 1);
    z = fx(12 - sun(jd, z)[1], 24);
    a = ang(aa, a, jd, 0);
    s = ang(0.833, s, jd, 0);
    i = ang(17, i, jd, 0);
  }
  var nt = fx(r - s, 24);
  if (fx(r - f, 24) > 0.3 * nt) f = fx(r - 0.3 * nt, 24);
  if (fx(i - s, 24) > 0.2833 * nt) i = fx(s + 0.2833 * nt, 24);
  var tz = dst(y, m, d) - LNG / 15;
  return [f, z, a, s, i].map(function (v) {
    v = fx(v + tz, 24) * 60;
    return Math.round(v);
  });
}

/* ---------------- calendar ---------------- */
function dim(y, m) {
  if (m == 2) return (y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)) ? 29 : 28;
  return [31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}
function bump(y, m, d, n) {
  d += n;
  while (d < 1) { m--; if (m < 1) { m = 12; y--; } d += dim(y, m); }
  while (d > dim(y, m)) { d -= dim(y, m); m++; if (m > 12) { m = 1; y++; } }
  return [y, m, d];
}
/* [y, m, d, seconds after local midnight] or the fixed reference */
function now() {
  try {
    if (typeof Date == "undefined") return FB;
    var t = new Date(), y = t.getFullYear(), m = t.getMonth() + 1, d = t.getDate(),
      h = t.getHours(), n = t.getMinutes(), s = t.getSeconds();
    if (y > 1900 && y < 2200 && m > 0 && m < 13 && d > 0 && d < 32 &&
      h >= 0 && h < 24 && n >= 0 && n < 60 && s >= 0 && s < 60)
      return [y, m, d, h * 3600 + n * 60 + s];
  } catch (e) { }
  return FB;
}

/* ---------------- text ---------------- */
function hhmm(t) {
  var h = (t / 60) | 0, m = Math.round(t - h * 60);
  if (m > 59) { m -= 60; h++; }
  return p2(h % 24) + ":" + p2(m);
}
function hms(v) {
  if (v < 0) v = 0;
  var h = (v / 3600) | 0, m = ((v - h * 3600) / 60) | 0;
  return "-" + p2(h) + ":" + p2(m) + ":" + p2(v - h * 3600 - m * 60);
}

/* ---------------- paint ---------------- */
function paint() {
  var t = now(), o = OFF, dd = bump(t[0], t[1], t[2], o), T = calc(dd[0], dd[1], dd[2]),
    nx = -1, left = 0, i, c, tm;
  if (o == 0) {
    nx = 0;
    while (nx < 5 && T[nx] * 60 <= t[3]) nx++;
    if (nx < 5) {
      left = T[nx] * 60 - t[3];
    } else {
      tm = bump(dd[0], dd[1], dd[2], 1);
      nx = 0;
      left = 86400 - t[3] + calc(tm[0], tm[1], tm[2])[0] * 60;
    }
  }
  set_label_text(clockL, hhmm(t[3] / 60));
  if (nx >= 0) {
    set_label_text(nextL, "NEXT  " + NM[nx]);
    set_label_text(cntL, hms(Math.round(left)));
  } else {
    set_label_text(nextL, "PRAYER TIMES");
    set_label_text(cntL, "--:--:--");
  }
  set_label_text(dayL, o == 0 ? "TODAY" : o == 1 ? "TOMORROW" : o == -1 ? "YESTERDAY"
    : (o > 0 ? "+" : "") + o + " DAYS");
  set_label_text(dateL, p2(dd[2]) + " " + MO[dd[1] - 1]);
  for (i = 0; i < 5; i++) {
    c = i == nx ? GOLD : MUTE;
    set_label_color(nameL[i], c);
    set_label_color(timeL[i], c);
    set_label_text(nameL[i], NM[i]);
    set_label_text(timeL[i], hhmm(T[i]));
  }
}

function step(n) {
  OFF = OFF + n;
  if (OFF < -7) OFF = -7;
  if (OFF > 7) OFF = 7;
  paint();
}

function init() {
  var o, i;
  reg(create_img(0, "bg.bin", 0, 0));
  o = reg(create_img(0, "return.bin", 6, 6));
  addEvent(o, EV, function () { exit_game(); });

  lbl(64, 12, 122, 30, "SALAH", GOLD);
  lbl(64, 44, 122, 24, "DUBLIN", MUTE);
  clockL = lbl(6, 84, 180, 36, "--:--", 0xFFFFFF);
  nextL = lbl(6, 122, 180, 24, "NEXT", GOLD);
  cntL = lbl(6, 148, 180, 30, "--:--:--", GOLD);
  dayL = lbl(6, 182, 180, 24, "TODAY", MUTE);

  for (i = 0; i < 5; i++) {
    nameL[i] = lbl(6, 226 + i * 38, 96, 30, NM[i], MUTE);
    timeL[i] = lbl(102, 226 + i * 38, 84, 30, "--:--", MUTE);
  }

  dateL = lbl(56, 441, 80, 30, "-- ---", MUTE);
  o = reg(create_img(0, "left.bin", 6, 434));
  addEvent(o, EV, function () { step(-1); });
  o = reg(create_img(0, "right.bin", 142, 434));
  addEvent(o, EV, function () { step(1); });

  paint();
  try {
    if (typeof setInterval == "function") setInterval(paint, 1000);
  } catch (e) { }
}

init();
