param(
  [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" }),
  [string]$ArchiveRoot = "D:\CodexSessionArchives",
  [int]$MinSizeMb = 100,
  [int]$OlderThanDays = 14,
  [switch]$Apply
)

$ErrorActionPreference = "Stop"

$sessionsRoot = Join-Path $CodexHome "sessions"
if (-not (Test-Path -LiteralPath $sessionsRoot)) {
  throw "No sessions directory found at $sessionsRoot"
}

$codexFull = [System.IO.Path]::GetFullPath($CodexHome)
$archiveFull = [System.IO.Path]::GetFullPath($ArchiveRoot)
if ($archiveFull.StartsWith($codexFull, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "ArchiveRoot must be outside CodexHome."
}

$cutoff = (Get-Date).AddDays(-$OlderThanDays)
$minBytes = $MinSizeMb * 1MB
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$archiveBase = Join-Path $ArchiveRoot "sessions-$stamp"
$manifest = @()
$sessionsRootFull = (Get-Item -LiteralPath $sessionsRoot).FullName.TrimEnd("\", "/")

$files = Get-ChildItem -LiteralPath $sessionsRoot -Recurse -Force -File -Filter "*.jsonl" -ErrorAction SilentlyContinue |
  Where-Object { $_.Length -ge $minBytes -and $_.LastWriteTime -lt $cutoff } |
  Sort-Object Length -Descending

foreach ($file in $files) {
  $relative = $file.FullName.Substring($sessionsRootFull.Length).TrimStart("\", "/")
  $dest = Join-Path $archiveBase $relative
  $manifest += [pscustomobject]@{
    source = $file.FullName
    destination = $dest
    bytes = $file.Length
    lastWriteTime = $file.LastWriteTime.ToString("o")
  }

  if ($Apply) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
    Move-Item -LiteralPath $file.FullName -Destination $dest
  }
}

if ($Apply -and $manifest.Count -gt 0) {
  New-Item -ItemType Directory -Force -Path $archiveBase | Out-Null
  $manifestPath = Join-Path $archiveBase "manifest.json"
  $manifest | ConvertTo-Json -Depth 4 | Set-Content -Path $manifestPath -Encoding UTF8
  Write-Host "Archived $($manifest.Count) session files to $archiveBase"
  Write-Host "Manifest: $manifestPath"
} else {
  Write-Host "Dry run. Matching files: $($manifest.Count)"
  $manifest |
    Select-Object source,@{n="MB";e={[math]::Round($_.bytes / 1MB, 2)}},lastWriteTime,destination |
    Format-Table -AutoSize
  Write-Host "Re-run with -Apply to move these files."
}
