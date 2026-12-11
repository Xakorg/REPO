# SUBAGENT 3 SPECIFICATION — `android-app/` POLISHED UI, 5-TAB WORKSPACE & ALL SERVICES

## 1. DESIGN SYSTEM & NAVIGATION ARCHITECTURE (LOCKED BY RIDWAN)
- **Theme**: Obsidian (`#0B0F0E`), Elevated Card Surface (`#131A18`, `1.dp` `#1F2E29` border, `18.dp` rounded corners), Vibrant Emerald (`#10B981` / `#34D399`), Warm Gold (`#F59E0B`), Crimson (`#EF4444`), crisp Material Icons, generous `16.dp` margins, `12.dp` card spacing, zero cramped developer-console clutter.
- **Navigation Flow**:
  1. **4-Step Guided Onboarding (`ui/OnboardingScreen.kt`)**:
     - **Step 1 — Welcome**: Glowing emerald BandForge emblem, `"Welcome to BandForge"`, clean subtitle, full-width `54.dp` emerald **`"Get Started"`** button.
     - **Step 2 — Feature Highlights (`HorizontalPager`)**: 3 swipeable glassmorphic cards (*Offline BFOS + Complete 114-Surah Quran on Wrist*, *BandBBS + AmazfitWatchFaces + BandForge 1-Tap Store*, *Dual-User Keyboard, Audio Router & ThinkPad PC Deck*) with animated page dots and **`"Continue"`**.
     - **Step 3 — Pair Your Mi Band 8 (Live Bluetooth MAC Picker -> Tap Band -> Auth Key)**:
       - Immediately requests runtime Bluetooth permissions (`BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`, `POST_NOTIFICATIONS`).
       - Displays live scanning list of nearby/paired **Mi Band 8 MAC addresses** (`D0:62:2C:2F:CE:3E`) with signal bars.
       - **Tapping a band MAC card** expands the **32-Character Hex Auth Key** prompt (`6e6a6bb33dd2dd9c8f3a4950c58e9e60`) with live `32/32 hex` validation badge, `"Paste from Clipboard"`, and `"Import Mi Fitness / Token Log"`.
       - Tapping **`"Connect & Authenticate"`** runs Gadgetbridge BLE handshake, auto-flashes `bandforge_os.bin`, and unlocks **`"Next: Sign in with Google"`**.
     - **Step 4 — Connect Google Account**: Official-style **`"Sign in with Google"`** button launching real Google OAuth (`GoogleSignIn.getClient` for Gmail, Google Chat, Google Tasks, Google Calendar, Google Keep), showing signed-in profile card on success, plus **`"Finish Setup"`** (and subtle `"Skip for now"`).
  2. **Main Hub — Multi-Device Picker (`ui/DevicePickerScreen.kt`)**:
     - Opens to **`"Your Devices"`** (**NO bottom navigation bar shown on this screen!**).
     - Shows paired Mi Band 8 cards (Device Name, MAC address, live Connected/Disconnected pill, Battery %, quick Connect/Disconnect toggle) + dashed **`"+ Add Another Watch"`** card.
     - **Tapping a watch card** slides into that watch's workspace with a top-left back arrow to return to `"Your Devices"` and the **5-Tab Bottom Navigation Bar**:
       1. **`Home`**
       2. **`Apps`** *(replaces `Faces & OS` — NOT `"Design"`!)*
       3. **`Notify & Mail`**
       4. **`Automate`**
       5. **`Sync & API`**

## 2. ALL 5 WORKSPACE TABS & COMPLETE FEATURE IMPLEMENTATION (NO STUBS!)
1. **Tab 1 — `Home` (`ui/HomeDashboardScreen.kt`)**:
   - Hero Watch Card: Live Battery %, RSSI signal radar, active `BFOS` mode, **`"Pause BandForge / Switch to Mi Fitness"`** toggle switch.
   - 2x2 Quick Hardware Action Grid: **`Find Band`**, **`BandForge Camera`** (live `160x120` preview + photo/video trigger), **`DND Sync`**, **`Weather Sync`**.
   - Live Heart Rate & Steps sparklines, HR Zone alert threshold slider, and Power Nap smart alarm.
2. **Tab 2 — `Apps` (`ui/AppsHubScreen.kt`)**:
   - **3-Source Watchface & Mini-App Catalog**:
     1. **`BandForge Store`**: Streams live items from Firebase Firestore & Storage (`bandforge-47576`) filtered into `All`, `Watchfaces (.bin)`, and `BFOS Apps`, plus **`"Flash Local .bin File"`** picker.
     2. **`AmazfitWatchFaces` (`Smart_Band_8`)**: Live HTTP parser/scraper fetching Mi Band 8 watchfaces & mini-apps (`Fresh`, `Top Downloaded`, `Search`) with preview thumbnails, author, download count, and 1-tap download + BLE flash.
     3. **`BandBBS` (`bandbbs.cn/forums/mb8/`)**: Built-in WebView browser pointed at `https://www.bandbbs.cn/forums/mb8/` with a smart **Download Interceptor** that automatically catches `.bin` and `.zip` mini-app/watchface downloads, extracts `.bin` files from `.zip` archives in memory, validates Mi Band 8 headers, and flashes them over BLE in 1 tap!
   - **`BFOS` Installed Apps & Storage Manager (`X.X / 10.0 KB`)**:
     - Pin/unpin offline apps (`BandForge Notes`, `BandForge Islam + Full Quran`, `BandForge Weather`, `BandForge Football`, `BandForge Tasks`, `BandForge Calendar`, `BandForge Games Arcade`) with live KB byte meter and **Full-Watch Replacement Mode** toggle.
3. **Tab 3 — `Notify & Mail` (`ui/NotifyAndMailScreen.kt`)**:
   - **Google OAuth2 Hub & Discord Bridge**: Connected account cards for **Gmail**, **Google Chat** (REST API on Workspace + silent `RemoteInput` background reply on personal `@gmail.com` without noisy watch alerts), **Discord** (separate `NotificationListenerService` + webhook bridge), **Google Tasks**, **Google Calendar**, and **Google Keep (`Gnotes`)**.
   - **Per-Sender Custom Vibration Studio**: Interactive Morse tap-rhythm recorder per contact + emergency keywords (`"GOAL"`, `"urgent"`, `"outside"`).
   - **Auto-Respawning Sticky Notes (`StickyNoteRespawner.kt`)**: Silently re-pushes pinned notifications 100ms after dismissal until unpinned in BandForge.
4. **Tab 4 — `Automate` (`ui/AutomateScreen.kt`)**:
   - **`Typing Manager` Card**:
     - **Device-ID Isolated USB-C / Bluetooth Keyboard Relay (`PhysicalKeyboardRelay.kt`)**: Captures hardware `KeyEvent`s (`!device.isVirtual`) exclusively for the bound physical keyboard `deviceId` via Accessibility `onKeyEvent` and streams live ASCII text to the watch in `<50ms` (`Enter` sends/saves), while another person can simultaneously type on the phone screen using **Microsoft SwiftKey** with zero interference! Includes a 1-tap button to open Android's *"Show on-screen keyboard while physical keyboard is connected"* setting.
     - **Shared `WatchInputSanitizer.kt`**: Strips emojis, smart quotes, and Unicode accents (`NFD`) into pure ASCII `0x20`–`0x7E` for both Microsoft SwiftKey and physical keyboards.
     - **ML Kit Digital Ink (`MlKitHandwritingEngine.kt`)** + **Voice-to-Watch Mic Dictation**.
   - **`BandForge Dual-Channel Audio Router` Card (`DualAudioRouter.kt`)**:
     - Routes `BandForge Music` playlists exclusively to **Bluetooth Headphones (`TYPE_BLUETOOTH_A2DP`)** while **Phone Speaker** simultaneously plays system audio (YouTube, matches, games) with independent volume sliders.
   - **Universal Remote Bridges (`LG WebOS TV`, `Apple TV`, `ThinkPad X1 Carbon PC`, `PS4`, `Smart Home`)**, **Music Button Webhooks** (`Single`, `Double`, `Triple`, `Long-Press`), and **Smart Phone Screen Mirror / Accessibility Remote (`ScreenMirrorAccessibilityService.kt`)**.
5. **Tab 5 — `Sync & API` (`ui/SyncAndSettingsScreen.kt`)**:
   - **`BandForge Islam` & Full 114-Surah Quran Sync**: Syncs Dublin (`53.3498, -6.2603`), Madinah (`24.4672, 39.6112`), and Makkah (`21.4225, 39.8262`) Salah schedules + verifies the 114-Surah offline Quran bundle.
   - **3-Level Google Calendar Sync**, **Open-Meteo Mulhuddart / Dublin Weather Sync**, **Ktor Local REST/WebSocket Developer API (`BandForgeApiService.kt`)**, **`DesktopBridgeServer.kt`** (so `BandForgeDesktop.exe` on ThinkPad X1 Carbon controls the watch through the phone), and **Encrypted Offline JSON Backup / Restore**.
