param(
  [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE ".codex" }),
  [string]$ArchiveRoot = "D:\CodexDesktopLocalBackups\sqlite-logs",
  [switch]$IHaveClosedCodex
)

$ErrorActionPreference = "Stop"

if (-not $IHaveClosedCodex) {
  throw "Close Codex Desktop first, then re-run with -IHaveClosedCodex."
}

$codexFull = [System.IO.Path]::GetFullPath($CodexHome)
$archiveFull = [System.IO.Path]::GetFullPath($ArchiveRoot)
if ($archiveFull.StartsWith($codexFull, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "ArchiveRoot must be outside CodexHome."
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$dest = Join-Path $ArchiveRoot "sqlite-logs-$stamp"
New-Item -ItemType Directory -Force -Path $dest | Out-Null

$candidates = @(
  (Join-Path $CodexHome "logs_2.sqlite"),
  (Join-Path $CodexHome "logs_2.sqlite-shm"),
  (Join-Path $CodexHome "logs_2.sqlite-wal"),
  (Join-Path $CodexHome "sqlite\logs_2.sqlite"),
  (Join-Path $CodexHome "sqlite\logs_2.sqlite-shm"),
  (Join-Path $CodexHome "sqlite\logs_2.sqlite-wal")
)

$moved = @()
foreach ($file in $candidates) {
  if (Test-Path -LiteralPath $file) {
    $target = Join-Path $dest ([System.IO.Path]::GetFileName($file))
    if ($file -like "*\sqlite\*") {
      $target = Join-Path $dest ("sqlite-" + [System.IO.Path]::GetFileName($file))
    }
    Move-Item -LiteralPath $file -Destination $target
    $moved += [pscustomobject]@{ source = $file; destination = $target }
  }
}

$manifestPath = Join-Path $dest "manifest.json"
$moved | ConvertTo-Json -Depth 4 | Set-Content -Path $manifestPath -Encoding UTF8
Write-Host "Moved $($moved.Count) SQLite log files to $dest"
Write-Host "Codex should recreate fresh log databases on next start."
