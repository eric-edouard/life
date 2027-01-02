---
title: "Encrypted backups and restore"
description: "Encrypts a daily copy of Life on the computer, stores it in a folder the owner chose, and restores it elsewhere."
code:
  - docs/SECURITY.md
  - apps/ios/Kit/Sources/Export/Backup.swift
  - apps/ios/Kit/Sources/Export/Restore.swift
  - apps/ios/Kit/Sources/Upload/Uploader+Backup.swift
  - apps/ios/Life/Connection/HostMoveBanner.swift
  - apps/ios/Life/Export/BackupStore.swift
  - apps/mac/Sources/LifeApp/SetupSteps/BackupStep.swift
  - apps/mac/Sources/LifeApp/SetupSteps/MoveStep.swift
  - apps/server/src/core/host-lease.ts
  - apps/server/src/core/restic-locks.ts
  - apps/server/src/host/backups/backup.ts
  - apps/server/src/host/backups/export.ts
  - apps/server/src/host/backups/import-data.ts
  - apps/server/src/host/backups/move-handoff.ts
  - apps/server/src/host/backups/move-lease.ts
  - apps/server/src/host/backups/move-phone-notify.ts
  - apps/server/src/host/backups/move-restore.ts
  - apps/server/src/host/backups/move.ts
  - apps/server/src/host/backups/restore.ts
  - apps/server/src/host/night/nightly.ts
  - apps/server/src/host/platform/backup-mac.ts
  - apps/server/src/host/platform/backup-windows.ts
  - apps/server/src/host/windows/setup-server.ts
  - apps/server/src/memory/runs/schedule.ts
  - apps/voice-server/src/backup/archive-copy.ts
  - apps/voice-server/src/backup/backup.ts
  - apps/voice-server/src/backup/export-hashes.ts
  - apps/voice-server/src/backup/export.ts
  - apps/voice-server/src/backup/restic.ts
  - apps/voice-server/src/backup/tiering.ts
  - docs/use/move.md
---

Backups are optional and stay off until the owner picks a folder during setup or starts a backup from an iPhone. Typically that folder belongs to a cloud drive such as iCloud Drive; Life encrypts every file locally before writing to it, so the cloud provider stores only data it cannot read.

Memory and voice recordings are backed up by two separate daily runs into the same encrypted repository. Daily backups exclude sign-in keys, so a restored host must sign in and pair again. The same mechanism also moves Life to a new computer via **Move to another computer…** in the Life menu, making one final backup, stopping the old host, and restoring on the new one without both computers needing to be online together. Rolling back to an older daily snapshot still requires commands.

> **Warning:** The backup key is never stored inside the backup, and Life's developer has no copy. Each paired phone automatically keeps the key (iPhone in Keychain, with optional iCloud Keychain sync; Android on that phone alone), and setup displays it if no phone will keep it. Without a saved copy of the key, nobody can open the backup.

## What is included and excluded

| Included in daily backups | Excluded from daily backups |
| --- | --- |
| Memory and its version history, settings, agent service data, project work folders, attached files, archive of chats, deleted messages, and old notes | Sign-ins for messaging networks, kept website sign-ins, AI providers, and paired devices |
| Records of what Life already read (so a restored host does not re-read or re-report) | The backup key itself |
| Voice database and audio (via the voice server's separate daily run) | Search indexes, caches, embedded agent server folder, pre-update copies |
| Other files in project folders (note: any secret written outside `.env` is included) | `.env` files, Git history, and downloaded packages inside project folders |

An unreadable project file is skipped and named in the manifest rather than blocking the rest of the backup.

## Backup and restore flow

1. **Choose a backup folder** (You): Picks a cloud folder during setup or starts backup from an iPhone.

   On macOS, setup offers installed iCloud Drive, Google Drive, and OneDrive; on Windows, it offers OneDrive and Google Drive, preselecting the first one found. Another folder can be set by command. Life writes only to the folder, and the cloud drive's own program uploads the files.

2. **Generate and distribute the backup key** (Stored on your computer): Creates a 32-byte random key on the computer and shares it with paired phones.

   The host stores the key in a file readable only by the owner's computer account so daily runs can use it. Each phone paired with Life receives the key automatically (iPhone in Keychain, with optional iCloud Keychain sync; Android on that phone alone) and can display it again after authenticating.

   If the owner chooses to pair later, or paired before phones kept the key, setup displays the key until the owner selects **I saved it**.

3. **Stage daily memory** (Computer): Copies memory, settings, agent work, and saved chats into a temporary staging folder once a day.

   After nightly work finishes (or from 09:00 if none ran), the host stages a daily copy up to 3 times a day. It copies memory under its lock and each database as one consistent file so no half-written state is saved. It also writes a manifest recording every file's size, SHA-256 digest, line count, and row count for restore verification.

4. **Filter excluded files** (Computer): Omits sign-in keys, the backup key, rebuildable artifacts, and excluded project files.

   Host code leaves out sign-in keys, the backup key, rebuildable artifacts, and `.env`, Git history, and downloaded packages in project folders (see [What is included and excluded](#what-is-included-and-excluded)).

5. **Encrypt locally with restic** (Computer): Splits files into chunks and encrypts them with the backup key before writing to the chosen folder.

   Life runs its bundled copy of `restic` (an open-source backup tool) to store only new chunks and encrypt everything locally. If `restic` cannot read a file, the backup is marked partial and never counts as a good backup.

6. **Store encrypted snapshots** (Outside service): Saves dated snapshots that can only be opened with the key while the cloud drive uploads them.

   Each dated snapshot captures one day's state. The cloud provider sees that files exist, their sizes, and when they change, never their contents. Words deleted from Life can remain in older snapshots until those snapshots are pruned. See [Deletion and correction](deletion.md).

7. **Verify before marking complete** (Computer): Reads back 5% of stored encrypted data with the key before tagging a backup `complete`.

   Only a backup that passes verification is tagged `complete`. A failed backup is never offered for restore, and the last passing backup remains the known good one. The daily report warns if 48 hours pass without a good backup.

8. **Restore on a new host** (Computer): Opens a complete snapshot with the recovery key, checks every file, and populates an empty installation.

   Setup locates the backup folder and asks for the recovery key (or, on a Mac, lets the owner try **Use key from iCloud Keychain**), then shows progress followed by what came over and what must be reconnected. Every verified backup records the active computer in `active-host.json` beside the backup folder; if another computer is listed as active, it must be stopped first unless the owner says it is gone.

   Life verifies every digest and count against the manifest, converts old formats on a copy, and moves everything into place (restoring voice recordings in the same run), rolling back to its prior state if any check fails. An installation already in use is refused, though a computer parked for a move can take Life back. See [App updates](updates.md).

9. **Reconnect accounts** (You): Connects the AI provider, messaging networks, phone, and other apps to the restored computer.

   Because sign-ins are excluded from daily backups, the owner reconnects the AI provider and messaging networks, and scans a pairing code on the new host with the phone (which keeps its old pairing until the new one succeeds). A planned move carries over the web address and paired assistant access; a restore from a daily backup does not.

   Only one computer should run Life at a time. Once the new host updates `active-host.json` and the folder syncs, the old computer detects the takeover and stops acting (sends, agents, and writes). See [Assistant access](assistant-access.md).

## Voice backups, retention, and host moves

- **iPhone recording upload** (Phone): Sends original recording files and a daily copy of the iPhone app's database to the paired host.

  Uploads run only on Wi-Fi or while charging, verifying each file's digest. These are kept as a phone backup and are not transcribed again. The iPhone app can also export a manual ZIP; restoring it creates a separate library beside the current one without altering it.

- **Voice backup staging** (Voice server): Runs a separate daily backup of the voice database and audio into the same repository with the same key.

  The voice server verifies every audio file against its arrival digest. Without a configured backup folder, the voice server still keeps the last 7 daily copies of its database on the same disk (which does not protect against computer loss). See [Recording transcription](transcription.md).

- **Snapshot retention** (Computer): Keeps 14 daily, 8 weekly, and 24 monthly snapshots and prunes older ones on Sundays.

  Retention counts are tracked separately for memory and voice. Pruning runs only after a `complete` backup so repeated failures never delete the last good snapshot.

- **Audio tiering** (Voice server): Re-compresses older speech audio and removes local raw files once they are safely backed up.

  If `ffmpeg` is present, the voice server re-compresses speech audio after 30 days and 90 days. Raw audio older than 30 days is copied to a permanent snapshot exempt from retention rules, and local raw files are removed only after that snapshot is verified in the backup. Without a configured backup, raw audio stays on the computer.

- **Source host parking (Move to another computer)** (Computer): Stops Life's programs, makes one final backup of memory and recordings, and leaves the old host inactive.

  Life notifies the paired phone first (which shows that Life is moving) and restarts its programs unchanged if the backup fails. A separate move-only encrypted snapshot, never included in daily backups, holds the right to take over the web address for 14 days, paired assistant access, and the OpenRouter key.

  The owner can resume on the old host until another computer takes over, which cancels the web address transfer.

See also: [Back up and restore](../../maintenance/back-up-and-restore.md#privacy-and-security) for privacy and security details, or [How it works](../how-it-works.md).
