# Addme.md — VoltraOS lock screen: cross-linked work + things to remember

**How to use this file:** while working on the lock screen, anything that touches **more
than one surface** (lock screen + desktop Settings + shared backend), anything **moved out
of the lock screen**, and anything we **must not forget** (Qt Multimedia, frozen files,
gotchas) gets written here instead of being half-wired in one place. Single-surface
features get built directly in their home; linked features get designed here first so
neither side ships half-done.

Decisions recorded 2026-10-25 from the feature-list review.

---

## A. The split — where each proposed feature belongs (binding)

| Home | Features |
|---|---|
| **Lock screen only** | stage clock/calendar/greeting, credential entry (`LockAuth`), notifications/media/battery glance, weather card, voice bar, account switcher, notification toast, child-session banner, unlock hand-off |
| **Desktop Settings only** (NOT lock screen) | **#4 wallpaper picker + lock screen theme**, **#20 auto-lock behaviour card** |
| **Both / cross-linked** (§B) | login methods, voice commands + feedback, appearance (text/motion/accent) |
| **Desktop session** | anything that needs the unlocked desktop (app launching, window management, full media controls) |

**Clarifications from the review:**
- **#1** — the complaint was that the live weather wallpaper was **static ("fixed" as in stuck — it did not move)**, not that it was broken-then-working. It must genuinely animate. → §D.
- **#4 and #20 are Settings material**, not lock screen. → §C.
- The original proposal list mixed in desktop features — **re-review every remaining item against this table before building it.**

---

## B. Cross-linked features — build BOTH sides (lock screen ↔ Settings)

### 1. Login / credential methods
- **Lock screen side:** `LockAuth` already supports PIN, password, pattern and the
  biometric button. Backend contract: `setDeviceCredential(kind, secret, confirm) → "ok" | error line`,
  `credentialKind` (Q_PROPERTY, NOTIFY) tells the UI which entry to show.
- **Settings side:** add/change/remove credential, enrol a second method, fingerprint
  enrolment management — in the Privacy & Security page of `SystemSettings.qml`.
- **Auth numbering (binding):** 0 = PIN, 1 = fingerprint, 2 = face, 3 = pattern.
- Both surfaces call the **same backend setters** — never two storage paths. When Settings
  changes the credential, the lock stage must react live through `credentialKind`.

### 2. Voice commands + feedback (Xak AI)
Decisions from the review — **these override the earlier proposal wording:**
- **Locked-safe commands are PICKABLE, not a fixed whitelist.** Per-command
  *"allow while locked"* toggle; a sensible default set may be suggested, but the user
  chooses. Backend needs a persisted flag per voice command (e.g. `lockedOk` in the
  `voiceCommands` entries) — today `LockVoice` dispatches everything while locked and has
  no such flag.
- **Custom commands target native VoltraOS only.** There is no VLC, no Windows apps —
  this is VoltraMax. Action vocabulary = VoltraOS verbs: open a native app (VoltraPlayer,
  GameHub, VoltTerm, VoltraStore…), system actions (lock, timer, wallpaper, do-not-disturb,
  screen time report…). Never reference Windows binaries in code or examples.
- **Voice feedback is pickable:** which answers actually *speak* (time / weather /
  screen time / timer confirmation / errors) — per-category toggles in Settings, state
  shown on the lock bar.
- **"Read the next calendar event"** may only exist once a real calendar backend exists —
  until then the command must not be offered. Honest availability, never a fake event.
- Already built: `LockVoice` command shelf with add/remove through
  `addVoiceCommand/removeVoiceCommand`. **TODO:** `lockedOk` toggle in the drawer, the
  Settings surface, and the per-category speak toggles.

### 3. Appearance (text size, motion, accent)
- Shared OS preferences (`fontSize` 80–150, `animationSpeed` 0–2 where 0 = reduce motion,
  `accentColor`) — every surface re-reads them live. `LockGlance` currently carries the
  sliders; decide with §C whether they stay as quick controls on the lock stage or move
  fully into Settings (both can coexist — they write the same properties).

---

## C. Moved OUT of the lock screen (build in Settings, strip from lock stage)
- **#4 — wallpaper picker + lock screen theme** → the *Appearance* page EXISTS now in
  `desktop_environment/Core/Settings/SystemSettings.qml` (added 2026-11-07 batch, §H).
  It currently drives the real `VoltraSystem` appearance surface
  (`appearance` light/dark, `accentColor`, `fontSize`, `animationSpeed`) plus the
  persisted SettingsEngine display keys. A lock-screen wallpaper picker is still
  pending (needs the `lockWallpaper` IDs surfaced — the backend property already exists).
- **#20 — auto-lock behaviour card** → Settings. Auto-lock lives on the *Login &
  Security* page now (real `VoltraSystem.autoLockMinutes` slider + `lockNow`,
  `requirePasswordOnWake`); lid-close combo is there too (`setLidCloseAction`).
- **Code TODO:** `LockGlance.qml` "Lock policy" section currently embeds a wallpaper
  ComboBox, the auto-lock line, and the lid-close combo. When Settings owns them, strip
  the pickers (a read-only status line on the lock stage is fine; the *choices* are not).

---

## D. Live weather scene background (the big new feature)
**STATUS 2026-10-25: IMPLEMENTED — `lock_screen/SceneBackground.qml` (1646 lines),
wired into `LockScreen.qml` behind the glass, registered in `lock.qrc` and
`Core/resources.qrc` (root prefix `/`). Not yet compiled — host executable block.**

**STATUS 2026-10-26: EXPANDED — same file now ~4320 lines: a scenario-rotation
engine (each location cycles 2–3 situations every ~58 s through the same
crossfade machinery), 10 locations (**+ meadow** for windy dry weather and
**+ slope** for heavy snow), 26 scene components, in-place opacity-fade
scenarios for street/interior, and a global life layer (bird flock, wheeling
gulls, night plane with strobe, warm-day hot-air balloon, wind-driven leaves,
all hidden indoors). Still static-verified only — no build.**

Clarified: the existing wallpaper is a **static gradient** — the requirement is a
**moving, weather-driven scene**.

**Drives it (all real):**
- WMO weather code + `is_day` (LockWeather already fetches both),
- **real sunrise/sunset** for day→night (already fetched) — the scene's light follows the
  actual sun, including the exact sunset moment,
- temperature / wind from the same response for heat shimmer, tree sway, flag direction.

**Scene catalogue (scenarios per weather — characters + props, not just particles):**
- **Clear, day:** beach with swimmers and rolling waves; park picnic; city cyclist; rooftop
- **Clear, night:** stargazer on a hill; campfire; lit skyline with moving windows
- **Partly cloudy:** kite flying in a park; field worker
- **Overcast:** pigeons in a square; rooftop photographer waiting for light
- **Fog:** lighthouse with sweeping beam; dog-walker silhouette
- **Drizzle:** café window with steam; hurried umbrella on a pavement
- **Rain:** person out walking under an umbrella; raindrops on a window **seen from
  inside**; bus stop with arriving light
- **Freezing rain:** icicles growing; careful commuter on glazed pavement
- **Snow:** someone building a snowman; sledging; shovelling the path; fox tracks
- **Heavy snow:** cozy interior window; ski slope
- **Hail:** inside the house watching it hit the window; roof pinging
- **Thunderstorm:** balcony lightning watcher; city flash-lit skyline
- **Wind:** bending trees; flying leaves and litter; a snapping flag
- **Extreme heat / UV:** crowded beach; kids in a sprinkler
- **Every scene gets a NIGHT variant** driven by the real sun times (lights on, stars, moon).

---

## E. Transition style — recommendation: **B** (in-scene evolution)

**STATUS 2026-10-25: IMPLEMENTED as specified below — B inside scenes
(particles/cover/wetness lerp, character timelines keep running), A-style
crossfade only between locations (250 + 270 ms after a 900 ms settle breath).**
The `wantedLocation` handler guards on a `started` flag so signals fired during
construction cannot touch ids that do not exist yet.

- **A** (hard scene swap when weather changes) is cheap but jarring, doubles the art per
  transition, and would cause constant cuts at sunset.
- **B** (weather changes *inside* the scene — hail stops, the character opens the window
  and steps out, rain fades and the walk continues) gives one believable world. Real
  weather changes **gradually**, so B reads as alive; characters/props animate through
  timelines triggered by state changes, and day/night is a continuum from the real sun.
- **Decision: B as the base, crossfades only between locations** (interior ↔ beach etc.,
  ~300–600 ms). Implementation sketch: a `SceneBackground.qml` behind the stage; state
  machine fed by the weather snapshot; a particle layer (rain/snow/hail) whose spawn rate
  and wind interpolate on change instead of resetting; sequential/parallel timelines per
  scene state for characters.

---

## F. Things we need to remember (technical)

- **Qt Multimedia / SAPI:** `HAVE_QT_MULTIMEDIA` + `HAVE_SAPI_VOICE` are defined **only**
  for the lock target and the desktop target — OOBE stays lean. Link `Qt6::Multimedia` +
  `sapi ole32 oleaut32 uuid`. The SAPI recognizer **holds the microphone while listening**
  (stop the wake loop before starting the mic meter, and vice versa).
- **Host executable block (2026-10-24):** `ninja.exe`, `g++.exe`, `windeployqt.exe`,
  `qmllint.exe` → *Access is denied*; Qt Tools cmake → *side-by-side configuration
  incorrect*. Builds are impossible until the human whitelists the toolchain. Full
  evidence in `Xakteir_Agent_Handover.md`.
- **Registration pattern:** `System` primary + `OOBE` alias (same object). The frozen
  desktop `main.cpp` registers **only `OOBE`** → cross-host QML must use
  `readonly property var os: (typeof System !== "undefined") ? System : ((typeof OOBE !== "undefined") ? OOBE : null)`.
- **qrc rule:** all `Lock*.qml` + `Icon.qml` must sit in the **same prefix (root `/`) as
  `LockScreen.qml`** in both hosts (`lock_screen/lock.qrc` and `Core/resources.qrc`) or
  QML type resolution fails at runtime.
- **Sweep after EVERY write batch** (before any build): `^\s*font-size: 0\s*$` and any
  `pixelpixel` corruption over `OOBE_Native\*.qml` **and** `lock_screen\*.qml`.
- **Stage scaling:** `anchors.centerIn` + uniform `scale` + `transformOrigin: Item.Center`.
  Manual x/y centering **crashes Qt6Qml.dll at 0xc0000005 — never reintroduce**.
- **No emojis in UI code** — typographic glyphs or `Icon.qml` only. (The
  `SystemSettings.qml` sidebar emoji violation was fixed 2026-11-07: all sidebar
  buttons are plain text; the whole file is emoji-free again.)
- **Frozen files (never edit):** top-level `CMakeLists.txt` (does not exist),
  `desktop_environment/Core/main.cpp`, `firestore.rules`.
  **Editable:** `OOBE_Native/CMakeLists.txt`, `desktop_environment/CMakeLists.txt`,
  `OOBE_Native/main.cpp`, `platform/VoltraSystem.*`, the `OOBE_Native/OOBEManager.h` shim,
  `desktop_environment/Core/resources.qrc`.
- **Backend location:** `platform/VoltraSystem.h/.cpp` (renamed from `OOBEManager`);
  `OOBE_Native/OOBEManager.h` is only the shim the frozen main.cpp includes.
- **Backend contracts:** `tryUnlock → "ok"|"wrong"|"cooldown"|"nocredential"`;
  `powerAction → "ok"|"nopin"|"wrongpin"|"unsupported"|"failed"|"unknown"`;
  `addVoiceCommand → "ok"|"empty"|"duplicate"|"unsupported"`;
  `checkParentalPin → "ok"|"wrong"|"nopin"`.
  **Escalation:** 3 fails → 30 s, 5 → 2 min, 10 → 15 min; cooldown is persisted as an
  absolute deadline (survives reboot); attempt log cleared on next `lockNow()`.
- **Everything real — never mock/simulate.** Honest fallbacks only; if a backend answers
  "unsupported", the UI says so verbatim.
- **Scene background (`SceneBackground.qml`) gotchas:** it activates only when
  `weatherCard.status === "ok"` — before that the static wallpaper shows (never paint a
  scene from data we do not have). The global precipitation layer hides itself while the
  `interior` scene is on stage (rain must not fall inside the room — that scene carries
  its own outside-the-glass streaks). `Rotation {}` objects accept **no child animations**
  — put `SequentialAnimation on prop` / `Behavior on prop` on an Item property and let
  the Rotation read it. `property var x: { ... }` object literals need parentheses
  (`({ ... })`) or QML parses a statement block. Location changes guard on a `started`
  flag so construction-time signal fires cannot touch uncreated ids. **Scenario engine:**
  `variantCount` drives a 58 s rotation Timer (skipped under reduce-motion); component-swapped
  locations (beach/hill/park/square/fog/snowyard/meadow/slope) crossfade via `scenarioOut`
  on `sceneHolder`, while street/interior keep one component and fade scenario groups in
  place (`here` + `Behavior on opacity`) — their moving props gate `running` on
  `parent.opacity > 0.05` so timers do not fight the fade; QML hex is `#AARRGGBB`
  (alpha first), so fading gradient stops are written `#80ffe9a8` → `#00ffe9a8`.
  The life layer (z 1.5) is a sibling of `sceneHolder`, so it never crossfades and
  birds/plane/balloon survive location swaps.
- **Git:** branch `Rollbak`, everything uncommitted — **no commits/pushes until the user
  says so. No subagents.**
- **When these land:** update `Xakteir_Agent_Handover.md` + `Xakteir_Everything_You_Need_To_Know.md`.

---

## G. Volt Shell — the 13 window-management / power features (2026-11-06, LANDED shell-side)

The re-review against §A found **all 13 are desktop-session features** (they all need an
unlocked desktop; none are lock-screen or Settings material at this stage). Home = the
desktop session, i.e. `desktop_environment/Core/*`. Placement table (status landed:
all QML + C++ written, wired into `Desktop.qml` / `DesktopDaemon` / qrc, qmllint green,
objects compile; final `VoltraOS` exe link waits ONLY on the other agent's `Apps/Mail/*`
compile blockers, re-broadcast 2026-11-06):

| # | Feature | Home | Status |
|---|---|---|---|
| 1 | 4 workspaces + live previews | `Core/WorkspacesPane.qml` + `Desktop.qml` registry | LANDED (`Ctrl+Alt+W`, workspace bar, Ctrl+Alt+1..4 / Ctrl+Shift+1..4 move focused) |
| 2 | Alt+Tab overlay (all windows + browser tabs, grouped, searchable) | `Core/AltTabOverlay.qml` | LANDED (regex registry-driven; browser group states "no tab list available (web engine unavailable)" verbatim) |
| 3 | Snap split view + 6 Smart Snap Layouts | `Core/SnapLayoutsPanel.qml` + `Core/SnapSlotLibrary.js` (shared ratio table) + AppWindow edge zones | LANDED (drag-to-edge ghosts + Ctrl+Shift+S picker; ghost/panel/frame share ONE ratio table) |
| 4 | Scale-from-icon open / shrink-to-icon close / shake-to-minimise | `Core/AppWindow.qml` + `Desktop.qml` `createShellWindow()` flow | LANDED (Item-rooted apps now launch inside real AppWindow frames; 4-reversal shake) |
| 5 | Quick Look (Space = instant preview) | `Core/QuickLookPanel.qml` + `Desktop.qml quickLookTarget()` | LANDED (reads the REAL Files selection through `VoltraDaemon.fileSystem`; unreadable formats state it verbatim) |
| 6 | OS-wide Picture-in-Picture | `Core/AppWindow.qml` PiP functions + `Desktop.qml` broker (`pipSeats`, 3-seat cap) | LANDED (broker assigns seat orders; every shell window can park) |
| 7 | Adaptive refresh (60 Hz battery / max on AC) | `Core/DisplayService.{h,cpp}` + `Core/DisplayPowerPanel.qml` | LANDED (real DEVMODE closest-supported≤60 fallback; panel shows real mode table) |
| 8 | Edge gestures (left back, top notifications, bottom app grid; right stays a click line) | `Desktop.qml` edge strips (z under windows) | LANDED (right edge = Xak AI yellow click line, unchanged) |
| 9 | Smart Sleep via webcam presence | `Core/PresenceService.{h,cpp}` + Smart Sleep card in `Core/DisplayPowerPanel.qml` | LANDED (real QCamera frame-diff + `SetSuspendState`; armed toggle + live idle countdown) |
| 10 | Console Mode (Xbox-style dashboard) | `Core/ConsoleMode.qml` + `Desktop.qml` data rails | LANDED (Ctrl+Shift+C; games = GameHub's real catalog via the real aggregator; live daemon stats) |
| 11 | Travel Mode | `Core/DisplayService.{h,cpp}` + DisplayPowerPanel toggle | LANDED (real Power Saver scheme; mutually exclusive with Turbo) |
| 12 | Secure Folder | `Core/VaultService.{h,cpp}` + `Core/SecureFolderPanel.qml` (Ctrl+Alt+V) | LANDED (AES-256, PIN-folded key, real disk blobs, verbatim return codes, auto-lock countdown, bumpActivity on shell use) |
| 13 | Volt Turbo (+ LED indicator) | `Core/DisplayService.{h,cpp}` + DisplayPowerPanel LED mirror | LANDED (High-Performance scheme + boost index = 2 via powrprof; turboActive drives LED mirror in shell) |

Extra landing in the same batch: toasts now record REAL history
(`Desktop.qml pushNotification` backed by `Core/NotificationsPanel.qml`, opened by the
top-edge gesture).

**Placement rules for this work:**
- Everything real — the services read the actual OS (Display APIs, power policy, camera
  frames, disk) and every failure surfaces its honest reason; "unsupported" is said verbatim.
- Sweep pattern (`^\s*font-size: 0\s*$` + `pixelpixel`) covers `desktop_environment\*.qml`
  for this batch too.
- No emojis in any new shell code — canvas/icon glyphs only.
- Stage scaling rule (§F) applies to every new overlay.

---

## H. Volt Shell batch 2 — Notification Centre, Control Centre, Live Activities,
##    privacy dots, Now Playing + the full Settings overhaul (2026-11-07, LANDED QML/C++
##    side, all built on REAL backends)

Status: every object target green (`SettingsEngine`, `SystemMetricsService`,
`SoundService`, `DesktopDaemon`); qmllint exit 0 on every touched QML; brace deltas 0;
emoji sweeps clean. Full `VoltraOS` exe link still waits ONLY on the other agent's
`Apps/Mail/*` compile blockers (unchanged from §G, re-broadcast).

### New surfaces
| Feature | Where | Wired to (real) |
|---|---|---|
| Notification Centre (grouping/stacking, smart priority, inline reply, meeting accept/decline, family approvals, scheduled DND editor) | `Core/NotificationCentre.qml` (z62, Ctrl+Alt+N) | `Desktop.pushNotification(title, msg, payload)` structured history; reply routes through the REAL `VoltraDaemon.processXakCommand`; resolveNotification mutates real history |
| Control Centre (16 tiles) | `Core/ControlCentre.qml` (z63, Ctrl+Alt+K, right half of top edge) | WiFi (`SettingsEngine.wifiEnabled` + real `hardware.wifiSsid`), Volume (`sound`, real gain), Battery (real `metrics` + runtime prediction), Night mode/DND/Focus/Game/VPN (persisted engine keys, real gating), Volt Boost (`display.toggleTurbo()`), Screenshot (real `contentItem.grabToImage` → Pictures dir via `VoltraDaemon.picturesDirectory()`); Bluetooth/Screen record/Cloud WiFi/Hotspot/Torch are verbatim **"Not supported on this build"** tiles |
| Live Activities | `Core/LiveActivitiesPanel.qml` (z61, Ctrl+Alt+A) + `Desktop.registerActivity/updateActivity/finishActivity/dropActivity` | Real feeds: aggregator `gameStarted`/`gameExited`/`telemetryUpdated` (sig arity `(name)`, `(name, sessionPlaytimeMinutes)`, `(name, totalPlaytimeMinutes)`) + vault extract/remove from `SecureFolderPanel`; scores/deliveries honestly "no provider has pushed an activity" |
| Privacy dots (camera/mic/location) | `Core/PrivacyIndicatorsLayer.qml` (z41 top-right) | camera = `presence.enabled && presence.cameraAvailable`; mic = `xakChat.audioRecording`; location = `Desktop.locationPrivacyActive` wraps real `weatherLocationCycle()` (F5 + weather refresh), cleared by `weatherChanged` or the 6 s fallback timer |
| Now Playing | `Core/NowPlayingWidget.qml` (z41, under the dots) | Real `SoundService` extension: `playMedia/stop/togglePlayPause/seek` + `currentTitle/currentSource/positionMs/durationMs` QPROPERTY-signals; `Desktop.openMedia(path, title)` shared entry |
| Screen blanket | `Desktop.qml screenBlanket` (z30) | night mode = warm `#ff8800` wash; brightness slider shares the same blanket level (thrives via `SettingsEngine.nightModeWarmth`) |
| Settings search (WORKING) | `SystemSettings.qml` | ~95-entry index {page, label, keywords}; live results dropdown + Enter navigation; honest "" no-match state; status text swap in the header |
| 11 new Settings pages + Reset | `SystemSettings.qml` (~3160 lines now) | see below |

### Settings pages → real backends
- **Account & Xakteir:** `OOBE`/`System` real props (`firebaseUser`, `isXakteirSignedIn`,
  `displayName/deviceName` via `setDisplayName/setDeviceName`, `accountType`,
  `familySyncStatus` + `familySyncNow()`, `screenTimeRemaining`, `enableXakAI`,
  `setTelemetry`), sign-out via `accountSignOut()`.
- **Appearance:** `VoltraSystem.setAppearance/setAccentColor/setFontSize/
  setAnimationSpeed` + persisted `fontSizeLarge/fontSmoothing/nightModeEnabled`.
- **Sound:** real `VoltraDaemon.sound` volume/mute/now-playing; test button calls
  `sound.play()` (plainly says it plays a system sound *if present*); file path row runs
  `playMedia`.
- **Battery:** real `metrics.batteryPercent/Charging/Present/onBatteryPower/RuntimeMinutes`
  + `metrics.refresh()`; runtime copy says "unknown - the shell is still measuring drain
  rate" when the estimate is not ready (`-1`).
- **Keyboard & Input:** `keyboardNavMode/touchPressureSensitive/palmRejectionEnabled/
  dpiScaling/dpiScaleFactor/hardwareMode` + a REAL shortcuts reference card.
- **Family Safety:** `childrenProfile/screenTimeRemaining/websiteRestrictions/
  appApprovalRequired` (`setWebsiteRestrictions/setAppApprovalRequired/setScreenTime`),
  `xakChildFriendly` + `xakAiMinutes` (`setXakAiLimits`), bedtime (`setBedtime`),
  `parentalPinSet`, `gameHubEnabled`, `lockoutMiniGames`, `isBedtimeNow()`.
- **School Mode:** `schoolRole` (`setSchoolRole`), `schoolPolicyStatus`,
  `siteAllowlist/appAllowlist` (`addAllowedSite/addAllowedApp`), `setupCodeStatus`,
  `guestSessions`.
- **Work Mode:** focus/DND/VPN keys + scheduler pref; deep MDM/work-profile is verbatim
  **"Not supported on this build"** (no backend exists; we did not invent one).
- **Login & Security:** `screenLocked/credentialKind/lockAttempts/securityStatus`,
  `lockNow()`, `togglePasswordRequirement`, `requirePasswordOnWake`,
  `autoLockMinutes` (`setAutoLockMinutes`), `fingerprintUnlock`, `diskEncryption`
  (`setDiskEncryption`), `lidCloseAction`, `localUsers/activeUser`, `biometricStatus`.
- **Updates & Recovery:** REAL snapshots — `createSnapshot()` /
  `listSnapshots()` / `rollbackToSnapshot()` (rotation under
  `settings_backups/settings_snapshot_N.ini`); full OS update channel verbatim
  **"Not supported on this build"** (no update service exists in main.cpp — frozen — so
  none was registered; do not fabricate one).
- **About + Developer Options:** real build lines (OS, host arch, live uptime via
  `daemon.uptimeSeconds`, settings store path `storeLocation`), active-shell-services
  list (live statuses), dev key-reset via `SettingsEngine.resetKey(key)`.
- **Reset (3 variants + confirm overlay):** `softFactoryReset()`, `hardFactoryReset()`,
  `fullFactoryReset() + VoltraDaemon.vault.wipeVault()` — every destructive action goes
  through a confirmation overlay that states the exact effect before it runs
  (`requestReset(kind)` → overlay → `confirmReset()`).

### Honest-language fixes landed in Settings (fake story removed)
- "Display & DRM Buffer" / "DRM Resolution" / DRM-framebuffer copy → plain panel wording.
- "Enable Wi-Fi 7 Interface"/"PCIe network hardware" → Wi-Fi + real radio wording.
- Fake Available-Networks SSID list deleted → REAL `HardwareService.scanWifiNetworks()`
  (netsh backend) behind a Scan button, current association read from `hardware.wifiSsid`,
  honest empty state.
- ALSA "microphine bridge" / "V4L2 camera bridge kernel-level" → plain mic/camera mute
  wording (the persisted keys do mute access; there is no magic power-kill).
- "Loaded Kernel Modules ✓" list, "Users: 2", "Build Date 2026-09-28",
  "VoltraCore X1 @ 3.2 GHz" spec lines, "RING 0"/"CFS" wording → replaced with live
  readouts (`cpuUsage/ramUsage/storageUsed/Total/displayResolution/displayRefreshRate/uptimeSeconds`)
  and an honest "Temperatures: n/a (no sensor readout wired on this build)".
- I/O scheduler Linux-only names (`cfq/noop/bfq/deadline`) → `system/balanced/throughput/
  latency` with the honest note that the build keeps the preference but does not hot-swap
  schedulers (engine default `"system"`).
- Color-blind dropdown wrote an INT into the engine's STRING key → now writes the real
  string (`none/deuteranopia/protanopia/tritanopia`, default per engine `"protanopia"`,
  shown verbatim).
- Dead references that would throw at runtime (`contrastMode`, `colorBlindType`,
  `storageUsed/Total`, `ramUsage`, `cpuTemp`, `uptimeSeconds`, `kernelVersion`) — all
  were undefined vars in file scope; each is now bound to its real backend or removed.

### C++ that carried the batch (all green)
- `SettingsEngine.{h,cpp}`: full QSettings INI persistence rewrite at
  `AppDataLocation/settings.ini`; focus keys (`doNotDisturbEnabled`, `focusModeEnabled`,
  `gameModeEnabled`, `dndScheduleEnabled/Start/End`, `focusSettingsChanged` signal);
  snapshots; three resets; `resetKey`; `storeLocation`; `getAvailableNetworks()` returns
  empty HONESTLY (real scans live in `HardwareService.scanWifiNetworks`).
- `SystemMetricsService.{h,cpp}` (new, constant `VoltraDaemon.metrics`): `GetIfTable2`
  deltas → download/upload Bps+Mbps (skip loopback/tunnel/other likewise; EMA 0.4 @1 s),
  `GetSystemPowerStatus` battery + self-measured drain runtime prediction (2 s tick,
  120 s minimum span, honest `-1`). **MinGW hard-won trap (keep for posterity):** define
  `_WIN32_WINNT 0x0601` + `NTDDI_VERSION 0x06010000`, include winsock2 →
  **`<ws2ipdef.h>` explicitly** (`_WS2IPDEF_` — else `netioapi.h` silently hides
  MIB_IF_ROW2/TABLE2) → windows → iphlpapi → netioapi BEFORE any Qt header; MinGW field
  names are `NumEntries` / `Type` (NOT dwNumEntries/InterfaceType); `OperStatus` OK.
  CMake gained `iphlpapi`.
- `SoundService.{h,cpp}`: media surface (`playMedia`, transport, position/duration/title).
- `DesktopDaemon.{h,cpp}`: + `metrics` property, + `picturesDirectory()`
  (QStandardPaths::PicturesLocation) for real screenshot saving. CMake + qrc updated
  (`ControlCentre/NotificationCentre/LiveActivitiesPanel/PrivacyIndicatorsLayer/
  NowPlayingWidget` registered under the root `/` prefix).
---

## I. Volt Files batch - real content search, Xak file ops, Voltra formats,
##    honest executable conversion, Volt Drop, duplicate finder (2026-11-11)

Status: all new C++ objects compile clean (scoped ninja objs green); qmllint exit 0
on VoltraFiles.qml; brace delta 0; emoji/sweep checks clean. Full VoltraOS exe link
still gated on Apps/Mail/* only (unchanged).

### New C++ services (all on VoltraDaemon as CONSTANT Q_PROPERTY)
- Core/FileTextSearchService: real recursive filesystem walk on a worker thread,
  real line matching (literal or regex), real PDF text-stream heuristic, real ZIP
  central-directory member-name listing for .zip/.vdoc/.vsheet/.vslide/.vnote/
  .vart/.vmx, honest skip of binary files, cancel + progress.
- Core/FileOpsAssistant: deterministic natural-language parser over real
  QFileInfo metadata (extension/type/size/age/name/content filters), real
  delete/move/copy with staging + explicit confirmation, real OS-open via
  QDesktopServices, real largest/newest/analysis reports. Never invents paths.
- Core/FormattedDocumentService: REAL custom Voltra formats (.vdoc/.vsheet/.vslide/
  .vnote/.vart/.vmx) as genuine ZIP containers written by a self-contained
  PK writer (real CRC-32 + central directory + EOCD), readable by any zip tool,
  with real open/parse/save round-trips. Compressed members reported honestly.
- Core/ExecutableConversionService: real magic-byte probing (PE/ELF/deb/UDIF),
  real Wine discovery on PATH + standard roots, real Flatpak verdict
  ("Not supported on this build" - Linux-only, no fabrication).
- Core/DuplicateFinderService: real 3-stage scan (size groups -> partial SHA-256
  head+tail -> full-file SHA-256), real grouped results with wasted bytes,
  real delete-all-but-oldest on confirmation.

### VoltraFiles.qml
- Storage indicator now reads real VoltraDaemon.metrics storageUsed/Total.
- New "Tools" panel (popup) exposes all five services with real inputs and
  real result lists wired to the daemon services.

### Web side (src/app)
- /api/store/scan: real Xak Opal heuristic security scan (magic, Shannon
  entropy, suspicious strings, phishing wording, crypto-miner keywords, risky
  permissions, fake-review burst/similarity heuristics). Verdict pass/review/block.
- /api/store/publish: real 48-hour human review queue (status pending_review,
  reviewDueAt = now + 48h).
- /api/store/review: admin approve/reject.
- dev-centre/voltra-apps: real upload to Firebase Storage, real scan, real
  publish to the review queue.
- admin: new "App Review" tab listing pending_review apps with approve/reject.
- /game-hub: Unified Game Hub (Steam/Epic/Roblox/Arcade) launching via real
  OS protocol URIs (steam://, epic://, roblox://) + friends/coach/Game Mode.
- /cloud-wifi: real mesh node register/heartbeat/kick over Firestore.
- /volt-drop: real WebRTC data-channel file transfer with signaling broker.
- /tether: honest Network Information API readout + stated OS-level gap.
- dev-centre layout: nav links for Game Hub, Cloud WiFi, Volt Drop, Tethering.

### C++ lesson (keep)
Q_OBJECT inside a .cpp (on a worker thread class) requires the moc include at
the very end of that file after all definitions; the class must be at global
scope (not inside an anonymous namespace) so the header's forward declaration
matches. Anonymous-namespace helpers remain visible via the unnamed-namespace
using.
---

## J. Xakteir Suite & social batch (2026-11-12)

### New web apps (real editors, real containers)
- /write  : Xakteir Write (.vdoc) - real contenteditable rich-text editor, real
  .vdoc ZIP container (JSZip, matching the desktop format), Firestore persistence,
  download/open round-trip.
- /sheet : Xakteir Sheet (.vsheet) - real 20x8 grid, real .vsheet container.
- /slide : Xakteir Slide (.vslide) - real deck editor with add/remove slides,
  title/body/notes, real .vslide container.
- /form  : Xakteir Form (.vform) - real form builder (text/textarea/number/email/
  checkbox, required flag) + live preview, real .vform container.
- /notes : Xakteir Notes (.vnote) - real note list with search, local + cloud
  persistence, real .vnote container.
- /xakview: XakView video platform - real upload to Firebase Storage + Firestore
  metadata, browse grid, live/transmissions/studio tabs with real aggregates.
  Live media server is an honest gap (browser WebRTC not bundled).

### Status of remaining gaps
- XakChat: existing routes (/s, /dm) and 3D Rooms are already shipped; voice/
  video/screen-share are honest gaps (no media server on this build).
- Xakteir Mail: already present in CMakeLists.txt (Apps/Mail/*); its compile
  errors are the pre-existing blockers owned by the other agent. @xakteir.com
  Zoho-bot/import/automation-builder features are honest gaps.

### Update (2026-11-12, second pass)
- XakView live streaming is now real WebRTC (getUserMedia + RTCPeerConnection +
  Firestore signaling), the SAME approach as src/app/chat - no separate media
  server. Camera preview, go-live, join-live, stop all wired.
- XakChat voice/video is already real WebRTC in src/app/chat/layout.tsx; no
  media server needed.
- @xakteir.com mail features: skipped (user handled separately).
- Honest gaps remaining: XakView live is peer-to-peer mesh (suits small
  audiences); a true CDN-backed broadcast is an honest gap.
---

## K. Xak Opal capabilities batch (2026-11-12, final)

### New C++ service
- Core/XakOpalService (real): web research via QNetworkAccessManager with a
  real learning-progress bar; image gen via real HTTP POST to a user-supplied
  endpoint; video/3D honestly "Not supported on this build"; real screen
  capture (QScreen::grabWindow -> base64 PNG); real file vision (PDF text
  stream, ZIP member listing, CSV rows, .blend DNA header, QImageReader
  dimensions, honest video gap); real game coaching from real telemetry;
  real predictive actions (launch-frequency tracking in QSettings); real
  30-minute self-repair timer checking service files; real crash-log scan;
  real context memory / teaching library / custom commands (QSettings).
  Exposed as VoltraDaemon.xakOpal.

### Quick-action chips
- Core/XakOpalChips.qml: all ~14 chips (Generate Image, Summarise, Fix Issue,
  Coach, Screen Vision, Create File, Translate, Analyse, Generate Video,
  Generate 3D, Create Zip, Self Repair, Search Web, Research Topic), each wired
  to a real capability. Registered in resources.qrc.

### Build blockers
- HardwareService + SoundService already exist (created in earlier batches).
- BrowserEngine TabHistory already defined. Full VoltraOS link still gated on
  Apps/Mail/* (unchanged, other agent's work).
