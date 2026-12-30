---
title: Deletion and retention
description: What memory deletion hides, what stays on disk and in backups, and how to hide or stop a source.
code:
  - apps/server/src/memory/delete-from-memory.ts
  - apps/server/src/memory/deletion-targets.ts
  - apps/server/src/memory/corrections/**
  - apps/server/src/host/acts/deletion-door.ts
  - apps/server/src/host/backups/backup.ts
  - apps/server/src/host/backups/restore.ts
  - apps/server/src/core/restic.ts
---

Deleting something from Life’s memory hides the records you confirm when Life reads memory. It does not erase the original, Life's archive, the version history or your backups.

## Delete from memory

Ask Life to delete something. It lists the records it found, and deletes them once that list is confirmed. If they changed in between, it lists them again. A connected assistant can preview and ask for a deletion (directly or through Ask Life), and Life sends a card for you to confirm in the Life app on your phone or Mac within 10 minutes. A line you told Life directly can only be removed from your phone.

After that:

- Life hides the selected records and the copies listed for deletion.
- Life hides selected instructions and clears selected conversation entries shortly afterwards.
- Life tries to remove linked to-dos. If that fails, they stay in your to-do app.

A match listed as retained stays readable. Even if the words match exactly, deleting a saved line can leave an instruction in effect and the original conversation visible.

An offline device can still show the old content until it refreshes. The list can miss a copy worded differently. Search for it again afterwards.

## What remains

| Copy | How to remove it |
| --- | --- |
| The original message, email, note or photo | Delete it in its own app |
| Life's archive of messages and past recordings on your computer | No option yet |
| New pendant recordings | **Settings** → **Pendant** → **Recording privacy**. See [Choose what Life keeps](../voice-and-recordings/record-and-replay.md#choose-what-life-keeps) |
| Older versions of the memory on your computer | No option yet |
| Copies already sent to another service | Check that service’s deletion and retention options |
| Encrypted backups | Daily Life and voice backups rotate separately. Older audio saved separately in cold packs has no scheduled expiry. |

Deleting from memory cannot recall an earlier AI request. The [provider’s retention policy](what-leaves-your-computer.md) still applies.

Restoring a backup made before you deleted something can bring it back. Choose the newest verified backup that includes your changes.

For each of Life and voice, weekly cleanup keeps 14 daily, 8 weekly and 24 monthly complete snapshots. An interrupted backup, or one made for a computer move, can stay longer.

## Messages deleted in another app

Life copies messages from linked networks about every 5 seconds. If someone deletes a message in WhatsApp, Telegram, LINE, Instagram, Messenger or LinkedIn after it reached your computer, your copy stays. A message deleted before it reached your computer is lost.

## Hide or turn off a source

Open **Settings**, **Privacy**, **Data sources** and choose a source.

| Choice | What happens |
| --- | --- |
| **In memory** | Life reads it and uses it |
| **Hidden from memory** | Life still reads and processes it, but leaves it out of memory results |
| **Off** | Life stops reading it. What it already knows stays, unless you also hide it |

## Imports and temporary files

- ChatGPT and Claude imports stay as conversation files on your computer. Your original `.zip` stays where you saved it.
- Life removes attachment copies after a send. After a failed one, they can stay for 7 days.

Next: [Back up and restore](../maintenance/back-up-and-restore.md).
