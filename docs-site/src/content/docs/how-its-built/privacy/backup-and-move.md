---
title: Encrypted backup and computer move
description: How Life encrypts daily backups, verifies snapshots, and transfers an active installation to another host.
code:
  - apps/server/src/host/backups/**
  - apps/voice-server/src/backup/**
  - apps/server/src/memory/derived-stores.ts
---

Life encrypts memory, settings, chat archives, agent work and voice recordings on the host before writing them to a cloud folder. The encryption key stays outside that folder and is supplied by the owner on the target host during a restore. A computer move also writes a small unencrypted lease file that identifies the active host without names or secrets.

<!-- visual: backup-and-move -->

## Snapshots

All snapshots go into one [restic](https://restic.net) repository at `Life backup/restic` inside the folder the owner chose.

| Snapshot | Written by | Contents |
| --- | --- | --- |
| `life` | Nightly process, once a day | Memory with Git history, settings, chat archive, agent work |
| `voice` | Voice server, daily | Voice database and audio |
| `move-handoff` | Planned move only | Web address transfer voucher, paired assistant access, OpenRouter key |

The `life` snapshot includes a `manifest.json` with the size and SHA-256 digest of every file. It lists the sign-ins that were excluded, never their values.

## Encryption key

The key is 32 random bytes stored in `backup.key`, readable only by the owner's OS account. Life never writes it to the backup repository. The owner saves a separate copy, or iCloud Keychain stores it when backup is enabled from an iPhone. If the host is lost and no copy of the key exists, the backup cannot be decrypted.

## Schedule, verification and limits

- The backup runs after the nightly processing, or from 09:00, with up to 3 attempts per day.
- An unreadable project file is skipped and listed. If the backup is partial, the snapshot is not marked `complete`. A restore uses the newest `complete` snapshot.
- Each complete `life` snapshot is followed by a verification read of 5% of the repository; the `voice` run performs this check on Sundays. A failed check is recorded, while the snapshot remains marked `complete`.
- Life retains 14 daily, 8 weekly and 24 monthly `life` snapshots, and the same retention for `voice`.
- A restore requires an empty installation or one stopped for a move. Any mismatched digest or file count aborts the restore without modifying files.

## Active host lease

A planned move writes `move-parked.json` on the old host to keep its processes stopped, and writes `active-host.json` beside the repository. Once the new host marks itself active in `active-host.json`, the old host refuses to resume.

`active-host.json` exists only after a first move or restore. Before that, setup cannot detect that another host is still running Life, and a running host does not poll the file, so the owner must stop it.

## In the code

- `apps/server/src/host/backups/export.ts`: included and excluded files
- `apps/server/src/host/backups/backup.ts`: daily snapshot and verification check
- `apps/server/src/host/backups/move.ts` and `move-restore.ts`: stop, resume and restore
- `apps/server/src/host/backups/move-lease.ts`: active host lease
- `apps/server/src/memory/derived-stores.ts`: rebuilt indexes

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Back up and restore](../../maintenance/back-up-and-restore.md#privacy-and-security) and [Move to a new computer](../../maintenance/move-to-a-new-computer.md#privacy-and-security).

More detail: [Encrypted backups and restore](../../reference/how-it-works/backups.md). To do it: [Move to a new computer](../../maintenance/move-to-a-new-computer.md).
