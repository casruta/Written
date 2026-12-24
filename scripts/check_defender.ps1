# Scan the release files with Microsoft Defender and its current definitions.
# Changes Defender's settings, so run it only on a disposable machine.
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = 'Stop'
$scanner = "$env:ProgramFiles\Windows Defender\MpCmdRun.exe"

# GitHub's machines exclude their whole drives from scanning.
$excluded = (Get-MpPreference).ExclusionPath
if ($excluded) { Remove-MpPreference -ExclusionPath $excluded }
Set-MpPreference -MAPSReporting Advanced -SubmitSamplesConsent SendSafeSamples
& $scanner -SignatureUpdate -MMPC
Write-Host "Definitions $((Get-MpComputerStatus).AntivirusSignatureVersion)"

function Get-Scan([string]$path) {
  $text = & $scanner -Scan -ScanType 3 -File $path -DisableRemediation | Out-String
  return @{ Text = $text; Clean = $LASTEXITCODE -eq 0 -and $text -match 'found no threats' }
}

# The harmless EICAR test file proves that the scanner reports threats.
$control = Join-Path ([IO.Path]::GetTempPath()) 'scanner-control.txt'
[IO.File]::WriteAllText($control, 'X5O!P%@AP[4\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-' + 'ANTIVIRUS-TEST-FILE!$H+H*')
$result = Get-Scan $control
Remove-Item $control -ErrorAction SilentlyContinue
if ($result.Text -notmatch 'EICAR') { throw "Defender did not report the test file, so its results mean nothing.`n$($result.Text)" }

$files = @(Get-ChildItem $Folder -File | Where-Object Extension -in '.exe', '.zip')
if ($files.Count -ne 4) { throw "Expected 4 release files in $Folder, found $($files.Count)" }
foreach ($file in $files) {
  $result = Get-Scan $file.FullName
  if (-not $result.Clean) { throw "Defender did not pass $($file.Name).`n$($result.Text)" }
  Write-Host "Defender found no threats in $($file.Name)"
}
exit 0
