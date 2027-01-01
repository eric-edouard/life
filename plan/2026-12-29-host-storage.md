# Protect host storage and recovery [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-30
Landed batches: #6584, #6598, #6608, #6615, #6619 and #6625

Preserve unattended sign-in, pairing, backup, move, restore, history and plain text editing on both hosts. No deployment, live writes, new data transfer or conversion approval. Use synthetic fixtures only.

## Milestones

- [x] Inventory · Trace credential readers, data, caches, logs, temporary files, snapshot and recovery boundaries. Give isolation and deletion owners the limits.
- [x] Private writes · core/secret.ts writes private siblings before rename or hard link. Reserve exclusively before writing, clean up only our own sibling on ordinary write, mode, link and rename failures. Preserve original errors, successful files and concurrent winner semantics. Exercise failed publication, concurrent creation, replacement, permissions and unchanged bytes. No persistent format change. Rollback by reverting code. Document crash residue and Windows ACL limits in SECURITY.md.
- [x] Disposable credential trials · Synthetic Windows CurrentUser DPAPI process restart, interrupted rotation, corrupt and missing data, and rollback passed. A disposable signed Mac test program using a private file keychain passed fresh process reads, locked denial, incorrect password refusal, staged rotation, explicit recovery and rollback. Neither trial establishes production app identity, reboot or fresh-account recovery, or isolation from other software in the same account. No runtime conversion.
- [x] Credential integration · Replaced by `plan/2026-12-31-encrypt-host-storage.md`, which encrypts the whole folder, credentials included. Its separate credential conversion is dropped. Preserve existing plain text workflows, Git history, SQLite journals, backup and Move. No permanent erasure, history replay or OS disk management.
- [ ] Delivery · Review each independent outcome, run focused tests and hosted checks, rebase and land cleared batches. Escalate unverified protections separately.

First review covers private writes and inventory. Re-review later designs before implementation.

## Review amendments

Prioritize daily staging as an independent outcome. Private writes passed separate plan review. On that batch only accept a valid linked winner, preserve publication errors, test exclusive collision, partial write, mode, cleanup, handle closure and export exclusion. Concurrent repair of already malformed keys remains separate.

- [x] Staging · Under backup.ts inBackupTurn only, recreate the existing dedicated staging root with mode 0700 after the existing reset. Keep only the manifest (paths, counts, hashes, timestamps remain sensitive) for reuse. After the stage completes, dispose the generated data, archive, state and notes directories in finally after the restic reader completes, before tag/status/lease decisions if practical. Never follow links. Existing failed-stage cleanup and next locked reset cover partial writes and interrupted runs. No background scavenger, no other roots. Surface cleanup failure without suppressing original failure or losing verified snapshot and lease information. Check both hosts, real restic round trip using pre-backup synthetic source counts, repeat cost and prior hash reuse, failed stage, failed restic, thrown execution, lock contention, old leftovers and move restore. No change to snapshot path, format, exports, move staging or rollback. Older code already reads just the manifest before discarding staging.
- [x] Historical restore · Prove A then synthetic correction B then restore A. Do not mix histories or change semantics. Report fresh-host limits and options for proven same-lineage recovery first.

### Staging review revision 2

Use the trusted machine parent and existing exclusive backup lock. Skip prior cache on linked root or non-regular manifest (lstat), remove the link alone on reset. Create a fresh private root, record device and inode, recheck real directory identity before each fixed child removal. Never traverse a substituted root. Use recursive rm on each child (unlink links, retry busy). No protection claim against malicious concurrent same-user replacement between syscalls. Test external sentinels behind root, manifest, and child links (junctions on Windows), and replacement during backup.

One finally around stage plus snapshot qualification, before status and lease decisions, cleans even when staging, restic or status fails. Remove partial manifest on failed stage too. Attempt remaining siblings independently. Use a constant local warning without paths or credentials if cleanup fails, best effort even if logging fails. Keep snapshot, move, lease and failure outcomes unchanged. Test combined stage and status errors, cleanup-only and combined failures, subsequent lock reacquisition and reset.

Exercise the real deletion preview, confirmation and matter reader on B. Verify restore refuses occupied B unchanged and a fresh reader on restored A sees the matter. No automatic replay.

## First batch evidence

On a synthetic Mac fixture, real restic backup, restore and backup on the recovered install passed. Five warm runs with a simulated partial snapshot had a 22 ms median both before and after cleanup. The repeat stage received the prior 70 manifest entries. These small fixtures cannot predict full archive latency. Failure, lock, substitution and targeted Move tests passed locally. The fresh reader saw the older matter again. The occupied host retained its newer deletion. No history overlay. Hosted Windows verification passed for staging and historical restore in #6608.

## Upgrade and recovery

Use the [shared upgrade matrix](2026-12-30-privacy-upgrade.md) for all supported generations and client orders.
These storage changes require no durable conversion. Preserve sign-in JSON, existing 64-hex machine secrets,
backup passwords, Android encrypted key records, host IDs, parked markers, leases and snapshot formats. Keep
the original repository and separate recovery key. An ordinary backup does not supply its own password.
No Keychain or DPAPI migration runs. Old and new clients use the same host contract.
Preserve informed model choices including non-ZDR, opt-outs and revocations. No global strict requirement or switch.

- **Existing and fresh hosts.** Compare first use, repeat use and restart. Reuse valid files unchanged. Verify
  private publication failures leave the destination intact. A failed stage resets on the next locked backup.
  Do not replace credentials during upgrade. Check Mac legacy commands and Windows file keys separately.
- **Move.** Fail before publishing a key, during claim and after claim before clearing the parked marker. On
  handled failure restore exact prior key bytes or remove the newly published file if none existed. Verify
  the local swap rolled back. Preserve a competing claim. After restart keep writers stopped on a parked
  host, refuse stale Resume and retry from the latest verified backup. A crash or failed rollback needs
  independent validation of local data, key and ownership before retry. Never blindly undo a lease.
- **Mixed versions.** A new host cannot add offline access to an old phone. Updated Android can reveal a
  saved key locally after device authentication even with an older offline host. Test denied and cancelled
  prompts, pairing replacement, unpaired recovery, reconnect and exactly one row. An older desktop or helper
  can still show the old takeover warning. Update the pair before retrying. Never infer permission from UI.
- **Rollback.** These file formats remain readable. An old binary lacks the new cleanup and ownership guards.
  Do not downgrade into an unfinished Move or across an incompatible release write. Repair forward with
  the original files and recovery key. Stop on lost access, failed key restoration or two active writers.

Synthetic [Windows backup](https://github.com/eric-edouard/life/actions/runs/52623946859) and
[Move](https://github.com/eric-edouard/life/actions/runs/52632800135) tests passed. Android unit tests passed
in [the debug build](https://github.com/eric-edouard/life/actions/runs/52634408120). The [offline rehearsal](https://github.com/eric-edouard/life/actions/runs/52637715524)
passed on Android after the cold-link fix. Settings home and Backup showed local recovery offline, with a single
row after reconnect.
The [Windows recovery rehearsal](https://github.com/eric-edouard/life/actions/runs/52641282827) passed 41
checks across Move, startup routing and setup. It skipped the Unix permission test. Exercise an interrupted
claim with matching snapshots and a wrong key, a timeout and a newer claim. Each must leave the computer
parked. A disposable local restic repository rejected the wrong file key despite a correct inherited password
and accepted the correct file key offline. Verify ordinary parked Resume without opening the repository.
These tests do not establish signed upgrade, unattended reboot or new-account key recovery.

## Host inventory and recovery boundaries

Both hosts use these storage classes. Paths below describe source defaults, not observations of an installation.

| Store | Contents and recovery |
| --- | --- |
| Owner data and archive | Plain text, imports, corrections, Git history, archive databases and media survive in snapshots. A read-time correction cannot change an older backup. External sources and their own caches have independent lifetimes. |
| State | Settings, event logs, agent records, materials, drafts, project files and notes can survive in exports. Watch feed projection and cursor are copied separately. SQLite stores use consistent copies, not loose journals. See `core/paths.ts` and `host/backups/export.ts` for the file inventory and exceptions. |
| Local state and machine | Derived indices, chat file cache, translations, upload and import scratch, send files, visuals, embedded T3 journals and provider homes have separate lifetimes. Process logs and bridge stores sit outside the filtered state copy. Project caches, Git folders and environment files are excluded by project rules. |
| Secrets | `core/secret.ts` names the backup, local, chat, push and Mac link keys, sign-in files, OAuth, bridge identities, forms, gog, 1Password, voice credentials, peers, plugin chat, plugin secrets and web address material. Ordinary exports exclude these locations. Move has its own encrypted handoff for eligible OAuth records, OpenRouter and a relay voucher. Expect pairing or sign-in again where needed. Keep a separately accessible recovery key before moving. |
| Scratch | Sign-in browser profiles, provider sign-in and model calls, plugins, 1Password, mail, pictures, attachments, voice notes, video posters, import unpacking, directory edits, temporary indices and Move staging can write to OS temp. Other scratch sits beside its destination, including private siblings, database journals, restore copies and migration backups. Treat failed cleanup, hash caches and staging manifests as sensitive. No general sweep. |

### Voice

The Life snapshot includes the watch feed projection and cursor, not the recording archive. When configured, Voice writes its own daily snapshot of archive.sqlite and present audio, including remaining raw packs. It excludes unfinished parts, redundant archive copies and the separate holding store. Missing audio can still be reported on a completed backup. Successful daily staging is removed. Failed staging may remain for retries.

Sunday retention selects complete daily snapshots separately per component, keeping 14 daily, 8 weekly and 24 monthly. This is not a deletion deadline. Eligible raw packs older than 30 days can be removed locally after a separate verified cold-packs snapshot. These snapshots have no scheduled expiry and Move's latest-complete daily selection does not automatically restore them. Without restic, local archive copies under audio/archive use the seven-date database policy per source. That policy does not rotate raw packs. See `core/restic.ts`, `host/backups/move.ts`, and the voice server's `backup/{backup,export,restic,tiering}.ts`.

### Private writes

Reserve each sibling exclusively, close before publication, and preserve the original error even if cleanup fails. A failed link accepts only a valid regular-file winner. An interrupted process or a failed unlink may leave plaintext. This does not address concurrent repair of already malformed keys or malicious same-account swaps. No format changes. Reverting the code does not require restoring or converting files.

### Command credentials and recovery

Setup writes a repository and a private key file. Move writes the same shape using the verified recovery key.
Neither creates a password command. Existing settings and backups can still carry one. The daily backup can
pass it to restic. The host target reader runs it only on Mac. Removing those readers now could lock out a backup.

No conversion is approved. Before retiring a command, identify who controls the credential. Never silently copy
a key out of an external manager or change its access policy. Keep that setup intact unless the owner explicitly
chooses a supported replacement. A blocked or unattended manager is no proof of an invalid key.

For an approved conversion, first verify access to an existing snapshot and an independent restore with the
old credential. Preserve the previous settings and key securely. Under the backup lock, stage the same key
privately, verify it opens the same repository and restores the snapshot, then publish the key before atomically
switching settings. Stop on a conflicting key. Before the switch the old source remains authoritative. After it,
verify the file on restart and on a fresh restore. Retry without replacing a working credential. On failure retain
both recovery options and repair forward without reverting newer data. Exercise older backup restores at that
same boundary before retiring readers. Never log the command, output or key.

### Move recovery key rollback

Move preserves secrets during the data swap. A failed lease write or unpark used to leave the incoming key with
the old data. Keep the prior file bytes in memory across those steps, refuse links and non-files, and roll back
the key before the data swap on failure. Exercise fresh and parked hosts, failed key rollback and retry with synthetic
fixtures. A failed unpark can leave the cloud lease on this computer. A crash or persistent write failure can prevent
local recovery. This assumes quiescent writers and does not defend against a same-user path swap. No stored format
change. Revert the code for rollback. Signed upgrades, reboot and OS-bound credential portability remain unverified.

### Restart after a failed unpark

The parked marker keeps writers stopped on restart even if its contents are damaged. Resume checks both snapshot
IDs on a local active lease. Restore checks the observed lease again before publishing the key, even with takeover.
Never undo a competing lease. Missing files still allow initial setup. These checks cover visible changes in one
repository, not concurrent claims after the last read or offline copies. Revert the code without changing stored data.
Desktop setup offers a normal retry for an active lease matching this machine’s existing ID. A missing or unreadable ID keeps the warning. Discovery never creates an ID or authorizes takeover.
