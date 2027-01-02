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

Deleting something from Life's memory hides the confirmed records whenever Life reads memory. It does not erase the original item in its source app, Life's local archive, the Git version history, or your backups.

## Delete from memory

Ask Life to delete something. Life lists the matching records it found and hides them once you confirm that list. If any matching record changes before you confirm, Life generates a fresh list first.

A connected assistant can preview and request a deletion (directly or through Ask Life); Life sends a card for you to confirm in the Life app on your phone or Mac within 10 minutes. A line you told Life directly can only be removed from your phone.

Once confirmed:

- Life hides the selected records and the copies listed for deletion.
- Life hides selected instructions and clears selected conversation entries shortly afterward.
- Life attempts to remove linked to-dos; if that fails, they remain in your to-do app.

> **Note:** Matches listed as retained remain readable. Even when the words match exactly, deleting a saved line can leave an instruction in effect and the original conversation visible. An offline device may also display old content until it refreshes, and a deletion list can miss a copy worded differently. Search again afterward to confirm.

## What remains

| Copy | How to remove it |
| --- | --- |
| Original message, email, note, or photo | Delete it in its own app |
| Life's archive of messages and past recordings on your computer | No option yet |
| New pendant recordings | Open **Settings → Pendant → Recording privacy**; see [Choose what Life keeps](../voice-and-recordings/record-and-replay.md#choose-what-life-keeps) |
| Older versions of memory on your computer | No option yet |
| Copies already sent to another service | Check that service's deletion and retention options |
| Encrypted backups | Daily Life and voice backups rotate separately; older audio saved separately in cold packs has no scheduled expiry |

Deleting from memory cannot recall an earlier AI request; the [provider’s retention policy](what-leaves-your-computer.md) still applies.

Restoring a backup made before a deletion can bring the deleted records back, so choose the newest verified backup that includes your changes. For each of Life and voice, weekly cleanup retains 14 daily, 8 weekly, and 24 monthly complete snapshots. An interrupted backup or a backup created for a computer move can remain longer.

## Messages deleted in another app

Life copies messages from linked networks about every 5 seconds. If someone deletes a message in WhatsApp, Telegram, LINE, Instagram, Messenger, or LinkedIn after it reaches your computer, your local copy remains. A message deleted before it reaches your computer is not captured.

## Hide or turn off a source

Open **Settings → Privacy → Data sources** and choose a source.

| Choice | What happens |
| --- | --- |
| **In memory** | Life reads the source and uses it in memory |
| **Hidden from memory** | Life still reads and processes the source, but excludes it from memory results |
| **Off** | Life stops reading the source; what it already knows stays unless you also hide it |

## Imports and temporary files

- **Imported assistant chats**: ChatGPT and Claude imports remain as conversation files on your computer, and your original `.zip` file stays where you saved it.
- **Attachments**: Life deletes attachment copies after a successful send. After a failed send, copies can remain for up to 7 days.

## Next steps

- [Back up and restore](../maintenance/back-up-and-restore.md): manage encrypted backups and choose a snapshot to restore
- [Storage and encryption](storage-and-encryption.md): inspect where archives, imports, and backups are stored on disk
- [What leaves your computer](what-leaves-your-computer.md): review external AI provider retention policies
