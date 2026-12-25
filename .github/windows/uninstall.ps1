# Removes the installed Susun, and checks that its files and shortcuts went.
$ErrorActionPreference = 'Stop'
if (-not $env:SUSUN_E2E_APP) { throw 'Susun was not installed' }
$folder = Split-Path $env:SUSUN_E2E_APP
$uninstaller = Get-ChildItem $folder -Filter 'Uninstall*.exe' | Select-Object -First 1
Start-Process $uninstaller.FullName -ArgumentList '/S' -Wait
# It carries on from a copy of itself after it has returned.
foreach ($try in 1..30) {
  if (-not (Test-Path $env:SUSUN_E2E_APP)) { break }
  Start-Sleep 1
}
$left = @(Get-ChildItem $folder -Recurse -File -ErrorAction SilentlyContinue)
$left += Get-ChildItem ([Environment]::GetFolderPath('Desktop')), ([Environment]::GetFolderPath('Programs')) `
  -Recurse -Filter '*usun*.lnk'
"left behind: $($left.Count)" | Tee-Object look/uninstalled.txt
$left | ForEach-Object { $_.FullName }
if ($left.Count) { exit 1 }
