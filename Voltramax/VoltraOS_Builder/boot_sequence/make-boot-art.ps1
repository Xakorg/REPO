# =============================================================================
# VoltraOS boot artwork generator
# =============================================================================
# The Plymouth theme in this directory (voltra.script + voltra.plymouth) is the
# very first thing the screen shows after the kernel hands over, and Plymouth's
# script plugin can only move, fade and stack sprites. It cannot draw a glow,
# it cannot draw a lightning bolt and it cannot draw text unless the text is
# already an image.
#
# So the art is generated here, once, and committed next to the theme:
#
#   glow.png       radial halo placed behind the X logo
#   bolt01..03.png lightning strikes radiating out of the logo
#   voltratext.png the "VoltraOS" wordmark that fades in below the logo
#   flash.png      full-frame white sheet used for the sky flash of a strike
#
# Everything is drawn with GDI+ into 32-bit ARGB bitmaps so the alpha channel
# survives the PNG round-trip, which is what lets Plymouth cross-fade sprites
# instead of popping them on and off.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File make-boot-art.ps1
# =============================================================================
param(
    # Directory that holds the theme files. Defaults to this script's folder so
    # the generator can be run from anywhere.
    [string]$OutDir = $PSScriptRoot,
    # Source logo. The real Xakteir X shipped with the repo, a PNG that is
    # named .ico because that is how the web app references it.
    [string]$LogoSource = ""
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
if ($LogoSource -eq "") {
    $LogoSource = Join-Path $repoRoot "src\app\favicon.ico"
}

function New-ArgbBitmap([int]$w, [int]$h) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    return @{ Bmp = $bmp; G = $g }
}

function Save-Png($pair, [string]$path) {
    $pair.G.Dispose()
    $pair.Bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $pair.Bmp.Dispose()
    $item = Get-Item $path
    Write-Host ("  {0,-16} {1,8} bytes" -f $item.Name, $item.Length)
}

# -----------------------------------------------------------------------------
# glow.png - a spherical halo. Concentric ellipses are painted largest first
# with an alpha that rises towards the middle, so the composite alpha ramps up
# towards the centre the way a real light source falls off.
# -----------------------------------------------------------------------------
function New-Glow([string]$path) {
    $size = 720
    $s = New-ArgbBitmap $size $size
    $g = $s.G
    $cx = $size / 2.0
    $cy = $size / 2.0

    for ($r = 180; $r -ge 1; $r--) {
        $norm = $r / 180.0
        # Falloff curve: bright core, long soft tail, no hard edge.
        $alpha = [int](190 * [Math]::Pow(1 - $norm, 2.4))
        if ($alpha -lt 1) { continue }
        # Cool electric blue core washing out to violet at the rim.
        $rr = [int](90 + 90 * $norm)
        $gg = [int](150 + 60 * $norm)
        $bb = 255
        $col = [System.Drawing.Color]::FromArgb($alpha, $rr, $gg, $bb)
        $brush = New-Object System.Drawing.SolidBrush($col)
        $rad = $norm * $cx
        $g.FillEllipse($brush, ($cx - $rad), ($cy - $rad), ($rad * 2), ($rad * 2))
        $brush.Dispose()
    }

    Save-Png $s $path
}

# -----------------------------------------------------------------------------
# Build one lightning strike as a jittered polyline with two forks, stroked
# three times: wide coloured halo, tighter halo, white core.
# -----------------------------------------------------------------------------
function New-Bolt([string]$path, [int]$seed, [int]$w, [int]$h) {
    $s = New-ArgbBitmap $w $h
    $g = $s.G
    $rng = New-Object System.Random($seed)

    function Trace-Zigzag($rng, [double]$x0, [double]$y0, [double]$x1, [double]$y1,
                          [int]$steps, [double]$jitter) {
        $pts = @()
        $pts += (New-Object System.Drawing.PointF($x0, $y0))
        for ($i = 1; $i -le $steps; $i++) {
            $t = $i / [double]$steps
            $px = $x0 + ($x1 - $x0) * $t
            $py = $y0 + ($y1 - $y0) * $t
            if ($i -lt $steps) {
                $px += ($rng.NextDouble() - 0.5) * $jitter
                $py += ($rng.NextDouble() - 0.5) * ($jitter * 0.35)
            }
            $pts += (New-Object System.Drawing.PointF($px, $py))
        }
        return $pts
    }

    function Draw-Strike($g, [System.Drawing.PointF[]]$pts, [double]$haloW,
                         [System.Drawing.Color]$haloC, [double]$coreW) {
        $haloPen = New-Object System.Drawing.Pen($haloC, $haloW)
        $haloPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
        $haloPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
        $haloPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
        $g.DrawLines($haloPen, $pts)
        $haloPen.Dispose()

        $corePen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, $coreW)
        $corePen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
        $corePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
        $corePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
        $g.DrawLines($corePen, $pts)
        $corePen.Dispose()
    }

    $main = @(Trace-Zigzag $rng ($w / 2.0) 8 ($w / 2.0 + ($rng.NextDouble() - 0.5) * 120) ($h - 8) 14 ($w / 5.0))
    $far  = $main[[int]($main.Count * 0.5)]
    $fork1 = @(Trace-Zigzag $rng $far.X $far.Y ($far.X + $w * 0.30) ($far.Y + $h * 0.34) 7 ($w / 9.0))
    $near = $main[[int]($main.Count * 0.72)]
    $fork2 = @(Trace-Zigzag $rng $near.X $near.Y ($near.X - $w * 0.26) ($near.Y + $h * 0.28) 6 ($w / 10.0))

    $blue = [System.Drawing.Color]::FromArgb(150, 110, 180, 255)
    $cyan = [System.Drawing.Color]::FromArgb(215, 175, 225, 255)

    # Three explicit calls rather than a loop: PowerShell flattens arrays inside
    # @( ), which would silently split each strike into its individual points.
    Draw-Strike $g $main  26 $blue 4.0
    Draw-Strike $g $main  11 $cyan 2.0
    Draw-Strike $g $fork1 26 $blue 4.0
    Draw-Strike $g $fork1 11 $cyan 2.0
    Draw-Strike $g $fork2 26 $blue 4.0
    Draw-Strike $g $fork2 11 $cyan 2.0

    Save-Png $s $path
}

# -----------------------------------------------------------------------------
# voltratext.png - the wordmark. GDI+ has no letter-spacing, so the tracking is
# painted character by character and the glow is built from many low-alpha
# offsets of the same string rather than a blur pass.
# -----------------------------------------------------------------------------
function New-Wordmark([string]$path) {
    $w = 900
    $h = 190
    $s = New-ArgbBitmap $w $h
    $g = $s.G
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

    $text = "VoltraOS"
    $family = "Segoe UI Semibold"
    $installed = [System.Drawing.FontFamily]::Families | Where-Object { $_.Name -eq $family }
    if (-not $installed) { $family = "Segoe UI" }

    $font = New-Object System.Drawing.Font($family, 92, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $tracking = 7.0

    # Measure per glyph so the string can be laid out with manual tracking.
    $gfx2 = [System.Drawing.Graphics]::FromImage($s.Bmp)
    $widths = @()
    $total = 0.0
    foreach ($ch in $text.ToCharArray()) {
        $sz = $gfx2.MeasureString([string]$ch, $font)
        $widths += $sz.Width
        $total += $sz.Width + $tracking
    }
    $total -= $tracking
    $x = ($w - $total) / 2.0
    $y = ($h - $font.Height) / 2.0

    # Glow pass: the same string, offset in a disc, very low alpha.
    $glowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(26, 255, 214, 90))
    $rng = New-Object System.Random(7)
    for ($i = 0; $i -lt 90; $i++) {
        $ox = ($rng.NextDouble() - 0.5) * 34
        $oy = ($rng.NextDouble() - 0.5) * 34
        $gx = $x
        foreach ($idx in 0..($text.Length - 1)) {
            $g.DrawString([string]$text[$idx], $font, $glowBrush, ($gx + $ox), ($y + $oy))
            $gx += $widths[$idx] + $tracking
        }
    }
    $glowBrush.Dispose()

    # Core pass: crisp white glyphs on top of the halo.
    $coreBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $cx2 = $x
    foreach ($idx in 0..($text.Length - 1)) {
        $g.DrawString([string]$text[$idx], $font, $coreBrush, $cx2, $y)
        $cx2 += $widths[$idx] + $tracking
    }
    $coreBrush.Dispose()
    $gfx2.Dispose()
    $font.Dispose()

    Save-Png $s $path
}

# -----------------------------------------------------------------------------
# flash.png - one solid white sheet. Plymouth sprites keep the pixel size of
# their image, so this is authored oversized and simply clipped by the screen
# whatever the mode happens to be. A flat colour compresses to a few KB.
# -----------------------------------------------------------------------------
function New-Flash([string]$path) {
    $s = New-ArgbBitmap 2560 1440
    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $s.G.FillRectangle($white, 0, 0, 2560, 1440)
    $white.Dispose()
    Save-Png $s $path
}

# -----------------------------------------------------------------------------
# Bring the real Xakteir X across as the theme logo if it is not already the
# 1024 px master, so Plymouth and the QML splash show the same mark.
# -----------------------------------------------------------------------------
function Sync-Logo([string]$target) {
    if (-not (Test-Path $LogoSource)) {
        Write-Host "  logo.png         (source missing, keeping existing)"
        return
    }
    $src = [System.Drawing.Image]::FromFile($LogoSource)
    $dims = "{0}x{1}" -f $src.Width, $src.Height
    $src.Dispose()
    $srcBytes = [System.IO.File]::ReadAllBytes($LogoSource)

    $have = $false
    if (Test-Path $target) {
        $cur = [System.Drawing.Image]::FromFile($target)
        $have = ($cur.Width -eq 1024)
        $cur.Dispose()
    }
    if ($have) {
        Write-Host "  logo.png         (already the 1024 master)"
        return
    }
    [System.IO.File]::WriteAllBytes($target, $srcBytes)
    Write-Host ("  logo.png         (synced from favicon, {0})" -f $dims)
}

# =============================================================================
# Generate everything
# =============================================================================
Write-Host "VoltraOS boot artwork -> $OutDir"
New-Glow         (Join-Path $OutDir "glow.png")
New-Bolt         (Join-Path $OutDir "bolt01.png") 11 780 620
New-Bolt         (Join-Path $OutDir "bolt02.png") 47 900 560
New-Bolt         (Join-Path $OutDir "bolt03.png") 83 700 680
New-Wordmark     (Join-Path $OutDir "voltratext.png")
New-Flash        (Join-Path $OutDir "flash.png")
Sync-Logo        (Join-Path $OutDir "logo.png")

Write-Host "done."
