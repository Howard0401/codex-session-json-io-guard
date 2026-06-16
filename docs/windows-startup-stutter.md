# Windows startup stutter mitigation

Codex Desktop can feel like it stalls the whole desktop during startup when the
local Codex state has grown into multi-GB JSONL, SQLite, backup, or artifact
directories. On Windows this can be amplified by antivirus scanning and file
indexing.

## What to check

Run:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\diagnose-codex-store.ps1
```

Look for:

- `sessions/` larger than a few GB,
- individual session JSONL files larger than 50-100 MB,
- `logs_*.sqlite` files larger than 1 GB,
- `session_repair_backups/` left under `.codex`,
- large generated image/artifact directories.

## Low-risk local mitigations

Move repair backups out of `.codex`:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\diagnose-codex-store.ps1 `
  -ArchiveRepairBackupsTo D:\CodexSessionRepairBackups
```

Slim old image-heavy sessions:

```powershell
node .\scripts\codex-session-jsonl-image-guard.mjs --once --min-file-mb 20 --min-age-sec 900
```

Use a low-frequency background hook instead of scanning every minute:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows-run-hook.ps1 `
  -IntervalSec 600 `
  -BackupRoot D:\CodexSessionRepairBackups
```

## More aggressive mitigations

Only do these after closing Codex Desktop:

- rotate or archive very large `logs_*.sqlite` files,
- archive old session JSONL files outside `.codex`,
- exclude known-safe archive folders from Windows Search indexing,
- add antivirus exclusions for archive-only folders, not for active executable paths.

Do not delete session JSONL, SQLite, or artifact folders unless you have a backup
and are comfortable losing local history.

Dry-run archive candidates for old text-heavy sessions:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\archive-large-sessions.ps1 `
  -MinSizeMb 100 `
  -OlderThanDays 14
```

Apply the archive:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\archive-large-sessions.ps1 `
  -MinSizeMb 100 `
  -OlderThanDays 14 `
  -Apply
```

Rotate oversized SQLite logs after closing Codex:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\rotate-codex-sqlite-logs.ps1 `
  -IHaveClosedCodex
```

## Upstream fixes

Codex should avoid blocking startup or the renderer on full-history scans:

- lazy-load the session list and individual transcript pages,
- stream session JSONL instead of loading whole files,
- keep binary/image data out of JSONL,
- cap single-event and IPC payload sizes,
- move old repair/backup data outside the active state tree,
- compact or rotate large local SQLite log stores.
