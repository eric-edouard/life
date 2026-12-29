# Protect host storage and recovery [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/host-storage-credentials
PRs: #6584 merged

Preserve unattended sign-in, pairing, backup, move, restore, history and plain text editing on both hosts. No deployment, live writes, new data transfer or conversion approval. Use synthetic fixtures only.

## Milestones

- [ ] Inventory · Trace credential readers, data, caches, logs, temporary files, snapshot and recovery boundaries. Give isolation and deletion owners the limits.
- [ ] Private writes · core/secret.ts writes private siblings before rename or hard link. Reserve exclusively before writing, clean up only our own sibling on ordinary write, mode, link and rename failures. Preserve original errors, successful files and concurrent winner semantics. Exercise failed publication, concurrent creation, replacement, permissions and unchanged bytes. No persistent format change. Rollback by reverting code. Document crash residue and Windows ACL limits in SECURITY.md.
- [ ] Disk readiness · Read-only paired app diagnostic for actual data, state, archive, voice, machine, staging and configured local backup volumes. Use fixed native tools and structured output, no secrets or paths in results. Require affirmative volume-specific evidence, distinguish unknown, suspended and off. Test missing tools, timeouts, redirects, separate mounts and partial protection. No startup dependency or automatic disk changes.
- [ ] Credential and storage prototype · Isolate OS-protected test credentials in disposable signed app and Windows test profile. Check cold and locked restart, identity changes, rotation, missing keys and restore without silent regeneration. Benchmark existing and protected workflows including SQLite journals, git and plain files. Prefer verified volume encryption where file wrapping breaks workflows. Verify synthetic backup, move, interrupted conversion, rollback and old snapshots. Hold migration and runtime integration until independent review of concrete design, owner approval and parity on both hosts.
- [ ] Delivery · Review each independent outcome, run focused tests and hosted checks, rebase and land cleared batches. Escalate unverified protections separately.

First review covers private writes and inventory. Re-review later designs before implementation.

## Review amendments

Prioritize daily staging as an independent outcome. Private writes stay held. On that batch only accept a valid linked winner, preserve publication errors, test exclusive collision, partial write, mode, cleanup, handle closure and export exclusion. Concurrent repair of already malformed keys remains separate.

- [x] Staging · Under backup.ts inBackupTurn only, recreate the existing dedicated staging root with mode 0700 after the existing reset. Keep only the manifest (paths, counts, hashes, timestamps remain sensitive) for reuse. After the stage completes, dispose the generated data, archive, state and notes directories in finally after the restic reader completes, before tag/status/lease decisions if practical. Never follow links. Existing failed-stage cleanup and next locked reset cover partial writes and interrupted runs. No background scavenger, no other roots. Surface cleanup failure without suppressing original failure or losing verified snapshot and lease information. Check both hosts, real restic round trip using pre-backup synthetic source counts, repeat cost and prior hash reuse, failed stage, failed restic, thrown execution, lock contention, old leftovers and move restore. No change to snapshot path, format, exports, move staging or rollback. Older code already reads just the manifest before discarding staging.
- [x] Historical restore · Prove A then synthetic correction B then restore A. Do not mix histories or change semantics. Report fresh-host limits and options for proven same-lineage recovery first.

### Staging review revision 2

Use the trusted machine parent and existing exclusive backup lock. Skip prior cache on linked root or non-regular manifest (lstat), remove the link alone on reset. Create a fresh private root, record device and inode, recheck real directory identity before each fixed child removal. Never traverse a substituted root. Use recursive rm on each child (unlink links, retry busy). No protection claim against malicious concurrent same-user replacement between syscalls. Test external sentinels behind root, manifest, and child links (junctions on Windows), and replacement during backup.

One finally around stage plus snapshot qualification, before status and lease decisions, cleans even when staging, restic or status fails. Remove partial manifest on failed stage too. Attempt remaining siblings independently. Use a constant local warning without paths or credentials if cleanup fails, best effort even if logging fails. Keep snapshot, move, lease and failure outcomes unchanged. Test combined stage and status errors, cleanup-only and combined failures, subsequent lock reacquisition and reset.

Exercise the real deletion preview, confirmation and matter reader on B. Verify restore refuses occupied B unchanged and a fresh reader on restored A sees the matter. No automatic replay.

## First batch evidence

On a synthetic Mac fixture, real restic backup, restore and backup on the recovered install passed. Five warm runs with a simulated partial snapshot had a 22 ms median both before and after cleanup. The repeat stage received the prior 70 manifest entries. These small fixtures cannot predict full archive latency. Failure, lock, substitution and targeted Move tests passed locally. The fresh reader saw the older matter again. The occupied host retained its newer deletion. No history overlay. Windows verification pending.

## Disk diagnostic and disposable credential trials

Branch: t3/storage-volume-readiness
PRs: #6584 covers staging only

- [ ] Volume diagnosis · Only the paired owner app requests a check on opening Privacy. No CLI, startup call, agent grant, new settings or writes. Keep backup readiness unchanged. Per named location, report only protected, off, suspended, partial, unavailable or unknown. Never report overall safety. Probe existing owner data, state, machine, archive, voice support and audio, daily staging, temp, process logs, embedded T3 and local backup repository roots. Report absent or inaccessible paths and unsupported systems as unavailable. Report network and ambiguous targets as unknown. Do not infer protection of nested mounts, file contents or authenticated sessions. Avoid opening a configured UNC or external service. No paths or native output in results or logs.
- [ ] Native evidence · macOS resolve each existing directory through df -P with cwd, require a local disk device, then diskutil info -plist and plutil JSON. Require both FileVault and EncryptionThisVolumeProper true. Windows use fixed powershellCommandOf with path data on stdin, Get-Volume -FilePath and match a single local drive by identity to Get-BitLockerVolume. Require FullyEncrypted plus ProtectionStatus On. Unknown on ambiguity, missing privileges, unsupported fields, timeout or failure. Test false positives, mixed volumes, redirection, partial and malformed output, privacy, app authorization, actual Mac fixture and hosted Windows. Add Windows staging tests to hosted coverage.
- [ ] Disposable credential trials · No production reader or writer changes. Use random synthetic canaries only. Windows hosted test via CurrentUser DPAPI, separate processes, no secrets in argv, stdout or artifacts. On macOS build a throwaway test app under an isolated build account, limited to a temporary keychain with no user search-list or default changes. Never write Life credentials or a login keychain. If isolation cannot be guaranteed, hold that test. Exercise process restart, locked access without interaction, wrong key or corruption, rotation, independent recovery and interrupted migration on synthetic copies. Record gaps for actual login, reboot, signed upgrades and fresh hardware. Never infer same-user isolation. No rollout or conversion. Remove disposable resources. Revert diagnostic and tests independently.

### Preflight revision

Reject UNC, device paths, nonabsolute or dot-segment targets first. Do not realpath or stat unverified targets. Windows queries local Get-Volume inventory first, permits only a single fixed drive letter, rejects mapped or missing drives before touching its path and walks components from the drive root, refusing every reparse point before entering it. Match BitLocker only on the confirmed drive. Mac reads the mount table locally first, requires the most specific covering mount to be a local APFS disk and rejects ambiguous output and automount paths. Walk from root with lstat, stopping before traversing any symlink, then confirm the current directory's device via df and diskutil. No attempted resolution of redirects. Test injected network mounts, mapped drives and links with failing guards. As with staging, this diagnostic cannot defend against concurrent malicious mount replacement. Do not inspect file contents or proactively visit nonlocal locations.

### App read amendment

Use read_storage_protection({}) on the existing connector, ownerAppOnly phoneOrMac, connector surface only. No ordinary connector, reads, agent or setup access. Use existing authorization for listing and direct calls and test both. No read_settings work, identifiers, path arguments, export, logs of results or new external destination. The Privacy view owner triggers it asynchronously when opened. Report platform, locations and status. Distinguish probe or location unavailable from inconclusive evidence (unknown), mixed known states, off, suspended and partial. Never aggregate protected when a listed root is unresolved. Existing backup check unchanged. No unlock requests, no changes to OS security. No claims of protecting all contents or preventing access by logged-in apps.


### Evidence and limits

The paired app access matrix and synthetic volume fixtures passed on macOS. A real workspace volume returned protected, a symlink unknown and a missing path unavailable. The Windows hosted disposable CurrentUser trial passed across new processes with no interaction, including interrupted replacement, corrupt and missing values and rollback. This proves neither a reboot nor access after losing a profile. No credential migration or permanent erasure. Restoring an older snapshot can restore content hidden later.
