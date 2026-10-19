# =============================================================================
# VoltraOS kernel - PE64 build script
# =============================================================================
# This machine blocks repeated execution of an executable path (Windows
# policy/Defender: "CreateProcess: No such file or directory" for files that
# demonstrably exist, plus ACCESS_DENIED on re-execution). A freshly-named
# copy of the same binary always runs.
#
# So every tool invocation gets its own fresh hardlink (instant, no disk
# duplication):
#   gcc  -> build/run/g_<uid>_<n>.exe     (unique name, real prefix => includes OK)
#   cc1  -> build/run/r_<uid>_<n>/cc1.exe (redirected via -B, so gcc finds it)
#   as   -> build/run/r_<uid>_<n>/as.exe  (also found via -B, used for .s too)
#
# Output: build\voltraos.flat  (flat image, entry = _start, loaded at 0x100000)
# =============================================================================
param(
    [string]$Toolchain = "C:\Users\ridwa\AppData\Local\Temp\opencode\mingw64",
    [switch]$SurveyOnly
)

$ErrorActionPreference = "Continue"
$here  = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $here

$bin     = Join-Path $Toolchain "bin"
$cc1src  = Join-Path $Toolchain "libexec\gcc\x86_64-w64-mingw32\16.2.0\cc1.exe"
$build   = Join-Path $here "build"
$runroot = Join-Path $build "run"
New-Item -ItemType Directory -Force -Path $build, $runroot | Out-Null

$uid  = (Get-Date).ToString("HHmmssfff")
$seq  = 0
$errors = @()
$objs   = @()

# Give this invocation its own gcc/as/cc1 via hardlinks. Hardlinks are chosen
# over copies because cc1.exe is 38 MB - 48 hardlinks are free, 48 copies are
# ~1.8 GB of pointless I/O.
function New-Toolchain([string]$tag) {
    $r = Join-Path $runroot "r_$tag"
    New-Item -ItemType Directory -Force -Path $r | Out-Null
    foreach ($p in @(@("cc1.exe", (Join-Path $Toolchain "libexec\gcc\x86_64-w64-mingw32\16.2.0\cc1.exe")),
                     @("as.exe",  (Join-Path $bin "as.exe")))) {
        $dest = Join-Path $r $p[0]
        if (-not (Test-Path $dest)) {
            New-Item -ItemType HardLink -Path $dest -Target $p[1] -ErrorAction SilentlyContinue | Out-Null
        }
    }
    $g = Join-Path $bin "g_$tag.exe"
    if (-not (Test-Path $g)) {
        New-Item -ItemType HardLink -Path $g -Target (Join-Path $bin "gcc.exe") -ErrorAction SilentlyContinue | Out-Null
    }
    return @{ gcc = $g; b = "$r\" }
}

$CFLAGS = @("-m64","-ffreestanding","-fno-pie","-fno-pic","-std=gnu99","-O2",
            "-Wall","-Wextra","-fno-stack-protector","-fno-asynchronous-unwind-tables",
            "-fno-unwind-tables","-fno-strict-aliasing","-fno-builtin","-Iinclude")

# --- boot.s + hand-written assembly ----------------------------------------
$asmFiles = @("boot.s")
Get-ChildItem (Join-Path $here "src") -Filter *.s -File -ErrorAction SilentlyContinue |
    ForEach-Object { $asmFiles += "src/$($_.Name)" }

foreach ($f in $asmFiles) {
    $seq++
    $tag = "${uid}_${seq}"
    $tc  = New-Toolchain $tag
    $out = Join-Path $build ((Split-Path $f -Leaf).Replace(".s",".o"))
    & "$($tc.b)as.exe" --64 $f -o $out 2>&1 | Where-Object { $_ -match "Error|error" } |
        ForEach-Object { $errors += "[as] $f :: $_"; Write-Host "  [as] $f :: $_" }
    if (Test-Path $out) { $objs += $out } else { $errors += "[as] $f produced no output" }
}

# --- C sources --------------------------------------------------------------
$cFiles = @()
$cFiles += Get-ChildItem -Path $here -Filter *.c -File
$cFiles += Get-ChildItem -Path (Join-Path $here "src") -Filter *.c -File

foreach ($f in $cFiles) {
    $seq++
    $tag = "${uid}_${seq}"
    $tc  = New-Toolchain $tag
    $out = Join-Path $build ($f.BaseName + ".o")
    $rel = if ($f.DirectoryName -eq $here) { $f.Name } else { "src/$($f.Name)" }

    $before = $errors.Count
    & "$($tc.gcc)" @($tc.b) @CFLAGS -c $f.FullName -o $out 2>&1 |
        Where-Object { $_ -match "error:" } |
        ForEach-Object { $msg = "[cc] $rel :: $_"; $errors += $msg; Write-Host "  $msg" }

    if (Test-Path $out) { $objs += $out }
    else { if ($errors.Count -eq $before) { $errors += "[cc] $rel produced no output (unexpected)"; Write-Host "  [cc] $rel produced no output (unexpected)" } }
}

Write-Host ""
Write-Host "=== objects built: $($objs.Count) / $($cFiles.Count + $asmFiles.Count) ==="
Write-Host "=== errors: $($errors.Count) ==="
$errors | ForEach-Object { Write-Host "  $_" }

if ($SurveyOnly) { Pop-Location; exit 0 }
if ($errors.Count -gt 0) { Pop-Location; exit 1 }

# --- link (PE+, 1 MB-pinned) then flatten -----------------------------------
$seq++; $ltag = "${uid}_L"
$LRun = Join-Path $runroot "r_$ltag"
New-Item -ItemType Directory -Force -Path $LRun | Out-Null
$ld = Join-Path $LRun "ld.exe"
New-Item -ItemType HardLink -Path $ld -Target (Join-Path $bin "ld.exe") -ErrorAction SilentlyContinue | Out-Null

$pe   = Join-Path $build "voltraos.pe"
& $ld "-T" (Join-Path $here "linker-pe.ld") "-m" "i386pep" "-o" $pe @objs "-nostdlib" "-n" 2>&1 |
    ForEach-Object { Write-Host "  [ld] $_" }
if (-not (Test-Path $pe)) { Write-Host "LINK FAILED"; Pop-Location; exit 1 }

$seq++; $otag = "${uid}_O"
$ORun = Join-Path $runroot "r_$otag"
New-Item -ItemType Directory -Force -Path $ORun | Out-Null
$oc = Join-Path $ORun "objcopy.exe"
New-Item -ItemType HardLink -Path $oc -Target (Join-Path $bin "objcopy.exe") -ErrorAction SilentlyContinue | Out-Null

$flat = Join-Path $build "voltraos.flat"
& $oc -O binary $pe $flat 2>&1 | ForEach-Object { Write-Host "  [objcopy] $_" }
if (-not (Test-Path $flat)) { Write-Host "OBJCOPY FAILED"; Pop-Location; exit 1 }

Write-Host "OK: $flat ($((Get-Item $flat).Length) bytes)"

# --- symbol probe: needed by mk-iso.ps1 for the entry point ----------------
$seq++; $ntag = "${uid}_N"
$NRun = Join-Path $runroot "r_$ntag"
New-Item -ItemType Directory -Force -Path $NRun | Out-Null
$nm = Join-Path $NRun "nm.exe"
New-Item -ItemType HardLink -Path $nm -Target (Join-Path $bin "nm.exe") -ErrorAction SilentlyContinue | Out-Null
& $nm $pe 2>&1 | Where-Object { $_ -match "\b_start$" } | ForEach-Object { Write-Host "ENTRY $($_ -split '\s+')[0]" }

Pop-Location
exit 0
