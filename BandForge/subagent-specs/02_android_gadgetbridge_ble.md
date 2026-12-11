# SUBAGENT 2 SPECIFICATION — `android-app/` REAL GADGETBRIDGE CONNECTION CORE & BLE ENGINE

## 1. ROOT CAUSE OF PREVIOUS BLE FAILURE (MUST FIX COMPLETELY)
Earlier, clicking "Connect" in the Android app silently did nothing because:
1. Android 12+ (`API 31+`) runtime permissions (`BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`) were never requested before calling `startScan()` / `connectGatt()`.
2. The BLE layer used a shallow stub instead of **Gadgetbridge's real Xiaomi Mi Band 8 (`miwear.watch.m66gl` / Xiaomi Vela) protocol** (`nodomain.freeyourgadget.gadgetbridge.service.devices.xiaomi.miwear`).

## 2. MANDATORY GADGETBRIDGE MI BAND 8 PROTOCOL IMPLEMENTATION (`ble/`)
Implement a rock-solid, Gadgetbridge-derived Xiaomi Mi Band 8 (`miwear.watch.m66gl`) BLE stack in `com.bandforge.app.ble`:
1. **Runtime Permission & Bluetooth Adapter Gate (`BlePermissionHelper.kt`)**:
   - Explicitly request `Manifest.permission.BLUETOOTH_SCAN`, `Manifest.permission.BLUETOOTH_CONNECT`, and `Manifest.permission.POST_NOTIFICATIONS` on Android 12+ (`Build.VERSION.SDK_INT >= 31`), and `Manifest.permission.ACCESS_FINE_LOCATION` on Android 11 and below.
   - Check `BluetoothAdapter.isEnabled`; expose an `"Enable Bluetooth"` intent action if disabled.
   - Never silently swallow `SecurityException`—always emit clear UI states.
2. **Live Mi Band 8 BLE Scanner & Bonded Device Discovery (`BleDeviceScanner.kt`)**:
   - Combine `bluetoothAdapter.bondedDevices` and `bluetoothLeScanner.startScan(...)` (`SCAN_MODE_LOW_LATENCY`).
   - Surface all nearby/bonded Mi Band 8 watches (`D0:62:2C:2F:CE:3E`, names matching `Xiaomi Smart Band 8`, `Mi Band 8`, `M66`, or Xiaomi `0xFE95` service data) with **Device Name**, **MAC Address**, and **Live RSSI (`dBm`)**.
   - Also support a `"Show All BLE Devices"` toggle and direct MAC connection via `bluetoothAdapter.getRemoteDevice(mac.uppercase())` (`BluetoothDevice.TRANSPORT_LE`) so even a sleeping band connects immediately.
3. **Real Gadgetbridge Xiaomi Vela / Mi Band 8 Auth & GATT Core (`MiBand8Support.kt` & `BleConnectionManager.kt`)**:
   - Port Gadgetbridge's exact **MiWear / Xiaomi Vela (`miwear.watch.m66gl`)** GATT service & characteristic discovery (`0000fe95-0000-1000-8000-00805f9b34fb` Mi Service, MiWear Protobuf command/auth/mass-data characteristics `0x0051` / `0x0052` / `0x0010` / `0x0017`, and `0x2902` CCCD notification descriptors).
   - Negotiate `requestMtu(512)` immediately on `onConnectionStateChange(STATE_CONNECTED)`.
   - Implement Gadgetbridge's **16-byte Auth Key (`32-hex-char` -> `16-byte ByteArray`) ECDH / HMAC-SHA256 challenge-response handshake** so entering `D0:62:2C:2F:CE:3E` + `6e6a6bb33dd2dd9c8f3a4950c58e9e60` authenticates cleanly on real Mi Band 8 hardware.
   - Implement Gadgetbridge's **MiWear Watchface / Firmware Mass-Data Chunked `.bin` Uploader** (header packet + CRC32 + sequential chunk packets + watch ACK flow control + live `0%–100%` progress `StateFlow`).
   - Implement **Real-Time Bi-Directional Command Packets (`<100ms`)** for:
     - Live text typing relay (Typing Manager -> watch reply box)
     - Music metadata, scrubber & dual-volume control
     - Remote D-Pad / media / PC commands
     - Camera shutter / video toggle & `160x120` RGB565 viewfinder frames
     - Find Band vibration, DND sync, and battery/HR/steps telemetry reads
   - **Auto-Install `bandforge_os.bin` on First Pair**: Automatically flashes bundled `assets/bandforge_os.bin` right after the first successful Auth Key handshake (with progress bar & option to re-flash anytime).
   - **`disconnectForMiFitness()`**: Cleanly disconnects GATT so official Mi Fitness can connect anytime without uninstalling BandForge.
   - **Human-Readable Diagnostics**: Expose `StateFlow<ConnectionUiState>` with exact status messages (`"Requesting Bluetooth permissions..."`, `"Connecting to D0:62:2C:2F:CE:3E..."`, `"Discovering MiWear GATT services..."`, `"Authenticating 16-byte Auth Key..."`, `"Flashing bandforge_os.bin (42%)..."`, `"Connected (Battery: 88%)"`, or `"GATT Error 133: Force-close Mi Fitness/Gadgetbridge and tap Retry"`).
4. **Universal Auth Key & Log Parser (`MiFitnessLogParser.kt`)**:
   - Parses:
     1. Exported **Mi Fitness 10-tap logo `.log` / `.txt` / `.zip`** files (`ZipInputStream`).
     2. Pasted output from **`xiaomi-cloud-tokens-extractor`** (`TOKEN:\s*([0-9a-fA-F]{32})`, `MAC:\s*([0-9a-fA-F:]{17})`).
     3. Direct 32-char hex Auth Key input with live validation.
5. **Base85+LZSS Compatible `.bin` Byte-Patcher (`BinSlotPatcher.kt`)**:
   - Must match `watch-os/tools/repack.js`! Never overwrite the Base85+LZSS loader in `bandforge_os.bin`—either encode updated JSON payloads using the exact same Base85+LZSS format or patch dedicated JSON/asset data regions while enforcing `size == 638,121`, magic `0x1234A55A`, **zero `0x00` bytes in `0x2CF56`–`0x2F6BD`**, and intact trailer at `0x2F6BD`.
