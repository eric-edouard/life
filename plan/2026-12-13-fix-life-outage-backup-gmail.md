# Fix web-address socket leak, backup staging failure, and Gmail empty-header loop [REVIEWING]

Created: 2026-12-13
Updated: 2026-12-13
Branch: t3/fix-life-errors-mobile-dictation
Thread: e23a54de-e569-465b-9eca-406e4b84bf20
Worktree: t3-90708a66-b423eb3c6d2104f6
PRs: https://github.com/eric-edouard/life/pull/3128

## Objective

Restore live Life to a clean, error-free working state and fix the three root-cause production bugs discovered in live logs and error emails, while verifying mobile composer dictation end-to-end under the configured provider:

1. **Web-address socket & QUIC stream leak (`apps/server/src/host/http/mac-link.ts`)**: `toPort` ignores EOF (`chunk.length === 0`) on `life/web/1` (`WEB_PORT`), leaving loopback TLS keep-alive sockets and web-relay QUIC streams open until the relay wedges (`HTTP 000` TLS handshake timeout).
2. **Nightly backup staging failure (`apps/server/src/host/backups/export.ts`)**: `inventory` runs `rowsIn` across all of `dir` including `data/` and `archive/media/` (which hold owner/attachment files copied verbatim, never Life SQLite stores snapshotted via `copyDb`), crashing the entire backup with `staging: unable to open database file` on third-party WAL SQLite files and triggering daily `Life · Life failed` alert emails. Also `filesUnder` calls `lstatSync` without `{ throwIfNoEntry: false }`, risking `ENOENT` on transient lock files.
3. **Gmail empty-header ZodError loop (`apps/server/src/sources/mail/gmail-copy.ts`)**: `HeaderSchema` requires `value: z.string()`, rejecting messages whose empty MIME header omits `value` in `gog --json` output and logging recurring `ZodError`s every minute while skipping the message.
4. **Mobile composer dictation verification**: Confirm the dictation path under the configured `local` provider without altering the owner's privacy/provider setting (`transcriber: "local"`).

Acceptance checks:

- **Mac link (`mac-link-web-eof-leak`)**: `pipe` on `WEB_PORT` calls `socket.end()` when `recv` hits EOF and destroys the loopback socket in `finally`. Tested deterministically against a keep-alive peer socket on raw relay EOF (without a TLS shutdown or test-only policy override): repeated connections return open sockets to baseline (`0`), `PUBLIC_PORT` (`life/1`) stays open until the server answers and delivers its full response, and removing `socket.end()` fails the test. Live TLS proof runs post-rollout in M6.
- **Backup staging (`backup-inventory-non-store-sqlite`)**: `inventory` counts rows only for actual Life stores (`state/` outside `state/projects/` and top-level `archive/*.sqlite` outside `archive/media/`), never `data/` or `archive/media/`. `filesUnder` tolerates entries disappearing mid-walk. Tested with unopenable WAL-mode SQLite files in both `data/` and `archive/media/`: `stage` succeeds, both files stay SHA-256 hash-verified in `manifest.files`, and `restore` restores both byte-for-byte.
- **Gmail empty header (`gmail-empty-header-value`)**: `HeaderSchema` accepts omitted `value` (normalized to `""` in `headersOf`). Tested with a message whose payload header omits `value`: it archives cleanly and is not re-fetched on the next pass.
- **Mobile dictation**: Live spoken Ogg Opus POST to the voice dictation endpoint succeeds under the configured `local` provider and returns transcribed text; `FieldDictationTests` pass; post-rollout on-device composer verification confirms spoken words insert into the draft under the `local` provider (or, without physical iPhone access, explicitly report on-device composer recovery as unverified pending the owner's tap).
- **Rollout & live recovery**: After merge and swapping live `Life.app`, verify: (1) repeated HTTPS requests to the owner's web address leave `0` lingering `WEB_PORT` loopback sockets; (2) live backup completes cleanly and clears the `Life · Life failed` alert; (3) live Gmail archiver ingests the previously failing message with zero recurring `ZodError`s.
- Targeted tests and `bun run check` pass cleanly.

## Current state

- Live outage unblocked: restarted wedged gateway and web relay; public web address returns `200` and live spoken Ogg POST to the dictation endpoint transcribes cleanly under the configured `local` provider.
- Implemented all three production fixes and regression tests (`mac-link-web-eof-leak`, `backup-inventory-non-store-sqlite`, `gmail-empty-header-value`); addressed all three independent debt-review findings (`F1`, `F2`, `F3`), verified both mutation proofs fail without their fixes, and appended Compound judgment checks to `docs/health/map.json`. Ready to push fix commit, update `Fixes after review:`, and merge.

## Decisions

- **D01 · 2026-12-13 · Agent** Half-close loopback `socket.end()` on `recv` EOF only when piping to `WEB_PORT` (`life/web/1`), keeping `PUBLIC_PORT` (`life/1`) unchanged where Bun's plain HTTP server expects `Connection: close` and may treat a client half-close after request body as an aborted request. Always `socket.destroy()` in `pipe`'s `finally` block so no loopback FD leaks on exit.
- **D02 · 2026-12-13 · Agent** Restrict `inventory` SQLite row counting in `apps/server/src/host/backups/export.ts` to actual Life stores only: `state/` (excluding `state/projects/`, which already records `projectRows` via `stageProjectStore`) and top-level `archive/` stores (excluding `archive/media/`), never `data/` or `archive/media/`. Opaque SQLite files in `data/` and `archive/media/` remain SHA-256 hash-verified in `manifest.files` and restorable. Guard `filesUnder` with `lstatSync(..., { throwIfNoEntry: false })?.isFile() ?? false`.
  History: 2026-12-13 · Initial draft excluded only `data/`; reshaped after plan review to also exclude `archive/media/` (verbatim chat attachments).
- **D03 · 2026-12-13 · Agent** Make `HeaderSchema.value` optional (`z.string().optional()`) in `apps/server/src/sources/mail/gmail-copy.ts` and default missing values to `""` in `headersOf` so empty Gmail headers omitted by `gog --json` parse cleanly.
- **D04 · 2026-12-13 · Agent** Preserve the configured `transcriber: "local"` switch (never widen audio leaving the Mac without owner approval); verify server transcription + `FieldDictationTests`, and explicitly report on-device composer verification status (requires the owner's physical iPhone unless tested live on device).

## Open questions

- Ask the owner at wrap-up (without blocking these fixes): (1) whether to pin `voice.transcriber` to `speech` or `scribe` so instant live-words dictation works on iPhone (widens what leaves the Mac to ElevenLabs); (2) whether to re-enable the auto-release LaunchAgent; (3) whether to remove the stray browser profile directory committed in the data repo.

## Milestones

- [x] M1 Plan review · D01 D02 D03 D04
- [x] M2 Fix mac-link WEB_PORT socket leak + real-TLS & public-port tests · D01
- [x] M3 Fix backup inventory scope (`data/` + `archive/media/`) & filesUnder race + export/restore tests · D02
- [x] M4 Fix Gmail empty-header schema + test · D03
- [ ] M5 Verify mobile composer dictation tests, open PR, run independent debt review & merge · D01 D02 D03 D04
- [ ] M6 Roll out to live Mac, confirm gateway/backup/Gmail recovery, run intent verification & wrap up · D01 D02 D03 D04

## Outcome

Pending implementation.

## Debt plan

Size: medium
Risk: strict (apps/server/src/host/http/**)
Signed: antigravity/gemini-4-neon (effort: high), thread: Restore App and Mobile Dictation (e23a54de-e569-465b-9eca-406e4b84bf20)
Inventory:

- `rg -n 'pipe\(|toPort\(|WEB_PORT' apps/server/src/host/http/` -> `mac-link.ts:13,166,240,247,265`, `mac-link.test.ts:55,65`, `server.ts:15,76`, `web-address.ts:552`
- `rg -n 'counts\.rows|rowsIn|filesUnder' apps/server/src/host/backups/` -> `export.ts:239,247,256,292,299,304,369,397,407,507`, `restore.ts:36,320,362,378,447,452`, `export.test.ts`, `restic-copy.test.ts`, `restore.test.ts`
- `rg -n 'HeaderSchema|GmailMessageSchema|headersOf' apps/server/src/sources/mail/` -> `gmail-copy.ts:71,77,85,91,108,170,463`, `gmail-archive.test.ts`
- `rg -n 'AskComposer|DictationField|DictatedText|liveWords' apps/ios/Life/ apps/ios/Kit/Sources/FieldDictation/` -> `DictationField.swift`, `AskComposer.swift`, `Dictating.swift`, `DictationCapture.swift`, `DictatedText.swift`, `FieldDictationTests/DictationTests.swift`
  Shape: All three server foundations are sound; fix each at its single source of truth (`pipe`/`toPort` in `mac-link.ts`, `filesUnder`/`inventory` in `export.ts`, `HeaderSchema`/`headersOf` in `gmail-copy.ts`) with no new abstractions, flags, or workarounds.
  State: none
  Deletes: none (no dead paths or superseded helpers)
  Behavior:
- `mac-link.ts`: `pipe(stream, WEB_PORT)` now calls `socket.end()` when the remote `recv` stream hits EOF and destroys the loopback socket in `finally`; callers on `PUBLIC_PORT` (`life/1`) keep the exact non-half-close behavior. Visitors on the web address no longer leak loopback sockets or stall the relay.
- `export.ts`: `inventory` counts rows only for actual Life stores (`state/` excluding `state/projects/`, and top-level `archive/` excluding `archive/media/`), never `data/` or `archive/media/`; `restore.ts` checks `m.counts.rows` for Life stores and SHA-256 hashes for all files in `manifest.files`, so opaque SQLite files in `data/` and `archive/media/` remain hash-verified and restorable without breaking nightly backups. `filesUnder` skips entries removed mid-walk instead of throwing `ENOENT`.
- `gmail-copy.ts`: `HeaderSchema` accepts omitted `value` (`""` in `headersOf`); valid messages keep identical parsed headers, and messages with empty MIME headers are archived once instead of looping with `ZodError`.
  Net lines: +54 / -19 production lines; +460 / -8 regression tests and TLS test fixture
  Regression case: mac-link-web-eof-leak, backup-inventory-non-store-sqlite, gmail-empty-header-value
