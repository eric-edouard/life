---
title: "Deletion and correction"
description: "Hides what the owner deletes everywhere in Life, by adding one record. The original words stay in the source app, archive and backups."
code:
  - apps/server/src/core/settings.ts
  - apps/server/src/host/acts/deletion-door.ts
  - apps/server/src/host/acts/pending-deletions.ts
  - apps/server/src/host/backups/backup.ts
  - apps/server/src/host/http/tools/memory-correction-tools.ts
  - apps/server/src/host/processes/archive.ts
  - apps/server/src/memory/corrections/corrections.ts
  - apps/server/src/memory/corrections/deletions.ts
  - apps/server/src/memory/corrections/hidden-sources.ts
  - apps/server/src/memory/corrections/record-corrections.ts
  - apps/server/src/memory/corrections/status-folds.ts
  - apps/server/src/memory/delete-from-memory.ts
  - apps/server/src/memory/deletion-targets.ts
  - apps/server/src/memory/pages/situation-parts.ts
  - apps/server/src/memory/pages/situations.ts
  - apps/server/src/memory/search/index-rows.ts
  - apps/server/src/memory/search/index-writer.ts
  - apps/server/src/memory/store/commit-memory.ts
  - apps/server/src/memory/units/build-units.ts
  - apps/server/src/memory/units/read-units.ts
  - apps/server/src/records/correction.ts
  - apps/server/src/sources/archive/archive-store.ts
  - apps/server/src/sources/bridges/bridged-reads.ts
  - apps/server/src/sources/notes/notes.ts
  - apps/server/src/sources/whatsapp/whatsapp.ts
---

The owner can remove a message, an entire conversation, a fact, or specific words from what Life knows, stopping Life from displaying, searching, or using them. The owner can also correct a fact or hide a whole source.

Because Life's memory logs are append-only (while generated files are replaced as they rebuild) and a single message can feed into facts, matters, to-do items, and summaries, editing records one by one could miss references. Instead, Life appends one deletion record that every memory reader applies.

> **Warning:** Deleting in Life hides content everywhere inside Life, but does not erase the originals. Those words remain in the source app, Life's message archive, voice recordings, and the data folder's version history and backups.

Nothing is deleted without a preview first. The owner can preview and confirm an ordinary deletion in Life or through Ask Life. A connected assistant can preview and request a deletion (directly or via Ask Life), which sends a confirmation card to the owner's Life app on phone or Mac that expires in 10 minutes. Only the owner's phone can remove a line saved directly, and deletion requests from paired agents are refused.

## How a deletion runs

1. **Name what to delete** (You): Specifies a conversation, message, fact, file, matter, or specific passages of words to remove.

   Each request can cover up to 200 records and 50 word passages. Cutting only private words (such as an address) keeps the rest of the message intact.

2. **Generate an impact preview** (Computer): Traces downstream links from the target and lists everything that will disappear without writing anything yet.

   Host code follows messages to facts, then to matters, owner requests, to-do items, situations, derived texts, and later reactions that quote the message. When cutting words, Life also lists other records containing the same words as staying so the owner can include them if wanted.

3. **Confirm with a digest** (Computer): Requires a confirmation carrying a digest computed from the exact preview list.

   If new messages changed the impact list between preview and confirmation, nothing is written and a fresh preview is required.

4. **Write the deletion record** (Stored on your computer): Appends one line naming what is deleted, withdraws related requests, and cleans up linked to-do items.

   For cut words, host code stores their position and a fingerprint, never the deleted words themselves, so the deletion record cannot retain what was removed. Duplicate requests add nothing.

   Immediately afterwards, open owner requests about the content are withdrawn and Life attempts to remove linked to-do items. If any to-do remains, a notification on the computer reports how many are left and a saved report names them. Removing a saved line on the phone reports completion there as well.

5. **Filter at read time** (Computer): Applies the deletion record across every reader without editing append-only logs.

   Screens, tools, and agents all apply the deletion record, while generated files are replaced as Life rebuilds them. Cut words are blanked only if the text at that position still matches the fingerprint. An offline phone receives the deletion once it reconnects.

6. **Invalidate derived text** (Computer): Hides summaries built from deleted words until rebuilt without them.

   Situations, episode texts, writing styles, monthly histories, and day records are hidden because code cannot tell which sentences came from the removed text. Pages consist of individually cited lines, so only lines resting on deleted facts are omitted. See [Page and situation generation](pages.md).

7. **Rebuild affected days and the search index** (Computer): Rebuilds affected days and the search index without the deleted content.

   Rebuilding normally starts immediately after deletion. If another process is writing to memory, Life tells the owner the rebuild will run during the next nightly pass while keeping deleted content hidden in the meantime.

8. **Account for retained copies** (Stored on your computer): Leaves originals in the source app, message archive, recordings, data folder history, and backups.

   Keeping originals ensures an error, lost disk, or accidental deletion does not destroy the owner's past. Anyone with access to those files could still find the words; full erasure requires deleting them in the source app and each of those locations. See [Encrypted backups and restore](backups.md).

## Corrections, hidden sources, and the archive

- **Fact correction** (You): Marks a fact as wrong or unimportant (hiding it), marks it as over (keeping it as history), or identifies who someone is (so all earlier facts follow without re-reading).

  The owner's words are saved with the correction and shown to the summary model so it does not repeat the mistake. See [Page and situation generation](pages.md).

- **Hidden source** (You): Excludes a whole source from days, search, people, facts, and matters while Life keeps collecting and archiving it.

  No source is hidden by default, and unhiding takes effect immediately. This is weaker than a deletion: earlier summaries may still mention the source, and its chats and emails can still be opened directly.

- **Sender-side deletion** (Outside service): Notes when another person deletes or edits a message in a chat app while keeping what Life already received.

  The chat app removes or alters the message on the owner's devices, which is not a deletion in Life.

- **Message archive** (Stored on your computer): Copies new messages from connected chat networks, along with later versions, to the owner's computer every 5 seconds.

  Deleted messages retain their text, edited messages show their latest version, and on a Mac earlier versions of Apple Notes are kept as well.

  A message can be missed if deleted before reaching the computer or if Life was off while more than 500 messages arrived in one chat. iMessage is not copied (Life reads it where Apple stores it). Life's code never deletes this archive. See [Message collection](messages-in.md).

See also: [Correct, hide or delete](../../memory/correct-hide-or-delete.md#privacy-and-security) for privacy and security details, or [How it works](../how-it-works.md).
