param(
    [Parameter(Mandatory=$true)][string]$Action,
    [string]$Target = "",
    [string]$Name = "",
    [string]$Text = "",
    [int]$Depth = 6
)

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Find-Window($target) {
    for ($attempt = 0; $attempt -lt 10; $attempt++) {
        try {
            $root = [System.Windows.Automation.AutomationElement]::RootElement
            $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
            # first pass: window/pane
            foreach ($e in $all) {
                try {
                    $n = $e.Current.Name
                    $c = $e.Current.ClassName
                    $ct = $e.Current.ControlType.ProgrammaticName
                    if ($target -ne "" -and ($n -like "*$target*" -or $c -eq $target)) {
                        if ($ct -like '*Window*' -or $ct -like '*Pane*') { return $e }
                    }
                } catch {}
            }
            # fallback: any match
            foreach ($e in $all) {
                try {
                    $n = $e.Current.Name
                    $c = $e.Current.ClassName
                    if ($target -ne "" -and ($n -like "*$target*" -or $c -eq $target)) { return $e }
                } catch {}
            }
        } catch {}
        Start-Sleep -Milliseconds 500
    }
    return $null
}

function Dump-Tree($el, $indent, $maxDepth) {
    if ($indent -gt $maxDepth) { return }
    try {
        $ct = $el.Current.ControlType.ProgrammaticName -replace 'ControlType\.',''
        $nm = $el.Current.Name
        $aid = $el.Current.AutomationId
        $rect = $el.Current.BoundingRectangle
        $rstr = ""
        if ($rect -and -not $rect.IsEmpty) { $rstr = " [rect:$([int]$rect.X),$([int]$rect.Y) $([int]$rect.Width)x$([int]$rect.Height)]" }
        $val = ""
        try {
            $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            if ($vp) { $val = " value=`"$($vp.Current.Value)`"" }
        } catch {}
        $line = (" " * ($indent*2)) + "$ct"
        if ($nm) { $line += " name=`"$nm`"" }
        if ($aid) { $line += " id=`"$aid`"" }
        $line += $val
        $line += $rstr
        Write-Host $line
        $children = $el.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($ch in $children) { Dump-Tree $ch ($indent+1) $maxDepth }
    } catch {
        Write-Host (" " * ($indent*2)) + "<err: $($_.Exception.Message)>"
    }
}

function Find-Control($root, $name) {
    # search by name (contains) or automation id
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($e in $all) {
        try {
            $n = $e.Current.Name
            $aid = $e.Current.AutomationId
            if ($name -ne "" -and ($n -like "*$name*" -or $aid -eq $name)) { return $e }
        } catch {}
    }
    return $null
}

$win = Find-Window $Target
if (-not $win) {
    Write-Host "ERROR: window not found: $Target"
    exit 3
}

switch ($Action) {
    "dump" {
        Write-Host "WINDOW: $($win.Current.Name) [$($win.Current.ClassName)]"
        Dump-Tree $win 0 $Depth
    }
    "find" {
        $c = Find-Control $win $Name
        if (-not $c) { Write-Host "ERROR: control not found: $Name"; exit 3 }
        $rect = $c.Current.BoundingRectangle
        $cx = [int]($rect.X + $rect.Width/2)
        $cy = [int]($rect.Y + $rect.Height/2)
        Write-Host "FOUND: $($c.Current.Name) [$($c.Current.ControlType.ProgrammaticName)]"
        Write-Host "CENTER: $cx $cy"
        Write-Host "RECT: $([int]$rect.X) $([int]$rect.Y) $([int]$rect.Width) $([int]$rect.Height)"
    }
    "click" {
        $c = Find-Control $win $Name
        if (-not $c) { Write-Host "ERROR: control not found: $Name"; exit 3 }
        $rect = $c.Current.BoundingRectangle
        $cx = [int]($rect.X + $rect.Width/2)
        $cy = [int]($rect.Y + $rect.Height/2)
        # invoke pattern if available, else click center
        $invoked = $false
        try {
            $ip = $c.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
            if ($ip) { $ip.Invoke(); $invoked = $true; Write-Host "INVOKED (no mouse)" }
        } catch {}
        if (-not $invoked) {
            Write-Host "CLICK: $cx $cy"
        }
    }
    "setvalue" {
        $c = Find-Control $win $Name
        if (-not $c) { Write-Host "ERROR: control not found: $Name"; exit 3 }
        $vp = $c.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        if ($vp) {
            $vp.SetValue($Text)
            Write-Host "SETVALUE: ok"
        } else {
            Write-Host "ERROR: no ValuePattern"
            exit 4
        }
    }
    default {
        Write-Host "ERROR: unknown action $Action"
        exit 2
    }
}