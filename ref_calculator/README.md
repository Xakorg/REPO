# `mb8_cal_1.1.0.bin` — reverse-engineering notes

**File:** `mb8_cal_1.1.0 (1).bin` · 638 121 bytes · magic `5A A5 34 12` (`0x1234A55A`)
**App name in header:** `2048` · **App/store id:** `266269998`
**What it actually is:** a **Vela JS app bundle** for the Xiaomi Smart Band 8 — *not* a static
`.face` watchface. It contains one JavaScript program plus 22 bitmaps. It contains
**no `.fprj` XML and no PNGs at all**.

---

## 1. Why `unpack.exe` fails

`src/compiler/unpack.exe` is a **static watchface** decompiler (`UnpackMiColorFace`).
`project.py:419` even declares the wrapper `fromBinary()` as `raise NotImplementedError`.

```
> unpack.exe "mb8_cal_1.1.0 (1).bin"
Watch detected: MiBand8
System.ApplicationException: image processing err, image len: 70783, but expected: 151280
   at BmpHelper.FlipImageData
   at FaceV2Decompiler.ProcessPreview
```

It guessed "MiBand8" from the magic, then treated the first blob it found as a
122×310 RGBA preview (122·310·4 = 151 280). This file has no such preview, so it aborted
**before writing anything** (output folder was created empty).

The `MiBand8ActionPacker` / `FaceAction` / `ActionId` / `TargetId` classes in
`compile.exe`/`unpack.exe` belong to the **static** `.face` pipeline (Gen2/Gen3,
`FaceWidget*`). They are never used by this bundle.

---

## 2. Container layout

```
0x000  header
         0x00 u32 magic 0x1234A55A
         0x10 u32 2048              (slot/entry count)
         0x1C u16 2, 0x1E u16 6
         0x20 u32 1956              (size of config section)
         0x28 ascii "266269998"     <- face/app id (binary.py patches this at bytes 40..49)
         0x68 ascii "2048"          <- app name shown in the band's app list
0x0A8  config section
         TOC of (u32 count, u32 offset) pairs, followed by 16-byte widget records.
         count*16 == next offset (self-checking). Contains 15/8/11/23/11/1 records:
         16-byte entries holding (id, type, x, y) with keypad coordinates
         e.g. (1,7,61,275) (2,7,60,321) (3,7,58,365) - the 47 px keypad grid.
0x2CF4F named blobs, back to back:
         [u32 nameLen][12 bytes reserved][name][payload]
0x8C04C trailing table of 16-byte (offset,size,id,flags) records
         = pre-rendered app-list/preview frames (ids 1..11, some shared: ids 5,6,7
           all point at 0x90FC1 size 0xA764) - this is what the store shows.
```

Blob payloads are **not** length-prefixed in a way the old tools understand; each one is
just raw bytes and the reader walks them sequentially.

### Image payload formats (both are proprietary, neither is PNG)

| kind | bytes | layout |
|---|---|---|
| icons / sprites | `w*h*4` | 12-byte header, then **BGRA8888**, row-major, alpha = byte 3 |
| full-screen `bg.bin` | `192*490*2` | **RGB565 little-endian**, opaque, no header beyond the 12 bytes |

The 12-byte header is identical for every sprite of the same class, e.g.
`05 a8 40 05 00 00 00 00 00 00 00 00`; treat it as opaque and **copy it verbatim** when
you swap the pixels.

---

## 3. Resource table

| file | offset | size | pixels | format | what it is |
|---|---|---|---|---|---|
| `2048.js` | `0x2CF4F` | 4 414 B code in a 10 087 B slot | – | JS | the whole app |
| `bg.bin` | `0x5E13A` | 252 783 | 192×490 | RGB565 | **entire keypad already painted in** |
| `return.bin` | `0x50B3E` | 13 906 | 51×68 | BGRA | 返回 / back → `exit_game()` |
| `R_67.bin` | `0x55FF1` | 7 088 | 42×42 | BGRA α=51 max | **invisible tap target, instanced 18×** |
| `n_8.bin` | `0x43D7E` | 3 559 | 21×42 | BGRA | operator glyph `-` |
| `n_64.bin` | `0x42F96` | 3 560 | 21×42 | BGRA | operator glyph `+` |
| `n_512.bin` | `0x421AD` | 3 561 | 21×42 | BGRA | operator glyph `x` |
| `n_4.bin` | `0x413C6` | 3 559 | 21×42 | BGRA | operator glyph `/` |
| `n_2 / n_16 / n_32 / n_128 / n_256 / n_1024 / n_2048` | | | 42×42 | BGRA | 2048 tiles — **dead weight** |
| `over.bin` `reset.bin` `win.bin` | | | 166×37 / 102×60 / 123×37 | BGRA | “Game Over!”, 重置, “You Win!” — **dead weight** |
| `down/up/left/right/Info.bin` | | | 44×44 | BGRA | arrows + i-button — **dead weight** |

Only **7 of the 22 images are actually used**: `bg.bin`, `return.bin`, the four operator
glyphs, and `R_67.bin` ×18. The other 15 are leftovers from the 2048 template
(≈250 KB of the file is dead art).

Open `png/` for the decoded art, `contact_sheet.png` for an overview.

---

## 4. The whole interaction model (this replaces your “XML tag”)

There is **no tag and no attribute**. The app is a JS program whose entry point is
`main()` → `resourceInit()`. The complete API surface used by this bundle:

```js
create_img(layer, "name.bin", x, y)      -> object handle
create_label(layer, x, y, w, h)          -> object handle
addEvent(obj, [7], callback)             // 7 == tap   <-- THIS is what makes it interactive
set_label_text(obj, "…")
set_label_font(obj, 4163)                // firmware font id
set_label_color(obj, 0xAAAAAA)
set_label_content_align(obj, 3)
set_obj_hidden(obj) / set_obj_display(obj)
set_img_src(obj, "other.bin")
exit_game()
```

So the “interactive calculator mode” is triggered by exactly this pattern:

```js
var t = [7];
var btn = create_img(0, "R_67.bin", 3, 170);   // invisible 42x42 hit area
addEvent(btn, t, function () { addBtn("7") }); // tap handler
```

The visible keypad is **baked into `bg.bin`** — the 18 `R_67.bin` instances are just
transparent tap zones laid over it on a 47 px grid:

```
row 0  y=170 :  x=3 (AC)   x=50 (⌫)   —    x=144 (÷)
row 1  y=217 :  x=3 (7)  x=50 (8)  x=97 (9)  x=144 (×)
row 2  y=264 :  x=3 (4)  x=50 (5)  x=97 (6)  x=144 (−)
row 3  y=311 :  x=3 (1)  x=50 (2)  x=97 (3)  x=144 (+)
row 4  y=358 :           x=50 (0)  x=97 (.)  x=144 (=)
```

Text is rendered by the firmware into the two labels at `(6,90,138×30)` and
`(6,130,180×30)`; that is why there are no digit sprites in use.

---

## 5. Customisable vs. locked

**You can change (art + JS only):**
* every pixel of every bitmap — keypad, labels, icons, all of it (BGRA / RGB565);
* every coordinate: `create_img` x,y and `create_label` x,y,w,h;
* the number, size and position of tap zones (add/remove `create_img`+`addEvent`);
* text, colour, alignment, font id (choose from firmware fonts);
* the entire app logic and screen flow — it is plain JS;
* the app name bytes at `0x68`.

**Locked in Band 8 firmware:**
* the API surface itself — you cannot invent syscalls; only what the JS engine exposes;
* event ids — `7` is tap; anything else is undocumented;
* image decoding — BGRA8888 / RGB565 only, no PNG, no SVG;
* 192×490 screen, layer compositing, hit-testing, font rasteriser;
* **no network and no live data** → a “live” score must be entered by tapping;
* no persistence API is exposed → state dies on `exit_game()`;
* the app runs from the app list; it is not a watchface, so it cannot be “always on”;
* the preview/app-list frames at `0x8C04C` are pre-rendered, not something you can regenerate
  with the tools here.

---

## 6. Remix recipe → Football Match Tracker

Because blobs are laid out sequentially and the config/preview tables hold **absolute
offsets**, the safe way to rebuild is to **keep every size identical and patch in place**:

1. **Replace `2048.js`** — must be ≤ 10 087 bytes; write it at `0x2CF56` and pad the rest of
   the slot with `0x20` (spaces). Leave the 3-byte trailer at `0x2F6BD` alone.
   Nothing else moves, so every table stays valid.
2. **Replace art in place** with the same dimensions/format (payload only, no 12-byte header):
   * `bg.bin` 192×490 RGB565 — the one and only full-screen image. All three screens share it,
     so it carries a neutral stadium backdrop and the screen-specific chrome is drawn by labels
     and the small sprites. Adding `bg_match.bin` would mean rewriting blob sizes and every
     absolute offset in the config/preview tables — not worth it.
   * `reset.bin` 102×60 BGRA — repainted as the "GO" pill.
   * `n_2.bin` 42×42 BGRA — repainted as a generic button skin, instanced 6×.
   * `return.bin` 51×68 BGRA — repainted as a coral ✕ wired to `exit_game()`.
   * `R_67.bin` — left exactly as shipped: it is the proven hit target (α = 51).
3. **Write the app** — `remix/football_tracker.js`, 5 405 bytes (4 682 spare).
4. **Repack** — `node tools/repack.js <original.bin> <patchDir> <out.bin>`.

Full pipeline, as run:

```bat
node tools\build-art.js
node tools\mock.js
node tools\repack.js "C:\Users\ridwa\Downloads\mb8_cal_1.1.0 (1).bin" remix\art out\matchday.bin
```

Result: 638 121 bytes, magic intact, 202 308 bytes changed and **every one of them inside
`0x2CF56+10087`, `n_2.bin`, `reset.bin`, `return.bin` or `bg.bin`**. Stray bytes: 0.

### One trap worth repeating
`R_67.bin` is white with α = 51, so each 42×42 tap tile composites as a ~20 % white wash.
A zone that overhangs its button shows up as a grey rectangle. Keep every tap rect **inside**
the painted art — that is why the GO pill is a 102×60 sprite with an 84×42 zone, not a
126×126 zone over a 60 px pill.

### Honest limits of the “live” part
The Band 8 gives this app no network, no phone bridge and no background execution. A
football tracker therefore has to be a **manual match companion**: tap **GO** at kickoff,
tap `+1` on either side per goal, `UNDO` to fix a mis-tap. The clock is derived from
`Date.now()` when the runtime exposes it and falls back to a `setInterval` tick; if neither
exists it simply refreshes on the next tap instead of live. No score ever leaves the watch.

---

## 7. Files here

```
2048.js               extracted source, exactly as shipped (4 414 B)
2048.pretty.js        same, naively re-indented
resources.json        machine-readable blob table (offsets, sizes, dims, format)
png/                  22 decoded images
raw/                  raw payload bytes (as stored) -- doubles as a patch folder
contact_sheet.png     all 22 decoded, on a checkerboard
tools/unpack.js       extractor: .bin -> js + raw/ + png/ + resources.json
tools/repack.js       in-place patcher: source.bin + patchDir -> out.bin
tools/build-art.js    art generator for the remix (RGB565 + BGRA, with previews)
tools/make-exit.js    the shared coral X (51x68 BGRA) used by all three bundles
tools/mock.js         runs the app against a stub API and renders the screens to PNG
remix/football_tracker.js   the MATCH DAY app (5 405 B)
remix/art/            generated payloads + app.js (the repack input folder)
remix/preview/        screens.png -- all three screens
remix/README.md       build command, screen map, constraints, verification
out/matchday.bin      the patched bundle (638 121 B)
```

### Quick start on a fresh machine
```bat
node tools\unpack.js "mb8_cal_1.1.0 (1).bin" .     :: inspect
node tools\build-art.js                            :: make art
node tools\repack.js "mb8_cal_1.1.0 (1).bin" remix\art out\matchday.bin
```

To patch by hand, copy `raw/` anywhere, edit the `.bin` payloads keeping their exact
dimensions and formats, drop your code in as `app.js`, and point `repack.js` at that folder.
