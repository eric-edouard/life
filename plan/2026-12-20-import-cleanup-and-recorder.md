# Keep imports private to each run and correct recorder status [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/whole-repo-quality-audit-1

Only the three shortlisted audit fixes. No change to stored formats, live data or pairing.

## Milestones

- [x] Restore · Stage Life data, state and archive and Voice audio and SQLite in fresh disposable directories beside their destinations. Remove fixed-name recursive cleanup. Preserve parents on fresh installs, locks, checks, rename order and recovery. Test existing siblings on success and refusal, including missing input, and normal round trips.
- [x] Android · Return whether an upload actually confirmed a batch. Only a successful cycle with a confirmation advances Last upload. Extend the loopback test for failed, successful and empty cycles and build debug.
- [x] Voice · Replace identical pause and finish writes with one update. Keep state in the caller and run intelligence and rolling tests.
- [x] Landing · Record the local evidence for review. Delivery is verified separately on main.

## Outcome

The two importers left unrelated files intact and a local Restic snapshot restored into an empty installation. All 82 focused server tests passed. Android confirmed a batch, then reported no upload on an empty queue. Seven focused Android tests and the debug build passed. Two unrelated LifeWireTest assertions on card options and failure wording failed in the full Android run. No Windows host or Android device was exercised.
