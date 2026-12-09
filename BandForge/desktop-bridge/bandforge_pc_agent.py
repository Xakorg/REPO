#!/usr/bin/env python3
"""
BandForge PC Bridge (desktop-bridge/bandforge_pc_agent.py)

Single-file, production-oriented LAN agent for the BandForge v1.0 companion app.

It exposes:
  * WebSocket command channel  ws://<host>:8790/ws   (Bearer auth)
  * HTTP health/status/API     http://<host>:8791    (Bearer auth)

Design constraints:
  * Python 3.10+ standard library only for the transport layer. Optional
    integrations (pycaw, psutil, pyatv, zeroconf, pystray/Pillow) are detected
    at runtime and never faked. When an integration is missing the server
    returns a structured error instead of pretending the command worked.
  * No shell=True, ever. Remote scripts must be explicitly allow-listed in the
    config file and are executed by absolute path with an argument vector.
  * Every action that can end a session (shutdown/restart) additionally needs
    the separate confirmation token, which is never accepted over an
    unauthenticated connection.

Run `python bandforge_pc_agent.py --help` for flags, and see README.md for the
full JSON protocol.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import contextlib
import ctypes
import dataclasses
import datetime as dt
import functools
import hashlib
import hmac
import importlib.util
import json
import locale
import logging
import math
import os
import platform
import re
import secrets
import shutil
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
import uuid
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Awaitable, Callable, Iterable, Optional

try:  # psutil is the preferred stats source but every use is guarded.
    import psutil  # type: ignore
except Exception:  # pragma: no cover - depends on host
    psutil = None  # type: ignore

__version__ = "1.0.0"
PROTOCOL_VERSION = "bandforge.v1"
APP_NAME = "BandForge PC Bridge"
LOG = logging.getLogger("bandforge.bridge")

DEFAULT_HOST = "0.0.0.0"
DEFAULT_WS_PORT = 8790
DEFAULT_HTTP_PORT = 8791
DEFAULT_STATS_INTERVAL = 1.0
MAX_HTTP_HEAD = 32 * 1024
MAX_HTTP_BODY = 256 * 1024
MAX_WS_MESSAGE = 256 * 1024
WS_HEARTBEAT_INTERVAL = 20.0
WS_HEARTBEAT_TIMEOUT = 60.0

IS_WINDOWS = sys.platform == "win32"
IS_MACOS = sys.platform == "darwin"
IS_LINUX = sys.platform.startswith("linux")

PLACEHOLDER_RE = re.compile(
    r"^(?:replace|change|your|example|placeholder|todo|insert|paste|xxx+|<)",
    re.IGNORECASE,
)
SCRIPT_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
ORIGIN_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*://[^/\s]+$")


# ---------------------------------------------------------------------------
# Errors, small helpers
# ---------------------------------------------------------------------------


class ConfigError(Exception):
    """Raised when the configuration file is unusable."""


class CommandError(Exception):
    """A command failure that is safe to report to the authenticated client."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.details:
            payload["details"] = self.details
        return payload


class HttpParseError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


class WsProtocolError(Exception):
    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def utc_now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def utc_iso() -> str:
    return utc_now().isoformat(timespec="milliseconds").replace("+00:00", "Z")


def epoch_ms() -> int:
    return int(time.time() * 1000)


def monotonic() -> float:
    return time.monotonic()


def json_dumps(payload: Any) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def is_placeholder(value: str) -> bool:
    stripped = value.strip()
    return not stripped or bool(PLACEHOLDER_RE.match(stripped))


def redact_url(url: str) -> str:
    """Return a log-safe URL (scheme + host + path, no query/fragment/userinfo)."""
    try:
        parts = urllib.parse.urlsplit(url)
        host = parts.hostname or ""
        if parts.port:
            host = f"{host}:{parts.port}"
        return urllib.parse.urlunsplit((parts.scheme, host, parts.path, "", ""))
    except Exception:
        return "<invalid-url>"


def decode_process_output(data: bytes) -> str:
    if not data:
        return ""
    for encoding in ("utf-8-sig", locale.getpreferredencoding(False) or "utf-8"):
        try:
            return data.decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", errors="replace")


def truncate_text(text: str, limit: int) -> tuple[str, bool]:
    if len(text) <= limit:
        return text, False
    return text[:limit] + "\n[output truncated]", True


def require_dict(value: Any, name: str = "args") -> dict[str, Any]:
    if not isinstance(value, dict):
        raise CommandError("invalid_args", f"{name} must be a JSON object")
    return value


def require_str(
    value: Any,
    name: str,
    *,
    min_len: int = 0,
    max_len: int = 4096,
) -> str:
    if not isinstance(value, str):
        raise CommandError("invalid_args", f"{name} must be a string")
    if len(value) < min_len:
        raise CommandError("invalid_args", f"{name} must be at least {min_len} characters")
    if len(value) > max_len:
        raise CommandError("invalid_args", f"{name} must be at most {max_len} characters")
    if "\x00" in value:
        raise CommandError("invalid_args", f"{name} contains a NUL byte")
    return value


def require_number(
    value: Any,
    name: str,
    *,
    minimum: float,
    maximum: float,
) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise CommandError("invalid_args", f"{name} must be a number")
    number = float(value)
    if not math.isfinite(number):
        raise CommandError("invalid_args", f"{name} must be finite")
    if number < minimum or number > maximum:
        raise CommandError(
            "invalid_args", f"{name} must be between {minimum:g} and {maximum:g}"
        )
    return number


def require_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise CommandError("invalid_args", f"{name} must be a boolean")
    return value


def optional_bool(value: Any, name: str) -> Optional[bool]:
    if value is None:
        return None
    return require_bool(value, name)


def module_available(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


# ---------------------------------------------------------------------------
# Subprocess helper (no shell, bounded output, real timeouts)
# ---------------------------------------------------------------------------


@dataclasses.dataclass
class ProcessResult:
    argv: list[str]
    returncode: int
    stdout: str
    stderr: str
    duration_s: float
    truncated: bool = False


async def terminate_process_tree(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is not None:
        return
    try:
        if IS_WINDOWS:
            killer = await asyncio.create_subprocess_exec(
                "taskkill",
                "/F",
                "/T",
                "/PID",
                str(proc.pid),
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            await asyncio.wait_for(killer.wait(), timeout=5.0)
        else:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except (ProcessLookupError, PermissionError, OSError):
                proc.kill()
        with contextlib.suppress(Exception):
            proc.kill()
        with contextlib.suppress(Exception):
            await asyncio.wait_for(proc.wait(), timeout=5.0)
    except Exception:
        LOG.debug("process tree termination failed", exc_info=True)


async def run_process(
    argv: list[str],
    *,
    timeout: float = 10.0,
    cwd: Optional[str] = None,
    env: Optional[dict[str, str]] = None,
    max_output: int = 64 * 1024,
    new_session: bool = False,
) -> ProcessResult:
    if not argv or not all(isinstance(arg, str) for arg in argv):
        raise CommandError("execution_failed", "Invalid command vector")
    if "\x00" in argv[0]:
        raise CommandError("execution_failed", "Invalid executable path")

    kwargs: dict[str, Any] = {}
    if IS_WINDOWS:
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    else:
        kwargs["start_new_session"] = bool(new_session)

    started = monotonic()
    proc: Optional[asyncio.subprocess.Process] = None
    try:
        proc = await asyncio.create_subprocess_exec(
            *argv,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=cwd,
            env=env,
            **kwargs,
        )
        try:
            stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.TimeoutError:
            await terminate_process_tree(proc)
            raise CommandError(
                "timeout",
                f"Command timed out after {timeout:g} seconds",
                details={"argv0": argv[0]},
            )
    except CommandError:
        raise
    except FileNotFoundError:
        raise CommandError(
            "dependency_missing",
            f"Executable not found: {argv[0]}",
            details={"executable": argv[0]},
        )
    except PermissionError:
        raise CommandError(
            "execution_failed",
            f"Permission denied executing {argv[0]}",
            details={"executable": argv[0]},
        )
    except OSError as exc:
        raise CommandError(
            "execution_failed",
            f"Could not execute {argv[0]}: {exc}",
            details={"executable": argv[0]},
        )
    finally:
        if proc is not None and proc.returncode is None:
            await terminate_process_tree(proc)

    stdout = decode_process_output(stdout_b)
    stderr = decode_process_output(stderr_b)
    truncated = False
    if len(stdout) > max_output:
        stdout, _ = truncate_text(stdout, max_output)
        truncated = True
    if len(stderr) > max_output:
        stderr, _ = truncate_text(stderr, max_output)
        truncated = True

    return ProcessResult(
        argv=argv,
        returncode=int(proc.returncode if proc.returncode is not None else -1),
        stdout=stdout,
        stderr=stderr,
        duration_s=round(monotonic() - started, 3),
        truncated=truncated,
    )


async def run_tool(
    argv: list[str],
    *,
    timeout: float = 5.0,
) -> ProcessResult:
    result = await run_process(argv, timeout=timeout)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()
        raise CommandError(
            "execution_failed",
            f"{argv[0]} exited with status {result.returncode}"
            + (f": {detail[:400]}" if detail else ""),
            details={
                "returncode": result.returncode,
                "stderr": result.stderr[:2000],
            },
        )
    return result


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------


@dataclasses.dataclass
class ScriptSpec:
    name: str
    path: str
    interpreter: list[str]
    fixed_args: list[str]
    allow_args: bool
    timeout_s: float
    cwd: Optional[str]
    env: dict[str, str]
    description: str

    def public_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "timeout_s": self.timeout_s,
            "accepts_args": self.allow_args,
        }


def default_state_dir() -> Path:
    if IS_WINDOWS:
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "BandForge"
    if IS_MACOS:
        return Path.home() / "Library" / "Application Support" / "BandForge"
    base = os.environ.get("XDG_STATE_HOME") or str(Path.home() / ".local" / "state")
    return Path(base) / "bandforge"


DEFAULT_CONFIG: dict[str, Any] = {
    "host": DEFAULT_HOST,
    "ws_port": DEFAULT_WS_PORT,
    "http_port": DEFAULT_HTTP_PORT,
    "token": "",
    "confirmation_token": "",
    "stats_interval_s": DEFAULT_STATS_INTERVAL,
    "max_ws_clients": 16,
    "log_level": "INFO",
    "tray": True,
    "advertise_mdns": False,
    "mdns_service_name": "BandForge Bridge",
    "allowed_origins": [],
    "allow_browser_origins": False,
    "allow_power_commands": True,
    "url_allow_hosts": [],
    "scripts": {},
    "state_dir": None,
    "apple_tv": {
        "enabled": True,
        "default_identifier": None,
    },
}

KNOWN_CONFIG_KEYS = set(DEFAULT_CONFIG)


def _cfg_str(raw: dict[str, Any], key: str, default: str) -> str:
    value = raw.get(key, default)
    if not isinstance(value, str):
        raise ConfigError(f"'{key}' must be a string")
    return value


def _cfg_bool(raw: dict[str, Any], key: str, default: bool) -> bool:
    value = raw.get(key, default)
    if not isinstance(value, bool):
        raise ConfigError(f"'{key}' must be a boolean")
    return value


def _cfg_int(
    raw: dict[str, Any],
    key: str,
    default: int,
    *,
    minimum: int,
    maximum: int,
) -> int:
    value = raw.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ConfigError(f"'{key}' must be an integer")
    if not minimum <= value <= maximum:
        raise ConfigError(f"'{key}' must be between {minimum} and {maximum}")
    return value


def _cfg_float(
    raw: dict[str, Any],
    key: str,
    default: float,
    *,
    minimum: float,
    maximum: float,
) -> float:
    value = raw.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ConfigError(f"'{key}' must be a number")
    number = float(value)
    if not math.isfinite(number) or not minimum <= number <= maximum:
        raise ConfigError(f"'{key}' must be between {minimum:g} and {maximum:g}")
    return number


def _cfg_str_list(raw: dict[str, Any], key: str, default: list[str]) -> list[str]:
    value = raw.get(key, default)
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ConfigError(f"'{key}' must be a list of strings")
    return [item.strip() for item in value if item.strip()]


@dataclasses.dataclass
class Config:
    host: str
    ws_port: int
    http_port: int
    token: str
    confirmation_token: str
    stats_interval_s: float
    max_ws_clients: int
    log_level: str
    tray: bool
    advertise_mdns: bool
    mdns_service_name: str
    allowed_origins: list[str]
    allow_browser_origins: bool
    allow_power_commands: bool
    url_allow_hosts: list[str]
    scripts: dict[str, ScriptSpec]
    state_dir: Path
    apple_tv_enabled: bool
    apple_tv_default_identifier: Optional[str]
    source_path: Optional[Path] = None
    warnings: list[str] = dataclasses.field(default_factory=list)

    @property
    def token_generated(self) -> bool:
        return any(
            warning.startswith("API token was absent") for warning in self.warnings
        )

    def public_dict(self, *, ws_port: int, http_port: int) -> dict[str, Any]:
        return {
            "host": self.host,
            "ws_port": ws_port,
            "http_port": http_port,
            "stats_interval_s": self.stats_interval_s,
            "max_ws_clients": self.max_ws_clients,
            "tray": self.tray,
            "advertise_mdns": self.advertise_mdns,
            "allow_power_commands": self.allow_power_commands,
            "allowed_origins": list(self.allowed_origins),
            "allow_browser_origins": self.allow_browser_origins,
            "url_allow_hosts": list(self.url_allow_hosts),
            "scripts": {name: spec.public_dict() for name, spec in self.scripts.items()},
            "apple_tv_enabled": self.apple_tv_enabled,
            "state_dir": str(self.state_dir),
            "config_file": str(self.source_path) if self.source_path else None,
        }


def _parse_script(name: str, raw: Any, base_dir: Path) -> ScriptSpec:
    if not SCRIPT_NAME_RE.match(name):
        raise ConfigError(
            f"script name {name!r} is invalid; use letters, digits, dot, dash or underscore"
        )
    if not isinstance(raw, dict):
        raise ConfigError(f"scripts.{name} must be an object")
    path_value = raw.get("path")
    if not isinstance(path_value, str) or not path_value.strip():
        raise ConfigError(f"scripts.{name}.path must be a non-empty string")
    script_path = Path(os.path.expandvars(os.path.expanduser(path_value.strip())))
    if not script_path.is_absolute():
        script_path = (base_dir / script_path).resolve()
    interpreter_raw = raw.get("interpreter", [])
    if isinstance(interpreter_raw, str):
        interpreter = [interpreter_raw]
    elif isinstance(interpreter_raw, list) and all(
        isinstance(item, str) for item in interpreter_raw
    ):
        interpreter = list(interpreter_raw)
    else:
        raise ConfigError(f"scripts.{name}.interpreter must be a string or list of strings")
    if any("\x00" in item for item in interpreter):
        raise ConfigError(f"scripts.{name}.interpreter contains a NUL byte")
    args_raw = raw.get("args", [])
    if not isinstance(args_raw, list) or not all(isinstance(item, str) for item in args_raw):
        raise ConfigError(f"scripts.{name}.args must be a list of strings")
    if any("\x00" in item for item in args_raw):
        raise ConfigError(f"scripts.{name}.args contains a NUL byte")
    cwd_raw = raw.get("cwd")
    cwd: Optional[str] = None
    if cwd_raw is not None:
        if not isinstance(cwd_raw, str) or not cwd_raw.strip():
            raise ConfigError(f"scripts.{name}.cwd must be a non-empty string or null")
        cwd_path = Path(os.path.expandvars(os.path.expanduser(cwd_raw.strip())))
        if not cwd_path.is_absolute():
            cwd_path = (base_dir / cwd_path).resolve()
        cwd = str(cwd_path)
    env_raw = raw.get("env", {})
    if not isinstance(env_raw, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in env_raw.items()
    ):
        raise ConfigError(f"scripts.{name}.env must be an object of string values")
    timeout = raw.get("timeout_s", 30)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)):
        raise ConfigError(f"scripts.{name}.timeout_s must be a number")
    if not 1 <= float(timeout) <= 300:
        raise ConfigError(f"scripts.{name}.timeout_s must be between 1 and 300")
    description = raw.get("description", "")
    if not isinstance(description, str):
        raise ConfigError(f"scripts.{name}.description must be a string")
    return ScriptSpec(
        name=name,
        path=str(script_path),
        interpreter=interpreter,
        fixed_args=args_raw,
        allow_args=bool(raw.get("allow_args", False)),
        timeout_s=float(timeout),
        cwd=cwd,
        env=dict(env_raw),
        description=description[:200],
    )


def load_config(
    path: Optional[str],
    *,
    log: logging.Logger = LOG,
    token_override: Optional[str] = None,
) -> Config:
    raw: dict[str, Any] = {}
    source: Optional[Path] = None
    if path:
        source = Path(os.path.expandvars(os.path.expanduser(path))).resolve()
        if not source.is_file():
            raise ConfigError(f"Config file not found: {source}")
        try:
            raw = json.loads(source.read_text(encoding="utf-8-sig"))
        except json.JSONDecodeError as exc:
            raise ConfigError(
                f"Config file {source} is not valid JSON: line {exc.lineno}, column {exc.colno}: {exc.msg}"
            ) from exc
        except OSError as exc:
            raise ConfigError(f"Could not read config file {source}: {exc}") from exc
        if not isinstance(raw, dict):
            raise ConfigError("Config file must contain a JSON object")

    warnings: list[str] = []
    for key in sorted(set(raw) - KNOWN_CONFIG_KEYS):
        warnings.append(f"Unknown configuration key ignored: {key}")

    host = _cfg_str(raw, "host", DEFAULT_HOST).strip()
    if not host:
        raise ConfigError("'host' must not be empty")
    if any(ch in host for ch in " \t\r\n\x00"):
        raise ConfigError("'host' contains invalid whitespace or NUL")
    ws_port = _cfg_int(raw, "ws_port", DEFAULT_WS_PORT, minimum=0, maximum=65535)
    http_port = _cfg_int(raw, "http_port", DEFAULT_HTTP_PORT, minimum=0, maximum=65535)
    if ws_port != 0 and ws_port == http_port:
        raise ConfigError("'ws_port' and 'http_port' must be different (or 0 for ephemeral)")

    token = _cfg_str(raw, "token", "")
    confirmation = _cfg_str(raw, "confirmation_token", "")
    token_source = "config"
    env_token = os.environ.get("BANDFORGE_TOKEN", "")
    env_confirm = os.environ.get("BANDFORGE_CONFIRMATION_TOKEN", "")
    if env_token:
        token = env_token
        token_source = "BANDFORGE_TOKEN"
    if env_confirm:
        confirmation = env_confirm

    def resolve_secret(value: str, label: str, source_name: str) -> str:
        if value and not is_placeholder(value):
            if len(value) < 16:
                raise ConfigError(
                    f"{label} from {source_name} is too short; use at least 16 characters"
                )
            if value != value.strip():
                raise ConfigError(f"{label} from {source_name} has leading/trailing whitespace")
            return value
        generated = secrets.token_urlsafe(48)
        warnings.append(
            f"{label} was absent or still the example placeholder; generated an ephemeral "
            f"{label.lower()} for this run. Set it in the config or environment for stable access."
        )
        log.warning(
            "Generated ephemeral %s (this run only): %s", label.lower(), generated
        )
        return generated

    token = resolve_secret(token, "API token", token_source)
    confirmation = resolve_secret(confirmation, "Confirmation token", "config/environment")
    if hmac.compare_digest(token, confirmation):
        raise ConfigError("'token' and 'confirmation_token' must be different values")

    stats_interval = _cfg_float(
        raw, "stats_interval_s", DEFAULT_STATS_INTERVAL, minimum=0.25, maximum=60.0
    )
    max_clients = _cfg_int(raw, "max_ws_clients", 16, minimum=1, maximum=128)
    log_level = _cfg_str(raw, "log_level", "INFO").upper()
    if log_level not in {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}:
        raise ConfigError("'log_level' must be DEBUG, INFO, WARNING, ERROR or CRITICAL")
    tray = _cfg_bool(raw, "tray", True)
    advertise_mdns = _cfg_bool(raw, "advertise_mdns", False)
    mdns_name = _cfg_str(raw, "mdns_service_name", "BandForge Bridge").strip() or "BandForge Bridge"
    allowed_origins = _cfg_str_list(raw, "allowed_origins", [])
    for origin in allowed_origins:
        if not ORIGIN_RE.match(origin):
            raise ConfigError(f"allowed_origins entry {origin!r} must be an origin like https://app.example")
    allow_browser_origins = _cfg_bool(raw, "allow_browser_origins", False)
    if allow_browser_origins and not allowed_origins:
        warnings.append(
            "allow_browser_origins=true but allowed_origins is empty; browser WebSocket clients remain rejected"
        )
    allow_power = _cfg_bool(raw, "allow_power_commands", True)
    url_allow_hosts = [item.lower() for item in _cfg_str_list(raw, "url_allow_hosts", [])]

    scripts_raw = raw.get("scripts", {})
    if not isinstance(scripts_raw, dict):
        raise ConfigError("'scripts' must be an object keyed by script name")
    base_dir = source.parent if source else Path.cwd()
    scripts = {
        name: _parse_script(name, value, base_dir) for name, value in scripts_raw.items()
    }

    state_dir_raw = raw.get("state_dir")
    if state_dir_raw is None:
        state_dir = default_state_dir()
    elif isinstance(state_dir_raw, str) and state_dir_raw.strip():
        state_path = Path(os.path.expandvars(os.path.expanduser(state_dir_raw.strip())))
        state_dir = state_path if state_path.is_absolute() else (base_dir / state_path).resolve()
    else:
        raise ConfigError("'state_dir' must be a non-empty string or null")

    apple_raw = raw.get("apple_tv", {})
    if not isinstance(apple_raw, dict):
        raise ConfigError("'apple_tv' must be an object")
    apple_enabled = apple_raw.get("enabled", True)
    if not isinstance(apple_enabled, bool):
        raise ConfigError("'apple_tv.enabled' must be a boolean")
    apple_default = apple_raw.get("default_identifier")
    if apple_default is not None and not isinstance(apple_default, str):
        raise ConfigError("'apple_tv.default_identifier' must be a string or null")

    config = Config(
        host=host,
        ws_port=ws_port,
        http_port=http_port,
        token=token,
        confirmation_token=confirmation,
        stats_interval_s=stats_interval,
        max_ws_clients=max_clients,
        log_level=log_level,
        tray=tray,
        advertise_mdns=advertise_mdns,
        mdns_service_name=mdns_name,
        allowed_origins=allowed_origins,
        allow_browser_origins=allow_browser_origins,
        allow_power_commands=allow_power,
        url_allow_hosts=url_allow_hosts,
        scripts=scripts,
        state_dir=state_dir,
        apple_tv_enabled=apple_enabled,
        apple_tv_default_identifier=apple_default,
        source_path=source,
        warnings=warnings,
    )
    return config


def setup_logging(level: str) -> None:
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(
        logging.Formatter(
            fmt="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
        )
    )
    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(getattr(logging, level.upper(), logging.INFO))


# ---------------------------------------------------------------------------
# Auth throttling
# ---------------------------------------------------------------------------


class AuthThrottle:
    def __init__(
        self,
        *,
        max_failures: int = 20,
        window_s: float = 60.0,
        block_s: float = 60.0,
    ) -> None:
        self.max_failures = max_failures
        self.window_s = window_s
        self.block_s = block_s
        self._failures: dict[str, deque[float]] = {}
        self._blocked_until: dict[str, float] = {}

    def blocked_for(self, ip: str) -> Optional[float]:
        now = monotonic()
        until = self._blocked_until.get(ip)
        if until is None:
            return None
        if until <= now:
            self._blocked_until.pop(ip, None)
            return None
        return until - now

    def record_failure(self, ip: str) -> None:
        now = monotonic()
        failures = self._failures.setdefault(ip, deque())
        failures.append(now)
        while failures and now - failures[0] > self.window_s:
            failures.popleft()
        if len(failures) >= self.max_failures:
            self._blocked_until[ip] = now + self.block_s
            failures.clear()
        if len(self._failures) > 2048:
            self._prune(now)

    def record_success(self, ip: str) -> None:
        self._failures.pop(ip, None)
        self._blocked_until.pop(ip, None)

    def _prune(self, now: float) -> None:
        for key in list(self._failures):
            failures = self._failures[key]
            while failures and now - failures[0] > self.window_s:
                failures.popleft()
            if not failures:
                self._failures.pop(key, None)
        for key, until in list(self._blocked_until.items()):
            if until <= now:
                self._blocked_until.pop(key, None)


# ---------------------------------------------------------------------------
# Platform backends
# ---------------------------------------------------------------------------


def host_info() -> dict[str, Any]:
    return {
        "hostname": socket.gethostname(),
        "platform": platform.system(),
        "platform_release": platform.release(),
        "machine": platform.machine(),
        "architecture": platform.architecture()[0],
        "python": platform.python_version(),
    }


def unavailable_battery(reason: str) -> dict[str, Any]:
    return {
        "available": False,
        "reason": reason,
        "percent": None,
        "plugged": None,
        "seconds_left": None,
    }


def unavailable_window(reason: str) -> dict[str, Any]:
    return {"available": False, "reason": reason, "title": None, "app": None}


def psutil_battery() -> dict[str, Any]:
    if psutil is None:
        return unavailable_battery("psutil is not installed")
    try:
        battery = psutil.sensors_battery()
    except Exception as exc:
        return unavailable_battery(f"psutil.sensors_battery failed: {exc}")
    if battery is None:
        return unavailable_battery("The operating system reports no battery")
    seconds_left: Optional[int] = None
    try:
        if battery.secsleft is not None and battery.secsleft >= 0:
            seconds_left = int(battery.secsleft)
    except Exception:
        seconds_left = None
    return {
        "available": True,
        "reason": None,
        "percent": int(round(float(battery.percent))),
        "plugged": bool(battery.power_plugged),
        "seconds_left": seconds_left,
    }


def psutil_cpu() -> Optional[dict[str, Any]]:
    if psutil is None:
        return None
    try:
        percent = float(psutil.cpu_percent(interval=None))
    except Exception:
        return None
    try:
        logical = int(psutil.cpu_count(logical=True) or os.cpu_count() or 0)
    except Exception:
        logical = os.cpu_count() or 0
    try:
        physical = int(psutil.cpu_count(logical=False) or 0)
    except Exception:
        physical = 0
    return {
        "available": True,
        "percent": round(clamp(percent, 0.0, 100.0), 1),
        "logical_cores": logical,
        "physical_cores": physical or None,
        "source": "psutil",
    }


def psutil_ram() -> Optional[dict[str, Any]]:
    if psutil is None:
        return None
    try:
        memory = psutil.virtual_memory()
    except Exception:
        return None
    total = int(memory.total)
    used = int(memory.total - memory.available)
    return {
        "available": True,
        "used_bytes": used,
        "total_bytes": total,
        "available_bytes": int(memory.available),
        "percent": round(clamp(float(memory.percent), 0.0, 100.0), 1),
        "source": "psutil",
    }


def psutil_uptime() -> Optional[int]:
    if psutil is None:
        return None
    try:
        return max(0, int(time.time() - psutil.boot_time()))
    except Exception:
        return None


def collect_psutil_base() -> dict[str, Any]:
    cpu = psutil_cpu()
    ram = psutil_ram()
    if cpu is None:
        cpu = {
            "available": False,
            "reason": "psutil is not installed or cpu_percent failed",
            "percent": None,
            "logical_cores": os.cpu_count(),
            "physical_cores": None,
            "source": None,
        }
    if ram is None:
        ram = {
            "available": False,
            "reason": "psutil is not installed or virtual_memory failed",
            "used_bytes": None,
            "total_bytes": None,
            "available_bytes": None,
            "percent": None,
            "source": None,
        }
    return {
        "cpu": cpu,
        "ram": ram,
        "battery": psutil_battery(),
        "uptime_s": psutil_uptime(),
        "host": host_info(),
    }


class PlatformBackend:
    platform_name = "unknown"

    def __init__(self, config: Config) -> None:
        self.config = config
        self._capabilities: dict[str, Any] = {
            "platform": self.platform_name,
            "volume": {"available": False, "reason": "not probed", "microphone": False},
            "media": {"available": False, "reason": "not probed", "actions": []},
            "lock": {"available": False, "reason": "not probed"},
            "open_url": {"available": True, "schemes": ["http", "https"]},
            "power": {"available": False, "reason": "not probed"},
            "active_window": {"available": False, "reason": "not probed"},
            "tray": {"available": False, "reason": "not probed"},
        }

    def capabilities(self) -> dict[str, Any]:
        return json.loads(json.dumps(self._capabilities))

    async def probe(self) -> dict[str, Any]:
        return self.capabilities()

    async def close(self) -> None:
        return None

    # -- stats ------------------------------------------------------------
    def _collect_base_stats(self) -> dict[str, Any]:
        return collect_psutil_base()

    async def collect_stats(self) -> dict[str, Any]:
        try:
            base = await asyncio.to_thread(self._collect_base_stats)
        except Exception as exc:
            LOG.warning("Base stats collection failed: %s", exc)
            base = {
                "cpu": {
                    "available": False,
                    "reason": f"stats collection failed: {type(exc).__name__}: {exc}",
                    "percent": None,
                    "logical_cores": os.cpu_count(),
                    "physical_cores": None,
                },
                "ram": {
                    "available": False,
                    "reason": f"stats collection failed: {type(exc).__name__}: {exc}",
                    "used_bytes": None,
                    "total_bytes": None,
                    "percent": None,
                },
                "battery": unavailable_battery("stats collection failed"),
                "uptime_s": None,
                "host": host_info(),
            }
        try:
            base["active_window"] = await self.active_window()
        except Exception as exc:
            base["active_window"] = unavailable_window(
                f"active window lookup failed: {type(exc).__name__}: {exc}"
            )
        return base

    async def active_window(self) -> dict[str, Any]:
        return unavailable_window(f"Active window lookup is not implemented on {self.platform_name}")

    # -- commands ---------------------------------------------------------
    async def get_volume(self) -> dict[str, Any]:
        raise CommandError(
            "unsupported_platform", f"Volume control is not available on {self.platform_name}"
        )

    async def set_volume(self, level: int) -> dict[str, Any]:
        raise CommandError(
            "unsupported_platform", f"Volume control is not available on {self.platform_name}"
        )

    async def set_mute(self, muted: bool) -> dict[str, Any]:
        raise CommandError(
            "unsupported_platform", f"Mute control is not available on {self.platform_name}"
        )

    async def get_mic(self) -> dict[str, Any]:
        raise CommandError(
            "unsupported_platform", f"Microphone control is not available on {self.platform_name}"
        )

    async def set_mic_mute(self, muted: bool) -> dict[str, Any]:
        raise CommandError(
            "unsupported_platform", f"Microphone control is not available on {self.platform_name}"
        )

    async def media(self, action: str) -> dict[str, Any]:
        raise CommandError(
            "unsupported_platform", f"Media keys are not available on {self.platform_name}"
        )

    async def lock_screen(self) -> dict[str, Any]:
        raise CommandError(
            "unsupported_platform", f"Screen locking is not available on {self.platform_name}"
        )

    async def shutdown(self, delay_s: int, *, restart: bool) -> dict[str, Any]:
        raise CommandError(
            "unsupported_platform", f"Power commands are not available on {self.platform_name}"
        )

    # -- shared helpers ---------------------------------------------------
    async def open_url(self, url: str) -> dict[str, Any]:
        validated = validate_open_url(url, self.config.url_allow_hosts)
        method: str
        try:
            if IS_WINDOWS:
                await asyncio.to_thread(os.startfile, validated)  # type: ignore[attr-defined]
                method = "os.startfile"
            elif IS_MACOS:
                await run_tool(["open", validated], timeout=8.0)
                method = "open"
            else:
                await run_tool(["xdg-open", validated], timeout=8.0)
                method = "xdg-open"
        except CommandError:
            raise
        except Exception as exc:
            raise CommandError(
                "open_url_failed",
                f"Could not hand the URL to the desktop: {type(exc).__name__}: {exc}",
            ) from exc
        LOG.info("Opened URL %s via %s", redact_url(validated), method)
        return {"url": validated, "launched": True, "method": method}

    def _base_capabilities(self, *, volume: dict[str, Any], media: dict[str, Any],
                           lock: dict[str, Any], power: dict[str, Any],
                           active_window: dict[str, Any]) -> dict[str, Any]:
        return {
            "platform": self.platform_name,
            "volume": volume,
            "media": media,
            "lock": lock,
            "open_url": {"available": True, "schemes": ["http", "https"]},
            "power": power,
            "active_window": active_window,
            "tray": {"available": False, "reason": "not started"},
        }


def validate_open_url(url: str, allow_hosts: Iterable[str]) -> str:
    if not isinstance(url, str):
        raise CommandError("invalid_args", "url must be a string")
    value = url.strip()
    if not value:
        raise CommandError("invalid_args", "url must not be empty")
    if len(value) > 2048:
        raise CommandError("invalid_args", "url must be at most 2048 characters")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value):
        raise CommandError("invalid_args", "url contains control characters")
    try:
        parts = urllib.parse.urlsplit(value)
    except ValueError as exc:
        raise CommandError("invalid_args", f"url is not valid: {exc}") from exc
    scheme = parts.scheme.lower()
    if scheme not in {"http", "https"}:
        raise CommandError(
            "invalid_args", "Only http:// and https:// URLs may be opened"
        )
    if parts.username is not None or parts.password is not None:
        raise CommandError("invalid_args", "URLs with embedded credentials are not allowed")
    hostname = (parts.hostname or "").strip().lower()
    if not hostname:
        raise CommandError("invalid_args", "url must include a hostname")
    if any(ch.isspace() for ch in hostname):
        raise CommandError("invalid_args", "url hostname contains whitespace")
    try:
        _ = parts.port
    except ValueError as exc:
        raise CommandError("invalid_args", f"url has an invalid port: {exc}") from exc
    allowed = [item.lower().lstrip(".") for item in allow_hosts if item]
    if allowed:
        matched = False
        for pattern in allowed:
            if pattern.startswith("*."):
                suffix = pattern[2:]
                if hostname == suffix or hostname.endswith("." + suffix):
                    matched = True
                    break
            elif hostname == pattern:
                matched = True
                break
        if not matched:
            raise CommandError(
                "url_not_allowed",
                "That URL host is not in url_allow_hosts",
                details={"host": hostname},
            )
    return urllib.parse.urlunsplit(
        (scheme, parts.netloc, parts.path or "/", parts.query, parts.fragment)
    )


# ---------------------------------------------------------------------------
# Windows backend
# ---------------------------------------------------------------------------


RPC_E_CHANGED_MODE = -2147417850
CLSCTX_ALL = 23
HRESULT = ctypes.c_long


class _GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", ctypes.c_uint32),
        ("Data2", ctypes.c_uint16),
        ("Data3", ctypes.c_uint16),
        ("Data4", ctypes.c_ubyte * 8),
    ]

    @classmethod
    def parse(cls, text: str) -> "_GUID":
        value = uuid.UUID(text)
        guid = cls()
        guid.Data1 = value.time_low
        guid.Data2 = value.time_mid
        guid.Data3 = value.time_hi_version
        for index, byte in enumerate(value.bytes[8:]):
            guid.Data4[index] = byte
        return guid


IID_IAudioEndpointVolume = _GUID.parse("5CDF2C82-841E-4546-9722-0CF74078229A")
IID_IMMDeviceEnumerator = _GUID.parse("A95664D2-9614-4F35-A746-DE8DB63617E6")
CLSID_MMDeviceEnumerator = _GUID.parse("BCDE0395-E52F-467C-8E3D-C4579291692E")


def _hresult_hex(code: int) -> str:
    return f"0x{code & 0xFFFFFFFF:08X}"


def _com_call(
    pointer: ctypes.c_void_p,
    index: int,
    restype: Any,
    argtypes: list[Any],
    *args: Any,
) -> Any:
    if not pointer or not pointer.value:
        raise CommandError("audio_unavailable", "A Windows audio COM interface is null")
    vtable = ctypes.cast(
        pointer, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))
    ).contents
    prototype = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)
    function = prototype(vtable[index])
    return function(pointer, *args)


class _CoreAudio:
    """Minimal WASAPI endpoint-volume implementation used when pycaw is absent."""

    def __init__(self, *, initialize_com: bool) -> None:
        self._ole32 = ctypes.WinDLL("ole32", use_last_error=True)
        self._ole32.CoInitializeEx.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        self._ole32.CoInitializeEx.restype = HRESULT
        self._ole32.CoCreateInstance.argtypes = [
            ctypes.POINTER(_GUID),
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.POINTER(_GUID),
            ctypes.POINTER(ctypes.c_void_p),
        ]
        self._ole32.CoCreateInstance.restype = HRESULT
        self._ole32.CoUninitialize.argtypes = []
        self._ole32.CoUninitialize.restype = None

        self._com_initialized = False
        if initialize_com:
            result = int(self._ole32.CoInitializeEx(None, 2))  # STA
            if result < 0 and result != RPC_E_CHANGED_MODE:
                raise CommandError(
                    "audio_unavailable",
                    f"CoInitializeEx failed ({_hresult_hex(result)})",
                )
            self._com_initialized = result in (0, 1)

        self._enumerator = ctypes.c_void_p()
        self._render_device = ctypes.c_void_p()
        self._render_iface = ctypes.c_void_p()
        self._capture_device = ctypes.c_void_p()
        self._capture_iface = ctypes.c_void_p()
        self._capture_error: Optional[str] = None
        try:
            self._enumerator = self._create_enumerator()
            self._render_device, self._render_iface = self._activate_endpoint(0)
            try:
                self._capture_device, self._capture_iface = self._activate_endpoint(1)
            except Exception as exc:
                self._capture_error = str(exc)
        except Exception:
            self.close()
            raise

    def _create_enumerator(self) -> ctypes.c_void_p:
        enumerator = ctypes.c_void_p()
        result = int(
            self._ole32.CoCreateInstance(
                ctypes.byref(CLSID_MMDeviceEnumerator),
                None,
                CLSCTX_ALL,
                ctypes.byref(IID_IMMDeviceEnumerator),
                ctypes.byref(enumerator),
            )
        )
        if result < 0 or not enumerator.value:
            raise CommandError(
                "audio_unavailable",
                f"CoCreateInstance(MMDeviceEnumerator) failed ({_hresult_hex(result)})",
            )
        return enumerator

    def _activate_endpoint(self, data_flow: int) -> tuple[ctypes.c_void_p, ctypes.c_void_p]:
        device = ctypes.c_void_p()
        result = int(
            _com_call(
                self._enumerator,
                4,  # IMMDeviceEnumerator::GetDefaultAudioEndpoint
                HRESULT,
                [ctypes.c_int, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p)],
                data_flow,
                1,  # eMultimedia
                ctypes.byref(device),
            )
        )
        if result < 0 or not device.value:
            raise CommandError(
                "audio_unavailable",
                f"GetDefaultAudioEndpoint({data_flow}) failed ({_hresult_hex(result)})",
            )
        interface = ctypes.c_void_p()
        result = int(
            _com_call(
                device,
                3,  # IMMDevice::Activate
                HRESULT,
                [
                    ctypes.POINTER(_GUID),
                    ctypes.c_uint32,
                    ctypes.c_void_p,
                    ctypes.POINTER(ctypes.c_void_p),
                ],
                ctypes.byref(IID_IAudioEndpointVolume),
                CLSCTX_ALL,
                None,
                ctypes.byref(interface),
            )
        )
        if result < 0 or not interface.value:
            self._release(device)
            raise CommandError(
                "audio_unavailable",
                f"Activating IAudioEndpointVolume failed ({_hresult_hex(result)})",
            )
        return device, interface

    @staticmethod
    def _release(pointer: ctypes.c_void_p) -> None:
        if pointer and pointer.value:
            with contextlib.suppress(Exception):
                _com_call(pointer, 2, ctypes.c_ulong, [])
        pointer.value = None

    def _scalar(self, interface: ctypes.c_void_p) -> float:
        value = ctypes.c_float()
        result = int(
            _com_call(
                interface,
                9,  # GetMasterVolumeLevelScalar
                HRESULT,
                [ctypes.POINTER(ctypes.c_float)],
                ctypes.byref(value),
            )
        )
        if result < 0:
            raise CommandError(
                "audio_failed",
                f"GetMasterVolumeLevelScalar failed ({_hresult_hex(result)})",
            )
        return clamp(float(value.value), 0.0, 1.0)

    def _set_scalar(self, interface: ctypes.c_void_p, level: int) -> None:
        result = int(
            _com_call(
                interface,
                7,  # SetMasterVolumeLevelScalar
                HRESULT,
                [ctypes.c_float, ctypes.c_void_p],
                ctypes.c_float(clamp(level / 100.0, 0.0, 1.0)),
                None,
            )
        )
        if result < 0:
            raise CommandError(
                "audio_failed",
                f"SetMasterVolumeLevelScalar failed ({_hresult_hex(result)})",
            )

    def _mute(self, interface: ctypes.c_void_p) -> bool:
        value = ctypes.c_int()
        result = int(
            _com_call(
                interface,
                15,  # GetMute
                HRESULT,
                [ctypes.POINTER(ctypes.c_int)],
                ctypes.byref(value),
            )
        )
        if result < 0:
            raise CommandError(
                "audio_failed", f"GetMute failed ({_hresult_hex(result)})"
            )
        return bool(value.value)

    def _set_mute(self, interface: ctypes.c_void_p, muted: bool) -> None:
        result = int(
            _com_call(
                interface,
                14,  # SetMute
                HRESULT,
                [ctypes.c_int, ctypes.c_void_p],
                1 if muted else 0,
                None,
            )
        )
        if result < 0:
            raise CommandError(
                "audio_failed", f"SetMute failed ({_hresult_hex(result)})"
            )

    def get_volume(self) -> dict[str, Any]:
        return {
            "level": int(round(self._scalar(self._render_iface) * 100)),
            "muted": self._mute(self._render_iface),
            "source": "windows-coreaudio",
        }

    def set_volume(self, level: int) -> None:
        self._set_scalar(self._render_iface, int(level))

    def set_mute(self, muted: bool) -> None:
        self._set_mute(self._render_iface, muted)

    def get_mic(self) -> dict[str, Any]:
        if not self._capture_iface.value:
            raise CommandError(
                "mic_unavailable",
                "No default microphone endpoint is available"
                + (f": {self._capture_error}" if self._capture_error else ""),
            )
        return {
            "muted": self._mute(self._capture_iface),
            "source": "windows-coreaudio",
        }

    def set_mic_mute(self, muted: bool) -> None:
        if not self._capture_iface.value:
            raise CommandError(
                "mic_unavailable",
                "No default microphone endpoint is available"
                + (f": {self._capture_error}" if self._capture_error else ""),
            )
        self._set_mute(self._capture_iface, muted)

    def close(self) -> None:
        self._release(self._capture_iface)
        self._release(self._capture_device)
        self._release(self._render_iface)
        self._release(self._render_device)
        self._release(self._enumerator)
        if self._com_initialized:
            with contextlib.suppress(Exception):
                self._ole32.CoUninitialize()
            self._com_initialized = False


class WindowsAudio:
    """pycaw-first Windows volume/mic control with a tested ctypes fallback."""

    def __init__(self) -> None:
        self._mode: Optional[str] = None
        self._init_error: Optional[str] = None
        self._pycaw_error: Optional[str] = None
        self._com: Optional[_CoreAudio] = None
        self._pycaw_playback: Any = None
        self._pycaw_mic: Any = None
        self._ole32: Any = None
        self._com_initialized = False

    @property
    def backend_name(self) -> str:
        if self._mode is None:
            return "uninitialized"
        if self._mode == "pycaw":
            return "pycaw" + (" + coreaudio-mic" if self._com is not None else "")
        return "windows-coreaudio (ctypes fallback)"

    def _ensure(self) -> None:
        if self._mode is not None:
            return
        self._ole32 = ctypes.WinDLL("ole32", use_last_error=True)
        self._ole32.CoInitializeEx.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        self._ole32.CoInitializeEx.restype = HRESULT
        self._ole32.CoUninitialize.argtypes = []
        self._ole32.CoUninitialize.restype = None
        result = int(self._ole32.CoInitializeEx(None, 2))
        if result < 0 and result != RPC_E_CHANGED_MODE:
            raise CommandError(
                "audio_unavailable",
                f"CoInitializeEx failed ({_hresult_hex(result)})",
            )
        self._com_initialized = result in (0, 1)

        try:
            from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume  # type: ignore
            from comtypes import CLSCTX_ALL as COMTYPES_CLSCTX_ALL  # type: ignore
            from ctypes import POINTER as C_POINTER, cast as c_cast

            speakers = AudioUtilities.GetSpeakers()
            interface = speakers.Activate(
                IAudioEndpointVolume._iid_, COMTYPES_CLSCTX_ALL, None
            )
            playback = c_cast(interface, C_POINTER(IAudioEndpointVolume))
            _ = playback.GetMasterVolumeLevelScalar()
            self._pycaw_playback = playback

            microphone_getter = getattr(AudioUtilities, "GetMicrophone", None)
            if microphone_getter is not None:
                try:
                    microphone = microphone_getter()
                    mic_interface = microphone.Activate(
                        IAudioEndpointVolume._iid_, COMTYPES_CLSCTX_ALL, None
                    )
                    mic = c_cast(mic_interface, C_POINTER(IAudioEndpointVolume))
                    _ = mic.GetMute()
                    self._pycaw_mic = mic
                except Exception as exc:
                    self._pycaw_error = f"pycaw microphone probe failed: {exc}"
            else:
                self._pycaw_error = "pycaw has no GetMicrophone(); using Core Audio for mic"

            if self._pycaw_mic is None:
                try:
                    self._com = _CoreAudio(initialize_com=False)
                except Exception as exc:
                    self._pycaw_error = (
                        (self._pycaw_error + "; " if self._pycaw_error else "")
                        + f"Core Audio mic fallback unavailable: {exc}"
                    )
            self._mode = "pycaw"
            return
        except Exception as exc:
            self._pycaw_error = f"{type(exc).__name__}: {exc}"

        try:
            self._com = _CoreAudio(initialize_com=False)
            self._mode = "coreaudio"
        except Exception as exc:
            self._init_error = (
                f"pycaw unavailable ({self._pycaw_error}); "
                f"Core Audio fallback failed ({type(exc).__name__}: {exc})"
            )
            if self._com_initialized:
                with contextlib.suppress(Exception):
                    self._ole32.CoUninitialize()
                self._com_initialized = False
            raise CommandError("audio_unavailable", self._init_error) from exc

    def _require(self) -> None:
        self._ensure()
        if self._mode is None:
            raise CommandError(
                "audio_unavailable", self._init_error or "No Windows audio backend"
            )

    def probe(self) -> dict[str, Any]:
        self._require()
        volume = self.get_volume()
        microphone = True
        mic_error: Optional[str] = None
        try:
            self.get_mic()
        except Exception as exc:
            microphone = False
            mic_error = str(exc)
        return {
            "backend": self.backend_name,
            "volume": volume,
            "microphone": microphone,
            "microphone_error": mic_error,
            "pycaw_error": self._pycaw_error,
            "init_error": self._init_error,
        }

    def get_volume(self) -> dict[str, Any]:
        self._require()
        if self._pycaw_playback is not None:
            try:
                scalar = float(self._pycaw_playback.GetMasterVolumeLevelScalar())
                muted = bool(self._pycaw_playback.GetMute())
            except Exception as exc:
                raise CommandError("audio_failed", f"pycaw volume read failed: {exc}") from exc
            return {
                "level": int(round(clamp(scalar, 0.0, 1.0) * 100)),
                "muted": muted,
                "source": "pycaw",
            }
        assert self._com is not None
        return self._com.get_volume()

    def set_volume(self, level: int) -> None:
        self._require()
        if self._pycaw_playback is not None:
            try:
                self._pycaw_playback.SetMasterVolumeLevelScalar(
                    clamp(level / 100.0, 0.0, 1.0), None
                )
                return
            except Exception as exc:
                raise CommandError("audio_failed", f"pycaw volume write failed: {exc}") from exc
        assert self._com is not None
        self._com.set_volume(level)

    def set_mute(self, muted: bool) -> None:
        self._require()
        if self._pycaw_playback is not None:
            try:
                self._pycaw_playback.SetMute(1 if muted else 0, None)
                return
            except Exception as exc:
                raise CommandError("audio_failed", f"pycaw mute write failed: {exc}") from exc
        assert self._com is not None
        self._com.set_mute(muted)

    def get_mic(self) -> dict[str, Any]:
        self._require()
        if self._pycaw_mic is not None:
            try:
                return {"muted": bool(self._pycaw_mic.GetMute()), "source": "pycaw"}
            except Exception as exc:
                raise CommandError("audio_failed", f"pycaw mic read failed: {exc}") from exc
        if self._com is not None:
            return self._com.get_mic()
        raise CommandError(
            "mic_unavailable",
            self._pycaw_error or "No microphone endpoint is available",
        )

    def set_mic_mute(self, muted: bool) -> None:
        self._require()
        if self._pycaw_mic is not None:
            try:
                self._pycaw_mic.SetMute(1 if muted else 0, None)
                return
            except Exception as exc:
                raise CommandError("audio_failed", f"pycaw mic write failed: {exc}") from exc
        if self._com is not None:
            self._com.set_mic_mute(muted)
            return
        raise CommandError(
            "mic_unavailable",
            self._pycaw_error or "No microphone endpoint is available",
        )

    def close(self) -> None:
        self._pycaw_playback = None
        self._pycaw_mic = None
        if self._com is not None:
            with contextlib.suppress(Exception):
                self._com.close()
            self._com = None
        if self._com_initialized and self._ole32 is not None:
            with contextlib.suppress(Exception):
                self._ole32.CoUninitialize()
        self._com_initialized = False
        self._mode = None


class WindowsBackend(PlatformBackend):
    platform_name = "windows"

    MEDIA_KEYS = {
        "play_pause": 0xB3,
        "next": 0xB0,
        "previous": 0xB1,
        "stop": 0xB2,
        "play": 0xB3,
        "pause": 0xB3,
    }

    def __init__(self, config: Config) -> None:
        super().__init__(config)
        self._audio = WindowsAudio()
        self._audio_executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="bandforge-audio"
        )
        self._audio_lock = asyncio.Lock()
        self._audio_probe: Optional[dict[str, Any]] = None
        self._last_cpu_times = self._read_system_times()

    async def _audio_call(self, function: Callable[..., Any], *args: Any) -> Any:
        loop = asyncio.get_running_loop()
        async with self._audio_lock:
            try:
                return await asyncio.wait_for(
                    loop.run_in_executor(
                        self._audio_executor, functools.partial(function, *args)
                    ),
                    timeout=8.0,
                )
            except asyncio.TimeoutError as exc:
                raise CommandError(
                    "audio_timeout", "The Windows audio subsystem did not respond"
                ) from exc
            except CommandError:
                raise
            except Exception as exc:
                raise CommandError(
                    "audio_failed",
                    f"Windows audio operation failed: {type(exc).__name__}: {exc}",
                ) from exc

    async def probe(self) -> dict[str, Any]:
        try:
            probe = await self._audio_call(self._audio.probe)
            self._audio_probe = probe
            volume = {
                "available": True,
                "backend": probe.get("backend"),
                "reason": None,
                "microphone": bool(probe.get("microphone")),
                "microphone_reason": probe.get("microphone_error"),
                "pycaw_error": probe.get("pycaw_error"),
            }
        except Exception as exc:
            self._audio_probe = {"error": str(exc)}
            volume = {
                "available": False,
                "backend": None,
                "reason": str(exc),
                "microphone": False,
                "microphone_reason": str(exc),
            }
        self._capabilities = self._base_capabilities(
            volume=volume,
            media={
                "available": True,
                "reason": None,
                "actions": ["play_pause", "play", "pause", "next", "previous", "stop"],
                "method": "win32-keybd_event",
            },
            lock={"available": True, "reason": None, "method": "LockWorkStation"},
            power={
                "available": True,
                "reason": None,
                "actions": ["shutdown", "restart"],
                "confirmation_required": True,
            },
            active_window={"available": True, "reason": None, "method": "GetForegroundWindow"},
        )
        return self.capabilities()

    async def get_volume(self) -> dict[str, Any]:
        return await self._audio_call(self._audio.get_volume)

    async def set_volume(self, level: int) -> dict[str, Any]:
        await self._audio_call(self._audio.set_volume, int(level))
        return await self.get_volume()

    async def set_mute(self, muted: bool) -> dict[str, Any]:
        await self._audio_call(self._audio.set_mute, bool(muted))
        return await self.get_volume()

    async def get_mic(self) -> dict[str, Any]:
        return await self._audio_call(self._audio.get_mic)

    async def set_mic_mute(self, muted: bool) -> dict[str, Any]:
        await self._audio_call(self._audio.set_mic_mute, bool(muted))
        return await self.get_mic()

    def _press_media_key(self, key: int) -> None:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.keybd_event.argtypes = [
            ctypes.c_ubyte,
            ctypes.c_ubyte,
            ctypes.c_uint32,
            ctypes.c_void_p,
        ]
        user32.keybd_event.restype = None
        user32.keybd_event(key, 0, 0, None)
        time.sleep(0.03)
        user32.keybd_event(key, 0, 0x0002, None)  # KEYEVENTF_KEYUP

    async def media(self, action: str) -> dict[str, Any]:
        key = self.MEDIA_KEYS.get(action)
        if key is None:
            raise CommandError("invalid_args", f"Unsupported media action: {action}")
        try:
            await asyncio.to_thread(self._press_media_key, key)
        except Exception as exc:
            raise CommandError(
                "media_failed",
                f"Could not inject the Windows media key: {type(exc).__name__}: {exc}",
            ) from exc
        LOG.debug("Injected Windows media key %s (0x%02X)", action, key)
        return {"action": action, "method": "win32-keybd_event"}

    def _lock(self) -> None:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.LockWorkStation.argtypes = []
        user32.LockWorkStation.restype = ctypes.c_int
        if not user32.LockWorkStation():
            error = ctypes.get_last_error()
            raise CommandError(
                "lock_failed",
                f"LockWorkStation failed (WinError {error})",
                details={"winerror": error},
            )

    async def lock_screen(self) -> dict[str, Any]:
        try:
            await asyncio.to_thread(self._lock)
        except CommandError:
            raise
        except Exception as exc:
            raise CommandError(
                "lock_failed",
                f"Could not lock the workstation: {type(exc).__name__}: {exc}",
            ) from exc
        return {"locked": True, "method": "LockWorkStation"}

    async def shutdown(self, delay_s: int, *, restart: bool) -> dict[str, Any]:
        flag = "/r" if restart else "/s"
        argv = [
            "shutdown.exe",
            flag,
            "/t",
            str(int(delay_s)),
            "/c",
            "BandForge remote request",
        ]
        result = await run_process(argv, timeout=10.0)
        if result.returncode != 0:
            detail = (result.stderr or result.stdout).strip()
            raise CommandError(
                "power_command_failed",
                f"shutdown.exe returned {result.returncode}"
                + (f": {detail[:300]}" if detail else ""),
                details={"returncode": result.returncode},
            )
        action = "restart" if restart else "shutdown"
        return {
            "action": action,
            "scheduled": True,
            "delay_s": int(delay_s),
            "method": "shutdown.exe",
        }

    @staticmethod
    def _read_system_times() -> Optional[tuple[int, int, int]]:
        try:
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

            class FILETIME(ctypes.Structure):
                _fields_ = [
                    ("dwLowDateTime", ctypes.c_uint32),
                    ("dwHighDateTime", ctypes.c_uint32),
                ]

            kernel32.GetSystemTimes.argtypes = [
                ctypes.POINTER(FILETIME),
                ctypes.POINTER(FILETIME),
                ctypes.POINTER(FILETIME),
            ]
            kernel32.GetSystemTimes.restype = ctypes.c_int
            idle, kernel, user = FILETIME(), FILETIME(), FILETIME()
            if not kernel32.GetSystemTimes(
                ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)
            ):
                return None

            def to_int(value: FILETIME) -> int:
                return (value.dwHighDateTime << 32) | value.dwLowDateTime

            return to_int(idle), to_int(kernel), to_int(user)
        except Exception:
            return None

    def _windows_cpu(self) -> dict[str, Any]:
        current = self._read_system_times()
        if current is None:
            return {
                "available": False,
                "reason": "GetSystemTimes failed",
                "percent": None,
                "logical_cores": os.cpu_count(),
                "physical_cores": None,
                "source": None,
            }
        previous = self._last_cpu_times
        self._last_cpu_times = current
        if previous is None:
            percent = 0.0
        else:
            delta_idle = current[0] - previous[0]
            delta_kernel = current[1] - previous[1]
            delta_user = current[2] - previous[2]
            total = delta_kernel + delta_user
            percent = 0.0 if total <= 0 else 100.0 * (total - delta_idle) / total
        return {
            "available": True,
            "percent": round(clamp(percent, 0.0, 100.0), 1),
            "logical_cores": os.cpu_count(),
            "physical_cores": None,
            "source": "GetSystemTimes",
        }

    @staticmethod
    def _windows_ram() -> dict[str, Any]:
        try:
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_uint32),
                    ("dwMemoryLoad", ctypes.c_uint32),
                    ("ullTotalPhys", ctypes.c_uint64),
                    ("ullAvailPhys", ctypes.c_uint64),
                    ("ullTotalPageFile", ctypes.c_uint64),
                    ("ullAvailPageFile", ctypes.c_uint64),
                    ("ullTotalVirtual", ctypes.c_uint64),
                    ("ullAvailVirtual", ctypes.c_uint64),
                    ("ullAvailExtendedVirtual", ctypes.c_uint64),
                ]

            status = MEMORYSTATUSEX()
            status.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            kernel32.GlobalMemoryStatusEx.argtypes = [ctypes.POINTER(MEMORYSTATUSEX)]
            kernel32.GlobalMemoryStatusEx.restype = ctypes.c_int
            if not kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                raise OSError(ctypes.get_last_error(), "GlobalMemoryStatusEx failed")
            total = int(status.ullTotalPhys)
            available = int(status.ullAvailPhys)
            used = total - available
            return {
                "available": True,
                "used_bytes": used,
                "total_bytes": total,
                "available_bytes": available,
                "percent": round(100.0 * used / total, 1) if total else 0.0,
                "source": "GlobalMemoryStatusEx",
            }
        except Exception as exc:
            return {
                "available": False,
                "reason": f"GlobalMemoryStatusEx failed: {exc}",
                "used_bytes": None,
                "total_bytes": None,
                "available_bytes": None,
                "percent": None,
                "source": None,
            }

    @staticmethod
    def _windows_battery() -> dict[str, Any]:
        try:
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

            class SYSTEM_POWER_STATUS(ctypes.Structure):
                _fields_ = [
                    ("ACLineStatus", ctypes.c_ubyte),
                    ("BatteryFlag", ctypes.c_ubyte),
                    ("BatteryLifePercent", ctypes.c_ubyte),
                    ("Reserved1", ctypes.c_ubyte),
                    ("BatteryLifeTime", ctypes.c_uint32),
                    ("BatteryFullLifeTime", ctypes.c_uint32),
                ]

            status = SYSTEM_POWER_STATUS()
            kernel32.GetSystemPowerStatus.argtypes = [ctypes.POINTER(SYSTEM_POWER_STATUS)]
            kernel32.GetSystemPowerStatus.restype = ctypes.c_int
            if not kernel32.GetSystemPowerStatus(ctypes.byref(status)):
                raise OSError(ctypes.get_last_error(), "GetSystemPowerStatus failed")
            if status.BatteryFlag & 128 or status.BatteryLifePercent == 255:
                return unavailable_battery("Windows reports no battery")
            seconds_left = None
            if status.BatteryLifeTime not in (0xFFFFFFFF, 0):
                seconds_left = int(status.BatteryLifeTime)
            return {
                "available": True,
                "reason": None,
                "percent": int(status.BatteryLifePercent),
                "plugged": status.ACLineStatus == 1,
                "seconds_left": seconds_left,
            }
        except Exception as exc:
            return unavailable_battery(f"GetSystemPowerStatus failed: {exc}")

    @staticmethod
    def _windows_uptime() -> Optional[int]:
        try:
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel32.GetTickCount64.argtypes = []
            kernel32.GetTickCount64.restype = ctypes.c_ulonglong
            return int(kernel32.GetTickCount64() // 1000)
        except Exception:
            return None

    def _collect_base_stats(self) -> dict[str, Any]:
        data = collect_psutil_base()
        if not data["cpu"].get("available"):
            data["cpu"] = self._windows_cpu()
        if not data["ram"].get("available"):
            data["ram"] = self._windows_ram()
        if not data["battery"].get("available"):
            data["battery"] = self._windows_battery()
        if data["uptime_s"] is None:
            data["uptime_s"] = self._windows_uptime()
        return data

    def _active_window_sync(self) -> dict[str, Any]:
        try:
            user32 = ctypes.WinDLL("user32", use_last_error=True)
            user32.GetForegroundWindow.argtypes = []
            user32.GetForegroundWindow.restype = ctypes.c_void_p
            user32.GetWindowTextLengthW.argtypes = [ctypes.c_void_p]
            user32.GetWindowTextLengthW.restype = ctypes.c_int
            user32.GetWindowTextW.argtypes = [
                ctypes.c_void_p,
                ctypes.c_wchar_p,
                ctypes.c_int,
            ]
            user32.GetWindowTextW.restype = ctypes.c_int
            user32.GetWindowThreadProcessId.argtypes = [
                ctypes.c_void_p,
                ctypes.POINTER(ctypes.c_uint32),
            ]
            user32.GetWindowThreadProcessId.restype = ctypes.c_uint32

            window = user32.GetForegroundWindow()
            if not window:
                return unavailable_window("No foreground window is available")
            length = int(user32.GetWindowTextLengthW(window))
            buffer = ctypes.create_unicode_buffer(max(1, length + 1))
            user32.GetWindowTextW(window, buffer, len(buffer))
            title = buffer.value
            process_id = ctypes.c_uint32(0)
            user32.GetWindowThreadProcessId(window, ctypes.byref(process_id))
            app_name: Optional[str] = None
            if psutil is not None and process_id.value:
                try:
                    app_name = psutil.Process(process_id.value).name()
                except Exception:
                    app_name = None
            if not title:
                return unavailable_window("The foreground window has no title")
            return {
                "available": True,
                "reason": None,
                "title": title[:512],
                "app": app_name,
            }
        except Exception as exc:
            return unavailable_window(
                f"GetForegroundWindow failed: {type(exc).__name__}: {exc}"
            )

    async def active_window(self) -> dict[str, Any]:
        return await asyncio.to_thread(self._active_window_sync)

    async def close(self) -> None:
        with contextlib.suppress(Exception):
            await self._audio_call(self._audio.close)
        self._audio_executor.shutdown(wait=False, cancel_futures=True)


class LinuxBackend(PlatformBackend):
    platform_name = "linux"

    def __init__(self, config: Config) -> None:
        super().__init__(config)
        self._volume_tool = next(
            (tool for tool in ("pactl", "wpctl", "amixer") if shutil.which(tool)),
            None,
        )
        self._player_tool = "playerctl" if shutil.which("playerctl") else None
        self._last_proc_cpu: Optional[tuple[int, int]] = None

    async def probe(self) -> dict[str, Any]:
        volume_ok = self._volume_tool is not None
        mic_ok = volume_ok
        lock_tools = [
            tool
            for tool in ("loginctl", "xdg-screensaver", "gnome-screensaver-command")
            if shutil.which(tool)
        ]
        media_actions = (
            ["play_pause", "play", "pause", "next", "previous", "stop"]
            if self._player_tool
            else []
        )
        window_tool = (
            "xdotool" if shutil.which("xdotool") else ("wmctrl" if shutil.which("wmctrl") else None)
        )
        self._capabilities = self._base_capabilities(
            volume={
                "available": volume_ok,
                "backend": self._volume_tool,
                "reason": None if volume_ok else "No pactl, wpctl or amixer found in PATH",
                "microphone": mic_ok,
                "microphone_reason": None if mic_ok else "No PulseAudio/PipeWire/ALSA control tool",
            },
            media={
                "available": self._player_tool is not None,
                "reason": None if self._player_tool else "playerctl is not installed",
                "actions": media_actions,
                "method": "playerctl",
            },
            lock={
                "available": bool(lock_tools),
                "reason": None if lock_tools else "No loginctl/xdg-screensaver command found",
                "methods": lock_tools,
            },
            power={
                "available": bool(shutil.which("systemctl") or shutil.which("shutdown")),
                "reason": None,
                "actions": ["shutdown", "restart"],
                "confirmation_required": True,
                "delay_note": "Delays are rounded up to whole minutes by util-linux shutdown",
            },
            active_window={
                "available": window_tool is not None,
                "reason": None if window_tool else "xdotool/wmctrl not found; Wayland titles are unavailable",
                "method": window_tool,
            },
        )
        return self.capabilities()

    async def _volume_get(self) -> dict[str, Any]:
        tool = self._volume_tool
        if tool == "pactl":
            volume = await run_tool(
                ["pactl", "get-sink-volume", "@DEFAULT_SINK@"], timeout=5.0
            )
            mute = await run_tool(
                ["pactl", "get-sink-mute", "@DEFAULT_SINK@"], timeout=5.0
            )
            matches = re.findall(r"(\d{1,3})%", volume.stdout)
            if not matches:
                raise CommandError(
                    "volume_read_failed", "Could not parse pactl sink volume output"
                )
            return {
                "level": int(clamp(int(matches[0]), 0, 150)),
                "muted": bool(re.search(r"Mute:\s*yes", mute.stdout, re.IGNORECASE)),
                "source": "pactl",
            }
        if tool == "wpctl":
            result = await run_tool(
                ["wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"], timeout=5.0
            )
            match = re.search(r"Volume:\s*([0-9.]+)", result.stdout)
            if not match:
                raise CommandError(
                    "volume_read_failed", "Could not parse wpctl volume output"
                )
            return {
                "level": int(round(clamp(float(match.group(1)), 0.0, 1.5) * 100)),
                "muted": "[MUTED]" in result.stdout.upper(),
                "source": "wpctl",
            }
        if tool == "amixer":
            result = await run_tool(["amixer", "get", "Master"], timeout=5.0)
            matches = re.findall(r"\[(\d{1,3})%\]", result.stdout)
            if not matches:
                raise CommandError(
                    "volume_read_failed", "Could not parse amixer volume output"
                )
            return {
                "level": int(clamp(int(matches[0]), 0, 150)),
                "muted": "[off]" in result.stdout.lower(),
                "source": "amixer",
            }
        raise CommandError(
            "dependency_missing", "No supported Linux volume tool is installed"
        )

    async def get_volume(self) -> dict[str, Any]:
        return await self._volume_get()

    async def set_volume(self, level: int) -> dict[str, Any]:
        tool = self._volume_tool
        if tool == "pactl":
            await run_tool(
                ["pactl", "set-sink-volume", "@DEFAULT_SINK@", f"{int(level)}%"],
                timeout=5.0,
            )
        elif tool == "wpctl":
            await run_tool(
                ["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", f"{int(level) / 100:.2f}"],
                timeout=5.0,
            )
        elif tool == "amixer":
            await run_tool(
                ["amixer", "-q", "sset", "Master", f"{int(level)}%"], timeout=5.0
            )
        else:
            raise CommandError(
                "dependency_missing", "No supported Linux volume tool is installed"
            )
        return await self._volume_get()

    async def set_mute(self, muted: bool) -> dict[str, Any]:
        tool = self._volume_tool
        if tool == "pactl":
            await run_tool(
                ["pactl", "set-sink-mute", "@DEFAULT_SINK@", "1" if muted else "0"],
                timeout=5.0,
            )
        elif tool == "wpctl":
            await run_tool(
                ["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "1" if muted else "0"],
                timeout=5.0,
            )
        elif tool == "amixer":
            await run_tool(
                ["amixer", "-q", "sset", "Master", "mute" if muted else "unmute"],
                timeout=5.0,
            )
        else:
            raise CommandError(
                "dependency_missing", "No supported Linux volume tool is installed"
            )
        return await self._volume_get()

    async def _mic_get(self) -> dict[str, Any]:
        tool = self._volume_tool
        if tool == "pactl":
            result = await run_tool(
                ["pactl", "get-source-mute", "@DEFAULT_SOURCE@"], timeout=5.0
            )
            return {
                "muted": bool(re.search(r"Mute:\s*yes", result.stdout, re.IGNORECASE)),
                "source": "pactl",
            }
        if tool == "wpctl":
            result = await run_tool(
                ["wpctl", "get-volume", "@DEFAULT_AUDIO_SOURCE@"], timeout=5.0
            )
            return {"muted": "[MUTED]" in result.stdout.upper(), "source": "wpctl"}
        if tool == "amixer":
            result = await run_tool(["amixer", "get", "Capture"], timeout=5.0)
            if not re.search(r"\[(\d{1,3})%\]", result.stdout):
                raise CommandError(
                    "mic_unavailable", "amixer reports no Capture control"
                )
            return {"muted": "[off]" in result.stdout.lower(), "source": "amixer"}
        raise CommandError(
            "dependency_missing", "No supported Linux microphone control tool is installed"
        )

    async def get_mic(self) -> dict[str, Any]:
        return await self._mic_get()

    async def set_mic_mute(self, muted: bool) -> dict[str, Any]:
        tool = self._volume_tool
        if tool == "pactl":
            await run_tool(
                ["pactl", "set-source-mute", "@DEFAULT_SOURCE@", "1" if muted else "0"],
                timeout=5.0,
            )
        elif tool == "wpctl":
            await run_tool(
                ["wpctl", "set-mute", "@DEFAULT_AUDIO_SOURCE@", "1" if muted else "0"],
                timeout=5.0,
            )
        elif tool == "amixer":
            await run_tool(
                ["amixer", "-q", "sset", "Capture", "mute" if muted else "unmute"],
                timeout=5.0,
            )
        else:
            raise CommandError(
                "dependency_missing", "No supported Linux microphone control tool is installed"
            )
        return await self._mic_get()

    async def media(self, action: str) -> dict[str, Any]:
        if not self._player_tool:
            raise CommandError(
                "dependency_missing",
                "playerctl is required for media control on Linux",
            )
        command = {
            "play_pause": "play-pause",
            "play": "play",
            "pause": "pause",
            "next": "next",
            "previous": "previous",
            "stop": "stop",
        }.get(action)
        if command is None:
            raise CommandError("invalid_args", f"Unsupported media action: {action}")
        await run_tool(["playerctl", command], timeout=5.0)
        return {"action": action, "method": "playerctl"}

    async def lock_screen(self) -> dict[str, Any]:
        candidates: list[tuple[str, list[str]]] = []
        if shutil.which("loginctl"):
            candidates.append(("loginctl", ["loginctl", "lock-session"]))
        if shutil.which("xdg-screensaver"):
            candidates.append(("xdg-screensaver", ["xdg-screensaver", "lock"]))
        if shutil.which("gnome-screensaver-command"):
            candidates.append(
                ("gnome-screensaver", ["gnome-screensaver-command", "-l"])
            )
        if not candidates:
            raise CommandError(
                "dependency_missing",
                "No supported screen-lock command is installed",
            )
        errors: list[str] = []
        for name, argv in candidates:
            result = await run_process(argv, timeout=5.0)
            if result.returncode == 0:
                return {"locked": True, "method": name}
            errors.append(f"{name}: {result.stderr.strip() or result.returncode}")
        raise CommandError(
            "lock_failed",
            "Every screen-lock method failed",
            details={"attempts": errors[:5]},
        )

    async def shutdown(self, delay_s: int, *, restart: bool) -> dict[str, Any]:
        if delay_s > 0:
            if not shutil.which("shutdown"):
                raise CommandError(
                    "unsupported_platform",
                    "This Linux system has no shutdown command that supports a delay",
                )
            minutes = max(1, math.ceil(delay_s / 60))
            argv = ["shutdown", "-r" if restart else "-h", f"+{minutes}"]
            result = await run_process(argv, timeout=10.0)
            effective = minutes * 60
        elif shutil.which("systemctl"):
            argv = ["systemctl", "reboot" if restart else "poweroff"]
            result = await run_process(argv, timeout=10.0)
            effective = 0
        elif shutil.which("shutdown"):
            argv = ["shutdown", "-r" if restart else "-h", "now"]
            result = await run_process(argv, timeout=10.0)
            effective = 0
        else:
            raise CommandError(
                "unsupported_platform", "No systemctl or shutdown command is available"
            )
        if result.returncode != 0:
            detail = (result.stderr or result.stdout).strip()
            raise CommandError(
                "power_command_failed",
                f"{argv[0]} returned {result.returncode}"
                + (f": {detail[:300]}" if detail else ""),
                details={"returncode": result.returncode},
            )
        return {
            "action": "restart" if restart else "shutdown",
            "scheduled": True,
            "delay_s": effective,
            "method": argv[0],
        }

    @staticmethod
    def _proc_cpu_times() -> Optional[tuple[int, int]]:
        try:
            with open("/proc/stat", "r", encoding="ascii", errors="replace") as handle:
                fields = handle.readline().split()
            values = [int(item) for item in fields[1:]]
            idle = values[3] + (values[4] if len(values) > 4 else 0)
            total = sum(values)
            return total, idle
        except Exception:
            return None

    def _proc_cpu(self) -> dict[str, Any]:
        current = self._proc_cpu_times()
        if current is None:
            return {
                "available": False,
                "reason": "/proc/stat is not readable",
                "percent": None,
                "logical_cores": os.cpu_count(),
                "physical_cores": None,
                "source": None,
            }
        previous = self._last_proc_cpu
        self._last_proc_cpu = current
        if previous is None:
            percent = 0.0
        else:
            delta_total = current[0] - previous[0]
            delta_idle = current[1] - previous[1]
            percent = 0.0 if delta_total <= 0 else 100.0 * (delta_total - delta_idle) / delta_total
        return {
            "available": True,
            "percent": round(clamp(percent, 0.0, 100.0), 1),
            "logical_cores": os.cpu_count(),
            "physical_cores": None,
            "source": "/proc/stat",
        }

    @staticmethod
    def _proc_ram() -> dict[str, Any]:
        try:
            values: dict[str, int] = {}
            with open("/proc/meminfo", "r", encoding="ascii", errors="replace") as handle:
                for line in handle:
                    key, _, rest = line.partition(":")
                    if rest:
                        values[key.strip()] = int(rest.strip().split()[0]) * 1024
            total = values.get("MemTotal", 0)
            available = values.get("MemAvailable")
            if available is None:
                available = (
                    values.get("MemFree", 0)
                    + values.get("Buffers", 0)
                    + values.get("Cached", 0)
                )
            used = max(0, total - available)
            return {
                "available": True,
                "used_bytes": used,
                "total_bytes": total,
                "available_bytes": available,
                "percent": round(100.0 * used / total, 1) if total else 0.0,
                "source": "/proc/meminfo",
            }
        except Exception as exc:
            return {
                "available": False,
                "reason": f"/proc/meminfo failed: {exc}",
                "used_bytes": None,
                "total_bytes": None,
                "available_bytes": None,
                "percent": None,
                "source": None,
            }

    @staticmethod
    def _sysfs_battery() -> dict[str, Any]:
        try:
            root = Path("/sys/class/power_supply")
            if not root.is_dir():
                return unavailable_battery("/sys/class/power_supply is missing")
            for entry in sorted(root.iterdir()):
                try:
                    if (entry / "type").read_text().strip().lower() != "battery":
                        continue
                    capacity = int((entry / "capacity").read_text().strip())
                    status = (entry / "status").read_text().strip().lower()
                    seconds_left = None
                    energy_now = entry / "energy_now"
                    power_now = entry / "power_now"
                    if energy_now.is_file() and power_now.is_file():
                        power = int(power_now.read_text().strip())
                        if power > 0:
                            seconds_left = int(3600 * int(energy_now.read_text().strip()) / power)
                    return {
                        "available": True,
                        "reason": None,
                        "percent": capacity,
                        "plugged": status in {"charging", "full"},
                        "seconds_left": seconds_left,
                    }
                except Exception:
                    continue
            return unavailable_battery("No battery entry in /sys/class/power_supply")
        except Exception as exc:
            return unavailable_battery(f"sysfs battery lookup failed: {exc}")

    @staticmethod
    def _proc_uptime() -> Optional[int]:
        try:
            return int(float(Path("/proc/uptime").read_text().split()[0]))
        except Exception:
            return None

    def _collect_base_stats(self) -> dict[str, Any]:
        data = collect_psutil_base()
        if not data["cpu"].get("available"):
            data["cpu"] = self._proc_cpu()
        if not data["ram"].get("available"):
            data["ram"] = self._proc_ram()
        if not data["battery"].get("available"):
            data["battery"] = self._sysfs_battery()
        if data["uptime_s"] is None:
            data["uptime_s"] = self._proc_uptime()
        return data

    def _window_app(self, pid: Optional[int]) -> Optional[str]:
        if psutil is not None and pid:
            try:
                return psutil.Process(pid).name()
            except Exception:
                return None
        return None

    async def active_window(self) -> dict[str, Any]:
        if shutil.which("xdotool"):
            result = await run_process(
                ["xdotool", "getactivewindow"], timeout=3.0
            )
            if result.returncode == 0 and result.stdout.strip():
                window_id = result.stdout.strip()
                title_result = await run_process(
                    ["xdotool", "getwindowname", window_id], timeout=3.0
                )
                pid_result = await run_process(
                    ["xdotool", "getwindowpid", window_id], timeout=3.0
                )
                if title_result.returncode == 0 and title_result.stdout.strip():
                    pid: Optional[int] = None
                    with contextlib.suppress(ValueError):
                        pid = int(pid_result.stdout.strip())
                    return {
                        "available": True,
                        "reason": None,
                        "title": title_result.stdout.strip()[:512],
                        "app": self._window_app(pid),
                    }
        if shutil.which("xprop") and shutil.which("wmctrl"):
            active = await run_process(
                ["xprop", "-root", "_NET_ACTIVE_WINDOW"], timeout=3.0
            )
            match = re.search(r"(0x[0-9a-fA-F]+)", active.stdout)
            if match:
                target = match.group(1).lower().lstrip("0")
                listing = await run_process(["wmctrl", "-l", "-p"], timeout=3.0)
                for line in listing.stdout.splitlines():
                    fields = line.split(None, 4)
                    if len(fields) < 5:
                        continue
                    window = fields[0].lower().lstrip("0")
                    if window != target:
                        continue
                    pid = int(fields[2]) if fields[2].isdigit() else None
                    return {
                        "available": True,
                        "reason": None,
                        "title": fields[4][:512],
                        "app": self._window_app(pid),
                    }
        return unavailable_window(
            "No active window could be read (xdotool/wmctrl are unavailable, "
            "or this is a Wayland session without a portal)"
        )


class MacBackend(PlatformBackend):
    platform_name = "macos"

    def __init__(self, config: Config) -> None:
        super().__init__(config)
        self._last_unmuted_volume = 50
        self._last_unmuted_mic = 50

    async def probe(self) -> dict[str, Any]:
        has_osascript = shutil.which("osascript") is not None
        self._capabilities = self._base_capabilities(
            volume={
                "available": has_osascript,
                "backend": "osascript" if has_osascript else None,
                "reason": None if has_osascript else "osascript is not available",
                "microphone": has_osascript,
                "microphone_reason": None if has_osascript else "osascript is not available",
            },
            media={
                "available": has_osascript,
                "reason": None if has_osascript else "osascript is not available",
                "actions": ["play_pause", "next", "previous"] if has_osascript else [],
                "method": "System Events key codes (Accessibility permission required)",
            },
            lock={
                "available": True,
                "reason": None,
                "methods": ["CGSession", "System Events", "pmset"],
            },
            power={
                "available": has_osascript,
                "reason": None if has_osascript else "osascript is not available",
                "actions": ["shutdown", "restart"],
                "confirmation_required": True,
            },
            active_window={
                "available": has_osascript,
                "reason": None if has_osascript else "osascript is not available",
                "method": "System Events",
            },
        )
        return self.capabilities()

    async def _osa(self, script: str, timeout: float = 8.0) -> str:
        result = await run_tool(["osascript", "-e", script], timeout=timeout)
        return result.stdout.strip()

    async def get_volume(self) -> dict[str, Any]:
        output = await self._osa("output volume of (get volume settings)")
        try:
            level = int(clamp(int(float(output)), 0, 100))
        except ValueError as exc:
            raise CommandError(
                "volume_read_failed", f"Could not parse macOS volume output: {output!r}"
            ) from exc
        if level > 0:
            self._last_unmuted_volume = level
        return {"level": level, "muted": level == 0, "source": "osascript"}

    async def set_volume(self, level: int) -> dict[str, Any]:
        await self._osa(f"set volume output volume {int(level)}")
        return await self.get_volume()

    async def set_mute(self, muted: bool) -> dict[str, Any]:
        if muted:
            await self._osa("set volume output volume 0")
        else:
            await self._osa(
                f"set volume output volume {int(clamp(self._last_unmuted_volume or 50, 1, 100))}"
            )
        return await self.get_volume()

    async def get_mic(self) -> dict[str, Any]:
        output = await self._osa("input volume of (get volume settings)")
        try:
            level = int(clamp(int(float(output)), 0, 100))
        except ValueError as exc:
            raise CommandError(
                "mic_unavailable", f"Could not read macOS input volume: {output!r}"
            ) from exc
        if level > 0:
            self._last_unmuted_mic = level
        return {"muted": level == 0, "level": level, "source": "osascript"}

    async def set_mic_mute(self, muted: bool) -> dict[str, Any]:
        target = 0 if muted else int(clamp(self._last_unmuted_mic or 50, 1, 100))
        await self._osa(f"set volume input volume {target}")
        return await self.get_mic()

    async def media(self, action: str) -> dict[str, Any]:
        key_code = {"play_pause": 16, "next": 17, "previous": 18}.get(action)
        if key_code is None:
            raise CommandError(
                "unsupported_platform",
                f"macOS media control only supports play_pause, next and previous (not {action})",
            )
        await self._osa(
            f'tell application "System Events" to key code {key_code}', timeout=8.0
        )
        return {
            "action": action,
            "method": "System Events key code",
            "note": "Requires Accessibility permission for the process running the bridge",
        }

    async def lock_screen(self) -> dict[str, Any]:
        cg_session = Path(
            "/System/Library/CoreServices/Menu Extras/User.menu/Contents/Resources/CGSession"
        )
        errors: list[str] = []
        if cg_session.is_file():
            result = await run_process([str(cg_session), "-suspend"], timeout=5.0)
            if result.returncode == 0:
                return {"locked": True, "method": "CGSession -suspend"}
            errors.append(f"CGSession: {result.stderr.strip()}")
        result = await run_process(
            [
                "osascript",
                "-e",
                'tell application "System Events" to keystroke "q" using {control down, command down}',
            ],
            timeout=8.0,
        )
        if result.returncode == 0:
            return {
                "locked": True,
                "method": "System Events lock keystroke",
                "note": "Requires Accessibility permission",
            }
        errors.append(f"System Events: {result.stderr.strip()}")
        if shutil.which("pmset"):
            result = await run_process(["pmset", "displaysleepnow"], timeout=5.0)
            if result.returncode == 0:
                return {
                    "locked": True,
                    "method": "pmset displaysleepnow",
                    "note": "Locks only if the Mac is configured to require a password after display sleep",
                }
            errors.append(f"pmset: {result.stderr.strip()}")
        raise CommandError(
            "lock_failed", "Every macOS lock method failed", details={"attempts": errors[:5]}
        )

    async def shutdown(self, delay_s: int, *, restart: bool) -> dict[str, Any]:
        if delay_s > 0 and shutil.which("shutdown"):
            minutes = max(1, math.ceil(delay_s / 60))
            argv = ["shutdown", "-r" if restart else "-h", f"+{minutes}"]
            result = await run_process(argv, timeout=10.0)
            if result.returncode != 0:
                raise CommandError(
                    "power_command_failed",
                    f"shutdown returned {result.returncode}: {result.stderr.strip()[:300]}",
                )
            return {
                "action": "restart" if restart else "shutdown",
                "scheduled": True,
                "delay_s": minutes * 60,
                "method": "shutdown",
            }
        verb = "restart" if restart else "shut down"
        result = await run_process(
            [
                "osascript",
                "-e",
                f'tell application "System Events" to {verb}',
            ],
            timeout=10.0,
        )
        if result.returncode != 0:
            raise CommandError(
                "power_command_failed",
                f"osascript returned {result.returncode}: {result.stderr.strip()[:300]}",
            )
        return {
            "action": "restart" if restart else "shutdown",
            "scheduled": True,
            "delay_s": 0,
            "method": "osascript",
        }

    async def active_window(self) -> dict[str, Any]:
        script = (
            'tell application "System Events"\n'
            'set frontApp to first application process whose frontmost is true\n'
            "set appName to name of frontApp\n"
            "set winTitle to \"\"\n"
            "try\n"
            "set winTitle to name of front window of frontApp\n"
            "end try\n"
            "return appName & linefeed & winTitle\n"
            "end tell"
        )
        try:
            output = await self._osa(script, timeout=6.0)
        except CommandError as exc:
            return unavailable_window(f"System Events query failed: {exc}")
        lines = output.splitlines()
        app_name = lines[0].strip() if lines else None
        title = lines[1].strip() if len(lines) > 1 else ""
        if not app_name:
            return unavailable_window("System Events returned no frontmost application")
        return {
            "available": True,
            "reason": None,
            "title": title[:512] or app_name,
            "app": app_name,
        }

    def _collect_base_stats(self) -> dict[str, Any]:
        data = collect_psutil_base()
        if not data["cpu"].get("available"):
            data["cpu"] = {
                "available": False,
                "reason": "psutil is required for CPU statistics on macOS",
                "percent": None,
                "logical_cores": os.cpu_count(),
                "physical_cores": None,
                "source": None,
            }
        if not data["ram"].get("available"):
            data["ram"] = {
                "available": False,
                "reason": "psutil is required for RAM statistics on macOS",
                "used_bytes": None,
                "total_bytes": None,
                "available_bytes": None,
                "percent": None,
                "source": None,
            }
        if data["uptime_s"] is None:
            with contextlib.suppress(Exception):
                result = subprocess.run(
                    ["sysctl", "-n", "kern.boottime"],
                    capture_output=True,
                    text=True,
                    timeout=3,
                )
                match = re.search(r"sec\s*=\s*(\d+)", result.stdout)
                if match:
                    data["uptime_s"] = max(0, int(time.time() - int(match.group(1))))
        return data


class GenericBackend(PlatformBackend):
    platform_name = "generic"

    async def probe(self) -> dict[str, Any]:
        self._capabilities = self._base_capabilities(
            volume={"available": False, "reason": "Unsupported platform"},
            media={"available": False, "reason": "Unsupported platform", "actions": []},
            lock={"available": False, "reason": "Unsupported platform"},
            power={"available": False, "reason": "Unsupported platform"},
            active_window={"available": False, "reason": "Unsupported platform"},
        )
        return self.capabilities()

    async def active_window(self) -> dict[str, Any]:
        return unavailable_window(f"Unsupported platform: {sys.platform}")


def create_backend(config: Config) -> PlatformBackend:
    if IS_WINDOWS:
        return WindowsBackend(config)
    if IS_LINUX:
        return LinuxBackend(config)
    if IS_MACOS:
        return MacBackend(config)
    return GenericBackend(config)


# ---------------------------------------------------------------------------
# GPU detection and live statistics
# ---------------------------------------------------------------------------


def gpu_unavailable(reason: str, *, attempts: Optional[list[str]] = None) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "available": False,
        "reason": reason,
        "name": None,
        "utilization_percent": None,
        "memory_used_bytes": None,
        "memory_total_bytes": None,
        "temperature_c": None,
        "source": None,
        "devices": [],
    }
    if attempts:
        payload["attempts"] = attempts[:6]
    return payload


def _optional_number(value: str, *, scale: float = 1.0) -> Optional[float]:
    text = value.strip()
    if not text or text.upper() in {"N/A", "NA", "[N/A]", "NOT SUPPORTED", "UNKNOWN"}:
        return None
    try:
        return float(text) * scale
    except ValueError:
        return None


class GpuMonitor:
    def __init__(self) -> None:
        self._cache: dict[str, Any] = gpu_unavailable("GPU detection has not run yet")
        self._checked_at: Optional[float] = None
        self._lock = asyncio.Lock()
        self._task: Optional[asyncio.Task[Any]] = None

    async def start(self) -> None:
        try:
            await asyncio.wait_for(self.refresh(), timeout=5.0)
        except asyncio.TimeoutError:
            LOG.info("Initial GPU detection is taking longer than 5s; continuing in background")
        self._task = asyncio.create_task(self._loop(), name="gpu-monitor")

    async def _loop(self) -> None:
        try:
            while True:
                await asyncio.sleep(5.0)
                if self._checked_at is not None and monotonic() - self._checked_at < 4.5:
                    continue
                try:
                    await self.refresh()
                except Exception:
                    LOG.debug("GPU refresh failed", exc_info=True)
        except asyncio.CancelledError:
            raise

    def snapshot(self) -> dict[str, Any]:
        payload = json.loads(json.dumps(self._cache))
        if self._checked_at is not None:
            payload["age_s"] = round(monotonic() - self._checked_at, 1)
        return payload

    async def refresh(self) -> dict[str, Any]:
        async with self._lock:
            try:
                data = await self._detect()
            except Exception as exc:
                data = gpu_unavailable(
                    f"GPU detection failed: {type(exc).__name__}: {exc}"
                )
            self._cache = data
            self._checked_at = monotonic()
            return self.snapshot()

    async def close(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def _detect(self) -> dict[str, Any]:
        attempts: list[str] = []
        if IS_WINDOWS or IS_LINUX:
            nvidia = shutil.which("nvidia-smi")
            if nvidia:
                result = await run_process(
                    [
                        nvidia,
                        "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
                        "--format=csv,noheader,nounits",
                    ],
                    timeout=4.0,
                )
                if result.returncode == 0:
                    devices: list[dict[str, Any]] = []
                    for line in result.stdout.splitlines():
                        fields = [field.strip() for field in line.split(",")]
                        if len(fields) < 5:
                            continue
                        used_mib = _optional_number(fields[2])
                        total_mib = _optional_number(fields[3])
                        devices.append(
                            {
                                "name": fields[0] or "NVIDIA GPU",
                                "utilization_percent": _optional_number(fields[1]),
                                "memory_used_bytes": int(used_mib * 1024 * 1024)
                                if used_mib is not None
                                else None,
                                "memory_total_bytes": int(total_mib * 1024 * 1024)
                                if total_mib is not None
                                else None,
                                "temperature_c": _optional_number(fields[4]),
                            }
                        )
                    if devices:
                        first = devices[0]
                        return {
                            "available": True,
                            "reason": None,
                            "name": first["name"],
                            "utilization_percent": first["utilization_percent"],
                            "memory_used_bytes": first["memory_used_bytes"],
                            "memory_total_bytes": first["memory_total_bytes"],
                            "temperature_c": first["temperature_c"],
                            "source": "nvidia-smi",
                            "devices": devices,
                        }
                    attempts.append("nvidia-smi returned no GPU rows")
                else:
                    attempts.append(
                        f"nvidia-smi exited {result.returncode}: "
                        f"{(result.stderr or result.stdout).strip()[:160]}"
                    )
            else:
                attempts.append("nvidia-smi not found on PATH")

        if IS_WINDOWS:
            wmi = await self._windows_wmi()
            if wmi is not None:
                return wmi
            attempts.append("Win32_VideoController query returned no adapters")
            return gpu_unavailable(
                "No NVIDIA GPU with nvidia-smi and no WMI video controller were found",
                attempts=attempts,
            )

        if IS_LINUX:
            linux_gpu = self._linux_sysfs()
            if linux_gpu is not None:
                return linux_gpu
            attempts.append("No DRM GPU entry in /sys/class/drm")
            return gpu_unavailable(
                "No NVIDIA GPU with nvidia-smi and no DRM GPU were found",
                attempts=attempts,
            )

        if IS_MACOS:
            mac_gpu = await self._mac_gpu()
            if mac_gpu is not None:
                return mac_gpu
            attempts.append("system_profiler returned no display data")
            return gpu_unavailable(
                "No GPU information was reported by system_profiler",
                attempts=attempts,
            )

        return gpu_unavailable("GPU detection is unsupported on this platform")

    async def _windows_wmi(self) -> Optional[dict[str, Any]]:
        powershell = shutil.which("powershell") or shutil.which("pwsh")
        if not powershell:
            return None
        script = (
            "Get-CimInstance Win32_VideoController | "
            "Select-Object Name,AdapterRAM | ConvertTo-Json -Compress"
        )
        result = await run_process(
            [powershell, "-NoProfile", "-NonInteractive", "-Command", script],
            timeout=10.0,
        )
        if result.returncode != 0 or not result.stdout.strip():
            return None
        try:
            parsed = json.loads(result.stdout.strip())
        except json.JSONDecodeError:
            return None
        entries = parsed if isinstance(parsed, list) else [parsed]
        devices: list[dict[str, Any]] = []
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            name = str(entry.get("Name") or "").strip()
            if not name:
                continue
            memory_raw = entry.get("AdapterRAM")
            memory_total = None
            if isinstance(memory_raw, (int, float)) and 0 < memory_raw < (16 * 1024**3):
                memory_total = int(memory_raw)
            devices.append(
                {
                    "name": name,
                    "utilization_percent": None,
                    "memory_used_bytes": None,
                    "memory_total_bytes": memory_total,
                    "temperature_c": None,
                }
            )
        if not devices:
            return None
        first = devices[0]
        return {
            "available": True,
            "reason": None,
            "name": first["name"],
            "utilization_percent": None,
            "memory_used_bytes": None,
            "memory_total_bytes": first["memory_total_bytes"],
            "temperature_c": None,
            "source": "Win32_VideoController (WMI)",
            "devices": devices,
            "note": "WMI exposes adapter identity only; utilization and temperature need nvidia-smi",
        }

    @staticmethod
    def _linux_sysfs() -> Optional[dict[str, Any]]:
        vendor_names = {
            "0x10de": "NVIDIA",
            "0x1002": "AMD",
            "0x8086": "Intel",
            "0x1a03": "ASPEED",
        }
        try:
            cards = sorted(Path("/sys/class/drm").glob("card[0-9]*"))
        except Exception:
            return None
        devices: list[dict[str, Any]] = []
        for card in cards:
            device = card / "device"
            if not device.is_dir():
                continue
            try:
                vendor = (device / "vendor").read_text().strip().lower()
            except Exception:
                continue
            vendor_name = vendor_names.get(vendor, vendor or "Unknown")
            name: Optional[str] = None
            for candidate in ("product_name", "device"):
                try:
                    value = (device / candidate).read_text().strip()
                except Exception:
                    continue
                if value:
                    name = f"{vendor_name} GPU ({value})" if candidate == "device" else value
                    break
            name = name or f"{vendor_name} GPU"
            utilization = None
            with contextlib.suppress(Exception):
                utilization = float((device / "gpu_busy_percent").read_text().strip())
            memory_total = None
            memory_used = None
            with contextlib.suppress(Exception):
                memory_total = int((device / "mem_info_vram_total").read_text().strip())
            with contextlib.suppress(Exception):
                memory_used = int((device / "mem_info_vram_used").read_text().strip())
            devices.append(
                {
                    "name": name,
                    "utilization_percent": utilization,
                    "memory_used_bytes": memory_used,
                    "memory_total_bytes": memory_total,
                    "temperature_c": None,
                }
            )
        if not devices:
            return None
        first = devices[0]
        return {
            "available": True,
            "reason": None,
            "name": first["name"],
            "utilization_percent": first["utilization_percent"],
            "memory_used_bytes": first["memory_used_bytes"],
            "memory_total_bytes": first["memory_total_bytes"],
            "temperature_c": None,
            "source": "/sys/class/drm",
            "devices": devices,
            "note": "Utilization is only exposed by some AMD/Intel DRM drivers",
        }

    @staticmethod
    async def _mac_gpu() -> Optional[dict[str, Any]]:
        if not shutil.which("system_profiler"):
            return None
        result = await run_process(
            ["system_profiler", "-json", "SPDisplaysDataType"], timeout=15.0
        )
        if result.returncode != 0 or not result.stdout.strip():
            return None
        try:
            parsed = json.loads(result.stdout)
        except json.JSONDecodeError:
            return None
        entries = parsed.get("SPDisplaysDataType") if isinstance(parsed, dict) else None
        if not isinstance(entries, list) or not entries:
            return None
        devices: list[dict[str, Any]] = []
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            name = str(
                entry.get("sppci_model") or entry.get("_name") or entry.get("spdisplays_chipset_model") or ""
            ).strip()
            if not name:
                continue
            devices.append(
                {
                    "name": name,
                    "utilization_percent": None,
                    "memory_used_bytes": None,
                    "memory_total_bytes": None,
                    "temperature_c": None,
                }
            )
        if not devices:
            return None
        return {
            "available": True,
            "reason": None,
            "name": devices[0]["name"],
            "utilization_percent": None,
            "memory_used_bytes": None,
            "memory_total_bytes": None,
            "temperature_c": None,
            "source": "system_profiler",
            "devices": devices,
            "note": "macOS does not expose per-GPU utilization through system_profiler",
        }


class StatsCollector:
    def __init__(self, backend: PlatformBackend, interval: float) -> None:
        self.backend = backend
        self.interval = interval
        self.gpu = GpuMonitor()
        self._lock = asyncio.Lock()
        self._cached: Optional[dict[str, Any]] = None
        self._cached_at: Optional[float] = None
        self._started_at = monotonic()

    async def start(self) -> None:
        await self.gpu.start()
        await self.snapshot(force=True)

    async def close(self) -> None:
        await self.gpu.close()

    async def snapshot(self, *, force: bool = False) -> dict[str, Any]:
        async with self._lock:
            if (
                not force
                and self._cached is not None
                and self._cached_at is not None
                and monotonic() - self._cached_at < 0.75
            ):
                return json.loads(json.dumps(self._cached))
            base = await self.backend.collect_stats()
            payload = {
                "cpu": base.get("cpu"),
                "ram": base.get("ram"),
                "gpu": self.gpu.snapshot(),
                "battery": base.get("battery"),
                "uptime_s": base.get("uptime_s"),
                "active_window": base.get(
                    "active_window", unavailable_window("not collected")
                ),
                "host": base.get("host") or host_info(),
            }
            self._cached = payload
            self._cached_at = monotonic()
            return json.loads(json.dumps(payload))

    def cache_age(self) -> Optional[float]:
        if self._cached_at is None:
            return None
        return round(monotonic() - self._cached_at, 2)


# ---------------------------------------------------------------------------
# HTTP / WebSocket wire helpers (stdlib only, RFC 6455 server side)
# ---------------------------------------------------------------------------


@dataclasses.dataclass
class HttpRequest:
    method: str
    target: str
    path: str
    version: str
    headers: dict[str, str]
    body: bytes
    peer_ip: str = ""


class WsConnectionClosed(Exception):
    pass


async def read_http_request(reader: asyncio.StreamReader, peer_ip: str) -> HttpRequest:
    try:
        raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=10.0)
    except asyncio.IncompleteReadError as exc:
        raise HttpParseError(400, "Incomplete HTTP request") from exc
    except asyncio.LimitOverrunError as exc:
        raise HttpParseError(431, "HTTP headers are too large") from exc
    except asyncio.TimeoutError as exc:
        raise HttpParseError(408, "Timed out while reading HTTP headers") from exc
    if len(raw) > MAX_HTTP_HEAD:
        raise HttpParseError(431, "HTTP headers are too large")

    try:
        text = raw.decode("iso-8859-1")
    except UnicodeDecodeError as exc:
        raise HttpParseError(400, "HTTP headers are not valid latin-1") from exc
    lines = text.split("\r\n")
    if len(lines) < 2:
        raise HttpParseError(400, "Malformed HTTP request")
    request_line = lines[0].split()
    if len(request_line) != 3:
        raise HttpParseError(400, "Malformed HTTP request line")
    method, target, version = request_line
    if not re.fullmatch(r"[A-Z]{3,10}", method):
        raise HttpParseError(400, "Unsupported HTTP method")
    if not version.startswith("HTTP/") or version not in {"HTTP/1.0", "HTTP/1.1"}:
        raise HttpParseError(505, "Only HTTP/1.0 and HTTP/1.1 are supported")
    if len(target) > 4096:
        raise HttpParseError(414, "Request target is too long")

    headers: dict[str, str] = {}
    for line in lines[1:]:
        if not line:
            continue
        if ":" not in line:
            raise HttpParseError(400, "Malformed HTTP header")
        name, _, value = line.partition(":")
        name = name.strip().lower()
        value = value.strip()
        if not name or not re.fullmatch(r"[a-z0-9!#$%&'*+.^_`|~-]+", name):
            raise HttpParseError(400, "Malformed HTTP header name")
        if name in {"authorization", "x-bandforge-token"} and name in headers:
            raise HttpParseError(400, f"Duplicate {name} header")
        if name in headers:
            headers[name] = headers[name] + ", " + value
        else:
            headers[name] = value
        if len(headers) > 100:
            raise HttpParseError(431, "Too many HTTP headers")

    if headers.get("transfer-encoding"):
        raise HttpParseError(400, "Transfer-Encoding is not supported")
    content_length_raw = headers.get("content-length", "0")
    try:
        content_length = int(content_length_raw, 10)
    except ValueError as exc:
        raise HttpParseError(400, "Invalid Content-Length") from exc
    if content_length < 0:
        raise HttpParseError(400, "Invalid Content-Length")
    if content_length > MAX_HTTP_BODY:
        raise HttpParseError(413, "Request body is too large")
    body = b""
    if content_length:
        try:
            body = await asyncio.wait_for(
                reader.readexactly(content_length), timeout=15.0
            )
        except asyncio.IncompleteReadError as exc:
            raise HttpParseError(400, "Incomplete HTTP body") from exc
        except asyncio.TimeoutError as exc:
            raise HttpParseError(408, "Timed out while reading HTTP body") from exc

    parsed = urllib.parse.urlsplit(target)
    path = parsed.path or "/"
    return HttpRequest(
        method=method,
        target=target,
        path=path,
        version=version,
        headers=headers,
        body=body,
        peer_ip=peer_ip,
    )


HTTP_REASONS = {
    101: "Switching Protocols",
    200: "OK",
    204: "No Content",
    400: "Bad Request",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    405: "Method Not Allowed",
    408: "Request Timeout",
    413: "Payload Too Large",
    414: "URI Too Long",
    429: "Too Many Requests",
    431: "Request Header Fields Too Large",
    500: "Internal Server Error",
    503: "Service Unavailable",
    505: "HTTP Version Not Supported",
}


def build_http_response(
    status: int,
    body: bytes,
    *,
    content_type: str = "application/json; charset=utf-8",
    extra_headers: Optional[dict[str, str]] = None,
    head_only: bool = False,
) -> bytes:
    reason = HTTP_REASONS.get(status, "Unknown")
    headers = {
        "Content-Type": content_type,
        "Content-Length": str(len(body)),
        "Connection": "close",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Server": f"BandForgeBridge/{__version__}",
    }
    if extra_headers:
        headers.update(extra_headers)
    lines = [f"HTTP/1.1 {status} {reason}"]
    lines.extend(f"{name}: {value}" for name, value in headers.items())
    lines.append("")
    lines.append("")
    payload = "\r\n".join(lines).encode("iso-8859-1")
    return payload if head_only else payload + body


async def send_http_json(
    writer: asyncio.StreamWriter,
    status: int,
    payload: Any,
    *,
    extra_headers: Optional[dict[str, str]] = None,
    head_only: bool = False,
) -> None:
    body = json_dumps(payload).encode("utf-8")
    writer.write(
        build_http_response(
            status,
            body,
            extra_headers=extra_headers,
            head_only=head_only,
        )
    )
    with contextlib.suppress(Exception):
        await asyncio.wait_for(writer.drain(), timeout=5.0)


def extract_bearer(headers: dict[str, str]) -> Optional[str]:
    authorization = headers.get("authorization", "").strip()
    if authorization:
        parts = authorization.split()
        if len(parts) == 2 and parts[0].lower() == "bearer":
            token = parts[1]
            return token if len(token) <= 1024 else None
        return None
    token = headers.get("x-bandforge-token", "").strip()
    return token if token and len(token) <= 1024 else None


def token_matches(provided: Optional[str], expected: str) -> bool:
    if not provided:
        return False
    try:
        return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))
    except Exception:
        return False


def ws_accept_key(client_key: str) -> str:
    digest = hashlib.sha1(
        (client_key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")
    ).digest()
    return base64.b64encode(digest).decode("ascii")


def encode_ws_frame(opcode: int, payload: bytes, *, mask: bool = False) -> bytes:
    header = bytearray()
    header.append(0x80 | (opcode & 0x0F))
    length = len(payload)
    mask_bit = 0x80 if mask else 0
    if length < 126:
        header.append(mask_bit | length)
    elif length < 65536:
        header.append(mask_bit | 126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(mask_bit | 127)
        header.extend(struct.pack("!Q", length))
    if not mask:
        return bytes(header) + payload
    key = os.urandom(4)
    masked = bytes(byte ^ key[index % 4] for index, byte in enumerate(payload))
    return bytes(header) + key + masked


async def read_ws_frame(
    reader: asyncio.StreamReader,
    *,
    require_mask: bool,
    max_payload: int = MAX_WS_MESSAGE,
) -> tuple[int, bool, bytes]:
    try:
        first_two = await asyncio.wait_for(reader.readexactly(2), timeout=70.0)
    except asyncio.IncompleteReadError as exc:
        raise WsConnectionClosed("WebSocket peer closed the connection") from exc
    except asyncio.TimeoutError as exc:
        raise WsConnectionClosed("WebSocket read timed out") from exc
    first, second = first_two[0], first_two[1]
    fin = bool(first & 0x80)
    rsv = first & 0x70
    opcode = first & 0x0F
    masked = bool(second & 0x80)
    length = second & 0x7F
    if rsv:
        raise WsProtocolError(1002, "RSV bits are not supported")
    if opcode not in {0x0, 0x1, 0x2, 0x8, 0x9, 0xA}:
        raise WsProtocolError(1002, f"Unknown WebSocket opcode {opcode}")
    if length == 126:
        raw = await reader.readexactly(2)
        length = struct.unpack("!H", raw)[0]
        if length < 126:
            raise WsProtocolError(1002, "Non-minimal WebSocket length encoding")
    elif length == 127:
        raw = await reader.readexactly(8)
        length = struct.unpack("!Q", raw)[0]
        if length < 65536:
            raise WsProtocolError(1002, "Non-minimal WebSocket length encoding")
        if length & (1 << 63):
            raise WsProtocolError(1002, "Invalid WebSocket payload length")
    if length > max_payload:
        raise WsProtocolError(1009, "WebSocket message is too large")
    if opcode >= 0x8:
        if not fin:
            raise WsProtocolError(1002, "Fragmented control frames are not allowed")
        if length > 125:
            raise WsProtocolError(1002, "Control frame payload is too large")
    if require_mask and not masked:
        raise WsProtocolError(1002, "Client WebSocket frames must be masked")
    if not require_mask and masked:
        raise WsProtocolError(1002, "Server WebSocket frames must not be masked")
    mask_key = b""
    if masked:
        mask_key = await reader.readexactly(4)
    try:
        payload = await asyncio.wait_for(reader.readexactly(length), timeout=30.0)
    except asyncio.IncompleteReadError as exc:
        raise WsConnectionClosed("WebSocket peer closed mid-frame") from exc
    except asyncio.TimeoutError as exc:
        raise WsConnectionClosed("WebSocket payload read timed out") from exc
    if masked:
        payload = bytes(
            byte ^ mask_key[index % 4] for index, byte in enumerate(payload)
        )
    return opcode, fin, payload


async def read_ws_message(
    reader: asyncio.StreamReader,
    *,
    require_mask: bool,
    max_message: int = MAX_WS_MESSAGE,
    on_ping: Optional[Callable[[bytes], Awaitable[None]]] = None,
    on_pong: Optional[Callable[[bytes], Awaitable[None]]] = None,
) -> tuple[int, bytes]:
    message_opcode: Optional[int] = None
    fragments: list[bytes] = []
    total = 0
    while True:
        opcode, fin, payload = await read_ws_frame(
            reader, require_mask=require_mask, max_payload=max_message
        )
        if opcode == 0x8:
            return 0x8, payload
        if opcode == 0x9:
            if on_ping is not None:
                await on_ping(payload)
            continue
        if opcode == 0xA:
            if on_pong is not None:
                await on_pong(payload)
            continue
        if opcode in (0x1, 0x2):
            if message_opcode is not None:
                raise WsProtocolError(1002, "New data frame started before fragment finished")
            message_opcode = opcode
        elif opcode == 0x0:
            if message_opcode is None:
                raise WsProtocolError(1002, "Continuation frame without a message")
        else:
            raise WsProtocolError(1002, f"Unexpected WebSocket opcode {opcode}")
        total += len(payload)
        if total > max_message:
            raise WsProtocolError(1009, "WebSocket message is too large")
        fragments.append(payload)
        if fin:
            assert message_opcode is not None
            return message_opcode, b"".join(fragments)


def parse_close_payload(payload: bytes) -> tuple[int, str]:
    if not payload:
        return 1000, ""
    if len(payload) == 1:
        raise WsProtocolError(1002, "Invalid close payload")
    code = struct.unpack("!H", payload[:2])[0]
    reason = payload[2:].decode("utf-8", errors="replace")
    return code, reason[:200]


def make_error_result(
    error: CommandError,
    *,
    request_id: Optional[str] = None,
    command: Optional[str] = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "type": "result",
        "id": request_id,
        "ok": False,
        "error": error.to_dict(),
        "ts": epoch_ms(),
    }
    if command is not None:
        payload["command"] = command
    return payload


def make_ok_result(
    result: Any,
    *,
    request_id: Optional[str] = None,
    command: Optional[str] = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "type": "result",
        "id": request_id,
        "ok": True,
        "result": result,
        "ts": epoch_ms(),
    }
    if command is not None:
        payload["command"] = command
    return payload


def origin_is_allowed(origin: Optional[str], config: Config) -> bool:
    if not origin:
        return True
    if not config.allow_browser_origins:
        return False
    normalized = origin.rstrip("/")
    return normalized in {item.rstrip("/") for item in config.allowed_origins}


# ---------------------------------------------------------------------------
# Optional integrations: Apple TV (pyatv), mDNS (zeroconf), tray (pystray)
# ---------------------------------------------------------------------------


async def maybe_await(value: Any) -> Any:
    if asyncio.iscoroutine(value) or isinstance(value, Awaitable):
        return await value
    return value


class AppleTvIntegration:
    def __init__(self, config: Config) -> None:
        self.config = config
        self._pyatv: Any = None
        self._protocol_enum: Any = None
        self.error: Optional[str] = None
        self.version: Optional[str] = None
        self._scan_cache: list[Any] = []
        self._scan_at: Optional[float] = None
        self._sessions: dict[str, dict[str, Any]] = {}
        self._lock = asyncio.Lock()
        self._credentials_path = config.state_dir / "appletv_credentials.json"

    @property
    def available(self) -> bool:
        return self._pyatv is not None

    def probe(self) -> dict[str, Any]:
        if not self.config.apple_tv_enabled:
            self.error = "Apple TV integration is disabled in config (apple_tv.enabled=false)"
            return {"available": False, "reason": self.error}
        try:
            import pyatv  # type: ignore
            from pyatv.const import Protocol  # type: ignore

            self._pyatv = pyatv
            self._protocol_enum = Protocol
            self.version = str(getattr(pyatv, "__version__", "unknown"))
            self.error = None
        except Exception as exc:
            self._pyatv = None
            self.error = f"pyatv import failed: {type(exc).__name__}: {exc}"
        return {
            "available": self.available,
            "reason": self.error,
            "version": self.version,
            "credentials_file": str(self._credentials_path),
        }

    def status(self) -> dict[str, Any]:
        return {
            "available": self.available,
            "reason": self.error,
            "version": self.version,
        }

    def _require(self) -> None:
        if self._pyatv is None:
            raise CommandError(
                "dependency_missing",
                "pyatv is not installed; install it with `pip install pyatv` to control Apple TV",
                details={"reason": self.error},
            )

    def _load_credentials(self) -> dict[str, dict[str, str]]:
        try:
            if not self._credentials_path.is_file():
                return {}
            data = json.loads(self._credentials_path.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                return {}
            result: dict[str, dict[str, str]] = {}
            for identifier, protocols in data.items():
                if not isinstance(identifier, str) or not isinstance(protocols, dict):
                    continue
                result[identifier] = {
                    str(name): str(value)
                    for name, value in protocols.items()
                    if isinstance(name, str) and isinstance(value, str)
                }
            return result
        except Exception as exc:
            LOG.warning("Could not read Apple TV credential store: %s", exc)
            return {}

    def _save_credentials(
        self, identifier: str, protocol_name: str, credentials: str
    ) -> None:
        if not credentials:
            raise CommandError(
                "pairing_failed", "pyatv returned empty credentials after pairing"
            )
        data = self._load_credentials()
        data.setdefault(identifier, {})[protocol_name] = credentials
        path = self._credentials_path
        try:
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            temp = path.with_suffix(".tmp")
            temp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
            with contextlib.suppress(OSError):
                os.chmod(temp, 0o600)
            os.replace(temp, path)
        except OSError as exc:
            raise CommandError(
                "credentials_write_failed",
                f"Could not persist Apple TV credentials to {path}: {exc}",
            ) from exc

    async def _scan(self, timeout: float) -> list[Any]:
        self._require()
        assert self._pyatv is not None
        loop = asyncio.get_running_loop()
        try:
            configs = await asyncio.wait_for(
                self._pyatv.scan(loop, timeout=timeout), timeout=timeout + 3.0
            )
        except asyncio.TimeoutError as exc:
            raise CommandError(
                "appletv_timeout", f"Apple TV discovery timed out after {timeout:g}s"
            ) from exc
        except Exception as exc:
            raise CommandError(
                "appletv_scan_failed",
                f"pyatv discovery failed: {type(exc).__name__}: {exc}",
            ) from exc
        self._scan_cache = list(configs)
        self._scan_at = monotonic()
        return list(configs)

    async def _configs(self, *, force: bool = False) -> list[Any]:
        if (
            not force
            and self._scan_at is not None
            and monotonic() - self._scan_at < 60.0
            and self._scan_cache
        ):
            return list(self._scan_cache)
        return await self._scan(5.0)

    @staticmethod
    def _device_dict(conf: Any) -> dict[str, Any]:
        services: list[str] = []
        with contextlib.suppress(Exception):
            services = [service.protocol.name for service in conf.services]
        device_info = getattr(conf, "device_info", None)
        model = None
        os_version = None
        if device_info is not None:
            with contextlib.suppress(Exception):
                model = getattr(device_info, "model", None)
            with contextlib.suppress(Exception):
                os_version = getattr(device_info, "os_version", None)
        return {
            "identifier": str(getattr(conf, "identifier", "")),
            "name": str(getattr(conf, "name", "Apple TV")),
            "address": str(getattr(conf, "address", "")),
            "protocols": services,
            "model": str(model) if model is not None else None,
            "os_version": str(os_version) if os_version is not None else None,
        }

    def _paired_protocols(self, identifier: str) -> list[str]:
        return sorted(self._load_credentials().get(identifier, {}).keys())

    async def scan(self, timeout: float = 5.0) -> dict[str, Any]:
        configs = await self._scan(timeout)
        devices = []
        for conf in configs:
            item = self._device_dict(conf)
            item["paired_protocols"] = self._paired_protocols(item["identifier"])
            devices.append(item)
        return {"devices": devices, "count": len(devices)}

    def _select(self, identifier: Optional[str], configs: list[Any]) -> Any:
        if identifier is None:
            identifier = self.config.apple_tv_default_identifier
        if identifier:
            for conf in configs:
                if str(getattr(conf, "identifier", "")) == identifier:
                    return conf
            for conf in configs:
                if str(getattr(conf, "name", "")).casefold() == identifier.casefold():
                    return conf
            for conf in configs:
                if str(getattr(conf, "address", "")) == identifier:
                    return conf
            raise CommandError(
                "appletv_not_found",
                f"No Apple TV matching {identifier!r} was discovered",
                details={"devices": [self._device_dict(conf) for conf in configs]},
            )
        if len(configs) == 1:
            return configs[0]
        if not configs:
            raise CommandError(
                "appletv_not_found",
                "No Apple TV was discovered. Wake it, put it on the same LAN, and retry.",
            )
        raise CommandError(
            "appletv_ambiguous",
            "More than one Apple TV was discovered; pass identifier",
            details={"devices": [self._device_dict(conf) for conf in configs]},
        )

    async def _resolve(self, identifier: Optional[str]) -> Any:
        configs = await self._configs()
        conf = self._select(identifier, configs)
        credentials = self._load_credentials().get(str(getattr(conf, "identifier", "")), {})
        if credentials:
            for service in getattr(conf, "services", []):
                with contextlib.suppress(Exception):
                    name = service.protocol.name
                    if credentials.get(name):
                        conf.set_credentials(service.protocol, credentials[name])
        return conf

    def _protocol(self, name: str) -> Any:
        assert self._protocol_enum is not None
        protocol = getattr(self._protocol_enum, name, None)
        if protocol is None:
            allowed = sorted(
                item.name
                for item in self._protocol_enum
                if item.name in {"AirPlay", "Companion", "MRP", "DMAP", "RAOP"}
            )
            raise CommandError(
                "invalid_args",
                f"Unknown Apple TV protocol {name!r}; use one of {allowed}",
            )
        return protocol

    def _purge_sessions(self) -> None:
        now = monotonic()
        for session_id, session in list(self._sessions.items()):
            if now - session["created"] > 300.0:
                self._sessions.pop(session_id, None)
                with contextlib.suppress(Exception):
                    result = session["pairing"].close()
                    if asyncio.iscoroutine(result):
                        asyncio.create_task(result)

    async def pair_begin(
        self, identifier: Optional[str], protocol_name: str
    ) -> dict[str, Any]:
        self._require()
        self._purge_sessions()
        protocol = self._protocol(protocol_name)
        conf = await self._resolve(identifier)
        assert self._pyatv is not None
        loop = asyncio.get_running_loop()
        try:
            pairing = await self._pyatv.pair(conf, protocol, loop)
            await maybe_await(pairing.begin())
        except Exception as exc:
            raise CommandError(
                "pairing_failed",
                f"Could not begin {protocol_name} pairing: {type(exc).__name__}: {exc}",
            ) from exc
        session_id = f"pair-{uuid.uuid4().hex[:16]}"
        device_provides_pin = bool(getattr(pairing, "device_provides_pin", False))
        self._sessions[session_id] = {
            "pairing": pairing,
            "config": conf,
            "protocol": protocol_name,
            "created": monotonic(),
            "device_provides_pin": device_provides_pin,
        }
        return {
            "session_id": session_id,
            "device": self._device_dict(conf),
            "protocol": protocol_name,
            "device_provides_pin": device_provides_pin,
            "instructions": (
                "Enter the PIN shown on the Apple TV with appletv.pair.finish."
                if device_provides_pin
                else "The Apple TV will show a PIN; enter it on the Apple TV, then call "
                "appletv.pair.finish with this session_id."
            ),
        }

    async def pair_finish(self, session_id: str, pin: Optional[str]) -> dict[str, Any]:
        self._require()
        session = self._sessions.get(session_id)
        if session is None:
            raise CommandError(
                "pairing_session_missing",
                "Pairing session not found or expired; call appletv.pair.begin again",
            )
        pairing = session["pairing"]
        protocol_name = session["protocol"]
        conf = session["config"]
        try:
            if pin is not None:
                try:
                    pairing.pin(str(pin))
                except Exception as exc:
                    raise CommandError(
                        "pairing_failed", f"pyatv rejected the PIN: {exc}"
                    ) from exc
            await maybe_await(pairing.finish())
            has_paired = bool(getattr(pairing, "has_paired", False))
            if not has_paired:
                raise CommandError(
                    "pairing_failed",
                    "pyatv reports pairing did not complete; verify the PIN and try again",
                )
            service = getattr(pairing, "service", None)
            credentials = str(getattr(service, "credentials", "") or "")
            if not credentials:
                raise CommandError(
                    "pairing_failed", "Pairing completed but pyatv returned no credentials"
                )
            identifier = str(getattr(conf, "identifier", ""))
            self._save_credentials(identifier, protocol_name, credentials)
            return {
                "paired": True,
                "device": self._device_dict(conf),
                "protocol": protocol_name,
                "credentials_saved": True,
                "credentials_file": str(self._credentials_path),
            }
        finally:
            self._sessions.pop(session_id, None)
            with contextlib.suppress(Exception):
                result = pairing.close()
                await maybe_await(result)

    async def pair_cancel(self, session_id: str) -> dict[str, Any]:
        session = self._sessions.pop(session_id, None)
        if session is None:
            return {"cancelled": False, "reason": "session not found"}
        with contextlib.suppress(Exception):
            result = session["pairing"].close()
            await maybe_await(result)
        return {"cancelled": True}

    async def remote(
        self, identifier: Optional[str], command: str, args: dict[str, Any]
    ) -> dict[str, Any]:
        self._require()
        conf = await self._resolve(identifier)
        assert self._pyatv is not None
        loop = asyncio.get_running_loop()
        try:
            atv = await asyncio.wait_for(
                self._pyatv.connect(conf, loop), timeout=15.0
            )
        except asyncio.TimeoutError as exc:
            raise CommandError(
                "appletv_timeout", "Timed out connecting to the Apple TV"
            ) from exc
        except Exception as exc:
            raise CommandError(
                "appletv_connect_failed",
                f"Could not connect to the Apple TV: {type(exc).__name__}: {exc}. "
                "Pair with the Companion protocol first (appletv.pair.begin).",
            ) from exc
        try:
            remote = atv.remote_control
            method_name = command
            call_args: tuple[Any, ...] = ()
            if command in {"set_position"}:
                method_name = "set_position"
                call_args = (int(args.get("position", 0)),)
            elif command in {"skip_forward", "skip_backward"}:
                seconds = int(args.get("seconds", 10))
                call_args = (seconds,)
            allowed = {
                "up",
                "down",
                "left",
                "right",
                "select",
                "menu",
                "home",
                "top_menu",
                "play_pause",
                "play",
                "pause",
                "stop",
                "next",
                "previous",
                "volume_up",
                "volume_down",
                "set_position",
                "skip_forward",
                "skip_backward",
            }
            if method_name not in allowed:
                raise CommandError(
                    "invalid_args",
                    f"Unsupported Apple TV remote command {command!r}",
                    details={"allowed": sorted(allowed)},
                )
            method = getattr(remote, method_name, None)
            if method is None:
                raise CommandError(
                    "unsupported_platform",
                    f"The connected Apple TV does not expose remote command {method_name!r}",
                )
            await maybe_await(method(*call_args))
            return {
                "command": command,
                "device": self._device_dict(conf),
                "method": f"pyatv.remote_control.{method_name}",
            }
        finally:
            with contextlib.suppress(Exception):
                await maybe_await(atv.close())

    async def power(self, identifier: Optional[str], action: str) -> dict[str, Any]:
        self._require()
        conf = await self._resolve(identifier)
        assert self._pyatv is not None
        loop = asyncio.get_running_loop()
        try:
            atv = await asyncio.wait_for(self._pyatv.connect(conf, loop), timeout=15.0)
        except Exception as exc:
            raise CommandError(
                "appletv_connect_failed",
                f"Could not connect to the Apple TV: {type(exc).__name__}: {exc}",
            ) from exc
        try:
            power = getattr(atv, "power", None)
            if power is None:
                raise CommandError(
                    "unsupported_platform", "This Apple TV does not expose power control"
                )
            if action == "turn_on":
                await maybe_await(power.turn_on())
                return {"action": action, "device": self._device_dict(conf)}
            if action == "turn_off":
                await maybe_await(power.turn_off())
                return {"action": action, "device": self._device_dict(conf)}
            if action == "status":
                state = getattr(power, "power_state", None)
                return {
                    "action": action,
                    "state": getattr(state, "name", str(state)) if state is not None else None,
                    "device": self._device_dict(conf),
                }
            raise CommandError(
                "invalid_args",
                "action must be turn_on, turn_off or status",
            )
        finally:
            with contextlib.suppress(Exception):
                await maybe_await(atv.close())

    async def close(self) -> None:
        for session_id in list(self._sessions):
            with contextlib.suppress(Exception):
                await self.pair_cancel(session_id)


class MdnsAdvertiser:
    def __init__(self, config: Config, ws_port: int, http_port: int) -> None:
        self.config = config
        self.ws_port = ws_port
        self.http_port = http_port
        self.error: Optional[str] = None
        self.available = module_available("zeroconf")
        self._zeroconf: Any = None
        self._info: Any = None
        self._service_type = "_bandforge._tcp.local."

    def _lan_address(self) -> str:
        if self.config.host not in {"0.0.0.0", "::", ""}:
            with contextlib.suppress(Exception):
                return socket.gethostbyname(self.config.host)
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("8.8.8.8", 80))
            return str(sock.getsockname()[0])
        except Exception:
            return "127.0.0.1"
        finally:
            sock.close()

    async def start(self) -> dict[str, Any]:
        if not self.available:
            self.error = "zeroconf is not installed"
            return {"available": False, "reason": self.error}
        try:
            await asyncio.to_thread(self._register)
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            LOG.warning("mDNS advertisement failed: %s", self.error)
            return {"available": False, "reason": self.error}
        return {
            "available": True,
            "reason": None,
            "service_type": self._service_type,
            "address": self._lan_address(),
            "ws_port": self.ws_port,
        }

    def _register(self) -> None:
        from zeroconf import ServiceInfo, Zeroconf  # type: ignore

        address = self._lan_address()
        safe_host = re.sub(r"[^A-Za-z0-9.-]", "-", socket.gethostname()) or "host"
        service_name = f"{self.config.mdns_service_name} ({safe_host}).{self._service_type}"
        self._info = ServiceInfo(
            self._service_type,
            service_name,
            addresses=[socket.inet_aton(address)],
            port=self.ws_port,
            properties={
                "version": __version__,
                "protocol": PROTOCOL_VERSION,
                "path": "/ws",
                "http_port": str(self.http_port),
                "auth": "bearer",
            },
            server=f"{safe_host}.local.",
        )
        self._zeroconf = Zeroconf()
        self._zeroconf.register_service(self._info)
        LOG.info("mDNS: advertised %s on %s:%s", service_name, address, self.ws_port)

    async def close(self) -> None:
        if self._zeroconf is None:
            return
        try:
            await asyncio.to_thread(self._unregister)
        except Exception:
            LOG.debug("mDNS unregister failed", exc_info=True)

    def _unregister(self) -> None:
        if self._zeroconf is not None and self._info is not None:
            self._zeroconf.unregister_service(self._info)
        if self._zeroconf is not None:
            self._zeroconf.close()
        self._zeroconf = None
        self._info = None


async def browse_mdns(service_type: str, timeout: float) -> list[dict[str, Any]]:
    if not module_available("zeroconf"):
        raise CommandError(
            "dependency_missing",
            "zeroconf is not installed; install it with `pip install zeroconf`",
        )
    normalized = service_type.strip().lower()
    if not normalized.endswith(".local."):
        normalized = normalized.rstrip(".") + ".local."
    if not re.fullmatch(r"_[a-z0-9-]+\._(?:tcp|udp)\.local\.", normalized):
        raise CommandError(
            "invalid_args",
            "service_type must look like _bandforge._tcp.local.",
        )

    def _browse() -> list[dict[str, Any]]:
        from zeroconf import ServiceBrowser, ServiceInfo, Zeroconf  # type: ignore

        zeroconf = Zeroconf()
        found: dict[str, dict[str, Any]] = {}

        class Listener:
            def add_service(self, zc: Any, type_: str, name: str) -> None:
                info: Optional[ServiceInfo] = zc.get_service_info(type_, name, timeout=2000)
                if info is None:
                    return
                properties: dict[str, str] = {}
                for key, value in (info.properties or {}).items():
                    key_text = key.decode("utf-8", "replace") if isinstance(key, bytes) else str(key)
                    if isinstance(value, bytes):
                        value_text = value.decode("utf-8", "replace")
                    else:
                        value_text = "" if value is None else str(value)
                    properties[key_text] = value_text
                found[name] = {
                    "name": name,
                    "type": type_,
                    "addresses": info.parsed_addresses(),
                    "port": info.port,
                    "server": info.server,
                    "properties": properties,
                }

            def update_service(self, zc: Any, type_: str, name: str) -> None:
                self.add_service(zc, type_, name)

            def remove_service(self, zc: Any, type_: str, name: str) -> None:
                found.pop(name, None)

        browser = ServiceBrowser(zeroconf, normalized, Listener())
        try:
            time.sleep(timeout)
        finally:
            browser.cancel()
            zeroconf.close()
        return list(found.values())

    try:
        return await asyncio.to_thread(_browse)
    except CommandError:
        raise
    except Exception as exc:
        raise CommandError(
            "discovery_failed", f"mDNS browse failed: {type(exc).__name__}: {exc}"
        ) from exc


class TrayIcon:
    def __init__(self, agent: "BandForgeAgent") -> None:
        self.agent = agent
        self.error: Optional[str] = None
        self.available = module_available("pystray") and module_available("PIL")
        self._icon: Any = None
        self._thread: Optional[threading.Thread] = None

    def status(self) -> dict[str, Any]:
        return {
            "available": self.available and self._icon is not None,
            "reason": self.error,
            "thread": self._thread is not None,
        }

    async def start(self) -> dict[str, Any]:
        if not self.available:
            self.error = "pystray and/or Pillow are not installed"
            return {"available": False, "reason": self.error}
        try:
            await asyncio.to_thread(self._setup)
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            LOG.warning("Tray icon could not start: %s", self.error)
            return {"available": False, "reason": self.error}
        if IS_MACOS:
            try:
                self._icon.run_detached()
            except Exception as exc:
                self.error = f"macOS tray failed: {type(exc).__name__}: {exc}"
                LOG.warning("Tray icon could not start on macOS: %s", self.error)
                return {"available": False, "reason": self.error}
        else:
            self._thread = threading.Thread(
                target=self._run, name="bandforge-tray", daemon=True
            )
            self._thread.start()
        return {"available": True, "reason": None}

    def _setup(self) -> None:
        import pystray  # type: ignore
        from PIL import Image, ImageDraw  # type: ignore

        image = Image.new("RGBA", (64, 64), (11, 15, 14, 255))
        draw = ImageDraw.Draw(image)
        draw.ellipse((4, 4, 60, 60), fill=(16, 185, 129, 255))
        draw.text((19, 22), "BDF", fill=(11, 15, 14, 255))

        def show_info(icon: Any, item: Any) -> None:
            message = (
                f"WebSocket ws://{self.agent.config.host}:{self.agent.ws_port}/ws\n"
                f"HTTP http://{self.agent.config.host}:{self.agent.http_port}\n"
                "Bearer token required. Use --token or the config file."
            )
            LOG.info("Tray: %s", message.replace("\n", " | "))
            with contextlib.suppress(Exception):
                icon.notify(message, "BandForge Bridge")

        def quit_bridge(icon: Any, item: Any) -> None:
            LOG.info("Quit requested from tray")
            self.agent.request_stop("tray")

        menu = pystray.Menu(
            pystray.MenuItem(f"BandForge Bridge {__version__}", None, enabled=False),
            pystray.MenuItem("Show connection info", show_info),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit", quit_bridge),
        )
        self._icon = pystray.Icon("bandforge-bridge", image, "BandForge Bridge", menu)

    def _run(self) -> None:
        try:
            assert self._icon is not None
            self._icon.run()
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            LOG.warning("Tray icon stopped unexpectedly: %s", self.error)

    async def stop(self) -> None:
        icon = self._icon
        if icon is not None:
            with contextlib.suppress(Exception):
                icon.stop()
        self._icon = None
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None


# ---------------------------------------------------------------------------
# Command dispatcher
# ---------------------------------------------------------------------------


COMMAND_ALIASES = {
    "volume_up": "volume.up",
    "volume_down": "volume.down",
    "volume_set": "volume.set",
    "volume_mute": "volume.mute",
    "volume_toggle_mute": "volume.mute",
    "mic_toggle": "mic.mute",
    "mic_mute": "mic.mute",
    "media_prev": "media.previous",
    "media_previous": "media.previous",
    "media_playpause": "media.play_pause",
    "lock": "system.lock",
    "lock_screen": "system.lock",
    "open": "open_url",
    "run_script": "script.run",
    "list_scripts": "scripts.list",
    "shutdown": "system.shutdown",
    "restart": "system.restart",
    "stats": "stats.get",
    "appletv": "appletv.remote",
    "discover": "discovery.mdns",
}

CANONICAL_COMMANDS = [
    "appletv.pair.begin",
    "appletv.pair.cancel",
    "appletv.pair.finish",
    "appletv.power",
    "appletv.remote",
    "appletv.scan",
    "discovery.mdns",
    "integrations.status",
    "media.next",
    "media.play_pause",
    "media.previous",
    "media.stop",
    "mic.get",
    "mic.mute",
    "open_url",
    "ping",
    "script.run",
    "scripts.list",
    "stats.get",
    "system.capabilities",
    "system.info",
    "system.lock",
    "system.restart",
    "system.shutdown",
    "volume.down",
    "volume.get",
    "volume.mute",
    "volume.set",
    "volume.up",
]

APPLETV_REMOTE_COMMANDS = {
    "up",
    "down",
    "left",
    "right",
    "select",
    "menu",
    "home",
    "top_menu",
    "play_pause",
    "next",
    "previous",
    "stop",
    "volume_up",
    "volume_down",
    "set_position",
    "skip_forward",
    "skip_backward",
}


class CommandDispatcher:
    def __init__(self, agent: "BandForgeAgent") -> None:
        self.agent = agent

    def commands(self) -> list[str]:
        return list(CANONICAL_COMMANDS)

    async def execute(
        self,
        command: str,
        args: dict[str, Any],
        *,
        request_id: Optional[str] = None,
        source: str = "ws",
    ) -> dict[str, Any]:
        if not isinstance(command, str) or not command:
            return make_error_result(
                CommandError("invalid_request", "command must be a non-empty string"),
                request_id=request_id,
            )
        canonical = COMMAND_ALIASES.get(command, command)
        if canonical not in CANONICAL_COMMANDS:
            return make_error_result(
                CommandError(
                    "unknown_command",
                    f"Unknown command: {command}",
                    details={"known_commands": CANONICAL_COMMANDS},
                ),
                request_id=request_id,
                command=command,
            )
        if args is None:
            args = {}
        if not isinstance(args, dict):
            return make_error_result(
                CommandError("invalid_args", "args must be a JSON object"),
                request_id=request_id,
                command=canonical,
            )
        handler = getattr(self, "_cmd_" + canonical.replace(".", "_").replace("-", "_"), None)
        if handler is None:
            return make_error_result(
                CommandError("unknown_command", f"Handler missing for {canonical}"),
                request_id=request_id,
                command=canonical,
            )
        started = monotonic()
        timeout = 310.0 if canonical == "script.run" else 120.0
        if canonical.startswith("appletv."):
            timeout = 45.0
        LOG.debug("command %s from %s", canonical, source)
        try:
            result = await asyncio.wait_for(handler(args), timeout=timeout)
            if not isinstance(result, dict):
                result = {"value": result}
            LOG.debug(
                "command %s completed in %.0f ms", canonical, (monotonic() - started) * 1000
            )
            return make_ok_result(result, request_id=request_id, command=canonical)
        except CommandError as exc:
            LOG.debug("command %s rejected: %s (%s)", canonical, exc.message, exc.code)
            return make_error_result(exc, request_id=request_id, command=canonical)
        except asyncio.TimeoutError:
            return make_error_result(
                CommandError(
                    "timeout", f"Command {canonical} exceeded its {timeout:g}s budget"
                ),
                request_id=request_id,
                command=canonical,
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            LOG.exception("Unhandled error in command %s", canonical)
            return make_error_result(
                CommandError(
                    "internal_error",
                    f"Internal error while executing {canonical}: {type(exc).__name__}",
                ),
                request_id=request_id,
                command=canonical,
            )

    # -- basic -------------------------------------------------------------
    async def _cmd_ping(self, args: dict[str, Any]) -> dict[str, Any]:
        nonce = args.get("nonce")
        if nonce is not None:
            nonce = require_str(nonce, "nonce", max_len=128)
        return {
            "pong": True,
            "nonce": nonce,
            "server_time": utc_iso(),
            "server_id": self.agent.server_id,
            "uptime_s": self.agent.uptime_s(),
        }

    async def _cmd_stats_get(self, args: dict[str, Any]) -> dict[str, Any]:
        snapshot = await self.agent.stats.snapshot(force=True)
        return self.agent.build_stats_payload(snapshot)

    async def _cmd_system_info(self, args: dict[str, Any]) -> dict[str, Any]:
        return self.agent.system_info()

    async def _cmd_system_capabilities(self, args: dict[str, Any]) -> dict[str, Any]:
        return {
            "capabilities": self.agent.backend.capabilities(),
            "integrations": self.agent.integration_status(),
        }

    async def _cmd_integrations_status(self, args: dict[str, Any]) -> dict[str, Any]:
        return {"integrations": self.agent.integration_status()}

    # -- volume ------------------------------------------------------------
    async def _cmd_volume_get(self, args: dict[str, Any]) -> dict[str, Any]:
        return {"volume": await self.agent.backend.get_volume()}

    async def _cmd_volume_set(self, args: dict[str, Any]) -> dict[str, Any]:
        level = int(
            round(require_number(args.get("level"), "level", minimum=0, maximum=100))
        )
        previous = await self.agent.backend.get_volume()
        updated = await self.agent.backend.set_volume(level)
        return {"previous": previous, "volume": updated}

    async def _cmd_volume_up(self, args: dict[str, Any]) -> dict[str, Any]:
        step = int(
            round(require_number(args.get("step", 5), "step", minimum=1, maximum=50))
        )
        previous = await self.agent.backend.get_volume()
        if previous.get("muted"):
            await self.agent.backend.set_mute(False)
        target = int(clamp(int(previous.get("level", 0)) + step, 0, 100))
        updated = await self.agent.backend.set_volume(target)
        return {"previous": previous, "step": step, "volume": updated}

    async def _cmd_volume_down(self, args: dict[str, Any]) -> dict[str, Any]:
        step = int(
            round(require_number(args.get("step", 5), "step", minimum=1, maximum=50))
        )
        previous = await self.agent.backend.get_volume()
        target = int(clamp(int(previous.get("level", 0)) - step, 0, 100))
        updated = await self.agent.backend.set_volume(target)
        return {"previous": previous, "step": step, "volume": updated}

    async def _cmd_volume_mute(self, args: dict[str, Any]) -> dict[str, Any]:
        requested = optional_bool(args.get("muted"), "muted")
        previous = await self.agent.backend.get_volume()
        target = (not bool(previous.get("muted"))) if requested is None else requested
        updated = await self.agent.backend.set_mute(target)
        return {"previous": previous, "volume": updated}

    # -- microphone --------------------------------------------------------
    async def _cmd_mic_get(self, args: dict[str, Any]) -> dict[str, Any]:
        return {"microphone": await self.agent.backend.get_mic()}

    async def _cmd_mic_mute(self, args: dict[str, Any]) -> dict[str, Any]:
        requested = optional_bool(args.get("muted"), "muted")
        previous = await self.agent.backend.get_mic()
        target = (not bool(previous.get("muted"))) if requested is None else requested
        updated = await self.agent.backend.set_mic_mute(target)
        return {"previous": previous, "microphone": updated}

    # -- media -------------------------------------------------------------
    async def _media(self, action: str) -> dict[str, Any]:
        return {"media": await self.agent.backend.media(action)}

    async def _cmd_media_play_pause(self, args: dict[str, Any]) -> dict[str, Any]:
        return await self._media("play_pause")

    async def _cmd_media_next(self, args: dict[str, Any]) -> dict[str, Any]:
        return await self._media("next")

    async def _cmd_media_previous(self, args: dict[str, Any]) -> dict[str, Any]:
        return await self._media("previous")

    async def _cmd_media_stop(self, args: dict[str, Any]) -> dict[str, Any]:
        return await self._media("stop")

    # -- desktop -----------------------------------------------------------
    async def _cmd_system_lock(self, args: dict[str, Any]) -> dict[str, Any]:
        return {"lock": await self.agent.backend.lock_screen()}

    async def _cmd_open_url(self, args: dict[str, Any]) -> dict[str, Any]:
        url = require_str(args.get("url"), "url", min_len=1, max_len=2048)
        return {"open_url": await self.agent.backend.open_url(url)}

    # -- scripts -----------------------------------------------------------
    async def _cmd_scripts_list(self, args: dict[str, Any]) -> dict[str, Any]:
        return {
            "scripts": [
                spec.public_dict() for spec in self.agent.config.scripts.values()
            ]
        }

    async def _cmd_script_run(self, args: dict[str, Any]) -> dict[str, Any]:
        name = require_str(args.get("name"), "name", min_len=1, max_len=64)
        spec = self.agent.config.scripts.get(name)
        if spec is None:
            raise CommandError(
                "script_not_allowed",
                f"Script {name!r} is not in the allow-list",
                details={"scripts": sorted(self.agent.config.scripts)},
            )
        client_args_raw = args.get("args", [])
        if client_args_raw is None:
            client_args_raw = []
        if not isinstance(client_args_raw, list) or not all(
            isinstance(item, str) for item in client_args_raw
        ):
            raise CommandError("invalid_args", "args must be a list of strings")
        if client_args_raw and not spec.allow_args:
            raise CommandError(
                "script_args_forbidden",
                f"Script {name!r} does not accept client-supplied arguments",
            )
        if len(client_args_raw) > 20:
            raise CommandError("invalid_args", "At most 20 script arguments are allowed")
        if any(len(item) > 512 or "\x00" in item for item in client_args_raw):
            raise CommandError(
                "invalid_args", "Each script argument must be <=512 characters and NUL-free"
            )
        if not Path(spec.path).is_file():
            raise CommandError(
                "script_not_found",
                f"Allow-listed script {name!r} does not exist on disk",
                details={"path": spec.path},
            )
        if spec.interpreter:
            argv = [*spec.interpreter, spec.path, *spec.fixed_args, *client_args_raw]
        else:
            argv = [spec.path, *spec.fixed_args, *client_args_raw]
        env = os.environ.copy()
        env.update(spec.env)
        env.setdefault("BANDFORGE_BRIDGE_VERSION", __version__)
        cwd = spec.cwd or str(Path(spec.path).parent)
        LOG.info("Running allow-listed script %s", name)
        result = await run_process(
            argv,
            timeout=spec.timeout_s,
            cwd=cwd,
            env=env,
            max_output=64 * 1024,
            new_session=True,
        )
        details = {
            "exit_code": result.returncode,
            "stdout": result.stdout[-8192:],
            "stderr": result.stderr[-8192:],
            "duration_s": result.duration_s,
            "truncated": result.truncated,
        }
        if result.returncode != 0:
            raise CommandError(
                "script_failed",
                f"Script {name!r} exited with status {result.returncode}",
                details=details,
            )
        return {
            "name": name,
            "exit_code": 0,
            "stdout": result.stdout[-8192:],
            "stderr": result.stderr[-8192:],
            "duration_s": result.duration_s,
            "truncated": result.truncated,
        }

    # -- power -------------------------------------------------------------
    def _check_confirmation(self, args: dict[str, Any]) -> None:
        if not self.agent.config.allow_power_commands:
            raise CommandError(
                "power_disabled", "Power commands are disabled in the bridge config"
            )
        provided = args.get("confirm")
        if not isinstance(provided, str) or not provided:
            raise CommandError(
                "confirmation_required",
                "Supply the bridge confirmation token in args.confirm",
            )
        if not token_matches(provided, self.agent.config.confirmation_token):
            raise CommandError(
                "confirmation_invalid",
                "The confirmation token is wrong; shutdown/restart was not scheduled",
            )

    async def _cmd_system_shutdown(self, args: dict[str, Any]) -> dict[str, Any]:
        self._check_confirmation(args)
        delay = int(
            round(require_number(args.get("delay_s", 0), "delay_s", minimum=0, maximum=300))
        )
        LOG.warning("Shutdown requested via authenticated bridge command")
        result = await self.agent.backend.shutdown(delay, restart=False)
        return {"power": result}

    async def _cmd_system_restart(self, args: dict[str, Any]) -> dict[str, Any]:
        self._check_confirmation(args)
        delay = int(
            round(require_number(args.get("delay_s", 0), "delay_s", minimum=0, maximum=300))
        )
        LOG.warning("Restart requested via authenticated bridge command")
        result = await self.agent.backend.shutdown(delay, restart=True)
        return {"power": result}

    # -- optional integrations --------------------------------------------
    async def _cmd_appletv_scan(self, args: dict[str, Any]) -> dict[str, Any]:
        timeout = require_number(
            args.get("timeout_s", 5), "timeout_s", minimum=2, maximum=15
        )
        return await self.agent.apple_tv.scan(timeout)

    async def _cmd_appletv_pair_begin(self, args: dict[str, Any]) -> dict[str, Any]:
        identifier = args.get("identifier")
        if identifier is not None:
            identifier = require_str(identifier, "identifier", max_len=256)
        protocol = require_str(args.get("protocol", "Companion"), "protocol", max_len=32)
        if protocol not in {"AirPlay", "Companion", "MRP", "RAOP"}:
            raise CommandError(
                "invalid_args",
                "protocol must be AirPlay, Companion, MRP or RAOP",
            )
        return await self.agent.apple_tv.pair_begin(identifier, protocol)

    async def _cmd_appletv_pair_finish(self, args: dict[str, Any]) -> dict[str, Any]:
        session_id = require_str(
            args.get("session_id"), "session_id", min_len=5, max_len=80
        )
        pin = args.get("pin")
        if pin is not None:
            pin = require_str(pin, "pin", min_len=1, max_len=32)
        return await self.agent.apple_tv.pair_finish(session_id, pin)

    async def _cmd_appletv_pair_cancel(self, args: dict[str, Any]) -> dict[str, Any]:
        session_id = require_str(
            args.get("session_id"), "session_id", min_len=5, max_len=80
        )
        return await self.agent.apple_tv.pair_cancel(session_id)

    async def _cmd_appletv_remote(self, args: dict[str, Any]) -> dict[str, Any]:
        identifier = args.get("identifier")
        if identifier is not None:
            identifier = require_str(identifier, "identifier", max_len=256)
        command = require_str(args.get("command"), "command", min_len=1, max_len=32)
        if command not in APPLETV_REMOTE_COMMANDS:
            raise CommandError(
                "invalid_args",
                f"Unsupported Apple TV remote command {command!r}",
                details={"allowed": sorted(APPLETV_REMOTE_COMMANDS)},
            )
        remote_args = require_dict(args.get("args", {}), "args")
        if command == "set_position":
            require_number(remote_args.get("position", 0), "position", minimum=0, maximum=86400)
        if command in {"skip_forward", "skip_backward"}:
            require_number(
                remote_args.get("seconds", 10), "seconds", minimum=1, maximum=600
            )
        return await self.agent.apple_tv.remote(identifier, command, remote_args)

    async def _cmd_appletv_power(self, args: dict[str, Any]) -> dict[str, Any]:
        identifier = args.get("identifier")
        if identifier is not None:
            identifier = require_str(identifier, "identifier", max_len=256)
        action = require_str(args.get("action"), "action", min_len=1, max_len=16)
        if action not in {"turn_on", "turn_off", "status"}:
            raise CommandError(
                "invalid_args", "action must be turn_on, turn_off or status"
            )
        return await self.agent.apple_tv.power(identifier, action)

    async def _cmd_discovery_mdns(self, args: dict[str, Any]) -> dict[str, Any]:
        service_type = require_str(
            args.get("service_type", "_bandforge._tcp.local."),
            "service_type",
            max_len=128,
        )
        timeout = require_number(
            args.get("timeout_s", 3), "timeout_s", minimum=1, maximum=10
        )
        services = await browse_mdns(service_type, timeout)
        return {"service_type": service_type, "services": services, "count": len(services)}


# ---------------------------------------------------------------------------
# WebSocket client connection
# ---------------------------------------------------------------------------


class WsClient:
    def __init__(
        self,
        agent: "BandForgeAgent",
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        peer_ip: str,
    ) -> None:
        self.agent = agent
        self.reader = reader
        self.writer = writer
        self.peer_ip = peer_ip
        self.client_id = f"ws-{uuid.uuid4().hex[:12]}"
        self._write_lock = asyncio.Lock()
        self._closed = False
        self._closing = False
        self._last_pong = monotonic()
        self._heartbeat_task: Optional[asyncio.Task[Any]] = None
        self._command_tasks: set[asyncio.Task[Any]] = set()
        self._command_semaphore = asyncio.Semaphore(4)
        self._message_times: deque[float] = deque()

    async def run(self) -> None:
        try:
            hello = {
                "type": "hello",
                "protocol": PROTOCOL_VERSION,
                "version": __version__,
                "server_id": self.agent.server_id,
                "client_id": self.client_id,
                "ts": epoch_ms(),
                "iso": utc_iso(),
                "stats_interval_s": self.agent.config.stats_interval_s,
                "commands": self.agent.dispatcher.commands(),
                "capabilities": self.agent.backend.capabilities(),
                "host": host_info(),
                "authentication": "bearer",
                "confirmation_required": True,
                "max_message_bytes": MAX_WS_MESSAGE,
            }
            if not await self.send_json(hello, timeout=5.0):
                return
            self._heartbeat_task = asyncio.create_task(
                self._heartbeat_loop(), name=f"heartbeat-{self.client_id}"
            )
            while not self._closing:
                opcode, payload = await read_ws_message(
                    self.reader,
                    require_mask=True,
                    max_message=MAX_WS_MESSAGE,
                    on_ping=self._on_ping,
                    on_pong=self._on_pong,
                )
                if opcode == 0x8:
                    try:
                        code, reason = parse_close_payload(payload)
                    except WsProtocolError:
                        code, reason = 1002, "invalid close frame"
                    LOG.debug(
                        "WebSocket %s closed by client: %s %s", self.client_id, code, reason
                    )
                    await self.close(code=code if code in {1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014} else 1000, send_close=True)
                    break
                if opcode == 0x2:
                    raise WsProtocolError(1003, "Binary WebSocket frames are not supported")
                try:
                    text = payload.decode("utf-8")
                except UnicodeDecodeError as exc:
                    raise WsProtocolError(1007, "Text frame is not valid UTF-8") from exc
                self._check_rate_limit()
                await self._on_text(text)
        except WsProtocolError as exc:
            LOG.debug("WebSocket protocol error on %s: %s (%s)", self.client_id, exc.message, exc.code)
            await self.close(code=exc.code, reason=exc.message[:120])
        except WsConnectionClosed:
            LOG.debug("WebSocket %s disconnected", self.client_id)
        except asyncio.CancelledError:
            raise
        except Exception:
            LOG.exception("WebSocket client %s failed", self.client_id)
            await self.close(code=1011, reason="internal error")
        finally:
            await self.close()

    def _check_rate_limit(self) -> None:
        now = monotonic()
        self._message_times.append(now)
        while self._message_times and now - self._message_times[0] > 10.0:
            self._message_times.popleft()
        if len(self._message_times) > 60:
            raise WsProtocolError(1008, "Command rate limit exceeded")

    async def _on_ping(self, payload: bytes) -> None:
        await self.send_frame(0xA, payload, timeout=2.0)

    async def _on_pong(self, payload: bytes) -> None:
        self._last_pong = monotonic()

    async def _heartbeat_loop(self) -> None:
        try:
            while not self._closing:
                await asyncio.sleep(WS_HEARTBEAT_INTERVAL)
                if monotonic() - self._last_pong > WS_HEARTBEAT_TIMEOUT:
                    LOG.info("WebSocket %s missed heartbeats; closing", self.client_id)
                    await self.close(code=1001, reason="heartbeat timeout")
                    return
                await self.send_frame(0x9, b"bandforge", timeout=3.0)
        except asyncio.CancelledError:
            raise
        except Exception:
            LOG.debug("Heartbeat loop for %s stopped", self.client_id, exc_info=True)

    async def _on_text(self, text: str) -> None:
        try:
            message = json.loads(text)
        except json.JSONDecodeError as exc:
            await self.send_json(
                {
                    "type": "error",
                    "error": CommandError(
                        "invalid_json", f"Message is not valid JSON: {exc.msg}"
                    ).to_dict(),
                    "ts": epoch_ms(),
                }
            )
            return
        if not isinstance(message, dict):
            await self.send_json(
                {
                    "type": "error",
                    "error": CommandError(
                        "invalid_request", "Message must be a JSON object"
                    ).to_dict(),
                    "ts": epoch_ms(),
                }
            )
            return
        message_type = message.get("type", "command")
        if not isinstance(message_type, str):
            message_type = "command"
        if message_type not in {"command", "ping"}:
            await self.send_json(
                {
                    "type": "error",
                    "id": message.get("id"),
                    "error": CommandError(
                        "unsupported_type",
                        f"Unsupported message type: {message_type}",
                    ).to_dict(),
                    "ts": epoch_ms(),
                }
            )
            return
        request_id = message.get("id")
        if request_id is None:
            request_id = f"srv-{uuid.uuid4().hex[:12]}"
        elif not isinstance(request_id, str) or len(request_id) > 128:
            await self.send_json(
                {
                    "type": "error",
                    "id": None,
                    "error": CommandError(
                        "invalid_request", "id must be a string of at most 128 characters"
                    ).to_dict(),
                    "ts": epoch_ms(),
                }
            )
            return
        command = "ping" if message_type == "ping" else message.get("command")
        if not isinstance(command, str) or not command:
            await self.send_json(
                {
                    "type": "error",
                    "id": request_id,
                    "error": CommandError(
                        "invalid_request", "command must be a non-empty string"
                    ).to_dict(),
                    "ts": epoch_ms(),
                }
            )
            return
        args = message.get("args", {})
        if args is None:
            args = {}
        if not isinstance(args, dict):
            await self.send_json(
                {
                    "type": "error",
                    "id": request_id,
                    "error": CommandError(
                        "invalid_args", "args must be a JSON object"
                    ).to_dict(),
                    "ts": epoch_ms(),
                }
            )
            return
        task = asyncio.create_task(
            self._run_command(request_id, command, args),
            name=f"cmd-{self.client_id}-{request_id}",
        )
        self._command_tasks.add(task)
        task.add_done_callback(self._command_tasks.discard)

    async def _run_command(
        self, request_id: str, command: str, args: dict[str, Any]
    ) -> None:
        async with self._command_semaphore:
            if self._closing:
                return
            try:
                result = await self.agent.dispatcher.execute(
                    command,
                    args,
                    request_id=request_id,
                    source=f"ws:{self.client_id}",
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                LOG.exception("Command task failed")
                result = make_error_result(
                    CommandError(
                        "internal_error",
                        f"Internal error while executing {command}: {type(exc).__name__}",
                    ),
                    request_id=request_id,
                    command=command,
                )
            await self.send_json(result, timeout=5.0)

    async def send_json(
        self,
        payload: dict[str, Any],
        *,
        timeout: float = 3.0,
        stats: bool = False,
    ) -> bool:
        data = json_dumps(payload).encode("utf-8")
        if stats and self._write_lock.locked():
            # Never let a slow client's socket stall the 1 Hz stats broadcaster.
            return False
        return await self.send_frame(0x1, data, timeout=timeout, allow_while_busy=True)

    async def send_frame(
        self,
        opcode: int,
        payload: bytes,
        *,
        timeout: float = 3.0,
        allow_while_busy: bool = True,
    ) -> bool:
        if self._closing or self._closed:
            return False
        if not allow_while_busy and self._write_lock.locked():
            return False
        try:
            async with self._write_lock:
                if self._closed or self.writer.is_closing():
                    return False
                self.writer.write(encode_ws_frame(opcode, payload))
                await asyncio.wait_for(self.writer.drain(), timeout=timeout)
            return True
        except (asyncio.TimeoutError, ConnectionError, OSError):
            self._closed = True
            with contextlib.suppress(Exception):
                self.writer.close()
            return False

    async def _write_frame_unchecked(
        self, opcode: int, payload: bytes, timeout: float = 1.5
    ) -> None:
        try:
            await asyncio.wait_for(self._write_lock.acquire(), timeout=timeout)
        except asyncio.TimeoutError:
            return
        try:
            if self.writer.is_closing():
                return
            self.writer.write(encode_ws_frame(opcode, payload))
            await asyncio.wait_for(self.writer.drain(), timeout=timeout)
        except (asyncio.TimeoutError, ConnectionError, OSError):
            pass
        finally:
            self._write_lock.release()

    async def close(self, *, code: int = 1000, reason: str = "", send_close: bool = True) -> None:
        if self._closing:
            return
        self._closing = True
        try:
            if send_close and not self.writer.is_closing():
                payload = struct.pack("!H", int(code))
                if reason:
                    payload += reason[:120].encode("utf-8", errors="replace")
                await self._write_frame_unchecked(0x8, payload)
        finally:
            self._closed = True
            with contextlib.suppress(Exception):
                self.writer.close()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.writer.wait_closed(), timeout=2.0)
            current = asyncio.current_task()
            if self._heartbeat_task is not None and self._heartbeat_task is not current:
                self._heartbeat_task.cancel()
            pending = [task for task in self._command_tasks if task is not current]
            for task in pending:
                task.cancel()
            if pending:
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(
                        asyncio.gather(*pending, return_exceptions=True), timeout=2.0
                    )
            self.agent.unregister_client(self)
            LOG.debug("WebSocket %s closed", self.client_id)


# ---------------------------------------------------------------------------
# Bridge agent / servers
# ---------------------------------------------------------------------------


def peer_ip(writer: asyncio.StreamWriter) -> str:
    try:
        peer = writer.get_extra_info("peername")
        if isinstance(peer, tuple) and peer:
            return str(peer[0])
    except Exception:
        pass
    return "unknown"


class BandForgeAgent:
    def __init__(
        self,
        config: Config,
        *,
        enable_tray: bool = True,
    ) -> None:
        self.config = config
        self.enable_tray = bool(enable_tray and config.tray)
        self.backend = create_backend(config)
        self.stats = StatsCollector(self.backend, config.stats_interval_s)
        self.apple_tv = AppleTvIntegration(config)
        self.dispatcher = CommandDispatcher(self)
        self.auth_throttle = AuthThrottle()
        self.clients: set[WsClient] = set()
        self.server_id = "bdf-" + uuid.uuid4().hex[:12]
        self.ws_port = config.ws_port
        self.http_port = config.http_port
        self._http_server: Optional[asyncio.AbstractServer] = None
        self._ws_server: Optional[asyncio.AbstractServer] = None
        self._stats_task: Optional[asyncio.Task[Any]] = None
        self._stop_event = asyncio.Event()
        self._stopped = False
        self._start_mono = monotonic()
        self._started_at = utc_now()
        self._http_semaphore = asyncio.Semaphore(32)
        self._mdns: Optional[MdnsAdvertiser] = None
        self._tray: Optional[TrayIcon] = None
        self._mdns_status: dict[str, Any] = {
            "available": False,
            "reason": "advertising disabled",
        }
        self._tray_status: dict[str, Any] = {
            "available": False,
            "reason": "tray disabled",
        }

    def uptime_s(self) -> int:
        return max(0, int(monotonic() - self._start_mono))

    def request_stop(self, reason: str = "requested") -> None:
        if not self._stop_event.is_set():
            LOG.info("Shutdown requested (%s)", reason)
        self._stop_event.set()

    def unregister_client(self, client: WsClient) -> None:
        self.clients.discard(client)

    def build_stats_payload(
        self, snapshot: dict[str, Any], seq: Optional[int] = None
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "type": "stats",
            "ts": epoch_ms(),
            "iso": utc_iso(),
        }
        if seq is not None:
            payload["seq"] = seq
        payload.update(snapshot)
        payload["bridge"] = {
            "version": __version__,
            "protocol": PROTOCOL_VERSION,
            "server_id": self.server_id,
            "clients": len(self.clients),
            "stats_interval_s": self.config.stats_interval_s,
        }
        return payload

    def integration_status(self) -> dict[str, Any]:
        capabilities = self.backend.capabilities()
        volume_backend = str(capabilities.get("volume", {}).get("backend") or "")
        return {
            "psutil": {
                "available": psutil is not None,
                "version": getattr(psutil, "__version__", None) if psutil else None,
                "required_for": ["cpu", "ram", "battery", "uptime"],
            },
            "pycaw": {
                "supported": IS_WINDOWS,
                "installed": module_available("pycaw"),
                "active": "pycaw" in volume_backend,
                "volume_backend": volume_backend or None,
            },
            "pyatv": self.apple_tv.status(),
            "zeroconf": {
                "installed": module_available("zeroconf"),
                "advertising": self._mdns_status,
            },
            "pystray": self._tray_status,
        }

    def system_info(self) -> dict[str, Any]:
        capabilities = self.backend.capabilities()
        missing_scripts = [
            name for name, spec in self.config.scripts.items() if not Path(spec.path).is_file()
        ]
        return {
            "name": APP_NAME,
            "version": __version__,
            "protocol": PROTOCOL_VERSION,
            "server_id": self.server_id,
            "started_at": self._started_at.isoformat(timespec="seconds"),
            "uptime_s": self.uptime_s(),
            "platform": self.backend.platform_name,
            "host": host_info(),
            "ports": {
                "bind_host": self.config.host,
                "ws": self.ws_port,
                "http": self.http_port,
            },
            "websocket_path": "/ws",
            "authentication": {
                "scheme": "bearer",
                "confirmation_required": True,
                "browser_origins_enabled": self.config.allow_browser_origins,
            },
            "config": self.config.public_dict(
                ws_port=self.ws_port, http_port=self.http_port
            ),
            "capabilities": capabilities,
            "integrations": self.integration_status(),
            "clients": len(self.clients),
            "stats_interval_s": self.config.stats_interval_s,
            "scripts_missing_on_disk": missing_scripts,
            "limits": {
                "max_ws_clients": self.config.max_ws_clients,
                "max_http_body_bytes": MAX_HTTP_BODY,
                "max_ws_message_bytes": MAX_WS_MESSAGE,
            },
        }

    async def start(self) -> None:
        for warning in self.config.warnings:
            LOG.warning(warning)
        if self.config.host not in {"127.0.0.1", "::1", "localhost"}:
            LOG.warning(
                "Binding to %s exposes the bridge to the local network. Keep the bearer token "
                "secret and restrict the port with your firewall.",
                self.config.host,
            )
        try:
            await asyncio.wait_for(self.backend.probe(), timeout=10.0)
        except Exception as exc:
            LOG.warning("Platform capability probe failed: %s", exc)
        await self.stats.start()
        self.apple_tv.probe()

        try:
            self._http_server = await asyncio.start_server(
                self._handle_http,
                self.config.host,
                self.config.http_port,
                limit=65536,
            )
        except OSError as exc:
            await self.stop()
            raise CommandError(
                "startup_failed",
                f"Could not bind HTTP server to {self.config.host}:{self.config.http_port}: {exc}",
            ) from exc
        try:
            self._ws_server = await asyncio.start_server(
                self._handle_ws,
                self.config.host,
                self.config.ws_port,
                limit=65536,
            )
        except OSError as exc:
            await self.stop()
            raise CommandError(
                "startup_failed",
                f"Could not bind WebSocket server to {self.config.host}:{self.config.ws_port}: {exc}",
            ) from exc

        self.http_port = self._bound_port(self._http_server, self.config.http_port)
        self.ws_port = self._bound_port(self._ws_server, self.config.ws_port)

        if self.config.advertise_mdns:
            self._mdns = MdnsAdvertiser(self.config, self.ws_port, self.http_port)
            self._mdns_status = await self._mdns.start()
        else:
            self._mdns_status = {"available": False, "reason": "advertising disabled"}

        if self.enable_tray:
            self._tray = TrayIcon(self)
            self._tray_status = await self._tray.start()
        else:
            self._tray_status = {"available": False, "reason": "tray disabled"}

        self._stats_task = asyncio.create_task(self._stats_loop(), name="stats-broadcast")
        LOG.info(
            "%s %s ready: WebSocket ws://%s:%s/ws | HTTP http://%s:%s",
            APP_NAME,
            __version__,
            self.config.host,
            self.ws_port,
            self.config.host,
            self.http_port,
        )

    @staticmethod
    def _bound_port(server: asyncio.AbstractServer, fallback: int) -> int:
        try:
            sockets = server.sockets or []
            if sockets:
                return int(sockets[0].getsockname()[1])
        except Exception:
            pass
        return fallback

    async def serve_forever(self) -> None:
        await self._stop_event.wait()
        await self.stop()

    async def stop(self) -> None:
        if self._stopped:
            return
        self._stopped = True
        self._stop_event.set()
        if self._stats_task is not None:
            self._stats_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._stats_task
            self._stats_task = None
        for server in (self._ws_server, self._http_server):
            if server is not None:
                server.close()
        for server in (self._ws_server, self._http_server):
            if server is not None:
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(server.wait_closed(), timeout=3.0)
        self._ws_server = None
        self._http_server = None
        clients = list(self.clients)
        if clients:
            await asyncio.gather(
                *(
                    client.close(code=1001, reason="bridge shutting down")
                    for client in clients
                ),
                return_exceptions=True,
            )
        if self._mdns is not None:
            await self._mdns.close()
            self._mdns = None
        if self._tray is not None:
            await self._tray.stop()
            self._tray = None
        await self.apple_tv.close()
        await self.stats.close()
        await self.backend.close()
        LOG.info("BandForge bridge stopped")

    async def _stats_loop(self) -> None:
        seq = 0
        try:
            while not self._stop_event.is_set():
                cycle_start = monotonic()
                try:
                    snapshot = await self.stats.snapshot(force=True)
                    seq += 1
                    payload = self.build_stats_payload(snapshot, seq)
                    clients = list(self.clients)
                    if clients:
                        await asyncio.gather(
                            *(
                                client.send_json(payload, stats=True)
                                for client in clients
                            ),
                            return_exceptions=True,
                        )
                except asyncio.CancelledError:
                    raise
                except Exception:
                    LOG.exception("Stats broadcast cycle failed")
                remaining = self.config.stats_interval_s - (monotonic() - cycle_start)
                await asyncio.sleep(max(0.05, remaining))
        except asyncio.CancelledError:
            raise

    # -- HTTP --------------------------------------------------------------
    def _authenticate(
        self, headers: dict[str, str], ip: str
    ) -> tuple[str, Optional[float]]:
        blocked_for = self.auth_throttle.blocked_for(ip)
        if blocked_for is not None:
            return "blocked", blocked_for
        provided = extract_bearer(headers)
        if token_matches(provided, self.config.token):
            self.auth_throttle.record_success(ip)
            return "ok", None
        self.auth_throttle.record_failure(ip)
        return "unauthorized", None

    @staticmethod
    def _unauthorized_payload(message: str) -> dict[str, Any]:
        return {
            "ok": False,
            "error": {"code": "unauthorized", "message": message},
            "ts": epoch_ms(),
        }

    async def _handle_http(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        ip = peer_ip(writer)
        try:
            async with self._http_semaphore:
                request = await read_http_request(reader, ip)
                await self._route_http(request, writer)
        except HttpParseError as exc:
            with contextlib.suppress(Exception):
                await send_http_json(
                    writer,
                    exc.status,
                    {
                        "ok": False,
                        "error": {"code": "http_error", "message": exc.message},
                        "ts": epoch_ms(),
                    },
                )
        except asyncio.CancelledError:
            raise
        except (ConnectionError, asyncio.IncompleteReadError):
            LOG.debug("HTTP client %s disconnected", ip)
        except Exception:
            LOG.exception("HTTP handler failed")
            with contextlib.suppress(Exception):
                await send_http_json(
                    writer,
                    500,
                    {
                        "ok": False,
                        "error": {
                            "code": "internal_error",
                            "message": "Internal server error",
                        },
                        "ts": epoch_ms(),
                    },
                )
        finally:
            with contextlib.suppress(Exception):
                writer.close()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(writer.wait_closed(), timeout=2.0)

    async def _route_http(
        self, request: HttpRequest, writer: asyncio.StreamWriter
    ) -> None:
        state, retry_after = self._authenticate(request.headers, request.peer_ip)
        if state == "blocked":
            await send_http_json(
                writer,
                429,
                self._unauthorized_payload("Too many authentication failures"),
                extra_headers={"Retry-After": str(int(retry_after or 60))},
            )
            return
        if state != "ok":
            await send_http_json(
                writer,
                401,
                self._unauthorized_payload("Missing or invalid bearer token"),
                extra_headers={"WWW-Authenticate": 'Bearer realm="bandforge"'},
            )
            return

        head_only = request.method == "HEAD"
        method = "GET" if head_only else request.method
        if method not in {"GET", "POST"}:
            await send_http_json(
                writer,
                405,
                {
                    "ok": False,
                    "error": {"code": "method_not_allowed", "message": "Method not allowed"},
                    "ts": epoch_ms(),
                },
                extra_headers={"Allow": "GET, HEAD, POST"},
                head_only=head_only,
            )
            return

        if request.path == "/command":
            if method != "POST":
                await send_http_json(
                    writer,
                    405,
                    {
                        "ok": False,
                        "error": {
                            "code": "method_not_allowed",
                            "message": "Use POST for /command",
                        },
                        "ts": epoch_ms(),
                    },
                    extra_headers={"Allow": "POST"},
                    head_only=head_only,
                )
                return
            await self._http_command(request, writer, head_only)
            return

        if method != "GET":
            await send_http_json(
                writer,
                405,
                {
                    "ok": False,
                    "error": {"code": "method_not_allowed", "message": "Use GET"},
                    "ts": epoch_ms(),
                },
                extra_headers={"Allow": "GET, HEAD"},
                head_only=head_only,
            )
            return

        if request.path == "/health":
            await send_http_json(
                writer, 200, self._health_payload(), head_only=head_only
            )
            return
        if request.path == "/status":
            snapshot = await self.stats.snapshot()
            await send_http_json(
                writer,
                200,
                {
                    "ok": True,
                    "ts": epoch_ms(),
                    "data": {
                        "system": self.system_info(),
                        "stats": self.build_stats_payload(snapshot),
                    },
                },
                head_only=head_only,
            )
            return
        if request.path == "/capabilities":
            await send_http_json(
                writer,
                200,
                {
                    "ok": True,
                    "ts": epoch_ms(),
                    "data": {
                        "capabilities": self.backend.capabilities(),
                        "integrations": self.integration_status(),
                    },
                },
                head_only=head_only,
            )
            return
        if request.path == "/":
            await send_http_json(
                writer,
                200,
                {
                    "ok": True,
                    "name": APP_NAME,
                    "version": __version__,
                    "protocol": PROTOCOL_VERSION,
                    "auth": "Authorization: Bearer <token>",
                    "endpoints": {
                        "GET /health": "liveness, uptime and client count",
                        "GET /status": "system info plus one live stats snapshot",
                        "GET /capabilities": "platform capabilities and integrations",
                        "POST /command": "same command envelope as WebSocket",
                        "WS /ws": "persistent command channel and 1 Hz stats broadcast",
                    },
                    "ts": epoch_ms(),
                },
                head_only=head_only,
            )
            return

        await send_http_json(
            writer,
            404,
            {
                "ok": False,
                "error": {"code": "not_found", "message": "No such endpoint"},
                "ts": epoch_ms(),
            },
            head_only=head_only,
        )

    async def _http_command(
        self, request: HttpRequest, writer: asyncio.StreamWriter, head_only: bool
    ) -> None:
        if not request.body:
            await send_http_json(
                writer,
                400,
                {
                    "ok": False,
                    "error": {"code": "invalid_request", "message": "Request body is empty"},
                    "ts": epoch_ms(),
                },
                head_only=head_only,
            )
            return
        try:
            payload = json.loads(request.body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            await send_http_json(
                writer,
                400,
                {
                    "ok": False,
                    "error": {
                        "code": "invalid_json",
                        "message": f"Body is not valid JSON: {exc}",
                    },
                    "ts": epoch_ms(),
                },
                head_only=head_only,
            )
            return
        if not isinstance(payload, dict):
            await send_http_json(
                writer,
                400,
                {
                    "ok": False,
                    "error": {
                        "code": "invalid_request",
                        "message": "Body must be a JSON object",
                    },
                    "ts": epoch_ms(),
                },
                head_only=head_only,
            )
            return
        command = payload.get("command")
        if not isinstance(command, str) or not command:
            await send_http_json(
                writer,
                400,
                {
                    "ok": False,
                    "error": {
                        "code": "invalid_request",
                        "message": "command must be a non-empty string",
                    },
                    "ts": epoch_ms(),
                },
                head_only=head_only,
            )
            return
        request_id = payload.get("id")
        if request_id is not None and (
            not isinstance(request_id, str) or len(request_id) > 128
        ):
            await send_http_json(
                writer,
                400,
                {
                    "ok": False,
                    "error": {
                        "code": "invalid_request",
                        "message": "id must be a string of at most 128 characters",
                    },
                    "ts": epoch_ms(),
                },
                head_only=head_only,
            )
            return
        args = payload.get("args", {})
        if args is None:
            args = {}
        if not isinstance(args, dict):
            await send_http_json(
                writer,
                400,
                {
                    "ok": False,
                    "error": {"code": "invalid_args", "message": "args must be an object"},
                    "ts": epoch_ms(),
                },
                head_only=head_only,
            )
            return
        result = await self.dispatcher.execute(
            command,
            args,
            request_id=request_id,
            source=f"http:{request.peer_ip}",
        )
        await send_http_json(writer, 200, result, head_only=head_only)

    def _health_payload(self) -> dict[str, Any]:
        return {
            "ok": True,
            "status": "ok",
            "name": APP_NAME,
            "version": __version__,
            "protocol": PROTOCOL_VERSION,
            "server_id": self.server_id,
            "started_at": self._started_at.isoformat(timespec="seconds"),
            "uptime_s": self.uptime_s(),
            "ws_clients": len(self.clients),
            "stats_age_s": self.stats.cache_age(),
            "checks": {
                "http_server": self._http_server is not None and self._http_server.is_serving(),
                "ws_server": self._ws_server is not None and self._ws_server.is_serving(),
            },
            "auth": "bearer",
            "ts": epoch_ms(),
        }


    # -- WebSocket ---------------------------------------------------------
    async def _handle_ws(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        ip = peer_ip(writer)
        client: Optional[WsClient] = None
        try:
            request = await read_http_request(reader, ip)
            if request.method != "GET":
                await send_http_json(
                    writer,
                    405,
                    {
                        "ok": False,
                        "error": {"code": "method_not_allowed", "message": "Use GET for /ws"},
                        "ts": epoch_ms(),
                    },
                    extra_headers={"Allow": "GET"},
                )
                return
            if request.path != "/ws":
                await send_http_json(
                    writer,
                    404,
                    {
                        "ok": False,
                        "error": {"code": "not_found", "message": "WebSocket path is /ws"},
                        "ts": epoch_ms(),
                    },
                )
                return
            if "?" in request.target:
                await send_http_json(
                    writer,
                    400,
                    {
                        "ok": False,
                        "error": {
                            "code": "token_in_url",
                            "message": "Send the bearer token in the Authorization header, never in a URL",
                        },
                        "ts": epoch_ms(),
                    },
                )
                return

            state, retry_after = self._authenticate(request.headers, ip)
            if state == "blocked":
                await send_http_json(
                    writer,
                    429,
                    self._unauthorized_payload("Too many authentication failures"),
                    extra_headers={"Retry-After": str(int(retry_after or 60))},
                )
                return
            if state != "ok":
                await send_http_json(
                    writer,
                    401,
                    self._unauthorized_payload("Missing or invalid bearer token"),
                    extra_headers={"WWW-Authenticate": 'Bearer realm="bandforge"'},
                )
                return

            origin = request.headers.get("origin")
            if not origin_is_allowed(origin, self.config):
                await send_http_json(
                    writer,
                    403,
                    {
                        "ok": False,
                        "error": {
                            "code": "origin_rejected",
                            "message": "Browser origin is not allowed by the bridge config",
                        },
                        "ts": epoch_ms(),
                    },
                )
                return

            version = request.headers.get("sec-websocket-version", "")
            if version != "13":
                await send_http_json(
                    writer,
                    400,
                    {
                        "ok": False,
                        "error": {
                            "code": "websocket_version",
                            "message": "Sec-WebSocket-Version must be 13",
                        },
                        "ts": epoch_ms(),
                    },
                    extra_headers={"Sec-WebSocket-Version": "13"},
                )
                return
            upgrade = request.headers.get("upgrade", "").strip().lower()
            if "websocket" not in upgrade:
                await send_http_json(
                    writer,
                    400,
                    {
                        "ok": False,
                        "error": {
                            "code": "websocket_upgrade",
                            "message": "Upgrade: websocket is required",
                        },
                        "ts": epoch_ms(),
                    },
                )
                return
            connection_tokens = [
                token.strip().lower()
                for token in request.headers.get("connection", "").split(",")
            ]
            if "upgrade" not in connection_tokens:
                await send_http_json(
                    writer,
                    400,
                    {
                        "ok": False,
                        "error": {
                            "code": "websocket_connection",
                            "message": "Connection: Upgrade is required",
                        },
                        "ts": epoch_ms(),
                    },
                )
                return
            key = request.headers.get("sec-websocket-key", "").strip()
            try:
                raw_key = base64.b64decode(key, validate=True)
            except Exception:
                raw_key = b""
            if len(raw_key) != 16:
                await send_http_json(
                    writer,
                    400,
                    {
                        "ok": False,
                        "error": {
                            "code": "websocket_key",
                            "message": "A valid 16-byte Sec-WebSocket-Key is required",
                        },
                        "ts": epoch_ms(),
                    },
                )
                return
            if len(self.clients) >= self.config.max_ws_clients:
                await send_http_json(
                    writer,
                    503,
                    {
                        "ok": False,
                        "error": {
                            "code": "too_many_clients",
                            "message": "The bridge reached max_ws_clients",
                        },
                        "ts": epoch_ms(),
                    },
                )
                return

            offered_protocols = [
                item.strip()
                for item in request.headers.get("sec-websocket-protocol", "").split(",")
                if item.strip()
            ]
            selected_protocol = (
                PROTOCOL_VERSION if PROTOCOL_VERSION in offered_protocols else None
            )
            response_lines = [
                "HTTP/1.1 101 Switching Protocols",
                "Upgrade: websocket",
                "Connection: Upgrade",
                f"Sec-WebSocket-Accept: {ws_accept_key(key)}",
                f"Server: BandForgeBridge/{__version__}",
            ]
            if selected_protocol:
                response_lines.append(f"Sec-WebSocket-Protocol: {selected_protocol}")
            response_lines.append("")
            response_lines.append("")
            writer.write("\r\n".join(response_lines).encode("ascii"))
            await asyncio.wait_for(writer.drain(), timeout=5.0)

            client = WsClient(self, reader, writer, ip)
            self.clients.add(client)
            LOG.info("WebSocket client %s connected from %s", client.client_id, ip)
            await client.run()
        except HttpParseError as exc:
            with contextlib.suppress(Exception):
                await send_http_json(
                    writer,
                    exc.status,
                    {
                        "ok": False,
                        "error": {"code": "http_error", "message": exc.message},
                        "ts": epoch_ms(),
                    },
                )
        except asyncio.CancelledError:
            raise
        except (ConnectionError, asyncio.IncompleteReadError):
            LOG.debug("WebSocket handshake from %s disconnected", ip)
        except Exception:
            LOG.exception("WebSocket handler failed")
        finally:
            if client is not None:
                self.clients.discard(client)
            with contextlib.suppress(Exception):
                writer.close()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(writer.wait_closed(), timeout=2.0)


# ---------------------------------------------------------------------------
# Self-test
# ---------------------------------------------------------------------------


@dataclasses.dataclass
class CheckResult:
    name: str
    ok: bool
    detail: str
    required: bool = True


async def _http_exchange(
    host: str,
    port: int,
    *,
    path: str,
    token: Optional[str] = None,
    method: str = "GET",
    body: Optional[dict[str, Any]] = None,
) -> tuple[int, dict[str, str], bytes]:
    reader, writer = await asyncio.wait_for(
        asyncio.open_connection(host, port, limit=65536), timeout=5.0
    )
    try:
        payload = b""
        headers = [
            f"{method} {path} HTTP/1.1",
            f"Host: {host}:{port}",
            "Connection: close",
        ]
        if token:
            headers.append(f"Authorization: Bearer {token}")
        if body is not None:
            payload = json_dumps(body).encode("utf-8")
            headers.append("Content-Type: application/json")
            headers.append(f"Content-Length: {len(payload)}")
        request = ("\r\n".join(headers) + "\r\n\r\n").encode("utf-8") + payload
        writer.write(request)
        await writer.drain()
        raw = await asyncio.wait_for(reader.read(), timeout=10.0)
    finally:
        writer.close()
        with contextlib.suppress(Exception):
            await writer.wait_closed()
    head, _, response_body = raw.partition(b"\r\n\r\n")
    lines = head.decode("iso-8859-1").split("\r\n")
    if not lines or len(lines[0].split()) < 2:
        raise RuntimeError("Malformed HTTP response from selftest server")
    status = int(lines[0].split()[1])
    response_headers: dict[str, str] = {}
    for line in lines[1:]:
        if ":" in line:
            name, _, value = line.partition(":")
            response_headers[name.strip().lower()] = value.strip()
    return status, response_headers, response_body


async def _selftest_ws(
    host: str, port: int, token: str
) -> tuple[bool, str, bool]:
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    reader, writer = await asyncio.wait_for(
        asyncio.open_connection(host, port, limit=65536), timeout=5.0
    )
    stats_observed = False
    try:
        request = (
            "GET /ws HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            f"Authorization: Bearer {token}\r\n"
            f"Sec-WebSocket-Protocol: {PROTOCOL_VERSION}\r\n"
            "\r\n"
        )
        writer.write(request.encode("ascii"))
        await writer.drain()
        head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=5.0)
        head_text = head.decode("iso-8859-1")
        if not head_text.startswith("HTTP/1.1 101"):
            first_line = head_text.split("\r\n", 1)[0]
            return False, f"WebSocket upgrade failed: {first_line}", False
        response_headers: dict[str, str] = {}
        for line in head_text.split("\r\n")[1:]:
            if ":" in line:
                name, _, value = line.partition(":")
                response_headers[name.strip().lower()] = value.strip()
        if response_headers.get("sec-websocket-accept") != ws_accept_key(key):
            return False, "WebSocket accept hash mismatch", False

        async def on_ping(payload: bytes) -> None:
            writer.write(encode_ws_frame(0xA, payload, mask=True))
            await writer.drain()

        opcode, payload = await asyncio.wait_for(
            read_ws_message(reader, require_mask=False, on_ping=on_ping), timeout=5.0
        )
        if opcode != 0x1:
            return False, f"Expected a text hello frame, got opcode {opcode}", False
        hello = json.loads(payload.decode("utf-8"))
        if hello.get("type") != "hello":
            return False, "First WebSocket frame was not a hello", False
        if hello.get("protocol") != PROTOCOL_VERSION:
            return False, f"Unexpected protocol in hello: {hello.get('protocol')!r}", False
        if "ping" not in (hello.get("commands") or []):
            return False, "hello did not advertise the ping command", False

        command = {
            "type": "command",
            "id": "selftest-ping",
            "command": "ping",
            "args": {"nonce": "selftest"},
        }
        writer.write(encode_ws_frame(0x1, json_dumps(command).encode("utf-8"), mask=True))
        await writer.drain()

        result_seen = False
        deadline = monotonic() + 6.0
        while monotonic() < deadline:
            remaining = max(0.05, deadline - monotonic())
            try:
                opcode, payload = await asyncio.wait_for(
                    read_ws_message(reader, require_mask=False, on_ping=on_ping),
                    timeout=remaining,
                )
            except asyncio.TimeoutError:
                break
            if opcode == 0x8:
                return False, "Server closed the WebSocket before replying", stats_observed
            if opcode != 0x1:
                continue
            message = json.loads(payload.decode("utf-8"))
            if message.get("type") == "stats":
                stats_observed = True
                continue
            if message.get("type") == "result" and message.get("id") == "selftest-ping":
                if not message.get("ok"):
                    return False, f"Ping command failed: {message.get('error')}", stats_observed
                result = message.get("result") or {}
                if result.get("pong") is not True or result.get("nonce") != "selftest":
                    return False, "Ping result did not echo the nonce", stats_observed
                result_seen = True
                break

        if not result_seen:
            return False, "No ping result arrived within 6 seconds", stats_observed

        if not stats_observed:
            stats_deadline = monotonic() + 4.0
            while monotonic() < stats_deadline:
                remaining = max(0.05, stats_deadline - monotonic())
                try:
                    opcode, payload = await asyncio.wait_for(
                        read_ws_message(reader, require_mask=False, on_ping=on_ping),
                        timeout=remaining,
                    )
                except asyncio.TimeoutError:
                    break
                if opcode == 0x8:
                    break
                if opcode == 0x1:
                    message = json.loads(payload.decode("utf-8"))
                    if message.get("type") == "stats":
                        stats_observed = True
                        break

        return (
            True,
            "hello + ping round-trip succeeded"
            + ("; stats broadcast observed" if stats_observed else "; no stats frame observed"),
            stats_observed,
        )
    finally:
        with contextlib.suppress(Exception):
            writer.write(encode_ws_frame(0x8, struct.pack("!H", 1000), mask=True))
            await writer.drain()
        writer.close()
        with contextlib.suppress(Exception):
            await writer.wait_closed()


async def _selftest_volume(agent: BandForgeAgent) -> CheckResult:
    name = "volume.read_write"
    before: Optional[dict[str, Any]] = None
    target: Optional[int] = None
    after: Optional[dict[str, Any]] = None
    restore_error: Optional[str] = None
    try:
        before = await agent.backend.get_volume()
        level = int(before.get("level", 0))
        target = level + 2 if level <= 95 else level - 2
        target = int(clamp(target, 0, 100))
        await agent.backend.set_volume(target)
        after = await agent.backend.get_volume()
        if abs(int(after.get("level", -1)) - target) > 2:
            return CheckResult(
                name,
                False,
                f"read {level}%, wrote {target}%, read back {after.get('level')}%",
            )
        return CheckResult(
            name,
            True,
            f"read {level}% -> wrote {target}% -> read {after.get('level')}%"
            f" (backend {after.get('source') or before.get('source')})",
        )
    except Exception as exc:
        return CheckResult(
            name,
            False,
            f"volume read/write failed: {type(exc).__name__}: {exc}",
        )
    finally:
        if before is not None:
            try:
                await agent.backend.set_volume(int(before.get("level", 0)))
                await agent.backend.set_mute(bool(before.get("muted", False)))
            except Exception as exc:
                restore_error = f"{type(exc).__name__}: {exc}"
                LOG.error("Could not restore volume after selftest: %s", restore_error)
        if restore_error and before is not None:
            LOG.error(
                "Selftest left volume at a different value; original was %s%% muted=%s",
                before.get("level"),
                before.get("muted"),
            )


async def _selftest_stats(agent: BandForgeAgent) -> CheckResult:
    try:
        snapshot = await agent.stats.snapshot(force=True)
        cpu = snapshot.get("cpu") or {}
        ram = snapshot.get("ram") or {}
        gpu = snapshot.get("gpu") or {}
        battery = snapshot.get("battery") or {}
        if not cpu.get("available") or cpu.get("percent") is None:
            return CheckResult(
                "stats.collect", False, f"CPU stats unavailable: {cpu.get('reason')}"
            )
        if not ram.get("available") or not ram.get("total_bytes"):
            return CheckResult(
                "stats.collect", False, f"RAM stats unavailable: {ram.get('reason')}"
            )
        percent = float(cpu["percent"])
        if not 0.0 <= percent <= 100.0:
            return CheckResult("stats.collect", False, f"CPU percent out of range: {percent}")
        gpu_state = (
            f"GPU {gpu.get('name')}" if gpu.get("available") else f"GPU unavailable ({gpu.get('reason')})"
        )
        battery_state = (
            f"battery {battery.get('percent')}%"
            if battery.get("available")
            else f"battery unavailable ({battery.get('reason')})"
        )
        return CheckResult(
            "stats.collect",
            True,
            f"CPU {percent:.1f}%, RAM {int(ram['total_bytes']) / (1024**3):.1f} GiB "
            f"({ram.get('percent')}%), {gpu_state}, {battery_state}, "
            f"uptime {snapshot.get('uptime_s')}s",
        )
    except Exception as exc:
        return CheckResult(
            "stats.collect", False, f"stats collection failed: {type(exc).__name__}: {exc}"
        )


async def run_selftest() -> int:
    setup_logging("WARNING")
    token = secrets.token_urlsafe(48)
    confirmation = secrets.token_urlsafe(48)
    state_dir = Path(
        os.environ.get("TEMP") or os.environ.get("TMP") or str(Path.home())
    ) / f"bandforge-selftest-{uuid.uuid4().hex[:10]}"
    config = Config(
        host="127.0.0.1",
        ws_port=0,
        http_port=0,
        token=token,
        confirmation_token=confirmation,
        stats_interval_s=0.5,
        max_ws_clients=4,
        log_level="WARNING",
        tray=False,
        advertise_mdns=False,
        mdns_service_name="BandForge selftest",
        allowed_origins=[],
        allow_browser_origins=False,
        allow_power_commands=False,
        url_allow_hosts=[],
        scripts={},
        state_dir=state_dir,
        apple_tv_enabled=False,
        apple_tv_default_identifier=None,
        source_path=None,
        warnings=[],
    )
    print(f"BandForge PC Bridge {__version__} self-test")
    print(f"Python {platform.python_version()} on {platform.platform()}")
    agent = BandForgeAgent(config, enable_tray=False)
    checks: list[CheckResult] = []
    optional: list[str] = []
    exit_code = 1
    try:
        try:
            await agent.start()
        except Exception as exc:
            print(f"[FAIL] startup: {type(exc).__name__}: {exc}")
            return 1

        checks.append(await _selftest_volume(agent))
        checks.append(await _selftest_stats(agent))

        try:
            status, headers, body = await _http_exchange(
                "127.0.0.1", agent.http_port, path="/health", token=token
            )
            health = json.loads(body.decode("utf-8")) if body else {}
            if status != 200 or not health.get("ok"):
                checks.append(
                    CheckResult(
                        "http.health",
                        False,
                        f"GET /health returned HTTP {status}: {body[:200]!r}",
                    )
                )
            else:
                checks.append(
                    CheckResult(
                        "http.health",
                        True,
                        f"HTTP 200, status={health.get('status')}, "
                        f"clients={health.get('ws_clients')}, "
                        f"uptime={health.get('uptime_s')}s",
                    )
                )
        except Exception as exc:
            checks.append(
                CheckResult(
                    "http.health",
                    False,
                    f"HTTP health request failed: {type(exc).__name__}: {exc}",
                )
            )

        try:
            status, headers, body = await _http_exchange(
                "127.0.0.1", agent.http_port, path="/health", token=None
            )
            if status == 401:
                checks.append(
                    CheckResult("http.auth", True, "missing token correctly returned HTTP 401")
                )
            else:
                checks.append(
                    CheckResult(
                        "http.auth",
                        False,
                        f"missing token returned HTTP {status} instead of 401",
                    )
                )
        except Exception as exc:
            checks.append(
                CheckResult(
                    "http.auth",
                    False,
                    f"HTTP auth check failed: {type(exc).__name__}: {exc}",
                )
            )

        try:
            ws_ok, ws_detail, stats_seen = await _selftest_ws(
                "127.0.0.1", agent.ws_port, token
            )
            checks.append(CheckResult("websocket.roundtrip", ws_ok, ws_detail))
            checks.append(
                CheckResult(
                    "websocket.stats_broadcast",
                    stats_seen,
                    "received a 1 Hz stats frame"
                    if stats_seen
                    else "no stats frame arrived within 4 seconds",
                )
            )
        except Exception as exc:
            checks.append(
                CheckResult(
                    "websocket.roundtrip",
                    False,
                    f"WebSocket round-trip failed: {type(exc).__name__}: {exc}",
                )
            )
            checks.append(
                CheckResult(
                    "websocket.stats_broadcast",
                    False,
                    "WebSocket stats broadcast could not be observed",
                )
            )

        snapshot = await agent.stats.snapshot()
        gpu = snapshot.get("gpu") or {}
        battery = snapshot.get("battery") or {}
        if gpu.get("available"):
            optional.append(
                f"GPU: {gpu.get('name')} via {gpu.get('source')}"
                + (
                    f", util {gpu.get('utilization_percent')}%"
                    if gpu.get("utilization_percent") is not None
                    else " (utilization not exposed by this source)"
                )
            )
        else:
            optional.append(f"GPU unavailable (expected on many machines): {gpu.get('reason')}")
        optional.append(
            f"Battery: {battery.get('percent')}%"
            if battery.get("available")
            else f"Battery unavailable (normal on desktops): {battery.get('reason')}"
        )
        try:
            mic = await agent.backend.get_mic()
            optional.append(
                f"Microphone: {'muted' if mic.get('muted') else 'live'} "
                f"via {mic.get('source')} (not modified by selftest)"
            )
        except Exception as exc:
            optional.append(f"Microphone unavailable: {exc}")
        optional.append(
            f"Optional integrations: pycaw={agent.integration_status()['pycaw']['available'] if False else agent.integration_status()['pycaw']['installed']}, "
            f"pyatv={agent.apple_tv.available}, zeroconf={module_available('zeroconf')}, "
            f"pystray={module_available('pystray')}"
        )
    finally:
        with contextlib.suppress(Exception):
            await agent.stop()
        shutil.rmtree(state_dir, ignore_errors=True)

    failed = 0
    for check in checks:
        status_text = "PASS" if check.ok else "FAIL"
        print(f"[{status_text}] {check.name}: {check.detail}")
        if check.required and not check.ok:
            failed += 1
    if optional:
        print("Optional diagnostics:")
        for line in optional:
            print(f"  - {line}")
    if failed:
        print(f"Self-test FAILED ({failed} required check(s) failed)")
        exit_code = 1
    else:
        print(f"Self-test passed ({len(checks)} required checks)")
        exit_code = 0
    return exit_code


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def build_argument_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="bandforge_pc_agent.py",
        description="BandForge v1.0 authenticated WebSocket/HTTP bridge for a PC or laptop.",
    )
    parser.add_argument(
        "--config",
        metavar="PATH",
        help="JSON config file (see config.example.json)",
    )
    parser.add_argument(
        "--token",
        metavar="TOKEN",
        help="bearer token override (at least 16 characters; prefer 32+)",
    )
    parser.add_argument(
        "--host",
        metavar="HOST",
        help=f"bind address override (default {DEFAULT_HOST}); use 127.0.0.1 to stay local",
    )
    parser.add_argument(
        "--port",
        type=int,
        metavar="PORT",
        help=f"WebSocket port override (default {DEFAULT_WS_PORT})",
    )
    parser.add_argument(
        "--http-port",
        type=int,
        metavar="PORT",
        help=f"HTTP port override (default {DEFAULT_HTTP_PORT})",
    )
    parser.add_argument(
        "--no-tray",
        action="store_true",
        help="disable the pystray system-tray icon even if config enables it",
    )
    parser.add_argument(
        "--selftest",
        action="store_true",
        help="exercise volume, stats, HTTP health/auth and a WebSocket round-trip, then exit",
    )
    parser.add_argument(
        "--log-level",
        choices=["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"],
        help="logging level override",
    )
    parser.add_argument(
        "--version",
        action="version",
        version=f"BandForge PC Bridge {__version__}",
    )
    return parser


def _verify_port(parser: argparse.ArgumentParser, value: Optional[int], name: str) -> None:
    if value is not None and not 0 <= value <= 65535:
        parser.error(f"{name} must be between 0 and 65535")


def _install_signal_handlers(loop: asyncio.AbstractEventLoop, agent: BandForgeAgent) -> None:
    state = {"count": 0}

    def handler(signum: int, frame: Any) -> None:
        state["count"] += 1
        if state["count"] > 1:
            LOG.warning("Second signal received; forcing exit")
            os._exit(130)
        try:
            loop.call_soon_threadsafe(agent.request_stop, f"signal {signum}")
        except Exception:
            os._exit(130)

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, handler)
        except (ValueError, OSError):
            LOG.debug("Could not install handler for signal %s", sig)


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_argument_parser()
    args = parser.parse_args(argv)
    _verify_port(parser, args.port, "--port")
    _verify_port(parser, args.http_port, "--http-port")

    if args.selftest:
        try:
            return asyncio.run(run_selftest())
        except KeyboardInterrupt:
            print("Self-test interrupted", file=sys.stderr)
            return 130

    try:
        config = load_config(args.config, token_override=args.token)
    except ConfigError as exc:
        print(f"Configuration error: {exc}", file=sys.stderr)
        return 2

    if args.host is not None:
        host = args.host.strip()
        if not host:
            print("Configuration error: --host must not be empty", file=sys.stderr)
            return 2
        config.host = host
    if args.port is not None:
        config.ws_port = args.port
    if args.http_port is not None:
        config.http_port = args.http_port
    if config.ws_port != 0 and config.ws_port == config.http_port:
        print(
            "Configuration error: WebSocket and HTTP ports must be different",
            file=sys.stderr,
        )
        return 2
    if args.log_level:
        config.log_level = args.log_level

    setup_logging(config.log_level)
    if args.token is None and config.token_generated:
        LOG.warning(
            "No stable API token is configured. The generated token above is valid only for this run."
        )

    agent = BandForgeAgent(config, enable_tray=not args.no_tray)

    async def runner() -> None:
        await agent.start()
        loop = asyncio.get_running_loop()
        _install_signal_handlers(loop, agent)
        await agent.serve_forever()

    try:
        asyncio.run(runner())
    except KeyboardInterrupt:
        LOG.info("Interrupted")
        return 130
    except CommandError as exc:
        LOG.error("%s", exc.message)
        return 1
    except Exception:
        LOG.exception("Fatal bridge error")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

