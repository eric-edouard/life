# B-HOST data changes

2026-12-10. Handoff to B-MIGRATION; nothing applied from this worktree.

- `backup.json` adds optional `verifiedAt`, `verifiedSnapshot` and `verifyError`. Existing `okAt` proves snapshot success only; never backfill it as verification. The next real successful check establishes verification.
- `LIFE_STATE_DIR/jobs/<job>.json` is new machine health: cadence, timeout, pid, pending start, independent success/failure and consecutive failures. Only declared jobs are read; missing is unknown. Healthy sub-minute ticks and event/index slices stay in memory; their files change on health transitions, failure-loop threshold or a real overrun. Their timestamps are the last persisted transition, not a heartbeat. Timeout budgets are independent of cadence: nightly 8 h, backup 6 h, watcher poll 5 min and chat sync poll 2 min; these warnings never release a guard. No owner memory migration.
- `LIFE_STATE_DIR/release-steps.json` is the sole host runner's atomic cursor/completion journal. B-MIGRATION owns registered ids, component transforms, all-service cutover barrier and replay safety.
- Runtime `SERVICES` adds `chat-sync`, whose run command takes `chat-sync.lock`. Explicit portal proof and double-puppet commands stay outside that service hold.
- Internal status ids `reminders`/`check` become `todo-list`/`decision`. Preserve the external `capture.lastTriage` key, Fact checks wording, backend `reminders` and voice REST/stored `transcriber` contracts.
- Voice status drops the unused `recorded` field. Installed-helper startup prepares voice secrets before any CLI dispatch; worktrees never mint them at startup.
- `read_chat_page` adds optional `resume`: the newest keyset cursor even at the current head. Existing `earlier` and `later` meanings stay unchanged.

Regression registration after merge: `agents-now-shows-only-heard-wakes` (`host/agents/agents-now.test.ts`), `voice-off-staleness-reindex` (`host/watcher/watch-index.test.ts`), `nightly-voice-naming-without-lifelog` (`host/night/processing-steps.test.ts`), `voice-token-minted-before-first-read` (`host/platform/host-boundaries.test.ts`), `host-restic-restore-copy` (`host/backups/restic-copy.test.ts`). Register in the owner's case store only after the fixes land, never from this worktree.
