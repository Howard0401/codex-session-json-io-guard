param(
  [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" }),
  [string]$BackupRoot = "D:\CodexDesktopLocalBackups\session-repair-checkpoints",
  [int]$IntervalSec = 600,
  [int]$MinAgeSec = 900,
  [int]$MinFileMb = 20
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$hook = Join-Path $repoRoot "scripts\codex-session-jsonl-image-guard.mjs"
$node = (Get-Command node -ErrorAction Stop).Source
$log = Join-Path $CodexHome "log\session-jsonl-image-guard.log"
$pidFile = Join-Path $CodexHome "session_jsonl_image_guard.pid"
$taskName = "CodexSessionJsonlImageGuard"
$arguments = "`"$hook`" --interval-sec $IntervalSec --min-age-sec $MinAgeSec --min-file-mb $MinFileMb --backup-root `"$BackupRoot`" --log `"$log`""

node "$hook" --once --min-age-sec $MinAgeSec --min-file-mb $MinFileMb --backup-root "$BackupRoot" --log "$log"

$existingPid = if (Test-Path $pidFile) { Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1 } else { $null }
if ($existingPid -and (Get-Process -Id ([int]$existingPid) -ErrorAction SilentlyContinue)) {
  Write-Host "Hook already running as PID $existingPid"
  exit 0
}

$process = Start-Process -FilePath $node -ArgumentList $arguments -WindowStyle Hidden -PassThru
Set-Content -Path $pidFile -Value $process.Id -Encoding ASCII

$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$runCommand = "`"$node`" $arguments"
New-Item -Path $runKey -Force | Out-Null
Set-ItemProperty -Path $runKey -Name $taskName -Value $runCommand

Write-Host "Started hook as PID $($process.Id)"
Write-Host "Installed HKCU Run fallback $taskName"
Write-Host "Log: $log"
