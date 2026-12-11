# B-TOOLS-DOCS data changes

2026-12-11. No Life record, voice store, archive or live-data migration changes.

Release tooling keeps `<target>.rollbacks` and `<target>.rollback-alert` beside its existing state, resets them after verified success, and retains `<ota-public-dir>.previous` as the last complete phone feed. These are private release artifacts, created by the release tools at use; they require no owner-data backfill. Failed phone verification restores and probes that feed, without changing the app installed on a phone.
