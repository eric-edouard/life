# Resume backups after a dead local restic process [DONE]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/restic-move-recovery

Life and Voice must recover from a dead process blocking even the first config read. Keep other computers' locks and live local owners regardless of age. Normal restic unlock can remove old foreign locks. Never use a repository-wide unlock, force, or bypass locking for backup work.

## Milestones

- [x] Recovery · Share one command wrapper in server core for daily Life and Voice (config, backup, check, tag, snapshots, retention including prune) and Voice cold packs. Only exit 11 without timeout can retry. Preserve normal command limits, fail on timeout without replay and recover a leftover lock on subsequent contention. Replace Voice's broad timeout unlock and text retry. Keep setup read-only. Stop Life before staging on unresolved config contention.
- [x] Ownership · For a local filesystem repository only, inspect at most eight full 64-hex lock filenames in a real locks directory. Use the same binary and credentials to read each via cat lock ID --no-lock with a short shared deadline. Require valid metadata, exact OS hostname and valid positive PID with signal zero proving ESRCH. Skip live, reused, foreign, inaccessible, malformed or uncertain owners. Before unlinking only that immutable lock, recheck directory identity, regular bounded file and SHA-256 of encrypted bytes against the exact ID restic read. Never touch data or snapshots. Retry the original locked command once after recovery, preserving errors if inspection fails. No settings, migration, permission or credential changes.
- [x] Proof · Exercise a killed real restic owner and active contention on a disposable fixture, synthetic stale exclusive config in both callers, JSON and plain failures, maintenance, foreign and live locks, malformed or replaced files, timeouts, partial and persistent failures. Verify existing qualification, cleanup and restore safeguards. Check both supported hosts where available.
- [x] Move · Check local config in setup without touching locks. Keep Move preflight, Voice, handoff and restore locked and apply the same recovery after the lease check. Preserve offline Resume.

## Outcome

On a disposable Mac repository, restic 0.19.1 refused both plain and JSON config reads with exit 11 while a check held the exclusive lock. The lock remained while the process was alive. After it was killed, each case recovered with one locked retry.
[Hosted checks](https://github.com/eric-edouard/life/actions/runs/52731034455) passed the shared guard and 21 host backup tests on Windows and Linux, plus both Voice tests on Linux. Those checks simulate restic responses. No installed repository was used.

On a disposable Mac repository the read-only local config check accepted the right key and rejected a wrong key while leaving an active exclusive lock intact. Synthetic Move tests covered dead and live owners at preflight and dead owners during restore config and unpack.
