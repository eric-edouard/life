---
title: Back up and restore
description: Configure nightly encrypted cloud backups, see what is included and restore from a backup.
code:
  - apps/server/src/host/backups/backup.ts
  - apps/server/src/host/backups/export.ts
  - apps/server/src/host/backups/restore.ts
  - apps/server/src/host/commands/backup-command.ts
  - apps/server/src/host/platform/backup-mac.ts
  - apps/server/src/host/platform/backup-windows.ts
  - apps/mac/Sources/LifeApp/SetupSteps/BackupStep.swift
  - apps/voice-server/src/backup/**
---

Life runs a nightly encrypted backup of your memory, message archive, voice data and settings into a cloud folder you choose. Sign-in secrets, AI keys and caches stay out of regular backups.

## Set up backup

1. Open **Settings**, **Computer**, **Backup** on your phone, then finish on your computer. You can also do it during setup.
2. Pick a cloud folder with no Life backup: iCloud Drive, Google Drive or OneDrive on Mac; OneDrive or Google Drive on Windows.
3. Pair your phone, and it keeps the recovery key for you. An iPhone keeps it in iCloud Keychain when that is on. An Android phone keeps it on that phone alone, so also save it somewhere else.

Without the recovery key, a backup cannot be opened.

## What is backed up, and what is not

| Backed up (encrypted) | Left out |
| --- | --- |
| Memory, people, matters and local version history | Sign-in secrets, kept website sign-ins, connection tokens, AI keys and plugin secrets |
| Message archive, saved screen words and attachments | Running agents' state and AI sign-ins |
| In a separate voice backup, the voice archive, transcripts, voiceprints and available recordings | Rebuilt caches, search indexes and temporary files |
| Settings, agent notes and project work folders | Inside project folders: `.git`, `.env*`, `node_modules` and `.cache` |

The main Life backup includes the voice feed Life has read. Recordings go in a separate voice backup. Even a complete voice backup can lack audio that was missing when it ran.

Life checks 5% of stored data before marking a snapshot complete. A failed check keeps that snapshot out of restore. Weekly cleanup keeps 14 daily, 8 weekly and 24 monthly complete snapshots for Life and for voice separately.

Some older original recordings go into separate backups called **cold packs**. These have no scheduled expiry. Moving to a new computer does not automatically bring them over.

## Export

Life has no export to other apps. Your memory is stored as text files on your computer, which you can copy. See [Memory files](../reference/memory-files.md).

## Restore

A backup can bring back items you deleted from memory after Life made that backup. Choose the newest verified copy that includes your changes. See [Deletion and retention](../privacy-and-security/deletion-and-retention.md).

Install Life and choose your backup folder. If the field is empty, enter your recovery key. On a Mac, you can also try **Use key from iCloud Keychain**. Setup uses the newest complete daily snapshot available for each part. Restoring an older one needs the command line. After restoring, sign back in to your AI provider, messaging networks, Google, 1Password and paired devices. To move to a new computer, see [Move to a new computer](move-to-a-new-computer.md).

## Privacy and security

- Reads: Memory, archive, voice store, settings and project work folders.
- Stored: Encrypted backup files in your cloud folder, and the recovery key on your computer and each phone you pair (plus iCloud Keychain on an iPhone with iCloud Keychain on).
- Leaves your computer: Encrypted backup blocks go to your cloud storage provider, which cannot read them without the recovery key.
- Who approves: You start backup from your paired phone over the private link, or from the computer's command line.
- Turn it off: Turn off backup or delete the backup folder in your cloud storage.
- Limits: Deleted memory items stay in older backups until those snapshots expire or you delete the folder. Non-`.env` secrets in project work folders are backed up.

How it works: [Encrypted backup and computer move](../how-its-built/privacy/backup-and-move.md).

Next: [Move to a new computer](move-to-a-new-computer.md).
