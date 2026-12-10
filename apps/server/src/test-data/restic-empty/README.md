# Empty encrypted restic fixture

Made-up repository with no snapshots or data. Password: `made-up-restore-password`.
The key's public metadata uses `test`, `made-up-host` and 2026-12-01. Production backup and restore tests copy this
fixture and run real restic against that copy, avoiding a fresh KDF calibration in every test. The repository's key
is synthetic test data, never a user's key. Keep first-run `restic init` ordering in the deterministic backup test.
