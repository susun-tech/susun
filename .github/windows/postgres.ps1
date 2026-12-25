# Starts the PostgreSQL that GitHub's Windows machines have, switched off.
$ErrorActionPreference = 'Stop'
$service = Get-Service 'postgresql*' | Select-Object -First 1
Set-Service $service.Name -StartupType Manual
Start-Service $service.Name
$ready = Join-Path $env:PGBIN 'pg_isready.exe'
foreach ($try in 1..30) {
  & $ready -h 127.0.0.1 -p 5432
  if ($LASTEXITCODE -eq 0) { exit 0 }
  Start-Sleep 1
}
throw 'PostgreSQL did not start'
