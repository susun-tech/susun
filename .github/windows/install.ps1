# Installs the built Susun as a person's double-click would, but with no window, says what it put
# where, and names the installed app for the tests.
$ErrorActionPreference = 'Stop'
$setup = Get-ChildItem dist/susun-*-setup.exe | Select-Object -First 1
$done = Start-Process $setup.FullName -ArgumentList '/S' -Wait -PassThru
if ($done.ExitCode -ne 0) { throw "The installer ended with $($done.ExitCode)" }

$app = Get-ChildItem "$env:LOCALAPPDATA\Programs", $env:ProgramFiles -Recurse -Depth 2 -Filter susun.exe `
  -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $app) { throw 'No susun.exe was installed' }
$said = @(
  "installer: $($setup.Name), $([math]::Round($setup.Length / 1MB)) MB",
  "app: $($app.FullName), version $($app.VersionInfo.ProductVersion)",
  "signature: $((Get-AuthenticodeSignature $app.FullName).Status)"
)
$said += Get-ChildItem ([Environment]::GetFolderPath('Desktop')), ([Environment]::GetFolderPath('Programs')) `
  -Recurse -Filter '*usun*.lnk' | ForEach-Object { "shortcut: $($_.FullName)" }
$said += Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' `
  -ErrorAction SilentlyContinue | Where-Object DisplayName -like '*Susun*' |
  ForEach-Object { "in Installed apps: $($_.DisplayName) $($_.DisplayVersion)" }
New-Item -ItemType Directory -Force look | Out-Null
$said | Tee-Object look/installed.txt
"SUSUN_E2E_APP=$($app.FullName)" >> $env:GITHUB_ENV
