# BandForge PC Bridge — `desktop-bridge/bandforge_pc_agent.py`

Single-file, production-oriented LAN agent for the BandForge v1.0 companion app.  
Exposes an **authenticated WebSocket command channel** and an **HTTP health/status API**.  
All optional integrations (pycaw, psutil, pyatv, zeroconf, pystray) are detected at runtime and **never faked** — missing capabilities return structured `{"ok": false, "error": ...}` replies.

---

## Quick Start

```bash
# 1. Install optional dependencies (choose what you need)
pip install -r requirements.txt

# 2. Copy and edit the example config
cp config.example.json config.json
# edit config.json: set `token` and `confirmation_token` to different 32+ character secrets

# 3. Run
python bandforge_pc_agent.py --config config.json
```

Defaults:
- **WebSocket**: `ws://0.0.0.0:8790/ws` (Bearer auth, protocol `bandforge.v1`)
- **HTTP**:    `http://0.0.0.0:8791` (Bearer auth)

---

## CLI Flags

| Flag | Description |
|------|-------------|
| `--config PATH` | JSON config file (see `config.example.json`) |
| `--token TOKEN` | Bearer token override (min 16 chars; prefer 32+) |
| `--host HOST` | Bind address override (default `0.0.0.0`; use `127.0.0.1` for localhost-only) |
| `--port PORT` | WebSocket port override (default `8790`) |
| `--http-port PORT` | HTTP port override (default `8791`) |
| `--no-tray` | Disable the pystray system-tray icon |
| `--selftest` | Run full self-test and exit (non-zero on failure) |
| `--log-level LEVEL` | `DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL` |
| `--version` | Show version and exit |

---

## Configuration (`config.json`)

```json
{
  "host": "0.0.0.0",
  "ws_port": 8790,
  "http_port": 8791,
  "token": "YOUR_BEARER_TOKEN_32_CHARS_MIN",
  "confirmation_token": "DIFFERENT_CONFIRM_TOKEN_32_CHARS",
  "stats_interval_s": 1.0,
  "max_ws_clients": 16,
  "log_level": "INFO",
  "tray": true,
  "advertise_mdns": false,
  "mdns_service_name": "BandForge Bridge",
  "allowed_origins": [],
  "allow_browser_origins": false,
  "allow_power_commands": true,
  "url_allow_hosts": [],
  "scripts": {
    "script_name": {
      "path": "absolute_or_relative_path",
      "interpreter": ["cmd.exe", "/c"],
      "args": [],
      "allow_args": false,
      "timeout_s": 30,
      "cwd": null,
      "env": {},
      "description": "Human readable"
    }
  },
  "state_dir": null,
  "apple_tv": {
    "enabled": true,
    "default_identifier": null
  }
}
```

**Security notes**
- `token` and `confirmation_token` **must differ**. Both default to ephemeral generated secrets (logged at `WARNING`).
- Use environment variables `BANDFORGE_TOKEN` / `BANDFORGE_CONFIRMATION_TOKEN` for stable secrets.
- Bind to `127.0.0.1` with `--host` if you don't need LAN access.
- `url_allow_hosts` supports exact matches and `*.domain.tld` wildcards.
- Scripts are **allow-listed by name only**; absolute path is validated at startup and before every run.

---

## JSON Protocol (WebSocket & HTTP)

### Transport
- **WebSocket**: `ws://host:8790/ws` — persistent channel + 1 Hz stats broadcast
- **HTTP**:    `http://host:8791` — request/response, same command envelope
- **Auth**:    `Authorization: Bearer <token>` header (or `X-BandForge-Token`)

### Hello Frame (WebSocket only)
```json
{
  "type": "hello",
  "protocol": "bandforge.v1",
  "version": "1.0.0",
  "server_id": "bdf-a1b2c3d4e5f6",
  "client_id": "ws-x9y8z7w6v5u4",
  "ts": 1700000000123,
  "iso": "2023-11-14T12:00:00.123Z",
  "stats_interval_s": 1.0,
  "commands": ["volume.get", "volume.set", "..."],
  "capabilities": { ... },
  "host": { ... },
  "authentication": "bearer",
  "confirmation_required": true,
  "max_message_bytes": 262144
}
```

### Command Request (both WS & HTTP)
```json
{
  "type": "command",
  "id": "req-123",
  "command": "volume.set",
  "args": { "level": 50 }
}
```

### Command Response
```json
{
  "type": "result",
  "id": "req-123",
  "ok": true,
  "command": "volume.set",
  "result": { "level": 50, "muted": false, "source": "pycaw" },
  "ts": 1700000001234
}
```

### Error Response
```json
{
  "type": "result",
  "id": "req-123",
  "ok": false,
  "command": "volume.set",
  "error": {
    "code": "invalid_args",
    "message": "level must be between 0 and 100",
    "details": { ... }
  },
  "ts": 1700000001234
}
```

### Stats Broadcast (WebSocket only, ~1 Hz)
```json
{
  "type": "stats",
  "ts": 1700000001000,
  "iso": "2023-11-14T12:00:01.000Z",
  "seq": 42,
  "cpu": { "available": true, "percent": 12.3, "logical_cores": 12, "physical_cores": 6, "source": "psutil" },
  "ram": { "available": true, "used_bytes": 8589934592, "total_bytes": 34359738368, "available_bytes": 25769803776, "percent": 25.0, "source": "psutil" },
  "gpu": { "available": true, "reason": null, "name": "NVIDIA GeForce RTX 3080", "utilization_percent": 5.0, "memory_used_bytes": 1073741824, "memory_total_bytes": 10737418240, "temperature_c": 42.0, "source": "nvidia-smi", "devices": [ ... ] },
  "battery": { "available": true, "reason": null, "percent": 87, "plugged": true, "seconds_left": null },
  "uptime_s": 123456,
  "active_window": { "available": true, "reason": null, "title": "BandForge Bridge - Visual Studio Code", "app": "Code.exe" },
  "host": { "hostname": "DESKTOP-ABC", "platform": "Windows", ... },
  "bridge": { "version": "1.0.0", "protocol": "bandforge.v1", "server_id": "...", "clients": 1, "stats_interval_s": 1.0 }
}
```

### Ping (WS & HTTP)
```json
// Request
{ "type": "command", "id": "ping-1", "command": "ping", "args": { "nonce": "abc123" } }
// Response
{ "type": "result", "id": "ping-1", "ok": true, "command": "ping", "result": { "pong": true, "nonce": "abc123", "server_time": "...", "server_id": "...", "uptime_s": 1234 }, "ts": ... }
```

---

## Canonical Commands

| Command | Args | Description |
|---------|------|-------------|
| `volume.get` | `{}` | Read current volume level & mute state |
| `volume.set` | `{ "level": 0..100 }` | Set master volume |
| `volume.up` | `{ "step": 5 }` | Increase volume (unmutes if muted) |
| `volume.down` | `{ "step": 5 }` | Decrease volume |
| `volume.mute` | `{ "muted": true/false }` | Toggle or set mute (omit to toggle) |
| `mic.get` | `{}` | Read microphone mute state |
| `mic.mute` | `{ "muted": true/false }` | Toggle or set mic mute (omit to toggle) |
| `media.play_pause` | `{}` | Play/pause media |
| `media.next` | `{}` | Next track |
| `media.previous` | `{}` | Previous track |
| `media.stop` | `{}` | Stop media |
| `system.lock` | `{}` | Lock the workstation |
| `open_url` | `{ "url": "https://..." }` | Open URL in default browser (host allow-list enforced) |
| `script.run` | `{ "name": "script_name", "args": [] }` | Run allow-listed script |
| `scripts.list` | `{}` | List allow-listed scripts |
| `system.shutdown` | `{ "confirm": "CONFIRM_TOKEN", "delay_s": 0 }` | Shutdown (confirmation token required) |
| `system.restart` | `{ "confirm": "CONFIRM_TOKEN", "delay_s": 0 }` | Restart (confirmation token required) |
| `stats.get` | `{}` | One-shot live stats snapshot |
| `system.info` | `{}` | Full bridge info, config, capabilities |
| `system.capabilities` | `{}` | Platform capabilities + integrations |
| `integrations.status` | `{}` | Optional integration availability |
| `appletv.scan` | `{ "timeout_s": 5 }` | Discover Apple TVs on LAN |
| `appletv.pair.begin` | `{ "identifier": "optional", "protocol": "Companion" }` | Start pairing |
| `appletv.pair.finish` | `{ "session_id": "...", "pin": "1234" }` | Complete pairing |
| `appletv.pair.cancel` | `{ "session_id": "..." }` | Cancel pairing |
| `appletv.remote` | `{ "identifier": "optional", "command": "up", "args": {} }` | Send remote command |
| `appletv.power` | `{ "identifier": "optional", "action": "turn_on" }` | Power control |
| `discovery.mdns` | `{ "service_type": "_bandforge._tcp.local.", "timeout_s": 3 }` | Browse mDNS services |

**Aliases** (auto-resolved): `volume_up`, `volume_down`, `volume_mute`, `mic_toggle`, `media_prev`, `lock`, `open`, `run_script`, `list_scripts`, `shutdown`, `restart`, `stats`, `appletv`, `discover`.

---

## HTTP Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/` | API index with endpoint list |
| `GET` | `/health` | Liveness: uptime, client count, server status |
| `GET` | `/status` | System info + one live stats snapshot |
| `GET` | `/capabilities` | Platform capabilities & integration status |
| `POST` | `/command` | Execute a command (same envelope as WS) |

**All HTTP endpoints require Bearer auth** (401 if missing/invalid, 429 if throttled).

---

## Platform Capabilities

| Feature | Windows | macOS | Linux |
|---------|---------|-------|-------|
| Volume (master) | ✅ pycaw / CoreAudio | ✅ osascript | ✅ pactl / wpctl / amixer |
| Microphone mute | ✅ pycaw / CoreAudio | ✅ osascript | ✅ pactl / wpctl / amixer |
| Media keys | ✅ keybd_event | ✅ System Events | ✅ playerctl |
| Lock screen | ✅ LockWorkStation | ✅ CGSession / pmset | ✅ loginctl / xdg-screensaver |
| Open URL | ✅ os.startfile | ✅ open | ✅ xdg-open |
| Power (shutdown/restart) | ✅ shutdown.exe | ✅ shutdown / osascript | ✅ systemctl / shutdown |
| Active window title | ✅ GetForegroundWindow | ✅ System Events | ⚠️ xdotool / wmctrl (X11 only) |
| CPU / RAM / Battery / Uptime | ✅ psutil / Win32 | ✅ psutil / sysctl | ✅ psutil / /proc / sysfs |
| GPU | ✅ nvidia-smi / WMI | ✅ system_profiler | ✅ nvidia-smi / DRM sysfs |

⚠️ **macOS**: Media keys, Apple TV remote, and `active_window` require **Accessibility permission** for the terminal/app running the bridge.  
⚠️ **Linux (Wayland)**: Active window title is unavailable without a portal.

---

## Optional Integrations

| Integration | Package | Purpose |
|-------------|---------|---------|
| **pycaw** | `pycaw` | Preferred Windows audio (volume/mic) |
| **psutil** | `psutil` | CPU, RAM, battery, uptime (all platforms) |
| **pyatv** | `pyatv` | Apple TV discovery, pairing, remote, power |
| **zeroconf** | `zeroconf` | mDNS service advertisement & discovery |
| **pystray** | `pystray` + `Pillow` | System tray icon with connection info & quit |

All are **detected at runtime**. Missing integrations return honest `{"available": false, "reason": "..."}` in capabilities/status responses.

---

## Self-Test (`--selftest`)

```bash
python bandforge_pc_agent.py --selftest
```

Exercises and validates:
1. **Volume read/write** (restores original level)
2. **Stats collection** (CPU, RAM, GPU, battery, uptime, active window)
3. **HTTP `/health`** (200 OK, auth required)
4. **HTTP auth** (401 without token)
5. **WebSocket round-trip** (hello → ping → pong)
6. **WebSocket stats broadcast** (observes ≥1 stats frame)

Exits **non-zero** with diagnostics if any required check fails. Optional diagnostics (GPU, battery, mic, integrations) are reported but don't fail the test.

---

## Build a Windows EXE (PyInstaller)

The bridge can be bundled into a single console executable, `dist\BandForgePC.exe`, using the included spec file.

**Prerequisites**
- Windows with Python 3.10–3.13 on PATH (`py` launcher or `python`). PyInstaller wheels can lag brand-new Python releases, so a stable 3.12/3.13 interpreter is the safest choice.
- PyInstaller: `py -m pip install "pyinstaller>=6.0"` (one-time), or let the build script install it with `-InstallDeps`.

**Build from PowerShell**

```powershell
cd BandForge\desktop-bridge
py -m pip install "pyinstaller>=6.0"   # one-time; skip if already installed
.\build_exe.ps1
```

**Build from cmd.exe**

```bat
cd /d C:\Users\ridwa\Documents\Github\repo\BandForge\desktop-bridge
build_exe.bat
```

Both scripts:
1. Locate the Python interpreter and print its version.
2. Verify PyInstaller is importable. If it is missing they stop with `BUILD FAILED: PyInstaller is not installed ...` and exit non-zero. Pass `-InstallDeps` to install it automatically (requires network access).
3. Run `python -m py_compile bandforge_pc_agent.py` as a syntax gate.
4. Run PyInstaller against `bandforge_pc_agent.spec` with `--noconfirm --clean`.
5. Assert `dist\BandForgePC.exe` exists and that `BandForgePC.exe --version` exits 0 before reporting success.

Nothing is ever reported as a successful build unless the EXE was actually produced and runs.

**Output path**

```
desktop-bridge\dist\BandForgePC.exe   (single file, console subsystem)
```

**About the spec (`bandforge_pc_agent.spec`)**

- Onefile layout: `a.binaries`/`a.datas` are packed straight into the EXE, no `COLLECT` step.
- Optional packages are collected **only when installed on the build machine**: `psutil`, `pycaw`, `comtypes`, `zeroconf`, `pystray`, `PIL`, `pyatv`. Missing ones are skipped with a `[bandforge.spec] optional package not installed, skipping: ...` notice and never fail the build.
- Because the EXE bundles whatever was present at build time, optional integrations are still **detected at runtime** inside the EXE. Anything not bundled simply reports `{"available": false, "reason": ...}` exactly like the script — no fake success.
- `config.example.json` and `README.md` are intentionally not embedded; the runtime never reads them.

**First run of the EXE**

The EXE is not preconfigured — it still needs a config file with a strong token (or `--token`/`--host`/`--port` overrides):

```powershell
Copy-Item config.example.json config.json   # then edit token + confirmation_token
.\dist\BandForgePC.exe --config .\config.json
.\dist\BandForgePC.exe --selftest           # optional six-check verification
```

Build artifacts (`build/`, `dist/`, `__pycache__/`, `*.spec.bak`) are ignored by `desktop-bridge/.gitignore` and must not be committed.

---

## System Tray (pystray)

If `pystray` + `Pillow` are installed and `tray: true` in config:
- Icon shows in system tray (Windows/macOS/Linux X11)
- Menu: **Show connection info** (prints WS/HTTP URLs + token hint to log) | **Quit** (graceful shutdown)
- Disable with `--no-tray` or `"tray": false` in config.

---

## mDNS/Zeroconf Advertisement

Enable with `"advertise_mdns": true`. Advertises:
- Service type: `_bandforge._tcp.local.`
- Properties: `version`, `protocol`, `path`, `http_port`, `auth`
- Discover with `discovery.mdns` command or standard tools (`dns-sd -B _bandforge._tcp.local.`)

---

## Apple TV (pyatv)

1. Enable in config: `"apple_tv": { "enabled": true }`
2. Discover: `appletv.scan`
3. Pair: `appletv.pair.begin` → `appletv.pair.finish` (PIN shown on TV)
4. Control: `appletv.remote`, `appletv.power`
5. Credentials persisted to `<state_dir>/appletv_credentials.json` (mode 0600)

**Protocols**: `Companion` (default, full remote), `MRP`, `AirPlay`, `RAOP`.

---

## Allow-Listed Scripts

Define in config under `scripts`. Each entry:
- `path`: absolute or relative to config file (resolved at startup)
- `interpreter`: optional list (e.g., `["cmd.exe", "/c"]`, `["python"]`)
- `args`: fixed args always passed
- `allow_args`: if `true`, client may append extra args (max 20, ≤512 chars each)
- `timeout_s`: max execution time (1–300s)
- `cwd`: working directory (default: script's parent)
- `env`: extra environment variables

**Security**: No `shell=True`. Absolute path validated. `argv` constructed from allow-list only.

---

## Graceful Shutdown

- `SIGINT` / `SIGTERM` → stops servers, closes WS clients (code 1001), stops stats/mDNS/tray, exits 0.
- Second signal → force exit (130).
- Tray menu **Quit** → same graceful path.

---

## Security Checklist

- [ ] Set strong, unique `token` and `confirmation_token` (32+ chars, not placeholders)
- [ ] Bind to `127.0.0.1` if LAN access not needed
- [ ] Restrict port with host firewall
- [ ] Review `url_allow_hosts` — only allow trusted domains
- [ ] Audit `scripts` allow-list — only trusted, tested scripts
- [ ] Keep `allow_power_commands: false` unless shutdown/restart is required
- [ ] Run with least-privilege user (not Administrator/root)

---

## Files

```
desktop-bridge/
├── bandforge_pc_agent.py     # Single entry point (all code)
├── bandforge_pc_agent.spec   # PyInstaller spec (single-file Windows EXE)
├── build_exe.ps1             # Build script (PowerShell): verify + build + verify
├── build_exe.bat             # Build script (cmd.exe wrapper around build_exe.ps1)
├── requirements.txt          # Optional runtime deps + commented build extra
├── config.example.json       # Template (no secrets)
├── .gitignore                # Ignores build/, dist/, __pycache__/, *.spec.bak
└── README.md                 # This file
```

---

## License

Part of BandForge v1.0 (`BDF` / `BDFOS`). Internal use.