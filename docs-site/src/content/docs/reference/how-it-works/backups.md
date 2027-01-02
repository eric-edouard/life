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

Encrypts a daily copy of Life on the computer, stores it in a folder the owner chose, and restores it elsewhere.

The backup is optional and off until the owner chooses a folder during setup or starts a backup from an iPhone. The folder usually belongs to a cloud drive, such as iCloud Drive. Life encrypts everything before writing it there, so the cloud company stores files it cannot read.

The key is made on the computer. Life keeps a copy on that computer, and does not put it in the backup. Each phone the owner pairs gets the key by itself and keeps it: an iPhone in Keychain, which can sync it through iCloud Keychain, and an Android phone on that phone alone; the owner can show it again after authenticating. Setup shows the key only when backup is on and no phone will keep it. Without a saved copy of the key, nobody can open the backup.

The memory and the voice recordings are saved by two separate runs into the same encrypted backup. The daily backup leaves out sign-in keys, so a restored computer must sign in and pair again.

The same backup moves Life to another computer. “Move to another computer…” in the Life menu makes a last backup and stops Life there, and setup on the new computer restores it. The two computers never need to be on at the same time. Going back to an older daily backup still needs commands.

## Steps

1. **Backup folder selection** (You): Chooses a cloud folder during setup or starts backup from an iPhone. Without a choice, there is no outside backup.

   On a Mac, setup offers iCloud Drive, Google Drive and OneDrive when they are installed. On Windows, it offers OneDrive and Google Drive. The first one found is preselected. Another folder can be chosen with a command.

   The cloud drive's own program uploads the files. Life only writes to the folder.

2. **Backup key** (Stored on your computer): Creates a random key on the computer. The paired phone keeps it, or the owner saves it.

   The key is made from 32 random bytes. Life stores it in a file that only the owner's computer account may read, because the daily run needs it.

   Setup pairs a phone next, and each phone the owner pairs gets the key by itself and keeps it: an iPhone in Keychain (with optional iCloud Keychain sync), an Android phone on that phone alone. Either can show it again after authenticating. If the owner chooses to pair later, or the phone was paired before phones kept the key, setup shows the key until the owner chooses “I saved it”. The key is not in the backup itself, and the developer has no copy.

3. **Daily memory staging** (Computer): Copies the memory, settings, agent work and saved chats to a temporary folder, once a day.

   The run starts after the nightly work, or from 09:00 if there was none. It tries up to 3 times a day. The memory is copied under its lock, and each database as one consistent file, so that no half-written change is saved.

   The copy includes the memory with its version history, the settings, the agent service, the project work folders, attached files, and the archive of chats, deleted messages and old notes.

   A list called the manifest records the size and SHA-256 digest of every file, and the number of lines and rows. The restore compares with this list.

4. **Excluded files** (Computer): Leaves out sign-in keys, the backup key and anything that can be built again. Lists what is missing.

   The sign-ins of messaging networks, kept website sign-ins, AI providers and paired devices are not saved. Neither are search indexes, caches, the embedded agent server's folder or the copies made before an update.

   The records of what Life already read are included, so that a restored computer does not read or report the same things again.

   In project folders, files named “.env”, the Git history and downloaded packages are left out. A secret written in any other project file is included.

   A project file that cannot be read is left out and named in the manifest. It does not stop the rest.

5. **Local encryption** (Computer): Encrypts the copies with the backup key before anything is written to the chosen folder.

   Life uses restic, an open-source backup program included in the app. It splits the files into parts, stores only new parts, and encrypts them. A daily backup is therefore complete without storing everything again.

   If restic could not read one of the files, the result is marked as partial. A partial backup is never counted as a good one.

6. **Encrypted snapshots** (Outside service): Stores dated snapshots that can only be opened with the key. The cloud drive uploads them.

   A snapshot is the state of Life on one day. The cloud company can see that files exist, their size and when they change, but not their content.

   Words the owner deletes from Life can remain in older snapshots until those are removed. See [Deletion and correction](deletion.md).

7. **Backup verification** (Computer): Reads back 5% of the stored data before marking a memory or voice backup `complete`, and reports a problem.

   The check opens the backup with the key and verifies a part of the encrypted data. Only a backup that passes is tagged `complete`; if it fails, it is never offered for restore and the last backup that passed remains the known good one.

   The daily report warns when there has been no good backup for 48 hours.

8. **Restore on new host** (Computer): Opens a complete snapshot with the key, checks every file, and fills an empty installation.

   Setup finds the backup folder and asks for the key. The owner can enter the recovery key or, on a Mac, try **Use key from iCloud Keychain**. It shows the progress, then a list of what came over and what the owner must connect again. If the backup names another computer as active, it must be stopped first, unless the owner says it is gone. Every verified backup records the active computer in `active-host.json` beside the backup folder.

   Life compares every digest and count with the manifest, and converts old formats on a copy. Only then does it move everything into place. If one check fails, the computer returns to its earlier state. The voice recordings are restored in the same run.

   An installation that is in use is refused. A computer that was stopped for a move can take Life back. See [App updates](updates.md).

9. **Account reconnection** (You): Connects the AI provider, the messaging networks, the iPhone and other apps to the restored computer.

   The sign-ins of the AI provider and the messaging networks were not in the backup. The phone scans a code on the new computer and keeps its old pairing until the new one works.

   After a move, the web address and the access of paired assistants come over. After a restore from a daily backup, they do not.

   Only one computer should run Life at a time. When a new computer takes over and updates `active-host.json` in the shared backup folder, the old computer detects the takeover once the folder syncs and stops acting (sends, agents and writes). See [Assistant access](assistant-access.md).

## Other paths

- **iPhone recording upload** (Phone): Sends the original recording files and a daily copy of the app's database to the paired computer.

   The iPhone sends them only on Wi-Fi or while charging, and the digest of each file is checked. They are kept as a copy of the phone and do not go through transcription again.

   The iPhone app can also create a ZIP file by hand. Restoring it creates a new library beside the current one, which is not changed.

- **Voice backup staging** (Voice server): Prepares the voice database and its audio in a separate daily run, and checks every audio file.

   The voice server is a separate program with its own data. It uses the same backup and the same key. Each audio file is compared with the digest recorded when it arrived.

   Without a backup folder, the voice server still keeps the last 7 daily copies of its database. They are on the same disk as the originals, so they do not help if the computer is lost. See [Recording transcription](transcription.md).

- **Snapshot retention** (Computer): Keeps 14 daily, 8 weekly and 24 monthly snapshots, and removes the others on Sundays.

   The memory and the voice recordings are counted separately. Removal follows only a complete backup, so a series of failed runs does not remove the last good one.

- **Audio tiering** (Voice server): Makes older speech files smaller, and removes old raw audio from the computer after it is safely stored.

   Speech audio is compressed again after 30 days and after 90 days, if the program ffmpeg is on the computer. Raw audio older than 30 days first goes to a permanent snapshot.

   The local raw files are removed only after that snapshot is found in the backup. It is never removed by the retention rule. Without a configured backup, the raw audio stays on the computer.

- **Source host parking** (Computer): Stops Life's programs, makes a last backup of memory and recordings, and keeps this computer inactive.

   The paired phone is told first, and shows that Life is moving. If the backup fails, the programs start again and nothing has changed.

   A separate encrypted snapshot, made only for a move, holds the right to take over the web address for 14 days, the access of paired assistants and the OpenRouter key. The daily backup never contains these.

   The owner can resume on the old computer until another one has taken over. This also cancels the transfer of the web address.

Privacy and security: [Back up and restore](../../maintenance/back-up-and-restore.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
