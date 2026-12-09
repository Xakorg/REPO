# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec for the BandForge PC bridge.

Produces a single-file console executable:

    dist/BandForgePC.exe

Build with:

    py -m PyInstaller --noconfirm --clean bandforge_pc_agent.spec

(or use build_exe.ps1 / build_exe.bat, which verify Python and PyInstaller
first and fail loudly instead of pretending a build happened.)

Notes
-----
* Onefile semantics: the EXE receives ``a.binaries``/``a.datas`` directly and
  there is no COLLECT step, so everything is packed into one file.
* Optional integrations are discovered at *build* time on the build machine.
  ``psutil``, ``pycaw``, ``comtypes``, ``zeroconf``, ``pystray``, ``PIL`` and
  ``pyatv`` are collected only when installed; missing packages are skipped
  with a printed notice and never fail the build. The resulting EXE behaves
  like the script: missing integrations are detected at runtime and reported
  honestly (``{"ok": false, "error": ...}`` / ``{"available": false}``).
* ``config.example.json`` and ``README.md`` are intentionally NOT bundled:
  the runtime never reads them. Configuration is supplied by the user via
  ``--config`` (or ``--token``/``--host``/``--port`` flags) on first run.
"""

from __future__ import annotations

import importlib.util
import os

from PyInstaller.utils.hooks import (
    collect_data_files,
    collect_dynamic_libs,
    collect_submodules,
)

# SPECPATH is injected by PyInstaller and points at the folder holding this
# spec file. Fall back to the current working directory for manual exec().
spec_dir = os.path.abspath(globals().get("SPECPATH") or os.getcwd())
entry_script = os.path.join(spec_dir, "bandforge_pc_agent.py")

if not os.path.isfile(entry_script):
    raise SystemExit(
        "[bandforge.spec] entry script not found: %s" % entry_script
    )

OPTIONAL_PACKAGES = (
    "psutil",
    "pycaw",
    "comtypes",
    "zeroconf",
    "pystray",
    "PIL",
    "pyatv",
)


def package_available(name: str) -> bool:
    """True when the package can be imported/found on the build machine."""
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


hiddenimports = []
datas = []
binaries = []

for package in OPTIONAL_PACKAGES:
    if not package_available(package):
        print("[bandforge.spec] optional package not installed, skipping: %s" % package)
        continue

    print("[bandforge.spec] bundling optional package: %s" % package)

    try:
        hiddenimports.extend(collect_submodules(package))
    except Exception as exc:  # never let one package break the build
        print("[bandforge.spec] WARNING: collect_submodules(%s) failed: %s" % (package, exc))
        hiddenimports.append(package)

    try:
        datas.extend(collect_data_files(package))
    except Exception as exc:
        print("[bandforge.spec] WARNING: collect_data_files(%s) failed: %s" % (package, exc))

    try:
        binaries.extend(collect_dynamic_libs(package))
    except Exception as exc:
        print("[bandforge.spec] WARNING: collect_dynamic_libs(%s) failed: %s" % (package, exc))

# comtypes generates modules at runtime; PyInstaller's community hook covers
# most of it, but make the package name explicit so the hook is triggered.
if package_available("comtypes"):
    hiddenimports.append("comtypes.gen")

# pystray chooses its backend at import time; on Windows that is _win32.
if package_available("pystray"):
    hiddenimports.append("pystray._win32")

hiddenimports = sorted(set(hiddenimports))

a = Analysis(
    [entry_script],
    pathex=[spec_dir],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)

pyz = PYZ(a.pure)

# Single-file layout: binaries + data go straight into the EXE.
# (PyInstaller 5.x keeps a separate `zipfiles` TOC; 6.x folds it away.)
_exe_tocs = [pyz, a.scripts, a.binaries]
_zipfiles = getattr(a, "zipfiles", None)
if _zipfiles:
    _exe_tocs.append(_zipfiles)
_exe_tocs.append(a.datas)

exe = EXE(
    *_exe_tocs,
    name="BandForgePC",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=None,
)
