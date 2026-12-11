#!/usr/bin/env python3
"""
BandForge Desktop -- Windows command centre for the Nokia phone and Mi Band 8.

The application talks to the BandForge Android app over local Wi-Fi (HTTP +
WebSocket, discovered with UDP broadcast, mDNS, or a /24 probe) and falls back to
USB through ``adb forward tcp:8765 tcp:8765``.  Everything the watch can do is
reachable from one window: live battery / RSSI / heart rate / steps telemetry,
Find Band, DND, Full-Watch Replacement Mode, the 10.0 KB pinned-app budget,
ThinkPad keyboard replies for BandForge Mail / Chat / Notes / Tasks, a 638,121
byte bundle builder and validator, OTA delivery, MP4 to 160x90 RGB565 frame
conversion, a Gemini-backed BandForge AI panel, a build watcher that streams
progress bars to the watch, a PC remote receiver, two-way clipboard sync and
Windows lock / auto-lock.

Run ``python bandforge_desktop.py --selftest`` for a headless contract check.
"""

from __future__ import annotations

import argparse
import base64
import ctypes
import datetime as dt
import hashlib
import http.server
import io
import json
import os
import queue
import re
import shlex
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import traceback
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, fields
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

try:  # CustomTkinter is preferred; the Tkinter kit is the supported fallback.
    import customtkinter as ctk  # type: ignore
except Exception:  # pragma: no cover - exercised on machines without the wheel
    ctk = None

try:
    import tkinter as tk
    from tkinter import filedialog, messagebox
except Exception:  # pragma: no cover - headless hosts without Tk
    tk = None
    filedialog = None
    messagebox = None

try:
    from PIL import Image, ImageDraw, ImageGrab
except Exception:  # pragma: no cover - Pillow is optional at runtime
    Image = None
    ImageDraw = None
    ImageGrab = None

try:
    import pystray
except Exception:  # pragma: no cover - tray is optional
    pystray = None

try:
    import psutil
except Exception:  # pragma: no cover - psutil is optional
    psutil = None

try:
    import pyperclip
except Exception:  # pragma: no cover - clipboard falls back to win32
    pyperclip = None

# ---------------------------------------------------------------------------
# Brand and binary contract
# ---------------------------------------------------------------------------

APP_NAME = "BandForge Desktop"
APP_VERSION = "1.0.0"
BRAND = "BandForge"
WATCH_SUITE = "BFOS"

OBSIDIAN = "#0B0F0E"
CARD = "#131A18"
CARD_ALT = "#18221F"
BORDER = "#26332F"
EMERALD = "#10B981"
EMERALD_BRIGHT = "#34D399"
EMERALD_DARK = "#0B7A57"
GOLD = "#F59E0B"
DANGER = "#EF4444"
TEXT = "#E7F3EF"
MUTED = "#8AA098"
INK = "#04110C"

BIN_SIZE = 638121
BIN_MAGIC = 0x1234A55A
BIN_SLOT_START = 0x2CF56
BIN_SLOT_END = 0x2F6BD
BIN_TRAILER = 0x2F6BD
BIN_TRAILER_BYTES = b"\x44\x1e\x00"
BIN_SLOT_BYTES = BIN_SLOT_END - BIN_SLOT_START

VIDEO_WIDTH = 160
VIDEO_HEIGHT = 90
FRAME_BYTES = VIDEO_WIDTH * VIDEO_HEIGHT * 2  # 28,800 bytes per RGB565 frame
PINNED_BUDGET = 10 * 1024  # 10.0 KB pinned offline-app budget

DEFAULT_API_PORT = 8765
FALLBACK_API_PORTS = (8765, 8787)
DISCOVERY_MAGIC = "BANDFORGE_DISCOVER_V1"
DISCOVERY_REPLY = "BANDFORGE_PHONE_V1"

GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
CONFIG_ENV = "BANDFORGE_DESKTOP_CONFIG"
REPO_ENV = "BANDFORGE_REPO"

APPLET_NAMES = (
    "BandForge Islam",
    "BandForge Mail",
    "BandForge Chat",
    "BandForge Tasks",
    "BandForge Notes",
    "BandForge Calendar",
    "BandForge Music",
    "BandForge Weather",
    "BandForge Football",
    "BandForge Camera",
    "BandForge Maps",
    "BandForge Auth",
    "BandForge Focus",
    "BandForge Vault",
    "BandForge Reader",
    "BandForge AI",
    "BandForge Universal Remote",
    "BandForge Games Arcade",
    "BandForge Desktop",
    "BandForge Store",
)

PINNABLE_APPS: Tuple[Tuple[str, int], ...] = (
    ("BandForge Mail", 1382),
    ("BandForge Chat", 1544),
    ("BandForge Tasks", 1126),
    ("BandForge Notes", 1214),
    ("BandForge Calendar", 1332),
    ("BandForge Music", 1668),
    ("BandForge Weather", 1846),
    ("BandForge Islam", 2452),
    ("BandForge Football", 972),
    ("BandForge Camera", 1512),
    ("BandForge Maps", 1988),
    ("BandForge Auth", 864),
    ("BandForge Focus", 648),
    ("BandForge Vault", 806),
    ("BandForge Reader", 1638),
    ("BandForge AI", 2074),
    ("BandForge Universal Remote", 1024),
    ("BandForge Games Arcade", 2288),
    ("BandForge Store", 1188),
)

TYPING_TARGETS = (
    "BandForge Mail",
    "BandForge Chat",
    "BandForge Notes",
    "BandForge Tasks",
)

BUILD_PATTERNS = (
    "gradlew",
    "gradle",
    "repack.js",
    "opencode",
    "assembleDebug",
    "assembleRelease",
    "npm",
    "node",
    "pyinstaller",
)

# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

_FOLD_MAP = str.maketrans(
    {
        "\u2018": "'",
        "\u2019": "'",
        "\u201a": "'",
        "\u201b": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u201e": '"',
        "\u2013": "-",
        "\u2014": "-",
        "\u2212": "-",
        "\u2022": "*",
        "\u2026": "...",
        "\u20ac": "EUR",
        "\u00a3": "GBP",
        "\u2192": "->",
        "\u2190": "<-",
        "\u2713": "[x]",
        "\u2714": "[x]",
        "\u2717": "[ ]",
        "\u00d7": "x",
        "\u00b0": " deg",
    }
)


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def watch_ascii(text: Any, limit: int = 160, keep_newlines: bool = False) -> str:
    """Fold arbitrary Unicode into pure printable ASCII for watch font 4163."""
    value = unicodedata.normalize("NFKD", str(text or ""))
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    value = value.translate(_FOLD_MAP)
    if keep_newlines:
        cleaned = "".join(ch for ch in value if ch in "\n\t" or 0x20 <= ord(ch) <= 0x7E)
        cleaned = "\n".join(line.rstrip() for line in cleaned.replace("\r", "").split("\n"))
    else:
        cleaned = "".join(" " if ch in "\r\n\t" else ch for ch in value if 0x20 <= ord(ch) <= 0x7E or ch in "\r\n\t")
    cleaned = re.sub(r"[ ]{2,}", " ", cleaned).strip()
    return cleaned[: max(0, int(limit))]


def wrap_watch_text(text: Any, width: int = 28, max_lines: int = 12) -> List[str]:
    body = watch_ascii(text, limit=4000, keep_newlines=True)
    lines: List[str] = []
    for paragraph in body.split("\n"):
        if not paragraph.strip():
            if lines:
                lines.append("")
            continue
        lines.extend(textwrap.wrap(paragraph, width=max(8, width)) or [""])
    if len(lines) > max_lines:
        clipped = lines[:max_lines]
        clipped[-1] = (clipped[-1][: max(1, width - 3)] + "...").strip()
        lines = clipped
    return lines


def human_bytes(value: Optional[int]) -> str:
    if value is None:
        return "--"
    size = float(max(0, int(value)))
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024.0 or unit == "TB":
            return f"{size:.1f} {unit}" if unit != "B" else f"{int(size)} B"
        size /= 1024.0
    return f"{size:.1f} TB"


def safe_int(value: Any, default: Optional[int] = None) -> Optional[int]:
    try:
        if value is None or value == "":
            return default
        return int(float(value))
    except (TypeError, ValueError):
        return default


def safe_bool(value: Any, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    if isinstance(value, (int, float)):
        return bool(value)
    text = str(value).strip().lower()
    if text in ("1", "true", "yes", "on", "connected", "ready"):
        return True
    if text in ("0", "false", "no", "off", "disconnected"):
        return False
    return default


def find_repo_root(start: Optional[Path] = None) -> Path:
    override = os.environ.get(REPO_ENV)
    if override:
        candidate = Path(override).expanduser().resolve()
        if candidate.exists():
            return candidate
    anchors: List[Path] = []
    if start is not None:
        anchors.append(Path(start).resolve())
    anchors.extend([Path(__file__).resolve().parent.parent, Path.cwd().resolve()])
    for anchor in anchors:
        for candidate in (anchor, *anchor.parents):
            if (candidate / "check-repo.js").exists() or (candidate / "watch-os").is_dir():
                return candidate
    return Path(__file__).resolve().parent.parent


def app_data_dir() -> Path:
    base = os.environ.get("APPDATA")
    if base:
        return Path(base) / "BandForge"
    return Path.home() / ".bandforge"


def config_path() -> Path:
    override = os.environ.get(CONFIG_ENV)
    if override:
        return Path(override).expanduser()
    return app_data_dir() / "desktop.json"


def _coerce_fields(target: Any, data: Dict[str, Any]) -> None:
    known = {item.name: item for item in fields(target)}
    for key, value in (data or {}).items():
        if key not in known:
            continue
        current = getattr(target, key)
        try:
            if isinstance(current, bool):
                setattr(target, key, safe_bool(value, current))
            elif isinstance(current, int) and not isinstance(current, bool):
                parsed = safe_int(value, current)
                setattr(target, key, parsed if parsed is not None else current)
            elif isinstance(current, list):
                if isinstance(value, list):
                    setattr(target, key, [str(item) for item in value])
            elif isinstance(current, str):
                setattr(target, key, str(value))
        except Exception:
            continue


@dataclass
class Settings:
    host: str = ""
    port: int = DEFAULT_API_PORT
    api_key: str = ""
    auto_connect: bool = True
    scan_fallback: bool = True
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.0-flash"
    repo_root: str = ""
    remote_enabled: bool = False
    remote_bind: str = "127.0.0.1"
    remote_port: int = 8799
    remote_token: str = ""
    clipboard_sync: bool = True
    auto_lock: bool = False
    rssi_threshold: int = -88
    rssi_drop_seconds: int = 20
    minimize_to_tray: bool = True
    pinned_apps: List[str] = field(default_factory=lambda: ["BandForge Mail", "BandForge Notes", "BandForge Tasks"])
    dnd: bool = False
    replacement_mode: bool = False
    watch_watcher: bool = False

    @classmethod
    def load(cls) -> "Settings":
        settings = cls()
        candidates = [find_repo_root() / "desktop-app" / "config.json", config_path()]
        for candidate in candidates:
            try:
                if candidate.is_file():
                    _coerce_fields(settings, json.loads(candidate.read_text(encoding="utf-8")))
            except Exception:
                continue
        env_map = {
            "BANDFORGE_HOST": "host",
            "BANDFORGE_PORT": "port",
            "BANDFORGE_API_KEY": "api_key",
            "GEMINI_API_KEY": "gemini_api_key",
            "GEMINI_MODEL": "gemini_model",
            "BANDFORGE_REMOTE_PORT": "remote_port",
            "BANDFORGE_REMOTE_TOKEN": "remote_token",
        }
        for env_name, attr in env_map.items():
            value = os.environ.get(env_name)
            if value:
                _coerce_fields(settings, {attr: value})
        if not settings.repo_root:
            settings.repo_root = str(find_repo_root())
        return settings

    def save(self) -> Path:
        destination = config_path()
        destination.parent.mkdir(parents=True, exist_ok=True)
        payload = {item.name: getattr(self, item.name) for item in fields(self)}
        destination.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        return destination

    @property
    def repo(self) -> Path:
        return Path(self.repo_root).expanduser().resolve() if self.repo_root else find_repo_root()

    def endpoint(self) -> Optional["PhoneEndpoint"]:
        if not self.host:
            return None
        return PhoneEndpoint(self.host, self.port or DEFAULT_API_PORT, "configured", self.api_key)


def parse_port(value: Any, default: int = DEFAULT_API_PORT) -> int:
    port = safe_int(value, default)
    if port is None or not (1 <= port <= 65535):
        return default
    return int(port)


def default_status() -> Dict[str, Any]:
    return {
        "connected": False,
        "authenticated": False,
        "battery": None,
        "rssi": None,
        "heart_rate": None,
        "steps": None,
        "active_app": "",
        "os_flashed": False,
        "dnd": False,
        "replacement_mode": False,
        "address": "",
        "firmware": "",
        "updated": 0.0,
        "raw": {},
    }


def parse_status(raw: Any) -> Dict[str, Any]:
    """Normalise the phone's /api/v1/status and /ws payloads.

    The Android service has used several key spellings across builds, so every
    field accepts the documented name plus the common aliases.
    """
    status = default_status()
    if not isinstance(raw, dict):
        return status
    source = raw.get("status") if isinstance(raw.get("status"), dict) else raw
    if not isinstance(source, dict):
        return status
    telemetry = source.get("telemetry")
    if isinstance(telemetry, dict):
        merged = dict(source)
        merged.update(telemetry)
        source = merged

    status["connected"] = safe_bool(source.get("connected", source.get("isConnected")), False)
    status["authenticated"] = safe_bool(source.get("authenticated", source.get("authOk")), False)
    status["battery"] = safe_int(
        source.get("battery", source.get("batteryPercent", source.get("batteryLevel", source.get("battery_level"))))
    )
    status["rssi"] = safe_int(source.get("rssi", source.get("RSSI", source.get("signal", source.get("signalStrength")))))
    status["heart_rate"] = safe_int(
        source.get("heartRate", source.get("heart_rate", source.get("hr", source.get("bpm"))))
    )
    status["steps"] = safe_int(source.get("steps", source.get("stepCount", source.get("step_count"))))
    active = source.get("activeApp", source.get("active_app", source.get("currentApp", source.get("app", source.get("screen")))))
    status["active_app"] = str(active or "").strip()[:48]
    status["os_flashed"] = safe_bool(source.get("osFlashed", source.get("os_flashed", source.get("bdfosFlashed"))), False)
    status["dnd"] = safe_bool(source.get("dnd", source.get("doNotDisturb")), False)
    status["replacement_mode"] = safe_bool(
        source.get("replacementMode", source.get("fullWatchReplacement", source.get("replacement_mode"))), False
    )
    status["address"] = str(source.get("address", source.get("mac", source.get("deviceAddress", ""))) or "")[:32]
    status["firmware"] = str(source.get("firmware", source.get("version", source.get("watchVersion", ""))) or "")[:48]
    status["updated"] = time.time()
    status["raw"] = raw
    return status


def describe_status(status: Dict[str, Any]) -> str:
    battery = f"{status['battery']}%" if status.get("battery") is not None else "--"
    rssi = f"{status['rssi']} dBm" if status.get("rssi") is not None else "--"
    hr = f"{status['heart_rate']} BPM" if status.get("heart_rate") is not None else "--"
    steps = f"{status['steps']:,}" if status.get("steps") is not None else "--"
    app_name = status.get("active_app") or "launcher"
    return f"battery {battery} | RSSI {rssi} | HR {hr} | steps {steps} | app {app_name}"


def progress_bar(label: str, percent: int, width: int = 10) -> str:
    value = max(0, min(100, int(percent)))
    filled = int(round(width * value / 100.0))
    return f"{label} [{'|' * filled}{' ' * (width - filled)}] {value}%"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def rgb888_to_565(red: int, green: int, blue: int) -> int:
    return ((int(red) & 0xF8) << 8) | ((int(green) & 0xFC) << 3) | (int(blue) >> 3)


def rgb565_le(value: int) -> bytes:
    return struct.pack("<H", value & 0xFFFF)


def slug(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(value or "bandforge").lower()).strip("-") or "bandforge"


def open_in_explorer(path: Path) -> None:
    target = Path(path)
    if not target.exists() and target.parent.exists():
        target = target.parent
    if sys.platform == "win32":
        os.startfile(str(target))  # type: ignore[attr-defined]
    else:
        subprocess.Popen(["xdg-open", str(target)])


# ---------------------------------------------------------------------------
# Phone endpoint, HTTP and WebSocket client
# ---------------------------------------------------------------------------


class PhoneError(Exception):
    """Base error for phone communication."""


class PhoneAuthError(PhoneError):
    """The phone rejected the API key."""


@dataclass(frozen=True)
class PhoneEndpoint:
    host: str
    port: int = DEFAULT_API_PORT
    source: str = "manual"
    api_key: str = ""

    @property
    def base_url(self) -> str:
        return f"http://{self.host}:{self.port}"

    @property
    def ws_url(self) -> str:
        return f"ws://{self.host}:{self.port}/ws"

    @property
    def label(self) -> str:
        return f"{self.host}:{self.port} ({self.source})"


def http_json(
    url: str,
    method: str = "GET",
    payload: Optional[Dict[str, Any]] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 6.0,
) -> Dict[str, Any]:
    data = None
    request_headers = {
        "Accept": "application/json",
        "User-Agent": f"BandForgeDesktop/{APP_VERSION}",
    }
    if headers:
        request_headers.update({str(k): str(v) for k, v in headers.items() if v is not None})
    if payload is not None:
        data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        request_headers["Content-Type"] = "application/json; charset=utf-8"
    request = urllib.request.Request(url, data=data, headers=request_headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            code = int(response.status)
            raw = response.read()
    except urllib.error.HTTPError as exc:
        code = int(exc.code)
        raw = exc.read() if hasattr(exc, "read") else b""
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise PhoneError(f"Cannot reach {url}: {exc}") from exc
    text = raw.decode("utf-8", "replace").strip()
    if code in (401, 403):
        raise PhoneAuthError(f"Phone rejected the API key (HTTP {code}).")
    if code >= 400:
        raise PhoneError(f"HTTP {code} from {urllib.parse.urlparse(url).path}: {text[:200]}")
    if not text:
        return {}
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return {"raw": text}
    return parsed if isinstance(parsed, dict) else {"value": parsed}


def ws_accept_key(client_key: str) -> str:
    digest = hashlib.sha1((client_key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
    return base64.b64encode(digest).decode("ascii")


def ws_build_frame(opcode: int, payload: bytes, mask: bool = True) -> bytes:
    header = bytearray()
    header.append(0x80 | (opcode & 0x0F))
    length = len(payload)
    mask_bit = 0x80 if mask else 0
    if length < 126:
        header.append(mask_bit | length)
    elif length < 65536:
        header.append(mask_bit | 126)
        header.extend(struct.pack(">H", length))
    else:
        header.append(mask_bit | 127)
        header.extend(struct.pack(">Q", length))
    if not mask:
        return bytes(header) + payload
    key = os.urandom(4)
    header.extend(key)
    masked = bytes(byte ^ key[index % 4] for index, byte in enumerate(payload))
    return bytes(header) + masked


def ws_read_exact(sock: socket.socket, count: int) -> bytes:
    chunks = bytearray()
    while len(chunks) < count:
        chunk = sock.recv(count - len(chunks))
        if not chunk:
            raise PhoneError("WebSocket closed by the phone.")
        chunks.extend(chunk)
    return bytes(chunks)


def ws_read_frame(sock: socket.socket) -> Tuple[int, bytes]:
    first = ws_read_exact(sock, 2)
    opcode = first[0] & 0x0F
    masked = bool(first[1] & 0x80)
    length = first[1] & 0x7F
    if length == 126:
        length = struct.unpack(">H", ws_read_exact(sock, 2))[0]
    elif length == 127:
        length = struct.unpack(">Q", ws_read_exact(sock, 8))[0]
    key = ws_read_exact(sock, 4) if masked else b""
    payload = ws_read_exact(sock, length) if length else b""
    if masked and key:
        payload = bytes(byte ^ key[index % 4] for index, byte in enumerate(payload))
    return opcode, payload


def ws_handshake(sock: socket.socket, host: str, port: int, path: str = "/ws", timeout: float = 6.0) -> None:
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    request = (
        f"GET {path} HTTP/1.1\r\n"
        f"Host: {host}:{port}\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        "Sec-WebSocket-Version: 13\r\n"
        f"User-Agent: BandForgeDesktop/{APP_VERSION}\r\n"
        "\r\n"
    )
    sock.sendall(request.encode("ascii"))
    sock.settimeout(timeout)
    buffer = bytearray()
    while b"\r\n\r\n" not in buffer:
        chunk = sock.recv(4096)
        if not chunk:
            raise PhoneError("WebSocket handshake closed early.")
        buffer.extend(chunk)
    header, _, remainder = bytes(buffer).partition(b"\r\n\r\n")
    lines = header.decode("iso-8859-1").split("\r\n")
    if not lines or "101" not in lines[0]:
        raise PhoneError(f"WebSocket upgrade refused: {lines[0] if lines else 'no response'}")
    response_headers: Dict[str, str] = {}
    for line in lines[1:]:
        if ":" in line:
            name, value = line.split(":", 1)
            response_headers[name.strip().lower()] = value.strip()
    expected = ws_accept_key(key)
    actual = response_headers.get("sec-websocket-accept", "")
    if actual != expected:
        raise PhoneError("WebSocket handshake failed the RFC 6455 accept check.")
    if remainder:
        # A server may legally start sending immediately; the extra bytes are
        # uncommon for the Ktor endpoint but must not be lost silently.
        raise PhoneError("WebSocket handshake returned unexpected early frame data.")


class PhoneClient:
    """Threaded HTTP + WebSocket client for the BandForge Android service."""

    def __init__(
        self,
        settings: Settings,
        on_status: Optional[Callable[[Dict[str, Any]], None]] = None,
        on_event: Optional[Callable[[Dict[str, Any]], None]] = None,
        on_link: Optional[Callable[[bool, str], None]] = None,
        logger: Optional[Callable[[str], None]] = None,
    ) -> None:
        self.settings = settings
        self.endpoint: Optional[PhoneEndpoint] = None
        self.status: Dict[str, Any] = default_status()
        self._on_status = on_status or (lambda _data: None)
        self._on_event = on_event or (lambda _data: None)
        self._on_link = on_link or (lambda _up, _detail: None)
        self._log = logger or (lambda _text: None)
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._ws_thread: Optional[threading.Thread] = None
        self._ws_socket: Optional[socket.socket] = None
        self._linked = False

    # -- endpoint ---------------------------------------------------------
    def configure(self, endpoint: Optional[PhoneEndpoint]) -> None:
        with self._lock:
            changed = (endpoint is None) != (self.endpoint is None) or (
                endpoint is not None and self.endpoint is not None and endpoint != self.endpoint
            )
            if endpoint is not None:
                self.settings.host = endpoint.host
                self.settings.port = endpoint.port
                if endpoint.api_key:
                    self.settings.api_key = endpoint.api_key
            else:
                self.settings.host = ""
            self.endpoint = endpoint
        if changed:
            self.stop_stream()
            if endpoint is not None:
                self.start_stream()

    def _auth_headers(self) -> Dict[str, str]:
        key = (self.settings.api_key or "").strip()
        if not key:
            return {}
        return {"Authorization": f"Bearer {key}", "X-BandForge-Key": key}

    def _require_endpoint(self) -> PhoneEndpoint:
        endpoint = self.endpoint
        if endpoint is None:
            raise PhoneError("No phone connected. Run Discover or set the host in Settings.")
        return endpoint

    def _request(self, method: str, path: str, payload: Optional[Dict[str, Any]] = None, timeout: float = 6.0) -> Dict[str, Any]:
        endpoint = self._require_endpoint()
        result = http_json(endpoint.base_url + path, method, payload, self._auth_headers(), timeout)
        self._set_linked(True, endpoint.label)
        return result

    def _set_linked(self, up: bool, detail: str) -> None:
        with self._lock:
            if up == self._linked:
                return
            self._linked = up
        self._on_link(up, detail)

    # -- REST -------------------------------------------------------------
    def fetch_status(self) -> Dict[str, Any]:
        payload = self._request("GET", "/api/v1/status", timeout=4.0)
        status = parse_status(payload)
        with self._lock:
            self.status = status
        self._on_status(status)
        return status

    def command(self, action: str, **args: Any) -> Dict[str, Any]:
        body = {
            "type": "command",
            "command": action,
            "action": action,
            "args": args,
            "payload": args,
            "client": "BandForge Desktop",
            "version": APP_VERSION,
            "id": uuid.uuid4().hex,
        }
        result = self._request("POST", "/api/v1/command", body, timeout=12.0)
        return result

    def push_message(
        self,
        app: str,
        body: str,
        title: str = "",
        thread: str = "",
        kind: str = "reply",
    ) -> Dict[str, Any]:
        text = watch_ascii(body, limit=1500)
        return self.command(
            "push_message",
            app=app,
            title=watch_ascii(title, limit=64),
            body=text,
            thread=watch_ascii(thread, limit=64),
            kind=kind,
        )

    def push_progress(self, label: str, percent: int, detail: str = "") -> Dict[str, Any]:
        return self.command(
            "push_progress",
            label=watch_ascii(label, limit=28),
            percent=max(0, min(100, int(percent))),
            detail=watch_ascii(detail, limit=60),
        )

    def vibrate(self, pattern: str) -> Dict[str, Any]:
        return self.command("vibrate", pattern=pattern)

    def set_dnd(self, enabled: bool) -> Dict[str, Any]:
        return self.command("set_dnd", enabled=bool(enabled))

    def set_replacement_mode(self, enabled: bool) -> Dict[str, Any]:
        return self.command("set_replacement_mode", enabled=bool(enabled))

    def pause_for_mi_fitness(self, paused: bool) -> Dict[str, Any]:
        return self.command("pause_bandforge", paused=bool(paused))

    def sync_pinned_apps(self, apps: Sequence[str]) -> Dict[str, Any]:
        return self.command("set_pinned_apps", apps=list(apps), budgetBytes=PINNED_BUDGET)

    def find_band(self, seconds: int = 6) -> Dict[str, Any]:
        return self.command("find_band", seconds=max(1, min(30, int(seconds))))

    def clipboard_sync(self, text: str, source: str = "pc") -> Dict[str, Any]:
        return self.command("clipboard_sync", text=watch_ascii(text, limit=900, keep_newlines=True), source=source)

    def save_note(self, title: str, body: str, folder: str = "AI") -> Dict[str, Any]:
        return self.command(
            "save_note",
            title=watch_ascii(title, limit=60),
            body=watch_ascii(body, limit=1800, keep_newlines=True),
            folder=watch_ascii(folder, limit=40),
        )

    def ota_send(
        self,
        data: bytes,
        name: str = "bandforge_os.bin",
        progress: Optional[Callable[[int, str], None]] = None,
        chunk_size: int = 8192,
    ) -> Dict[str, Any]:
        digest = sha256_bytes(data)
        report = progress or (lambda _pct, _detail: None)
        report(1, "OTA handshake")
        begin = self.command("ota_begin", name=name, size=len(data), sha256=digest, target="mi-band-8")
        if isinstance(begin, dict) and begin.get("ok") is False:
            raise PhoneError(str(begin.get("error") or "The phone refused the OTA handshake."))
        chunks = [data[offset : offset + chunk_size] for offset in range(0, len(data), chunk_size)]
        for index, chunk in enumerate(chunks):
            self.command(
                "ota_chunk",
                index=index,
                total=len(chunks),
                data=base64.b64encode(chunk).decode("ascii"),
            )
            report(2 + int(94 * (index + 1) / max(1, len(chunks))), f"OTA chunk {index + 1}/{len(chunks)}")
        end = self.command("ota_end", name=name, size=len(data), sha256=digest, chunks=len(chunks))
        if isinstance(end, dict) and end.get("ok") is False:
            raise PhoneError(str(end.get("error") or "The phone rejected the completed OTA upload."))
        report(100, "OTA complete")
        return end

    def push_frames(
        self,
        manifest_path: Path,
        progress: Optional[Callable[[int, str], None]] = None,
    ) -> Dict[str, Any]:
        manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
        raw_path = Path(manifest["rawPath"])
        data = raw_path.read_bytes()
        frame_count = int(manifest["frames"])
        digest = sha256_bytes(data)
        report = progress or (lambda _pct, _detail: None)
        self.command(
            "frames_begin",
            app="BandForge Football",
            frames=frame_count,
            frameBytes=FRAME_BYTES,
            width=VIDEO_WIDTH,
            height=VIDEO_HEIGHT,
            size=len(data),
            sha256=digest,
        )
        chunk_size = FRAME_BYTES * 6
        total = max(1, (len(data) + chunk_size - 1) // chunk_size)
        for index, offset in enumerate(range(0, len(data), chunk_size)):
            self.command(
                "frames_chunk",
                index=index,
                total=total,
                data=base64.b64encode(data[offset : offset + chunk_size]).decode("ascii"),
            )
            report(int(100 * (index + 1) / total), f"frame chunk {index + 1}/{total}")
        return self.command("frames_end", app="BandForge Football", frames=frame_count, sha256=digest)

    # -- WebSocket --------------------------------------------------------
    def start_stream(self) -> None:
        endpoint = self.endpoint
        if endpoint is None:
            return
        if self._ws_thread and self._ws_thread.is_alive():
            return
        self._stop.clear()
        self._ws_thread = threading.Thread(target=self._ws_loop, name="BandForgeWss", daemon=True)
        self._ws_thread.start()

    def stop_stream(self) -> None:
        self._stop.set()
        sock = self._ws_socket
        if sock is not None:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass
        thread = self._ws_thread
        if thread and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=2.0)
        self._ws_thread = None
        self._ws_socket = None
        self._set_linked(False, "stream stopped")

    def _ws_loop(self) -> None:
        endpoint = self.endpoint
        if endpoint is None:
            return
        while not self._stop.is_set():
            try:
                sock = socket.create_connection((endpoint.host, endpoint.port), timeout=4.0)
                sock.settimeout(15.0)
                self._ws_socket = sock
                ws_handshake(sock, endpoint.host, endpoint.port, "/ws")
                self._set_linked(True, endpoint.label)
                self._send_ws_json(
                    {
                        "type": "hello",
                        "client": "BandForge Desktop",
                        "version": APP_VERSION,
                        "capabilities": ["status", "command", "clipboard", "progress"],
                    }
                )
                self._log(f"WebSocket streaming from {endpoint.label}.")
                while not self._stop.is_set():
                    opcode, payload = ws_read_frame(sock)
                    if opcode == 0x8:
                        break
                    if opcode == 0x9:
                        sock.sendall(ws_build_frame(0xA, payload))
                        continue
                    if opcode == 0xA:
                        continue
                    if opcode == 0x1:
                        self._handle_ws_text(payload.decode("utf-8", "replace"))
                    elif opcode == 0x2:
                        self._on_event({"type": "binary", "bytes": len(payload)})
            except Exception as exc:
                if not self._stop.is_set():
                    self._set_linked(False, str(exc))
                    self._log(f"WebSocket unavailable: {exc}. Reconnecting.")
            finally:
                sock = self._ws_socket
                self._ws_socket = None
                if sock is not None:
                    try:
                        sock.close()
                    except OSError:
                        pass
            if not self._stop.wait(2.5):
                continue

    def _send_ws_json(self, payload: Dict[str, Any]) -> None:
        sock = self._ws_socket
        if sock is None:
            return
        try:
            sock.sendall(ws_build_frame(0x1, json.dumps(payload, separators=(",", ":")).encode("utf-8")))
        except OSError:
            pass

    def _handle_ws_text(self, text: str) -> None:
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            self._on_event({"type": "raw", "text": text[:2000]})
            return
        if not isinstance(data, dict):
            self._on_event({"type": "raw", "text": text[:2000]})
            return
        kind = str(data.get("type") or data.get("event") or "").lower()
        if kind in ("status", "telemetry", "state", "snapshot") or any(
            key in data for key in ("battery", "batteryPercent", "rssi", "heartRate", "steps")
        ):
            status = parse_status(data)
            with self._lock:
                self.status = status
            self._on_status(status)
            return
        self._on_event(data)


# ---------------------------------------------------------------------------
# Discovery: UDP broadcast, mDNS, /24 probe and USB adb forward
# ---------------------------------------------------------------------------


def local_ipv4_addresses() -> List[str]:
    addresses: List[str] = []
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            address = info[4][0]
            if address not in addresses and not address.startswith("127."):
                addresses.append(address)
    except OSError:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("8.8.8.8", 80))
            address = probe.getsockname()[0]
            if address not in addresses and not address.startswith("127."):
                addresses.append(address)
    except OSError:
        pass
    return addresses


def broadcast_addresses() -> List[str]:
    targets = ["255.255.255.255"]
    for address in local_ipv4_addresses():
        octets = address.split(".")
        if len(octets) == 4:
            targets.append(".".join(octets[:3] + ["255"]))
    return list(dict.fromkeys(targets))


def _endpoint_from_payload(payload: Dict[str, Any], source: str) -> Optional[PhoneEndpoint]:
    host = str(payload.get("host") or payload.get("ip") or payload.get("address") or "").strip()
    port = parse_port(payload.get("port"), DEFAULT_API_PORT)
    if not host:
        return None
    if host in ("0.0.0.0", "::"):
        return None
    return PhoneEndpoint(host, port, source, str(payload.get("apiKey") or ""))


def udp_discover(timeout: float = 2.5, ports: Sequence[int] = FALLBACK_API_PORTS) -> List[PhoneEndpoint]:
    found: List[PhoneEndpoint] = []
    payload = json.dumps(
        {
            "magic": DISCOVERY_MAGIC,
            "service": "bandforge-api",
            "client": "BandForge Desktop",
            "version": APP_VERSION,
            "ports": list(ports),
        }
    ).encode("utf-8")
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            sock.bind(("", 0))
            sock.settimeout(0.35)
            for target in broadcast_addresses():
                for port in ports:
                    try:
                        sock.sendto(payload, (target, port))
                    except OSError:
                        continue
            deadline = time.monotonic() + max(0.4, timeout)
            while time.monotonic() < deadline:
                try:
                    raw, address = sock.recvfrom(8192)
                except socket.timeout:
                    continue
                except OSError:
                    break
                text = raw.decode("utf-8", "replace").strip()
                if not text:
                    continue
                endpoint: Optional[PhoneEndpoint] = None
                if text.startswith("{"):
                    try:
                        data = json.loads(text)
                    except json.JSONDecodeError:
                        data = {}
                    magic = str(data.get("magic") or data.get("service") or "")
                    if magic in (DISCOVERY_REPLY, "bandforge-api", DISCOVERY_MAGIC) or "bandforge" in text.lower():
                        endpoint = _endpoint_from_payload(data, "udp-broadcast")
                        if endpoint is None:
                            endpoint = PhoneEndpoint(address[0], parse_port(data.get("port"), DEFAULT_API_PORT), "udp-broadcast")
                elif DISCOVERY_REPLY in text or "bandforge" in text.lower():
                    endpoint = PhoneEndpoint(address[0], DEFAULT_API_PORT, "udp-broadcast")
                if endpoint and endpoint not in found:
                    found.append(endpoint)
    except OSError:
        pass
    return found


def mdns_discover(timeout: float = 2.5) -> List[PhoneEndpoint]:
    found: List[PhoneEndpoint] = []
    try:
        from zeroconf import ServiceBrowser, Zeroconf  # type: ignore
    except Exception:
        return found
    discovered: List[PhoneEndpoint] = []
    done = threading.Event()

    class Listener:
        def add_service(self, zc: Any, service_type: str, name: str) -> None:
            try:
                info = zc.get_service_info(service_type, name, timeout=1200)
            except Exception:
                return
            if info is None:
                return
            label = f"{name} {service_type}".lower()
            if "bandforge" not in label and "bfos" not in label:
                return
            addresses = []
            try:
                addresses = info.parsed_addresses()
            except Exception:
                addresses = []
            host = addresses[0] if addresses else None
            if host and ":" in host:
                return
            if host:
                discovered.append(PhoneEndpoint(host, parse_port(info.port, DEFAULT_API_PORT), "mdns"))

        def update_service(self, zc: Any, service_type: str, name: str) -> None:
            self.add_service(zc, service_type, name)

        def remove_service(self, zc: Any, service_type: str, name: str) -> None:
            return

    zc = None
    try:
        zc = Zeroconf()
        listener = Listener()
        for service_type in ("_bandforge._tcp.local.", "_bfos._tcp.local.", "_http._tcp.local."):
            ServiceBrowser(zc, service_type, listener)
        time.sleep(max(0.5, timeout))
    except Exception:
        pass
    finally:
        if zc is not None:
            try:
                zc.close()
            except Exception:
                pass
        done.set()
    for endpoint in discovered:
        if endpoint not in found:
            found.append(endpoint)
    return found


def probe_endpoint(endpoint: PhoneEndpoint, timeout: float = 0.8) -> bool:
    try:
        with socket.create_connection((endpoint.host, endpoint.port), timeout=timeout):
            pass
    except OSError:
        return False
    for path in ("/health", "/api/v1/status"):
        try:
            response = http_json(endpoint.base_url + path, "GET", None, {}, timeout)
            if isinstance(response, dict):
                return True
        except PhoneAuthError:
            return True
        except PhoneError:
            continue
    return False


def subnet_probe(ports: Sequence[int] = FALLBACK_API_PORTS, timeout: float = 0.35, limit: int = 254) -> List[PhoneEndpoint]:
    hosts: List[str] = []
    for address in local_ipv4_addresses():
        octets = address.split(".")
        if len(octets) != 4:
            continue
        prefix = ".".join(octets[:3])
        for host in range(1, min(255, limit + 1)):
            candidate = f"{prefix}.{host}"
            if candidate != address and candidate not in hosts:
                hosts.append(candidate)
    if not hosts:
        return []
    found: List[PhoneEndpoint] = []

    def check(host: str, port: int) -> Optional[PhoneEndpoint]:
        candidate = PhoneEndpoint(host, port, "lan-scan")
        return candidate if probe_endpoint(candidate, timeout) else None

    jobs = [(host, port) for host in hosts for port in ports]
    with ThreadPoolExecutor(max_workers=64) as pool:
        for result in pool.map(lambda job: check(*job), jobs):
            if result is not None:
                found.append(result)
    return found


def adb_path() -> Optional[str]:
    override = os.environ.get("ADB")
    if override and Path(override).exists():
        return override
    return shutil.which("adb")


def adb_forward(port: int = DEFAULT_API_PORT, timeout: float = 15.0) -> Optional[PhoneEndpoint]:
    adb = adb_path()
    if not adb:
        return None
    try:
        devices = subprocess.run(
            [adb, "devices"], capture_output=True, text=True, timeout=timeout, creationflags=_no_window_flags()
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if devices.returncode != 0:
        return None
    connected = [line.split("\t")[0] for line in devices.stdout.splitlines()[1:] if "\tdevice" in line]
    if not connected:
        return None
    for candidate_port in (port, *[item for item in FALLBACK_API_PORTS if item != port]):
        try:
            subprocess.run(
                [adb, "forward", f"tcp:{candidate_port}", f"tcp:{candidate_port}"],
                capture_output=True,
                text=True,
                timeout=timeout,
                creationflags=_no_window_flags(),
            )
        except (OSError, subprocess.SubprocessError):
            continue
        endpoint = PhoneEndpoint("127.0.0.1", candidate_port, "usb-adb")
        if probe_endpoint(endpoint, 1.2):
            return endpoint
    return None


def _no_window_flags() -> int:
    if sys.platform == "win32":
        return 0x08000000  # CREATE_NO_WINDOW
    return 0


def discover_phone(
    settings: Settings,
    timeout: float = 3.0,
    logger: Optional[Callable[[str], None]] = None,
    allow_scan: Optional[bool] = None,
) -> Optional[PhoneEndpoint]:
    log = logger or (lambda _text: None)
    endpoint = settings.endpoint()
    if endpoint is not None:
        for port in (endpoint.port, *[item for item in FALLBACK_API_PORTS if item != endpoint.port]):
            candidate = PhoneEndpoint(endpoint.host, port, "configured", settings.api_key)
            if probe_endpoint(candidate, 1.0):
                log(f"Phone found at the configured address {candidate.label}.")
                return candidate
        log(f"Configured phone {endpoint.label} did not answer; searching the network.")

    for candidate in udp_discover(timeout=min(3.0, max(1.0, timeout / 2))):
        candidate = PhoneEndpoint(candidate.host, candidate.port, candidate.source, settings.api_key)
        if probe_endpoint(candidate):
            log(f"Phone discovered by UDP broadcast at {candidate.label}.")
            return candidate

    for candidate in mdns_discover(timeout=min(2.5, max(1.0, timeout / 2))):
        candidate = PhoneEndpoint(candidate.host, candidate.port, candidate.source, settings.api_key)
        if probe_endpoint(candidate):
            log(f"Phone discovered by mDNS at {candidate.label}.")
            return candidate

    candidate = adb_forward(DEFAULT_API_PORT)
    if candidate is not None:
        candidate = PhoneEndpoint(candidate.host, candidate.port, candidate.source, settings.api_key)
        log(f"Phone bridged over USB with adb forward at {candidate.label}.")
        return candidate

    scan_enabled = settings.scan_fallback if allow_scan is None else allow_scan
    if scan_enabled:
        log("No broadcast answer; probing the local /24 for the BandForge API.")
        for candidate in subnet_probe():
            candidate = PhoneEndpoint(candidate.host, candidate.port, candidate.source, settings.api_key)
            log(f"Phone discovered by LAN probe at {candidate.label}.")
            return candidate
    log("No BandForge phone found. Check Wi-Fi, the API toggle on the phone, and the API key.")
    return None


# ---------------------------------------------------------------------------
# Bundle contract, builder and OTA
# ---------------------------------------------------------------------------


class BuildError(Exception):
    """Raised when repack.js cannot produce a flashable container."""


@dataclass
class ContractCheck:
    key: str
    label: str
    ok: bool
    detail: str


@dataclass
class BinReport:
    path: Optional[Path]
    size: int
    ok: bool
    checks: List[ContractCheck]
    sha256: str = ""

    def summary(self) -> str:
        passed = sum(1 for check in self.checks if check.ok)
        return f"{passed}/{len(self.checks)} contract checks passed"


def validate_bin_bytes(data: bytes, label: str = "bundle") -> BinReport:
    """Check the Mi Band 8 Vela container exactly as the patcher and site do."""
    checks: List[ContractCheck] = []
    size = len(data)

    checks.append(
        ContractCheck(
            "size",
            "File is exactly 638,121 bytes",
            size == BIN_SIZE,
            f"{size:,} bytes (expected {BIN_SIZE:,})",
        )
    )

    magic = struct.unpack_from("<I", data, 0)[0] if size >= 4 else None
    checks.append(
        ContractCheck(
            "magic",
            "Header magic is 0x1234A55A",
            magic == BIN_MAGIC,
            f"0x{magic:08X}" if magic is not None else "file is shorter than 4 bytes",
        )
    )

    slot = data[BIN_SLOT_START:BIN_SLOT_END] if size >= BIN_SLOT_END else data[BIN_SLOT_START:]
    zero_count = slot.count(0) if slot else 0
    slot_complete = size >= BIN_SLOT_END
    checks.append(
        ContractCheck(
            "zero-fill",
            "Zero 0x00 bytes in 0x2CF56-0x2F6BD",
            slot_complete and zero_count == 0,
            (
                f"0 NUL bytes across {len(slot):,} slot bytes"
                if slot_complete and zero_count == 0
                else f"{zero_count} NUL byte(s); slot has {len(slot):,} of {BIN_SLOT_BYTES:,}"
            ),
        )
    )

    trailer_present = size >= BIN_TRAILER + len(BIN_TRAILER_BYTES)
    trailer = data[BIN_TRAILER : BIN_TRAILER + 3] if trailer_present else b""
    checks.append(
        ContractCheck(
            "trailer",
            "Trailer at 0x2F6BD is 44 1E 00",
            trailer_present and trailer == BIN_TRAILER_BYTES,
            trailer.hex(" ").upper() if trailer_present else "file ends before the trailer",
        )
    )

    non_printable = 0
    if slot:
        for byte in slot:
            if byte not in (0x09, 0x0A, 0x0D) and not (0x20 <= byte <= 0x7E):
                non_printable += 1
    checks.append(
        ContractCheck(
            "slot-ascii",
            "JS slot is pure ASCII (font 4163 safe)",
            slot_complete and non_printable == 0,
            f"{non_printable} non-ASCII byte(s)" if non_printable else f"{len(slot):,} printable bytes",
        )
    )

    ok = all(check.ok for check in checks)
    return BinReport(None, size, ok, checks, sha256_bytes(data) if data else "")


def validate_bin_file(path: Path) -> BinReport:
    target = Path(path)
    try:
        data = target.read_bytes()
    except OSError as exc:
        report = BinReport(target, 0, False, [ContractCheck("read", "File can be read", False, str(exc))], "")
        return report
    report = validate_bin_bytes(data, target.name)
    report.path = target
    return report


def describe_report(report: BinReport) -> str:
    lines = [f"{report.path or 'bundle'} -- {report.summary()}"]
    for check in report.checks:
        mark = "PASS" if check.ok else "FAIL"
        lines.append(f"  [{mark}] {check.label} ({check.detail})")
    if report.sha256:
        lines.append(f"  SHA-256 {report.sha256}")
    return "\n".join(lines)


class BundleBuilder:
    """One-click watch-os/tools/repack.js runner with delete-and-retry safety."""

    def __init__(self, repo: Path, logger: Callable[[str], None]) -> None:
        self.repo = Path(repo)
        self.log = logger

    @property
    def output(self) -> Path:
        return self.repo / "watch-os" / "bandforge_os.bin"

    def node_path(self) -> str:
        node = shutil.which("node")
        if not node:
            raise BuildError("Node.js was not found on PATH. Install Node 18+ and retry.")
        return node

    def __call__(self, progress: Optional[Callable[[int, str], None]] = None) -> Tuple[Path, BinReport]:
        return self.build(progress)

    def build(self, progress: Optional[Callable[[int, str], None]] = None) -> Tuple[Path, BinReport]:
        report_progress = progress or (lambda _pct, _detail: None)
        node = self.node_path()
        script = self.repo / "watch-os" / "tools" / "repack.js"
        if not script.is_file():
            raise BuildError(f"repack.js is missing at {script}.")

        existing = self.output
        if existing.is_file():
            report = validate_bin_file(existing)
            if not report.ok:
                self.log("Existing bandforge_os.bin fails the contract; deleting it before the rebuild.")
                try:
                    existing.unlink()
                except OSError as exc:
                    raise BuildError(f"Cannot delete the invalid bundle: {exc}") from exc
            else:
                self.log("Existing bandforge_os.bin already validates; rebuilding for a fresh image.")

        last_report: Optional[BinReport] = None
        for attempt in (1, 2):
            report_progress(5 if attempt == 1 else 55, f"repack attempt {attempt}")
            self.log(f"Running node watch-os/tools/repack.js (attempt {attempt}/2).")
            try:
                process = subprocess.Popen(
                    [node, str(script)],
                    cwd=str(self.repo),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    bufsize=1,
                    creationflags=_no_window_flags(),
                )
            except OSError as exc:
                raise BuildError(f"Could not start Node.js: {exc}") from exc
            lines = 0
            assert process.stdout is not None
            for line in process.stdout:
                text = line.rstrip()
                if not text:
                    continue
                lines += 1
                self.log(text)
                report_progress(min(90, 10 + lines * 3), text[:60])
            code = process.wait()
            if code != 0:
                self.log(f"repack.js exited with code {code}.")
                if attempt == 1:
                    if existing.is_file():
                        try:
                            existing.unlink()
                            self.log("Deleted the partial bundle; retrying from the stock base.")
                        except OSError:
                            pass
                    continue
                raise BuildError(f"repack.js failed twice (last exit code {code}).")

            if not existing.is_file():
                if attempt == 1:
                    self.log("repack.js finished but bandforge_os.bin is missing; retrying.")
                    continue
                raise BuildError(f"repack.js did not create {existing}.")

            last_report = validate_bin_file(existing)
            if last_report.ok:
                report_progress(100, "bundle validated")
                self.log(f"Bundle ready: {existing} ({existing.stat().st_size:,} bytes).")
                return existing, last_report

            self.log("Freshly built bundle failed validation:\n" + describe_report(last_report))
            try:
                existing.unlink()
                self.log("Deleted the invalid build before the retry.")
            except OSError:
                pass
            if attempt == 2:
                break
            report_progress(50, "retrying after invalid build")

        detail = describe_report(last_report) if last_report else "no report"
        raise BuildError("repack.js never produced a valid 638,121-byte bundle.\n" + detail)


# ---------------------------------------------------------------------------
# MP4 to 160x90 RGB565 frames
# ---------------------------------------------------------------------------


class VideoError(Exception):
    """Raised when ffmpeg is missing or a conversion fails."""


def ffmpeg_path() -> Optional[str]:
    override = os.environ.get("BANDFORGE_FFMPEG") or os.environ.get("FFMPEG")
    if override:
        candidate = Path(override)
        if candidate.is_file():
            return str(candidate)
        found = shutil.which(override)
        if found:
            return found
    return shutil.which("ffmpeg")


def ffprobe_path() -> Optional[str]:
    override = os.environ.get("BANDFORGE_FFPROBE") or os.environ.get("FFPROBE")
    if override:
        candidate = Path(override)
        if candidate.is_file():
            return str(candidate)
        found = shutil.which(override)
        if found:
            return found
    ffmpeg = ffmpeg_path()
    if ffmpeg:
        sibling = Path(ffmpeg).with_name("ffprobe.exe" if sys.platform == "win32" else "ffprobe")
        if sibling.is_file():
            return str(sibling)
    return shutil.which("ffprobe")


def ffmpeg_version() -> str:
    executable = ffmpeg_path()
    if not executable:
        return "missing"
    try:
        result = subprocess.run(
            [executable, "-version"], capture_output=True, text=True, timeout=8, creationflags=_no_window_flags()
        )
        first = (result.stdout or result.stderr).splitlines()[0] if (result.stdout or result.stderr) else ""
        return first.strip() or "present"
    except (OSError, subprocess.SubprocessError):
        return "present"


def video_info(path: Path) -> Dict[str, Any]:
    probe = ffprobe_path()
    info: Dict[str, Any] = {}
    if probe:
        try:
            result = subprocess.run(
                [
                    probe,
                    "-v",
                    "error",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=width,height,duration,avg_frame_rate,nb_frames",
                    "-of",
                    "json",
                    str(path),
                ],
                capture_output=True,
                text=True,
                timeout=20,
                creationflags=_no_window_flags(),
            )
            if result.returncode == 0:
                payload = json.loads(result.stdout or "{}")
                streams = payload.get("streams") or []
                if streams:
                    info.update(streams[0])
        except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
            info = {}
    return info


def _parse_rate(value: Any) -> float:
    text = str(value or "").strip()
    if "/" in text:
        numerator, _, denominator = text.partition("/")
        try:
            top = float(numerator)
            bottom = float(denominator)
            return top / bottom if bottom else 0.0
        except (TypeError, ValueError, ZeroDivisionError):
            return 0.0
    try:
        return float(text)
    except (TypeError, ValueError):
        return 0.0


def convert_video(
    source: Path,
    output_dir: Path,
    fps: Optional[float] = None,
    max_frames: Optional[int] = None,
    progress: Optional[Callable[[int, str], None]] = None,
    logger: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    """Decode any video into raw little-endian RGB565 frames.

    Each frame is exactly 28,800 bytes (160 x 90 x 2).  ffmpeg writes the raw
    stream to a pipe; this process frames it, writes one file per frame plus a
    concatenated ``frames.rgb565`` and a JSON manifest for the watch push.
    """
    log = logger or (lambda _text: None)
    report = progress or (lambda _pct, _detail: None)
    video = Path(source)
    if not video.is_file():
        raise VideoError(f"Video not found: {video}")
    executable = ffmpeg_path()
    if not executable:
        raise VideoError(
            "ffmpeg was not found. Install ffmpeg and add it to PATH (or set BANDFORGE_FFMPEG) "
            "so BandForge can decode MP4 clips into 160x90 RGB565 frames."
        )

    destination = Path(output_dir)
    destination.mkdir(parents=True, exist_ok=True)
    frame_dir = destination / "frames"
    frame_dir.mkdir(parents=True, exist_ok=True)
    for stale in frame_dir.glob("frame_*.rgb565"):
        try:
            stale.unlink()
        except OSError:
            pass

    info = video_info(video)
    duration = float(info.get("duration") or 0.0) if info else 0.0
    rate = _parse_rate(info.get("avg_frame_rate")) if info else 0.0
    if duration > 0 and rate <= 0:
        rate = 30.0

    command = [executable, "-hide_banner", "-loglevel", "error", "-i", str(video)]
    filters = [f"scale={VIDEO_WIDTH}:{VIDEO_HEIGHT}:flags=lanczos"]
    command.extend(["-vf", ",".join(filters)])
    if fps:
        command.extend(["-r", f"{max(1.0, float(fps)):.6f}"])
    command.extend(["-pix_fmt", "rgb565le", "-f", "rawvideo", "pipe:1"])
    log("ffmpeg " + " ".join(shlex.quote(part) for part in command[1:]))

    error_file = tempfile.TemporaryFile()
    try:
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=error_file,
            bufsize=FRAME_BYTES * 4,
            creationflags=_no_window_flags(),
        )
    except OSError as exc:
        error_file.close()
        raise VideoError(f"Cannot start ffmpeg: {exc}") from exc

    expected = int(duration * (fps or rate)) if duration > 0 else 0
    if max_frames:
        expected = min(expected, int(max_frames)) if expected else int(max_frames)
    frames = 0
    raw_path = destination / "frames.rgb565"
    assert process.stdout is not None
    with raw_path.open("wb") as raw_file:
        while True:
            chunk = process.stdout.read(FRAME_BYTES)
            if not chunk:
                break
            if len(chunk) < FRAME_BYTES:
                log(f"Discarding a partial trailing frame of {len(chunk)} bytes.")
                break
            frame_path = frame_dir / f"frame_{frames:05d}.rgb565"
            frame_path.write_bytes(chunk)
            raw_file.write(chunk)
            frames += 1
            if expected:
                report(min(99, int(100 * frames / expected)), f"frame {frames}/{expected}")
            elif frames % 20 == 0:
                report(min(95, 10 + frames // 4), f"frame {frames}")
            if max_frames and frames >= int(max_frames):
                try:
                    process.terminate()
                except OSError:
                    pass
                break
    stdout_code = process.wait()
    error_file.seek(0)
    stderr_text = error_file.read().decode("utf-8", "replace").strip()
    error_file.close()

    if frames == 0:
        raise VideoError("ffmpeg produced no frames. " + (stderr_text[:400] or "Is this a video file?"))

    manifest = {
        "app": "BandForge Football",
        "source": str(video),
        "width": VIDEO_WIDTH,
        "height": VIDEO_HEIGHT,
        "frameBytes": FRAME_BYTES,
        "frames": frames,
        "fps": float(fps or rate or 0.0),
        "rawPath": str(raw_path),
        "frameDir": str(frame_dir),
        "created": now_iso(),
        "ffmpegExit": stdout_code,
    }
    manifest_path = destination / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    report(100, f"{frames} frames ready")
    log(f"Converted {frames} frame(s) at {VIDEO_WIDTH}x{VIDEO_HEIGHT} RGB565 ({FRAME_BYTES:,} bytes each).")
    if stderr_text:
        log("ffmpeg notes: " + stderr_text[:300])
    return {
        "frames": frames,
        "frameBytes": FRAME_BYTES,
        "bytes": frames * FRAME_BYTES,
        "dir": str(destination),
        "rawPath": str(raw_path),
        "manifest": str(manifest_path),
    }


def convert_image(
    source: Path,
    output_dir: Path,
    progress: Optional[Callable[[int, str], None]] = None,
) -> Dict[str, Any]:
    """Pack a still image as one 160x90 RGB565 frame (bonus for goal replays)."""
    if Image is None:
        raise VideoError("Pillow is required to convert still images.")
    report = progress or (lambda _pct, _detail: None)
    destination = Path(output_dir)
    destination.mkdir(parents=True, exist_ok=True)
    with Image.open(source) as picture:
        resized = picture.convert("RGB").resize((VIDEO_WIDTH, VIDEO_HEIGHT), Image.Resampling.LANCZOS)
    pixels = resized.load()
    frame = bytearray(FRAME_BYTES)
    offset = 0
    for y in range(VIDEO_HEIGHT):
        for x in range(VIDEO_WIDTH):
            red, green, blue = pixels[x, y]
            value = rgb888_to_565(red, green, blue)
            frame[offset] = value & 0xFF
            frame[offset + 1] = (value >> 8) & 0xFF
            offset += 2
    report(40, "image packed")
    frame_dir = destination / "frames"
    frame_dir.mkdir(parents=True, exist_ok=True)
    (frame_dir / "frame_00000.rgb565").write_bytes(bytes(frame))
    raw_path = destination / "frames.rgb565"
    raw_path.write_bytes(bytes(frame))
    manifest = {
        "app": "BandForge Football",
        "source": str(source),
        "width": VIDEO_WIDTH,
        "height": VIDEO_HEIGHT,
        "frameBytes": FRAME_BYTES,
        "frames": 1,
        "fps": 0.0,
        "rawPath": str(raw_path),
        "frameDir": str(frame_dir),
        "created": now_iso(),
        "ffmpegExit": None,
    }
    manifest_path = destination / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    report(100, "1 frame ready")
    return {
        "frames": 1,
        "frameBytes": FRAME_BYTES,
        "bytes": FRAME_BYTES,
        "dir": str(destination),
        "rawPath": str(raw_path),
        "manifest": str(manifest_path),
    }


# ---------------------------------------------------------------------------
# BandForge AI (Gemini)
# ---------------------------------------------------------------------------


class AIError(Exception):
    """Raised when the Gemini request cannot be completed."""


class BandForgeAI:
    SYSTEM_PROMPT = (
        "You are BandForge AI, the assistant built into BFOS for the Mi Band 8 and the "
        "BandForge Android hub. Answer concisely in plain ASCII. Prefer short lines that "
        "fit a 192px watch screen (at most 28 characters per line). Never invent device "
        "state; if you do not know a live value, say so. Use full BandForge app names."
    )

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.model = settings.gemini_model or "gemini-2.0-flash"

    @property
    def available(self) -> bool:
        return bool((self.settings.gemini_api_key or "").strip())

    def key_source(self) -> str:
        if os.environ.get("GEMINI_API_KEY"):
            return "GEMINI_API_KEY environment variable"
        if self.settings.gemini_api_key:
            return "saved desktop configuration"
        return "not configured"

    def chat(self, prompt: str, history: Optional[Sequence[Tuple[str, str]]] = None) -> str:
        key = (self.settings.gemini_api_key or "").strip()
        if not key:
            raise AIError(
                "No Gemini API key. Set GEMINI_API_KEY in the environment or paste the key in Settings. "
                "The key is read at runtime and is never bundled into the executable."
            )
        contents: List[Dict[str, Any]] = []
        for role, text in history or ():
            mapped = "model" if role in ("assistant", "model", "ai") else "user"
            contents.append({"role": mapped, "parts": [{"text": str(text)}]})
        contents.append({"role": "user", "parts": [{"text": str(prompt)}]})
        body = {
            "systemInstruction": {"parts": [{"text": self.SYSTEM_PROMPT}]},
            "contents": contents,
            "generationConfig": {"temperature": 0.65, "maxOutputTokens": 1024, "topP": 0.9},
        }
        url = GEMINI_ENDPOINT.format(model=urllib.parse.quote(self.model, safe="")) + "?key=" + urllib.parse.quote(key)
        request = urllib.request.Request(
            url,
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": f"BandForgeDesktop/{APP_VERSION}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                raw = response.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            detail = "HTTP " + str(exc.code)
            try:
                payload = json.loads(exc.read().decode("utf-8", "replace"))
                message = ((payload.get("error") or {}).get("message")) if isinstance(payload, dict) else ""
                if message:
                    detail = f"{detail}: {message}"
            except Exception:
                pass
            raise AIError("Gemini rejected the request (" + detail + "). Check the key and model name.") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise AIError(f"Cannot reach Gemini: {exc}") from exc
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise AIError("Gemini returned a non-JSON response.") from exc
        candidates = payload.get("candidates") or []
        if not candidates:
            feedback = payload.get("promptFeedback") or {}
            reason = feedback.get("blockReason") or "no candidate was returned"
            raise AIError(f"Gemini did not answer ({reason}).")
        parts = ((candidates[0].get("content") or {}).get("parts")) or []
        text = "".join(str(part.get("text") or "") for part in parts if isinstance(part, dict)).strip()
        if not text:
            raise AIError("Gemini returned an empty answer.")
        return text

    @staticmethod
    def summary_for_watch(text: str, max_chars: int = 280) -> str:
        plain = re.sub(r"[*_#>`]+", "", str(text or ""))
        plain = re.sub(r"\s*\n\s*", " ", plain)
        plain = watch_ascii(plain, limit=4000)
        lines = wrap_watch_text(plain, width=28, max_lines=10)
        body = "\n".join(line for line in lines if line)
        if len(body) > max_chars:
            body = body[: max_chars - 3].rstrip() + "..."
        return body


# ---------------------------------------------------------------------------
# Clipboard (two-way)
# ---------------------------------------------------------------------------


class Clipboard:
    """Unicode clipboard access with pyperclip or the Win32 API."""

    def __init__(self) -> None:
        self._backend = "pyperclip" if pyperclip is not None else "win32" if sys.platform == "win32" else "none"

    def get(self) -> str:
        if pyperclip is not None:
            try:
                return str(pyperclip.paste() or "")
            except Exception:
                pass
        if sys.platform == "win32":
            return self._win_get()
        return ""

    def set(self, text: str) -> bool:
        value = str(text or "")
        if pyperclip is not None:
            try:
                pyperclip.copy(value)
                return True
            except Exception:
                pass
        if sys.platform == "win32":
            return self._win_set(value)
        return False

    @staticmethod
    def _win_get() -> str:
        try:
            user32 = ctypes.WinDLL("user32", use_last_error=True)
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        except OSError:
            return ""
        CF_UNICODETEXT = 13
        if not user32.OpenClipboard(None):
            return ""
        try:
            if not user32.IsClipboardFormatAvailable(CF_UNICODETEXT):
                return ""
            handle = user32.GetClipboardData(CF_UNICODETEXT)
            if not handle:
                return ""
            pointer = kernel32.GlobalLock(handle)
            if not pointer:
                return ""
            try:
                return ctypes.wstring_at(pointer)
            finally:
                kernel32.GlobalUnlock(handle)
        finally:
            user32.CloseClipboard()

    @staticmethod
    def _win_set(text: str) -> bool:
        try:
            user32 = ctypes.WinDLL("user32", use_last_error=True)
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        except OSError:
            return False
        CF_UNICODETEXT = 13
        GMEM_MOVEABLE = 0x0002
        encoded = str(text).encode("utf-16-le") + b"\x00\x00"
        if not user32.OpenClipboard(None):
            return False
        try:
            user32.EmptyClipboard()
            handle = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(encoded))
            if not handle:
                return False
            pointer = kernel32.GlobalLock(handle)
            if not pointer:
                kernel32.GlobalFree(handle)
                return False
            try:
                ctypes.memmove(pointer, encoded, len(encoded))
            finally:
                kernel32.GlobalUnlock(handle)
            if not user32.SetClipboardData(CF_UNICODETEXT, handle):
                kernel32.GlobalFree(handle)
                return False
            return True
        finally:
            user32.CloseClipboard()


class ClipboardSync(threading.Thread):
    """Poll the ThinkPad clipboard and mirror changes to phone + watch."""

    def __init__(
        self,
        client: PhoneClient,
        clipboard: Clipboard,
        logger: Callable[[str], None],
        interval: float = 1.5,
    ) -> None:
        super().__init__(name="BandForgeClipboard", daemon=True)
        self.client = client
        self.clipboard = clipboard
        self.log = logger
        self.interval = max(0.5, float(interval))
        self._stop = threading.Event()
        self._last_local = ""
        self._suppress: Optional[str] = None

    def note_remote(self, text: str) -> None:
        self._last_local = str(text or "")
        self._suppress = self._last_local

    def stop(self) -> None:
        self._stop.set()

    def run(self) -> None:
        while not self._stop.is_set():
            try:
                current = self.clipboard.get()
            except Exception:
                current = ""
            if current and current != self._last_local:
                self._last_local = current
                if self._suppress == current:
                    self._suppress = None
                elif len(current) <= 900:
                    try:
                        self.client.clipboard_sync(current, "pc")
                        self.log("Clipboard mirrored to the phone and watch.")
                    except PhoneError as exc:
                        self.log(f"Clipboard sync skipped: {exc}")
            if self._stop.wait(self.interval):
                break


# ---------------------------------------------------------------------------
# Windows actions: lock / wake / mic mute / screenshot / apps / desktops
# ---------------------------------------------------------------------------


class ActionError(Exception):
    """Raised when a desktop action cannot run on this host."""


class _GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", ctypes.c_uint32),
        ("Data2", ctypes.c_uint16),
        ("Data3", ctypes.c_uint16),
        ("Data4", ctypes.c_ubyte * 8),
    ]


def _guid(text: str) -> _GUID:
    value = uuid.UUID(text)
    result = _GUID()
    ctypes.memmove(ctypes.byref(result), value.bytes_le, 16)
    return result


def _com_method(pointer: ctypes.c_void_p, index: int, restype: Any, *argtypes: Any) -> Any:
    vtable = ctypes.cast(pointer, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
    entry = vtable[index]
    address = entry.value if isinstance(entry, ctypes.c_void_p) else int(entry)
    prototype = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)
    return prototype(address)


class WindowsActions:
    """Real Windows integrations used by the wrist remote and auto-lock."""

    CLSID_MM_DEVICE_ENUMERATOR = "{BCDE0395-E52F-467C-8E3D-C4579291692E}"
    IID_IMM_DEVICE_ENUMERATOR = "{A95664D2-9614-4F35-A746-DE8DB63617E6}"
    IID_IAUDIO_ENDPOINT_VOLUME = "{5CDF2C82-841E-4546-9722-0CF74078229A}"

    def __init__(self, repo: Path, logger: Callable[[str], None]) -> None:
        self.repo = Path(repo)
        self.log = logger

    # -- power ------------------------------------------------------------
    def lock(self) -> str:
        if sys.platform != "win32":
            raise ActionError("Windows lock is only available on Windows.")
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.LockWorkStation.argtypes = []
        user32.LockWorkStation.restype = ctypes.c_int
        if not user32.LockWorkStation():
            raise ActionError(f"LockWorkStation failed (error {ctypes.get_last_error()}).")
        return "Windows locked with LockWorkStation()."

    def wake(self) -> str:
        if sys.platform != "win32":
            raise ActionError("Wake is only available on Windows.")
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.SetThreadExecutionState(0x80000000 | 0x00000002 | 0x00000001)
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.mouse_event(0x0001, 1, 0, 0, 0)
        user32.mouse_event(0x0001, -1, 0, 0, 0)
        kernel32.SetThreadExecutionState(0x80000000)
        return "Display wake signalled."

    def unlock(self, pin: str = "") -> str:
        """Wake the display and type a PIN when Windows accepts synthetic input.

        Windows protects the sign-in desktop from injected input; a PIN can only
        be delivered when the security policy permits it.  The method reports
        honestly instead of pretending the session was unlocked.
        """
        self.wake()
        if not pin:
            return "Display woken. Windows keeps the secure sign-in desktop; enter the PIN or hello."
        if sys.platform != "win32":
            raise ActionError("Unlock input is only available on Windows.")
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        for character in str(pin):
            vk = ord(character.upper())
            user32.keybd_event(vk, 0, 0, 0)
            user32.keybd_event(vk, 0, 2, 0)
            time.sleep(0.02)
        user32.keybd_event(0x0D, 0, 0, 0)
        user32.keybd_event(0x0D, 0, 2, 0)
        return "PIN sent to the sign-in desktop. If Windows blocked it, enter the PIN manually."

    def sleep(self) -> str:
        if sys.platform != "win32":
            raise ActionError("Sleep is only available on Windows.")
        result = ctypes.WinDLL("powrprof", use_last_error=True).SetSuspendState(0, 1, 0)
        if not result:
            raise ActionError("SetSuspendState failed.")
        return "Windows is suspending."

    # -- microphone / speakers -------------------------------------------
    def _endpoint_volume(self, capture: bool) -> Tuple[ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]:
        ole32 = ctypes.WinDLL("ole32", use_last_error=True)
        ole32.CoInitializeEx.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        ole32.CoInitializeEx.restype = ctypes.c_long
        ole32.CoInitializeEx(None, 0)
        clsid = _guid(self.CLSID_MM_DEVICE_ENUMERATOR)
        iid = _guid(self.IID_IMM_DEVICE_ENUMERATOR)
        enumerator = ctypes.c_void_p()
        ole32.CoCreateInstance.argtypes = [
            ctypes.POINTER(_GUID),
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.POINTER(_GUID),
            ctypes.POINTER(ctypes.c_void_p),
        ]
        ole32.CoCreateInstance.restype = ctypes.c_long
        result = ole32.CoCreateInstance(ctypes.byref(clsid), None, 23, ctypes.byref(iid), ctypes.byref(enumerator))
        if result != 0 or not enumerator.value:
            raise ActionError(f"IMMDeviceEnumerator could not start (HRESULT 0x{result & 0xFFFFFFFF:08X}).")
        device = ctypes.c_void_p()
        get_default = _com_method(
            enumerator, 4, ctypes.c_long, ctypes.c_int, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p)
        )
        result = get_default(enumerator, 1 if capture else 0, 0, ctypes.byref(device))
        if result != 0 or not device.value:
            self._release(enumerator)
            raise ActionError(f"No default {'capture' if capture else 'render'} device (HRESULT 0x{result & 0xFFFFFFFF:08X}).")
        volume = ctypes.c_void_p()
        activate = _com_method(
            device,
            3,
            ctypes.c_long,
            ctypes.POINTER(_GUID),
            ctypes.c_uint32,
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p),
        )
        audio_iid = _guid(self.IID_IAUDIO_ENDPOINT_VOLUME)
        result = activate(device, ctypes.byref(audio_iid), 23, None, ctypes.byref(volume))
        if result != 0 or not volume.value:
            self._release(device)
            self._release(enumerator)
            raise ActionError(f"IAudioEndpointVolume activation failed (HRESULT 0x{result & 0xFFFFFFFF:08X}).")
        return volume, device, enumerator

    @staticmethod
    def _release(pointer: ctypes.c_void_p) -> None:
        if pointer and pointer.value:
            try:
                release = _com_method(pointer, 2, ctypes.c_ulong)
                release(pointer)
            except Exception:
                pass

    def set_microphone_mute(self, muted: Optional[bool] = None) -> str:
        if sys.platform != "win32":
            raise ActionError("Microphone mute is only available on Windows.")
        volume, device, enumerator = self._endpoint_volume(capture=True)
        try:
            get_mute = _com_method(volume, 15, ctypes.c_long, ctypes.POINTER(ctypes.c_int))
            current = ctypes.c_int(0)
            result = get_mute(volume, ctypes.byref(current))
            if result != 0:
                raise ActionError(f"GetMute failed (HRESULT 0x{result & 0xFFFFFFFF:08X}).")
            target = (not bool(current.value)) if muted is None else bool(muted)
            set_mute = _com_method(volume, 14, ctypes.c_long, ctypes.c_int, ctypes.c_void_p)
            result = set_mute(volume, 1 if target else 0, None)
            if result != 0:
                raise ActionError(f"SetMute failed (HRESULT 0x{result & 0xFFFFFFFF:08X}).")
            return "Microphone " + ("muted" if target else "live") + "."
        finally:
            self._release(volume)
            self._release(device)
            self._release(enumerator)

    def set_speaker_mute(self, muted: Optional[bool] = None) -> str:
        volume, device, enumerator = self._endpoint_volume(capture=False)
        try:
            get_mute = _com_method(volume, 15, ctypes.c_long, ctypes.POINTER(ctypes.c_int))
            current = ctypes.c_int(0)
            get_mute(volume, ctypes.byref(current))
            target = (not bool(current.value)) if muted is None else bool(muted)
            set_mute = _com_method(volume, 14, ctypes.c_long, ctypes.c_int, ctypes.c_void_p)
            result = set_mute(volume, 1 if target else 0, None)
            if result != 0:
                raise ActionError(f"Speaker SetMute failed (HRESULT 0x{result & 0xFFFFFFFF:08X}).")
            return "Speaker " + ("muted" if target else "live") + "."
        finally:
            self._release(volume)
            self._release(device)
            self._release(enumerator)

    # -- screen -----------------------------------------------------------
    def screenshot(self) -> Path:
        if ImageGrab is None:
            raise ActionError("Pillow is not installed, so screenshots are unavailable.")
        folder = desktop_folder() / "BandForge Screenshots"
        folder.mkdir(parents=True, exist_ok=True)
        target = folder / f"bandforge_{dt.datetime.now():%Y%m%d_%H%M%S}.png"
        image = ImageGrab.grab(all_screens=True)
        image.save(target, "PNG")
        return target

    # -- apps and keyboard ------------------------------------------------
    def open_target(self, target: str) -> str:
        name = target.strip().lower()
        if name in ("vscode", "code", "vs code"):
            executable = shutil.which("code") or shutil.which("code.cmd")
            if not executable:
                try:
                    os.startfile("vscode://")  # type: ignore[attr-defined]
                    return "Asked Windows to open the vscode:// handler."
                except OSError as exc:
                    raise ActionError("VS Code is not installed or 'code' is not on PATH.") from exc
            subprocess.Popen([executable, str(self.repo)], creationflags=_no_window_flags())
            return f"VS Code opened at {self.repo}."
        if name in ("opencode", "open code"):
            executable = shutil.which("opencode") or shutil.which("opencode.cmd") or shutil.which("opencode.exe")
            if not executable:
                raise ActionError("OpenCode is not on PATH. Install the CLI or add its folder to PATH.")
            subprocess.Popen([executable], cwd=str(self.repo), creationflags=0x00000010)
            return "OpenCode launched in a new console."
        if name in ("repo", "folder"):
            open_in_explorer(self.repo)
            return f"Opened {self.repo} in Explorer."
        raise ActionError(f"Unknown app target: {target}")

    @staticmethod
    def _tap(vk: int) -> None:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.keybd_event(vk, 0, 0, 0)
        time.sleep(0.03)
        user32.keybd_event(vk, 0, 2, 0)

    def alt_tab(self) -> str:
        if sys.platform != "win32":
            raise ActionError("Alt+Tab is only available on Windows.")
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.keybd_event(0x12, 0, 0, 0)
        time.sleep(0.05)
        user32.keybd_event(0x09, 0, 0, 0)
        time.sleep(0.05)
        user32.keybd_event(0x09, 0, 2, 0)
        user32.keybd_event(0x12, 0, 2, 0)
        return "Alt+Tab sent."

    def switch_desktop(self, direction: int = 1) -> str:
        if sys.platform != "win32":
            raise ActionError("Virtual desktops are only available on Windows.")
        key = 0x27 if direction >= 0 else 0x25
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.keybd_event(0x5B, 0, 0, 0)
        user32.keybd_event(0x11, 0, 0, 0)
        user32.keybd_event(key, 0, 0, 0)
        time.sleep(0.05)
        user32.keybd_event(key, 0, 2, 0)
        user32.keybd_event(0x11, 0, 2, 0)
        user32.keybd_event(0x5B, 0, 2, 0)
        return "Virtual desktop switched " + ("right" if direction >= 0 else "left") + "."


def desktop_folder() -> Path:
    for candidate in (Path.home() / "Desktop", Path.home() / "OneDrive" / "Desktop"):
        if candidate.is_dir():
            return candidate
    return Path.home()


# ---------------------------------------------------------------------------
# PC remote receiver (wrist commands over the local network)
# ---------------------------------------------------------------------------


class RemoteRequestHandler(http.server.BaseHTTPRequestHandler):
    server_version = "BandForgeDesktop/" + APP_VERSION
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        owner = getattr(self.server, "owner", None)
        if owner is not None:
            owner.log(f"Remote {self.client_address[0]}: {fmt % args}")

    def _authorised(self) -> bool:
        owner = getattr(self.server, "owner", None)
        token = getattr(owner, "token", "") if owner else ""
        peer = self.client_address[0] if self.client_address else ""
        if not token:
            return peer in ("127.0.0.1", "::1")
        header = self.headers.get("Authorization", "")
        provided = header[7:].strip() if header.lower().startswith("bearer ") else self.headers.get("X-BandForge-Token", "")
        return bool(provided) and provided == token

    def _send(self, payload: Dict[str, Any], status: int = 200) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802 - http.server API
        owner = getattr(self.server, "owner", None)
        path = urllib.parse.urlparse(self.path).path
        if path == "/health":
            self._send({"ok": True, "service": "BandForge Desktop Remote", "version": APP_VERSION, "host": socket.gethostname()})
            return
        if not self._authorised():
            self._send({"ok": False, "error": "unauthorized"}, 401)
            return
        if path == "/clipboard":
            text = owner.clipboard.get() if owner else ""
            self._send({"ok": True, "text": text})
            return
        if path == "/commands":
            actions = owner.actions_list() if owner else []
            self._send({"ok": True, "actions": actions})
            return
        self._send({"ok": False, "error": "not found"}, 404)

    def do_POST(self) -> None:  # noqa: N802 - http.server API
        owner = getattr(self.server, "owner", None)
        path = urllib.parse.urlparse(self.path).path
        if not self._authorised():
            self._send({"ok": False, "error": "unauthorized"}, 401)
            return
        length = safe_int(self.headers.get("Content-Length"), 0) or 0
        if length > 2 * 1024 * 1024:
            self._send({"ok": False, "error": "payload too large"}, 413)
            return
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8", "replace") or "{}")
        except json.JSONDecodeError:
            self._send({"ok": False, "error": "invalid JSON"}, 400)
            return
        if not isinstance(payload, dict):
            self._send({"ok": False, "error": "JSON object required"}, 400)
            return
        if path == "/clipboard":
            text = str(payload.get("text") or "")
            if owner is None or not owner.clipboard.set(text):
                self._send({"ok": False, "error": "clipboard write failed"}, 500)
                return
            if owner.clipboard_sync is not None:
                owner.clipboard_sync.note_remote(text)
            self._send({"ok": True, "chars": len(text)})
            return
        if path == "/command":
            action = str(payload.get("action") or payload.get("command") or "").strip()
            args = payload.get("args") if isinstance(payload.get("args"), dict) else payload.get("payload")
            if not isinstance(args, dict):
                args = {key: value for key, value in payload.items() if key not in ("action", "command", "args", "payload")}
            if owner is None:
                self._send({"ok": False, "error": "receiver not attached"}, 500)
                return
            try:
                result = owner.handle_remote_action(action, args)
                self._send({"ok": True, "action": action, "result": result})
            except ActionError as exc:
                self._send({"ok": False, "action": action, "error": str(exc)}, 400)
            except Exception as exc:
                self._send({"ok": False, "action": action, "error": f"{type(exc).__name__}: {exc}"}, 500)
            return
        self._send({"ok": False, "error": "not found"}, 404)


class RemoteReceiver:
    """Threaded HTTP receiver for wrist commands and clipboard transfers."""

    def __init__(self, owner: Any, bind: str, port: int, token: str) -> None:
        self.owner = owner
        self.bind = bind or "127.0.0.1"
        self.port = parse_port(port, 8799)
        self.token = token or ""
        self._server: Optional[http.server.ThreadingHTTPServer] = None
        self._thread: Optional[threading.Thread] = None

    @property
    def running(self) -> bool:
        return self._server is not None

    def start(self) -> str:
        if self._server is not None:
            return f"Remote receiver already running on {self.bind}:{self.port}."
        try:
            server = http.server.ThreadingHTTPServer((self.bind, self.port), RemoteRequestHandler)
        except OSError as exc:
            raise ActionError(f"Cannot bind {self.bind}:{self.port}: {exc}") from exc
        server.daemon_threads = True
        server.owner = self.owner
        self._server = server
        self._thread = threading.Thread(target=server.serve_forever, name="BandForgeRemote", daemon=True)
        self._thread.start()
        return f"Remote receiver listening on {self.bind}:{self.port}."

    def stop(self) -> str:
        server = self._server
        self._server = None
        if server is not None:
            server.shutdown()
            server.server_close()
        return "Remote receiver stopped."


def log_remote(owner: Any, message: str) -> None:
    if owner is not None and hasattr(owner, "log"):
        owner.log(message)


# ---------------------------------------------------------------------------
# Build watcher: process discovery, progress streaming and buzz patterns
# ---------------------------------------------------------------------------


@dataclass
class BuildProcess:
    pid: int
    name: str
    detail: str
    started: float
    category: str
    output: Optional[str] = None

    def elapsed(self) -> float:
        return max(0.0, time.time() - self.started)


def category_for(text: str) -> Optional[str]:
    lowered = text.lower()
    if "repack.js" in lowered:
        return "repack"
    if "assemble" in lowered or "gradlew" in lowered or "gradle" in lowered:
        return "gradle"
    if "opencode" in lowered:
        return "opencode"
    if "pyinstaller" in lowered:
        return "pyinstaller"
    if "node" in lowered or "npm" in lowered:
        return "node"
    return None


def expected_output(category: str, repo: Path) -> Optional[Path]:
    if category == "gradle":
        return repo / "android-app" / "app" / "build" / "outputs" / "apk" / "debug" / "app-debug.apk"
    if category == "repack":
        return repo / "watch-os" / "bandforge_os.bin"
    if category == "pyinstaller":
        return repo / "desktop-app" / "dist" / "BandForgeDesktop.exe"
    return None


def _task_budget(category: str) -> float:
    return {
        "gradle": 150.0,
        "repack": 25.0,
        "node": 40.0,
        "opencode": 20.0,
        "pyinstaller": 90.0,
    }.get(category, 60.0)


def list_build_processes(repo: Optional[Path] = None) -> List[BuildProcess]:
    root = Path(repo) if repo else find_repo_root()
    found: List[BuildProcess] = []
    own_pid = os.getpid()
    if psutil is not None:
        for process in psutil.process_iter(["pid", "name", "cmdline", "create_time"]):
            try:
                info = process.info
                pid = int(info.get("pid") or 0)
                if pid == own_pid:
                    continue
                name = str(info.get("name") or "")
                command = " ".join(str(part) for part in (info.get("cmdline") or []))
                text = f"{name} {command}"
                if "bandforge_desktop" in text.lower():
                    continue
                category = category_for(text)
                if not category:
                    continue
                target = expected_output(category, root)
                found.append(
                    BuildProcess(
                        pid=pid,
                        name=name or f"pid {pid}",
                        detail=text.strip()[:220],
                        started=float(info.get("create_time") or time.time()),
                        category=category,
                        output=str(target) if target else None,
                    )
                )
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
        return found

    try:
        result = subprocess.run(
            ["tasklist", "/fo", "csv", "/nh"],
            capture_output=True,
            text=True,
            timeout=10,
            creationflags=_no_window_flags(),
        )
    except (OSError, subprocess.SubprocessError):
        return found
    interesting = ("java.exe", "javaw.exe", "node.exe", "gradle.exe", "opencode.exe", "python.exe")
    for line in result.stdout.splitlines():
        cells = [cell.strip('"') for cell in line.split('","')]
        if len(cells) < 2:
            continue
        name = cells[0].strip('"')
        if name.lower() not in interesting:
            continue
        pid = safe_int(cells[1].strip('"'))
        if not pid or pid == own_pid:
            continue
        category = category_for(name)
        if not category:
            continue
        target = expected_output(category, root)
        found.append(
            BuildProcess(
                pid=pid,
                name=name,
                detail=name,
                started=time.time(),
                category=category,
                output=str(target) if target else None,
            )
        )
    return found


def process_progress(process: BuildProcess) -> int:
    budget = _task_budget(process.category)
    return max(5, min(95, int(100 * process.elapsed() / budget)))


class BuildWatchSession:
    """Streams a build command or active process to the watch with buzzes."""

    def __init__(self, client: Optional[PhoneClient], repo: Path, logger: Callable[[str], None]) -> None:
        self.client = client
        self.repo = Path(repo)
        self.log = logger
        self._last_sent: Dict[str, float] = {}

    def _command(self, action: str, **args: Any) -> Optional[Dict[str, Any]]:
        if self.client is None:
            return None
        try:
            return self.client.command(action, **args)
        except PhoneError as exc:
            self.log(f"Watch update skipped: {exc}")
            return None

    def push_progress(self, label: str, percent: int, detail: str = "") -> None:
        text = progress_bar(watch_ascii(label, limit=18), percent)
        self.log(text)
        self._command(
            "push_progress",
            label=watch_ascii(label, limit=28),
            percent=max(0, min(100, int(percent))),
            detail=watch_ascii(detail, limit=60),
        )

    def buzz_success(self) -> None:
        self.log("Double-buzz success sent to the watch.")
        self._command("vibrate", pattern="double", pulses=2, reason="build-success")

    def buzz_failure(self) -> None:
        self.log("Triple-buzz failure sent to the watch.")
        self._command("vibrate", pattern="triple", pulses=3, reason="build-failure")

    def run_command(self, command: str, label: str = "Build") -> int:
        self.log(f"Watching: {command}")
        self.push_progress(label, 2, "starting")
        try:
            process = subprocess.Popen(
                command,
                cwd=str(self.repo),
                shell=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                creationflags=_no_window_flags(),
            )
        except OSError as exc:
            self.log(f"Could not start the watched command: {exc}")
            self.buzz_failure()
            return 1
        assert process.stdout is not None
        lines = 0
        last_percent = 0
        for line in process.stdout:
            text = line.rstrip()
            if not text:
                continue
            lines += 1
            self.log(text)
            match = re.search(r"(\d{1,3})\s*%", text)
            if match:
                candidate = max(0, min(99, int(match.group(1))))
                if candidate > last_percent:
                    last_percent = candidate
            else:
                candidate = max(last_percent, min(95, lines))
            if lines % 2 == 0 or match:
                self.push_progress(label, candidate, text[:60])
        code = process.wait()
        self.push_progress(label, 100, "done" if code == 0 else f"exit {code}")
        if code == 0:
            self.buzz_success()
        else:
            self.buzz_failure()
        return code

    def monitor_once(self) -> List[BuildProcess]:
        processes = list_build_processes(self.repo)
        for process in processes:
            if process.category in ("gradle", "repack", "pyinstaller"):
                target = expected_output(process.category, self.repo)
                if target is not None and target.exists():
                    age = time.time() - target.stat().st_mtime
                    if age < 15 and process.elapsed() < 15:
                        continue
        return processes

    def monitor_loop(
        self,
        interval: float,
        stop: threading.Event,
        on_update: Optional[Callable[[List[BuildProcess]], None]] = None,
        max_seconds: Optional[float] = None,
    ) -> None:
        previous: Dict[int, BuildProcess] = {}
        deadline = time.monotonic() + max_seconds if max_seconds else None
        while not stop.is_set():
            current = {process.pid: process for process in list_build_processes(self.repo)}
            if on_update is not None:
                on_update(list(current.values()))
            for pid, process in current.items():
                if process.category in ("gradle", "repack", "pyinstaller", "node"):
                    now = time.monotonic()
                    if now - self._last_sent.get(str(pid), 0.0) >= 2.0:
                        self._last_sent[str(pid)] = now
                        self.push_progress(process.category.upper(), process_progress(process), process.name)
            for pid, process in previous.items():
                if pid in current:
                    continue
                target = Path(process.output) if process.output else None
                if target is not None and target.exists() and target.stat().st_mtime >= process.started - 2:
                    self.buzz_success()
                elif target is not None:
                    self.buzz_failure()
            previous = current
            if deadline is not None and time.monotonic() >= deadline:
                break
            if stop.wait(max(1.0, float(interval))):
                break


class RssiGuard:
    """Auto-lock when the watch stays out of BLE range."""

    def __init__(self, threshold: int = -88, seconds: int = 20, cooldown: float = 90.0) -> None:
        self.threshold = int(threshold)
        self.seconds = max(3, int(seconds))
        self.cooldown = float(cooldown)
        self._out_since: Optional[float] = None
        self._last_lock = 0.0

    def evaluate(self, status: Dict[str, Any]) -> bool:
        now = time.monotonic()
        rssi = status.get("rssi")
        connected = bool(status.get("connected"))
        if connected and isinstance(rssi, int) and rssi <= self.threshold:
            if self._out_since is None:
                self._out_since = now
            if now - self._out_since >= self.seconds and now - self._last_lock >= self.cooldown:
                self._last_lock = now
                self._out_since = None
                return True
        else:
            self._out_since = None
        return False


# ---------------------------------------------------------------------------
# Tkinter / CustomTkinter widget kit
# ---------------------------------------------------------------------------


class SwitchControl:
    """Uniform wrapper around CTkSwitch and Checkbutton."""

    def __init__(self, widget: Any, getter: Callable[[], bool], setter: Callable[[bool], None], kind: str) -> None:
        self.widget = widget
        self._getter = getter
        self._setter = setter
        self.kind = kind

    def get(self) -> bool:
        try:
            return bool(self._getter())
        except Exception:
            return False

    def set(self, value: bool) -> None:
        try:
            self._setter(bool(value))
        except Exception:
            pass


class Meter:
    """Uniform progress meter (CTkProgressBar or a dark canvas bar)."""

    def __init__(self, widget: Any, canvas: Any = None, width: int = 300, height: int = 12) -> None:
        self.widget = widget if widget is not None else canvas
        self.canvas = canvas
        self.width = width
        self.height = height
        self.value = 0.0
        if canvas is not None:
            self._draw()

    def set(self, value: float) -> None:
        self.value = max(0.0, min(1.0, float(value)))
        if self.canvas is not None:
            self._draw()
        else:
            try:
                self.widget.set(self.value)
            except Exception:
                pass

    def _draw(self) -> None:
        canvas = self.canvas
        if canvas is None:
            return
        canvas.delete("all")
        width = max(40, int(canvas.winfo_width() or self.width))
        height = self.height
        radius = height // 2
        canvas.create_rectangle(0, 0, width, height, fill="#22302C", outline="")
        filled = int(width * self.value)
        if filled > 2:
            canvas.create_rectangle(0, 0, filled, height, fill=EMERALD, outline="")
        canvas.create_oval(0, 0, height, height, fill="#22302C", outline="")
        if filled > height:
            canvas.create_oval(0, 0, height, height, fill=EMERALD, outline="")


class TextArea:
    """Uniform multiline text area with a scrollbar in plain Tk mode."""

    def __init__(self, kit: "WidgetKit", parent: Any, height: int = 6, bg: str = OBSIDIAN, readonly: bool = False) -> None:
        self.kit = kit
        self.readonly = readonly
        if kit.ctk:
            self.frame = ctk.CTkTextbox(
                parent,
                height=max(60, height * 22),
                fg_color=bg,
                text_color=TEXT,
                border_color=BORDER,
                border_width=1,
                corner_radius=10,
                wrap="word",
                font=("Cascadia Mono", 11),
            )
            self.text = self.frame
        else:
            self.frame = tk.Frame(parent, bg=bg, highlightthickness=1, highlightbackground=BORDER)
            self.text = tk.Text(
                self.frame,
                height=height,
                bg=bg,
                fg=TEXT,
                insertbackground=TEXT,
                relief="flat",
                wrap="word",
                font=("Consolas", 10),
                padx=8,
                pady=6,
            )
            scrollbar = tk.Scrollbar(self.frame, orient="vertical", command=self.text.yview)
            self.text.configure(yscrollcommand=scrollbar.set)
            scrollbar.pack(side="right", fill="y")
            self.text.pack(side="left", fill="both", expand=True)
        if readonly:
            self.set_state("disabled")

    def get(self) -> str:
        try:
            return str(self.text.get("1.0", "end-1c"))
        except Exception:
            return ""

    def set(self, value: str) -> None:
        self.set_state("normal")
        self.text.delete("1.0", "end")
        if value:
            self.text.insert("end", value)
        if self.readonly:
            self.set_state("disabled")

    def append(self, value: str, newline: bool = True) -> None:
        self.set_state("normal")
        if newline and self.get():
            self.text.insert("end", "\n")
        self.text.insert("end", value)
        try:
            self.text.see("end")
        except Exception:
            pass
        if self.readonly:
            self.set_state("disabled")

    def clear(self) -> None:
        self.set("")

    def set_state(self, state: str) -> None:
        try:
            self.text.configure(state=state)
        except Exception:
            pass


if tk is not None:

    class _ThemedLabel(tk.Label):
        """Tk label that accepts the CustomTkinter text_color keyword."""

        def configure(self, cnf: Any = None, **kwargs: Any) -> Any:
            if "text_color" in kwargs:
                kwargs["fg"] = kwargs.pop("text_color")
            return super().configure(cnf, **kwargs)

        config = configure

else:  # pragma: no cover - only on hosts without Tk
    _ThemedLabel = None  # type: ignore[assignment]


class WidgetKit:
    def __init__(self) -> None:
        self.ctk = ctk is not None and tk is not None

    def frame(
        self,
        parent: Any,
        color: str = CARD,
        radius: int = 14,
        border: int = 0,
        width: int = 0,
        height: int = 0,
    ) -> Any:
        if self.ctk:
            kwargs: Dict[str, Any] = {
                "fg_color": color,
                "corner_radius": radius,
                "border_width": border,
                "border_color": BORDER,
            }
            if width:
                kwargs["width"] = width
            if height:
                kwargs["height"] = height
            return ctk.CTkFrame(parent, **kwargs)
        kwargs = {"bg": color, "highlightthickness": border, "highlightbackground": BORDER}
        if width:
            kwargs["width"] = width
        if height:
            kwargs["height"] = height
        return tk.Frame(parent, **kwargs)

    def label(
        self,
        parent: Any,
        text: str,
        size: int = 12,
        weight: str = "normal",
        color: str = TEXT,
        bg: str = CARD,
        anchor: str = "w",
        wraplength: int = 0,
        justify: str = "left",
    ) -> Any:
        font = ("Segoe UI", size, weight) if weight != "normal" else ("Segoe UI", size)
        if self.ctk:
            widget = ctk.CTkLabel(
                parent,
                text=text,
                text_color=color,
                font=font,
                anchor=anchor,
                justify=justify,
                fg_color="transparent",
            )
            if wraplength:
                widget.configure(wraplength=wraplength)
            return widget
        widget = _ThemedLabel(
            parent,
            text=text,
            bg=bg,
            fg=color,
            font=font,
            anchor=anchor,
            justify=justify,
            wraplength=wraplength,
        )
        return widget

    def button(
        self,
        parent: Any,
        text: str,
        command: Callable[[], None],
        variant: str = "primary",
        height: int = 34,
        bg: str = CARD,
        width: int = 0,
    ) -> Any:
        palette = {
            "primary": (EMERALD, INK, EMERALD_BRIGHT),
            "ghost": (CARD_ALT, TEXT, BORDER),
            "danger": (DANGER, "#FFFFFF", "#DC2626"),
            "gold": (GOLD, INK, "#FBBF24"),
            "nav": (bg, MUTED, CARD_ALT),
        }
        fill, fg, hover = palette.get(variant, palette["primary"])
        if self.ctk:
            kwargs: Dict[str, Any] = {
                "text": text,
                "command": command,
                "fg_color": fill,
                "hover_color": hover,
                "text_color": fg,
                "corner_radius": 9,
                "height": height,
                "font": ("Segoe UI", 12, "bold"),
            }
            if width:
                kwargs["width"] = width
            return ctk.CTkButton(parent, **kwargs)
        widget = tk.Button(
            parent,
            text=text,
            command=command,
            bg=fill,
            fg=fg,
            activebackground=hover,
            activeforeground=fg,
            relief="flat",
            bd=0,
            padx=12,
            pady=6,
            cursor="hand2",
            font=("Segoe UI", 9, "bold"),
        )
        return widget

    def entry(
        self,
        parent: Any,
        variable: Any,
        show: str = "",
        placeholder: str = "",
        width: int = 0,
    ) -> Any:
        if self.ctk:
            kwargs: Dict[str, Any] = {
                "textvariable": variable,
                "fg_color": OBSIDIAN,
                "text_color": TEXT,
                "border_color": BORDER,
                "border_width": 1,
                "corner_radius": 8,
                "height": 32,
                "font": ("Cascadia Mono", 11),
            }
            if show:
                kwargs["show"] = show
            if placeholder:
                kwargs["placeholder_text"] = placeholder
            if width:
                kwargs["width"] = width
            return ctk.CTkEntry(parent, **kwargs)
        kwargs = {
            "textvariable": variable,
            "bg": OBSIDIAN,
            "fg": TEXT,
            "insertbackground": TEXT,
            "relief": "flat",
            "highlightthickness": 1,
            "highlightbackground": BORDER,
            "highlightcolor": EMERALD,
            "font": ("Consolas", 10),
        }
        if show:
            kwargs["show"] = show
        if width:
            kwargs["width"] = width
        return tk.Entry(parent, **kwargs)

    def switch(self, parent: Any, text: str, command: Optional[Callable[[], None]], initial: bool = False, bg: str = CARD) -> SwitchControl:
        if self.ctk:
            widget = ctk.CTkSwitch(
                parent,
                text=text,
                command=command or (lambda: None),
                onvalue=True,
                offvalue=False,
                progress_color=EMERALD,
                fg_color="#22302C",
                button_color=TEXT,
                button_hover_color=TEXT,
                text_color=TEXT,
                font=("Segoe UI", 11),
            )
            widget.deselect() if not initial else widget.select()
            return SwitchControl(widget, lambda: bool(widget.get()), lambda value: widget.select() if value else widget.deselect(), "ctk")
        var = tk.IntVar(value=1 if initial else 0)
        widget = tk.Checkbutton(
            parent,
            text=text,
            variable=var,
            command=command,
            bg=bg,
            fg=TEXT,
            selectcolor=OBSIDIAN,
            activebackground=bg,
            activeforeground=TEXT,
            font=("Segoe UI", 9),
            anchor="w",
            highlightthickness=0,
            bd=0,
        )
        return SwitchControl(widget, lambda: var.get() == 1, lambda value: var.set(1 if value else 0), "tk")

    def option(self, parent: Any, values: Sequence[str], variable: Any, command: Optional[Callable[[], None]] = None, bg: str = CARD, width: int = 0) -> Any:
        if self.ctk:
            kwargs: Dict[str, Any] = {
                "values": list(values) or [""],
                "variable": variable,
                "command": command or (lambda _value: None),
                "fg_color": OBSIDIAN,
                "button_color": CARD_ALT,
                "button_hover_color": EMERALD_DARK,
                "text_color": TEXT,
                "dropdown_fg_color": CARD,
                "dropdown_hover_color": CARD_ALT,
                "dropdown_text_color": TEXT,
                "font": ("Segoe UI", 11),
                "height": 32,
                "corner_radius": 8,
            }
            if width:
                kwargs["width"] = width
            return ctk.CTkOptionMenu(parent, **kwargs)
        widget = tk.OptionMenu(parent, variable, *(list(values) or [""]), command=lambda _value: command() if command else None)
        widget.configure(
            bg=OBSIDIAN,
            fg=TEXT,
            activebackground=CARD_ALT,
            activeforeground=TEXT,
            highlightthickness=0,
            bd=0,
            font=("Segoe UI", 9),
            anchor="w",
        )
        return widget

    def progress(self, parent: Any, width: int = 300, height: int = 12, bg: str = CARD) -> Meter:
        if self.ctk:
            widget = ctk.CTkProgressBar(parent, width=width, height=height, fg_color="#22302C", progress_color=EMERALD, corner_radius=height // 2)
            widget.set(0.0)
            return Meter(widget, None, width, height)
        canvas = tk.Canvas(parent, width=width, height=height, bg=bg, highlightthickness=0, bd=0)
        return Meter(None, canvas, width, height)

    def textarea(self, parent: Any, height: int = 6, bg: str = OBSIDIAN, readonly: bool = False) -> TextArea:
        return TextArea(self, parent, height, bg, readonly)

    def listbox(self, parent: Any, height: int = 8, bg: str = CARD) -> Any:
        return tk.Listbox(
            parent,
            height=height,
            bg=OBSIDIAN,
            fg=TEXT,
            selectbackground=EMERALD,
            selectforeground=INK,
            highlightthickness=1,
            highlightbackground=BORDER,
            relief="flat",
            bd=0,
            activestyle="none",
            font=("Consolas", 10),
            exportselection=False,
        )

    def separator(self, parent: Any, bg: str = CARD) -> Any:
        if self.ctk:
            return ctk.CTkFrame(parent, fg_color=BORDER, height=1, corner_radius=0)
        return tk.Frame(parent, bg=BORDER, height=1)


# ---------------------------------------------------------------------------
# Desktop application
# ---------------------------------------------------------------------------


class DesktopApp:
    def __init__(self, settings: Settings, initial_file: Optional[Path] = None) -> None:
        if tk is None:
            raise RuntimeError("Tkinter is not available in this Python build.")
        self.settings = settings
        self.initial_file = Path(initial_file) if initial_file else None
        self.kit = WidgetKit()
        self.queue: "queue.Queue[Tuple[str, Any]]" = queue.Queue()
        self._stop = threading.Event()
        self.settings.repo.mkdir(parents=True, exist_ok=True)

        self.client = PhoneClient(
            settings,
            on_status=lambda status: self.queue.put(("status", status)),
            on_event=lambda event: self.queue.put(("event", event)),
            on_link=lambda up, detail: self.queue.put(("link", (up, detail))),
            logger=lambda text: self.queue.put(("log", text)),
        )
        self.actions = WindowsActions(settings.repo, lambda text: self.queue.put(("log", text)))
        self.ai = BandForgeAI(settings)
        self.clipboard = Clipboard()
        self.clipboard_sync: Optional[ClipboardSync] = None
        self.guard = RssiGuard(settings.rssi_threshold, settings.rssi_drop_seconds)
        self.remote: Optional[RemoteReceiver] = None
        self.builder = BundleBuilder(settings.repo, lambda text: self.queue.put(("log", text)))
        self.watch_session = BuildWatchSession(
            self.client, settings.repo, lambda text: self.queue.put(("log", text))
        )
        self.watch_stop = threading.Event()
        self.watch_thread: Optional[threading.Thread] = None
        self.last_manifest: Optional[Path] = None
        self.last_bundle: Optional[Path] = None
        self.ai_history: List[Tuple[str, str]] = []
        self.log_lines: List[str] = []
        self._status_sync = False
        self._tray: Any = None
        self._poller: Optional[threading.Thread] = None
        self.metrics: Dict[str, Any] = {}
        self.views: Dict[str, Any] = {}
        self.nav_buttons: Dict[str, Any] = {}
        self.bin_checks: Dict[str, Any] = {}
        self.meters: Dict[str, Meter] = {}
        self._build_root()
        self._build_ui()
        self._set_tray()
        self._start_services()
        self.root.after(120, self._drain)

    # -- root and chrome --------------------------------------------------
    def _build_root(self) -> None:
        if self.kit.ctk:
            ctk.set_appearance_mode("dark")
            ctk.set_default_color_theme("green")
            self.root = ctk.CTk()
        else:
            self.root = tk.Tk()
        self.root.title(f"{APP_NAME} {APP_VERSION}")
        self.root.geometry("1240x800")
        self.root.minsize(1040, 680)
        self.root.configure(bg=OBSIDIAN)
        self.root.protocol("WM_DELETE_WINDOW", self._on_close)
        self.root.bind("<Unmap>", self._on_unmap)
        self.root.bind("<Control-Alt-b>", lambda _event: self._focus_typing())

    def _build_ui(self) -> None:
        self.root.grid_columnconfigure(0, weight=1)
        self.root.grid_rowconfigure(1, weight=1)

        header = self.kit.frame(self.root, color=CARD, radius=0)
        header.grid(row=0, column=0, sticky="ew")
        header.grid_columnconfigure(1, weight=1)
        brand = self.kit.label(header, "BandForge", 22, "bold", EMERALD)
        brand.grid(row=0, column=0, padx=(18, 6), pady=12, sticky="w")
        self.kit.label(header, "DESKTOP", 10, "bold", MUTED).grid(row=0, column=0, padx=(150, 0), pady=(20, 0), sticky="w")
        self.link_pill = self.kit.label(header, "OFFLINE", 10, "bold", DANGER, CARD)
        self.link_pill.grid(row=0, column=1, padx=8, sticky="w")
        self.header_detail = self.kit.label(header, "no phone connected", 10, color=MUTED)
        self.header_detail.grid(row=0, column=2, padx=8, sticky="e")
        self.kit.label(header, f"v{APP_VERSION}", 10, color=MUTED).grid(row=0, column=3, padx=(4, 18), sticky="e")

        body = self.kit.frame(self.root, color=OBSIDIAN, radius=0)
        body.grid(row=1, column=0, sticky="nsew", padx=12, pady=(10, 6))
        body.grid_rowconfigure(0, weight=1)
        body.grid_columnconfigure(1, weight=1)

        sidebar = self.kit.frame(body, color=CARD, radius=16, width=196)
        sidebar.grid(row=0, column=0, sticky="nsw", padx=(0, 10))
        sidebar.grid_propagate(False)
        self._build_sidebar(sidebar)

        self.content = self.kit.frame(body, color=OBSIDIAN, radius=0)
        self.content.grid(row=0, column=1, sticky="nsew")
        self.content.grid_rowconfigure(0, weight=1)
        self.content.grid_columnconfigure(0, weight=1)
        self._build_views()
        self.show_view("dashboard")

        bottom = self.kit.frame(self.root, color=CARD, radius=12)
        bottom.grid(row=2, column=0, sticky="ew", padx=12, pady=(0, 8))
        bottom.grid_columnconfigure(0, weight=1)
        self.activity = self.kit.textarea(bottom, height=4, bg=OBSIDIAN, readonly=True)
        self.activity.frame.grid(row=0, column=0, sticky="ew", padx=10, pady=(8, 4))
        row = self.kit.frame(bottom, color=CARD, radius=0)
        row.grid(row=1, column=0, sticky="ew", padx=10, pady=(0, 8))
        row.grid_columnconfigure(0, weight=1)
        self.status_line = self.kit.label(row, "Ready. Discover the Nokia phone to begin.", 10, color=MUTED)
        self.status_line.grid(row=0, column=0, sticky="w")
        self.kit.button(row, "Clear log", self._clear_log, "ghost", 26).grid(row=0, column=1, padx=4)
        self.kit.button(row, "Quit", self.quit, "danger", 26).grid(row=0, column=2)
        self.root.grid_rowconfigure(2, weight=0)

    def _build_sidebar(self, parent: Any) -> None:
        self.kit.label(parent, "COMMAND CENTRE", 10, "bold", MUTED).pack(anchor="w", padx=14, pady=(16, 8))
        items = [
            ("dashboard", "Dashboard"),
            ("band", "Band Control"),
            ("typing", "Keyboard Reply"),
            ("bin", "Bin & OTA"),
            ("video", "Video Frames"),
            ("ai", "BandForge AI"),
            ("watcher", "Build Watcher"),
            ("remote", "Remote & Clipboard"),
            ("settings", "Settings"),
        ]
        for key, title in items:
            button = self.kit.button(parent, title, lambda name=key: self.show_view(name), "nav", 34, CARD)
            button.pack(fill="x", padx=10, pady=3)
            self.nav_buttons[key] = button
        self.kit.separator(parent).pack(fill="x", padx=14, pady=(14, 8))
        self.kit.label(parent, "QUICK ACTIONS", 10, "bold", MUTED).pack(anchor="w", padx=14, pady=(0, 6))
        self.kit.button(parent, "Find Band", lambda: self._do_action("find_band"), "ghost", 30, CARD).pack(fill="x", padx=10, pady=3)
        self.kit.button(parent, "Discovery", self.discover, "ghost", 30, CARD).pack(fill="x", padx=10, pady=3)
        self.kit.button(parent, "Lock Windows", lambda: self._do_action("lock"), "ghost", 30, CARD).pack(fill="x", padx=10, pady=3)
        self.kit.label(
            parent,
            "BandForge Desktop\n\nMi Band 8 via the Nokia phone. Wi-Fi WebSocket first, USB adb forward as fallback.",
            9,
            color=MUTED,
            wraplength=168,
            justify="left",
        ).pack(anchor="w", padx=14, pady=(14, 10), side="bottom")

    def show_view(self, name: str) -> None:
        for key, frame in self.views.items():
            if key == name:
                frame.grid(row=0, column=0, sticky="nsew")
            else:
                frame.grid_remove()
        for key, button in self.nav_buttons.items():
            if key == name:
                self._style_nav(button, True)
            else:
                self._style_nav(button, False)

    def _style_nav(self, button: Any, active: bool) -> None:
        try:
            if self.kit.ctk:
                button.configure(fg_color=EMERALD if active else CARD, text_color=INK if active else MUTED)
            else:
                button.configure(bg=EMERALD if active else CARD, fg=INK if active else MUTED)
        except Exception:
            pass

    def _build_views(self) -> None:
        for name, builder in (
            ("dashboard", self._view_dashboard),
            ("band", self._view_band),
            ("typing", self._view_typing),
            ("bin", self._view_bin),
            ("video", self._view_video),
            ("ai", self._view_ai),
            ("watcher", self._view_watcher),
            ("remote", self._view_remote),
            ("settings", self._view_settings),
        ):
            frame = self.kit.frame(self.content, color=OBSIDIAN, radius=0)
            frame.grid(row=0, column=0, sticky="nsew")
            builder(frame)
            self.views[name] = frame

    def _card(self, parent: Any, title: str = "", subtitle: str = "") -> Tuple[Any, Any]:
        outer = self.kit.frame(parent, color=CARD, radius=14)
        inner = self.kit.frame(outer, color=CARD, radius=0)
        inner.pack(fill="both", expand=True, padx=14, pady=12)
        if title:
            self.kit.label(inner, title, 13, "bold").pack(anchor="w")
        if subtitle:
            self.kit.label(inner, subtitle, 9, color=MUTED, wraplength=760).pack(anchor="w", pady=(2, 8))
        return outer, inner

    # -- dashboard --------------------------------------------------------
    def _view_dashboard(self, parent: Any) -> None:
        parent.grid_columnconfigure(0, weight=1)
        parent.grid_rowconfigure(2, weight=1)

        hero = self.kit.frame(parent, color=CARD, radius=14)
        hero.grid(row=0, column=0, sticky="ew", pady=(0, 10))
        hero.grid_columnconfigure(0, weight=1)
        self.kit.label(hero, "BandForge Desktop", 24, "bold", TEXT).grid(row=0, column=0, padx=18, pady=(14, 0), sticky="w")
        self.kit.label(
            hero,
            "ThinkPad X1 Carbon command centre for the Nokia phone and Mi Band 8. Wi-Fi first, USB adb fallback, BFOS everywhere.",
            11,
            color=MUTED,
            wraplength=900,
        ).grid(row=1, column=0, padx=18, pady=(2, 0), sticky="w")
        self.hero_phone = self.kit.label(hero, "Searching for BandForge...", 10, color=GOLD)
        self.hero_phone.grid(row=2, column=0, padx=18, pady=(6, 14), sticky="w")
        self.kit.button(hero, "Discover phone", self.discover, "primary", 32).grid(row=0, column=1, rowspan=2, padx=8, pady=14)
        self.kit.button(hero, "Refresh", self.refresh_status, "ghost", 32).grid(row=0, column=2, rowspan=2, padx=(0, 18), pady=14)

        metrics = self.kit.frame(parent, color=OBSIDIAN, radius=0)
        metrics.grid(row=1, column=0, sticky="ew", pady=(0, 10))
        for column in range(6):
            metrics.grid_columnconfigure(column, weight=1)
        specs = [
            ("battery", "BATTERY", EMERALD),
            ("rssi", "BLE RSSI", EMERALD),
            ("heart", "HEART RATE", DANGER),
            ("steps", "STEPS", GOLD),
            ("app", "ACTIVE BFOS APP", TEXT),
            ("os", "BFOS FLASHED", EMERALD),
        ]
        for index, (key, label, accent) in enumerate(specs):
            card = self.kit.frame(metrics, color=CARD, radius=12)
            card.grid(row=0, column=index, sticky="nsew", padx=(0 if index == 0 else 4, 0 if index == 5 else 4))
            self.kit.label(card, label, 8, "bold", MUTED).pack(anchor="w", padx=12, pady=(10, 0))
            value = self.kit.label(card, "--", 20 if key != "app" else 12, "bold", accent)
            value.pack(anchor="w", padx=12, pady=(2, 12))
            self.metrics[key] = value

        lower = self.kit.frame(parent, color=OBSIDIAN, radius=0)
        lower.grid(row=2, column=0, sticky="nsew")
        lower.grid_columnconfigure(0, weight=2)
        lower.grid_columnconfigure(1, weight=3)
        lower.grid_rowconfigure(0, weight=1)

        left = self.kit.frame(lower, color=OBSIDIAN, radius=0)
        left.grid(row=0, column=0, sticky="nsew", padx=(0, 6))
        right = self.kit.frame(lower, color=OBSIDIAN, radius=0)
        right.grid(row=0, column=1, sticky="nsew", padx=(6, 0))

        connection, connection_body = self._card(left, "Phone link", "UDP broadcast, mDNS NSD, /24 probe, then adb forward.")
        connection.pack(fill="x", pady=(0, 10))
        self.conn_label = self.kit.label(connection_body, "Not connected", 11, "bold", DANGER)
        self.conn_label.pack(anchor="w")
        self.conn_detail = self.kit.label(connection_body, "Run Discover to locate the Nokia phone.", 9, color=MUTED, wraplength=420)
        self.conn_detail.pack(anchor="w", pady=(2, 8))
        grid = self.kit.frame(connection_body, color=CARD, radius=0)
        grid.pack(fill="x")
        grid.grid_columnconfigure(1, weight=1)
        keys = [("Host", "host"), ("Port", "port"), ("API key", "api_key")]
        for row_index, (text, attribute) in enumerate(keys):
            self.kit.label(grid, text, 9, color=MUTED).grid(row=row_index, column=0, sticky="w", pady=3)
            variable = tk.StringVar(value=str(getattr(self.settings, attribute)))
            setattr(self, f"dash_{attribute}_var", variable)
            entry = self.kit.entry(
                grid,
                variable,
                show="*" if attribute == "api_key" else "",
                placeholder="auto" if attribute != "api_key" else "optional",
            )
            entry.grid(row=row_index, column=1, sticky="ew", pady=3, padx=(8, 0))
        self.dash_port_var.set(str(self.settings.port))
        self.kit.button(connection_body, "Connect to this phone", self._connect_from_dashboard, "primary", 32).pack(fill="x", pady=(8, 0))

        quick, quick_body = self._card(right, "Quick watch controls", "Every control is a real command on the phone -> BLE link.")
        quick.pack(fill="both", expand=True)
        controls = self.kit.frame(quick_body, color=CARD, radius=0)
        controls.pack(fill="x")
        for column in range(3):
            controls.grid_columnconfigure(column, weight=1)
        self.kit.button(controls, "Find Band (vibrate)", lambda: self._do_action("find_band"), "primary", 36).grid(row=0, column=0, sticky="ew", padx=4, pady=4)
        self.kit.button(controls, "DND: toggle", lambda: self._do_action("dnd"), "ghost", 36).grid(row=0, column=1, sticky="ew", padx=4, pady=4)
        self.kit.button(controls, "Full-Watch Replacement", lambda: self._do_action("replacement"), "ghost", 36).grid(row=0, column=2, sticky="ew", padx=4, pady=4)
        self.kit.button(controls, "Pause BandForge / Mi Fitness", lambda: self._do_action("pause"), "gold", 36).grid(row=1, column=0, sticky="ew", padx=4, pady=4)
        self.kit.button(controls, "Push clipboard", lambda: self._do_action("clipboard_push"), "ghost", 36).grid(row=1, column=1, sticky="ew", padx=4, pady=4)
        self.kit.button(controls, "Lock Windows", lambda: self._do_action("lock"), "danger", 36).grid(row=1, column=2, sticky="ew", padx=4, pady=4)

        info = self.kit.label(
            quick_body,
            "Contract enforced before every flash: 638,121 bytes, magic 0x1234A55A, zero 0x00 bytes in 0x2CF56-0x2F6BD and an intact 44 1E 00 trailer at 0x2F6BD.",
            9,
            color=MUTED,
            wraplength=760,
        )
        info.pack(anchor="w", pady=(10, 0))
        self.dashboard_note = self.kit.label(
            quick_body,
            "Tip: Connect -> Band Control -> Pin apps -> Keyboard Reply. Use Ctrl+Alt+B to focus the reply box.",
            9,
            color=EMERALD_BRIGHT,
            wraplength=760,
        )
        self.dashboard_note.pack(anchor="w", pady=(6, 0))

    # -- band control -----------------------------------------------------
    def _view_band(self, parent: Any) -> None:
        parent.grid_columnconfigure(0, weight=1)
        parent.grid_columnconfigure(1, weight=1)
        parent.grid_rowconfigure(0, weight=1)

        left = self.kit.frame(parent, color=OBSIDIAN, radius=0)
        left.grid(row=0, column=0, sticky="nsew", padx=(0, 6))
        right = self.kit.frame(parent, color=OBSIDIAN, radius=0)
        right.grid(row=0, column=1, sticky="nsew", padx=(6, 0))

        actions, body = self._card(left, "Watch controls", "Commands travel through the Nokia phone and its BLE link.")
        actions.pack(fill="x", pady=(0, 10))
        self.dnd_switch = self.kit.switch(body, "Do Not Disturb on the band", self._toggle_dnd, self.settings.dnd)
        self.dnd_switch.widget.pack(anchor="w", pady=4)
        self.replacement_switch = self.kit.switch(
            body, "Full-Watch Replacement Mode", self._toggle_replacement, self.settings.replacement_mode
        )
        self.replacement_switch.widget.pack(anchor="w", pady=4)
        self.pause_switch = self.kit.switch(body, "Pause BandForge (hand BLE to Mi Fitness)", self._toggle_pause, False)
        self.pause_switch.widget.pack(anchor="w", pady=4)

        row = self.kit.frame(body, color=CARD, radius=0)
        row.pack(fill="x", pady=(8, 0))
        self.kit.label(row, "Find Band seconds", 9, color=MUTED).pack(side="left")
        self.find_seconds = tk.StringVar(value="6")
        self.kit.entry(row, self.find_seconds, width=5).pack(side="left", padx=8)
        self.kit.button(row, "Vibrate now", lambda: self._do_action("find_band"), "primary", 30).pack(side="left")
        self.kit.button(body, "Refresh watch status", self.refresh_status, "ghost", 30).pack(fill="x", pady=(8, 0))

        live, live_body = self._card(left, "Live telemetry", "Parsed from /api/v1/status and the /ws stream.")
        live.pack(fill="both", expand=True)
        self.band_live = self.kit.label(live_body, "No status received yet.", 10, color=MUTED, wraplength=420)
        self.band_live.pack(anchor="w", pady=(4, 8))
        self.kit.label(live_body, "Commands are also accepted over the WebSocket when it is connected.", 9, color=MUTED, wraplength=420).pack(anchor="w")

        pinned, pinned_body = self._card(right, "Pinned offline apps", "10.0 KB is the hard budget; the phone writes only the selected payloads.")
        pinned.pack(fill="both", expand=True)
        meter_row = self.kit.frame(pinned_body, color=CARD, radius=0)
        meter_row.pack(fill="x")
        meter_row.grid_columnconfigure(0, weight=1)
        self.pinned_meter = self.kit.progress(meter_row, width=360, height=14)
        self.pinned_meter.widget.grid(row=0, column=0, sticky="ew")
        self.pinned_budget_label = self.kit.label(meter_row, "0.0 / 10.0 KB", 9, "bold", EMERALD)
        self.pinned_budget_label.grid(row=0, column=1, padx=8)

        lists = self.kit.frame(pinned_body, color=CARD, radius=0)
        lists.pack(fill="both", expand=True, pady=(8, 0))
        lists.grid_columnconfigure(0, weight=1)
        lists.grid_columnconfigure(1, weight=0)
        lists.grid_columnconfigure(2, weight=1)
        lists.grid_rowconfigure(1, weight=1)
        self.kit.label(lists, "Available", 9, "bold", MUTED).grid(row=0, column=0, sticky="w")
        self.kit.label(lists, "", 9).grid(row=0, column=1)
        self.kit.label(lists, "Pinned", 9, "bold", MUTED).grid(row=0, column=2, sticky="w")
        self.available_list = self.kit.listbox(lists, height=9)
        self.available_list.grid(row=1, column=0, sticky="nsew")
        self.pinned_list = self.kit.listbox(lists, height=9)
        self.pinned_list.grid(row=1, column=2, sticky="nsew")
        transfer = self.kit.frame(lists, color=CARD, radius=0)
        transfer.grid(row=1, column=1, padx=6)
        self.kit.button(transfer, ">>", self._pin_selected, "primary", 30).pack(pady=3)
        self.kit.button(transfer, "<<", self._unpin_selected, "ghost", 30).pack(pady=3)
        self._refresh_pinned_lists()

        buttons = self.kit.frame(pinned_body, color=CARD, radius=0)
        buttons.pack(fill="x", pady=(8, 0))
        self.kit.button(buttons, "Sync pinned apps", lambda: self._do_action("sync_pinned"), "primary", 32).pack(side="left")
        self.kit.button(buttons, "Clear selection", self._clear_pins, "ghost", 32).pack(side="left", padx=6)
        self.kit.label(
            pinned_body,
            "Selection is stored in the desktop config and sent as a single set_pinned_apps command.",
            9,
            color=MUTED,
            wraplength=420,
        ).pack(anchor="w", pady=(8, 0))

    # -- typing -----------------------------------------------------------
    def _view_typing(self, parent: Any) -> None:
        parent.grid_columnconfigure(0, weight=1)
        card, body = self._card(
            parent,
            "ThinkPad keyboard to watch",
            "Type an ASCII reply and send it to BandForge Mail, BandForge Chat, BandForge Notes or BandForge Tasks.",
        )
        card.pack(fill="both", expand=True)
        row = self.kit.frame(body, color=CARD, radius=0)
        row.pack(fill="x", pady=(0, 6))
        row.grid_columnconfigure(1, weight=1)
        self.kit.label(row, "Target app", 9, color=MUTED).grid(row=0, column=0, sticky="w")
        self.typing_target = tk.StringVar(value=TYPING_TARGETS[0])
        self.kit.option(row, TYPING_TARGETS, self.typing_target, width=220).grid(row=0, column=1, sticky="w", padx=8)
        self.kit.label(row, "Thread / folder", 9, color=MUTED).grid(row=0, column=2, sticky="w")
        self.typing_thread = tk.StringVar(value="")
        self.kit.entry(row, self.typing_thread, placeholder="optional", width=220).grid(row=0, column=3, sticky="ew", padx=8)

        self.typing_area = self.kit.textarea(body, height=8, bg=OBSIDIAN)
        self.typing_area.frame.pack(fill="both", expand=True, pady=(4, 6))
        self.typing_area.text.bind("<KeyRelease>", lambda _event: self._update_typing_preview())
        self.typing_area.text.bind("<Control-Return>", lambda _event: (self.send_typing(), "break")[1])

        self.typing_preview = self.kit.label(body, "0 / 160 ASCII characters", 9, color=MUTED, wraplength=900)
        self.typing_preview.pack(anchor="w")

        controls = self.kit.frame(body, color=CARD, radius=0)
        controls.pack(fill="x", pady=(8, 0))
        self.kit.button(controls, "Send to watch", self.send_typing, "primary", 34).pack(side="left")
        self.kit.button(controls, "Clear", lambda: (self.typing_area.clear(), self._update_typing_preview()), "ghost", 34).pack(side="left", padx=6)
        self.relay_switch = self.kit.switch(controls, "Live keyboard relay (Ctrl+Alt+B focus, Enter sends)", self._toggle_relay, False)
        self.relay_switch.widget.pack(side="left", padx=12)
        self.kit.label(
            body,
            "The keyboard relay captures printable keys only while this window has focus and no text field is active. "
            "Ctrl+Enter sends from the reply box at any time.",
            9,
            color=MUTED,
            wraplength=900,
        ).pack(anchor="w", pady=(8, 0))

    # -- bin and OTA ------------------------------------------------------
    def _view_bin(self, parent: Any) -> None:
        parent.grid_columnconfigure(0, weight=1)
        card, body = self._card(
            parent,
            "638,121-byte .bin builder, validator and OTA",
            "Build with node watch-os/tools/repack.js, verify the contract, then push through the Nokia phone to the Mi Band 8.",
        )
        card.pack(fill="both", expand=True)
        row = self.kit.frame(body, color=CARD, radius=0)
        row.pack(fill="x")
        row.grid_columnconfigure(1, weight=1)
        self.kit.label(row, "Bundle", 9, color=MUTED).grid(row=0, column=0, sticky="w")
        self.bin_path = tk.StringVar(value=str(self.settings.repo / "watch-os" / "bandforge_os.bin"))
        self.bin_entry = self.kit.entry(row, self.bin_path)
        self.bin_entry.grid(row=0, column=1, sticky="ew", padx=8)
        self.kit.button(row, "Browse", self._browse_bin, "ghost", 30).grid(row=0, column=2, padx=3)
        self.kit.button(row, "Validate", self._validate_bin_clicked, "primary", 30).grid(row=0, column=3, padx=3)

        checks = self.kit.frame(body, color=OBSIDIAN, radius=10, border=1)
        checks.pack(fill="x", pady=(10, 6))
        checks.grid_columnconfigure(0, weight=1)
        for index, key in enumerate(("size", "magic", "zero-fill", "trailer", "slot-ascii")):
            label = self.kit.label(checks, "pending", 10, color=MUTED)
            label.grid(row=index, column=0, sticky="w", padx=12, pady=1)
            self.bin_checks[key] = label
        self.bin_summary = self.kit.label(checks, "No bundle checked yet.", 9, color=MUTED)
        self.bin_summary.grid(row=5, column=0, sticky="w", padx=12, pady=(2, 8))

        self.bin_meter = self.kit.progress(body, width=700, height=14)
        self.bin_meter.widget.pack(fill="x", pady=(4, 8))
        self.meters["bin"] = self.bin_meter
        self.meters["ota"] = self.bin_meter
        buttons = self.kit.frame(body, color=CARD, radius=0)
        buttons.pack(fill="x")
        self.kit.button(buttons, "Build + validate (.bin)", lambda: self._build_bundle(False), "primary", 34).pack(side="left")
        self.kit.button(buttons, "Push OTA to watch", lambda: self._push_bundle(False), "gold", 34).pack(side="left", padx=6)
        self.kit.button(buttons, "Build + validate + OTA", lambda: self._build_bundle(True), "ghost", 34).pack(side="left")
        self.kit.button(buttons, "Open watch-os", lambda: open_in_explorer(self.settings.repo / "watch-os"), "ghost", 34).pack(side="left", padx=6)
        self.kit.button(buttons, "Use source bundle", lambda: self._validate_bin_clicked(), "ghost", 34).pack(side="left")

        self.bin_detail = self.kit.label(
            body,
            "Delete-and-retry safety: an invalid existing bundle is deleted before repack, and a failed attempt is discarded and rebuilt once.",
            9,
            color=MUTED,
            wraplength=900,
        )
        self.bin_detail.pack(anchor="w", pady=(10, 0))
        self._enable_drop(self.bin_entry, self._load_dropped_file)

    # -- video ------------------------------------------------------------
    def _view_video(self, parent: Any) -> None:
        parent.grid_columnconfigure(0, weight=1)
        card, body = self._card(
            parent,
            "MP4 to 160x90 RGB565 frames",
            f"Each frame is exactly {FRAME_BYTES:,} bytes and is pushed to BandForge Football goal replays.",
        )
        card.pack(fill="both", expand=True)
        grid = self.kit.frame(body, color=CARD, radius=0)
        grid.pack(fill="x")
        grid.grid_columnconfigure(1, weight=1)
        self.video_source = tk.StringVar(value="")
        self.video_output = tk.StringVar(value=str(desktop_folder() / "BandForge Frames"))
        self.video_fps = tk.StringVar(value="")
        self.kit.label(grid, "MP4 clip", 9, color=MUTED).grid(row=0, column=0, sticky="w")
        self.kit.entry(grid, self.video_source, placeholder="choose a video").grid(row=0, column=1, sticky="ew", padx=8)
        self.kit.button(grid, "Browse", self._browse_video, "ghost", 30).grid(row=0, column=2)
        self.kit.label(grid, "Output folder", 9, color=MUTED).grid(row=1, column=0, sticky="w", pady=(6, 0))
        self.kit.entry(grid, self.video_output).grid(row=1, column=1, sticky="ew", padx=8, pady=(6, 0))
        self.kit.button(grid, "Browse", self._browse_video_output, "ghost", 30).grid(row=1, column=2, pady=(6, 0))
        self.kit.label(grid, "Frame rate", 9, color=MUTED).grid(row=2, column=0, sticky="w", pady=(6, 0))
        self.kit.entry(grid, self.video_fps, placeholder="source fps", width=120).grid(row=2, column=1, sticky="w", padx=8, pady=(6, 0))

        self.ffmpeg_label = self.kit.label(body, "ffmpeg: " + ffmpeg_version(), 9, color=EMERALD if ffmpeg_path() else DANGER, wraplength=900)
        self.ffmpeg_label.pack(anchor="w", pady=(10, 4))
        self.video_meter = self.kit.progress(body, width=700, height=14)
        self.video_meter.widget.pack(fill="x", pady=(4, 8))
        self.meters["video"] = self.video_meter
        self.video_info_label = self.kit.label(body, "No conversion yet.", 9, color=MUTED, wraplength=900)
        self.video_info_label.pack(anchor="w")

        buttons = self.kit.frame(body, color=CARD, radius=0)
        buttons.pack(fill="x", pady=(10, 0))
        self.kit.button(buttons, "Convert to RGB565", self._convert_clicked, "primary", 34).pack(side="left")
        self.kit.button(buttons, "Push frames to watch", self._push_frames_clicked, "gold", 34).pack(side="left", padx=6)
        self.kit.button(buttons, "Open output", lambda: open_in_explorer(Path(self.video_output.get() or desktop_folder())), "ghost", 34).pack(side="left")
        self.kit.label(
            body,
            "ffmpeg is required for MP4 decode. When it is absent the app reports the exact install command instead of failing silently.",
            9,
            color=MUTED,
            wraplength=900,
        ).pack(anchor="w", pady=(10, 0))

    # -- AI ---------------------------------------------------------------
    def _view_ai(self, parent: Any) -> None:
        parent.grid_columnconfigure(0, weight=1)
        card, body = self._card(
            parent,
            "BandForge AI",
            "Gemini chat on the ThinkPad, then push a pure-ASCII summary to the watch or save it to BandForge Notes (Gnotes).",
        )
        card.pack(fill="both", expand=True)
        key_row = self.kit.frame(body, color=CARD, radius=0)
        key_row.pack(fill="x", pady=(0, 6))
        self.ai_key_label = self.kit.label(
            key_row,
            ("Gemini key: " + self.ai.key_source() + " | model " + self.ai.model)
            if self.ai.available
            else "Gemini key: not configured (set GEMINI_API_KEY or use Settings).",
            9,
            color=EMERALD if self.ai.available else GOLD,
            wraplength=900,
        )
        self.ai_key_label.pack(side="left")
        self.kit.button(key_row, "Clear chat", self._clear_ai, "ghost", 28).pack(side="right")

        self.ai_transcript = self.kit.textarea(body, height=14, bg=OBSIDIAN, readonly=True)
        self.ai_transcript.frame.pack(fill="both", expand=True, pady=(4, 8))
        self.ai_input = self.kit.textarea(body, height=4, bg=OBSIDIAN)
        self.ai_input.frame.pack(fill="x")
        self.ai_input.text.bind("<Control-Return>", lambda _event: (self._send_ai(), "break")[1])
        controls = self.kit.frame(body, color=CARD, radius=0)
        controls.pack(fill="x", pady=(8, 0))
        self.kit.button(controls, "Send (Ctrl+Enter)", self._send_ai, "primary", 34).pack(side="left")
        self.kit.button(controls, "[Push Summary to Watch]", self._push_ai_summary, "gold", 34).pack(side="left", padx=6)
        self.kit.button(controls, "[Save to Gnotes]", self._save_ai_note, "ghost", 34).pack(side="left")
        self.ai_status = self.kit.label(controls, "Ready.", 9, color=MUTED)
        self.ai_status.pack(side="left", padx=10)

    # -- watcher ----------------------------------------------------------
    def _view_watcher(self, parent: Any) -> None:
        parent.grid_columnconfigure(0, weight=1)
        parent.grid_rowconfigure(1, weight=1)
        card, body = self._card(
            parent,
            "ThinkPad Build Watcher (bfwatch)",
            "Streams APK / repack progress bars to the band. Double-buzz on success, triple-buzz on failure.",
        )
        card.grid(row=0, column=0, sticky="ew", pady=(0, 10))
        row = self.kit.frame(body, color=CARD, radius=0)
        row.pack(fill="x")
        self.watcher_switch = self.kit.switch(row, "Auto process monitor", self._toggle_watcher, self.settings.watch_watcher)
        self.watcher_switch.widget.pack(side="left")
        self.kit.label(row, "Interval (s)", 9, color=MUTED).pack(side="left", padx=(18, 6))
        self.watcher_interval = tk.StringVar(value="3")
        self.kit.entry(row, self.watcher_interval, width=5).pack(side="left")
        self.kit.button(row, "Scan now", self._scan_processes, "ghost", 30).pack(side="left", padx=8)
        self.kit.button(row, "Double-buzz test", lambda: self._buzz(True), "primary", 30).pack(side="left", padx=4)
        self.kit.button(row, "Triple-buzz test", lambda: self._buzz(False), "danger", 30).pack(side="left", padx=4)

        live, live_body = self._card(parent, "Active build processes", "psutil when installed, otherwise tasklist name matching.")
        live.grid(row=1, column=0, sticky="nsew")
        self.watcher_list = self.kit.listbox(live_body, height=8)
        self.watcher_list.pack(fill="both", expand=True, pady=(4, 6))
        self.watcher_meter = self.kit.progress(live_body, width=700, height=14)
        self.watcher_meter.widget.pack(fill="x", pady=(0, 6))
        self.watcher_label = self.kit.label(live_body, "No build process detected.", 9, color=MUTED, wraplength=900)
        self.watcher_label.pack(anchor="w")
        command_row = self.kit.frame(live_body, color=CARD, radius=0)
        command_row.pack(fill="x", pady=(8, 0))
        command_row.grid_columnconfigure(1, weight=1)
        self.kit.label(command_row, "Watch command", 9, color=MUTED).grid(row=0, column=0, sticky="w")
        self.watch_command = tk.StringVar(value="node watch-os/tools/repack.js")
        self.kit.entry(command_row, self.watch_command).grid(row=0, column=1, sticky="ew", padx=8)
        self.kit.button(command_row, "Run + stream", self._run_watched_command, "primary", 30).grid(row=0, column=2)
        self.kit.label(
            live_body,
            "CLI: python bandforge_desktop.py bfwatch --run \"node watch-os/tools/repack.js\" --label REPACK",
            9,
            color=MUTED,
            wraplength=900,
        ).pack(anchor="w", pady=(8, 0))

    # -- remote -----------------------------------------------------------
    def _view_remote(self, parent: Any) -> None:
        parent.grid_columnconfigure(0, weight=1)
        parent.grid_columnconfigure(1, weight=1)
        parent.grid_rowconfigure(0, weight=1)
        left = self.kit.frame(parent, color=OBSIDIAN, radius=0)
        left.grid(row=0, column=0, sticky="nsew", padx=(0, 6))
        right = self.kit.frame(parent, color=OBSIDIAN, radius=0)
        right.grid(row=0, column=1, sticky="nsew", padx=(6, 0))

        receiver, receiver_body = self._card(left, "PC remote receiver", "Wrist and phone commands hit this HTTP endpoint with a bearer token.")
        receiver.pack(fill="x", pady=(0, 10))
        self.remote_switch = self.kit.switch(receiver_body, "Receiver enabled", self._toggle_remote, self.settings.remote_enabled)
        self.remote_switch.widget.pack(anchor="w", pady=(0, 6))
        grid = self.kit.frame(receiver_body, color=CARD, radius=0)
        grid.pack(fill="x")
        grid.grid_columnconfigure(1, weight=1)
        self.remote_bind = tk.StringVar(value=self.settings.remote_bind)
        self.remote_port = tk.StringVar(value=str(self.settings.remote_port))
        self.remote_token = tk.StringVar(value=self.settings.remote_token)
        for index, (label, variable, show) in enumerate(
            (("Bind address", self.remote_bind, ""), ("Port", self.remote_port, ""), ("Bearer token", self.remote_token, "*"))
        ):
            self.kit.label(grid, label, 9, color=MUTED).grid(row=index, column=0, sticky="w", pady=3)
            self.kit.entry(grid, variable, show=show).grid(row=index, column=1, sticky="ew", padx=8, pady=3)
        self.kit.button(receiver_body, "Apply receiver", self._apply_remote, "primary", 32).pack(fill="x", pady=(8, 0))
        self.kit.button(receiver_body, "Generate token", self._generate_token, "ghost", 30).pack(fill="x", pady=(6, 0))
        self.remote_status = self.kit.label(receiver_body, "Receiver stopped.", 9, color=MUTED, wraplength=420)
        self.remote_status.pack(anchor="w", pady=(8, 0))

        clipboard, clipboard_body = self._card(right, "Two-way clipboard and auto-lock", "Mirrors text between ThinkPad, Nokia phone and watch.")
        clipboard.pack(fill="x", pady=(0, 10))
        self.clipboard_switch = self.kit.switch(clipboard_body, "Clipboard sync", self._toggle_clipboard, self.settings.clipboard_sync)
        self.clipboard_switch.widget.pack(anchor="w", pady=4)
        self.autolock_switch = self.kit.switch(clipboard_body, "Auto-lock Windows when RSSI drops", self._toggle_autolock, self.settings.auto_lock)
        self.autolock_switch.widget.pack(anchor="w", pady=4)
        lock_row = self.kit.frame(clipboard_body, color=CARD, radius=0)
        lock_row.pack(fill="x", pady=(4, 0))
        self.kit.label(lock_row, "RSSI threshold", 9, color=MUTED).pack(side="left")
        self.rssi_threshold = tk.StringVar(value=str(self.settings.rssi_threshold))
        self.kit.entry(lock_row, self.rssi_threshold, width=6).pack(side="left", padx=6)
        self.kit.label(lock_row, "seconds", 9, color=MUTED).pack(side="left")
        self.rssi_seconds = tk.StringVar(value=str(self.settings.rssi_drop_seconds))
        self.kit.entry(lock_row, self.rssi_seconds, width=5).pack(side="left", padx=6)
        self.kit.button(clipboard_body, "Apply thresholds", self._apply_thresholds, "ghost", 30).pack(anchor="w", pady=(8, 0))

        actions, actions_body = self._card(right, "Wrist command actions", "These run locally on the ThinkPad.")
        actions.pack(fill="both", expand=True)
        buttons = self.kit.frame(actions_body, color=CARD, radius=0)
        buttons.pack(fill="both", expand=True)
        for column in range(3):
            buttons.grid_columnconfigure(column, weight=1)
        specs = [
            ("Mute microphone", "mute_mic"),
            ("Screenshot -> Desktop", "screenshot"),
            ("Open VS Code", "vscode"),
            ("Open OpenCode", "opencode"),
            ("Alt+Tab", "alt_tab"),
            ("Switch desktop", "next_desktop"),
            ("Lock Windows", "lock"),
            ("Wake / Unlock", "unlock"),
            ("Sleep", "sleep"),
        ]
        for index, (label, action) in enumerate(specs):
            variant = "danger" if action in ("lock", "sleep") else "ghost"
            if action == "mute_mic":
                variant = "primary"
            button = self.kit.button(buttons, label, lambda name=action: self._do_action(name), variant, 34)
            button.grid(row=index // 3, column=index % 3, sticky="ew", padx=4, pady=4)

    # -- settings ---------------------------------------------------------
    def _view_settings(self, parent: Any) -> None:
        parent.grid_columnconfigure(0, weight=1)
        card, body = self._card(
            parent,
            "Settings",
            "Secrets stay in %APPDATA%\\BandForge\\desktop.json or the environment. Nothing is hardcoded.",
        )
        card.pack(fill="both", expand=True)
        grid = self.kit.frame(body, color=CARD, radius=0)
        grid.pack(fill="x")
        grid.grid_columnconfigure(1, weight=1)
        self.settings_vars: Dict[str, Any] = {}
        specs = [
            ("Phone host", "host", "", "auto-discovered"),
            ("Phone port", "port", "", "8765"),
            ("Phone API key", "api_key", "*", "Bearer token from the phone"),
            ("Gemini API key", "gemini_api_key", "*", "or GEMINI_API_KEY"),
            ("Gemini model", "gemini_model", "", "gemini-2.0-flash"),
            ("Repository root", "repo_root", "", "BandForge checkout"),
        ]
        for index, (label, attribute, show, hint) in enumerate(specs):
            self.kit.label(grid, label, 9, color=MUTED).grid(row=index, column=0, sticky="w", pady=4)
            variable = tk.StringVar(value=str(getattr(self.settings, attribute)))
            self.settings_vars[attribute] = variable
            self.kit.entry(grid, variable, show=show, placeholder=hint).grid(row=index, column=1, sticky="ew", padx=8, pady=4)
        self.kit.label(grid, "Source of the Gemini key", 9, color=MUTED).grid(row=6, column=0, sticky="w", pady=4)
        self.settings_key_source = self.kit.label(grid, self.ai.key_source(), 9, color=EMERALD)
        self.settings_key_source.grid(row=6, column=1, sticky="w", padx=8, pady=4)

        self.settings_toggles = {}
        for index, (label, attribute) in enumerate(
            (
                ("Auto-connect on launch", "auto_connect"),
                ("Local /24 scan fallback", "scan_fallback"),
                ("Minimize to system tray", "minimize_to_tray"),
            )
        ):
            control = self.kit.switch(body, label, None, bool(getattr(self.settings, attribute)))
            control.widget.pack(anchor="w", pady=3)
            self.settings_toggles[attribute] = control

        buttons = self.kit.frame(body, color=CARD, radius=0)
        buttons.pack(fill="x", pady=(10, 0))
        self.kit.button(buttons, "Save settings", self._save_settings, "primary", 34).pack(side="left")
        self.kit.button(buttons, "Test phone", self.discover, "ghost", 34).pack(side="left", padx=6)
        self.kit.button(buttons, "Test Gemini", self._test_gemini, "ghost", 34).pack(side="left")
        self.kit.button(buttons, "Open config folder", lambda: open_in_explorer(config_path().parent), "ghost", 34).pack(side="left", padx=6)
        self.kit.button(buttons, "Reveal config", lambda: open_in_explorer(config_path()), "ghost", 34).pack(side="left")

        info = self.kit.label(
            body,
            "Config file: " + str(config_path()) + "\n"
            "The PC receiver binds to loopback unless an explicit bind address and bearer token are set.\n"
            "Windows unlock: LockWorkStation() is always available; synthetic PIN entry depends on the secure-desktop policy.",
            9,
            color=MUTED,
            wraplength=900,
            justify="left",
        )
        info.pack(anchor="w", pady=(14, 0))

        # -- queue, logging and status ---------------------------------------
    def _post_ui(self, callback: Callable[[], None]) -> None:
        self.queue.put(("call", callback))

    def log(self, text: str) -> None:
        self.queue.put(("log", str(text)))

    def _append_log(self, text: str) -> None:
        stamp = time.strftime("%H:%M:%S")
        line = f"[{stamp}] {text}"
        self.log_lines.append(line)
        if len(self.log_lines) > 300:
            self.log_lines = self.log_lines[-300:]
        self.activity.set("\n".join(self.log_lines[-120:]))
        if self.status_line is not None:
            self.status_line.configure(text=text[:220])

    def _clear_log(self) -> None:
        self.log_lines = []
        self.activity.clear()
        self.status_line.configure(text="Log cleared.")

    def _drain(self) -> None:
        try:
            for _ in range(250):
                try:
                    kind, payload = self.queue.get_nowait()
                except queue.Empty:
                    break
                if kind == "log":
                    self._append_log(str(payload))
                elif kind == "call":
                    try:
                        payload()
                    except Exception as exc:
                        self._append_log(f"UI callback failed: {type(exc).__name__}: {exc}")
                elif kind == "status":
                    self._apply_status(payload)
                elif kind == "link":
                    up, detail = payload
                    self._apply_link(bool(up), str(detail))
                elif kind == "event":
                    self._apply_event(payload)
                elif kind == "endpoint":
                    self._adopt_endpoint(payload)
                elif kind == "binreport":
                    self._apply_bin_report(payload)
                elif kind == "procs":
                    self._apply_processes(payload)
                elif kind == "ai_reply":
                    self._apply_ai_reply(payload)
                elif kind == "progress":
                    key, percent, detail = payload
                    self._apply_progress(key, percent, detail)
                elif kind == "settings":
                    self._refresh_settings_labels()
        except Exception as exc:
            self._append_log(f"Queue error: {type(exc).__name__}: {exc}")
        if not self._stop.is_set():
            self.root.after(120, self._drain)

    def _apply_link(self, up: bool, detail: str) -> None:
        if up:
            self.link_pill.configure(text="CONNECTED", text_color=EMERALD)
            self.header_detail.configure(text=detail)
            self.conn_label.configure(text="Linked to " + detail, text_color=EMERALD)
            self.conn_detail.configure(text="HTTP API polling every 2.5 s and WebSocket streaming.")
        else:
            self.link_pill.configure(text="OFFLINE", text_color=DANGER)
            self.header_detail.configure(text=detail[:80])
            self.conn_label.configure(text="Not connected", text_color=DANGER)
            self.conn_detail.configure(text=detail[:140])

    def _apply_status(self, status: Dict[str, Any]) -> None:
        if not isinstance(status, dict):
            return
        battery = status.get("battery")
        rssi = status.get("rssi")
        heart = status.get("heart_rate")
        steps = status.get("steps")
        self.metrics["battery"].configure(
            text=f"{battery}%" if battery is not None else "--",
            text_color=DANGER if isinstance(battery, int) and battery < 20 else EMERALD,
        )
        self.metrics["rssi"].configure(
            text=f"{rssi} dBm" if rssi is not None else "--",
            text_color=EMERALD if isinstance(rssi, int) and rssi > -70 else GOLD if isinstance(rssi, int) and rssi > -85 else DANGER,
        )
        self.metrics["heart"].configure(text=f"{heart}" if heart is not None else "--")
        self.metrics["steps"].configure(text=f"{steps:,}" if steps is not None else "--")
        self.metrics["app"].configure(text=(status.get("active_app") or "launcher")[:20])
        self.metrics["os"].configure(
            text="YES" if status.get("os_flashed") else "NO",
            text_color=EMERALD if status.get("os_flashed") else GOLD,
        )
        dnd = "DND ON" if status.get("dnd") else "DND off"
        replacement = "Replacement ON" if status.get("replacement_mode") else "Replacement off"
        self.band_live.configure(text=describe_status(status) + f" | {dnd} | {replacement}")
        self.hero_phone.configure(
            text=("Phone linked: " + (status.get("address") or "Mi Band 8") + " | " + describe_status(status))
            if status.get("connected")
            else "Phone online; the band is not connected over BLE yet."
        )
        self._status_sync = True
        try:
            self.dnd_switch.set(bool(status.get("dnd")))
            self.replacement_switch.set(bool(status.get("replacement_mode")))
        finally:
            self._status_sync = False
        if self.settings.auto_lock and self.guard.evaluate(status):
            self.log(f"Watch RSSI stayed below {self.settings.rssi_threshold} dBm; locking Windows.")
            self._do_action("lock")

    def _apply_event(self, event: Dict[str, Any]) -> None:
        if not isinstance(event, dict):
            return
        kind = str(event.get("type") or event.get("event") or "").lower()
        if kind == "clipboard" or "clipboard" in kind:
            text = str(event.get("text") or event.get("body") or "")
            if text:
                self.clipboard.set(text)
                if self.clipboard_sync is not None:
                    self.clipboard_sync.note_remote(text)
                self.log(f"Clipboard received from the phone ({len(text)} chars).")
            return
        if kind in ("toast", "notice", "message"):
            self.log(str(event.get("text") or event.get("message") or event.get("body") or "Phone event"))
            return
        if kind in ("command", "action", "remote"):
            action = str(event.get("action") or event.get("command") or "").strip()
            args = event.get("args") if isinstance(event.get("args"), dict) else {}
            if action:
                try:
                    result = self._execute_action(action, args)
                    self.log(f"Wrist command {action}: {result.get('detail') or result}")
                except Exception as exc:
                    self.log(f"Wrist command {action} failed: {exc}")
            return
        if kind == "binary":
            self.log(f"Binary frame received from the phone ({event.get('bytes')} bytes).")
            return
        self.log("Phone event: " + json.dumps(event, separators=(",", ":"))[:240])

    def _adopt_endpoint(self, endpoint: PhoneEndpoint) -> None:
        self.settings.host = endpoint.host
        self.settings.port = endpoint.port
        self.dash_host_var.set(endpoint.host)
        self.dash_port_var.set(str(endpoint.port))
        self.client.configure(endpoint)
        self.hero_phone.configure(text=f"Phone link: {endpoint.label}")
        self._apply_link(True, endpoint.label)
        self.log(f"Connected to BandForge phone at {endpoint.label}.")

        def work() -> None:
            try:
                self.client.fetch_status()
            except PhoneError as exc:
                self.log(f"Status request failed: {exc}")

        threading.Thread(target=work, name="BandForgeStatus", daemon=True).start()

    def _apply_progress(self, key: str, percent: int, detail: str) -> None:
        meter = self.meters.get(key)
        if meter is not None:
            meter.set(max(0.0, min(100.0, float(percent))) / 100.0)
        if key == "bin":
            self.bin_detail.configure(text=f"{progress_bar('Bundle', int(percent))} {detail}"[:160])
        elif key == "video":
            self.video_info_label.configure(text=f"{progress_bar('Frames', int(percent))} {detail}"[:160])
        elif key == "ota":
            self.bin_detail.configure(text=f"{progress_bar('OTA', int(percent))} {detail}"[:160])

    def _apply_bin_report(self, report: BinReport) -> None:
        marks = {"ok": "[PASS]", "bad": "[FAIL]"}
        for check in report.checks:
            label = self.bin_checks.get(check.key)
            if label is not None:
                label.configure(
                    text=f"{marks['ok'] if check.ok else marks['bad']} {check.label} - {check.detail}",
                    text_color=EMERALD if check.ok else DANGER,
                )
        self.bin_summary.configure(
            text=f"{report.summary()} | SHA-256 {report.sha256[:16]}..." if report.sha256 else report.summary(),
            text_color=EMERALD if report.ok else DANGER,
        )
        self.bin_detail.configure(
            text=("Bundle is flashable. " if report.ok else "Bundle is NOT flashable. ") + describe_report(report).replace("\n", " | ")[:900]
        )
        if report.path:
            self.bin_path.set(str(report.path))

    def _apply_processes(self, processes: Sequence[BuildProcess]) -> None:
        if not hasattr(self, "watcher_list"):
            return
        self.watcher_list.delete(0, "end")
        highest = 0
        for process in processes:
            percent = process_progress(process)
            highest = max(highest, percent)
            self.watcher_list.insert(
                "end",
                f"{process.pid:>6}  {process.category:<10} {process.name:<18} {int(process.elapsed()):>4}s  {percent:>3}%",
            )
        self.watcher_meter.set(highest / 100.0)
        self.watcher_label.configure(
            text=f"{len(processes)} build process(es) detected; streaming progress bars to the watch." if processes else "No build process detected.",
            text_color=EMERALD if processes else MUTED,
        )

    def _apply_ai_reply(self, text: str) -> None:
        self.ai_history.append(("assistant", text))
        self.ai_transcript.append("\nBandForge AI\n" + text + "\n")
        self.ai_status.configure(text="Answered. Push a summary or save it to Gnotes.", text_color=EMERALD)
        self.log("BandForge AI replied.")

    # -- connection -------------------------------------------------------
    def _connect_from_dashboard(self) -> None:
        host = self.dash_host_var.get().strip()
        port_text = self.dash_port_var.get().strip()
        key = self.dash_api_key_var.get().strip()
        if not host:
            self.discover()
            return
        self.settings.api_key = key
        self.settings.port = parse_port(port_text, DEFAULT_API_PORT)
        endpoint = PhoneEndpoint(host, self.settings.port, "dashboard", key)
        self._adopt_endpoint(endpoint)

    def discover(self) -> None:
        self.log("Discovering BandForge: UDP broadcast, mDNS, USB adb forward, then a local /24 probe.")

        def work() -> None:
            try:
                endpoint = discover_phone(self.settings, timeout=4.0, logger=self.log)
            except Exception as exc:
                self.log(f"Discovery failed: {type(exc).__name__}: {exc}")
                return
            if endpoint is None:
                self.queue.put(("link", (False, "No BandForge phone found")))
                return
            self.queue.put(("endpoint", endpoint))

        threading.Thread(target=work, name="BandForgeDiscovery", daemon=True).start()

    def refresh_status(self) -> None:
        if self.client.endpoint is None:
            self.log("No phone linked. Run Discover first.")
            return

        def work() -> None:
            try:
                status = self.client.fetch_status()
                self.log("Watch status refreshed: " + describe_status(status))
            except PhoneError as exc:
                self.log(f"Status refresh failed: {exc}")

        threading.Thread(target=work, name="BandForgeStatus", daemon=True).start()

    def _poller_loop(self) -> None:
        last_error = ""
        while not self._stop.is_set():
            if self.client.endpoint is not None:
                try:
                    self.client.fetch_status()
                    last_error = ""
                except PhoneError as exc:
                    message = str(exc)
                    if message != last_error:
                        last_error = message
                        self.queue.put(("log", f"Status poll: {message}"))
                    self.queue.put(("link", (False, message[:100])))
            if self._stop.wait(2.5):
                break

    # -- watch commands ---------------------------------------------------
    def _toggle_dnd(self) -> None:
        if self._status_sync:
            return
        target = self.dnd_switch.get()
        self.settings.dnd = target

        def work() -> None:
            try:
                self.client.set_dnd(target)
                self.log(f"Do Not Disturb {'enabled' if target else 'disabled'} on the watch.")
            except PhoneError as exc:
                self.log(f"DND command failed: {exc}")

        threading.Thread(target=work, name="BandForgeDnd", daemon=True).start()

    def _toggle_replacement(self) -> None:
        if self._status_sync:
            return
        target = self.replacement_switch.get()
        self.settings.replacement_mode = target

        def work() -> None:
            try:
                self.client.set_replacement_mode(target)
                self.log(f"Full-Watch Replacement Mode {'ON' if target else 'OFF'}.")
            except PhoneError as exc:
                self.log(f"Replacement Mode command failed: {exc}")

        threading.Thread(target=work, name="BandForgeReplacement", daemon=True).start()

    def _toggle_pause(self) -> None:
        target = self.pause_switch.get()

        def work() -> None:
            try:
                self.client.pause_for_mi_fitness(target)
                self.log("BandForge paused; Mi Fitness can take the BLE link." if target else "BandForge resumed BLE control.")
            except PhoneError as exc:
                self.log(f"Pause command failed: {exc}")

        threading.Thread(target=work, name="BandForgePause", daemon=True).start()

    def _do_action(self, name: str) -> None:
        def work() -> None:
            try:
                result = self._execute_action(name, {})
                self.log(str(result.get("detail") or result))
            except Exception as exc:
                self.log(f"{name} failed: {type(exc).__name__}: {exc}")

        threading.Thread(target=work, name=f"BandForgeAction-{name}", daemon=True).start()

    def _execute_action(self, name: str, args: Dict[str, Any]) -> Dict[str, Any]:
        action = name.strip().lower().replace(" ", "_").replace("-", "_")
        if action in ("find_band", "find", "vibrate"):
            seconds = safe_int(args.get("seconds"), 6) or 6
            result = self.client.find_band(seconds)
            return {"ok": True, "detail": f"Find Band sent for {seconds}s.", "result": result}
        if action in ("dnd", "toggle_dnd"):
            target = args.get("enabled")
            target = (not self.settings.dnd) if target is None else safe_bool(target)
            self.settings.dnd = bool(target)
            self.client.set_dnd(bool(target))
            self._post_ui(lambda: self.dnd_switch.set(bool(target)))
            return {"ok": True, "detail": f"DND {'on' if target else 'off'}.", "dnd": bool(target)}
        if action in ("replacement", "replacement_mode", "full_watch_replacement"):
            target = args.get("enabled")
            target = (not self.settings.replacement_mode) if target is None else safe_bool(target)
            self.settings.replacement_mode = bool(target)
            self.client.set_replacement_mode(bool(target))
            self._post_ui(lambda: self.replacement_switch.set(bool(target)))
            return {"ok": True, "detail": f"Replacement Mode {'on' if target else 'off'}.", "enabled": bool(target)}
        if action in ("pause", "pause_bandforge", "mi_fitness"):
            target = args.get("paused")
            target = (not self.pause_switch.get()) if target is None else safe_bool(target)
            self.client.pause_for_mi_fitness(bool(target))
            self._post_ui(lambda: self.pause_switch.set(bool(target)))
            return {"ok": True, "detail": "BandForge paused for Mi Fitness." if target else "BandForge resumed.", "paused": bool(target)}
        if action in ("clipboard_push", "push_clipboard"):
            text = self.clipboard.get()
            if not text:
                raise ActionError("The ThinkPad clipboard is empty.")
            self.client.clipboard_sync(text, "pc")
            return {"ok": True, "detail": f"Clipboard pushed ({len(text)} chars)."}
        if action in ("sync_pinned", "pinned"):
            self.client.sync_pinned_apps(self.settings.pinned_apps)
            return {"ok": True, "detail": f"Pinned apps synced ({len(self.settings.pinned_apps)} apps)."}
        if action in ("mute_mic", "mic_mute", "microphone"):
            detail = self.actions.set_microphone_mute()
            return {"ok": True, "detail": detail}
        if action in ("speaker_mute", "mute_speaker", "volume"):
            detail = self.actions.set_speaker_mute()
            return {"ok": True, "detail": detail}
        if action == "screenshot":
            path = self.actions.screenshot()
            return {"ok": True, "detail": f"Screenshot saved to {path}.", "path": str(path)}
        if action in ("vscode", "open_vscode", "code"):
            return {"ok": True, "detail": self.actions.open_target("vscode")}
        if action in ("opencode", "open_opencode"):
            return {"ok": True, "detail": self.actions.open_target("opencode")}
        if action in ("repo", "folder", "open_repo"):
            return {"ok": True, "detail": self.actions.open_target("repo")}
        if action in ("alt_tab", "alttab"):
            return {"ok": True, "detail": self.actions.alt_tab()}
        if action in ("next_desktop", "switch_desktop", "virtual_desktop"):
            direction = 1 if safe_int(args.get("direction"), 1) >= 0 else -1
            return {"ok": True, "detail": self.actions.switch_desktop(direction)}
        if action in ("previous_desktop", "prev_desktop"):
            return {"ok": True, "detail": self.actions.switch_desktop(-1)}
        if action == "lock":
            return {"ok": True, "detail": self.actions.lock()}
        if action in ("unlock", "wake"):
            pin = str(args.get("pin") or "")
            if action == "wake" and not pin:
                return {"ok": True, "detail": self.actions.wake()}
            return {"ok": True, "detail": self.actions.unlock(pin)}
        if action == "sleep":
            return {"ok": True, "detail": self.actions.sleep()}
        if action in ("buzz_success", "double_buzz"):
            self.watch_session.buzz_success()
            return {"ok": True, "detail": "Double-buzz sent."}
        if action in ("buzz_failure", "triple_buzz"):
            self.watch_session.buzz_failure()
            return {"ok": True, "detail": "Triple-buzz sent."}
        if action == "status":
            return {"ok": True, "detail": describe_status(self.client.status), "status": self.client.status}
        raise ActionError(f"Unknown action: {name}")

    def actions_list(self) -> List[Dict[str, str]]:
        entries = [
            ("find_band", "Vibrate the band"),
            ("dnd", "Toggle Do Not Disturb"),
            ("replacement", "Toggle Full-Watch Replacement Mode"),
            ("pause", "Pause BandForge / hand BLE to Mi Fitness"),
            ("clipboard", "Read or write the ThinkPad clipboard"),
            ("mute_mic", "Mute the microphone"),
            ("speaker_mute", "Mute the speakers"),
            ("screenshot", "Save a screenshot to the Desktop"),
            ("open_vscode", "Open VS Code at the BandForge repository"),
            ("open_opencode", "Launch OpenCode"),
            ("alt_tab", "Alt+Tab"),
            ("next_desktop", "Switch virtual desktop right"),
            ("previous_desktop", "Switch virtual desktop left"),
            ("lock", "Lock Windows"),
            ("wake", "Wake the display"),
            ("unlock", "Send a PIN to the sign-in desktop"),
            ("sleep", "Suspend Windows"),
            ("status", "Return the latest watch telemetry"),
        ]
        return [{"action": action, "description": description} for action, description in entries]

    def handle_remote_action(self, action: str, args: Dict[str, Any]) -> Dict[str, Any]:
        result = self._execute_action(action, args or {})
        self.queue.put(("log", f"Remote action {action}: {result.get('detail') or result}"))
        return result

    # -- pinned apps ------------------------------------------------------
    def _refresh_pinned_lists(self) -> None:
        if not hasattr(self, "available_list"):
            return
        self.available_list.delete(0, "end")
        self.pinned_list.delete(0, "end")
        sizes = dict(PINNABLE_APPS)
        pinned = [name for name in self.settings.pinned_apps if name in sizes]
        for name, size in PINNABLE_APPS:
            if name not in pinned:
                self.available_list.insert("end", f"{name:<30} {size:>5} B")
        for name in pinned:
            self.pinned_list.insert("end", f"{name:<30} {sizes.get(name, 0):>5} B")
        used = sum(sizes.get(name, 0) for name in pinned)
        self.pinned_meter.set(min(1.0, used / PINNED_BUDGET))
        self.pinned_budget_label.configure(
            text=f"{used / 1024:.1f} / 10.0 KB" + (" OVER BUDGET" if used > PINNED_BUDGET else ""),
            text_color=DANGER if used > PINNED_BUDGET else EMERALD,
        )

    def _pin_selected(self) -> None:
        selection = list(self.available_list.curselection())
        if not selection:
            return
        chosen = [PINNABLE_APPS[index][0] for index in selection if 0 <= index < len(PINNABLE_APPS)]
        pinned = [name for name in self.settings.pinned_apps if name in dict(PINNABLE_APPS)]
        for name in chosen:
            if name not in pinned:
                pinned.append(name)
        self.settings.pinned_apps = pinned
        self._refresh_pinned_lists()

    def _unpin_selected(self) -> None:
        selection = list(self.pinned_list.curselection())
        if not selection:
            return
        sizes = dict(PINNABLE_APPS)
        pinned = [name for name in self.settings.pinned_apps if name in sizes]
        remove = {pinned[index] for index in selection if 0 <= index < len(pinned)}
        self.settings.pinned_apps = [name for name in pinned if name not in remove]
        self._refresh_pinned_lists()

    def _clear_pins(self) -> None:
        self.settings.pinned_apps = []
        self._refresh_pinned_lists()

    # -- typing -----------------------------------------------------------
    def _focus_typing(self) -> None:
        self.show_view("typing")
        try:
            self.typing_area.text.focus_set()
        except Exception:
            pass

    def _update_typing_preview(self) -> None:
        raw = self.typing_area.get()
        sanitized = watch_ascii(raw, limit=1500)
        self.typing_preview.configure(
            text=f"{len(sanitized)} / 1500 ASCII characters | {sanitized[:140]}",
            text_color=MUTED if len(sanitized) < 1400 else GOLD,
        )

    def send_typing(self) -> None:
        body = watch_ascii(self.typing_area.get(), limit=1500)
        if not body:
            self.log("Nothing to send: type a reply first.")
            return
        target = self.typing_target.get()
        thread = watch_ascii(self.typing_thread.get(), limit=64)

        def work() -> None:
            try:
                self.client.push_message(target, body, title="REPLY", thread=thread, kind="reply")
                self.log(f"Sent {len(body)} ASCII characters to {target}.")
                self._post_ui(lambda: (self.typing_area.clear(), self._update_typing_preview()))
            except PhoneError as exc:
                self.log(f"Keyboard reply failed: {exc}")

        threading.Thread(target=work, name="BandForgeTyping", daemon=True).start()

    def _toggle_relay(self) -> None:
        enabled = self.relay_switch.get()
        self.relay_enabled = enabled
        if enabled:
            self.root.bind("<KeyPress>", self._relay_key, add="+")
            self.root.focus_set()
            self.log("Keyboard relay armed. Type to the watch; Enter sends, Backspace deletes, Escape exits.")
        else:
            try:
                self.root.unbind("<KeyPress>")
            except Exception:
                pass
            self.root.bind("<Control-Alt-b>", lambda _event: self._focus_typing())
            self.log("Keyboard relay disarmed.")

    def _relay_key(self, event: Any) -> Optional[str]:
        if not getattr(self, "relay_enabled", False):
            return None
        focus = self.root.focus_get()
        if focus is not None and focus.winfo_class() in ("Entry", "Text", "TEntry", "TCombobox"):
            return None
        if event.keysym == "Escape":
            self.relay_switch.set(False)
            self._toggle_relay()
            return "break"
        if event.keysym == "Return":
            self.send_typing()
            return "break"
        if event.keysym == "BackSpace":
            current = self.typing_area.get()
            self.typing_area.set(current[:-1])
            self._update_typing_preview()
            return "break"
        character = event.char
        if character and 0x20 <= ord(character) <= 0x7E:
            self.typing_area.append(character, newline=False)
            self._update_typing_preview()
            return "break"
        return None

    # -- bin builder ------------------------------------------------------
    def _browse_bin(self) -> None:
        if filedialog is None:
            return
        chosen = filedialog.askopenfilename(
            title="Choose a BandForge .bin",
            initialdir=str(self.settings.repo / "watch-os"),
            filetypes=[("BandForge bundle", "*.bin"), ("All files", "*.*")],
        )
        if chosen:
            self.bin_path.set(chosen)
            self._validate_bin_clicked()

    def _validate_bin_clicked(self) -> None:
        target = Path(self.bin_path.get().strip())
        self.log(f"Validating {target} ...")

        def work() -> None:
            report = validate_bin_file(target)
            self.queue.put(("binreport", report))
            self.log(describe_report(report))

        threading.Thread(target=work, name="BandForgeValidate", daemon=True).start()

    def _build_bundle(self, and_push: bool) -> None:
        self.log("Building the 638,121-byte bundle with node watch-os/tools/repack.js ...")

        def progress(percent: int, detail: str) -> None:
            self.queue.put(("progress", ("bin", percent, detail)))

        def work() -> None:
            try:
                path, report = self.builder.build(progress)
                self.last_bundle = path
                self.queue.put(("binreport", report))
                if and_push:
                    self._push_path(path)
            except BuildError as exc:
                self.log(f"Build failed: {exc}")
                self.queue.put(("progress", ("bin", 0, "build failed")))

        threading.Thread(target=work, name="BandForgeBuild", daemon=True).start()

    def _push_bundle(self, from_last: bool) -> None:
        target = self.last_bundle if from_last and self.last_bundle else Path(self.bin_path.get().strip())
        if not target.is_file():
            self.log(f"Bundle not found: {target}")
            return
        report = validate_bin_file(target)
        self._apply_bin_report(report)
        if not report.ok:
            self.log("Refusing to push: the bundle fails the binary contract.")
            return

        def progress(percent: int, detail: str) -> None:
            self.queue.put(("progress", ("ota", percent, detail)))

        def work() -> None:
            try:
                data = target.read_bytes()
                self.client.ota_send(data, name=target.name, progress=progress)
                self.log(f"OTA complete: {target.name} ({len(data):,} bytes) delivered through the phone.")
            except (OSError, PhoneError, BuildError) as exc:
                self.log(f"OTA failed: {exc}")

        threading.Thread(target=work, name="BandForgeOta", daemon=True).start()

    def _push_path(self, path: Path) -> None:
        self.bin_path.set(str(path))
        self._push_bundle(True)

    def _load_dropped_file(self, raw: str) -> None:
        value = raw.strip().strip("{}").strip('"')
        if not value:
            return
        target = Path(value)
        if target.suffix.lower() in (".mp4", ".mov", ".mkv", ".webm"):
            self.video_source.set(str(target))
            self.show_view("video")
            self.log(f"Dropped video loaded: {target}")
            return
        self.bin_path.set(str(target))
        self.show_view("bin")
        self._validate_bin_clicked()

    def _enable_drop(self, widget: Any, callback: Callable[[str], None]) -> None:
        self.drop_enabled = False
        try:
            from tkinterdnd2 import DND_FILES  # type: ignore
        except Exception:
            self.log("Drag-and-drop is not available (tkinterdnd2 is not installed); use Browse or pass a file path.")
            return
        try:
            widget.drop_target_register(DND_FILES)
            widget.dnd_bind("<<Drop>>", lambda event: callback(str(event.data)))
            self.drop_enabled = True
            self.log("Drag-and-drop armed on the bundle field.")
        except Exception as exc:
            self.log(f"Drag-and-drop could not be armed: {exc}")

    # -- video ------------------------------------------------------------
    def _browse_video(self) -> None:
        if filedialog is None:
            return
        chosen = filedialog.askopenfilename(
            title="Choose an MP4 clip",
            filetypes=[("Video", "*.mp4 *.mov *.mkv *.webm"), ("All files", "*.*")],
        )
        if chosen:
            self.video_source.set(chosen)

    def _browse_video_output(self) -> None:
        if filedialog is None:
            return
        chosen = filedialog.askdirectory(title="Choose the frame output folder")
        if chosen:
            self.video_output.set(chosen)

    def _convert_clicked(self) -> None:
        source = Path(self.video_source.get().strip())
        output = Path(self.video_output.get().strip() or (desktop_folder() / "BandForge Frames"))
        if not source.is_file():
            self.log(f"Video not found: {source}")
            return
        fps = None
        if self.video_fps.get().strip():
            fps = safe_int(self.video_fps.get().strip(), 0)
            if not fps or fps <= 0:
                self.log("Frame rate must be a positive number or empty.")
                return
        self.log(f"Converting {source.name} to 160x90 RGB565 frames ...")

        def progress(percent: int, detail: str) -> None:
            self.queue.put(("progress", ("video", percent, detail)))

        def work() -> None:
            try:
                if source.suffix.lower() in (".png", ".jpg", ".jpeg", ".bmp", ".webp"):
                    result = convert_image(source, output, progress)
                else:
                    result = convert_video(source, output, fps=fps, progress=progress, logger=self.log)
                self.last_manifest = Path(result["manifest"])
                self.queue.put(
                    (
                        "call",
                        lambda: self.video_info_label.configure(
                            text=f"{result['frames']} frames | {result['bytes']:,} bytes | {result['dir']}",
                            text_color=EMERALD,
                        ),
                    )
                )
                self.log(f"Frame conversion complete: {result['frames']} frames at {FRAME_BYTES:,} bytes each.")
            except VideoError as exc:
                self.log(f"Conversion failed: {exc}")
                self.queue.put(("call", lambda: self.video_info_label.configure(text=f"Conversion failed: {exc}", text_color=DANGER)))

        threading.Thread(target=work, name="BandForgeVideo", daemon=True).start()

    def _push_frames_clicked(self) -> None:
        manifest = self.last_manifest
        if manifest is None or not Path(manifest).is_file():
            self.log("Convert a clip first so a frames manifest exists.")
            return

        def progress(percent: int, detail: str) -> None:
            self.queue.put(("progress", ("video", percent, detail)))

        def work() -> None:
            try:
                self.client.push_frames(Path(manifest), progress=progress)
                self.log("Goal-replay frames delivered to BandForge Football on the watch.")
            except (OSError, PhoneError) as exc:
                self.log(f"Frame push failed: {exc}")

        threading.Thread(target=work, name="BandForgeFrames", daemon=True).start()

    # -- AI ---------------------------------------------------------------
    def _clear_ai(self) -> None:
        self.ai_history = []
        self.ai_transcript.clear()
        self.ai_status.configure(text="Chat cleared.", text_color=MUTED)

    def _send_ai(self) -> None:
        prompt = self.ai_input.get().strip()
        if not prompt:
            self.ai_status.configure(text="Type a question first.", text_color=GOLD)
            return
        self.ai_transcript.append("\nYou\n" + prompt + "\n")
        self.ai_input.clear()
        self.ai_status.configure(text="Gemini is thinking...", text_color=GOLD)
        history = list(self.ai_history[-12:])
        self.ai_history.append(("user", prompt))

        def work() -> None:
            try:
                reply = self.ai.chat(prompt, history)
                self.queue.put(("ai_reply", reply))
            except AIError as exc:
                self.log(f"BandForge AI: {exc}")
                self.queue.put(("call", lambda: self._ai_error(str(exc))))

        threading.Thread(target=work, name="BandForgeAI", daemon=True).start()

    def _ai_error(self, message: str) -> None:
        self.ai_status.configure(text="Gemini request failed.", text_color=DANGER)
        self.ai_transcript.append("\nBandForge AI\n[error] " + message + "\n")

    def _last_ai_text(self) -> str:
        for role, text in reversed(self.ai_history):
            if role == "assistant" and text.strip():
                return text
        return ""

    def _push_ai_summary(self) -> None:
        source = self._last_ai_text()
        if not source:
            self.ai_status.configure(text="Ask BandForge AI something first.", text_color=GOLD)
            return
        summary = BandForgeAI.summary_for_watch(source)
        if not summary:
            self.ai_status.configure(text="The last answer has no ASCII summary.", text_color=GOLD)
            return

        def work() -> None:
            try:
                self.client.push_message("BandForge AI", summary, title="AI SUMMARY", kind="summary")
                self.log("AI summary pushed to BandForge AI on the watch.")
                self._post_ui(lambda: self.ai_status.configure(text="Summary pushed to the watch.", text_color=EMERALD))
            except PhoneError as exc:
                self.log(f"Summary push failed: {exc}")

        threading.Thread(target=work, name="BandForgeAIPush", daemon=True).start()

    def _save_ai_note(self) -> None:
        source = self._last_ai_text()
        if not source:
            self.ai_status.configure(text="Ask BandForge AI something first.", text_color=GOLD)
            return
        title = "BandForge AI " + dt.datetime.now().strftime("%d %b %H:%M")
        body = watch_ascii(source, limit=1800, keep_newlines=True)

        def work() -> None:
            try:
                self.client.save_note(title, body, folder="AI")
                self.log("AI answer saved to BandForge Notes (Gnotes) on the watch.")
                self._post_ui(lambda: self.ai_status.configure(text="Saved to BandForge Notes.", text_color=EMERALD))
            except PhoneError as exc:
                self.log(f"Gnotes save failed: {exc}")

        threading.Thread(target=work, name="BandForgeAINote", daemon=True).start()

    # -- watcher ----------------------------------------------------------
    def _toggle_watcher(self) -> None:
        enabled = self.watcher_switch.get()
        self.settings.watch_watcher = enabled
        if enabled:
            self._start_watcher()
        else:
            self._stop_watcher()

    def _start_watcher(self) -> None:
        if self.watch_thread and self.watch_thread.is_alive():
            return
        self.watch_stop = threading.Event()
        interval = safe_int(self.watcher_interval.get().strip(), 3) or 3

        def on_update(processes: Sequence[BuildProcess]) -> None:
            self.queue.put(("procs", list(processes)))

        def work() -> None:
            self.log(f"Build watcher monitoring every {interval}s.")
            self.watch_session.monitor_loop(interval, self.watch_stop, on_update=on_update)

        self.watch_thread = threading.Thread(target=work, name="BandForgeWatcher", daemon=True)
        self.watch_thread.start()

    def _stop_watcher(self) -> None:
        self.watch_stop.set()
        self.watch_thread = None
        self.log("Build watcher stopped.")

    def _scan_processes(self) -> None:
        def work() -> None:
            processes = list_build_processes(self.settings.repo)
            self.queue.put(("procs", processes))

        threading.Thread(target=work, name="BandForgeScan", daemon=True).start()

    def _buzz(self, success: bool) -> None:
        def work() -> None:
            if success:
                self.watch_session.buzz_success()
            else:
                self.watch_session.buzz_failure()
            self._post_ui(lambda: self.watcher_label.configure(text="Double-buzz sent." if success else "Triple-buzz sent.", text_color=EMERALD))

        threading.Thread(target=work, name="BandForgeBuzz", daemon=True).start()

    def _run_watched_command(self) -> None:
        command = self.watch_command.get().strip()
        if not command:
            self.log("Enter a command to watch.")
            return
        label = re.split(r"[\\/\s]+", command)[-1][:14].upper() or "BUILD"

        def work() -> None:
            code = self.watch_session.run_command(command, label=label)
            self.log(f"Watched command finished with exit code {code}.")

        threading.Thread(target=work, name="BandForgeWatchRun", daemon=True).start()

    # -- remote and clipboard --------------------------------------------
    def _toggle_remote(self) -> None:
        if self.remote_switch.get():
            self._start_remote()
        else:
            self._stop_remote()

    def _start_remote(self) -> None:
        self._apply_remote_settings()
        self.remote = RemoteReceiver(self, self.settings.remote_bind, self.settings.remote_port, self.settings.remote_token)
        try:
            detail = self.remote.start()
            self.settings.remote_enabled = True
            self.log(detail)
            self.remote_status.configure(text=detail, text_color=EMERALD)
        except ActionError as exc:
            self.remote = None
            self.settings.remote_enabled = False
            self.remote_switch.set(False)
            self.log(str(exc))
            self.remote_status.configure(text=str(exc), text_color=DANGER)

    def _stop_remote(self) -> None:
        if self.remote is not None:
            detail = self.remote.stop()
            self.remote = None
            self.log(detail)
        self.settings.remote_enabled = False
        self.remote_status.configure(text="Receiver stopped.", text_color=MUTED)

    def _apply_remote_settings(self) -> None:
        bind = self.remote_bind.get().strip() or "127.0.0.1"
        port = parse_port(self.remote_port.get().strip(), 8799)
        token = self.remote_token.get().strip()
        if bind not in ("127.0.0.1", "localhost", "::1") and len(token) < 16:
            raise ActionError("Refusing a LAN bind without a bearer token of at least 16 characters.")
        self.settings.remote_bind = bind
        self.settings.remote_port = port
        self.settings.remote_token = token

    def _apply_remote(self) -> None:
        try:
            self._apply_remote_settings()
        except ActionError as exc:
            self.log(str(exc))
            return
        if self.remote is not None:
            self._stop_remote()
            self._start_remote()
        else:
            self.settings.save()
        self.log(f"Remote receiver settings saved for {self.settings.remote_bind}:{self.settings.remote_port}.")

    def _generate_token(self) -> None:
        import secrets

        self.remote_token.set(secrets.token_urlsafe(24))
        self.log("Generated a new bearer token. Press Apply receiver to use it.")

    def _toggle_clipboard(self) -> None:
        enabled = self.clipboard_switch.get()
        self.settings.clipboard_sync = enabled
        if enabled:
            if self.clipboard_sync is None:
                self.clipboard_sync = ClipboardSync(self.client, self.clipboard, self.log)
                self.clipboard_sync.start()
            self.log("Two-way clipboard sync enabled.")
        else:
            if self.clipboard_sync is not None:
                self.clipboard_sync.stop()
                self.clipboard_sync = None
            self.log("Clipboard sync disabled.")

    def _toggle_autolock(self) -> None:
        self.settings.auto_lock = self.autolock_switch.get()
        self._apply_thresholds()
        self.log("Auto-lock enabled." if self.settings.auto_lock else "Auto-lock disabled.")

    def _apply_thresholds(self) -> None:
        threshold = safe_int(self.rssi_threshold.get().strip(), -88)
        seconds = safe_int(self.rssi_seconds.get().strip(), 20)
        self.settings.rssi_threshold = max(-120, min(-30, threshold if threshold is not None else -88))
        self.settings.rssi_drop_seconds = max(3, min(600, seconds if seconds is not None else 20))
        self.guard = RssiGuard(self.settings.rssi_threshold, self.settings.rssi_drop_seconds)
        self.rssi_threshold.set(str(self.settings.rssi_threshold))
        self.rssi_seconds.set(str(self.settings.rssi_drop_seconds))
        self.log(f"Auto-lock threshold: {self.settings.rssi_threshold} dBm for {self.settings.rssi_drop_seconds}s.")

    # -- settings ---------------------------------------------------------
    def _save_settings(self) -> None:
        for attribute, variable in self.settings_vars.items():
            value: Any = variable.get().strip()
            if attribute in ("port", "remote_port"):
                value = parse_port(value, getattr(self.settings, attribute))
            setattr(self.settings, attribute, value)
        for attribute, control in self.settings_toggles.items():
            setattr(self.settings, attribute, control.get())
        self.settings.gemini_api_key = self.settings_vars["gemini_api_key"].get().strip()
        self.settings.gemini_model = self.settings_vars["gemini_model"].get().strip() or "gemini-2.0-flash"
        self.settings.repo_root = self.settings_vars["repo_root"].get().strip() or str(find_repo_root())
        self.ai = BandForgeAI(self.settings)
        self.builder = BundleBuilder(self.settings.repo, self.log)
        self.watch_session.repo = self.settings.repo
        self.guard = RssiGuard(self.settings.rssi_threshold, self.settings.rssi_drop_seconds)
        try:
            path = self.settings.save()
            self.log(f"Settings saved to {path}.")
        except OSError as exc:
            self.log(f"Could not save settings: {exc}")
            return
        host = self.settings.host.strip()
        if host:
            endpoint = PhoneEndpoint(host, self.settings.port, "settings", self.settings.api_key)
            self.client.configure(endpoint)
        self._refresh_settings_labels()
        self._refresh_pinned_lists()

    def _refresh_settings_labels(self) -> None:
        if hasattr(self, "settings_key_source"):
            self.settings_key_source.configure(text=self.ai.key_source())
        if hasattr(self, "ai_key_label"):
            self.ai_key_label.configure(
                text=("Gemini key: " + self.ai.key_source() + " | model " + self.ai.model)
                if self.ai.available
                else "Gemini key: not configured (set GEMINI_API_KEY or use Settings).",
                text_color=EMERALD if self.ai.available else GOLD,
            )

    def _test_gemini(self) -> None:
        self.ai = BandForgeAI(self.settings)
        self.log(f"Testing Gemini with model {self.ai.model} ...")

        def work() -> None:
            try:
                reply = self.ai.chat("Reply with the single word OK.")
                self.log("Gemini test passed: " + reply[:120])
            except AIError as exc:
                self.log("Gemini test failed: " + str(exc))

        threading.Thread(target=work, name="BandForgeAITest", daemon=True).start()

    # -- tray and lifecycle ----------------------------------------------
    def _set_tray(self) -> None:
        if pystray is None or Image is None or ImageDraw is None:
            self.log("System tray unavailable (pystray or Pillow missing); minimizing keeps the taskbar button.")
            return
        image = Image.new("RGB", (64, 64), OBSIDIAN)
        draw = ImageDraw.Draw(image)
        draw.rounded_rectangle((4, 4, 60, 60), radius=16, fill=CARD, outline=EMERALD, width=2)
        draw.text((20, 20), "BF", fill=EMERALD)
        menu = pystray.Menu(
            pystray.MenuItem("Show BandForge Desktop", lambda: self._post_ui(self.show_window), default=True),
            pystray.MenuItem("Find Band", lambda: self._do_action("find_band")),
            pystray.MenuItem("Lock Windows", lambda: self._do_action("lock")),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit", lambda: self._post_ui(self.quit)),
        )
        try:
            self._tray = pystray.Icon("BandForgeDesktop", image, APP_NAME, menu)
            threading.Thread(target=self._tray.run, name="BandForgeTray", daemon=True).start()
            self.log("System tray icon active.")
        except Exception as exc:
            self._tray = None
            self.log(f"System tray could not start: {exc}")

    def show_window(self) -> None:
        try:
            self.root.deiconify()
            self.root.lift()
            self.root.focus_force()
        except Exception:
            pass

    def _on_unmap(self, event: Any) -> None:
        if event.widget is not self.root:
            return
        if self._tray is not None and self.settings.minimize_to_tray:
            try:
                if self.root.state() == "iconic":
                    self.root.after(10, self.root.withdraw)
                    self.log("Minimized to the BandForge tray icon.")
            except Exception:
                pass

    def _on_close(self) -> None:
        if self._tray is not None and self.settings.minimize_to_tray:
            self.root.withdraw()
            self.log("BandForge Desktop is still running in the tray.")
            return
        self.quit()

    def _start_services(self) -> None:
        self._poller = threading.Thread(target=self._poller_loop, name="BandForgePoller", daemon=True)
        self._poller.start()
        if self.settings.clipboard_sync:
            self.clipboard_switch.set(True)
            self.clipboard_sync = ClipboardSync(self.client, self.clipboard, self.log)
            self.clipboard_sync.start()
        if self.settings.remote_enabled:
            self.remote_switch.set(True)
            self._start_remote()
        if self.settings.watch_watcher:
            self.watcher_switch.set(True)
            self._start_watcher()
        if self.initial_file is not None:
            self._load_dropped_file(str(self.initial_file))
        if self.settings.auto_connect:
            threading.Thread(target=self._auto_connect, name="BandForgeAutoConnect", daemon=True).start()

    def _auto_connect(self) -> None:
        time.sleep(0.6)
        endpoint = discover_phone(self.settings, timeout=3.0, logger=self.log)
        if endpoint is None:
            self.queue.put(("link", (False, "No phone found on launch")))
            return
        self.queue.put(("endpoint", endpoint))

    def run(self) -> None:
        self.root.mainloop()

    def quit(self) -> None:
        if self._stop.is_set():
            return
        self._stop.set()
        self.watch_stop.set()
        if self.clipboard_sync is not None:
            self.clipboard_sync.stop()
            self.clipboard_sync = None
        if self.remote is not None:
            try:
                self.remote.stop()
            except Exception:
                pass
            self.remote = None
        self.client.stop_stream()
        if self._tray is not None:
            try:
                self._tray.stop()
            except Exception:
                pass
            self._tray = None
        try:
            self.settings.save()
        except OSError:
            pass
        try:
            self.root.destroy()
        except Exception:
            pass

    # ---------------------------------------------------------------------------
# Headless helpers and CLI
# ---------------------------------------------------------------------------


class HeadlessRemoteOwner:
    """Owner used by --remote-only so the receiver works without Tk."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.clipboard = Clipboard()
        self.actions = WindowsActions(settings.repo, self.log)
        self.clipboard_sync: Optional[ClipboardSync] = None
        self.client = PhoneClient(settings, logger=self.log)
        endpoint = settings.endpoint()
        if endpoint is not None:
            self.client.endpoint = endpoint

    def log(self, message: str) -> None:
        print(message, flush=True)

    def actions_list(self) -> List[Dict[str, str]]:
        return [
            {"action": "find_band", "description": "Vibrate the band"},
            {"action": "dnd", "description": "Toggle Do Not Disturb"},
            {"action": "replacement", "description": "Toggle Full-Watch Replacement Mode"},
            {"action": "mute_mic", "description": "Mute the microphone"},
            {"action": "screenshot", "description": "Save a screenshot to the Desktop"},
            {"action": "open_vscode", "description": "Open VS Code"},
            {"action": "open_opencode", "description": "Launch OpenCode"},
            {"action": "alt_tab", "description": "Alt+Tab"},
            {"action": "next_desktop", "description": "Switch virtual desktop right"},
            {"action": "lock", "description": "Lock Windows"},
            {"action": "wake", "description": "Wake the display"},
            {"action": "sleep", "description": "Suspend Windows"},
        ]

    def handle_remote_action(self, action: str, args: Dict[str, Any]) -> Dict[str, Any]:
        name = action.strip().lower().replace(" ", "_").replace("-", "_")
        if name in ("find_band", "find"):
            self.client.find_band(safe_int(args.get("seconds"), 6) or 6)
            return {"ok": True, "detail": "Find Band sent."}
        if name == "dnd":
            target = safe_bool(args.get("enabled"), not bool(self.client.status.get("dnd")))
            self.client.set_dnd(target)
            return {"ok": True, "detail": f"DND {'on' if target else 'off'}."}
        if name in ("replacement", "replacement_mode"):
            target = safe_bool(args.get("enabled"), not bool(self.client.status.get("replacement_mode")))
            self.client.set_replacement_mode(target)
            return {"ok": True, "detail": f"Replacement Mode {'on' if target else 'off'}."}
        if name == "pause":
            target = safe_bool(args.get("paused"), True)
            self.client.pause_for_mi_fitness(target)
            return {"ok": True, "detail": "Pause command sent."}
        if name in ("mute_mic", "mic_mute"):
            return {"ok": True, "detail": self.actions.set_microphone_mute()}
        if name in ("speaker_mute", "volume"):
            return {"ok": True, "detail": self.actions.set_speaker_mute()}
        if name == "screenshot":
            path = self.actions.screenshot()
            return {"ok": True, "detail": f"Saved {path}.", "path": str(path)}
        if name in ("vscode", "open_vscode"):
            return {"ok": True, "detail": self.actions.open_target("vscode")}
        if name in ("opencode", "open_opencode"):
            return {"ok": True, "detail": self.actions.open_target("opencode")}
        if name == "alt_tab":
            return {"ok": True, "detail": self.actions.alt_tab()}
        if name in ("next_desktop", "switch_desktop"):
            return {"ok": True, "detail": self.actions.switch_desktop(1)}
        if name == "previous_desktop":
            return {"ok": True, "detail": self.actions.switch_desktop(-1)}
        if name == "lock":
            return {"ok": True, "detail": self.actions.lock()}
        if name == "wake":
            return {"ok": True, "detail": self.actions.wake()}
        if name == "unlock":
            return {"ok": True, "detail": self.actions.unlock(str(args.get("pin") or ""))}
        if name == "sleep":
            return {"ok": True, "detail": self.actions.sleep()}
        if name == "clipboard":
            text = self.clipboard.get()
            return {"ok": True, "detail": f"{len(text)} characters.", "text": text}
        raise ActionError(f"Unknown action: {action}")


def apply_cli_connection(settings: Settings, args: argparse.Namespace) -> Settings:
    if getattr(args, "host", None):
        settings.host = str(args.host).strip()
    if getattr(args, "port", None):
        settings.port = parse_port(args.port, settings.port)
    if getattr(args, "api_key", None):
        settings.api_key = str(args.api_key)
    if getattr(args, "repo", None):
        settings.repo_root = str(args.repo)
    return settings


def connect_headless(settings: Settings, logger: Callable[[str], None] = print) -> Optional[PhoneClient]:
    endpoint = settings.endpoint()
    if endpoint is not None and probe_endpoint(endpoint, 1.2):
        client = PhoneClient(settings, logger=logger)
        client.endpoint = endpoint
        return client
    discovered = discover_phone(settings, timeout=3.0, logger=logger)
    if discovered is None:
        return None
    client = PhoneClient(settings, logger=logger)
    client.endpoint = discovered
    return client


def run_bfwatch(args: argparse.Namespace) -> int:
    settings = apply_cli_connection(Settings.load(), args)
    client = connect_headless(settings)
    if client is None:
        print("No BandForge phone found; progress bars will print locally only.", flush=True)
    else:
        print(f"Phone: {client.endpoint.label}", flush=True)
    session = BuildWatchSession(client, settings.repo, lambda text: print(text, flush=True))
    if args.once:
        processes = session.monitor_once()
        if not processes:
            print("No gradle / node / opencode build process is running.", flush=True)
            return 0
        for process in processes:
            print(
                f"{progress_bar(process.category.upper(), process_progress(process))}  "
                f"pid {process.pid} {process.name} {int(process.elapsed())}s",
                flush=True,
            )
        return 0
    if args.run:
        return session.run_command(args.run, label=(args.label or "BUILD").upper()[:18])
    stop = threading.Event()
    print("Monitoring for gradle, node, OpenCode and PyInstaller processes. Ctrl+C to stop.", flush=True)
    try:
        session.monitor_loop(
            interval=max(1.0, float(args.interval)),
            stop=stop,
            on_update=lambda processes: None,
            max_seconds=float(args.timeout) if args.timeout else None,
        )
    except KeyboardInterrupt:
        stop.set()
    return 0


def run_headless_status(args: argparse.Namespace) -> int:
    settings = apply_cli_connection(Settings.load(), args)
    client = connect_headless(settings)
    if client is None:
        print("No BandForge phone found.", file=sys.stderr)
        return 1
    try:
        status = client.fetch_status()
    except PhoneError as exc:
        print(f"Status request failed: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(status, indent=2, default=str))
    return 0


def run_remote_only(args: argparse.Namespace) -> int:
    settings = apply_cli_connection(Settings.load(), args)
    owner = HeadlessRemoteOwner(settings)
    receiver = RemoteReceiver(owner, settings.remote_bind, settings.remote_port, settings.remote_token)
    print(receiver.start(), flush=True)
    print(f"POST /command and /clipboard on {settings.remote_bind}:{settings.remote_port}. Ctrl+C to stop.", flush=True)
    try:
        while True:
            time.sleep(1.0)
    except KeyboardInterrupt:
        pass
    finally:
        print(receiver.stop(), flush=True)
        owner.client.stop_stream()
    return 0


def run_cli_validate(path_text: str) -> int:
    report = validate_bin_file(Path(path_text))
    print(describe_report(report))
    return 0 if report.ok else 1


def run_cli_repack(args: argparse.Namespace) -> int:
    settings = apply_cli_connection(Settings.load(), args)
    builder = BundleBuilder(settings.repo, lambda text: print(text, flush=True))
    try:
        path, report = builder.build(lambda percent, detail: print(progress_bar("BUNDLE", percent), detail, flush=True))
    except BuildError as exc:
        print(f"FAIL {exc}", file=sys.stderr)
        return 1
    print(describe_report(report))
    return 0 if report.ok else 1


def run_cli_video(args: argparse.Namespace) -> int:
    output = Path(args.output_dir) if args.output_dir else desktop_folder() / "BandForge Frames"
    try:
        result = convert_video(
            Path(args.convert_video),
            output,
            fps=float(args.fps) if args.fps else None,
            progress=lambda percent, detail: print(progress_bar("FRAMES", percent), detail, flush=True),
            logger=lambda text: print(text, flush=True),
        )
    except VideoError as exc:
        print(f"FAIL {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0


# ---------------------------------------------------------------------------
# Self-test
# ---------------------------------------------------------------------------


def _synthetic_bin(
    size: int = BIN_SIZE,
    magic: int = BIN_MAGIC,
    trailer: bytes = BIN_TRAILER_BYTES,
    js: bytes = b"var GA=/*BANDFORGE_GMAIL_JSON*/[];",
) -> bytes:
    data = bytearray(b" " * size)
    if size >= 4:
        data[0:4] = struct.pack("<I", magic & 0xFFFFFFFF)
    if size >= BIN_TRAILER + 3:
        data[BIN_TRAILER : BIN_TRAILER + 3] = trailer
    if size >= BIN_SLOT_START:
        data[BIN_SLOT_START : BIN_SLOT_START + min(len(js), BIN_SLOT_BYTES)] = js[:BIN_SLOT_BYTES]
    return bytes(data)


def run_selftest() -> int:
    results: List[Tuple[str, bool, str]] = []

    def check(name: str, function: Callable[[], None]) -> None:
        try:
            function()
            results.append((name, True, ""))
        except Exception as exc:
            results.append((name, False, f"{type(exc).__name__}: {exc}"))

    def valid_contract() -> None:
        report = validate_bin_bytes(_synthetic_bin())
        assert report.ok, describe_report(report)
        assert len(report.checks) == 5
        assert all(item.ok for item in report.checks)

    check("638,121-byte contract accepts a valid bundle", valid_contract)

    def reject_size() -> None:
        report = validate_bin_bytes(_synthetic_bin(size=BIN_SIZE - 1))
        assert not report.ok
        assert not next(item for item in report.checks if item.key == "size").ok

    check("contract rejects a short bundle", reject_size)

    def reject_magic() -> None:
        report = validate_bin_bytes(_synthetic_bin(magic=0xDEADBEEF))
        assert not report.ok
        assert not next(item for item in report.checks if item.key == "magic").ok

    check("contract rejects a wrong header magic", reject_magic)

    def reject_nul() -> None:
        data = bytearray(_synthetic_bin())
        data[BIN_SLOT_START + 400] = 0x00
        report = validate_bin_bytes(bytes(data))
        assert not report.ok
        assert not next(item for item in report.checks if item.key == "zero-fill").ok

    check("contract rejects a NUL inside 0x2CF56-0x2F6BD", reject_nul)

    def reject_trailer() -> None:
        report = validate_bin_bytes(_synthetic_bin(trailer=b"\x44\x1e\x01"))
        assert not report.ok
        assert not next(item for item in report.checks if item.key == "trailer").ok

    check("contract rejects a damaged trailer", reject_trailer)

    def reject_non_ascii() -> None:
        report = validate_bin_bytes(_synthetic_bin(js=b"var x=1;\x80"))
        assert not report.ok
        assert not next(item for item in report.checks if item.key == "slot-ascii").ok

    check("contract rejects a non-ASCII JS slot", reject_non_ascii)

    def ascii_fold() -> None:
        folded = watch_ascii("Caf\u00e9 \u2014 \u2018quoted\u2019 \u20ac5 \u2192 done")
        assert folded == "Cafe - 'quoted' EUR5 -> done", folded
        assert all(0x20 <= ord(ch) <= 0x7E for ch in folded)

    check("watch ASCII folding is pure 0x20-0x7E", ascii_fold)

    def rgb_math() -> None:
        assert rgb888_to_565(255, 0, 0) == 0xF800
        assert rgb888_to_565(0, 255, 0) == 0x07E0
        assert rgb888_to_565(0, 0, 255) == 0x001F
        assert rgb565_le(0xF800) == b"\x00\xf8"
        assert VIDEO_WIDTH * VIDEO_HEIGHT * 2 == 28800 == FRAME_BYTES

    check("RGB565 math and 28,800-byte frames", rgb_math)

    def ws_vector() -> None:
        assert ws_accept_key("dGhlIHNhbXBsZSBub25jZQ==") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="

    check("WebSocket accept key matches RFC 6455", ws_vector)

    def ws_roundtrip() -> None:
        left, right = socket.socketpair()
        try:
            left.sendall(ws_build_frame(0x1, b'{"type":"hello"}'))
            opcode, payload = ws_read_frame(right)
            assert opcode == 0x1 and payload == b'{"type":"hello"}'
        finally:
            left.close()
            right.close()

    check("WebSocket frames mask and round-trip", ws_roundtrip)

    def status_aliases() -> None:
        parsed = parse_status(
            {
                "connected": True,
                "authenticated": True,
                "batteryPercent": 78,
                "signal": -63,
                "heartRate": 68,
                "stepCount": 6420,
                "currentApp": "BandForge Mail",
                "osFlashed": True,
                "doNotDisturb": True,
                "replacementMode": True,
            }
        )
        assert parsed["battery"] == 78
        assert parsed["rssi"] == -63
        assert parsed["heart_rate"] == 68
        assert parsed["steps"] == 6420
        assert parsed["active_app"] == "BandForge Mail"
        assert parsed["os_flashed"] and parsed["dnd"] and parsed["replacement_mode"]

    check("status parser accepts the documented aliases", status_aliases)

    def bar_format() -> None:
        assert progress_bar("APK Build", 64) == "APK Build [||||||    ] 64%", progress_bar("APK Build", 64)
        assert progress_bar("X", 0).endswith("0%")
        assert progress_bar("X", 140).endswith("100%")

    check("watch progress bars render correctly", bar_format)

    def settings_roundtrip() -> None:
        previous = os.environ.get(CONFIG_ENV)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "desktop.json"
            os.environ[CONFIG_ENV] = str(path)
            try:
                original = Settings()
                original.host = "192.168.1.44"
                original.port = 8765
                original.gemini_model = "gemini-2.0-flash"
                original.pinned_apps = ["BandForge Mail", "BandForge Notes"]
                original.auto_lock = True
                original.save()
                loaded = Settings.load()
                assert loaded.host == "192.168.1.44"
                assert loaded.port == 8765
                assert loaded.gemini_model == "gemini-2.0-flash"
                assert loaded.pinned_apps == ["BandForge Mail", "BandForge Notes"]
                assert loaded.auto_lock is True
            finally:
                if previous is None:
                    os.environ.pop(CONFIG_ENV, None)
                else:
                    os.environ[CONFIG_ENV] = previous

    check("settings save and reload from JSON", settings_roundtrip)

    def ai_summary() -> None:
        source = (
            "BandForge build status: the repack job produced 638,121 bytes with magic 0x1234A55A and an intact trailer. "
            "The watch flashed successfully and every BandForge app is available." * 3
        )
        summary = BandForgeAI.summary_for_watch(source)
        assert summary
        assert len(summary) <= 280
        assert all(0x20 <= ord(ch) <= 0x7E or ch == "\n" for ch in summary)
        assert all(len(line) <= 28 for line in summary.split("\n"))

    check("BandForge AI summary stays pure ASCII and narrow", ai_summary)

    def pinned_budget() -> None:
        sizes = dict(PINNABLE_APPS)
        assert len(PINNABLE_APPS) >= 19
        default = sum(sizes.get(name, 0) for name in Settings().pinned_apps)
        assert default <= PINNED_BUDGET
        assert PINNED_BUDGET == 10240

    check("pinned app budget is 10.0 KB", pinned_budget)

    def rssi_guard() -> None:
        guard = RssiGuard(-80, 3, cooldown=0)
        guard._out_since = time.monotonic() - 5
        assert guard.evaluate({"connected": True, "rssi": -95}) is True
        guard._out_since = None
        assert guard.evaluate({"connected": True, "rssi": -60}) is False

    check("RSSI auto-lock guard triggers out of range", rssi_guard)

    def process_categories() -> None:
        assert category_for("node watch-os/tools/repack.js") == "repack"
        assert category_for("./gradlew assembleDebug") == "gradle"
        assert category_for("opencode") == "opencode"
        assert category_for("python build.py") is None

    check("build watcher classifies gradle, repack and OpenCode", process_categories)

    def bin_file_roundtrip() -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "test.bin"
            path.write_bytes(_synthetic_bin())
            report = validate_bin_file(path)
            assert report.ok
            assert report.path == path
            assert len(report.sha256) == 64

    check("bin file validation hashes and reports", bin_file_roundtrip)

    def guid_parse() -> None:
        guid = _guid("{BCDE0395-E52F-467C-8E3D-C4579291692E}")
        assert guid.Data1 == 0xBCDE0395
        assert guid.Data4[0] == 0x8E

    check("Core Audio CLSID parsing works", guid_parse)

    def discovery_constants() -> None:
        assert DISCOVERY_MAGIC == "BANDFORGE_DISCOVER_V1"
        assert DISCOVERY_REPLY == "BANDFORGE_PHONE_V1"
        endpoint = PhoneEndpoint("192.168.1.10", 8765, "test")
        assert endpoint.base_url == "http://192.168.1.10:8765"
        assert endpoint.ws_url == "ws://192.168.1.10:8765/ws"

    check("discovery payloads and endpoint URLs are consistent", discovery_constants)

    def ffmpeg_probe() -> None:
        version = ffmpeg_version()
        assert isinstance(version, str) and version
        assert ffmpeg_path() is None or Path(ffmpeg_path() or "").exists() or shutil.which(ffmpeg_path() or "")

    check("ffmpeg detection returns a usable state", ffmpeg_probe)

    failures = [entry for entry in results if not entry[1]]
    for name, ok, detail in results:
        print(("PASS  " if ok else "FAIL  ") + name + ((" -- " + detail) if detail else ""))
    print("")
    print(f"{len(results) - len(failures)}/{len(results)} BandForge Desktop self-tests passed")
    print(f"Binary contract: {BIN_SIZE:,} bytes, magic 0x{BIN_MAGIC:08X}, zero NUL 0x{BIN_SLOT_START:X}-0x{BIN_SLOT_END:X}, trailer 0x{BIN_TRAILER:X}")
    print(f"Video contract: {VIDEO_WIDTH}x{VIDEO_HEIGHT} RGB565, {FRAME_BYTES:,} bytes per frame")
    if failures:
        return 1
    print("Headless self-test complete.")
    return 0


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def build_argument_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="BandForgeDesktop",
        description="BandForge Desktop -- Windows command centre for the Nokia phone and Mi Band 8.",
    )
    parser.add_argument("--version", action="version", version=f"{APP_NAME} {APP_VERSION}")
    parser.add_argument("--selftest", action="store_true", help="run the headless contract checks and exit")
    parser.add_argument("--validate-bin", metavar="PATH", help="validate a 638,121-byte .bin and exit")
    parser.add_argument("--repack", action="store_true", help="run watch-os/tools/repack.js and validate the result")
    parser.add_argument("--convert-video", metavar="MP4", help="convert a clip to 160x90 RGB565 frames")
    parser.add_argument("--output-dir", metavar="DIR", help="output folder for --convert-video")
    parser.add_argument("--fps", metavar="RATE", help="optional output frame rate for --convert-video")
    parser.add_argument("--headless-status", action="store_true", help="print one status JSON document and exit")
    parser.add_argument("--remote-only", action="store_true", help="run the PC remote receiver without the GUI")
    parser.add_argument("--file", metavar="PATH", help="open the GUI with a dropped .bin or video path")
    parser.add_argument("--host", help="phone IP or hostname")
    parser.add_argument("--port", help="phone API port (default 8765)")
    parser.add_argument("--api-key", help="Bearer token printed by the phone")
    parser.add_argument("--repo", help="BandForge checkout root")

    subparsers = parser.add_subparsers(dest="command")
    watch = subparsers.add_parser("bfwatch", help="stream build progress to the watch")
    watch.add_argument("--run", help="command to run and stream (for example: node watch-os/tools/repack.js)")
    watch.add_argument("--label", default="BUILD", help="short label shown on the watch")
    watch.add_argument("--interval", default="3", help="process scan interval in seconds")
    watch.add_argument("--timeout", default="0", help="stop monitoring after N seconds (0 = forever)")
    watch.add_argument("--once", action="store_true", help="print one process snapshot and exit")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_argument_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    if args.selftest:
        return run_selftest()
    if args.validate_bin:
        return run_cli_validate(args.validate_bin)
    if args.repack:
        return run_cli_repack(args)
    if args.convert_video:
        return run_cli_video(args)
    if args.headless_status:
        return run_headless_status(args)
    if args.remote_only:
        return run_remote_only(args)
    if args.command == "bfwatch":
        return run_bfwatch(args)

    settings = apply_cli_connection(Settings.load(), args)
    if tk is None:
        print("Tkinter is not available in this Python build; use --selftest or a CLI mode.", file=sys.stderr)
        return 2
    try:
        app = DesktopApp(settings, Path(args.file) if args.file else None)
    except Exception as exc:
        print(f"BandForge Desktop could not start: {type(exc).__name__}: {exc}", file=sys.stderr)
        traceback.print_exc()
        return 1
    app.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
