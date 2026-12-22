# Open the built app on Windows, type and paste a draft, restart and compare.
# Uses a fresh local profile, so run it only on a disposable machine.
param([Parameter(Mandatory)][string]$App)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Native -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);'

$App = (Resolve-Path $App).Path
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

function Open-App {
  $p = Start-Process $App -PassThru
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

$version = (Get-Item $App).VersionInfo.ProductVersion
$p = Open-App
[System.Windows.Forms.SendKeys]::SendWait('Typed on Windows ')
Set-Clipboard -Value 'and pasted'
[System.Windows.Forms.SendKeys]::SendWait('^v')
Wait-For 'the saved draft' 30 { Test-Path $draft }
Start-Sleep -Seconds 3
$expected = 'Typed on Windows and pasted'
$text = Copy-All
Save-Screen 'typed'
if ($text -ne $expected) { throw "Typed text was '$text'" }
Close-App $p

$p = Open-App
$text = Copy-All
Save-Screen 'reopened'
if ($text -ne $expected) { throw "Recovered text was '$text'" }
Close-App $p
Write-Host "Written $version opened, accepted typing and paste, closed and restored its draft."
