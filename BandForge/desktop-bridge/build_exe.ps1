<#
.SYNOPSIS
    Build dist\BandForgePC.exe (single-file, console) from bandforge_pc_agent.py.

.DESCRIPTION
    Verifies the Python interpreter and PyInstaller, compile-checks the bridge,
    runs bandforge_pc_agent.spec through PyInstaller, then proves the artifact
    exists and answers `--version`. Any failure stops the script with a non-zero
    exit code and a clear message; nothing is reported as success unless
    dist\BandForgePC.exe was actually produced.

    PyInstaller is NOT installed automatically unless you pass -InstallDeps.
    That keeps the default run offline and side-effect free.

.PARAMETER InstallDeps
    Install/upgrade PyInstaller for the selected interpreter before building
    (runs: <python> -m pip install --upgrade "pyinstaller>=6.0"). Requires
    network access.

.PARAMETER PythonExecutable
    Python launcher/executable to use (default: `py`, then `python`).

.EXAMPLE
    .\build_exe.ps1

.EXAMPLE
    .\build_exe.ps1 -InstallDeps

.EXAMPLE
    .\build_exe.ps1 -PythonExecutable "C:\Python312\python.exe"
#>
[CmdletBinding()]
param(
    [switch]$InstallDeps,
    [string]$PythonExecutable = ""
)

$ErrorActionPreference = "Stop"

# PowerShell 7.4+ can turn native non-zero exits into terminating errors;
# this script checks $LASTEXITCODE explicitly, so keep that behaviour off.
if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
    $PSNativeCommandUseErrorActionPreference = $false
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
Set-Location -LiteralPath $ScriptDir

$ExeName = "BandForgePC.exe"
$DistDir = Join-Path $ScriptDir "dist"
$ExePath = Join-Path $DistDir $ExeName
$SpecFile = Join-Path $ScriptDir "bandforge_pc_agent.spec"
$EntryFile = Join-Path $ScriptDir "bandforge_pc_agent.py"
$BuildDir = Join-Path $ScriptDir "build"

function Write-Step {
    param([string]$Message)
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Fail {
    param(
        [string]$Message,
        [string[]]$Hints = @()
    )
    Write-Host ""
    Write-Host "BUILD FAILED: $Message" -ForegroundColor Red
    foreach ($hint in $Hints) {
        Write-Host "  $hint" -ForegroundColor Yellow
    }
    Write-Host ""
    exit 1
}

function Invoke-PythonCapture {
    param([string[]]$Arguments)

    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $output = & $PythonCmd @PythonPrefix @Arguments 2>&1
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previous
    }

    $lines = @()
    foreach ($item in @($output)) {
        $lines += ($item | Out-String).TrimEnd()
    }
    return [pscustomobject]@{ Output = $lines; ExitCode = $code }
}

Write-Host ""
Write-Host "BandForge PC Bridge - Windows EXE build" -ForegroundColor Green
Write-Host "Workspace: $ScriptDir"

# ---------------------------------------------------------------------------
# 1. Locate Python
# ---------------------------------------------------------------------------
$PythonCmd = $null
$PythonPrefix = @()

if ($PythonExecutable) {
    if (-not (Get-Command $PythonExecutable -ErrorAction SilentlyContinue)) {
        Fail "Python interpreter '$PythonExecutable' was not found." @(
            "Pass a valid path with -PythonExecutable, e.g. -PythonExecutable 'C:\Python312\python.exe'."
        )
    }
    $PythonCmd = $PythonExecutable
}
elseif (Get-Command py -ErrorAction SilentlyContinue) {
    $PythonCmd = "py"
    $PythonPrefix = @("-3")
}
elseif (Get-Command python -ErrorAction SilentlyContinue) {
    $PythonCmd = "python"
}
else {
    Fail "No Python interpreter found (tried 'py' and 'python')." @(
        "Install Python 3.10-3.13 from https://www.python.org/downloads/windows/",
        "Make sure the 'py' launcher or 'python' is on PATH, then re-run .\build_exe.ps1"
    )
}

$versionProbe = Invoke-PythonCapture @("-c", "import sys; print('.'.join(str(v) for v in sys.version_info[:3]))")
if ($versionProbe.ExitCode -ne 0) {
    Fail "Could not run '$PythonCmd $($PythonPrefix -join ' ') -c ...' (exit $($versionProbe.ExitCode))." @(
        ($versionProbe.Output -join " "),
        "Fix the interpreter selection (use -PythonExecutable) and retry."
    )
}
$PythonVersion = ($versionProbe.Output | Select-Object -First 1)
Write-Host "    Python: $PythonVersion ($PythonCmd $($PythonPrefix -join ' '))"

# ---------------------------------------------------------------------------
# 2. Verify (or optionally install) PyInstaller
# ---------------------------------------------------------------------------
function Get-PyInstallerVersion {
    $probe = Invoke-PythonCapture @("-m", "PyInstaller", "--version")
    if ($probe.ExitCode -ne 0 -or -not $probe.Output -or -not $probe.Output[0]) {
        return $null
    }
    return ($probe.Output | Select-Object -First 1).Trim()
}

$PyInstallerVersion = Get-PyInstallerVersion

if (-not $PyInstallerVersion) {
    if ($InstallDeps) {
        Write-Step "PyInstaller missing - installing it for $PythonCmd (-InstallDeps)"
        $pipProbe = Invoke-PythonCapture @("-m", "pip", "install", "--upgrade", "pyinstaller>=6.0")
        if ($pipProbe.ExitCode -ne 0) {
            Fail "pip install pyinstaller failed (exit $($pipProbe.ExitCode))." @(
                ($pipProbe.Output -join " "),
                "Install it manually: $PythonCmd $($PythonPrefix -join ' ') -m pip install --upgrade pyinstaller"
            )
        }
        $PyInstallerVersion = Get-PyInstallerVersion
    }
    else {
        Fail "PyInstaller is not installed for $PythonCmd $($PythonPrefix -join ' ')." @(
            "Install it once:  $PythonCmd $($PythonPrefix -join ' ') -m pip install --upgrade `"pyinstaller>=6.0`"",
            "Or re-run this script with -InstallDeps to install it automatically.",
            "Note: PyInstaller wheels can lag brand-new Python releases; Python 3.10-3.13 is the safest choice."
        )
    }
}

if (-not $PyInstallerVersion) {
    Fail "PyInstaller still not importable after installation attempt." @(
        "Check the pip output above, or try a different interpreter with -PythonExecutable."
    )
}
Write-Host "    PyInstaller: $PyInstallerVersion"

# ---------------------------------------------------------------------------
# 3. Sanity-check the inputs
# ---------------------------------------------------------------------------
if (-not (Test-Path -LiteralPath $EntryFile -PathType Leaf)) {
    Fail "Entry script missing: $EntryFile"
}
if (-not (Test-Path -LiteralPath $SpecFile -PathType Leaf)) {
    Fail "PyInstaller spec missing: $SpecFile"
}

Write-Step "Compile-checking bandforge_pc_agent.py"
$compileProbe = Invoke-PythonCapture @("-m", "py_compile", $EntryFile)
if ($compileProbe.ExitCode -ne 0) {
    Fail "bandforge_pc_agent.py failed py_compile (exit $($compileProbe.ExitCode))." @(
        ($compileProbe.Output -join " "),
        "Fix the syntax error above before building."
    )
}

# ---------------------------------------------------------------------------
# 4. Build
# ---------------------------------------------------------------------------
Write-Step "Cleaning previous build output"
if (Test-Path -LiteralPath $BuildDir) {
    Remove-Item -LiteralPath $BuildDir -Recurse -Force
}
if (Test-Path -LiteralPath $ExePath) {
    Remove-Item -LiteralPath $ExePath -Force
}

if (-not (Test-Path -LiteralPath $DistDir)) {
    New-Item -ItemType Directory -Path $DistDir | Out-Null
}

Write-Step "Running PyInstaller (onefile, console)"
Write-Host "    $PythonCmd $($PythonPrefix -join ' ') -m PyInstaller --noconfirm --clean $SpecFile"

& $PythonCmd @PythonPrefix -m PyInstaller --noconfirm --clean --distpath $DistDir --workpath $BuildDir $SpecFile
$buildExit = $LASTEXITCODE
if ($buildExit -ne 0) {
    Fail "PyInstaller exited with code $buildExit. The EXE was NOT produced." @(
        "Read the PyInstaller output above for the failing step.",
        "If an optional package broke analysis, check the '[bandforge.spec] WARNING' lines."
    )
}

# ---------------------------------------------------------------------------
# 5. Prove the artifact exists and runs
# ---------------------------------------------------------------------------
if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    Fail "PyInstaller reported success but $ExePath does not exist." @(
        "Check --distpath handling and the PyInstaller log above.",
        "Do not ship anything until dist\$ExeName is present."
    )
}

$exeSizeMb = [math]::Round((Get-Item -LiteralPath $ExePath).Length / 1MB, 2)

Write-Step "Verifying $ExeName --version"
$previous = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$exeOutput = & $ExePath --version 2>&1
$exeExit = $LASTEXITCODE
$ErrorActionPreference = $previous

$exeText = ($exeOutput | Out-String).Trim()
if ($exeExit -ne 0 -or -not $exeText) {
    Fail "The built EXE failed '$ExeName --version' (exit $exeExit)." @(
        ($exeText -split "`r?`n" | Select-Object -First 5),
        "The EXE exists but is not runnable; inspect the build log."
    )
}

Write-Host ""
Write-Host "Build succeeded." -ForegroundColor Green
Write-Host "  EXE:     $ExePath"
Write-Host "  Size:    $exeSizeMb MB"
Write-Host "  Version: $exeText"
Write-Host ""
Write-Host "First run still needs a config with a strong token:" -ForegroundColor Yellow
Write-Host "  Copy-Item config.example.json config.json   # then edit token + confirmation_token"
Write-Host "  .\dist\$ExeName --config .\config.json"
Write-Host "  .\dist\$ExeName --selftest                  # optional six-check verification"
Write-Host ""
Write-Host "Note: optional integrations (pycaw, pyatv, zeroconf, pystray, ...) are"
Write-Host "detected at runtime. The EXE bundles only the ones installed at build time."

exit 0
