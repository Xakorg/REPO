# BandForge — Architecture & Integration Contract

BandForge is a four-part product for the Xiaomi Smart Band 8:

| module | what it is | owner |
|---|---|---|
| `web-store/` | Firebase-hosted showcase + developer `.bin` store | Subagent 1 |
| `watch-os/` + `standalone-bins/` | BandForge OS (2×2 hub) and standalone apps, as real Vela `.bin` bundles | Subagent 2 |
| `android-app/` UI | Kotlin/Compose companion, 5 screens, Obsidian & Emerald theme | Subagent 3 |
| `android-app/` engines + `desktop-bridge/` | BLE, patcher, Google, ML Kit, remote control, Python PC agent | Subagent 4 |

This file is **binding**. Do not change another owner's files. Do not rename anything defined
here. If something is impossible on real hardware, implement the honest fallback described
here and document it — never a stub, never a `TODO`.

---

## 1. Design system (all surfaces)

```
Background Primary   #0B0F0E
Surface / Card       #131A18   + 1dp #1F2E29 border, 16dp/16px radius
Primary Accent       #10B981
Mint Glow            #34D399
Gold (Salah/highlight) #F59E0B
Danger               #EF4444
Text Primary         #F3F4F6
Text Secondary       #9CA3AF
```

Web: Inter or Space Grotesk (Google Fonts). Android: Material 3 typography derived from the
same palette. Watch: ASCII only, `font 4163`, colours encoded as `0xRRGGBB`.

---

## 2. Container / `.bin` format (authoritative)

* Total size **638 121 bytes**, magic `0x1234A55A` little-endian at offset 0.
* JS slot: code at `0x2CF56`, capacity **10 087 bytes**, padded with `0x20`.
* 3-byte JS trailer marker at `0x2F6BD` = `44 1E 00` — must remain byte-identical.
* Preview table `0x8C04C..EOF` — must remain byte-identical.
* Images are raw payloads at their manifest `dataOffset`; the 12-byte header before each
  payload is opaque and must not be regenerated.
* Custom pixel payloads are the only permitted difference after `0x2F6BD`. Every header,
  offset, preview-table byte, and non-pixel trailer byte must match the stock base.
  `*_strict.bin` variants keep stock pixels and satisfy the literal 100% trailer test.
* Base bundle: `watch-os/base.bin`, vendored from
  `C:\Users\ridwa\Downloads\mb8_cal_1.1.0 (1).bin` (638 121 bytes, `44 1E 00`).
* The shipped app keeps app id `266269998` / name `"2048"`; do not rename.

`tools/repack.js`, `tools/hw-audit.js`, `tools/resources.json`, `tools/make-exit.js` are the
shared toolchain. Every module uses the same constants.

---

## 3. Firebase

Project **`bandforge-47576`** (owner-supplied, already public client config).

Web config lives verbatim in `web-store/public/app.js`:

```js
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyA1plFouJxHdnch6SKJ2wT654CKrfC3B3k",
  authDomain: "bandforge-47576.firebaseapp.com",
  projectId: "bandforge-47576",
  storageBucket: "bandforge-47576.firebasestorage.app",
  messagingSenderId: "547568996265",
  appId: "1:547568996265:web:62aa207db5ae7412097eb8"
};
```

Android uses `android-app/app/google-services.json` (package `com.bandforge.app`).

### Firestore `store_items/{docId}`

```
title: string (1..80)        type: "watchface" | "bandforge_os_app"
description: string          version: string
authorUid: string            authorName: string
binUrl: string               previewUrl: string
downloads: number (int)      verified: boolean
createdAt: timestamp         updatedAt: timestamp
```

Read is public; **all writes are denied**. The website is a read-only showcase and download
catalog: no sign-in, upload studio, publish flow, report form, QR generator, `bandforge://`
pairing link, or browser auth-key parsing. Listings are published from the Firebase console
or a separate admin tool. Pairing and flashing happen only inside the Android app; the
16-byte band auth key never reaches the browser.

Storage: public read of `bins/`, `previews/` and `apk/`; all writes denied. The bundled
offline catalog in `public/js/demo-catalog.js` points at the committed containers in
`public/downloads/` (BDFOS 1.0, Salah Dublin, Clicker 20, plus creator bundles imported
from the phone and renamed to English slugs).

### Binary validation (web + Android + desktop)

```
size === 638121
DataView.getUint32(0, true) === 0x1234A55A
bytes[0x2F6BD..0x2F6C0] === [0x44, 0x1E, 0x00]
```

All three checks must pass before a BandForge-built file is offered for download or flash.
Creator bundles imported from elsewhere may have other sizes (all still carry the
`0x1234A55A` magic); those are hosted without the Verified badge and are never flashed as
BDFOS.

---

## 4. Watch OS data protocol

`watch-os/src/bandforge_os.js` is the single Vela entry point (no imports). It contains three
tokens, each immediately followed by an empty JS array literal:

```js
var GJ=/*BANDFORGE_GMAIL_JSON*/[];
var GT=/*BANDFORGE_TASKS_JSON*/[];
var GN=/*BANDFORGE_NOTES_JSON*/[];
```

`BinSlotPatcher` (Android) replaces **the token plus the `[]`** with a JSON array literal, so
the result is valid JavaScript without needing `JSON.parse` on the watch. The replacement is
plain JSON, so the token body is still JSON:

```json
[["id","sender","subject","snippet","body with \\n newlines"], ...]
[["id","title","due","0"], ...]              // last field "0" open, "1" done
[["id","title","body","0"], ...]             // last field "0" normal, "1" pinned
```

Rules for the packer: ASCII only, strip control characters except `\n`→literal `\\n`, escape
`"` and `\`, truncate each field (Gmail body 420 chars, subject 60, sender 28; task title 48;
note body 600), cap 15 Gmail / 20 tasks / 10 notes. After substitution the whole JS payload
must be ≤ 10 087 bytes; if not, drop the oldest items until it fits.

The shipped `bandforge_os.bin` keeps the tokens (empty arrays) so it can always be re-patched.
The build also produces `watch-os/bandforge_os.demo.bin` with `watch-os/fixtures/*.json`
injected, which is the artifact used for screenshots and the stub-API test.

### Outbox transfer (firmware reality)

Retail Band 8 Vela apps have **no network and no data channel back to the phone**. The watch
therefore exposes its outbox as a compact transfer code on the `SYNC` screen; the user pastes
it into `Sync & API → Band outbox`, and the Android app drains it. This is a real queue, not a
stub. Format (one record per `;`, base32 uppercase, no padding):

```
R.<messageId>.<text>      reply
T.<taskId>                task completed
C.<target>.<command>      remote command (LG|ATV|PC)
N.<title>.<body>          note draft
```

The watch encodes up to 12 records, paged 36 chars at a time with `left.bin`/`right.bin`.
Android `drainOutbox(code)` reverses the encoding and applies each record.

### Watch screens (single JS app, hidden/shown object pools)

| # | screen | requirements |
|---|---|---|
| 0 | Launcher | clock + battery header, 2×2 tiles Gmail / Tasks / Notes / Remote, SYNC footer |
| 1 | Gmail list | 3 rows/page, unread dot, sender + subject, tap opens body, up/down paging |
| 2 | Gmail body | sender/subject header, body paged by `left`/`right`, `REPLY` pill → pad, `BACK` |
| 3 | Handwriting pad | 168×168 ink grid (4×4 invisible zones + ink dots), `SEND` / `CLEAR` / `BACK`, writes `R.` record |
| 4 | Tasks | 4 rows/page, `n_2`/`n_2048` checkbox, tap toggles + queues `T.`, paging |
| 5 | Notes | note list + reader paged, plus numeric tally (`-`/`+`/`RESET`) |
| 6 | Remote | target toggle LG/ATV/PC, D-pad + OK, Back/Home/Play/Vol±, queues `C.` |
| 7 | Sync | outbox count, transfer code pages, `CLEAR OUTBOX` |

Hard limits: ≤ 72 created objects, ≤ 64 event registrations, events only `addEvent(obj,[7],cb)`,
all text ASCII, font `4163`, only the 11 verified API calls. `Date` must be guarded. Reuse a
small object pool per screen rather than creating one object per row.

---

## 5. Android package map

```
com.bandforge.app
  BandForgeApp.kt                 S3   Application, repo singleton
  MainActivity.kt                 S3   single-activity Compose host
  core/Contracts.kt               MAIN  models + repository interface (do not edit)
  ui/theme/*                      S3
  ui/components/*                 S3
  ui/navigation/*                 S3
  ui/screens/*                    S3
  ui/BandForgeViewModel.kt        S3
  data/DefaultBandForgeRepository.kt  S4  implements core.BandForgeRepository
  ble/*                           S4
  compiler/BinSlotPatcher.kt      S4
  google/*                        S4
  notify/StickyNoteRespawner.kt   S4
  automate/*                      S4
  store/StoreRepository.kt        S4
  service/BandForgeApiService.kt  S4
  service/BootReceiver.kt         S4
```

`DefaultBandForgeRepository(context: Context)` is the only constructor the UI may use. Both
sides compile against `core/Contracts.kt`; neither may edit it.

### Manifest components (pre-wired by MAIN)

* `MainActivity` — launcher.
* `service.BandForgeApiService` — foreground `dataSync`.
* `service.BootReceiver` — restarts the API service if enabled.
* `automate.ScreenMirrorAccessibilityService` — accessibility service declared with
  `res/xml/accessibility_service_config.xml`.

### BLE protocol (S4)

Gadgetbridge-compatible Xiaomi GATT. Service `0000fe95-0000-1000-8000-00805f9b34fb`;
auth characteristic `00000009-0000-3512-2118-0009af100700`; chunked transfer characteristic
`00000020-0000-3512-2118-0009af100700`; notify characteristic
`00000021-0000-3512-2118-0009af100700`. 16-byte auth key, AES-ECB challenge/response
(`AES/ECB/NoPadding`), AES-CCM session encryption where the device negotiates it. Chunk size
= negotiated MTU − 3, default 20 bytes; every write is serialized through a single command
queue; transfer supports start/chunk/commit with CRC32 and retry-on-timeout.

`disconnectForMiFitness()` must disable auto-reconnect, cancel the queue, close the GATT and
mark `paused = true`, so Mi Fitness can take the band. Re-enabling reconnects with backoff.

---

## 6. Ownership & isolation

| agent | may write | must not touch |
|---|---|---|
| 1 | `web-store/**` | everything else |
| 2 | `watch-os/**`, `standalone-bins/**`, `tools/**` | `android-app/**`, `web-store/**`, `desktop-bridge/**` |
| 3 | `android-app/app/src/main/java/com/bandforge/app/{MainActivity.kt,BandForgeApp.kt,ui/**}` | `core/**`, Gradle, manifest, `data/**`, engines |
| 4 | `android-app/app/src/main/java/com/bandforge/app/{data,ble,compiler,google,notify,automate,store,service}/**`, `desktop-bridge/**` | `core/**`, Gradle, manifest, `ui/**`, `MainActivity.kt` |

MAIN owns `ARCHITECTURE.md`, `README.md`, Gradle, manifest, resources, `core/**`.

No placeholders, no `TODO`/`FIXME`, no empty function bodies that pretend to work. Every
button must call real logic. Where hardware makes something impossible, the honest fallback
above is mandatory and must be documented in that module's README.
