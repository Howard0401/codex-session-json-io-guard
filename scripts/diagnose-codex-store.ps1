param(
  [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" }),
  [int]$Top = 25,
  [string]$ArchiveRepairBackupsTo
)

$ErrorActionPreference = "Stop"

function Get-TreeSizeBytes([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return 0 }
  $item = Get-Item -LiteralPath $Path -Force
  if (-not $item.PSIsContainer) { return $item.Length }
  return (Get-ChildItem -LiteralPath $Path -Recurse -Force -File -ErrorAction SilentlyContinue |
    Measure-Object Length -Sum).Sum
}

function Format-SizeRow([System.IO.FileSystemInfo]$Item) {
  $bytes = Get-TreeSizeBytes $Item.FullName
  [pscustomobject]@{
    Name = $Item.Name
    Type = if ($Item.PSIsContainer) { "dir" } else { "file" }
    GB = [math]::Round($bytes / 1GB, 3)
    MB = [math]::Round($bytes / 1MB, 1)
    LastWriteTime = $Item.LastWriteTime
    FullName = $Item.FullName
  }
}

Write-Host "Codex home: $CodexHome"
Write-Host ""
Write-Host "Top-level size summary:"
Get-ChildItem -LiteralPath $CodexHome -Force -ErrorAction SilentlyContinue |
  ForEach-Object { Format-SizeRow $_ } |
  Sort-Object GB -Descending |
  Select-Object -First $Top |
  Format-Table -AutoSize

$sessions = Join-Path $CodexHome "sessions"
if (Test-Path -LiteralPath $sessions) {
  Write-Host ""
  Write-Host "Largest session JSONL files:"
  Get-ChildItem -LiteralPath $sessions -Recurse -Force -File -Filter "*.jsonl" -ErrorAction SilentlyContinue |
    Sort-Object Length -Descending |
    Select-Object -First $Top FullName,@{n="MB";e={[math]::Round($_.Length / 1MB, 2)}},LastWriteTime |
    Format-Table -AutoSize
}

Write-Host ""
Write-Host "Large SQLite/log files:"
Get-ChildItem -LiteralPath $CodexHome -Recurse -Force -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Length -gt 50MB -and @(".sqlite", ".db", ".log") -contains $_.Extension.ToLowerInvariant() } |
  Sort-Object Length -Descending |
  Select-Object -First $Top FullName,@{n="MB";e={[math]::Round($_.Length / 1MB, 2)}},LastWriteTime |
  Format-Table -AutoSize

if ($ArchiveRepairBackupsTo) {
  $source = Join-Path $CodexHome "session_repair_backups"
  if (-not (Test-Path -LiteralPath $source)) {
    Write-Host "No session_repair_backups directory found."
    exit 0
  }

  $codexFull = [System.IO.Path]::GetFullPath($CodexHome)
  $archiveRoot = [System.IO.Path]::GetFullPath($ArchiveRepairBackupsTo)
  if ($archiveRoot.StartsWith($codexFull, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "ArchiveRepairBackupsTo must be outside CodexHome."
  }

  New-Item -ItemType Directory -Force -Path $archiveRoot | Out-Null
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $dest = Join-Path $archiveRoot "session_repair_backups-$stamp"
  Move-Item -LiteralPath $source -Destination $dest
  Write-Host "Moved $source to $dest"
}
