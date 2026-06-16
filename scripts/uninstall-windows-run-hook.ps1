param(
  [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" })
)

$ErrorActionPreference = "Stop"

$taskName = "CodexSessionJsonlImageGuard"
$pidFile = Join-Path $CodexHome "session_jsonl_image_guard.pid"

Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name $taskName -ErrorAction SilentlyContinue

if (Test-Path $pidFile) {
  $pidValue = Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($pidValue -and (Get-Process -Id ([int]$pidValue) -ErrorAction SilentlyContinue)) {
    Stop-Process -Id ([int]$pidValue) -Force
    Write-Host "Stopped hook PID $pidValue"
  }
  Remove-Item -LiteralPath $pidFile -Force
}

Write-Host "Uninstalled $taskName"
