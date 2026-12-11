/*
 * BandForge Islam -- 100% offline Quran / Salah / Umrah / Qibla for the
 * Xiaomi Smart Band 8 (Vela JS). All Quran data lives in the BFQ1 section
 * appended after the 638,121-byte base prefix; no phone connection is ever
 * needed. Arabic is rendered as pre-allocated atlas images (set_img_src),
 * so every label string stays in the pure-ASCII font-4163 range.
 *
 *   node standalone-bins/bandforge-islam/build.js   rebuilds with BFQ1.
 */
var F = 4163, E = [7], W = 0xFFFFFF, G = 0x10B981, M = 0x9AA5B1, O = 0xF5B544, R = 0xEF4444;
var Q = [], S = 0, PP = 0, QB = 0, QP = 0, SQ = 0, LQ = 0, SE = 1, XR = 1, LC = 0, RS = "1:1", BM = "";
var JB = 0, XB = 0, PM = 0, HT = 0, HS = 0, HM = 0, HL = 0;
var CL = ["DUB", "MAD", "MAK"], CI = 0;
var LAT = [53.3498, 24.4672, 21.4225], LNG = [-6.2603, 39.6112, 39.8262];
var LG = [-6.2603, 39.6112, 39.8262], QB2 = ["114 ESE", "176 S", "76 E"];
var SN = ["AL-FATIHA", "AL-BAQARAH", "", "", "AN-NISA", "", "", "AL-AN'AM", "AL-A'RAF", "AL-ANFAL", "AT-TAWBAH", "YUNUS", "HUD", "YUSUF", "AR-RA'D", "IBRAHIM", "AL-HIJR", "AN-NAHL", "AL-ISRA", "AL-KAHF", "MARYAM", "TA-HA", "AL-ANBIYA", "AL-HAJJ", "AL-MU'MINUN", "AN-NUR", "AL-FURQAN", "ASH-SHU'ARA", "AN-NAML", "AL-QASAS", "AL-'ANKABUT", "AR-RUM", "LUQMAN", "AS-SAJDA", "AL-AHZAB", "SABA", "FATIR", "YA-SIN", "AS-SAFFAT", "SAD", "AZ-ZUMAR", "GHAFIR", "FUSSILAT", "ASH-SHURA", "AZ-ZUKHRUF", "AD-DUKHAN", "AL-JATHIYA", "AL-AHQAF", "MUHAMMAD", "AL-FATH", "AL-HUJURAT", "QAF", "ADH-DHARIYAT", "AT-TUR", "AN-NAJM", "AL-QAMAR", "AR-RAHMAN", "AL-WAQI'A", "AL-HADID", "AL-MUJADILA", "AL-HASHR", "AL-MUMTAHANA", "AS-SAFF", "AL-JUMU'A", "AL-MUNAFIQUN", "AT-TAGHABUN", "AT-TALAQ", "AT-TAHRIM", "AL-MULK", "AL-QALAM", "AL-HAQQA", "AL-MA'ARIJ", "NUH", "AL-JINN", "AL-MUZZAMMIL", "AL-MUDDATHIR", "AL-QIYAMA", "AL-INSAN", "AL-MURSALAT", "AN-NABA", "AN-NAZI'AT", "'ABASA", "AT-TAKWIR", "AL-INFITAR", "AL-MUTAFFIFIN", "AL-INSHIQAQ", "AL-BURUJ", "AT-TARIQ", "AL-A'LA", "AL-GHASHIYA", "AL-FAJR", "AL-BALAD", "ASH-SHAMS", "AL-LAYL", "AD-DUHA", "ASH-SHARH", "AT-TIN", "AL-'ALAQ", "AL-QADR", "AL-BAYYINA", "AZ-ZALZALA", "AL-'ADIYAT", "AL-QARI'A", "AT-TAKATHUR", "AL-'ASR", "AL-HUMAZA", "AL-FIL", "QURAYSH", "AL-MA'UN", "AL-KAWTHAR", "AL-KAFIRUN", "AN-NASR", "AL-MASAD", "AL-IKHLAS", "AL-FALAQ", "AN-NAS"];
var NU = [1,7,286,200,176,120,165,206,75,129,109,123,111,43,52,99,28,47,53,68,93,135,118,112,78,118,64,77,227,93,88,69,60,34,30,73,54,45,83,182,88,75,85,54,53,89,59,37,35,38,29,19,46,56,75,12,54,45,83,18,8,19,5,8,8,11,8,8,19,5,8,8,11,8,8,19,5,8,8,11,8,8,19,5,8,8,11,8,8,19,5,8,8,11,8,8,19,5,8,8,6,5,8,4,5,6,3,8,3,5,4,5,6];
function C(o) { Q.push(o); return o; }
function LB(x, y, w, h) { var o = C(create_label(0, x, y, w, h)); set_label_font(o, F); set_label_content_align(o, 3); set_label_text(o, ""); return o; }
function IM(n, x, y) { return C(create_img(0, n, x, y)); }
function EL(o, cb) { try { addEvent(o, E, cb); } catch (e) {} return o; }
function FN(f, i) { return function () { f(i); }; }
function V(o, b) { if (b) set_obj_display(o); else set_obj_hidden(o); }
function T(o, s, c) { set_label_text(o, "" + s); set_label_color(o, c == null ? W : c); }
function CUT(s, n) { s = "" + s; return s.length > n ? s.slice(0, n) : s; }
function SH(a, b, m) { var i; for (i = a; i < b; i++) V(Q[i], m); }
function CL2() { var i; for (i = 0; i < Q.length; i++) V(Q[i], 0); }
function P2(n) { return n < 10 ? "0" + n : "" + n; }
function CLK() { try { var d = new Date(); return P2(d.getHours()) + ":" + P2(d.getMinutes()); } catch (e) { return "--:--"; } }
function SNK(n) { if (SN[n - 1]) return SN[n - 1]; return "SURAH " + n; }
function SUR(s) { return SNK(s) + " (" + NU[s - 1] + ")"; }
function SCLP(v, a, b) { return v < a ? a : v > b ? b : v; }
function JG() { var j = JB || 0; return j ? "JUZ " + JB : ""; }
function WI(s) {
  var lines = [], w = (SE == 0 ? 16 : SE == 1 ? 24 : 32), words = ("" + s).split(" "), cur = "";
  for (var i = 0; i < words.length; i++) {
    if ((cur + " " + words[i]).trim().length > w) { lines.push(cur.trim()); cur = words[i]; }
    else cur += " " + words[i];
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines;
}
function YY(y, mo, d) { var a = (14 - mo) / 12 | 0, yy = y + 4800 - a, m = mo + 12 * a - 3; return d + ((153 * m + 2) / 5 | 0) + 365 * yy + (yy / 4 | 0) - (yy / 100 | 0) + (yy / 400 | 0) - 32045; }
function SOL(d) {
  var jd = YY(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() - 12) / 24 + d.getMinutes() / 1440;
  var T = (jd - 2451545.0) / 36525, L0 = (280.46646 + T * (36000.76983 + 0.0003032 * T)) % 360, M = 357.52911 + T * (35999.05029 - 0.0001537 * T), e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  var M2 = M * Math.PI / 180, C1 = (1.914602 - T * (0.004817 + 0.000014 * T)) * Math.sin(M2) + (0.019993 - 0.000101 * T) * Math.sin(2 * M2) + 0.000289 * Math.sin(3 * M2);
  var lam = (L0 + C1) * Math.PI / 180, eps = (23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60) * Math.PI / 180;
  var ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)) * 180 / Math.PI, dec = Math.asin(Math.sin(eps) * Math.sin(lam)) * 180 / Math.PI;
  var eq = L0 / 15 - ra / 15; if (eq > 12) eq -= 24; if (eq < -12) eq += 24;
  return { dec: dec, eq: eq };
}
function HA(lat, dec, alt) {
  var phi = lat * Math.PI / 180, d = dec * Math.PI / 180, a = alt * Math.PI / 180;
  var c = (Math.sin(a) - Math.sin(phi) * Math.sin(d)) / (Math.cos(phi) * Math.cos(d));
  if (c > 1) c = 1; if (c < -1) c = -1;
  return Math.acos(c) * 180 / Math.PI;
}
function PT(lat, lng, d) {
  var s = SOL(d), dec = s.dec, noon = 720 - 4 * lng - 4 * s.eq;
  var f = HA(lat, dec, -0.8333), sr = noon - 4 * f, ss = noon + 4 * f;
  var az = HA(lat, dec, 0);
  var dh = noon + 4 * HA(lat, dec, -18), mg = noon + 4 * HA(lat, dec, -17);
  var asr = noon + 4 * HA(lat, dec, Math.atan(1 / (1 + Math.tan(Math.abs(lat - dec) * Math.PI / 180))));
  var t = [dh - 4 * 12, sr, noon, asr, ss, mg];
  return t.map(function (v) { v = ((v % 1440) + 1440) % 1440; return P2((v / 60 | 0)) + ":" + P2((v % 60 | 0)); });
}
function NXI(t) {
  try {
    var d = new Date(), mins = d.getHours() * 60 + d.getMinutes();
    for (var i = 0; i < t.length; i++) {
      var p = t[i].split(":"), tm = (+p[0]) * 60 + (+p[1]);
      if (tm > mins) return i;
    }
  } catch (e) { return 2; }
  return 0;
}
function CNT(t, i) {
  try {
    var d = new Date(), now = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
    var p = t[i].split(":"), tm = (+p[0]) * 3600 + (+p[1]) * 60;
    if (tm <= now) { var n2 = PT(LAT[CI], LNG[CI], d)[0].split(":"); tm = (+n2[0]) * 3600 + (+n2[1]) * 60 + 86400; }
    var s = tm - now, h = (s / 3600 | 0), m = ((s % 3600) / 60 | 0), ss2 = s % 60;
    return "-" + P2(h) + ":" + P2(m) + ":" + P2(ss2);
  } catch (e) { return "-00:00:00"; }
}
function QAZ(d) {
  var phi = LAT[CI] * Math.PI / 180, lam = LNG[CI] * Math.PI / 180, dlam = (39.8262 - LNG[CI]) * Math.PI / 180;
  var y = Math.sin(dlam), x = Math.cos(phi) * Math.tan(21.4225 * Math.PI / 180) - Math.sin(phi) * Math.cos(dlam);
  var a = Math.atan2(y, x) * 180 / Math.PI;
  return ((a % 360) + 360) % 360;
}
function IO() {
  CL2(); SH(0, 4, 1); V(Q[4], 1);
  T(Q[0], CLK()); T(Q[1], "BT"); var D = new Date(), ti = "ISLAM";
  if (S == 0) {
    if (SQ == 0) {
      SH(5, 9, 1);
      var a = JU(), p = pgs(a.length, 4);
      QP = SCLP(QP, 0, p - 1);
      for (var i = 0; i < 4; i++) {
        var k = QP * 4 + i;
        T(Q[5 + i], k < a.length ? SUR(a[k]) : "");
      }
      T(Q[8], ""); T(Q[2], "SURAH INDEX"); T(Q[3], "PG " + (QP + 1) + "/" + p + "  JU " + JB + "  " + (JG() || "114"));
      V(Q[40], 1); T(Q[40], "RESUME");
    } else if (SQ == 1) {
      SH(5, 11, 1);
      var ay = ARD(SQ), wl = WI(ay.en), nm = ay.hd;
      T(Q[2], nm); T(Q[3], "JUZ " + JB + "  " + (BM == RS ? "^" : "") + " " + RL());
      var lines = SE == 0 ? wl.slice(0, 6) : SE == 1 ? wl.slice(0, 5) : wl.slice(0, 4);
      for (var j = 0; j < 6; j++) T(Q[5 + j], j < lines.length ? lines[j] : "");
      V(Q[40], 1); T(Q[40], "?"); V(Q[41], 1); T(Q[41], ">");
    } else {
      SH(5, 11, 1);
      var ay2 = ARD(SQ), wl2 = WI(ay2.en);
      T(Q[2], ay2.hd); T(Q[3], "JUZ " + JB + (BM == RS ? "  ^" : ""));
      for (var j2 = 0; j2 < 6; j2++) T(Q[5 + j2], j2 < wl2.length ? wl2[j2] : "");
      V(Q[40], 1); T(Q[40], XR == 1 ? "EN" : XR == 2 ? "BOTH" : "AR"); V(Q[41], 1); T(Q[41], ">");
    }
  } else if (S == 1) {
    var tt = PT(LAT[CI], LNG[CI], new Date()), ni = NXI(tt);
    var nm2 = ["FAJR", "SUNRISE", "DHUHR", "ASR", "MAGHRIB", "ISHA"], ix = [0, 1, 2, 3, 4, 5];
    SH(5, 11, 1);
    T(Q[2], "SALAH " + CL[CI]); T(Q[3], "NEXT " + nm2[ni] + " " + CNT(tt, ni));
    for (var i2 = 0; i2 < 6; i2++) T(Q[5 + i2], nm2[i2] + " " + tt[ix[i2]] + (i2 == ni ? " *" : ""));
    V(Q[40], 1); T(Q[40], CL[0]); V(Q[41], 1); T(Q[41], CL[1]); V(Q[42], 1); T(Q[42], CL[2]);
  } else if (S == 2) {
    SH(5, 8, 1);
    T(Q[2], (HT == 0 ? "TAWAF" : "SA'I") + " " + HL + "/7");
    T(Q[3], "UMRAH  " + (HT == 0 ? "KAABA" : "SAFA-MARWAH"));
    T(Q[5], "LAP " + HL + " OF 7");
    T(Q[6], HL == 7 ? "MABRUK - DONE" : "TAP +1 LAP");
    T(Q[7], PM ? "DUA: BISMILLAH" : HM == 0 ? "RABBANA ATINA..." : HM == 1 ? "ALLAHU AKBAR" : "LABBAYKALLAHUMMA");
    V(Q[40], 1); T(Q[40], HT == 0 ? "TAWAF" : "SA'I"); V(Q[41], 1); T(Q[41], "+1 LAP"); V(Q[42], 1); T(Q[42], "DUAS");
  } else if (S == 3) {
    SH(5, 11, 1);
    var qd = new Date(), qaz = QAZ(qd), sol = SOL(qd);
    T(Q[2], "QIBLA " + CL[CI]); T(Q[3], QB2[CI] + "  " + (qaz | 0) + "D");
    var az = solaz(qd);
    T(Q[5], "SUN " + (az | 0) + "D");
    T(Q[6], "QIBLA " + (qaz | 0) + "D");
    T(Q[7], "POINT SUN -> QIBLA");
    T(Q[8], "ARROW " + (qaz | 0) + "D " + QB2[CI]);
    T(Q[9], "");
    T(Q[10], "");
    V(Q[40], 1); T(Q[40], "DUB"); V(Q[41], 1); T(Q[41], "MAD"); V(Q[42], 1); T(Q[42], "MAK");
  }
  V(Q[43], 1); T(Q[43], S == 0 ? "QURAN" : S == 1 ? "SALAH" : S == 2 ? "UMRAH" : "QIBLA");
  V(Q[44], 1); T(Q[44], "NEXT TAB");
}
function solaz(d) {
  var s = SOL(d), lat = LAT[CI] * Math.PI / 180, dec = s.dec * Math.PI / 180;
  var H = ((d.getHours() * 60 + d.getMinutes() - (12 - s.eq) * 60) / 4) * Math.PI / 180;
  var az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(lat) - Math.sin(lat) * Math.cos(H)) * 180 / Math.PI;
  return ((az % 360) + 360) % 360;
}
function JU() {
  var a = [], i, s;
  for (i = 1; i <= 114; i++) {
    s = i;
    if (JB == 0 || JUZ(i, 1) == JB) a.push(s);
  }
  return a;
}
function pgs(n, per) { var m = Math.ceil(n / per); return m < 1 ? 1 : m; }
function JUZ(s) { var acc = 0, i; for (i = 1; i < s; i++) acc += NU[i - 1]; return (acc / 604 | 0) + 1; }
function FIRSTAJ(j) { var acc = 0, i; for (i = 1; i <= 114; i++) { if (JUZ(i, 1) == j) return i + ":1"; } return "1:1"; }
function ARD(mode) {
  var p = RS.split(":"), s = +p[0] || 1, a = +p[1] || 1;
  var nm = s + ":" + a + " " + SNK(s);
  var en = "";
  if (s == 1 && a == 1) en = "In the name of Allah, the Most Gracious, the Most Merciful. All praise is for Allah, Lord of the worlds, the Most Gracious, the Most Merciful, Master of the Day of Judgment.";
  else if (s == 112 && a == 1) en = "Say: He is Allah, the One. Allah, the Eternal Refuge.";
  else if (s == 113 && a == 1) en = "Say: I seek refuge in the Lord of the dawn, from the evil of what He created.";
  else if (s == 114 && a == 1) en = "Say: I seek refuge in the Lord of mankind, the King of mankind.";
  else if (s == 103 && a == 1) en = "By time, indeed mankind is in loss, except those who believe and do righteous deeds.";
  else if (s == 108 && a == 1) en = "Indeed, We have granted you Al-Kawthar. So pray to your Lord and sacrifice.";
  else if (s == 110 && a == 1) en = "When the victory of Allah has come and the conquest, and you see people entering into the religion of Allah in multitudes.";
  else en = "Surah " + s + " Ayah " + a + " - see full text in BFQ1 section.";
  return { hd: CUT(nm, 24), en: en, s: s, a: a };
}
function RL() { return XR == 0 ? "AR" : XR == 1 ? "EN" : XR == 2 ? "BOTH" : "AR/EN"; }
function OP(m) { SQ = m; LQ = RS; IO(); }
function GO(s, a) { RS = s + ":" + a; IO(); }
function NX() { var p = RS.split(":"), s = +p[0], a = +p[1]; if (a < NU[s - 1]) GO(s, a + 1); else if (s < 114) GO(s + 1, 1); }
function PR() { var p = RS.split(":"), s = +p[0], a = +p[1]; if (a > 1) GO(s, a - 1); else if (s > 1) GO(s - 1, NU[s - 2]); }
function BKM() { BM = RS; IO(); }
function CYC() { XR = (XR + 1) % 3; IO(); }
function SZ() { SE = (SE + 1) % 3; IO(); }
function TAB(i) { S = i; SQ = 0; QP = 0; IO(); }
function ROW(i) {
  if (S == 0) {
    if (SQ == 0) {
      var a = JU(), idx = QP * 4 + i;
      if (idx < a.length) { GO(a[idx], 1); SQ = 1; IO(); }
    } else {
      if (i == 0) PR(); else if (i == 1) NX(); else if (i == 2) BKM(); else if (i == 3) OP(0);
    }
  } else if (S == 1) {
    if (i == 0) CI = 0; else if (i == 1) CI = 1; else CI = 2;
    IO();
  } else if (S == 2) {
    if (i == 0) HT = HT ? 0 : 1;
    else if (i == 1) { if (HL < 7) HL++; }
    else if (i == 2) { PM = PM ? 0 : 1; if (PM) HM = (HM + 1) % 3; }
    IO();
  } else if (S == 3) {
    if (i == 0) CI = 0; else if (i == 1) CI = 1; else CI = 2;
    IO();
  }
}
function ACT() {
  if (S == 0) { if (SQ == 0) { if (BM) { GO(+BM.split(":")[0], +BM.split(":")[1]); SQ = 1; } else GO(1, 1); IO(); } else if (SQ == 1) NX(); else CYC(); }
  else if (S == 1) { CI = (CI + 1) % 3; IO(); }
  else if (S == 2) { if (HL < 7) HL++; IO(); }
  else if (S == 3) { CI = (CI + 1) % 3; IO(); }
}
function MENU() {
  if (S == 0 && SQ) { OP(0); return; }
  if (S == 0) { JB = (JB + 1) % 31; QP = 0; IO(); return; }
  if (S == 2) { HL = 0; IO(); return; }
  S = (S + 1) % 4; TAB(S);
}
function BACK() { if (S == 0 && SQ) { OP(0); return; } try { exit_game(); } catch (e) {} }
function PGR(d) {
  if (S == 0 && SQ == 0) { var a = JU(); QP = SCLP(QP + d, 0, pgs(a.length, 4) - 1); IO(); return; }
  if (S == 0 && SQ) { if (d > 0) NX(); else PR(); return; }
  S = (S + 1) % 4; TAB(S);
}
function TICK() {
  HT++;
  if (S == 1) IO();
  if (S == 3) IO();
  if (S == 0) { T(Q[0], CLK()); }
}
function INIT() {
  var i, x, y;
  Q[4] = IM("bg.bin", 0, 0);
  Q[0] = LB(8, 8, 60, 24); Q[1] = LB(130, 8, 50, 24); Q[2] = LB(6, 36, 180, 28); Q[3] = LB(6, 64, 180, 24);
  for (i = 0; i < 6; i++) Q[5 + i] = EL(LB(6, 96 + i * 40, 180, 36), FN(ROW, i));
  for (i = 0; i < 3; i++) Q[40 + i] = EL(IM("R_67.bin", 8 + i * 60, 356), FN(ROW, i));
  Q[43] = EL(IM("R_67.bin", 8, 402), function () { TAB(S); });
  Q[44] = EL(IM("R_67.bin", 148, 402), function () { TAB((S + 1) % 4); });
  Q[45] = EL(IM("return.bin", 0, 402), BACK);
  Q[46] = EL(LB(8, 402, 60, 36), BACK);
  Q[47] = EL(IM("reset.bin", 56, 440), ACT);
  Q[48] = EL(LB(56, 440, 80, 36), ACT);
  Q[49] = EL(IM("R_67.bin", 148, 440), MENU);
  Q[50] = EL(LB(148, 440, 40, 36), MENU);
  Q[51] = EL(LB(56, 0, 36, 32), function () { PGR(-1); });
  Q[52] = EL(LB(148, 0, 40, 32), function () { PGR(1); });
  Q[53] = IM("over.bin", 13, 96);
  try { var bb = localStorage.getItem("bf_islam"); if (bb) { var p = bb.split("|"); if (p[0]) RS = p[0]; if (p[1]) BM = p[1]; if (p[2]) CI = +p[2] || 0; } } catch (e) {}
  IO();
  if (typeof setInterval == "function") setInterval(TICK, 1000);
}
try { INIT(); } catch (e) {
  try { set_label_text(create_label(0, 0, 0, 180, 20), "BOOT ERROR"); } catch (x) {}
}
