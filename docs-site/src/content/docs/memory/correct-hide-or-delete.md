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

You can correct a fact, hide a source or person, or delete an item from memory. Corrections and deletions change what Life reads and shows, not original files on disk or in other apps.

## Correct or save a fact

Tell Ask Life when something is wrong, outdated, done, or belongs to someone else. Life records your correction so future reads and rebuilds follow it. You can also tell Life a fact directly to save it in your own words.

## Hide a source, person, chat or matter

- Source: open **Settings**, **Privacy**, **Data sources**, pick a source and choose **Hidden from memory**. Life keeps reading and archiving it, but memory reads leave it out. Showing it again is reversible.
- Person, chat or matter: hide it from its row or page, and restore it in **Settings**, **Privacy**, **Hidden**.

## Delete from memory

Ask Life to delete a fact, message, recording, instruction or phrase.

1. Life shows a preview of matched records.
2. Confirm the preview. If records changed in between, Life previews again.
3. Life hides matched records, derived summaries, matching instructions and Ask Life lines, and tries to remove linked to-dos.

Removing a line you saved directly in your own words requires your phone.

## What stays on disk

Deleting from memory does not erase original messages, emails, notes or photos in their apps, Life's archive, older memory history, encrypted backups, or to-dos your task app refuses to remove. See [Deletion and retention](../privacy-and-security/deletion-and-retention.md).

## Privacy and security

- Reads: Records you ask to correct or delete, plus linked summaries and to-dos.
- Stored: Corrections and deletion markers stay on your computer. Phrase cuts store positions and a hash, not the removed words.
- Leaves your computer: Life may ask your task app to remove linked to-dos. If one cannot be removed, a notification on your computer says how many are left, and the report it saves names them. If you removed a saved line on your phone, your phone says so too. Asking through Ask Life or a connected assistant sends your request to that AI provider.
- Who approves: You. You confirm a deletion in Life or through Ask Life. A connected assistant can correct memory, preview a deletion and ask for one, and you confirm the deletion card in the Life app on your phone or Mac within 10 minutes.
- Turn it off: Unhide sources in **Settings**, **Privacy**, **Data sources**, or unhide items in **Settings**, **Privacy**, **Hidden**.
- Limits: Deletion hides items rather than erasing them, and search can miss copies worded differently. Hiding a source does not stop capture or archiving.

How it works: [Memory deletion](../how-its-built/privacy/deleting-a-memory.md).

Next: [Matters](../matters-and-plans/matters.md).
