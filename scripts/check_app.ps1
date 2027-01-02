# Open the built app on Windows, type and paste a draft, restart and compare.
# Uses a fresh local profile, so run it only on a disposable machine.
# Old is a build with a lower version that looks for updates at 127.0.0.1:8123.
param([Parameter(Mandatory)][string]$App, [Parameter(Mandatory)][string]$Old)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Native -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int command);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
public struct Rect { public int Left, Top, Right, Bottom; }
'@

$App = (Resolve-Path $App).Path
$Old = (Resolve-Path $Old).Path
$data = Join-Path $env:LOCALAPPDATA 'Written'
$draft = Join-Path $data 'Resume.dat'
if (Test-Path $data) { throw "Refusing to run over an existing Written profile: $data" }
New-Item -ItemType Directory -Force screenshots | Out-Null

function Wait-For([string]$what, [int]$seconds, [scriptblock]$test) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) {
    if (& $test) { return }
    Start-Sleep -Milliseconds 250
  }
  Save-Screen 'failed'
  throw "Timed out waiting for $what"
}

function Save-Screen([string]$name) {
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
  $canvas = [System.Drawing.Graphics]::FromImage($image)
  $canvas.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
  $image.Save((Join-Path $PWD "screenshots/$name.png"))
  $canvas.Dispose(); $image.Dispose()
}

function Get-Pixel([int]$x, [int]$y) {
  $image = New-Object System.Drawing.Bitmap 1, 1
  $canvas = [System.Drawing.Graphics]::FromImage($image)
  $canvas.CopyFromScreen($x, $y, 0, 0, $image.Size)
  $color = $image.GetPixel(0, 0).ToArgb()
  $canvas.Dispose(); $image.Dispose()
  return $color
}

function Open-App([string]$path = $App) {
  return Wait-App (Start-Process $path -PassThru)
}

function Wait-App($p) {
  Wait-For 'the window' 60 { $p.Refresh(); if ($p.HasExited) { throw "Written exited with $($p.ExitCode)" }; $p.MainWindowHandle -ne 0 }
  # The editor sets this title once it has started. The error dialog is just "Written".
  Wait-For 'the editor' 30 { $p.Refresh(); $p.MainWindowTitle -like '* Written' }
  Start-Sleep -Seconds 8
  [Native.Win]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
  Start-Sleep -Milliseconds 500
  return $p
}

function Close-App($p) {
  $p.CloseMainWindow() | Out-Null
  if (-not $p.WaitForExit(20000)) { Save-Screen 'failed'; throw 'Written did not close' }
}

function Copy-All {
  Set-Clipboard -Value 'nothing copied'
  [System.Windows.Forms.SendKeys]::SendWait('^a')
  Start-Sleep -Milliseconds 300
  [System.Windows.Forms.SendKeys]::SendWait('^c')
  Start-Sleep -Milliseconds 700
  return ((Get-Clipboard -Raw) -replace "`r", '').Trim()
}

# Start with the last word, so each new passage is first in Sections.
function Test-Redraft([string]$start, [string]$select, [string]$word, [string]$shortcut, [string]$replacement) {
  [System.Windows.Forms.SendKeys]::SendWait($start)
  Start-Sleep -Milliseconds 300
  [System.Windows.Forms.SendKeys]::SendWait($select)
  Start-Sleep -Milliseconds 300
  [System.Windows.Forms.SendKeys]::SendWait('^c')
  Start-Sleep -Milliseconds 700
  $selected = Get-Clipboard -Raw
  if ($selected -cne $word) { Save-Screen 'failed'; throw "Selected '$selected' instead of '$word'" }
  [System.Windows.Forms.SendKeys]::SendWait($shortcut)
  Start-Sleep -Milliseconds 700
  Set-Clipboard -Value $replacement
  [System.Windows.Forms.SendKeys]::SendWait('^v')
  Start-Sleep -Milliseconds 500
  Save-Screen "redraft-$word"
  [System.Windows.Forms.SendKeys]::SendWait('{F1}')
  Start-Sleep -Milliseconds 700
  $text = Copy-All
  if ($text -cne $expected.Replace($word, $replacement)) {
    Save-Screen 'failed'; throw "After Redraft and F1 the article was '$text'"
  }
  [System.Windows.Forms.SendKeys]::SendWait('^%d')
  Start-Sleep -Milliseconds 700
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Start-Sleep -Milliseconds 700
  [System.Windows.Forms.SendKeys]::SendWait('{F1}')
  Start-Sleep -Milliseconds 700
  $text = Copy-All
  if ($text -cne $expected) { Save-Screen 'failed'; throw "After restoring '$word' the article was '$text'" }
  Write-Host "Redrafted '$word' using $shortcut and F1, then restored it through Sections."
}

function Get-Rect($p) {
  $r = New-Object Native.Win+Rect
  [Native.Win]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
  return $r
}

function Move-Mouse([int]$x, [int]$y) {
  [Native.Win]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds 150
}

function Click-At([int]$x, [int]$y) {
  Move-Mouse $x $y
  [Native.Win]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 100
  [Native.Win]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 900
}

function Drag-Mouse([int]$x, [int]$y, [int]$dx, [int]$dy) {
  Move-Mouse $x $y
  [Native.Win]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 400
  foreach ($step in 1..10) { Move-Mouse ($x + $dx * $step / 10) ($y + $dy * $step / 10) }
  [Native.Win]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 900
}

# Drag one edge or corner and compare how far each side of the window moved.
function Test-Drag($p, [string]$edge, [int]$dx, [int]$dy) {
  $a = Get-Rect $p
  $x = if ($edge -match 'w') { $a.Left + 3 } elseif ($edge -match 'e') { $a.Right - 4 } else { [int](($a.Left + $a.Right) / 2) }
  $y = if ($edge -match 'n') { $a.Top + 2 } elseif ($edge -match 's') { $a.Bottom - 5 } else { [int](($a.Top + $a.Bottom) / 2) }
  Drag-Mouse $x $y $dx $dy
  $b = Get-Rect $p
  $moved = @(($b.Left - $a.Left), ($b.Top - $a.Top), ($b.Right - $a.Right), ($b.Bottom - $a.Bottom))
  $wanted = @(
    $(if ($edge -match 'w') { $dx } else { 0 }), $(if ($edge -match 'n') { $dy } else { 0 }),
    $(if ($edge -match 'e') { $dx } else { 0 }), $(if ($edge -match 's') { $dy } else { 0 }))
  foreach ($i in 0..3) {
    if ([Math]::Abs($moved[$i] - $wanted[$i]) -gt 3) {
      Save-Screen 'failed'
      throw "Dragging $edge from $x, $y moved the sides by $moved instead of $wanted. The window was at $($a.Left), $($a.Top), $($a.Right), $($a.Bottom)."
    }
  }
  Write-Host "Dragged the $edge edge by $dx, $dy."
}

# Compare the window with an earlier size and position.
function Test-Place($p, $wanted, [string]$when) {
  $r = Get-Rect $p
  Write-Host "$when, the window was at $($r.Left), $($r.Top), $($r.Right), $($r.Bottom)."
  if ([Native.Win]::IsZoomed($p.MainWindowHandle)) { Save-Screen 'failed'; throw "$when, the window was maximized" }
  foreach ($side in 'Left', 'Top', 'Right', 'Bottom') {
    if ([Math]::Abs($r.$side - $wanted.$side) -gt 1) {
      Save-Screen 'failed'
      throw "$when, the window should be at $($wanted.Left), $($wanted.Top), $($wanted.Right), $($wanted.Bottom)"
    }
  }
}

$version = (Get-Item $App).VersionInfo.ProductVersion
$p = Open-App
# The article title and its body must stay separate through restart, Redraft and update.
[System.Windows.Forms.SendKeys]::SendWait('Typed on Windows{ENTER}')
Set-Clipboard -Value 'A paragraph typed and pasted'
[System.Windows.Forms.SendKeys]::SendWait('^v')
Wait-For 'the saved draft' 30 { Test-Path $draft }
Start-Sleep -Seconds 3
$expected = "Typed on Windows`nA paragraph typed and pasted"
$text = Copy-All
Save-Screen 'typed'
if ($text -ne $expected) { throw "Typed text was '$text'" }
Close-App $p

$p = Open-App
$text = Copy-All
Save-Screen 'reopened'
if ($text -ne $expected) { throw "Recovered text was '$text'" }
Test-Redraft '^{END}' '+({LEFT 6})' 'pasted' '^+d' 'edited'
Test-Redraft '^{HOME}' '+({RIGHT 5})' 'Typed' '^d' 'Written'

# The window buttons sit in the top right corner, each 46 pixels wide.
$h = $p.MainWindowHandle
if (-not [Native.Win]::IsZoomed($h)) { throw 'Written did not open maximized' }
$right = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea.Right
Click-At ($right - 69) 18
if ([Native.Win]::IsZoomed($h)) { Save-Screen 'failed'; throw 'Restore did not work' }
Save-Screen 'restored'
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$r = Get-Rect $p
Write-Host "Restored to $($r.Left), $($r.Top), $($r.Right), $($r.Bottom) on a $($area.Width) x $($area.Height) desktop."
if ($r.Left -lt $area.Left -or $r.Top -lt $area.Top -or $r.Right -gt $area.Right -or $r.Bottom -gt $area.Bottom) {
  throw 'The restored window does not fit on the screen'
}
Test-Drag $p 'e' -160 0
Test-Drag $p 's' 0 -120
Test-Drag $p 'w' 90 0
Test-Drag $p 'n' 0 40
Test-Drag $p 'se' 70 50
Test-Drag $p 'nw' 40 30
Test-Drag $p 'sw' -30 -40
Test-Drag $p 'ne' -50 -20
Save-Screen 'resized'

# Written opens the way it was closed.
$kept = Get-Rect $p
Close-App $p
$p = Open-App
$h = $p.MainWindowHandle
Test-Place $p $kept 'After a restart'
Save-Screen 'same-size'
$r = Get-Rect $p
Click-At ($r.Right - 115) ($r.Top + 18)
if (-not [Native.Win]::IsIconic($h)) { Save-Screen 'failed'; throw 'Minimize did not work' }
[Native.Win]::ShowWindow($h, 9) | Out-Null
Start-Sleep -Seconds 1
$r = Get-Rect $p
Click-At ($r.Right - 69) ($r.Top + 18)
if (-not [Native.Win]::IsZoomed($h)) { Save-Screen 'failed'; throw 'Maximize did not work' }
# The very corner of a maximized window must reach Close.
Click-At ($right - 1) 0
if (-not $p.WaitForExit(20000)) { Save-Screen 'failed'; throw 'The Close button did not work' }
Write-Host "Written $version opened, accepted typing and paste, restored its draft, resized from every side, kept its size and closed."

# Update an older copy from the menu. It should replace itself and reopen.
$folder = Split-Path $Old
$server = Start-Process python -ArgumentList '-m', 'http.server', '8123', '--bind', '127.0.0.1', '--directory', "`"$(Split-Path $App)`"" -PassThru -WindowStyle Hidden -RedirectStandardError server.log
try {
  $p = Open-App $Old
  $h = $p.MainWindowHandle
  if (-not [Native.Win]::IsZoomed($h)) { Save-Screen 'failed'; throw 'Written was closed maximized and opened smaller' }
  # The window is maximized. The menu panel is lighter than the page.
  $page = Get-Pixel 20 330
  [System.Windows.Forms.SendKeys]::SendWait('{F10}')
  Start-Sleep -Milliseconds 700
  Write-Host "F10 opened the menu: $((Get-Pixel 20 330) -ne $page)"
  [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
  Start-Sleep -Milliseconds 500
  $open = (Get-Pixel 20 330) -ne $page
  Write-Host "Esc closed the menu: $(-not $open)"
  if ($open) { Click-At 81 42 }
  # On this 1024-pixel desktop, Menu and Check for updates are both at x = 81.
  # check_ui.py checks that this click lands on the button.
  Click-At 81 42
  Save-Screen 'update-menu'
  Click-At 81 373
  Start-Sleep -Seconds 4
  Save-Screen 'update-offer'
  # Restoring a window that opened maximized gives its earlier size back.
  [Native.Win]::ShowWindow($h, 9) | Out-Null
  Start-Sleep -Seconds 1
  Test-Place $p $kept 'Restored before the update'
  $r = Get-Rect $p
  # Update, from the middle
  Click-At ([int][Math]::Floor(($r.Left + $r.Right) / 2) + 138) ([int][Math]::Floor(($r.Top + $r.Bottom) / 2) + 48)
  if (-not $p.WaitForExit(60000)) { Save-Screen 'failed'; throw 'The old version did not close for the update' }
  Wait-For 'the updated app' 30 { @(Get-Process Written -ErrorAction SilentlyContinue).Count -eq 1 }
  $p = Wait-App (Get-Process Written)
  Save-Screen 'updated'
  Test-Place $p $kept 'After the update'
  if ($p.Path -ne $Old) { throw "The update opened $($p.Path)" }
  if ((Get-FileHash $Old).Hash -ne (Get-FileHash $App).Hash) { throw 'The updated file is not the new build' }
  $left = @(Get-ChildItem $folder -Force).Name
  if ("$left" -ne (Split-Path $Old -Leaf)) { throw "The update left files behind: $left" }
  $text = Copy-All
  if ($text -ne $expected) { throw "The updated app opened with '$text'" }
  Close-App $p
} catch {
  Get-Content server.log | Write-Host
  Get-ChildItem $folder -Force | Out-String | Write-Host
  foreach ($name in 'update-menu', 'update-offer', 'failed') {
    $file = Join-Path $PWD "screenshots/$name.png"
    if (Test-Path $file) { Write-Host "SCREEN $name $([Convert]::ToBase64String([IO.File]::ReadAllBytes($file)))" }
  }
  throw
} finally {
  Stop-Process $server
}
Write-Host "An older copy updated itself to $version, reopened with its draft and left one file."
