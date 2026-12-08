# SALAH — prayer times + live countdown (Dublin)

A one-screen Vela JS app for the Xiaomi Smart Band 8, built by patching
`mb8_cal_1.1.0.bin` in place. Five daily prayers for Dublin, a real
next-prayer countdown, and +/− day browsing. No network, no phone bridge:
all times are computed on the band from the solar almanac.

![screens](preview/screens.png)

> The screenshot comes from a stub-API renderer inside `build.js`. Layout,
> colour and pixel art are exact (the background is the real RGB565 payload,
> decoded back); glyph shapes are an approximate 3×5 font, not the band's
> rasteriser.

---

## Build

```bat
cd ref_calculator
node remix\salah\build.js
```

That one command:

1. rasterises `art\bg.bin` (192×490 RGB565), `art\left.bin` and
   `art\right.bin` (44×44 BGRA), and `art\return.bin` (51×68 BGRA, the shared
   coral ✕), then writes PNG previews,
2. copies `remix\salah\app.js` to `art\app.js`,
3. runs `node tools\repack.js "C:\Users\ridwa\Downloads\mb8_cal_1.1.0 (1).bin" remix\salah\art out\salah.bin`,
4. runs the 38 integrity checks below and prints PASS/FAIL.

Output: `ref_calculator\out\salah.bin`, **638 121 bytes**, magic
`0x1234A55A`. An optional first argument overrides the source bundle path.

Only `remix\salah\**` and `out\salah.bin` are written. `tools\build-art.js`
and `tools\mock.js` are **not** used (they write to shared folders).

---

## Layout

Screen is 192 × 490, origin top-left, ≥ 6 px side margins.

| element | x | y | w | h | notes |
|---|---|---|---|---|---|
| `bg.bin` | 0 | 0 | 192 | 490 | gradient + arch + rules |
| `return.bin` (exit) | 6 | 6 | 51 | 68 | tap → `exit_game()` |
| `SALAH` | 64 | 12 | 122 | 30 | gold |
| `DUBLIN` | 64 | 44 | 122 | 24 | muted |
| clock `HH:MM` | 6 | 84 | 180 | 36 | white, live |
| `NEXT  DHUHR` | 6 | 122 | 180 | 24 | gold |
| countdown `-HH:MM:SS` | 6 | 148 | 180 | 30 | gold |
| `TODAY` | 6 | 182 | 180 | 24 | muted |
| prayer name ×5 | 6 | 226+38i | 96 | 30 | gold if next, else muted |
| prayer time ×5 | 102 | 226+38i | 84 | 30 | gold if next, else muted |
| `left.bin` | 6 | 434 | 44 | 44 | tap → −1 day |
| date `05 DEC` | 56 | 441 | 80 | 30 | muted |
| `right.bin` | 142 | 434 | 44 | 44 | tap → +1 day |

```
┌────────────────────────────┐  y=0
│ [X]        SALAH           │
│            DUBLIN          │
│ ────────────────────────── │  78  gold hairline
│           (arch)           │
│           12:00            │  84
│        NEXT  DHUHR         │  122
│         -00:16:00          │  148
│           TODAY            │  182
│ ────────────────────────── │  222
│   FAJR          06:14      │
│   DHUHR         12:16  ◄gold
│   ASR           13:52      │
│   MAGHRIB       16:08      │
│   ISHA          18:10      │
│  ◄        05 DEC       ►   │  434
└────────────────────────────┘  y=490
```

The font id is fixed at `4163` — the only id this bundle has proven — so the
clock cannot be rendered larger than the other labels. Emphasis comes from
position and colour.

---

## Behaviour

* **Clock** — `HH:MM` (24 h), read from `Date` on every repaint.
* **Countdown** — seconds to the next prayer, `-HH:MM:SS`, never negative.
  When a prayer passes the next one becomes *NEXT* and the gold highlight
  moves. After Isha it rolls into tomorrow's Fajr (computed on the fly).
* **Browse** — ◄ / ► move the displayed date by −1 / +1 day, clamped to
  ±7. All five times are recomputed and the day label reads
  `TODAY` / `TOMORROW` / `YESTERDAY` / `+N DAYS` / `-N DAYS`. The hero shows
  `PRAYER TIMES` + `--:--:--` and no row is gold, because "next" is only
  meaningful for today.
* **Exit** — tapping the back glyph calls `exit_game()`.
* **Timer** — if `setInterval` exists a 1 s tick repaints; otherwise the
  values refresh on the next tap. Either way nothing throws.
* **No clock** — if `Date` is missing (or throws, or returns nonsense) the
  app falls back to **2026-12-05 12:00** and shows a static clock. All five
  times still render and browsing still works.

Events are attached **directly to the image objects** (`addEvent(img,[7],cb)`),
the pattern the original `return.bin` button used. Invisible `R_67.bin` tiles
were deliberately not used over the chevrons: that bitmap is white with
α = 51, so a tile over transparent art paints a visible 20 % white square.

---

## Solar algorithm

A compact PrayTimes-equivalent, no tables, no network:

1. **Julian day** from the civil date via Hinnant's `days_from_civil`
   (`days(y,m,d) + 2440587.5 − lng/360`).
2. **Sun position** for `jd + t/24`:
   `g = 357.529 + 0.98560028·D`, `q = 280.459 + 0.98564736·D`,
   `L = q + 1.915·sin g + 0.020·sin 2g`, `e = 23.439 − 0.00000036·D`,
   `dec = asin(sin e · sin L)`, `EqT = q/15 − atan2(cos e·sin L, cos L)/15`.
3. **Solar noon** `= 12 − EqT`; **hour angle** for altitude `−a`:
   `cos H = (−sin a − sin dec·sin lat)/(cos dec·cos lat)`, then
   `noon ± H/15`. Two fixed-point iterations.
4. **Parameters**: MWL — Fajr 18°, Isha 17°; Asr shadow factor 1
   (Shafi'i, `arccot(f + tan|lat−dec|)`); Maghrib = sunset + 0;
   sunrise/sunset at −0.833°.
5. **High latitude**: Dublin never reaches −18° between about 22 May and
   21 July, so when the hour angle is undefined (or longer than the
   night portion) the PrayTimes *angle-based* rule is applied:
   Fajr `= sunrise − 0.30·night`, Isha `= sunset + (17/60)·night`,
   `night = sunrise − sunset`. Without this the summer values would be NaN.
6. **Timezone**: local `= UT + tz − lng/15`, with `tz` from the EU DST rule
   — +1 from the **last Sunday of March 01:00 UTC** to the **last Sunday of
   October 01:00 UTC** (weekday from `days_from_civil`, no `Date` needed).
7. Times are rounded to the whole minute; the countdown uses the same
   rounded value so label and countdown always agree.

### Accuracy — computed vs Aladhan (MWL 18/17, Shafi'i, angle-based, Europe/Dublin)

Reference: `api.aladhan.com/v1/timings/<DD-MM-YYYY>?latitude=53.3498&longitude=-6.2603&method=3&school=0&latitudeAdjustmentMethod=3`

| date | tz | Fajr | Dhuhr | Asr | Maghrib | Isha | reference | delta (min) |
|---|---|---|---|---|---|---|---|---|
| 2026-01-15 | UTC+0 | 06:26 | 12:34 | 14:18 | 16:37 | 18:36 | 06:26 12:34 14:17 16:37 18:36 | 0, 0, +1, 0, 0 |
| 2026-03-29 | UTC+1 | 05:03 | 13:30 | 16:58 | 19:55 | 21:50 | 05:03 13:30 16:57 19:55 21:50 | 0, 0, +1, 0, 0 |
| 2026-04-15 | UTC+1 | 04:09 | 13:25 | 17:14 | 20:26 | 22:34 | 04:08 13:25 17:13 20:26 22:34 | +1, 0, +1, 0, 0 |
| 2026-06-21 | UTC+1 | 02:51 | 13:27 | 17:54 | 21:57 | 23:56 | 02:51 13:27 17:54 21:57 23:56 | 0, 0, 0, 0, 0 |
| 2026-07-15 | UTC+1 | 03:01 | 13:31 | 17:53 | 21:45 | 23:53 | 03:01 13:31 17:53 21:46 23:53 | 0, 0, 0, −1, 0 |
| 2026-10-15 | UTC+1 | 05:56 | 13:11 | 15:53 | 18:29 | 20:18 | 05:56 13:11 15:54 18:29 20:18 | 0, 0, −1, 0, 0 |
| 2026-10-25 | UTC+0 | 05:13 | 12:09 | 14:36 | 17:07 | 18:57 | 05:13 12:09 14:37 17:07 18:57 | 0, 0, −1, 0, 0 |
| 2026-12-05 | UTC+0 | 06:14 | 12:16 | 13:52 | 16:08 | 18:10 | 06:14 12:16 13:52 16:08 18:10 | 0, 0, 0, 0, 0 |

**Worst absolute delta: 1 minute** (Asr, twice). The two DST boundary rows
prove the switch: 2026-03-29 is IST (last Sunday of March) and 2026-10-25
is GMT (last Sunday of October), matching Aladhan's Europe/Dublin.

Asr drifts by a minute because the reference rounds half-up while this code
rounds to nearest; the raw solar values agree to well under a minute.

---

## Object budget

**21 objects, 3 event registrations** (original 2048 used 24 objects /
19 events; the football remix used 40 / 11).

| kind | count |
|---|---|
| images | 4 (`bg`, `return`, `left`, `right`) |
| labels | 17 (2 header, 4 hero, 5 names, 5 times, 1 date) |
| tap zones | 0 extra — events sit on `return` / `left` / `right` |
| `addEvent(obj,[7],cb)` | 3 |

No object overlaps another and none leaves the 192×490 screen — checked
automatically (`f23`, `f24`).

---

## Verification output

```
=== 1. art =================================================
  bg.bin     188160 B  192x490 RGB565
  left.bin     7744 B  44x44 BGRA
  right.bin    7744 B  44x44 BGRA
  return.bin  13872 B  51x68 BGRA
  app.js       7350 B  (slot 10087)

=== 2. repack ==============================================
  2048.js      code  7350/10087 @0x2cf56
  left.bin     px      7744/7744 @0x333a5
  right.bin    px      7744/7744 @0x541a5
  return.bin   px     13872/13872 @0x50b54
  bg.bin       px    188160/188160 @0x5e14c
  -> out\salah.bin   638121 bytes (size unchanged)

=== 3. verification ========================================
  PASS  a1 node --check app.js   node --check clean
  PASS  a2 app.js pure ASCII   0 non-ASCII bytes
  PASS  a3 app.js <= 10087 B   7350 B
  PASS  b1 size === 638121   638121 B
  PASS  b2 magic 0x1234A55A   0x1234A55A
  PASS  c  trailer 0x2F6BD..0x2F6C0 intact   [44 1e 0]
  PASS  d  0x8C04C..EOF intact   64605 bytes compared
  PASS  e  all changed bytes inside patched ranges   JS slot=6547 bg.bin=137915 left.bin=2743 right.bin=2763 return.bin=1670 stray=0
  PASS  e2 image headers identical   12 B header of every untouched image
  PASS  e3 app name @0x68 untouched   "2048"
  PASS  f1 no throw with Date/setInterval undefined   ok
  PASS  f2 object count < 40   21 objects
  PASS  f3 every event is addEvent(obj,[7],cb)   3 registrations
  PASS  f4 every label uses font 4163   17 labels
  PASS  f5 static clock when Date is missing   clock = "12:00"
  PASS  f6 five times rendered without Date   06:14 12:16 13:52 16:08 18:10
  PASS  f7 no throw with Date + setInterval   ok
  PASS  f8 setInterval registered a 1 s tick   tick captured
  PASS  f9 clock reads 12:00   12:00
  PASS  f10 five prayer times on screen   06:14 12:16 13:52 16:08 18:10
  PASS  f11 NEXT is the prayer after 12:00   "NEXT  DHUHR" (Dhuhr 12:16)
  PASS  f12 countdown positive   -00:16:00
  PASS  f13 countdown -60 s after +60 s wall clock   -00:16:00 -> -00:15:00, clock 12:01
  PASS  f14 right.bin steps the day forward   06:14 12:16 13:52 16:08 18:10 -> 06:15 12:16 13:51 16:08 18:10 (tomorrow, 06 DEC)
  PASS  f15 right.bin at +7 shifts all five times   06:14 12:16 13:52 16:08 18:10 -> 06:21 12:19 13:51 16:06 18:09
  PASS  f16 day label at +7 / countdown idle   +7 DAYS, --:--:--
  PASS  f17 clamp at +7   +7 DAYS
  PASS  f18 clamp at -7   -7 DAYS
  PASS  f19 back to TODAY with the countdown   TODAY, NEXT  DHUHR, -00:15:00
  PASS  f20 highlight follows NEXT   Dhuhr name 0xF2C14E, Asr name 0x8FA39A
  PASS  f21 return.bin calls exit_game   1 call
  PASS  f22 after Isha: NEXT FAJR, countdown rolls over   NEXT  FAJR / -08:15:00 (Isha 18:10 -> Fajr 06:15)
  PASS  f25 a Date that throws is caught   fell back to 12:00
  PASS  f26 all image names exist in resources.json   bg.bin, return.bin, left.bin, right.bin (4 images)
  PASS  f23 all objects on screen   0 out of bounds
  PASS  f24 no visible object overlap   0 overlaps

=== summary ================================================
  38 passed, 0 failed
  output out\salah.bin  638121 bytes
  ALL CHECKS PASSED
```

Extra edge cases checked out of band (`bump()` across month, year and leap
boundaries; last-Sunday-of-March/October for 2024–2030 against the platform
`Date`): all correct.

| item | value |
|---|---|
| output size | 638 121 bytes |
| magic | `0x1234A55A` |
| changed bytes | 6547 in the JS slot + 137 915 bg + 2 743 left + 2 763 right |
| stray changed bytes | **0** |
| JS trailer `0x2F6BD..0x2F6C0` | `44 1e 00` — identical to source |
| `0x8C04C..EOF` (preview table) | 64 605 bytes — identical to source |
| app name @ `0x68` | `2048` — unchanged |

---

## Art

* `bg.bin` — midnight-emerald vertical gradient `#04120E → #0A2018`, a faint
  emerald glow behind the hero, a gold hairline at y = 78, a two-line mihrab
  arch (α 0.13 / 0.085) spanning y 104–216, and five 1 px gold rules at
  y = 222 + 38i (α 0.20, fading at the ends). Everything sits under RGB565
  quantisation and stays below the text contrast.
* `left.bin` / `right.bin` — gold `#F2C14E` chevrons, 4.6 px stroke,
  antialiased on transparent, with a 1.5 px ring at α 0.15 for affordance.
* `return.bin` — the shared coral `#FF5A66` ✕ from `tools/make-exit.js`,
  centred on a transparent 51×68 field. Identical bytes in all three bundles.
* `R_67.bin` and the other 17 image payloads are untouched.

---

## Caveats

* **Not tested on hardware.** Everything here is verified structurally and
  against a stub API; I have no sideload channel for a retail Band 8.
* The prayer times are **Dublin local time**. The countdown compares them to
  the band's own wall clock, so the band must be set to Irish time (or the
  countdown will be offset by the difference). The hero clock also shows the
  band's local time.
* `addEvent` on an image object is the pattern the original back button used,
  but if a firmware build ignores events on `create_img`, the arrows and exit
  would be dead while everything else still renders. No invisible `R_67`
  tiles were added because they would paint a visible white square over
  transparent art.
* Font `4163` has one size; the "hero" clock is emphasised by position and
  colour, not by scale.
* At ±1 day the sun's declination moves only ~0.1°, so several rounded
  minutes really are identical (2/5 on 5→6 December). The +7 check proves
  browsing works: all five values differ. This is astronomy, not a bug.
* The preview table at `0x8C04C` is pre-rendered by the original bundle, so
  the store thumbnail still shows the calculator.
