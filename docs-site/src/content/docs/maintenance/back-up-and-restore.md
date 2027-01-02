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

Life runs a nightly encrypted backup of your memory, message archive, voice data and settings into a cloud folder you choose. Sign-in secrets, AI keys and rebuilt caches stay out of regular backups.

## Set up backup

1. Open **Settings → Computer → Backup** on your phone, then finish on your computer (you can also configure backup during initial setup).
2. Choose a cloud folder with no existing Life backup: iCloud Drive, Google Drive or OneDrive on Mac; OneDrive or Google Drive on Windows.
3. Pair your phone so it stores the recovery key for you. An iPhone stores the key in iCloud Keychain when iCloud Keychain is on. An Android phone stores it on that phone alone, so save a copy somewhere else.

> **Warning:** Without the recovery key, a backup cannot be opened.

## What is backed up

| Backed up (encrypted) | Left out |
| --- | --- |
| Memory, people, matters and local version history | Sign-in secrets, kept website sign-ins, connection tokens, AI keys and plugin secrets |
| Message archive, saved screen words and attachments | Running agents' state and AI sign-ins |
| In a separate voice backup: voice archive, transcripts, voiceprints and available recordings | Rebuilt caches, search indexes and temporary files |
| Settings, agent notes and project work folders | Inside project folders: `.git`, `.env*`, `node_modules` and `.cache` |

The main Life backup includes the voice feed Life has read, while recordings go into a separate voice backup. Even a complete voice backup can lack audio that was missing when it ran.

### Verification, retention and cold packs

- **Integrity check**: Life verifies 5% of stored data before marking a snapshot complete. A failed check keeps that snapshot out of restore.
- **Retention**: weekly cleanup keeps 14 daily, 8 weekly and 24 monthly complete snapshots for Life and for voice separately.
- **Cold packs**: some older original recordings go into separate backups called **cold packs**. They have no scheduled expiry, and moving to a new computer does not bring them over automatically.

## Export

Life has no export to other apps. Your memory is stored as text files on your computer, which you can copy directly. See [Memory files](../reference/memory-files.md).

## Restore from a backup

> **Warning:** Restoring a backup can bring back items you deleted from memory after Life created that snapshot. Choose the newest verified copy that includes your changes. See [Deletion and retention](../privacy-and-security/deletion-and-retention.md).

1. Install Life and choose your backup folder.
2. Enter your recovery key if the field is empty. On a Mac, you can also try **Use key from iCloud Keychain**.
3. Let setup restore the newest complete daily snapshot available for each part (restoring an older snapshot requires the command line).
4. After restoring, sign back in to your AI provider, messaging networks, Google, 1Password and paired devices.

To transfer Life to another computer instead of restoring in place, see [Move to a new computer](move-to-a-new-computer.md).

## Privacy and security

- Reads: Memory, archive, voice store, settings and project work folders.
- Stored: Encrypted backup files in your cloud folder, and the recovery key on your computer and each phone you pair (plus iCloud Keychain on an iPhone with iCloud Keychain on).
- Leaves your computer: Encrypted backup blocks go to your cloud storage provider, which cannot read them without the recovery key.
- Who approves: You start backup from your paired phone over the private link, or from the computer's command line.
- Turn it off: Turn off backup or delete the backup folder in your cloud storage.
- Limits: Deleted memory items stay in older backups until those snapshots expire or you delete the folder. Non-`.env` secrets in project work folders are backed up.

## Next steps

- [Move to a new computer](move-to-a-new-computer.md): transfer Life to another Mac or Windows PC
- [Encrypted backup and computer move](../how-its-built/privacy/backup-and-move.md): technical details on snapshot format and encryption
- [Memory files](../reference/memory-files.md): locate and copy your plain-text memory files
