# B-HOST data changes

2026-12-10. Handoff to B-MIGRATION; nothing applied from this worktree.

- Rename `LIFE_STATE_DIR/watch/matter-waits.json` to `matter-watches.json`, preserving the cursor, seen events, claimed payments and wakes unchanged. Code reads the new name only.
- `backup.json` adds optional `verifiedAt`, `verifiedSnapshot` and `verifyError`. Existing `okAt` proves snapshot success only; never backfill it as verification. The next real successful check establishes verification.
- `LIFE_STATE_DIR/jobs/<job>.json` is new machine health: cadence, timeout, pid, pending start, independent success/failure and consecutive failures. No owner memory migration; missing is unknown.
- `LIFE_STATE_DIR/release-steps.json` is the sole host runner's atomic cursor/completion journal. B-MIGRATION owns registered ids, component transforms, all-service cutover barrier and replay safety.
- Runtime `SERVICES` adds `chat-sync`, whose run command takes `chat-sync.lock`. Explicit portal proof and double-puppet commands stay outside that service hold.
- Internal status ids `reminders`/`check` become `todo-list`/`decision`. Preserve the external `capture.lastTriage` key, Fact checks wording, backend `reminders` and voice REST/stored `transcriber` contracts.
- Voice status drops the unused `recorded` field. Installed-helper startup prepares voice secrets before any CLI dispatch; worktrees never mint them at startup.
- `read_chat_page` adds optional `resume`: the newest keyset cursor even at the current head. Existing `earlier` and `later` meanings stay unchanged.

Regression registration after merge: `agents-now-shows-only-heard-wakes` (`host/agents/agents-now.test.ts`), `voice-off-staleness-reindex` (`host/watcher/watch-index.test.ts`), `nightly-voice-naming-without-lifelog` (`host/night/processing-steps.test.ts`), `voice-token-minted-before-first-read` (`host/platform/host-boundaries.test.ts`), `host-restic-restore-copy` (`host/backups/restic-copy.test.ts`). Register in the owner's case store only after the fixes land, never from this worktree.
