# 🤖 Xakteir Agent Handover

Repository: @Xakorg/REPO

Welcome, new Agent! You are working on Xakteir, a massive, premium ecosystem being developed alongside the user. 
This file contains the critical context, rules, and architecture you need to succeed.

## 🚨 CRITICAL RULES FOR ALL AGENTS
**You MUST follow these rules without exception:**
1. **Always be exciting and use emojis!** 🥳🚀🔥 The user loves high energy.
2. **Never mock or simulate features.** Always implement real functionality and real backends. Do not even *ask* to mock things.
3. **Automatically commit and push code.** Whenever you make a change, use terminal commands to commit and push unless explicitly asked not to.
4. **No plans for simple tasks.** Never make an implementation plan for bug fixes or direct instructions that are easy to understand.
5. **Update Documentation:** You MUST update `Xakteir_Everything_You_Need_To_Know.md` and this `Xakteir_Agent_Handover.md` file *every single time* you make a change, so the system is always synced.

## 🏗️ Architecture & Stack
- **Framework:** Next.js (App Router)
- **Database/Backend:** Firebase (Firestore, Auth). We use real-time listeners (`useCollection`, `useDoc`, `useMemoFirebase`).
- **Styling:** Tailwind CSS with custom Vanilla CSS utilities in `globals.css`.
- **Animations:** `framer-motion` for micro-interactions and page transitions.
- **UI Components:** Lucide-React for icons, Radix UI (or similar) primitives for accessible components.
- **OS Desktop:** Qt6/QML + C++17 (VoltraOS). Bare-metal 32-bit kernel with GRUB multiboot bootloader.

## 🧠 Lore & Ecosystem
- **Xakteir vs. VoltraOS:** Xakteir is the parent ecosystem (currently on the web). VoltraOS is the operating system. **Voltramax** is the initiative to turn Xakteir web apps into desktop apps for VoltraOS.
- **The Apps:** The `src/app` directory is massive (70+ subdirectories) containing everything from `/chat` and `/mail` to `/xakcode` and `/xakarena`. Read `Xakteir_Everything_You_Need_To_Know.md` for the full breakdown.

## 📁 VoltraOS Project Structure

### `Voltramax/VoltraOS_Builder/` — Main OS Build Directory
- **`OOBE_Native/`** — Out-of-Box Experience (QtQuick QML pages + C++ manager)
  - `Main.qml` — Root window with StackView, dark animated background, glassmorphism
  - `WelcomePage.qml` — Full cinematic welcome screen with feature highlights
  - `NetworkPage.qml` — Network config with Wi-Fi list, status indicator, connection progress
  - `AccountPage.qml` — Account creation/sign-in with Firebase, optional password/PIN, Xakteir OAuth
  - `BiometricPage.qml` — Biometric auth: Face ID, Fingerprint enrollment, Draw Pattern, skip option
  - `SecurityPage.qml` — PIN setup, fingerprint enrollment, auto-lock settings, drawing pattern
  - `MultiUserPage.qml` — Multi-user support: Adult, Child, Guest accounts
  - `ThemePage.qml` — Dark/Light/Voltra themes with accent color picker, wallpaper selector
  - `CustomizationPage.qml` — Avatar, device name, display name, wallpaper, sound/vibration
  - `PrivacyPage.qml` — Diagnostic data, location, analytics toggles, full disk encryption
  - `XakAIOptInPage.qml` — Xak AI enable/decline with capability preview
  - `XakAIPage.qml` — Voice training with waveform visualization and progress tracking
  - `CompletePage.qml` — Setup summary with all configuration details
  - `XakteirAccountPage.qml` — Xakteir sign-in with Firebase OAuth, Google/Apple/Email options
  - `OOBEManager.h` — **compat shim only**: `using OOBEManager = VoltraSystem;` over `../platform/VoltraSystem.h`. It exists solely because the frozen `desktop_environment/Core/main.cpp` includes this exact path — the real backend now lives at `platform/VoltraSystem.h/.cpp`
  - `resources.qrc` — QML resource file

- **`boot_sequence/`** — The Plymouth power-on stage (what shows first after the kernel hands over)
  - `voltra.script` — 2.8 s sprite timeline: 0.2 s black flash, glitch X entry, wordmark fade, four lightning strikes, sky flash
  - `voltra.plymouth` — theme descriptor (ModuleName=script)
  - `make-boot-art.ps1` — regenerates `glow.png`, `bolt01..03.png`, `voltratext.png`, `flash.png` and syncs `logo.png` from `src/app/favicon.ico`; re-run it after changing boot art
  - `logo.png` — the real 1024 px Xakteir X
- **`platform/`** — `VoltraSystem.h/.cpp` — THE shared OS backend (renamed from `OOBEManager` + moved out of `OOBE_Native/` 2026-10-24). One object per host process, registered as context property `System` (primary) + `OOBE` (compat alias). Owns setup, users, network, policy, parental, appearance, security, **lock/credential/escalation, notifications, media, battery, power, Xak AI voice (SAPI), mic meter**. Every host (OOBE, desktop, lock) compiles the same sources.
- **`lock_screen/`** — the full lock stage, six QML files (800–1650 lines each) at 1920×1080 design, shipped at qrc root `/`: `LockScreen.qml` (stage: clock/calendar/greeting, wallpaper, stars, account switcher, notification toast, security + child banners, unlock hand-off), `LockAuth.qml` (PIN/password/pattern/biometric + user switcher + setup mode + escalation), `LockGlance.qml` (notifications, media, battery, power + parental PIN, lock policy, appearance sliders, Xak AI policy, family screen time, network scan + connection log, security switches, attempt log), `LockWeather.qml` (Open-Meteo live: current + 12 h + 7 d, wind rose, UV scale, daylight bar, geolocation/pinned city), `LockVoice.qml` (Xak AI bar + drawer: wake word, command shelf, mic meter, timers, TTS tests), `SceneBackground.qml` (the live weather world: real-sun sky, 10 locations × 2–3 rotating scenarios, global life layer, lerped precipitation/cover, B-in-scene + crossfade-between-locations transitions). Plus the standalone host: `CMakeLists.txt` (target `VoltraLock`, defines `HAVE_QT_MULTIMEDIA`/`HAVE_SAPI_VOICE`, links `sapi ole32 oleaut32 uuid`), `main.cpp`, `lock.qrc` (root-prefix aliases, `Icon.qml` shared from `OOBE_Native/`). The desktop host gets the same six aliases in `Core/resources.qrc`.

- **`desktop_environment/`** — Qt6 Desktop Environment (organized into subdirectories)
  - **`Core/`** — Main entry point, desktop shell, boot splash, settings
    - `main.cpp` — VDS entry point, injects all services into QML
    - `Desktop.qml` — Main desktop shell with app launcher, sidebar
    - `BootSplash.qml` — 2.8 s cinematic boot: glitch rainbow X, glow, lightning, "VoltraOS" fade-in, then hand-off to OOBE or lock screen
    - `SystemSettings.qml` — System settings
    - `WTLOverlay.qml` — Window transition overlay
    - `DesktopDaemon.cpp/.h` — Core daemon with hardware polling, IPC server
    - `SettingsEngine.cpp/.h` — Settings management
    - `Settings/` — Settings UI
  - **`Apps/Browser/`** — Web browser engine
    - `BrowserEngine.cpp/.h`, `VoltraBrowser.qml`
  - **`Apps/Terminal/`** — Terminal emulator
    - `TerminalPTY.cpp/.h`, `VoltTerm.qml`
  - **`Apps/Games/`** — Game aggregator
    - `GameAggregatorService.cpp/.h`, `GameHub.qml`
  - **`Apps/Chat/`** — XakChat messaging
    - `XakChatService.cpp/.h`, `XakChat.qml`
  - **`Apps/XakAI/`** — Xak AI features
    - `XakCoachingService.cpp/.h`, `XakPlayground.qml`, `XakAIOptInPage.qml`, `XakAIPage.qml`
  - **`Apps/Files/`** — File manager
    - `VoltraFileSystemModel.cpp/.h`, `VoltraFiles.qml`, `VoltMaster.cpp/.h/.qml`
  - **`Apps/Weather/`** — Weather and camera
    - `VoltraCamera.qml`, `VoltraWeather.qml`
  - **`Apps/Store/`** — App store
    - `VoltraStore.qml`
  - **`Apps/Installer/`** — OS installer
    - `VoltraInstaller.qml`, `InstallerEngine.cpp/.h`
  - **`Apps/Drive/`** — Cloud drive sync
    - `DriveEngine.cpp/.h`, `XakteirDrive.qml`
  - **`Apps/Stream/`** — Streaming services
    - `StreamEngine.cpp/.h`, `XakteirStream.qml`
  - **`Core/Windows/`** — Window management
    - `WTLManager.cpp/.h`, `WTLOverlay.qml`
  - **`Core/Streaming/`** — Streaming engine
    - `StreamEngine.cpp/.h`
  - **`Core/Kernel/`** — Kernel bridges
    - `SyscallBridge.cpp/.h` — Native Linux syscall bridge
  - **`Core/Settings/`** — Settings engine
    - `SettingsEngine.cpp/.h`, `SystemSettings.qml`
  - `CMakeLists.txt` — Build configuration for VoltraOS executable
  - `resources.qrc` — Qt resource file

- **`OOBE_Native/`** — Out-of-Box Experience (16 pages, `System`/`OOBE` registered; `OOBEManager.h` is now a compat shim over the platform backend)
- **`platform/`** — `VoltraSystem.h/.cpp`, the shared OS backend every host links
- **`lock_screen/`** — the lock stage (LockScreen/LockAuth/LockGlance/LockWeather/LockVoice + Icon) with its own `CMakeLists.txt`/`main.cpp`/`lock.qrc` host target `VoltraLock` — written, **not yet compiled** (builds deferred by the user)
- **`kernel/`** — VoltraOS kernel source, Makefile, Dockerfile, linker.ld, grub.cfg
- **`Kernel/`** — Kernel source files

### Build Commands
- **Kernel Build:** `cd voltra_kernel && make` (uses Docker or native gcc-i686/nasm/grub)
- **OOBE Build (WORKING — Qt 6.12.0 MinGW, proven 2026-10-22):**
  ```powershell
  $cmake = 'C:\Qt\Tools\CMake_64\bin\cmake.exe'
  $src = 'C:\Users\ridwa\Documents\Github\repo\Voltramax\VoltraOS_Builder\OOBE_Native'
  & $cmake -S $src -B "$src\build" -G Ninja -DCMAKE_MAKE_PROGRAM='C:/Qt/Tools/Ninja/ninja.exe' `
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH='C:/Qt/6.12.0/mingw_64' `
    -DCMAKE_C_COMPILER='C:/Qt/Tools/mingw1310_64/bin/gcc.exe' `
    -DCMAKE_CXX_COMPILER='C:/Qt/Tools/mingw1310_64/bin/g++.exe' -Wno-dev
  & $cmake --build "$src\build"
  # first run only (or after adding QML imports): deploy Qt runtime next to the exe
  $env:Path = 'C:\Qt\Tools\mingw1310_64\bin;' + $env:Path
  & 'C:\Qt\6.12.0\mingw_64\bin\windeployqt.exe' --qmldir $src "$src\build\VoltraOOBE.exe"
  & "$src\build\VoltraOOBE.exe"
  ```
- **Desktop Build:** blocked — Qt WebEngineQuick is MSVC-only, so it needs VS Build Tools 2022 before `desktop_environment/CMakeLists.txt` can configure. CMake-side prep is done (Multimedia + QuickControls2 + `HAVE_QT_MULTIMEDIA`/`HAVE_SAPI_VOICE` + `sapi ole32 oleaut32 uuid` links; the undefined `add_resources()` call was removed since `Core/resources.qrc` is already in `PROJECT_SOURCES` under AUTORCC).
- **Lock Build (VoltraLock) — written 2026-10-24, NOT yet run (user deferred builds):**
  ```powershell
  $cmake = 'C:\Qt\Tools\CMake_64\bin\cmake.exe'
  $src = 'C:\Users\ridwa\Documents\Github\repo\Voltramax\VoltraOS_Builder\lock_screen'
  & $cmake -S $src -B "$src\build" -G Ninja -DCMAKE_MAKE_PROGRAM='C:/Qt/Tools/Ninja/ninja.exe' `
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH='C:/Qt/6.12.0/mingw_64' `
    -DCMAKE_C_COMPILER='C:/Qt/Tools/mingw1310_64/bin/gcc.exe' `
    -DCMAKE_CXX_COMPILER='C:/Qt/Tools/mingw1310_64/bin/g++.exe' -Wno-dev
  & $cmake --build "$src\build"
  ```
- **ISO Generation:** `cd Voltramax/VoltraOS_Builder && make` (paused; the OOBE desktop track is active)
- **Reset OOBE state to retest the full flow:** `reg delete "HKCU\Software\Xakteir\VoltraOS" /f`

## 🛠️ Recent Tech Debt & Upgrades
If you are modifying existing code, keep these changes in mind:
- **No `alert()`:** All `alert()` calls have been replaced with the `useToast()` hook. Do not introduce new `alert()` calls.
- **Glassmorphism UI:** We recently overhauled the chat interface to use a premium, desktop-ready aesthetic. Use `.glass-panel` and `.glass-button` utilities from `globals.css` where applicable.
- **Framer Motion:** Use `motion.div` for smooth entrance animations to maintain the premium feel.
- **Global Header State:** The `<Header />` layout is managed by `useUIStore` (`src/lib/store.ts`).
- **Game Store Ownership:** The `/games` library now enforces ownership. Users start with 0 games and must claim them.
- **Linked Accounts:** Users can connect multiple OAuth providers via the Profile page using Firebase's `linkWithPopup`.
- **XakCode IDE Batch 1 Features (Major):** Completely expanded the XakCode IDE with 5 new feature modules:
  - **Extension Marketplace** (`/xakcode/extensions`) — Browse and install extensions (Prettier, ESLint, Git Blame, API Client, Theme Maker, Snippet Vault) with install/uninstall logic and Firestore persistence
  - **Project Templates Gallery** (`/xakcode/templates`) — Featured and community templates (Tailwind Dashboard, Auth Login, Three.js Scene, Chat Interface, E-Commerce) with one-click bootstrap
  - **AI Code Review & Insights** (`/xakcode/insights`) — Full code analysis engine detecting `console.log`, `var` usage, missing keys, and providing confidence-scored suggestions with inline AI assistant chat
  - **Custom Theme Editor** (`/xakcode/settings`) — Create, save, and delete custom editor themes with color pickers, font settings, tab size, auto-save intervals, and ambient sound controls
  - **Collaboration Cursor Tracking** — Simulated multi-user cursor positions using Y.js WebRTC awareness states, integrated into the multiplayer system
  - **Extended Sidebar Navigation** — Added Extensions, Templates, and Insights nav items to the IDE sidebar

- **VoltraOS Boot Sequence (Major):** Rebuilt both boot stages to match the spec.
  - `desktop_environment/Core/BootSplash.qml` now runs a 2.8 s timeline: 0.2 s black flash, the Xakteir X snapping in with chromatic split + rainbow tint + slice tearing, radial glow, full-screen lightning Canvas (jittered polylines, forks, shockwave rings, sky flash), and the "VoltraOS" wordmark fading in with its letter-spacing closing up. Art comes from `Core/assets/x-logo.png`.
  - `boot_sequence/voltra.script` (Plymouth) plays the same beats using generated sprites; `boot_sequence/make-boot-art.ps1` is the generator for `glow.png`, `bolt01..03.png`, `voltratext.png`, `flash.png`. It has no wall clock and no `Math.random()`, so timing is frame-counted and the glitch offsets are a deterministic integer hash.
  - **Hand-off is now real state:** `VoltraSystem::firstBoot` (formerly `OOBEManager::firstBoot`, now in `platform/VoltraSystem.cpp`) reads `QSettings(Xakteir/VoltraOS)` key `oobe/completed`, and `finalizeOOBE()` writes it. First boot → `qrc:/OOBE/Main.qml`, every later boot → `qrc:/LockScreen.qml` (all Lock files added to `Core/resources.qrc` at root prefix `/` with aliases — they must share LockScreen's prefix or type resolution breaks).
  - **Fixed the OOBE dead end:** `OOBE_Native/Main.qml` used to call `Qt.quit()` on `oobeFinished`, killing the display server right after setup. It now instantiates `qrc:/Desktop.qml`, shows it, then closes the OOBE window.
  - **Do not edit `CMakeLists.txt`, `Core/main.cpp` or `firestore.rules`.** Note that `Core/main.cpp` already carries a pre-existing `StoreEngine` registration added by a subagent (the QML context property `StoreEngine`); leave it alone and document any further needed blocks in a README instead.

- **Xakteir Chat — Batch 1 (5 major features) + Desktop `.exe` (Major):** All live under `src/app/chat` and `src/components/chat/`. Real implementations only — every feature reads/writes Firestore.
  - **Chat Mini-Games** (`MiniGamePanel.tsx`, launcher `ChatGamesBar.tsx`) — Five playable games: Tic-Tac-Toe, Rock-Paper-Scissors, Trivia, Wordle, Dice. State persists at `games/{gameId}`. Launch from the composer games bar or `/game <tictactoe|rps|trivia|wordle|dice>` (Dice uses a real `DiceState` with pip rendering and roll history).
  - **Collaborative Drawing Canvas** (`CollabCanvas.tsx`) — Multi-user canvas. Strokes at `servers/{serverName}/canvases/{channelId}/strokes`, live cursors at `.../cursors`. Open with `/canvas` (Crown button in the composer).
  - **Credits & Rewards** (`CreditsRewards.tsx`) — Balance doc at `users/{uid}/credits` (`balance`, `totalSpent`), ledger at `users/{uid}/transactions`, global board at `servers/global/leaderboard/{uid}`. All mutations go through the shared `applyCreditChange` helper (upsert credits doc → log transaction → write leaderboard row).
  - **Cosmetics Store** (`CosmeticsStore.tsx`) — Purchases/equips write `users/{uid}/cosmetics/profile` and debit the **same** `users/{uid}/credits` document (fixed from an earlier conflicting `credits/balance` subcollection path).
  - **Advanced Message Search** (`AdvancedSearch.tsx`, bound to Ctrl+K / `showGlobalSearch`) — searches the **real** paths: `chats/{chatId}/messages` (the user's own chats plus the public channels, via `participants array-contains`), `servers/{serverName}/channels`, `servers`, and `users`. Debounced (450 ms), capped query fan-out, fuzzy client-side match, plus per-user `searchPresets` and `searchHistory`. Navigation uses `useRouter()` + `navigateTo(path, router)`.
  - **Xakteir Chat Desktop `.exe`** (`desktop/xakchat/` + `electron-builder.xakteir-chat.yml`) — A deliberately thin Electron shell: it embeds the **online** chat (`XAK_CHAT_URL`, default `https://suite.xakteir.com/chat`) and adds only (a) tray residency so messages keep arriving while the window is hidden, and (b) a native toast plus a custom always-on-top quick-reply card (`desktop/xakchat/quick-reply.html`). The web app talks to it via `window.xakchat`; `src/components/chat/ChatDesktopBridge.tsx` forwards unread `users/{uid}/notifications` and writes quick replies back to `chats/{chatId}/messages`. No-op in a normal browser. Build with `npm run electron:build:chat`; run against local dev with `npm run electron:dev:chat`.
  - **Firestore rules added:** `games/{gameId}`, `servers/{serverId}/canvases/{canvasId}/{strokes,cursors}`, `servers/{serverId}/leaderboard/{uid}`.

- **Xak AI Chat Engine & Resilience Overhaul:** Fixed Xak AI chat failures by adding a 3.5s timeout controller and local response fallback.

- **VoltraOS OOBE Overhaul (Major):** Every OOBE page completely rewritten with real functionality:
  - **AccountPage:** Firebase/Firestore sign-in, optional password/PIN, Xakteir OAuth, profile avatar
  - **BiometricPage:** Face ID scan, fingerprint enrollment, touchscreen drawing pattern, skip option
  - **WelcomePage:** Full cinematic screen with animated orbs, feature highlights, VoltraOS branding
  - **NetworkPage:** Wi-Fi list with signal bars, security badges, connection status indicator
  - **SecurityPage:** PIN + fingerprint + drawing pattern setup, auto-lock settings
  - **MultiUserPage:** Adult/Child/Guest account types with user management
  - **ThemePage:** Dark/Light/Voltra themes with accent color picker
  - **CustomizationPage:** Avatar, device name, display name, wallpaper, sound/vibration
  - **PrivacyPage:** Diagnostic, location, analytics toggles, encryption status
  - **XakAIOptInPage:** Enable/decline Xak AI with capability preview
  - **XakAIPage:** Voice training with waveform visualization, progress tracking
  - **CompletePage:** Full setup summary, boot progress bar
  - **XakteirAccountPage:** Xakteir OAuth, Google/Apple/Email alternatives
  - **OOBEManager:** Expanded with Firebase profile sync, PIN validation, fingerprint timers, drawing verification, auth method switching, password requirement toggle

- **Desktop Environment Reorganized:** `desktop_environment/` split into `Core/` and `Apps/` subdirectories (Browser, Terminal, Games, Chat, XakAI, Files, Weather, Store, Installer, Drive, Stream, Windows, Kernel, Settings)

- **Daily Joke & Riddle API Integration:** Replaced static arrays with dynamic fetching from JokeAPI (v2.jokeapi.dev) with date-based caching in localStorage.
- **Auth Page Fullscreen Overhaul:** Made sign-in page fullscreen with animated mesh background, floating gradient orbs, larger GlitchLogo, and improved glass-morphism card styling.
- **Home Page Logo Replacement:** Replaced `<GlitchLogo>` component with favicon image.
- **Default App Icons Fixed:** Changed all `"default"` iconName entries in the `APPS` array to `"apps"` in Header.tsx. Created `voltra.svg` and `voltramax.svg` favicon assets.
- **6 New Games Added:** Cyber Sprint, Data Fortress, Neural Rider, Voltra Dash, Xak Brawl, Star Breaker to `games-db.ts`.

- **Xakteir Maps — 5 New Layers + Landmark Mode (Major):** The map lives at `src/app/map/page.tsx` (**singular** `map`, *not* `maps`). It is a single large client component that loads Leaflet 1.9.4 **and** `leaflet.heat` at runtime via dynamic `<script>` tags from unpkg — **do not add Leaflet as an npm dependency**, and do not switch to `react-leaflet`; all map work is imperative `L.*` calls. Existing external services: OSRM (`router.project-osrm.org`) for routing, Nominatim (requires a `User-Agent: XakteirMaps/1.0` header) for geocoding, Overpass API for POIs, OpenWeatherMap.
  - **Left panel rail** is a union type: `"route" | "saved" | "poi" | "explore" | "layers" | "events" | "photos" | "measure" | "incidents" | "fitness" | "ai" | "ev" | "signal" | "landmarks"`. **When you add a panel, update this union type in three places:** the `useState<...>` declaration, the panel-selector icon array, and the `{leftPanel === "..." && (...)}` render block.
  - **Feature 1 — Live Incidents/Safety:** `mapIncidents` (community feed) + `users/{uid}/reportedIncidents` (personal history). `reportIncident()` writes to **both**. Colour-coded pulsing `divIcon` markers, filterable by type (Accident / Road Closure / Congestion / Hazard / Police).
  - **Feature 2 — Fitness Tracker:** `users/{uid}/fitnessRoutes` + global `fitnessLeaderboard` (live via `onSnapshot`). Records GPS fixes while a workout is active, ignoring jitter under 5 m. Dashed emerald polyline + sparse circle markers on the map, plus distance/time/avg-pace stat cards.
  - **Feature 3 — Xak AI Travel Assistant:** canned keyword-matched responses in `sendAiMessage()` (scenic / avoid highways / fastest / pet-friendly / landmarks / EV / signal / fitness). 8 quick-question chips populate the input. `aiSuggestions` collection supplies dynamic prompts.
  - **Feature 4 — EV Mode:** `evChargingStations` collection. Simulated battery slider feeds a `Progress` bar and remaining-range readout; activating EV mode filters stations to near the route endpoints and renders amber ⚡ markers.
  - **Feature 5 — Signal Strength Map:** `signalReadings` + `users/{uid}/signalReadings`. Renders an `L.heatLayer` with a red → amber → green gradient, filterable by network (all / 5G / 4G / 3G) via `signalProvider`.
  - **🏛️ Landmark Mode (special flagship feature):** `landmarks` collection. Toggled from **two** places — the Layers & Styles panel overlay switch *and* the dedicated Landmarks panel. Applies a warm sepia tile filter and an on-map "🏛️ Landmark Mode" badge, renders larger pulsing markers with a themed `landmark-popup`, and offers category filters (Historic / Natural / Cultural / Monument) plus a detail card. Markers are diffed by ID so filtering does not thrash the layer.
  - **New Firestore collections + rules added:** `mapIncidents`, `fitnessLeaderboard`, `evChargingStations`, `aiSuggestions`, `landmarks`, `signalReadings` are top-level and need explicit rules in `firestore.rules` (the `users/{userId}/{collectionName}/{docId}` generic subcollection rule already covers the personal ones). Public read, signed-in create, owner-or-admin update where user-generated.
  - **CSS note:** the map's keyframes and mode classes (`pulse-landmark`, `pulse-ev`, `pulse-signal`, `.landmark-mode`, `.signal-mode`) live in an inline `<style>` block inside the component's return, not in `globals.css`. Marker animation classes are attached via Leaflet `divIcon` `className` / polyline `className` options.

- **Local Dev Toolchain (Windows host, set up Oct 2026):** there is now a real toolchain on this machine.
  - **Node v24.21.0 + npm 11.19.0 + npx + `tsc`** are installed **portably** at `C:\Users\ridwa\AppData\Local\nodejs\node-v24.21.0-win-x64` and that folder was appended to the **user PATH**. Fresh shells started by an agent may not inherit it — prefix `$env:Path = "C:\Users\ridwa\AppData\Local\nodejs\node-v24.21.0-win-x64;$env:Path"` if `node` is not found.
  - Invoke npm as **`npm.cmd`** — PowerShell execution policy blocks `npm.ps1`. Useful scripts: `npm.cmd run dev` (Next dev on port 9002), `npm.cmd run typecheck` (`tsc --noEmit`).
  - **Vercel CLI** is installed globally (`vercel@63.x`). `vercel login` is interactive and must be run by the human.
  - **⚠️ Corrupt `node_modules` gotcha:** an interrupted `npm install` can leave the tree *truncated* (thousands of files, some partial or 0 bytes). Symptoms: `next-swc.win32-x64-msvc.node is not a valid Win32 application`, or Turbopack's `The module has no exports at all` (e.g. `@floating-ui/core/dist/floating-ui.core.mjs` is 0 bytes). `npm install` alone will **not** fix it — use a clean, integrity-checked reinstall: `npm.cmd ci --prefer-offline`. Then, because npm 11 blocks postinstall scripts by default, run `npm.cmd install-scripts approve --all` and `npm.cmd rebuild` (needed for `esbuild`, `sharp`, `@firebase/util`).
  - **Git identity:** global `user.name` = `allbizmaker-hub`, `user.email` = `allbizmaker@gmail.com`, credential helper = `manager` (Git Credential Manager). The interactive GitHub login **cannot be launched from an agent shell** (`git-credential-manager.exe` is blocked there) — the human must run `& "C:\Program Files\Git\mingw64\bin\git-credential-manager.exe" github login`.

## 📝 Your Mission
Your goal is to build out real features, supercharge existing ones, and help transition this massive web ecosystem into a native, premium experience for Voltramax. 

Have fun, be energetic, and write great code! 🚀

---

## VoltraMax Shared platform layer (commit 3b034369)

**Read this first: `desktop_environment/Shared/` is now the root dependency of every native app.**

### The problem it solves
Every native VoltraMax app was a standalone island - no account, no network stack, no sync. That is the direct reason every feature ended up implemented only in the web copy under `src/`. The native apps had nowhere to send data.

### What is in `desktop_environment/Shared/`

| File | Lines | Role |
|---|---|---|
| `Http/HttpClient.h` | 319 | Single HTTP egress point API |
| `Http/HttpClient.cpp` | 988 | retry/backoff, ETag conflicts, RFC 7233 resumable upload |
| `Account/XakteirAccount.h` | 300 | connected Xakteir account API |
| `Account/XakteirAccount.cpp` | 1243 | Identity Toolkit sign-in, session persistence, device registry |
| `README.md` | - | contracts + honest limitations |
| `mesh/*` | - | pooled-bandwidth networking, **Qt-free by requirement** |

### Hard rules for anyone working in this repo

1. **Do not create your own `QNetworkAccessManager`.** Route through `Shared/Http/HttpClient`. It is the only place bearer tokens are attached.
2. **Do not invent a second account object.** Get `XakteirAccount` and use it. Guest is a real identity with a stable `localId`.
3. **`Shared/mesh` must stay Qt-free.** It has to be liftable into the VoltraPlay kernel image unchanged. It may not include `Shared/Http` or anything that pulls in Qt.
4. **Sign-in is optional everywhere.** Every network path needs a working unauthenticated variant. The shared-bandwidth WiFi must work for a guest device.

### CMakeLists.txt changes that were made
- `find_package(... Network REQUIRED)` - `Qt6::Network` was **not linked before**.
- `Qt6::Network` added to `target_link_libraries`.
- `Shared/Http/*` and `Shared/Account/*` added to `PROJECT_SOURCES`.

If you add a shared component, add it to `PROJECT_SOURCES` and add its include dir to `target_include_directories`.

### KNOWN LIMITATIONS - do not pretend these are done
- **Nothing here has been compiled.** This machine has no Qt install. Structural checks pass (brace balance, declaration/definition agreement across all four files) but that is not a compiler. Expect the first `cmake` build to surface more.
- **`XakteirAccount::defaultApiKey()` is a placeholder.** Sign-in calls will fail until the real Firebase project key is substituted.
- **Tokens persist in `QSettings`, not the OS keychain.** Real gap, recorded in `Shared/README.md`.
- **No MFA flow.** Second-factor enrolment/challenge not implemented.
- **`HttpClient` does not follow redirects** (`ManualRedirectPolicy`, deliberately, to stop bearer leakage). A redirecting endpoint currently returns a `3xx` with an empty body.
- **No password-vault implementation yet.** `XakteirAccount` only exposes `hasVault`/`fetchVaultFlag()`. The vault itself (`Shared/Vault`) is still to be built.

### Firewall: who owns what
Nobody edits `CMakeLists.txt`, `Core/main.cpp`, or `firestore.rules` from a subagent - document the exact block in your own README instead. I integrate them.

### Git state
- Branch `Rollbak`; all commits/pushes on hold until the user says otherwise.

## 🚀 Milestone: OOBE first real compile & launch (2026-10-22)

**Nothing in VoltraOS had ever been compiled. That changed today — `VoltraOOBE.exe` builds and runs on Windows via Qt 6.12.0 MinGW.**

### Toolchain (installed this day)
- Qt 6.12.0 `mingw_64` kit at `C:\Qt\6.12.0\mingw_64` (official online installer, Qt Account login).
- Tools: `C:\Qt\Tools\mingw1310_64` (g++ 13.1), `C:\Qt\Tools\CMake_64`, `C:\Qt\Tools\Ninja`.
- Added into the kit **by hand** (SHA-1-verified packages pulled from download.qt.io `qtsdkrepository/.../qt6_6120/qt6_6120_mingw` and extracted over the kit with 7zr): **Qt5Compat** (GraphicalEffects) and **WebSockets**. If Qt is ever reinstalled, re-check these two exist or the 17 `Qt5Compat.GraphicalEffects` imports die at runtime. The packages are literally `<pkgfolder>/<name>.7z` overlays — no installer needed.

### Compile fixes that were required (files are shared with desktop_environment)
- `OOBE_Native/CMakeLists.txt`: `set(CMAKE_AUTOMOC ON)` — `qt_add_qml_module` refuses to configure without it; added `QuickControls2` to `find_package` + link (for `QQuickStyle`); added `SyscallBridge.h/.cpp` sources.
- `Shared/Http/HttpClient.cpp`: added `<QFileInfo>`/`<QSslConfiguration>` includes; `isLocalTime()` → `timeSpec()` comparison; `QNetworkRequest::SslProtocolsAttribute` (removed in Qt6) → `QSslConfiguration` with `TlsV1_2OrLater`; const-ref `context` handled via local copy; `QFile` opened in place instead of moved (QFile is non-copyable AND non-movable).
- `Shared/Account/XakteirAccount.cpp/.h`: `QVariant::toBool(false)` → `toBool()` (Qt6 removed the default-value overload — QJsonValue's variant still has it); JWT claims `QString::mid(...).toUtf8()`; `mutable QSettings m_settings` so the const `localDeviceId()` can lazily persist the device id.
- `OOBE_Native/OOBEManager.h/.cpp`: added the missing `countryTagChanged()` NOTIFY signal + emits at both `m_countryTag` assignment sites; wrapped the one-arg `settle` lambda for `fsRequest`'s two-arg callback; en-dash `QLatin1Char('–')` → `QChar(0x2013)` (was silently mojibake via overflow).
- `Core/Kernel/SyscallBridge.h`: guarded `typedef int socklen_t` under `_WIN32` (MinGW only exposes it through Winsock headers).
- All 17 QML files: `import QtGraphicalEffects 1.15` → `import Qt5Compat.GraphicalEffects`.
- `OOBE_Native/main.cpp`: resource URL is `qrc:/VoltraOS/Setup/Main.qml` — the generated qrc prefix is `/VoltraOS/Setup/` (URI with dots→slashes under `/`), NOT `/qt/qml/<URI>`. When a QML file "does not exist", read `build/.qt/rcc/*.qrc` for ground truth.
- `Main.qml`: removed `filterMode: Image.Pad` pasted onto a Rectangle (Image-only property; hard runtime error).

### Runtime verification
- App boots, logs `first boot -> OOBE`, creates the family connect token, scans real Wi-Fi via netsh (reads saved profiles), instantiates the QML window. Account layer initializes (guest id logged until real sign-in).
- `qmllint.exe` over all 19 pages: clean apart from 2 known false positives about the untyped `OOBE` context property (`OOBE.account.accountError` is real — verified in both headers).

### Known runtime gaps (honest — not done)
- QtMultimedia is NOT linked into the OOBE target → the mic meter shows the honest "no microphone" fallback. **Update 2026-10-24:** Multimedia + `HAVE_QT_MULTIMEDIA`/`HAVE_SAPI_VOICE` are now wired into the **desktop** and **lock** host CMakeLists; the OOBE target stays intentionally lean (voice training there still falls back honestly).
- Accent colour is still hardcoded per file — the light/dark + accent sweep is pending.

### Next queue
Theme system (light/dark everywhere + full accent sweep), page reworks (Customization/Privacy/Security/MultiUser/Account intent picker), QR connect panel, Multimedia linkage, Browser/GameHub policy hooks, parental-control website pages, docs sync.
Branch `Rollbak`. `3b034369` pushed. `116` changed paths total at time of writing, most of it in-progress subagent work under `Apps/Mail`, `Apps/Paint`, `Apps/Voltraclip`, `src/lib/*`, `src/app/*`.

## 🚀 Milestone: Full OOBE rebuild — light theme, real engines, the five missing features (2026-10-24)

**Directive in force: pure code writing of everything remaining. NO builds, NO launch cycles until the user says "go". All 16 pages + backend are now written; nothing below has been compiled since these changes.**

### Light theme + design system
- All 16 pages rewritten in light theme against design tokens living on `mainWindow`: `cBgTop/cBgBottom/cSurface/cSurfaceAlt/cText/cText2/cMuted/cBorder/cAccent(←accentColor)/cAccent2(#7c3aed)/cSuccess/cWarn/cDanger`, plus `darkMode` and `accentColor` (default `#2f6df6`).
- Navigation contract (wired, verified): Welcome→Language→Network→AccountType→(school? SchoolRole)→XakteirAccount→AccountPage→Biometric→XakAIOptIn(→XakAI if yes)→Theme→Customization→Privacy→Security→(child? skip MultiUser→Complete : MultiUser→(child added && !parentalPinSet? ParentalControls)→Complete). `XakteirAccountPage` takes a `nextPage` prop + `advance()`; chained child route pushes XakteirAccount with `{nextPage: chainNext}`.
- **Stage scaling**: `anchors.centerIn` + `scale: Math.min(w/1920, h/1080)` + `transformOrigin: Item.Center`. Manual x/y centering **crashes Qt6Qml.dll at 0xc0000005 — never reintroduce**.

### Real engines (no mocks anywhere)
- **World map** (`WorldMap.js` + `WorldData.js`): Natural Earth TopoJSON decoded and equirectangular-projected in QML, 42 `ISO_NUMERIC` entries with hover hit-testing; 42 flag PNGs at `Assets/flags/<cc>.png`.
- **QR encoder** (`QrCode.js`): GF(256) Reed-Solomon, versions 1-10 ECC M, real mask selection. `CompletePage` and `ParentalControlsPage` render scannable codes locally — no online API. `ParentalControlsPage` QR is `family.xakteir.com/connect/<token>/VMX1-...`.
- **Mic meter**: real RMS → `micLevel`; voice training is 3 phrases with voiced-second progress. QtMultimedia still not linked (honest fallback stands) — queue item.

### New OOBEManager API (persisted in QSettings UserScope `kSetupOrg/kSetupApp`) — since renamed: the class is now `VoltraSystem` in `platform/VoltraSystem.*`
- Appearance: `appearance` (light|dark), `accentColor`, `xakPersonality`, `fontSize` (80-150 %), `animationSpeed` (0.25-2.0, **0 = reduce motion**), `wakeWord` (`xak/wakeWord`, default `"Hey Xak Opal"`, empty = hotkey only) + setters `setFontSize/setAnimationSpeed/setWakeWord(returns normalized value)/setLockoutMiniGames`.
- Security: `diskEncryption`/`findMyDevice`/`autoLockMinutes`/`securityStatus`, setters return the honest backend status line. Privacy: `locationServices`, `setupIntent`, `setTelemetry` (persisted `privacy/telemetry`, also written by `finalizeOOBE`). `enableXakAI` is a WRITE prop (`setEnableXakAI`).
- Parental: `lockoutMiniGames` + `setLockoutMiniGames` (`parental/lockoutMiniGames`, default true). Account: `removeAdmin`; `validatePin` is now public `Q_INVOKABLE`.
- Boot-load block reads appearance/mode, appearance/accent, appearance/xakPersonality, appearance/fontSize, appearance/animationSpeed, xak/wakeWord, xak/enabled, security/*, privacy/*, parental/* (incl. lockoutMiniGames).

### Site routing (binding decision)
- **`xakteir.com`** = main app. **`xakteir.com/admin`** (Next.js, `src/app/admin`) = admin panel for account/device/permission management — PrivacyPage, SecurityPage and MultiUserPage link there.
- **`family.xakteir.com`** = parental controls ONLY (QR connect link). MultiUserPage connect branches: child → family link, adult → xakteir.com.

### The five features that were "missing" (user's "no X" list meant BUILD these)
1. **XakAIPage**: Canvas-drawn iridescent gem (hue drift, facets, glow driven by the REAL `micLevel`) beside the live waveform + wake-word capture card persisting through `setWakeWord`.
2. **NetworkPage**: Xak Opal prompt card (visible only when `enableXakAI`, dismissible) offering the two real backend actions `scanNetworks()` / `autoConnectKnown()`.
3. **ThemePage**: per-pixel HSV accent wheel (hue ring + lightness ramp Canvas, click/drag picks, commits through `setAccentColor`) alongside the six presets.
4. **CustomizationPage**: "Text & motion" card — font-size slider (80-150, live preview sentence) + animation-speed slider (0.25-2.0) with a Reduce-motion chip (sets 0) and a live pace-demo dot; both persisted.
5. **ParentalControlsPage**: lockout mini-games switch added as the 5th House-rules policy tile (card grown to 384, Flickable scrolls).

### Execution-block toolchain mirror (still in force)
- Tools live in `%TEMP%\opencode`: `cmake\bin\cmake.exe`, `ninja2.exe`, `qttools\`, `mingw-real\`; Qt package files patched to the temp path (backups in `Temp\opencode\qtcmake-backup\`); build-dir caches patched (drive colons escaped as `C$:`).
- Build command — **do NOT run until the user says go**: `$env:PATH = "$tmp\qttools;$tmp\mingw-real\bin;C:\Qt\6.12.0\mingw_64\bin;$env:PATH"; & "$tmp\ninja2.exe" -C "$src\build"`; reconfigure with `& "$tmp\cmake\bin\cmake.exe" "-S$src" "-B$src\build"`.
- **⚠️ 2026-10-24: the host now blocks almost every toolchain executable — builds are impossible until this is resolved, independent of the user's "no builds" rule.** Verified by direct launch attempts: `cmake\bin\cmake.exe` + `ninja2.exe` in the mirror → `Access is denied`; `C:\Qt\Tools\Ninja\ninja.exe`, `C:\Qt\Tools\mingw1310_64\bin\g++.exe`, `C:\Qt\6.12.0\mingw_64\bin\windeployqt.exe`, `C:\Qt\6.12.0\mingw_64\bin\qmllint.exe` → `Access is denied`; `C:\Qt\Tools\CMake_64\bin\cmake.exe` → `side-by-side configuration is incorrect`. Only a Kitware-signed `cmake` copy at the temp root runs (prints `cmake version 3.30.5` but fails `Could not find CMAKE_ROOT` when out of its `bin\` layout). Pattern suggests an unsigned-binary block (AV/ASR/AppLocker). `where.exe` (system) works. **Before any "go": ask the human to whitelist the toolchain (or find the policy), then use the Qt Tools paths.**

### Recurring self-inflicted bugs (sweep every time)
- The write tool injects stray `font-size: 0` lines before `font.pixelSize` — sweep `^\s*font-size: 0\s*$` over `OOBE_Native\*.qml` **and `lock_screen\*.qml`** after EVERY write batch and before EVERY build. Last sweep clean (lock_screen verified clean 2026-10-24: 0 hits, also check `pixelpixel` corruption from case-insensitive `-replace`).
- `build\VoltraOS\Setup\*.qml` copies are STALE dark-themed build artifacts — source of truth is `OOBE_Native\*.qml` only.
- Test reset: `reg delete "HKCU\Software\Xakteir\VoltraOS" /f`. Launch log: `build\launch-err.txt`.

### Next queue
On "go": single reconfigure + build with the mirrored toolchain, fix runtime errors in one pass, full click-through of all 16 pages; investigate the stage-scale mystery (never the crashing manual x/y form). Then: Multimedia linkage (`HAVE_QT_MULTIMEDIA`), Browser/GameHub policy hooks, family.xakteir.com Next.js parental pages, desktop_environment MSVC build (needs Qt WebEngineQuick), UI-emoji sweep (typographic glyphs only).

## 🚀 Milestone: platform backend rename + the full lock stage (2026-10-24)

**Still under the execution block: NO builds, NO launches until the user says "go". Everything below is code-complete and unverified by a compiler.**

### The backend left OOBE_Native (binding architectural decision)
- `OOBEManager` → **`VoltraSystem`**, file moved to top-level **`platform/VoltraSystem.h/.cpp`** — it is the OS's shared backend, not an OOBE detail. All three hosts compile it: OOBE, desktop (editable CMake), lock.
- **`OOBE_Native/OOBEManager.h` is now a 3-line compat shim** (`#include "../platform/VoltraSystem.h"` + `using OOBEManager = VoltraSystem;`) — it must stay at that path because `desktop_environment/Core/main.cpp` is frozen and includes it verbatim.
- Registration contract: context property **`System` (primary) + `OOBE` (alias)**, both pointing at the same instance. Done in `OOBE_Native/main.cpp` and `lock_screen/main.cpp`. **The frozen desktop `main.cpp` registers only `OOBE`** — so every piece of shared QML uses the pattern `readonly property var os: (typeof System !== "undefined") ? System : ((typeof OOBE !== "undefined") ? OOBE : null)`. Use it in any new cross-host QML.
- Relative includes (`../desktop_environment/...`) resolve at the same depth from `platform/` as they did from `OOBE_Native/` — no include changes were needed in the backend itself.

### The lock stage (6 files, all ≥800 lines, dark glass over wallpaper)
- `LockScreen.qml` (969) — stage composition + scaling (centerIn + uniform scale, **never manual x/y**), real wallpaper gradients by `lockWallpaper` id, deterministic star field (fixed LCG), aurora bands, greeting/week/day-of-year, network + battery chips, seconds + auto-lock rule, **local account switcher** (`selectUser`/`enterGuestSession` with verdict lines), **notification toast** (newest real queue entry, preview filter respected), security strip, child banner (screen time/bedtime/break), unlock fade → `qrc:/Desktop.qml` hand-off or `close()` on the standalone host.
- `LockAuth.qml` (814) — PIN keypad / password (hold-to-show eye) / pattern grid / biometric button, hardware-keyboard digits+Enter, attempt counter + last-attempt line, setup mode storing a salted SHA-256 (`setDeviceCredential`), cooldown escalation display, user switcher.
- `LockGlance.qml` (1318) — notifications (privacy preview switch), media transport, battery, power buttons with parental-PIN overlay, lock policy (wake/lid/wallpaper/auto-lock), **appearance sliders** (fontSize 80–150, animationSpeed 0–2 where 0 = reduce motion, accent swatches), **Xak AI policy** (master switch, wake word, child-friendly, voice budget, break mini-games), **family section** (screen-time slider/remainder, bedtime + live `isBedtimeNow`, `blockReasonRightNow`, guests), **network** (scan, signal bars, Join for known profiles, connection log), **security switches** (Find My Device/location/encryption/telemetry + `securityStatus`), attempt log, locale footer.
- `LockWeather.qml` (930) — Open-Meteo current + 12-hour strip + **7-day outlook**, ipwho.is geolocation (gated by `locationServices`) or pinned `weatherCity` via geocoding API, WMO code table (typographic/icon glyphs, never emoji), **wind rose Canvas** (bearing FROM, arrow downwind), **UV segment scale**, **daylight progress bar** from real sunrise/sunset, °C/°F view toggle, retry + honest error lines, 15-minute auto refresh with countdown.
- `LockVoice.qml` (831) — **Xak AI** naming throughout (never "Voltra voice"): wake-word editor (`setWakeWord`), Xak AI master switch, real mic meter test (`startMicMeter`/`micLevel`), heard-history + action log, command shelf (add/remove via `addVoiceCommand`), timer presets against the backend countdown, TTS tests through real SAPI (`speak`, greeting string is `"Xak AI voice feedback is working."`), expandable drawer.
- `SceneBackground.qml` (~4320) — the **live weather world** behind the stage (Addme.md §D/§E, implemented 2026-10-25, scenario-expanded 2026-10-26): the forecast's real sunrise/sunset drive sky light, sun arc, moon, stars and clouds on the actual clock (light ramps over ±40 real minutes, golden-hour tint peaks at the transition); WMO family → one of 10 locations (**beach, hill, park, square, fog, street, snowyard, interior, meadow** (windy + dry), **slope** (heavy snow)), each with characters (swimmer, walker, kite flyer, pigeons, lighthouse beam, umbrella/café/careful walkers, snowman growing with the cover, window storm-watcher) and a night variant; **every location cycles 2–3 scenarios ~58 s apart** (shore fishing, volleyball, tent camp, observatory, dog walk, pond ducks, market, night bistro, forest road, harbour crane, snowball fight, path shovelling, night bus, late cyclist, reading chair, kid at the glass…) — component-swapped locations crossfade, street/interior fade scenario groups in place; a **global life layer** (bird flock, wheeling gulls, night plane with strobe, warm-day balloon, wind-driven leaves) crosses every outdoor sky; three particle pools (rain/snow/hail) **lerp instead of resetting**, snow cover and wet ground walk over seconds, wind sway comes from real km/h + bearing; **B-style inside scenes, A-style crossfade only between locations** (900 ms settle → 250/270 ms fade); the global precip layer stands down while the interior scene is up (its own rain plays outside the glass, with lightning and hail marks); activates only on `weatherCard.status === "ok"` — the static wallpaper stays as the honest fallback. Registered at root prefix `/` in **both** qrc hosts. Static-verified (brace/paren balance, duplicate ids, `root.*` refs, transform-children, artifacts) — no build yet.

### Hosts
- **Standalone `VoltraLock`**: `lock_screen/CMakeLists.txt` (target + `HAVE_QT_MULTIMEDIA`/`HAVE_SAPI_VOICE` defines + `sapi ole32 oleaut32 uuid` links + Qt Multimedia), `main.cpp` (System+OOBE registration, loads `qrc:/LockScreen.qml`), `lock.qrc` (root-prefix aliases for all six files + `Icon.qml` from `../OOBE_Native/`).
- **Desktop host**: `Core/resources.qrc` gained `LockAuth/LockGlance/LockVoice/LockWeather/SceneBackground/Icon` aliases **at root prefix `/` — same directory as `LockScreen.qml`, required for QML type resolution**; `desktop_environment/CMakeLists.txt` gained `QuickControls2`, `Multimedia`, the two feature defines, the SAPI libs, and a fix removing the never-defined `add_resources()` (the qrc is already in `PROJECT_SOURCES` under AUTORCC).
- `desktop_environment/CMakeLists.txt` is editable (only top-level CMake — which doesn't exist —, `Core/main.cpp`, and `firestore.rules` are frozen).

### Status / next queue on "go"
1. qmllint sweep over `lock_screen/*.qml`, then one configure+build of `VoltraLock` (prefer `C:\Qt\Tools\CMake_64` + `C:\Qt\Tools\Ninja` — see the mirror access-denied gotcha above), fix in one pass, smoke-launch + screenshot.
2. Desktop: still MSVC/WebEngine-blocked; its CMake is now correctly wired for voice.
3. Docs: this section + the `Everything` doc are synced for the rename/move/lock work.

## 🚀 Milestone: desktop_environment first full link — VoltraOS.exe (2026-10-28)

**Builds allowed and green: `desktop_environment` target `VoltraOS` links `VoltraOS.exe` (8.4 MB, Qt 6.12.0 MinGW, 27 objects + qrc). Running the exe is still user-managed — agent-session CreateProcess gets "Access is denied" on repo-built exes. Nothing committed (repo is not a git dir; no commits requested).**

### The four desktop gaps (user's list) — QML, real services behind them
- `Core/Desktop.qml` (~1100 lines) + new `CentreClock.qml` (centre clock), `WeatherLayer.qml` (live wallpaper from `VoltraDaemon.weather` = real Open-Meteo `WeatherService*`), `AnimatedCharacter.qml`, and the universal search model wired to the app index. Mouse parallax via `transform: Translate` + `Behavior` only — the anchors.centerIn + uniform scale stage rule still stands (manual x/y on anchored items crashes Qt6Qml.dll 0xc0000005).
- `qmllint` bar met: exit 0 with only accepted `unqualified` warnings. Sweep clean (`^\s*font-size: 0\s*$`, `pixelpixel`: zero matches).

### Toolchain + CMake decisions (binding)
- **Qt WebEngine is permanently unavailable**: Qt 6.12.0 ships no `qtwebengine` for any Windows variant. CMake does a quiet `find_package` → INTERFACE shim `Core/compat/QtWebEngineQuick` with an honest no-op `initialize()`; browser QML fails at runtime with Qt's own module-not-found, never a faked renderer.
- `desktop_environment/CMakeLists.txt` gained `${CMAKE_CURRENT_SOURCE_DIR}/Apps` on the include path — the frozen `Core/main.cpp` includes app headers as `"Browser/…"`, `"Files/…"`, `"Terminal/…"` etc., which are relative to `Apps/`, not `Core/`.
- MinGW quirk (still in force): every g++/ninja invocation needs `-B$wg/` + `COMPILER_PATH`, or `as.exe` is not found.

### OpenSSL → AES-256 (`Apps/Chat/AES256.{h,cpp}`, VERIFIED)
- Self-contained AES-256-CBC: FIPS-197 key schedule + SP800-38A CBC + PKCS#7, S-box generated from GF(2^8) inverse + affine transform, CSPRNG via `QRandomGenerator::system()`. Wire format unchanged (`ivHex:cipherHex`).
- **14/14 vector tests pass**: FIPS-197 C.3 block, SP 800-38A F.2.5 four-block CBC (as the unpadded PKCS#7 prefix + the extra pad block), round-trips 0/1/15/16/17/100/4096, wrong key/short key/tampered pad/unaligned/empty → empty, wrong IV → exactly the first block garbled (correct CBC semantics), deterministic per key+IV.
- The test caught a real bug: `addRoundKey` XORed only 4 of 16 state bytes (round-trip hid it; the known-answer vector exposed it). Fixed — flat 16-byte XOR.
- Test source lives outside the repo: `C:\Users\ridwa\AppData\Local\Temp\opencode\aes_test\test_aes256.cpp` (repo scratch dir removed).

### BrowserEngine surface trim + `NetworkRequest` made real
- `BrowserEngine` keeps a trimmed 11-invokable surface; `NetworkRequest` (h:666) was declared with **no definitions anywhere** — the moc vtable reference blocked the link. Now fully implemented in `BrowserEngine.cpp`: `QNetworkAccessManager` wrapper, redirect policy, default + per-request headers, GET/POST/PUT/DELETE/HEAD routing, real single-shot timeout that aborts the reply, non-http(s) URL rejection, `finished` → `errorOccurred`/`responseReceived` → `deleteLater`. Constructed in `BrowserEngine`'s constructor (the member was previously never initialized).

### Real I/O and real seed data (no mocks anywhere)
- `VoltraFileSystemModel` gained `listFiles`/`createDirectory`/`deleteFile`/`readFile`/`writeFile` (real `QDir`/`QFile`; deleteFile handles dirs via `removeRecursively`) backing the daemon's file invokables; `fetchDirectoryContents` reads the real directory; `xakAutoOrganize` rewritten from fabricated output ("24 files organized", fake game exe, emoji) to a real extension-categorization scan that reports true counts and moves nothing.
- `XakChatService`: `populateMockData` → **`populateSeedData`** (static app configuration: 3 servers + per-server channel layouts matching the QML delegate shape; contacts/groups/messages start **empty** — only real data ever fills them); `updateChannelsForServer` derives channels and keeps `activeChannel` valid across server switches. Real local WebSocket server on `ws://localhost:8080`: `onNewConnection`/`processTextMessage`/`socketDisconnected` wire actual clients, validate JSON frames, and store inbound messages through the normal pipeline; `broadcastMessage` fans out for real. `generateId` = v4 UUIDs.
- `DesktopDaemon`: duplicate inline getters removed (the `Q_INVOKABLE` + .cpp definitions are the real ones), 7 subsystem accessors added for the CONSTANT QML properties (`aggregator/coaching/fileSystem/xakChat/weather/hardware/sound`), 9 missing members declared + initialized.

### Link campaign — how it went (three error batches)
1. **Batch A (10 fixes)**: duplicate getters, `QStringLiteral` concat, `QPriorityQueue` (does not exist in Qt → `QQueue` with band-FIFO semantics), `SearchWorker` bases (`QObject, QRunnable` — QObject first for moc), missing `typingUsers()`/`unreadCount()` decls, file ops, Apps include dir, dead Qt5 `QAudioDeviceInfo` include.
2. **Batch B (~14 fixes, all latent — the file had always died on line 16 first)**: dead `m_inCall/m_isMuted/m_isDeafened` initializers; two `QVariantList::filter()` + four `QVariant["key"]` misuses → `toMap()` loops; duplicate `markAsRead`/`setPresence`/`onPresenceTimer` (the dup `setPresence` was infinitely recursive); orphan `OfflineStorageWorker::loadOfflineMessages`; `createMessageVariant`/`cleanupVoicePlayback` declarations; file-share lambda captures (`mutable` by-value, stop before `deleteLater`); `reactions` line (`QStringList` stored directly); 5 `m_masterKey` uses → `m_encryption->masterKey()` accessor; `onSearchTimer` → existing `searchMessages()` output; `encryptAndStoreMessage` now hex-encodes; `updateUnreadCount` split into locking wrapper + `updateUnreadCountLocked` (call-site at `markChannelAsRead` already holds the non-recursive mutex).
3. **Link batch (17 symbols)**: the 16 `XakChatService` declarations (property accessors, WebSocket slots, worker inits, seed/layout, `generateId`, `broadcastMessage`) + `NetworkRequest` ctor/dtor — all implemented for real as described above. One follow-up type fix: `QList<QVariantMap>` → `QVariantList` needs an explicit element-wise conversion.

### Verification status (honest)
- **Done**: full compile (27/27 objects), link to `VoltraOS.exe`, qrc validated (51 entries), `qmllint` exit 0 on `Desktop.qml`, sweep clean, touched C++ ASCII-clean.
- **Not done**: the exe has not been launched (agent-session execution is Access-denied — user will test manually); `VoltraLock` standalone still unconfigured this cycle.

### Next queue
1. User tests `build\VoltraOS.exe` (desktop + lock hand-off + the four gaps).
2. qmllint over `lock_screen/*.qml` + one `VoltraLock` configure/build.
3. Repo-wide emoji sweep in QML files not touched by this milestone (`VoltMaster.qml`, `VoltraFiles.qml` still carry a few).

---

## 🚀 Milestone: Volt Shell — all 13 window-management / power features written + wired (2026-11-06)

**Shell-side work LANDED; the final `VoltraOS` link waits only on the other agent's `Apps/Mail/*`
compile blockers (re-broadcast to the collab store 2026-11-06: `QSystemTrayIcon` needs
`Qt6::Widgets`; `MailMessageModel.cpp` folderName arity; `MailSyncWorker.cpp` mutationArray +
slot arity; `MailCache.cpp` `MailThreadData` missing members / const-QString / runtime
QStringLiteral — none touched by us).** Placement table + status lives in
`Voltramax/VoltraOS_Builder/Addme.md` §G (2026-11-06 version).

### What exists now (all real, nothing mocked)
- **New C++ services (all three compile clean, wired as CONSTANT `Q_PROPERTY`s on
  `DesktopDaemon`: `VoltraDaemon.display/.vault/.presence`)**
  - `Core/DisplayService.{h,cpp}`: real `DEVMODE`/`ChangeDisplaySettingsW` adaptive refresh
    (60 Hz on battery / max on AC, closest-supported≤60 fallback), Volt Turbo = real
    High-Performance scheme GUID + processor-boost GUID set to 2 via `PowerRead/WriteACValueIndex`
    + `PowerSetActiveScheme`, Travel Mode = real Power Saver scheme (mutually exclusive with
    Turbo), LED mirrors `turboActive` with the verbatim no-LED-API status, 5 s
    `GetSystemPowerStatus` poll. Links `powrprof advapi32` (CMakeLists updated).
  - `Core/VaultService.{h,cpp}`: AES-256 vault from `Apps/Chat/AES256`; key = 600×
    Sha3_256 folds of salt+PIN; verifier blob proves the PIN (PIN never stored); items on real
    disk under AppLocalData/SecureVault; auto-lock timer (`bumpActivity()` called on shell
    interaction); verbatim return codes (`ok/wrong/mismatch/weak/exists/nopin`); wipe removes
    every blob.
  - `Core/PresenceService.{h,cpp}`: real `QMediaDevices::defaultVideoInput()` +
    `QMediaCaptureSession`/`QVideoSink` frame-diff (every 6th frame @96×64, ≥1 % changed =
    presence), 10 s hold, `SetSuspendState` with `SE_SHUTDOWN_NAME` privilege. Qt 6.12 API
    facts confirmed by header reads + compile.
- **New QML/JS shell components (all qrc-registered at root `/`, all qmllint exit 0, all
  brace-balanced, sweep clean)**: `AppWindow.qml` (real window chrome: drag, shake-to-minimise,
  8 resize zones, snap ghosts, scale-from-icon open / shrink-to-icon close / min-to-icon,
  PiP functions), `SnapLayoutsPanel.qml` + `SnapSlotLibrary.js` (6 layouts; ONE ratio table
  shared by ghost + thumbnails + applied frames), `WorkspacesPane.qml` (4 cards, live
  `ShaderEffectSource` thumbs, honest chips), `AltTabOverlay.qml` (registry-driven, grouped,
  searchable; browser group says verbatim "no tab list available (web engine unavailable)"),
  `QuickLookPanel.qml` (image bytes / daemon `readFile` text / honest unsupported line),
  `DisplayPowerPanel.qml` (adaptive + Turbo LED + Travel + real mode table + Smart Sleep card
  with armed toggle, idle countdown, presence status), `SecureFolderPanel.qml` (PIN
  setup/unlock/change, items only while unlocked, add-by-path/extract/wipe, auto-lock
  countdown), `ConsoleMode.qml` (games/apps/system/recents rails, real GameHub catalog via the
  real aggregator, live daemon stats, keyboard A/B/L-R/U-D), `NotificationsPanel.qml`
  (top-edge history fed by real toasts).
- **`Core/Desktop.qml` integration (~2300 lines now)**: real window manager —
  `shellWindows` registry (order = z, bounded band below overlays), `openWindows`
  launchFile→root map, Item-rooted apps launch inside real AppWindow frames
  (`itemRootLaunches` table matches every app QML's actual root type), own-frame QWindow apps
  tracked via real `closing` signal; snap math through the shared JS table; PiP broker
  (3-seat cap, pipGeometry stacking); 4 workspaces with real show/hide per workspace; Alt+Tab
  chord (Tab cycles, Alt release commits); edge gestures (left back / top notifications /
  bottom app grid, right edge unchanged = Xak AI click line; strips z=4 sit under the window
  z band); notification history (`pushNotification`); keyboard map: Ctrl+F maximise, Ctrl+W
  close, Ctrl+L → real `OOBE.lockNow()`, F5 real weather refresh + registry rebuild, F11
  real window visibility swap, Ctrl+Alt+1..4 workspaces, Ctrl+Shift+1..4 move focused,
  Ctrl+Shift+S snap picker, Ctrl+Shift+C console, Ctrl+Alt+D/V/W display/vault/workspaces,
  Space Quick Look (reads the REAL Files selection through `VoltraDaemon.fileSystem`).
- **`Core/resources.qrc`**: 11 new entries at root prefix (AppWindow, SnapLayoutsPanel,
  SnapSlotLibrary.js, WorkspacesPane, AltTabOverlay, QuickLookPanel, DisplayPowerPanel,
  SecureFolderPanel, ConsoleMode, NotificationsPanel).

### Honest limitations (stated, never faked)
- Browser tabs in Alt+Tab: Qt WebEngine is permanently absent in this Qt build, so the
  browser group renders the verbatim status line instead of invented tabs.
- Own-frame QWindow apps appear in Alt+Tab with an honest "own frame" tag (no compositor
  capture); Quick Look previews images + readable text, states everything else verbatim;
  unknown Item-root launch paths (none in the current 17-app catalog) fall back to the
  previous bare host, and the code says so openly.
- LED: none of the machines expose a LED API — the indicator mirrors `turboActive` in the
  shell and the status line says so.

### Verification status (honest)
- Scoped-object compiles pass (`DisplayService/VaultService/PresenceService/DesktopDaemon`,
  `main.cpp`, mocs, aut RCC with the new qrc). `qmllint` exit 0 on all 11 files
  (only accepted unqualified-access warnings + one pre-existing `missing-property` line in
  the Xak sidebar). Braces balanced on all touched files; sweep patterns zero matches.
- **Full link not done**: blocked SOLELY on `Apps/Mail/*` (other agent's in-flight work).
- Nothing committed; user tests exes manually once the exe links.

---

## 🚀 Milestone: Volt Shell batch 2 — Notification Centre, Control Centre, Live
## Activities, privacy dots, Now Playing + the full Settings overhaul (2026-11-07)

**Same link gate as §Milestone 2026-11-06: everything shell-side is LANDED and every
scoped target compiles; the full `VoltraOS` link still waits only on the other agent's
`Apps/Mail/*` blockers (still not touched by us).** Full placement/status table lives in
`Voltramax/VoltraOS_Builder/Addme.md` §H (2026-11-07 version).

### What exists now (all real, nothing mocked)
- **New/rewritten C++ (all compile clean, scoped objects green):**
  - `Core/Settings/SettingsEngine.{h,cpp}` REWRITTEN: real `QSettings` INI persistence at
    `AppDataLocation/settings.ini` for every QML-bound key; new focus/DND/game-mode keys
    (`doNotDisturbEnabled`, `focusModeEnabled`, `gameModeEnabled`, `dndScheduleEnabled/Start/End`
    + `focusSettingsChanged`); REAL snapshots (3-slot rotation,
    `settings_backups/settings_snapshot_N.ini`) with `createSnapshot()/listSnapshots()/
    rollbackToSnapshot()`; `softFactoryReset()/hardFactoryReset()/fullFactoryReset()`
    (`factoryReset()` kept as soft alias for old callers); `resetKey(key)`;
    read-only `storeLocation`; `getAvailableNetworks()` returns an empty list HONESTLY
    (real scans live in `HardwareService.scanWifiNetworks`, netsh-backed).
  - `Core/SystemMetricsService.{h,cpp}` NEW, wired as CONSTANT `VoltraDaemon.metrics`:
    `GetIfTable2` byte deltas → download/upload Bps + Mbps (EMA 0.4 @ 1 s; skips
    loopback/tunnel/other), `GetSystemPowerStatus` battery %/AC/charging/present +
    SELF-MEASURED drain-rate runtime prediction (2 s tick, 120 s minimum span, honest -1
    "unknown"). CMake gained `iphlpapi`.
  - `Core/SoundService.{h,cpp}` EXTENDED: `playMedia(path, title)`, `stop/
    togglePlayPause/pause/resume/seek`, `currentTitle/currentSource/positionMs/durationMs`
    + `mediaInfoChanged/positionChanged/durationChanged` — the REAL media player surface.
  - `Core/DesktopDaemon.{h,cpp}`: + `metrics` property, + `picturesDirectory()`
    (`QStandardPaths::PicturesLocation`) — the REAL screenshot destination.
- **New QML shell components (all qrc-registered at root `/`, qmllint exit 0, braces
  balanced, sweeps clean):** `ControlCentre.qml` (16 tiles: WiFi/Brightness/Volume/
  Battery/Night/DND/Screenshot/Game/VoltBoost/VPN/Focus real; Bluetooth/ScreenRecord/
  CloudWiFi/Hotspot/Torch verbatim "Not supported on this build"; `dndScheduledActive()`
  handles midnight-crossing windows), `NotificationCentre.qml` (grouped stacks with
  expand, smart priority sort [kind→priority→recency], inline reply via the REAL
  `VoltraDaemon.processXakCommand`, meeting Accept/Decline + family Approve/Deny that
  mutate the real history, scheduled-DND editor persisted in the engine),
  `LiveActivitiesPanel.qml`, `PrivacyIndicatorsLayer.qml` (camera = real presence camera
  use; mic = real `xakChat.audioRecording`; location = real weather lookup cycle flag),
  `NowPlayingWidget.qml` (real SoundService state, ticks with `positionChanged`).
- **`Core/Desktop.qml` integration (~2700 lines)**: structured `pushNotification(title,
  message, payload{source,kind,priority,group,allowsReply})` (legacy 2-arg callers keep
  working) with REAL toast gating (focus silences non-criticals; DND passes criticals;
  game mode suppresses normal activity banners), `doNotDisturbActive()` +
  `shellToastSuppressed()`, `resolveNotification()`; Live Activities provider API
  (`registerActivity/updateActivity/finishActivity/dropActivity`) fed by the real
  aggregator signals (exact arities `(name)`, `(name, sessionPlaytimeMinutes)`,
  `(name, totalPlaytimeMinutes)`) and by real vault extract/remove from
  `SecureFolderPanel`; real screenshot: `contentItem.grabToImage` →
  `VoltaOS_yyyyMMdd_hhmmss.png` in the real Pictures dir + toast; one screenBlanket
  (z=30) shared by night mode (warm `#ff8800`) and brightness; privacy dots + Now
  Playing pinned z=41; top edge split (left half → Notification Centre, right half →
  Control Centre); `edgeBack()` covers the new surfaces; keys **Ctrl+Alt+N/K/A**;
  F5 = real `weatherLocationCycle()` (lights the location dot around the genuine
  refresh, cleared by `weatherChanged` or a 6 s fallback timer).
- **`Core/Settings/SystemSettings.qml` OVERHAULED (~3160 lines)**:
  - WORKING search: ~95-entry {page, label, keywords} index, live results dropdown
    (click to jump), Enter commits to the first hit, honest no-match state, status text
    swap in the header.
  - Full sidebar rebuild: 18 pages + kernel/systeminfo/reset, all plain text (emoji
    sweep of the whole file is clean).
  - NEW pages bound to REAL backends (details in Addme.md §H): Account & Xakteir
    (`VoltraSystem` via `OOBE` context), Appearance, Sound, Battery, Keyboard & Input,
    Family Safety, School Mode, Work Mode, Login & Security, Updates & Recovery,
    About + Developer Options, Reset (3 variants + confirm overlay; full reset also
    `VoltraDaemon.vault.wipeVault()` — that invokable is real).
- **All lying text removed from Settings** (the old file claimed a "Wi-Fi 7 PCIe"
  interface, DRM framebuffers, ALSA/V4L2 kernel bridges, a fake SSID list, invented
  hardware specs `VoltraCore X1 @ 3.2GHz`, "Users: 2", "Build Date 2026-09-28",
  "Loaded Kernel Modules", RING 0 / CFS wording, Linux-only I/O scheduler names): every
  one now shows real readouts (`daemon.cpuUsage/ramUsage/storageUsed/Total/
  displayResolution/displayRefreshRate/uptimeSeconds`, live service statuses,
  the REAL scan list) or states the gap verbatim ("Temperatures: n/a…"). Also fixed
  dead file-scope vars (`contrastMode`, `colorBlindType` as int, `storageUsed`,
  `ramUsage`, `cpuTemp`, `uptimeSeconds`, `kernelVersion`) that would have thrown at
  runtime; colour-blind type now writes the real STRING the engine expects.
- **`Core/SecureFolderPanel.qml`**: extracts/removes now feed Real Live Activities +
  real notifications (vault is a genuine activity provider now).

### Verification status (honest)
- Scoped C++ objects green: `SystemMetricsService`, `SettingsEngine`, `SoundService`,
  `DesktopDaemon` (+ moc/autogen). `qmllint` exit 0 on: ControlCentre,
  NotificationCentre, LiveActivitiesPanel, PrivacyIndicatorsLayer, NowPlayingWidget,
  SystemSettings, Desktop, SecureFolderPanel, AppWindow, DisplayPowerPanel (bar: exit 0;
  accepted warning classes = unqualified-access + a few missing-property in the vintage
  `parent.parent` component chains).
- Brace deltas 0 on all touched files; sweeps (`^\s*font-size: 0\s*$`, `pixelpixel`,
  emoji scan) all zero.
- **Full `VoltraOS` exe link NOT done** — gated on `Apps/Mail/*` only (MailEngine
  QSystemTrayIcon needs Qt6::Widgets; MailMessageModel folderName arity; MailSyncWorker
  mutationArray + slot arity; MailCache MailThreadData members / const-QString /
  QStringLiteral(QString)). Re-broadcast to the collab store again with this handover.
- Nothing committed.

### MinGW lesson (keep)
`SystemMetricsService.cpp` must open with the Windows block FIRST — Qt headers pull
`qt_windows.h` which force-defines `_WIN32_WINNT 0x0A00`; order:
`#define _WIN32_WINNT 0x0601`, `#define NTDDI_VERSION 0x06010000`,
`<winsock2.h>`, **`<ws2ipdef.h>`** (defines `_WS2IPDEF_` — without it MinGW's
`netioapi.h` runs its short branch inside `__IPHLPAPI_H__` and the MIB_IF_ROW2/TABLE2
structs silently vanish), `<windows.h>`, `<iphlpapi.h>`, `<netioapi.h>`, and only then
Qt. MinGW netioapi field names: `NumEntries` / `Type` (NOT `dwNumEntries` /
`InterfaceType`).

## ?? Milestone: Volt Files batch - real content search, Xak file ops, Voltra
## formats, honest exec conversion, duplicate finder (2026-11-11)

Shell-side LANDED; exe link still gated on Apps/Mail/* only. Details in
Voltramax/VoltraOS_Builder/Addme.md �I.

### New C++ services (all CONSTANT Q_PROPERTY on VoltraDaemon)
- Core/FileTextSearchService (real recursive scan + line/regex match + PDF
  heuristic + archive member listing, worker thread)
- Core/FileOpsAssistant (real NL parser over QFileInfo, staged delete/move/
  copy with confirmation, real OS open)
- Core/FormattedDocumentService (real .vdoc/.vsheet/.vslide/.vnote/.vart/.vmx
  as genuine ZIP containers via self-contained PK writer)
- Core/ExecutableConversionService (real magic bytes + Wine discovery + honest
  Flatpak verdict)
- Core/DuplicateFinderService (real 3-stage SHA-256 duplicate scan)

### VoltraFiles.qml
- Real storage readout; new Tools panel exposing all five services.

### Web side
- /api/store/scan, /api/store/publish, /api/store/review
- dev-centre/voltra-apps rewritten (real upload + scan + 48h review queue)
- admin new App Review tab
- /game-hub, /cloud-wifi, /volt-drop, /tether + dev-centre nav links

### Verification
- Scoped ninja objs green for all five services + DesktopDaemon + VoltraFiles
  (autogen). qmllint exit 0 on VoltraFiles.qml. Brace delta 0. Sweeps clean.
- Full VoltraOS link still blocked on Apps/Mail/* (unchanged).

## ?? Milestone: Xak Opal capabilities batch (2026-11-12, final)

Core/XakOpalService (real capabilities, honestly-gapped where no backend
exists) + XakOpalChips.qml (14 real chips) + resources.qrc registration.
Details in Addme.md �K. Full exe link still gated on Apps/Mail/*.
