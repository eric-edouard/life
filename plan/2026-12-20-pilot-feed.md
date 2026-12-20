# Publish external TestFlight availability [IMPLEMENTED]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/automatic-pilot-build

Replace scheduled agent work with a deterministic release pipeline step. Apple's approval can
arrive after upload. The trusted production promoter on the signing Mac starts an independent,
bounded check on its periodic tick, throttled to hourly. No changes to upload or tester access.
Resolve the configured iPhone app and its single external group, read all linked build IDs and
verify valid, unexpired, externally testing builds with Apple. Pick the newest UTC build.
On ambiguity or failed reads keep the prior record. Confirm a change twice before writing.
Publish just build and UTC expiry, or {} for confirmed withdrawal, via normal fast-forward git
push to a dedicated single-file pilot-ios branch. Never push main or production. Reject unexpected
trees and racing writes. No change means no commit. Move the host's fixed raw GitHub path there,
retain the same privacy and cache limits. No public release yet contains the reader.
Retire the T3 schedule and seed the feed with the reviewed writer. Recurring execution begins once
the code reaches trusted production. No manual promotion or release.

## Milestones
- [x] Trace the recurring release worker and publication safeguards
- [x] Implement deterministic external TestFlight synchronization and remove the T3 schedule
- [ ] Verify, review and land

Test internal exclusion, pagination, expiry, withdrawal, errors and conflicting snapshots.
Exercise initial, unchanged and changed writes against a disposable remote, then compare the
real Apple result with the public feed. Check scheduling, timeout and isolation from promotion.
