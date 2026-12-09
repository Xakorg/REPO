@echo off
REM ===========================================================================
REM BandForge PC Bridge - cmd.exe entry point for the Windows EXE build.
REM Delegates to build_exe.ps1, forwards all arguments (e.g. -InstallDeps),
REM and propagates the exit code. Fails loudly if PowerShell is unavailable.
REM ===========================================================================
setlocal EnableExtensions
cd /d "%~dp0"

set "PS_EXE="
where pwsh.exe >nul 2>nul
if not errorlevel 1 set "PS_EXE=pwsh.exe"
if not defined PS_EXE (
    where powershell.exe >nul 2>nul
    if not errorlevel 1 set "PS_EXE=powershell.exe"
)

if not defined PS_EXE (
    echo.
    echo BUILD FAILED: PowerShell was not found on PATH. 1>&2
    echo build_exe.ps1 requires Windows PowerShell 5.1 or PowerShell 7+. 1>&2
    echo Install PowerShell, or run build_exe.ps1 directly from a PowerShell prompt. 1>&2
    echo.
    exit /b 1
)

"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0build_exe.ps1" %*
set "BUILD_RC=%ERRORLEVEL%"

if not "%BUILD_RC%"=="0" (
    echo.
    echo BUILD FAILED with exit code %BUILD_RC%. 1>&2
    exit /b %BUILD_RC%
)

exit /b 0
