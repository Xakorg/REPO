# SUBAGENT 4 SPECIFICATION — `desktop-app/` (`BandForgeDesktop.exe`) & `web-store/` (`bandforge-47576`)

## 1. `desktop-app/` — `BandForgeDesktop.exe` (WINDOWS COMMAND CENTER FOR THINKPAD X1 CARBON)
Build a complete, standalone Python + CustomTkinter + `pystray` Windows desktop application in `BandForge/desktop-app/` (`bandforge_desktop.py`, `requirements.txt`, `build_exe.bat` using `PyInstaller --onefile --noconsole --name BandForgeDesktop`):
1. **Obsidian & Neon Emerald UI + System Tray (`pystray`)**:
   - Matches `#0B0F0E` background, `#131A18` cards, and `#10B981` emerald accents; minimizes cleanly to the Windows system tray.
2. **Full Mi Band 8 Remote Control Through Nokia Phone (Wi-Fi WebSocket + USB ADB Fallback)**:
   - Auto-discovers `BandForge` on the Nokia phone over local Wi-Fi (or `adb forward tcp:8765 tcp:8765` over USB).
   - Displays live Mi Band 8 **Battery %, BLE RSSI, active `BFOS` app, Heart Rate, and Steps**.
   - Remote controls: **`Find Band (Vibrate)`**, **`DND Sync`**, **`Full-Watch Replacement Mode ON/OFF`**, **`Pinned Offline Apps Manager (10.0 KB)`**, and **`Pause BandForge / Switch to Mi Fitness`**.
   - **Direct ThinkPad Keyboard-to-Watch Typing & Reply Sender**: Type on your ThinkPad X1 Carbon keyboard to send instant ASCII replies to `BandForge Mail`, `BandForge Chat` (`Google Chat` / `Discord`), `BandForge Notes` (`Gnotes` + `Offline`), or `BandForge Tasks` straight onto your Mi Band 8.
3. **1-Click `.bin` Builder, Validator & OTA Flasher + `.mp4` to `160x90` RGB565 Converter**:
   - Drag-and-drop any `.bin` file (or trigger `node watch-os/tools/repack.js` with 1 click), verify `638,121` bytes + `0x1234A55A` header + zero `0x00` bytes in `0x2CF56`–`0x2F6BD`, and push it straight to the Nokia phone -> Mi Band 8 over BLE.
   - Drop any `.mp4` video clip to convert it into `160x90` raw RGB565 frames (`28,800` bytes/frame) and push it to the watch's offline `BandForge Football` Goal Replays.
4. **Built-in `BandForge AI` Chat Panel (Gemini API)**:
   - Interactive chat panel on ThinkPad with 1-click **`[Push Summary to Watch]`** (formatted in pure ASCII for `BandForge AI` on `BFOS`) and **`[Save to Gnotes]`**.
5. **`ThinkPad Build Watcher` (`bfwatch` CLI + Auto-Process Monitor)**:
   - Monitors active Gradle (`./gradlew`), Node (`repack.js`), OpenCode, and custom tasks; streams live progress bars (`APK Build [||||||  ] 64%`) to the Mi Band 8 and triggers a double-buzz on success or triple-buzz on failure.
6. **PC Remote Receiver, Two-Way Clipboard & Windows Unlock / Auto-Lock**:
   - Executes incoming wrist commands (`Mute Mic`, `Screenshot -> Desktop`, `Open VS Code/OpenCode`, `Switch Virtual Desktop`, `Alt+Tab`, `Lock/Sleep`), syncs clipboard two-way between ThinkPad, Nokia phone, and watch, and locks Windows automatically when watch BLE RSSI drops out of range.

## 2. `web-store/` — FIREBASE SHOWCASE & DEV `.bin` STORE (`bandforge-47576`)
Ensure `BandForge/web-store/` (`firebase.json`, `firestore.rules`, `storage.rules`, `public/index.html`, `public/styles.css`, `public/app.js`) is wired to:
```javascript
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyA1plFouJxHdnch6SKJ2wT654CKrfC3B3k",
  authDomain: "bandforge-47576.firebaseapp.com",
  projectId: "bandforge-47576",
  storageBucket: "bandforge-47576.firebasestorage.app",
  messagingSenderId: "547568996265",
  appId: "1:547568996265:web:62aa207db5ae7412097eb8"
};
```
- Uses full `BandForge` naming (`BandForge Islam`, `BandForge Mail`, `BandForge Chat`, `BandForge Tasks`, `BandForge Notes`, `BandForge Calendar`, `BandForge Music`, `BandForge Weather`, `BandForge Football`, `BandForge Camera`, `BandForge Maps`, `BandForge Auth`, `BandForge Focus`, `BandForge Vault`, `BandForge Reader`, `BandForge AI`, `BandForge Universal Remote`, `BandForge Games Arcade`, `BandForge Desktop`, `BandForge Store`).
- Includes client-side binary integrity validator (`0x1234A55A`, exact `638,121` bytes, zero `0x00` bytes in `0x2CF56`–`0x2F6BD`, intact trailer at `0x2F6BD`).

## 3. MANDATORY END-TO-END VERIFICATION CHECKLIST
Before reporting completion:
1. Run `node watch-os/tools/repack.js` -> verify `bandforge_os.bin`, `clicker20.bin`, and `salah_dublin.bin` are ALL exact `638,121` bytes, magic `0x1234A55A`, ZERO `0x00` bytes in `0x2CF56`–`0x2F6BD`, and `bandforge_os.bin` is copied to `android-app/app/src/main/assets/bandforge_os.bin`.
2. Run `./gradlew assembleDebug` in `BandForge/android-app` -> fix any Kotlin/Compose compile errors until `BUILD SUCCESSFUL`.
3. Run `./gradlew signingReport` and print the debug `SHA-1` fingerprint clearly.
4. Verify `desktop-app/bandforge_desktop.py` syntax (`python -m py_compile desktop-app/bandforge_desktop.py`) and ensure `build_exe.bat` is ready.
