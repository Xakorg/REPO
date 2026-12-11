# SUBAGENT 1 SPECIFICATION — `watch-os/` & `standalone-bins/` (`BFOS` + `BandForge Islam` Full Quran)

## 1. VERIFIED MI BAND 8 HARDWARE & BINARY CONSTRAINTS (CRITICAL — NEVER VIOLATE)
- **Target Device**: Xiaomi Smart Band 8 (`miwear.watch.m66gl`), `192 x 490` px AMOLED, Ambiq Apollo4 Blue Lite, Xiaomi Vela / NuttX RTOS LVGL JS engine.
- **Base Firmware Template**: `"C:\Users\ridwa\Downloads\mb8_cal_1.1.0 (1).bin"`
- **Exact File Size**: **MUST BE `638,121` bytes** (`0x00` magic = `0x1234A55A` uint32 LE).
- **JS Code + JSON Slot (`0x2CF56` to `0x2F6BD`)**: **MAXIMUM `10,087` bytes**.
  - **ZERO `0x00` NULL BYTES ALLOWED** inside `0x2CF56`–`0x2F6BD`! Xiaomi Vela C firmware reads `0x2CF56` as a null-terminated C string—even one `0x00` byte truncates the entire JS runtime!
  - Pad all unused trailing bytes up to `0x2F6BD` with `0x20` (ASCII space).
  - Keep `0x2F6BD` to EOF **100% byte-for-byte untouched** unless placing read-only Quran/asset data in verified unused asset slots without shifting any partition offset!
- **Font & Character Set**: Font ID `4163` — **STRICTLY PURE ASCII (`0x20`–`0x7E`), DIGITS, AND BASIC PUNCTUATION ONLY**. Never output emojis, Arabic glyphs, or non-ASCII Unicode characters in any watch string (they render as missing `[]` boxes).
- **LVGL Memory Safety**: Pre-allocate all `create_img()` and `create_label()` widgets ONCE at boot and toggle visibility with `set_obj_display()` / `set_obj_hidden()` + `set_label_text()` / `set_img_src()`. Never call `create_*` inside loops or button callbacks.
- **Compression Engine (`watch-os/tools/repack.js`)**: Keep the **Base85 + Optimal LZSS** compressor (`<= 10,087` bytes, zero `0x00` bytes) and run the automated mock Xiaomi Vela LVGL runtime test suite (`230+` behavioral checks) on every build. Also copy the compiled `watch-os/bandforge_os.bin` into `android-app/app/src/main/assets/bandforge_os.bin` automatically at the end of `repack.js`!

## 2. SLIM-HEADER `BFOS` WATCH UI (`192 x 490` AMOLED — FLAGSHIP STANDARD)
Ridwan specifically requested:
- **Slim Top Status Bar on `BFOS` Home**: A crisp, minimal, high-craft slim status bar at the very top of the `192x490` screen displaying ONLY **Time (`HH:MM`)**, **BLE Link Status (`BT` emerald when connected / `--` muted when offline)**, and **Battery (`XX%`)**.
- **Standard, High-Craft App Aesthetics**: Clean `192x490` app layouts with sharp pixel alignment, obsidian `#0B0F0E` backgrounds, `#131A18` cards, vibrant emerald (`1096065`) & warm gold (`16766720`) highlights, and consistent bottom navigation (`return.bin` back button on bottom-left + primary action button on bottom-right).
- **Launcher Pages (`2x2` Tactile App Tiles with Page Indicator Dots & Left/Right Swipe)**:
  - **Page 1**: `Gmail`, `Chat`, `Tasks`, `Notes`
  - **Page 2**: `Islam`, `Calendar`, `Weather`, `Football`
  - **Page 3**: `Music`, `Camera`, `Remote`, `Arcade`
  - **Page 4**: `BF AI`, `Maps`, `Vault`, `Store`
  - *(Plus quick access to `BF Auth`, `BF Focus`, and `BFOS Settings`)*

## 3. NEW FEATURE: `BandForge Islam` (COMPLETE 114-SURAH OFFLINE QURAN + SALAH + UMRAH + QIBLA)
Build `BandForge Islam` as a flagship 4-tab offline-first watch applet (`[ Quran ]`, `[ Salah ]`, `[ Umrah ]`, `[ Qibla ]`):
1. **`[ Quran ]` — COMPLETE 114-SURAH OFFLINE QURAN (ALL 6,236 AYAHS)**:
   - Fetch or bundle the complete **114 Surahs (6,236 Ayahs)** in clean, pure-ASCII English translation (`0x20`–`0x7E`, stripped of diacritics/non-ASCII) via a Node build script (`watch-os/tools/build_quran_pack.js`) that downloads/caches the public-domain Sahih International / Clear Quran ASCII text (~650 KB uncompressed -> ~210 KB compressed) and packs it cleanly into the `.bin` asset data region (outside the `10,087`-byte JS logic slot so JS stays under `10,087` bytes while all 114 Surahs are 100% readable offline on the watch!).
   - **Watch Quran UI**:
     - **Surah Index**: Paginated list of all **114 Surahs** (`1. Al-Fatihah (7)`, `2. Al-Baqarah (286)` ... `114. An-Nas (6)`) with fast page jump (`+10 Surahs` / `-10 Surahs`) and **`[ Resume Last Read ]`** hero button at the top.
     - **Ayah Reader**: Clean paginated `font 4163` pure-ASCII reader showing `Surah:Ayah` header (`2:255 Ayatul Kursi`), readable wrapped text, `[ Prev ]` / `[ Next ]` buttons, and **`[ Bookmark ]`** button (persisted in watch memory).
2. **`[ Salah ]` — Multi-City Offline Prayer Switcher (`Dublin` | `Madinah` | `Makkah`)**:
   - Pre-loads exact January 2027 prayer timetables (`Fajr`, `Sunrise`, `Dhuhr`, `Asr`, `Maghrib`, `Isha`) for **Dublin (`53.3498 N, 6.2603 W`)**, **Madinah (`24.4672 N, 39.6112 E`)**, and **Makkah (`21.4225 N, 39.8262 E`)**.
   - 1-tap city switcher (`[ DUB ]` / `[ MAD ]` / `[ MAK ]`) works 100% offline with live RTC countdown (`-HH:MM:SS`) to the next prayer and warm gold highlight (`16766720`).
3. **`[ Umrah ]` — Tawaf & Sa'i 7-Lap Smart Counter + Essential Sunnah Duas**:
   - Mode toggle: **`[ Tawaf ]`** vs **`[ Sa'i ]`**.
   - Giant thumb-friendly **`[ +1 LAP ]`** button (`1/7` -> `7/7`) with reset guard and **double-buzz haptic alert on Lap 7** so you never lose count.
   - Quick-view **`[ Duas ]`** drawer with essential pure-ASCII Tawaf & Sa'i sunnah supplications (e.g., *Rukn al-Yamani to Black Stone: Rabbana atina fid-dunya hasanah...*, *Safa & Marwah*).
4. **`[ Qibla ]` — Compass-Free Solar Azimuth Dial**:
   - Uses hardware RTC (`new Date()`) solar azimuth math + saved city coordinates (`Dublin 114 deg ESE`, `Madinah 176 deg S`) to render a live sun-position dial—point the sun marker toward the real sun and the gold arrow points straight toward the Kaaba in Makkah.

## 4. ALL EXISTING `BFOS` v1.0 & v1.1 APPLETS (MUST ALL BE PRESENT & WORKING)
1. **`BFOS Settings` (Dynamic App Storage Index + Watch Mode)**:
   - Live Storage Byte Meter (`X.X KB / 10.0 KB Used`) showing exact KB footprint of every applet; warns `"Not enough space! Please remove/swap another app to add this one."` if pinned apps exceed `10,087` bytes.
   - **Pinned Offline Apps** toggle (0ms launch without phone) + **Logo-Splash `.bin` Hot-Swap** when connected to phone.
   - **Full-Watch Replacement Mode** (`ON`/`OFF`): sets `BFOS` Clock & Status Face as resting Home Screen so **Swiping Up** opens `BFOS` Launcher instead of the stock Mi Band 8 drawer, plus customizable 4-way swipe shortcuts.
2. **`BandForge Notes` (`Gnotes` + `Offline` Tabs + Offline Unistroke Scribble)**:
   - `Gnotes` (2-way Google Keep slash-folders like `School/Maths/Trig`) + `Offline` (100% local infinite folder tree `{id, p, t, name, body}`).
   - Context-aware long-press popups (`[New Note]`, `[New Folder]`, `[Delete Folder]` / `[Delete Item]`).
   - **Offline Unistroke Graffiti Scribble**: `<200`-byte geometric stroke recognizer when `BLE == Offline` paired with physical bottom **`[ SPACE ]`**, **`[ <- DEL ]`**, and **`[ SAVE ]`** touch buttons.
3. **`BandForge Mail` & `BandForge Chat` (`[ Google Chat ]` | `[ Discord ]`)**:
   - Paginated readers, `[Reply]` (via Typing Manager / Voice-to-Watch / Unistroke Scribble), 1-tap customizable quick-reply chips (`"On my way"`, `"In class"`, `"Outside"`, `"GG!"`), and offline outbox queue.
   - `Chat` opens strictly to a 2-button chooser: **`[ Google Chat ]`** and **`[ Discord ]`** (never combined).
4. **`BandForge Tasks` & `BandForge Calendar` (3-Level `Week -> Days -> Day View`)**:
   - Multi-list toggleable checkboxes (`n_2.bin` / `n_2048.bin`) + offline queue; 3-level Calendar with emerald `Today`.
5. **`BandForge Weather` (Mulhuddart / Dublin Live & 48h Offline Forecast)**:
   - Current temp, feels-like, wind/gusts, 6-hour ASCII rain bar chart (`14:00 [||||  ] 65%`), 3-day outlook, and 48h cached offline fallback.
6. **`BandForge Football` (Unified Live UCL/PL + Offline Match Creator & History)**:
   - Main menu: **`[ UCL / PL Live ]`**, **`[ New Match ]`**, **`[ History ]`**.
   - Live scoreboard pins **Man City** at top with live minute ticker, Goal Timeline, and **offline auto-playing `160x90` RGB565 Goal Replays**.
   - Offline `[ New Match ]` with persistent saved player roster, `[+ Add Player]`, `[Edit Player]`, `[Delete Player]`, Team 1 vs Team 2 picker, live match timer, goal-scorer logger, and full `[ History ]` archive.
7. **`BandForge Camera` (Live Viewfinder + Photo Shutter + Video Recorder)**:
   - `[ PHOTO ]` (1-tap shutter + 3s timer), `[ VIDEO ]` (start/stop recording with live `REC 00:14` timer), and live `160x120` RGB565 preview frame over BLE (`~2-3 fps`).
8. **`BandForge Music` & `BandForge Universal Remote` (`LG TV` | `Apple TV` | `PC` | `PS4` | `Smart Home`)**:
   - Music scrubber, Play/Pause/Next/Prev, independent `Headphones` & `Phone Speaker` volume sliders.
   - Remote 4-way D-Pad + OK, Back, Home, Vol+/-; `[ PC ]` includes **`[Power On (WoL)]`**, **`[Unlock PC]`**, **`[Lock/Sleep]`**, live CPU/RAM/Battery strip, and **ThinkPad Build Watcher** progress bar (`APK Build [||||||  ] 64%`).
9. **`BandForge AI`, `BandForge Maps`, `BandForge Auth`, `BandForge Focus`, `BandForge Vault`, `BandForge Reader`, `BandForge Store`, & `BandForge Games Arcade`**:
   - `BandForge AI`: Gemini API answers formatted in crisp ASCII with `[Follow-Up]` & `[Save to Gnotes]`.
   - `BandForge Maps`: Offline step-reckoning turn-by-turn navigator (`Home`, `School`, `Blanchardstown Centre`, `Mosque`, `[Reverse Route]`, custom turn vibration signatures).
   - `BandForge Auth`: Offline RTC TOTP 2FA 6-digit codes (`482 910`).
   - `BandForge Focus`: Pomodoro (`25/5`) + custom HIIT interval timer with distinct buzz signatures.
   - `BandForge Vault`: Offline `160x160` RGB565 QR code + emergency ICE / hotel / flight / locker card.
   - `BandForge Reader`: Chapter-paginated ASCII eBook reader + `192x240` RGB565 comic/picture zoom viewer.
   - `BandForge Store`: Browse Firestore catalog (`[ Watchfaces ]` | `[ BFOS Apps ]`) on wrist and tap `[ INSTALL ]` to trigger Nokia BLE download & flash.
   - `BandForge Games Arcade`: **Snake**, **2048**, **Flappy Orb**, **Penalty Shootout**, **Tetris / Block Drop**, **Minesweeper**, **Pong / Brick Breaker**, **Wordle**, **Reflex**, and **Watch vs. Phone Bluetooth 2P Multiplayer (Tic-Tac-Toe, Battleship, Penalty Shootout 2P)**.
10. **Standalone `.bin` Files (`standalone-bins/`)**:
    - Ensure `standalone-bins/clicker20/out/clicker20.bin` and `standalone-bins/salah-dublin/out/salah_dublin.bin` also compile cleanly at exact `638,121` bytes.
