# BandForge

BandForge is a four-part toolkit for the **Xiaomi Smart Band 8** (Mi Band 8): a Firebase web
store for watchfaces and BandForge OS apps, the watch-side Vela apps themselves, an Android
companion that flashes and syncs them, and a desktop bridge for PC / TV control.

```
BandForge/
  web-store/          Firebase Hosting store + developer upload studio  (static, no build step)
  watch-os/           BandForge OS: 2x2 launcher, Gmail, Tasks, Notes, Remote, Sync
  standalone-bins/    standalone clicker20 and Dublin salah watch apps
  android-app/        Kotlin + Jetpack Compose companion (5 tabs)
  desktop-bridge/     Python LAN agent for PC and Apple TV commands
  tools/              shared .bin toolchain (repack, audit, art, exit glyph)
  vendor/             vendored MIT QR generator used by the web store
  ARCHITECTURE.md     binding cross-module contract
  check-repo.js       static integration audit (no Android SDK required)
```

---

## The `.bin` container

Every watch artifact is a Vela bundle with a fixed layout:

| field | value |
|---|---|
| size | **638 121 bytes** exactly |
| magic | `0x1234A55A` little-endian at offset 0 |
| JS slot | offset `0x2CF56`, capacity **10 087 bytes**, padded with `0x20` |
| JS trailer | 3 bytes `44 1E 00` at `0x2F6BD` — never modified |
| preview table | `0x8C04C..EOF` — never regenerated |
| image payloads | raw pixels at each manifest `dataOffset`; the 12-byte header before each payload is opaque |

All three checks (size, magic, trailer) run before any file is downloaded, uploaded, flashed, or
published. The web store ships `bin-validator.js`; Android ships `compiler/BinSlotPatcher`; the
desktop bridge validates with the same constants.

`tools/repack.js` patches an existing bundle in place. It never resizes the container and never
touches the preview table. `tools/audit.js` proves that the output is byte-correct.

---

## 1. Web store (`web-store/`)

Static Firebase Hosting site: no framework, no bundler, no npm install.

* Store filter is strictly **All / Watchfaces (.bin) / BandForge OS Apps**, plus search and
  Newest / Most Downloaded sorting.
* Every card renders a 192x490 preview, verified badge, author, version, downloads, and two
  actions: direct `.bin` download and **Install via BandForge** (`bandforge://install?id=...`)
  with a locally generated QR code.
* **Developer Studio** uploads a `.bin` and PNG only after the live binary checklist passes.
* If Firebase is unreachable the site stays browsable with clearly labelled demo items.

Deploy:

```bash
cd web-store
firebase login
firebase use bandforge-47576
firebase deploy --only hosting,firestore,storage
```

Before the first upload, enable the Google sign-in provider in Firebase Authentication and add
the hosting domain to Authorised domains. The Firestore composite indexes are declared in
`firestore.indexes.json`; deploy them with the command above. The APK is intentionally not
committed — `web-store/public/downloads/README.txt` explains how to publish a signed build.

Security model: public reads; authenticated create with `authorUid == request.auth.uid`;
author-only update/delete; any signed-in user may increment **only** `downloads`; Storage writes
are capped at 2 MiB for bins and 1 MiB for PNG previews. The 16-byte band auth key never leaves
the Android device.

---

## 2. Watch apps (`watch-os/`, `standalone-bins/`)

`watch-os/src/bandforge_os.js` is a single Vela entry point with no imports and no network. It
implements seven screens behind a 2x2 launcher:

| # | screen | behaviour |
|---|---|---|
| 0 | Launcher | clock + battery header, Gmail / Tasks / Notes / Remote tiles, SYNC footer |
| 1 | Gmail list | 3 rows/page, unread dot, sender + subject, paging |
| 2 | Gmail body | paged body reader, REPLY pill, BACK |
| 3 | Handwriting pad | 4x4 tap-cell ink pad, SEND / CLEAR / BACK |
| 4 | Tasks | 4 rows/page, open/done checkbox, tap queues a completion |
| 5 | Notes | list + multi-page reader + session tally |
| 6 | Remote | LG / ATV / PC target, D-pad, OK, Back/Home/Play/Volume |
| 7 | Sync | outbox count, base32 transfer code pages, clear |

Data is compiled into the bundle as JavaScript array literals — the watch has no `JSON.parse`:

```js
var GJ=/*BANDFORGE_GMAIL_JSON*/[];
var GT=/*BANDFORGE_TASKS_JSON*/[];
var GN=/*BANDFORGE_NOTES_JSON*/[];
```

The Android patcher replaces each token **including the following `[]`** with a JSON array
literal. Fields are ASCII-only and truncated to fit; if the payload would exceed 10 087 bytes,
the oldest records are dropped until it fits. The shipped `bandforge_os.bin` keeps the tokens so
it can always be re-patched; `bandforge_os.demo.bin` has realistic fixtures injected and is the
artifact used for screenshots and stub-API tests.

### Firmware reality: no return channel

Retail Band 8 Vela apps have **no network and no data path back to the phone**. Anything the
watch wants to send is therefore written to a local outbox and displayed on the SYNC screen as a
base32 transfer code. Paste that code into **Sync & API -> Band outbox** in the Android app and
it is applied there (reply drafts, task completions, remote commands, note drafts). The format is
one record per `;`:

```
R.<messageId>.<encodedText>   reply
T.<taskId>                    task completed
C.<target>.<command>          LG | ATV | PC command
N.<title>.<body>              note draft
```

Up to 12 records are encoded, paged 36 characters at a time.

### Liveness limits

Everything on the watch is sized for the verified Vela runtime: pure ASCII, font `4163`, only
the verified API surface, a pooled object budget (<= 72 objects, <= 64 `addEvent` registrations),
and `Date` confined to guarded `try/catch` blocks. The handwriting surface is 4x4 cells because
the runtime exposes tap coordinates, not drag events; Android smooths the cell sequence into a
polyline for ML Kit recognition.

Build and audit:

```bash
cd BandForge
node watch-os/build.js
node tools/audit.js "<base bundle>" watch-os/bandforge_os.bin
node tools/audit.js "<base bundle>" watch-os/bandforge_os.demo.bin
```

The two standalone apps are built the same way:

```bash
node standalone-bins/clicker20/build.js
node standalone-bins/salah-dublin/build.js
```

---

## 3. Android companion (`android-app/`)

Kotlin 2.0, Jetpack Compose, Material 3, dark-only Obsidian & Emerald theme. Five tabs:

1. **Home** — connection state, battery bar, RSSI radar, heart-rate and step sparklines, HR zone
   alert, power nap, find band, DND sync, vibration test, recent logs.
2. **Faces & OS** — live store grid, filters, search, sort, download-and-flash with progress,
   install-from-file, deep-link highlighting.
3. **Notify & Mail** — Google sign-in (Gmail + Tasks), custom per-sender vibration builder,
   emergency keyword triggers, auto-respawning sticky notes.
4. **Automate** — per-gesture music webhooks, LG webOS / Apple TV / PC pairing and remote test,
   screen-mirror accessibility remote.
5. **Sync & API** — calendar sync, Dublin weather, local REST + WebSocket API with key auth,
   encrypted backup export, format/about details.

Build (requires JDK 17 and Android SDK 35):

```bash
cd android-app
./gradlew assembleDebug
./gradlew assembleRelease
```

The debug build uses the same `com.bandforge.app` application id because the supplied
`google-services.json` declares only that package. The repository is a single
`DefaultBandForgeRepository(context)` implementing `core/BandForgeRepository`; the UI never
imports Firebase or BLE classes directly.

Key engine facts:

* **BLE** — Xiaomi `0xFE95` service, auth characteristic `00000009-...`, chunked transfer
  `00000020-...`, notify `00000021-...`. AES-ECB challenge/response with the 16-byte key,
  AES-CCM session encryption where negotiated, MTU-3 chunking, serialized writes, CRC32 and
  resume-from-chunk retry.
* **Mi Fitness handoff** — `disconnectForMiFitness()` disables auto-reconnect, cancels the queue,
  closes GATT and marks the connection paused so Mi Fitness can take the band.
* **Patcher** — byte-accurate Kotlin port of `repack.js` with unit tests for oversize payloads,
  wrong size, wrong magic and wrong trailer.
* **Google** — Gmail threads and Tasks lists are ASCII-folded, truncated, and packed into the
  three watch arrays; replies and task completions returned by the watch are applied through the
  Gmail/Tasks REST APIs.
* **API server** — Ktor CIO on the LAN with `X-BandForge-Key` auth: `/health`, `/status`,
  `/outbox`, `/webhook/{gesture}`, `/notify`, `/bin`, and a `/events` WebSocket.
* **Backup** — AES-256-GCM with an Android Keystore key, `BFBK1:` envelope, no plaintext secrets.

No Android SDK is installed in this workspace, so the module is statically audited with
`node check-repo.js`; compilation and on-device tests must be run on a machine with the SDK.

---

## 4. Desktop bridge (`desktop-bridge/`)

Python 3.10+ LAN agent used for commands the phone cannot issue itself.

```bash
pip install -r desktop-bridge/requirements.txt
python desktop-bridge/bandforge_pc_agent.py --config desktop-bridge/bandforge_pc_agent.example.json
python desktop-bridge/bandforge_pc_agent.py --selftest
```

It exposes authenticated REST and WebSocket endpoints for PC volume/media/lock/sleep/temperature
and delegates Apple TV commands to `pyatv` when installed. It binds to `127.0.0.1` by default and
warns loudly if you choose `0.0.0.0`. Optional dependencies degrade to clear JSON errors, never
fake success.

---

## Verification

```bash
node BandForge/check-repo.js          # Kotlin structure, imports, manifest, repository, web ids, bins
node web-store/test/validator.test.js # real 638121-byte fixture + three negative cases
node tools/audit.js "<base>" <bin>    # size, magic, trailer, preview table, stray bytes
```

`check-repo.js` is deliberately dependency-free: it strips strings/comments, checks brace
balance, package-to-directory mapping, internal imports, manifest component classes, repository
override coverage, duplicate declarations, required web element ids, Firebase project wiring,
and all shipped `.bin` headers.

---

## Honest limitations

* **Retail sideloading is unproven.** The bundles are structurally valid and run against the
  stub Vela API, but this repository cannot provide a verified install path for patched Vela apps
  on retail Band 8 firmware. Treat flashing as at-your-own-risk.
* **The watch cannot talk back.** Data reaches the watch only at flash time; outbound data is the
  SYNC transfer code described above.
* **Handwriting is cell resolution** (4x4) because only tap events are exposed. ML Kit smooths
  the cells, but it is not a continuous stroke digitiser.
* **Apple TV** native Companion pairing (HAP/SRP) is out of scope. Commands go through the
  desktop bridge and `pyatv`; without the bridge the app reports a specific failure.
* **No hardware validation in this workspace.** No JDK, Android SDK, ADB, or Python runtime is
  installed, so the Android module and desktop bridge are statically reviewed, not compiled.
* **The APK is not committed.** Publish a signed build to `web-store/public/downloads/` or the
  site will show the build guide instead of a download.

---

## Design system

Background `#0B0F0E`, surface `#131A18`, border `#1F2E29`, emerald `#10B981`, mint `#34D399`,
gold `#F59E0B`, danger `#EF4444`, text `#F3F4F6` / `#9CA3AF`. Cards use 16px/16dp radii with a
1px border. Web uses Inter / Space Grotesk; Android uses Material 3 derived from the same palette;
the watch uses ASCII text and font `4163`.
