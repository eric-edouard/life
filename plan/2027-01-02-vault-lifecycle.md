# Vault lifecycle and reliable sign-in [DRAFTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/vault-lifecycle

Resolve the independent Vault audit across all apps and the host. Use synthetic data only. No live conversion, deletion, new agent powers or unattended second factors. Preserve local offline access and separate message, backup and website credentials.

## Milestones

- [ ] Lifecycle · Owner phone or Mac only, atomic POST /vault/items/replace {expected: CodeSaves|null, replacement: CodeSaves} under the existing lock and Move fences. Compare full snapshots including order and ciphertext. Bound input to two snapshots plus framing, output to 8 MiB. Reject stale, malformed, unauthorized, oversized and unavailable state. Replacement contains freshly sealed live records only, no deletion history. New clients use this exact snapshot write for every change, never replay deltas. Authenticate and validate all prior records including deletion markers before compacting, preserve unsupported cards and duplicates. Remove superseded item delta writes, leave message saves untouched. Old clients fail closed. Verify near-full deletion, concurrency, retries, move/restore.
- [ ] Devices · iPhone, Mac and Android support explicit rotation with old key and confirmed new key, destructive reset only after fresh device authentication and explicit loss warning and confirmation bound to current snapshot. Never reset local items. Keep both keys available to owner before publishing, resolve lost responses by reread. Use versioned grouped checksummed recovery text, HKDF-separated ID and encryption keys on new enrollment and rotation, shared per-platform primitives and cross-client vectors. Existing v1 readable and writable until deliberate rotation. Optional device-authenticated key retention scoped to pairing and vault, clear on unpair, lock on background, handle denial and invalidation. Android unlock once per sync for new items via shared wrapped key, reuse imported batch keys per operation and safely consolidate existing keys with explicit consent and atomic rollback. Keep individual fill checks. Align duplicate actions. Verify IDN, IPv6, expired card matching and mixed imports before fixing actual differences.
- [ ] Host · Trace actual agent filesystem permissions. Protect provider credentials and retained profiles from same-account reads with OS-backed protection and process isolation where supported. Fail closed on missing protection, preserve existing data until owner-authorized conversion with recovery. Test synthetic access, denial, revoke, restart and Windows behavior. Consolidate equivalent owner route guards and fix platform wording.
- [ ] Sign-in · Handle hidden menus, modern forms and redirects without weakening exact credential origin or account checks. Require explicit owner approval for additional origins and uncertain account handoff. No cookie or HTTP success alone. Offer owner-confirmed provider OTP on the active bound challenge only. Give authorized workers scoped kept-origin discovery for the requested site without account listings, sessions or secrets, preserve read-only and refusal boundaries. Cover wrong accounts, malicious origins, lockout, stale challenges, disconnected providers, alternate sites and roles. Update tool help and docs.
- [ ] Verify · Regression tests, UI inspection, static CI, independent strict review, publish and blind intent verification on main including migrations, cleanup and tool comprehension. Repair confirmed misses and recheck.

## Outcome

Next action is independent review of these decisions and verification coverage.
