# Resume backups after a dead local restic process [IMPLEMENTING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/restic-local-stale

Life and Voice must recover from a dead process blocking even the first config read. Keep other computers' locks and live local owners regardless of age. Normal restic unlock can remove old foreign locks. Never use a repository-wide unlock, force, or bypass locking for backup work.

## Milestones

- [x] Recovery · Share one command wrapper in server core for daily Life and Voice (config, backup, check, tag, snapshots, retention including prune) and Voice cold packs. Only exit 11 without timeout can retry. Preserve normal command limits, fail on timeout without replay and recover a leftover lock on subsequent contention. Replace Voice's broad timeout unlock and text retry. Leave read-only setup checks, Move and restore alone. Stop Life before staging on unresolved config contention.
- [x] Ownership · For a local filesystem repository only, inspect at most eight full 64-hex lock filenames in a real locks directory. Use the same binary and credentials to read each via cat lock ID --no-lock with a short shared deadline. Require valid metadata, exact OS hostname and valid positive PID with signal zero proving ESRCH. Skip live, reused, foreign, inaccessible, malformed or uncertain owners. Before unlinking only that immutable lock, recheck directory identity, regular bounded file and SHA-256 of encrypted bytes against the exact ID restic read. Never touch data or snapshots. Retry the original locked command once after recovery, preserving errors if inspection fails. No settings, migration, permission or credential changes.
- [ ] Proof · Exercise a killed real restic owner and active contention on a disposable fixture, synthetic stale exclusive config in both callers, JSON and plain failures, maintenance, foreign and live locks, malformed or replaced files, timeouts, partial and persistent failures. Verify existing qualification, cleanup and restore safeguards. Check both supported hosts where available.
