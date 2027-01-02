---
title: Correct, hide or delete
description: Correcting facts, hiding sources or items, deleting records from memory, and what remains on disk.
code:
  - apps/server/src/host/acts/deletion-door.ts
  - apps/server/src/host/acts/pending-deletions.ts
  - apps/server/src/host/http/tools/memory-correction-tools.ts
  - apps/server/src/memory/corrections/**
  - apps/server/src/memory/delete-from-memory.ts
---

You can correct a fact, hide a source or item, or delete a record from memory. These changes update what Life reads and shows without modifying original files on disk or in other apps.

## Correct or save a fact

Tell Ask Life when something is wrong, outdated, done, or belongs to someone else. Life records your correction so future reads and rebuilds follow it. You can also tell Life a fact directly to save it in your own words.

## Hide a source, person, chat or matter

Hiding removes an item from memory reads while keeping it reversible:

- **Source**: Open **Settings → Privacy → Data sources**, pick a source, and choose **Hidden from memory**. Life keeps reading and archiving the source, but memory reads leave it out.
- **Person, chat, or matter**: Hide it from its row or page, and restore it later in **Settings → Privacy → Hidden**.

## Delete from memory

Ask Life to delete a fact, message, recording, instruction, or phrase:

1. Life shows a preview of the matched records.
2. Confirm the preview. If matching records changed in between, Life shows a fresh preview first.
3. Life hides the matched records, derived summaries, matching instructions, and Ask Life lines, and tries to remove linked to-dos.

> **Note:** Removing a line you saved directly in your own words requires your phone. When a connected assistant requests a deletion, you confirm the deletion card in the Life app on your phone or Mac within 10 minutes.

## What stays on disk

Deleting from memory hides records from Life rather than erasing source files. It does not remove:

- Original messages, emails, notes, or photos in their apps
- Life's archive, older memory history, or encrypted backups
- To-dos that your task app refuses to remove

For full retention behavior, see [Deletion and retention](../privacy-and-security/deletion-and-retention.md).

## Privacy and security

- Reads: Records you ask to correct or delete, plus linked summaries and to-dos.
- Stored: Corrections and deletion markers stay on your computer. Phrase cuts store positions and a hash, not the removed words.
- Leaves your computer: Life may ask your task app to remove linked to-dos. If one cannot be removed, a notification on your computer says how many are left, and the report it saves names them. If you removed a saved line on your phone, your phone says so too. Asking through Ask Life or a connected assistant sends your request to that AI provider.
- Who approves: You. You confirm a deletion in Life or through Ask Life. A connected assistant can correct memory, preview a deletion and ask for one, and you confirm the deletion card in the Life app on your phone or Mac within 10 minutes.
- Turn it off: Unhide sources in **Settings → Privacy → Data sources**, or unhide items in **Settings → Privacy → Hidden**.
- Limits: Deletion hides items rather than erasing them, and search can miss copies worded differently. Hiding a source does not stop capture or archiving.

## Next steps

- [Matters](../matters-and-plans/matters.md): see how Life tracks open follow-through from incoming activity
- [Memory deletion](../how-its-built/privacy/deleting-a-memory.md): read how Life stores deletion markers and filters memory reads
- [Deletion and retention](../privacy-and-security/deletion-and-retention.md): review what stays on disk and how long backups keep data
