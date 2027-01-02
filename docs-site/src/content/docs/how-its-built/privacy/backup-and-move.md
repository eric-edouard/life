---
title: Encrypted backup and computer move
description: How Life encrypts daily backups, verifies snapshots, and transfers an active installation to another host.
code:
  - apps/server/src/core/host-lease.ts
  - apps/server/src/host/backups/**
  - apps/voice-server/src/backup/**
  - apps/server/src/memory/derived-stores.ts
---

Life encrypts memory, settings, chat archives, agent work, and voice recordings on the host before writing them to a cloud-synced folder. The encryption key stays outside that folder, and the owner supplies it on the target computer during a restore or move. To prevent two computers from acting at once, Life also writes a small unencrypted lease file that identifies the active host without names or secrets.

<!-- visual: backup-and-move -->

## Snapshots

Life writes all snapshots into a single [restic](https://restic.net) repository at `Life backup/restic` inside the folder the owner chose.

| Snapshot | Written by | Contents |
| --- | --- | --- |
| `life` | Nightly process, once a day | Memory with Git history, settings, chat archive, agent work |
| `voice` | Voice server, daily | Voice database and audio |
| `move-handoff` | Planned move only | Web address transfer voucher, paired assistant access, OpenRouter key |

Each `life` snapshot includes a `manifest.json` containing the size and SHA-256 digest of every backed-up file. It lists which sign-ins were excluded, never their values.

## Encryption key

Life generates 32 random bytes and stores them in `backup.key`, readable only by the owner's OS account. Life never writes this key into the backup repository.

Each paired phone stores a copy automatically: an iPhone stores it in Keychain (with optional iCloud Keychain sync), and an Android phone stores it in local Keystore. During setup, Life displays the key when backup is enabled and no paired phone will keep a copy.

> **Warning:** If the host is lost and no copy of `backup.key` exists on a paired phone or in the owner's records, the backup cannot be decrypted.

## Schedule, verification, and limits

- **Schedule**: Backups run after nightly processing, or from 09:00, with up to 3 attempts per day.
- **Partial backups**: Life skips and lists any unreadable project file. A partial backup is never tagged `complete`, and a restore always selects the newest `complete` snapshot.
- **Integrity checks**: Before tagging a `life` or `voice` snapshot `complete`, Life verifies it by reading back 5% of the repository. A snapshot that fails verification is never tagged `complete` and never offered for restore; Life records the failure while the previous verified snapshot remains the known good one.
- **Retention**: Life keeps 14 daily, 8 weekly, and 24 monthly `life` snapshots, and applies the same retention policy to `voice`.
- **Restore safety**: A restore requires an empty installation or one stopped for a move. A move unpacks inside Life's own folder, never in the system temporary folder. Any mismatched digest or file count aborts the restore without modifying files.

## Active host lease

Every verified backup, move, and restore writes `active-host.json` beside the local repository, and a planned move writes `move-parked.json` on the old host so its processes stay stopped.

Running hosts check `active-host.json` across the watcher, supervisors, agent turns, sends, nightly runs, and backups. When another computer takes over and marks itself active in `active-host.json`, the first computer parks itself locally (`move-parked.json`) and stops acting as soon as the cloud backup folder syncs.

## In the code

- `apps/server/src/core/host-lease.ts`: active host lease and takeover check
- `apps/server/src/host/backups/export.ts`: included and excluded files
- `apps/server/src/host/backups/backup.ts`: daily snapshot and verification check
- `apps/server/src/host/backups/move.ts` and `move-restore.ts`: stop, resume, and restore
- `apps/server/src/host/backups/move-lease.ts`: move gates and lease re-exports
- `apps/server/src/memory/derived-stores.ts`: rebuilt indexes

## Next steps

- [Back up and restore](../../maintenance/back-up-and-restore.md#privacy-and-security): what backups read, store, and send, and how to turn them off
- [Move to a new computer](../../maintenance/move-to-a-new-computer.md): step-by-step guide and [privacy summary](../../maintenance/move-to-a-new-computer.md#privacy-and-security) for transferring Life
- [Encrypted backups and restore reference](../../reference/how-it-works/backups.md): full snapshot layout and restore checks
