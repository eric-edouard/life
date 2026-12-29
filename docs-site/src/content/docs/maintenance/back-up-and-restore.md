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
3. Save the recovery key somewhere other than your computer. On iPhone, it can also sync to iCloud Keychain when iCloud Keychain is on.

Without the recovery key, a backup cannot be opened.

## What is backed up, and what is not

| Backed up (encrypted) | Left out |
| --- | --- |
| Memory, people, matters and local version history | Sign-in secrets, connection tokens, AI keys and plugin secrets |
| Message archive, saved screen words and attachments | Running agents' state and AI sign-ins |
| Voice archive, transcripts, voiceprints and recordings | Rebuilt caches, search indexes and temporary files |
| Settings, agent notes and project work folders | Inside project folders: `.git`, `.env*`, `node_modules` and `.cache` |

Life keeps 14 daily, 8 weekly and 24 monthly complete snapshots and checks 5% of the stored data before marking a backup complete. A backup whose check fails is never offered for restore. Backups of original voice recordings are kept without a time limit.

## Export

Life has no export to other apps. Your memory is stored as text files on your computer, which you can copy. See [Memory files](../reference/memory-files.md).

## Restore

A backup can bring back items you deleted from memory after Life made that backup. See [Deletion and retention](../privacy-and-security/deletion-and-retention.md).

Install Life, choose your backup folder and enter your recovery key. On a Mac, setup can take the key from iCloud Keychain. Setup restores the newest complete backup. Restoring an older one needs the command line. After restoring, sign back in to your AI provider, messaging networks, Google, 1Password and paired devices. To move to a new computer, see [Move to a new computer](move-to-a-new-computer.md).

## Privacy and security

- Reads: Memory, archive, voice store, settings and project work folders.
- Stored: Encrypted backup files in your cloud folder, and the recovery key on your computer (plus iCloud Keychain if started from an iPhone with iCloud Keychain on).
- Leaves your computer: Encrypted backup blocks go to your cloud storage provider, which cannot read them without the recovery key.
- Who approves: You start backup from your paired phone over the private link, or from the computer's command line.
- Turn it off: Turn off backup or delete the backup folder in your cloud storage.
- Limits: Deleted memory items stay in older backups until those snapshots expire or you delete the folder. Non-`.env` secrets in project work folders are backed up.

How it works: [Encrypted backup and computer move](../how-its-built/privacy/backup-and-move.md).

Next: [Move to a new computer](move-to-a-new-computer.md).
