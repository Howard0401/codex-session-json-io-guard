# Codex Session JSON I/O Guard

This repository documents a Codex Desktop failure mode where image-heavy
session JSONL transcripts can grow large enough to crash or freeze the app.
It also includes a small local mitigation kit and an upstream issue body that
can be copied into the Codex/OpenAI issue tracker.

The key recommendation is upstream: binary and image payloads should not be
written inline into session JSONL. They should be stored in an artifact store,
while JSONL keeps bounded metadata such as `{ artifact_id, path, mime, size }`.

## Contents

- `docs/github-issue.md`: ready-to-file issue text.
- `docs/upstream-patch-direction.md`: concrete writer, reader, and IPC patch
  direction with TypeScript-style snippets.
- `scripts/codex-session-jsonl-image-guard.mjs`: local image-only JSONL slimming
  tool. It preserves prompts and text context, but externalizes image data URLs
  and raw image base64.
- `scripts/diagnose-codex-store.ps1`: Windows diagnostics for large Codex local
  state folders and files.
- `docs/windows-startup-stutter.md`: local steps for reducing Codex Desktop
  startup and session-list stutter on Windows.
- `scripts/install-windows-run-hook.ps1`: optional HKCU Run hook installer.
- `scripts/uninstall-windows-run-hook.ps1`: hook uninstaller.
- `scripts/rotate-codex-sqlite-logs.ps1`: optional log DB rotation tool. Run it
  only after closing Codex Desktop.

## Local Diagnosis

Run:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\diagnose-codex-store.ps1
```

This reports the largest folders and session JSONL files under `%USERPROFILE%\.codex`.

If Codex Desktop stutters on startup, check for:

- multi-GB `sessions/` trees,
- multi-GB `logs_*.sqlite` databases,
- large `session_repair_backups/` directories still under `.codex`,
- hundreds or thousands of 50 MB+ JSONL sessions.

Do not move active `sessions/*.jsonl` files out of `.codex` if you rely on the
Codex Desktop GUI/sidebar as the source of preserved conversation history. That
may reduce startup work, but it also hides those conversations from the active
GUI. This repository treats that as a last-resort manual recovery action, not a
recommended mitigation.

## Local Mitigation

Run once:

```powershell
node .\scripts\codex-session-jsonl-image-guard.mjs --once --min-file-mb 20 --min-age-sec 900
```

Install the background hook:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows-run-hook.ps1
```

Uninstall it:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows-run-hook.ps1
```

## Important Compatibility Note

Current Codex Desktop builds may expect `image_generation_end.payload.result` to
be raw base64. This local guard therefore rewrites those events into a bounded
`image_generation_result_elided` event instead of replacing `payload.result`
with an artifact URI. A proper upstream fix should teach the reader/renderer to
handle artifact refs directly.

## Privacy

Do not publish real session transcripts, generated images, authentication files,
or private workspace paths. The issue text in this repo is sanitized and uses
structural examples only.
