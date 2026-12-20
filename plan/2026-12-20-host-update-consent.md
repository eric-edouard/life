# Host update consent with what's new [IN PROGRESS]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/windows-update-consent
PRs: pending

## Goal

Keep automatic release checks on macOS and Windows while requiring explicit user consent before downloading or installing a Windows update. Every published release surfaces what's new with **Update** and **Later**, keeping existing opt-out (`updateChecks`), release sources, verification, signing, privacy boundaries and safe idle handoff.

## Scope & Ownership

- **Windows runtime, tests & docs (this work):**
  - Read optional plain-text `ReleaseNotes` from the `Full` asset in `releases.win.json` (untrusted, bounded, stripped of control characters, never command-interpolated).
  - Split `host/windows/update.ts` check and download: scheduled checks (startup and 6h while installed and `updateChecks` is on) only read the feed and offer the release; packages download and verify (SHA256, size, safe filename) only after explicit acceptance for that exact version, then hand off to `Update.exe --wait` at the first idle minute.
  - Surface a native nonblocking WinForms prompt (`tray.ps1`) with version, scrollable plain-text release notes, **Update** and **Later**, plus tray menu reentry (`Update Life to <version>…`). **Later** dismisses without downloading and reminds on a later scheduled check; newer releases supersede stale offers; feed/verification/download errors recover cleanly.
  - Cover the consent state machine and tray IPC in synthetic tests (`update.test.ts`, `tray.test.ts`), preserve native tray checks (`check-windows-tray.ps1`), and adapt `scripts/packaging/check-windows-update.ps1` to drive **Later**, tray menu reopen, bad-hash rejection/recovery and valid upgrade through real Windows UI Automation without any auto-accept bypass.
  - Update Windows docs (`docs/use/windows.md`, `docs/architecture.md`).
- **Parent work (Mac, release feed, review & landing):**
  - Embed approved plain-text `ReleaseNotes` into the Windows `releases.win.json` `Full` asset and align Mac Sparkle release-notes/prompt presentation in the release workflow and Mac app.
  - Run independent review, hosted Windows proof and merge.

## Milestones

- [x] Windows runtime · Separate check from accepted download, sanitize `ReleaseNotes`, add nonblocking tray prompt and menu reentry.
- [x] Windows tests & docs · Unit tests for consent/sanitization/recovery, real UIA installed upgrade proof without bypass, Windows docs.
- [ ] Mac & release feed · Parent embeds `ReleaseNotes` in release workflow and aligns Mac Sparkle flow.
- [ ] Verification & landing · Parent runs independent review, Windows runner proof and merges to `main`.
