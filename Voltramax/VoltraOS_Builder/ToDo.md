# VoltraOS Builder — ToDo (OOBE + Desktop re-audit)

**Scope:** `C:\Users\ridwa\Documents\Github\repo\Voltramax\VoltraOS_Builder`  
**Focus of this re-audit:** OOBE and Desktop only (read-only assessment, plus small low-LOC fixes already applied in this pass).  
**Audience:** next agent. Each item should be actionable: start from the file/symbol hints, make the smallest real change that satisfies the acceptance criteria, and verify with a build/run where practical.

## Status legend
- ✅ Implemented and wired
- ⚠️ Partial, stubbed, placeholder, or not fully integrated
- ❌ Missing
- 🔧 Implemented but not wired/built/registered

## Audit summary

### OOBE — largely complete (verify before calling 100%)
The native OOBE flow is present as a standalone target and as embedded resources.

**Evidence checked:**
- `OOBE_Native/Main.qml` drives the flow: `WelcomePage` → `LanguagePage` → `NetworkPage` → `AccountTypePage` → `SchoolRolePage` / `XakteirAccountPage` → `AccountPage` → `BiometricPage` → `XakAIOptInPage` → `XakAIPage` → `ThemePage` → `CustomizationPage` → `PrivacyPage` → `SecurityPage` → (`MultiUserPage` / `ParentalControlsPage` as applicable) → `CompletePage`.
- `OOBE_Native/CMakeLists.txt` builds standalone `VoltraOOBE`.
- `Core/resources.qrc` includes `/OOBE/*` aliases for the same pages.
- `Core/BootSplash.qml` hands off to OOBE or `qrc:/LockScreen.qml` (boot sequence path is implemented in the desktop core).
- `OOBE_Native/NetworkPage.qml` includes an Xak Opal prompt (`"Rescan for me"`, `"Connect what I know"`, dismissible) when `OOBE.enableXakAI` is enabled — this appears to satisfy the earlier “Xak prompt on network page” gap; confirm behavior at runtime.

**Remaining OOBE checks (small, but verify):**
| Status | Task | Files/symbols | Acceptance criteria |
|---|---|---|---|
| ⚠️ | Runtime-verify full OOBE flow end-to-end | `OOBE_Native/Main.qml`, all `OOBE_Native/*Page.qml`, `Core/main.cpp` OOBE handoff | First boot reaches OOBE, every transition works, completion persists state and hands off to desktop/lock without crashing. |
| ⚠️ | Confirm Network Xak prompt behavior | `OOBE_Native/NetworkPage.qml` (`xakPrompt`, `OOBE.enableXakAI`) | Prompt appears only when Xak AI is enabled, actions invoke real scan/auto-connect behavior, dismiss persists for the session/setup as intended. |
| ⚠️ | Confirm account/auth paths are production-safe | `OOBE_Native/XakteirAccountPage.qml`, `OOBE_Native/AccountPage.qml`, auth/vault integration | Google OAuth loopback and validation work; no secrets logged; failure states are user-visible and recoverable. |
| ⚠️ | Confirm localization/RTL and accessibility | `OOBE_Native/LanguagePage.qml`, translation keys used across pages | Selected language applies across flow; RTL layouts behave correctly; keyboard/focus navigation is usable. |

### Desktop — core shell present, full VoltraOS desktop spec not fully finished
The desktop has major stage components and app-launch plumbing, but several product areas remain partial, stubbed, or not integrated.

**Evidence checked (implemented/wired in this pass or already present):**
- `Core/Desktop.qml`: stage, parallax (`pointerNX/Y`), universal search (`searchModel`/`updateSearch`), app launching, icon drawing, Xak sidebar input/response flow.
- `Core/CentreClock.qml`, `Core/WeatherLayer.qml`, `Core/AnimatedCharacter.qml`: implemented and registered in `Core/resources.qrc`.
- `Core/BootSplash.qml`: implemented and used as desktop entry (`Core/main.cpp` loads `qrc:/BootSplash.qml`).
- `Core/main.cpp`: registers core engines/services including Browser, Stream, VoltMaster, Terminal, Settings, Installer, Store, Drive, OOBE.
- `Apps/Mail/*`: native Mail implementation exists (`MailEngine`, cache/crypto/sync/model, `XakteirMail.qml`).

**Not enough evidence to claim “whole desktop finished”:** window manager/shell depth, notifications/control center, settings completeness, real filesystem semantics across apps, suite formats/apps, cloud/gaming/connectivity features, and build/runtime stability still need verification or implementation.

## Small fixes completed in this pass
These were intentionally low-LOC/pragmatic fixes:

| Status | Change | Files |
|---|---|---|
| ✅ | Added 14 Xak sidebar quick actions. Each action fills `xakInput` with a prompt containing a random placeholder segment and preselects that segment via `TextField.select(...)` so it can be sent or edited immediately. | `desktop_environment/Core/Desktop.qml` |
| ✅ | Added Mail to desktop launcher app model (`Mail`, `qrc:/Apps/Mail/XakteirMail.qml`). | `desktop_environment/Core/Desktop.qml` |
| ✅ | Added a simple `mail` icon case to the canvas icon renderer. | `desktop_environment/Core/Desktop.qml` |
| 🔧 | Wired Mail C++ sources/headers into the desktop CMake target and added `Apps/Mail` include path. | `desktop_environment/CMakeLists.txt` |
| 🔧 | Added Mail QML files to the desktop resource bundle. | `desktop_environment/Core/resources.qrc` |
| 🔧 | Registered `MailEngine` as `MailEngine` context property and connected shutdown on app quit. | `desktop_environment/Core/main.cpp` |
| ✅ (verified static) | Re-checked `BrowserEngine::TabHistory` — struct exists in header (`BrowserEngine.h`, includes `<QStack>`); not a missing-type definition in the checked header. | `Apps/Browser/BrowserEngine.h` |
| ✅ (verified static) | Re-checked Xak AI C++ currently compiled in desktop target: `XakCoachingService.*` present and simple; no obvious compile blockers found by static inspection. `EcoKnowledgeService.*` exists but is not currently listed in desktop `CMakeLists.txt`. | `Apps/XakAI/*`, `desktop_environment/CMakeLists.txt` |
| ⚠️ (source-level) | Improved Volt Files toward real filesystem semantics: `VoltraFileSystemModel` now starts at `QDir::homePath()`, uses real `QDir` navigation/paths, adds `rename/move/copy` path ops + convenience `newFolder/deleteAt/renameAt` and standard location helpers; `VoltraFiles.qml` fixed Qt5Compat/Qt6 import issue, corrected `IconRole` (261) vs `ModifiedRole` (260) usage, wired sidebar favorites to real paths, and added New Folder/Rename/Delete UI backed by real FS operations. Still needs: drag-drop copy/move UI, robust open/execute integration, permissions/error UI, and build/runtime verification. | `Apps/Files/VoltraFileSystemModel.{h,cpp}`, `Apps/Files/VoltraFiles.qml` |

**Important:** this environment did not run a full Qt/C++ build. Treat 🔧 items as “wired in source” until a clean configure/build succeeds.

## Remaining work (prioritized, actionable)

### 1) Build and runtime verification (do first)
| Priority | Status | Task | Files/symbols | Acceptance criteria |
|---|---|---|---|---|
| P0 | ❌ | Clean configure/build `VoltraOS` desktop target | `desktop_environment/CMakeLists.txt`, all sources listed there | CMake configures without missing-package/source errors; `VoltraOS` links successfully. |
| P0 | ❌ | Fix any Mail compile/link/runtime registration issues | `Core/main.cpp` (`MailEngine`), `Core/resources.qrc` (`Apps/Mail/*`), `Apps/Mail/MailEngine*`, `MailSyncWorker*`, `MailCache*`, `MailCrypto*`, `MailMessageModel*` | `XakteirMail.qml` loads from launcher; `MailEngine` methods/signals used by QML exist; no missing QML type/property errors at startup. |
| P0 | ❌ | Verify all context properties used by QML exist | `Core/main.cpp`, `Core/Desktop.qml`, app QML files | No “ReferenceError: <Name> is not defined” or missing property errors for core flows (desktop, settings, Xak sidebar, weather, launcher). |
| P0 | ❌ | Re-verify historical build blockers | `Core/DesktopDaemon.h/.cpp` (`HardwareService`, `SoundService` includes/instantiation), `Apps/Browser/BrowserEngine.*`, settings QML↔C++ property names | Desktop compiles with current service classes; Browser APIs declared in header are implemented or safely removed; settings pages bind to real properties/invokables. |
| P1 | ⚠️ | Audit desktop QML resource/path integrity | `Core/resources.qrc`, `Core/Desktop.qml` launcher `launchFile`s, app QML imports | Every launcher entry resolves to a real `qrc:` file; missing resources fail loudly in logs or are fixed. |

### 2) Desktop shell / windowing / UX depth
| Priority | Status | Task | Files/symbols | Acceptance criteria |
|---|---|---|---|---|
| P1 | ⚠️ | Verify Volt Shell/WM behavior matches spec | `Core/Desktop.qml`, `Core/Windows/*` (if present), `WTLManager.*`, `WTLOverlay.qml` | App windows can be launched, focused, minimized/restored/closed; layout behaviors (tiling/snap/maximize/fullscreen) required by spec work or are explicitly tracked as gaps. |
| P1 | ⚠️ | Implement/verify notifications and control center | Search/add: `Notification*`, `ControlCenter*`, `QuickSettings*` under `desktop_environment/Core` and app integrations | Notifications render from real system/app events; quick toggles reflect real state (network/audio/brightness/modes) or are clearly marked unavailable. |
| P1 | ⚠️ | Complete settings depth and persistence | `Core/Settings/*`, `Apps/*/Settings*` if present, `SettingsEngine.*`, `SystemSettings.qml` | Settings pages read/write real persisted values; changed values affect runtime behavior after save/apply; no dead controls. |
| P2 | ⚠️ | Polish desktop accessibility and input modes | `Core/Desktop.qml`, OOBE/accessibility settings, hardware mode handling | Keyboard navigation, focus order, screen-reader-friendly names/roles where supported, and stylus/tablet/TV/dual-tablet modes behave consistently. |

### 3) Filesystem and core apps integration
| Priority | Status | Task | Files/symbols | Acceptance criteria |
|---|---|---|---|---|
| P1 | ⚠️ | Finish Volt Files real filesystem semantics end-to-end (partially addressed) | `Apps/Files/VoltraFiles.qml`, `VoltMaster.qml`, `VoltMasterEngine.*`, `Apps/Files/VoltraFileSystemModel.*` (implementation lives in `Apps/Files`; `DesktopDaemon` exposes it as `VoltraDaemon.fileSystem`) | Browse/create/rename/delete work on real paths in the file browser UI; model also has path-based move/copy/read/write APIs. Remaining: drag-drop/copy-move UI, real open-in-associated-app/execute integration, permission/error surfacing, storage info from real volume APIs, and build/runtime verification. |
| P1 | 🔧 | Fully integrate Xakteir Mail (post-wire verification) | `Apps/Mail/*`, `Core/main.cpp`, `Core/resources.qrc`, `CMakeLists.txt` | Account sync, folder/message/thread views, compose/send, search, attachments, and offline/cache behavior work as designed; secrets remain in vault/server-side flows as documented. |
| P1 | ❌/🔧 | Integrate Voltraclip, Paint, and Xakcode into desktop build/launcher as appropriate | `Apps/Voltraclip/*`, `Apps/Paint/*` or equivalent, `Xakcode/*` or `Apps/Xakcode/*`, `Core/resources.qrc`, `CMakeLists.txt`, `Core/Desktop.qml` | Each app either builds and launches from the desktop or is explicitly deferred with a concrete reason; no dangling launcher/resources entries. |
| P2 | ⚠️ | Terminal and developer UX parity | `Apps/Terminal/VoltTerm.qml`, `Terminal.qml`, `TerminalPTY.*` | New terminal opens reliably (Ctrl+T path), PTY I/O works, resize/copy/paste/scrollback behave correctly. |

### 4) Store, games, and media
| Priority | Status | Task | Files/symbols | Acceptance criteria |
|---|---|---|---|---|
| P1 | ⚠️ | Verify Voltra Store real data/install/update flows | `Apps/Store/VoltraStore.qml`, `VoltraStudio.qml`, `StoreEngine.*`, `InstallerEngine.*` | Listings/details/install/update state come from real backend/services; install actions produce real state changes and clear errors. |
| P2 | ⚠️ | Define/implement app publishing + security scan pipeline (if in scope) | Store/Studio backend contracts, `StoreEngine.*`, upload/publish UI | Publishing path validates metadata/artifacts, runs required security checks, and records status; no fake “published” success. |
| P1 | ⚠️ | Verify Game Hub real aggregation/launch integration | `Apps/Games/GameHub.qml`, `GameAggregatorService.*`, `Core/DesktopDaemon.*` | Game sources shown are real/configured; launch/open actions work or show honest unavailable states. |

### 5) Cloud gaming (research/optional, **not** a ripoff integration)
| Priority | Status | Task | Constraints / files | Acceptance criteria |
|---|---|---|---|---|
| P2 (optional) | ❌ | Research feasible Xakteir Cloud Gaming approach | **Do not implement, embed, wrap, proxy, white-label, or rip off** GeForce NOW, Xbox Cloud Gaming, Cloudmoon, or now.gg. Do not deep-link users into these services as if they are Xakteir features. | Produce a short design note with: target experience, legal/licensing constraints, infra cost estimate, latency/codec requirements, controller/input/audio capture needs, and 2–3 viable paths (e.g., self-hosted streaming for user-owned games/content you have rights to, partner/licensed platform with explicit attribution/contract, or deferred roadmap). Mark implementation as expensive/deferred unless funding/infra is approved. |

### 6) Connectivity / cloud ecosystem
| Priority | Status | Task | Files/symbols | Acceptance criteria |
|---|---|---|---|---|
| P2 | ❌/⚠️ | Cloud WiFi / Volt Drop / Instant Tethering (as specified) | Search/create under `Apps/Network*`, `Core/*Network*`, platform services | Each feature has a real protocol/service design, permission model, and honest UI; no simulated transfers/connections. |
| P2 | ⚠️ | Drive/Stream integration completeness | `Apps/Drive/XakteirDrive.qml`, `DriveEngine.*`, `Apps/Stream/XakteirStream.qml`, `StreamEngine.*` | Authenticated data flows work; uploads/downloads/playback/errors are real; background state is visible. |

### 7) Suite apps and document formats
| Priority | Status | Task | Files/symbols | Acceptance criteria |
|---|---|---|---|---|
| P2 | ❌/⚠️ | Suite formats and apps (`.vdoc`, `.vsheet`, `.vslide`, `.vnote`) | Search/create Suite/Docs/Sheets/Slides/Notes app modules; file associations in Files/launcher | Formats have defined schemas/versioning; create/open/save round-trips preserve data; export/import behavior is explicit. |
| P2 | ❌/⚠️ | XakView / Elywar integration (if part of desktop spec) | Search for `XakView`, `Elywar` modules | App launches and handles supported media/content with real backends; unsupported states are honest. |

### 8) Xak AI / assistant / chat advanced features
| Priority | Status | Task | Files/symbols | Acceptance criteria |
|---|---|---|---|---|
| P1 | ⚠️ | Xak sidebar command routing beyond placeholders | `Core/Desktop.qml` (`xakInput`, quick actions), `Core/DesktopDaemon.*` / `VoltraDaemon.processXakCommand` implementation | Quick actions produce useful, real outcomes where services exist (open app, weather, search, file creation flow, repair diagnostics) and safe “not available yet” responses where they do not. |
| P2 | ⚠️ | XakChat advanced features | `Apps/Chat/XakChat.qml`, `XakChatService.*` | Conversations/sync/media/features required by spec work against real services; local state persists safely. |
| P2 | ⚠️ | Xak Opal advanced capabilities / Xakcode deeper integration | `Apps/XakAI/*`, `EcoKnowledge*` (currently not in desktop CMake), Xakcode app sources, coaching/playground flows | Features exposed in UI are backed by real services; unused/experimental modules are either wired with tests/build coverage or kept out of release targets. |

### 9) Known follow-ups / cleanup
| Priority | Status | Task | Files/symbols | Acceptance criteria |
|---|---|---|---|---|
| P1 | ⚠️ | Remove or fix stale “do not edit” conflicts where user-approved integration is required | `Apps/Mail/README.md` vs actual implementation/CMake wiring | README matches the real `MailEngine`/`XakteirMail.qml` implementation and clearly states integration ownership; no contradictory instructions. |
| P2 | ⚠️ | Eliminate mock/fake data paths in audited areas | Search for `TODO`, `mock`, `fake`, `setTimeout`-as-data-source patterns in touched QML/C++ | User-visible flows use real data/services; unavoidable placeholders are explicitly labeled and tracked here. |
| P2 | ⚠️ | Add focused smoke tests/checklist for OOBE and desktop shell | Build scripts/docs under `Voltramax/VoltraOS_Builder` | A repeatable checklist covers boot → OOBE → desktop, launcher, Xak sidebar quick actions, weather, and Mail launch. |

## Notes for the next agent
- **Desktop is improved but not proven complete.** The stage components and launcher/search/Xak sidebar exist, but full VoltraOS desktop parity requires build verification and deeper feature checks.
- **Cloud gaming is expensive/optional.** Only pursue non-ripoff, legally/technically viable designs; never embed or impersonate GeForce NOW, Xbox Cloud Gaming, Cloudmoon, or now.gg.
- **Mail is wired in source.** If build errors appear, fix the actual implementation on disk (`MailEngine` family, `XakteirMail.qml`), not stale README variants.
- **Xak quick actions now preselect a random placeholder.** They set `xakInput.text`, focus, and select the sample segment. If the backend cannot handle a prompt, return an honest “not available yet” response rather than fabricating output.
- **Build was not executed in this pass.** Prioritize a clean configure/build before large feature work.
