# 20-UPGRADE CLICKER (`clicker20`)

An idle clicker for the **Xiaomi Smart Band 8**, built by patching the
`mb8_cal_1.1.0` container in place. One screen (192x490) plus a 5-page shop
with 20 upgrades and a prestige loop.

```
ref_calculator/out/clicker20.bin        <- the flashable bundle (638121 bytes)
ref_calculator/remix/clicker20/
    build.js        art + repack + all verification + previews
    app.js          the Vela JS payload (5394 bytes, ASCII, node --check clean)
    art/            bg.bin, reset.bin, return.bin, app.js  (the repack patch folder)
    preview/        bg.png, orb.png, screen-1.png, screen-5.png
    README.md       this file
```

## Build

From this folder:

```
node build.js
```

or from anywhere:

```
node ref_calculator/remix/clicker20/build.js
```

The source container is `C:\Users\ridwa\Downloads\mb8_cal_1.1.0 (1).bin`
(override with the `MB8_SRC` environment variable). `build.js` writes **only**
`remix/clicker20/art/*`, `remix/clicker20/preview/*` and `out/clicker20.bin`.
It never runs `tools/build-art.js` or `tools/mock.js` and never touches their
shared folders.

Internally it calls the shared patcher unchanged:

```
node tools/repack.js <source.bin> remix/clicker20/art out/clicker20.bin
```

## What gets patched

| resource    | size            | action                                    |
|-------------|-----------------|-------------------------------------------|
| `2048.js`   | 10087 B slot    | replaced by `app.js` (5394 B + 0x20 pad)  |
| `bg.bin`    | 192x490 RGB565  | regenerated (188160 B)                    |
| `reset.bin` | 102x60 BGRA     | regenerated as the clicker orb (24480 B)  |
| `return.bin` | 51x68 BGRA     | regenerated as the shared coral X (13872 B) |
| everything else | -           | left byte-identical                       |

Reused **untouched** from the container: `up.bin` / `down.bin` (page nav),
`R_67.bin` (the 20 % white-wash tap tiles).
The 12-byte opaque image headers, every name, the JS 3-byte trailer at
`0x2F6BD`, the app name "2048" at `0x68`, and the pre-rendered preview table
`0x8C04C..EOF` are not modified.

## Layout map (192 x 490, origin top-left)

```
y      object                         x,y,w,h
---------------------------------------------------------------
  0    bg.bin                         0,0,192,490
  6    return.bin  (tap -> exit)      6,6,51,68     image is the target
 6-50  nav: up.bin                    64,6,44,44    -> previous page
       page label "1/5"              108,13,28,30
       down.bin                      136,6,44,44   -> next page
 78    title "CLICKER x1.00"           6,78,180,26
106    score (compact 1.2K/4.5M)       6,106,180,34
142    "CPC n"                        6,142,84,24
       "CPS n"                      102,142,84,24
168    reset.bin orb                  45,168,102,60
177    orb tap zone (2x R_67)         54,177,84,42  -> +CPC
232    "SHOP n/5"                      6,232,180,24
260    row 1  label  6,266,136,30      buy zone 144,260,42,42
306    row 2  label  6,312,136,30      buy zone 144,306,42,42
352    row 3  label  6,358,136,30      buy zone 144,352,42,42
398    row 4  label  6,404,136,30      buy zone 144,398,42,42
444    "PRESTIGE 1.0M" 6,450,132,30    prestige zone 144,444,42,42
```

Every object sits at least 2 px from the screen edge (checked automatically).
The 84x42 orb zone is exactly 9 px inside the 102x60 orb, and the orb art has
a matching 84x42 inset face, so the `R_67` wash lands on the designed panel
instead of overhanging. The four buy zones land exactly on 42x42 pads drawn
into `bg.bin` for the same reason.

### Note on the prestige row

The spec's 5x4 grid (20 slots) with prestige replacing the 4th row of page 5
only leaves 19 slots for upgrades. To keep **all 20 upgrades purchasable**, the
prestige control lives in a dedicated bottom bar (444..486) that is visible on
every page and is the last row under page 5's four upgrades. It still reads
`PRESTIGE 1.0M` below 1e6, changes to `PRESTIGE +25%` and turns amber when
affordable, and is a no-op below 1e6.

## Upgrade table

Cost = `ceil(baseCost * growth^level)`. `cpc`/`cps` are per level.

| # | page.row | name    | baseCost | cpc   | cps   | growth |
|---|----------|---------|----------|-------|-------|--------|
| 1 | 1.1 | SPRING  | 15       | 1     | 0     | 1.15 |
| 2 | 1.2 | GLOVE   | 110      | 3     | 0     | 1.17 |
| 3 | 1.3 | MAGNET  | 800      | 9     | 0     | 1.19 |
| 4 | 1.4 | GEAR    | 5 000    | 26    | 0     | 1.21 |
| 5 | 2.1 | SERVO   | 30 000   | 75    | 0     | 1.23 |
| 6 | 2.2 | PISTON  | 190 000  | 220   | 0     | 1.25 |
| 7 | 2.3 | TURBO   | 1 200 000| 650   | 0     | 1.27 |
| 8 | 2.4 | QUANT   | 8 000 000| 2 000 | 0     | 1.29 |
| 9 | 3.1 | RELIC   | 50 M     | 6 500 | 0     | 1.31 |
|10 | 3.2 | NEXUS   | 300 M    | 20 000| 0     | 1.33 |
|11 | 3.3 | COIL    | 40       | 0     | 1     | 1.19 |
|12 | 3.4 | DYNAMO  | 380      | 0     | 4     | 1.21 |
|13 | 4.1 | PANEL   | 3 000    | 0     | 14    | 1.23 |
|14 | 4.2 | REACTOR | 24 000   | 0     | 48    | 1.25 |
|15 | 4.3 | FUSION  | 160 000  | 0     | 160   | 1.27 |
|16 | 4.4 | PLASMA  | 1.3 M    | 0     | 550   | 1.29 |
|17 | 5.1 | STELLAR | 10 M     | 0     | 1 900 | 1.31 |
|18 | 5.2 | NOVA    | 80 M     | 0     | 7 000 | 1.33 |
|19 | 5.3 | VOID    | 600 M    | 0     | 25 000| 1.35 |
|20 | 5.4 | OMEGA   | 4 G      | 0     | 90 000| 1.40 |

Formulas:

```
CPC  = (1 + sum(cpc_i * level_i)) * (1 + 0.25 * prestigeCount)
CPS  = (     sum(cps_i * level_i)) * (1 + 0.25 * prestigeCount)
cost = ceil(baseCost_i * growth_i ^ level_i)
```

Passive income is lazy: `sync()` is called by every interaction and adds
`CPS * (Date.now() - lastTs) / 1000` (deltas above 1 h are ignored). No
`setInterval` is used. If `Date` is missing, `nowms()` returns 0, passive
income stays 0 and every other feature keeps working.

## Objects / events

23 objects created (limit 40), including the un-tracked `bg.bin` image:

* 12 image objects from 6 distinct assets: `bg.bin`, `return.bin`, `up.bin`,
  `down.bin`, `reset.bin`, and `R_67.bin` used 7 times (2 for the orb,
  4 buy pads, 1 prestige).
* 11 labels, all with `set_label_font(o, 4163)`: title, score, CPC, CPS,
  shop header, page number, 4 shop rows, prestige.
* 10 events, every one `addEvent(o, [7], cb)`.

## Verification output

`node build.js` prints the repack log and then 27 PASS/FAIL lines:

```
PASS  a1 js syntax                      node --check ok
PASS  a2 js slot size                   5394 <= 10087
PASS  a3 js ascii                       0 non-ascii bytes
PASS  a4 js payload + 0x20 pad          5394 code + 4693 pad bytes of 0x20
PASS  a5 art bytes in place             bg.bin + reset.bin + return.bin payloads byte-identical to art/
PASS  b1 file size                      638121 bytes (want 638121)
PASS  b2 magic                          0x1234A55A
PASS  c  js trailer 3 bytes             @0x2f6bd = 44 1e 00
PASS  d  preview table 0x8c04c..EOF     64605 bytes identical
PASS  e  stray modified bytes           0 stray / 214082 changed total
      js slot     0x2cf56..0x2f6bd  5104 bytes changed
      bg.bin      0x5e14c..0x8c04c  188113 bytes changed
      reset.bin   0x4ab92..0x50b32  19195 bytes changed
      return.bin  0x50b54..0x541a4  1670 bytes changed
PASS  f1 stub run, no throw             main() completed
PASS  f2 object count < 40              23 objects created
PASS  f3 events all [7]                 10 events, 0 bad
PASS  f4 fonts == 4163                  11 labels, all font 4163
PASS  f5 labels ascii/short             max len 13
PASS  f6 layout inside 2px margin       0 objects out of bounds
PASS  f10 no overlapping hit boxes      0 zone/zone, 0 label/zone overlaps
PASS  f7 no-Date fallback               2 taps = +2 score, cps 0
PASS  f9 lazy CPS + refused buy         cps 1 for 10 s + 1 tap -> 11.000 (want 11), GEAR(5000) refused at 0
PASS  f8 5 orb taps                     score 0 -> 5.000 (cpc 1)
PASS  f8 buy SPRING (15)                score 100 -> 85, lv0=1, cpc=2
PASS  f8 page down x5 wraps             page 1/5
PASS  f8 prestige at 1e6                pc=1 score=0 lvSum=0 cpc=1.25
PASS  f8 prestige blocked <1e6          pc=1 score=10
PASS  f8 tap pays x1.25                 delta 1.250
PASS  f8 labels <= 12 / objects < 40    23 objects, 11 labels, 10 events
PASS  f8 return.bin -> exit_game        exit_game called: true
```

An independent re-read of the delivered file confirms the same:
`size 638121`, `magic 0x1234a55a`, JS slot exact + `0x20` padding, trailer
`68,30,0` identical, tail (`0x8C04C..EOF`, 64605 bytes) identical, `stray 0`,
app name still `"2048"` at `0x68`.

## Art notes

* `bg.bin` (RGB565): `#0E141B -> #16202B` vertical gradient, 3.5 % white
  header band with a green hairline at y=76, a dark plate centred behind the
  coral ✕ (screen y 15–65), a circular orb socket glow centred
  on (96,198) with three low-alpha rings, four rounded shop cards with
  square 42 px buy pads + green plus glyphs, and an amber prestige bar.
* `reset.bin` (BGRA): mint rim, green `#27EA7A -> #00913F` body, elliptical
  dome/specular, and an inset 84x42 face that exactly matches the tap zone.
* `return.bin` (BGRA): the shared coral `#FF5A66` ✕ from `tools/make-exit.js`,
  identical bytes in all three bundles.
* `preview/screen-1.png` and `screen-5.png` are composites rendered from the
  stub-run object list (text uses a 3x5 approximation, so glyph shapes are
  not the firmware's - positions and colours are accurate).

## Known limitations

* Cannot be tested on hardware here. Everything is validated against the
  stub API and the container; the only on-device-verified calls are the ones
  listed in `app.js`'s header (same surface as `remix/football_tracker.js`).
* The exit affordance is the shared coral ✕, so it no longer depends on the
  calculator's dark-red "返回" glyph being legible on slate.
* The prestige control is a fixed bar rather than the 4th grid row (see above).
