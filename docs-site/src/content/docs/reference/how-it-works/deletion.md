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

Hides what the owner deletes everywhere in Life, by adding one record. The original words stay in the source app, archive and backups.

The owner can remove a message, a whole conversation, a fact or a few words from what Life knows. Life then stops showing it, searching it and using it. The owner can also correct a fact, or hide a whole source.

Life's memory logs are append-only, though generated files can be replaced as they are rebuilt. One deletion can also concern many other records: the message, the facts taken from it, a matter, a to-do item, a summary. Editing them one by one could miss some. Life therefore adds a single record that says what is deleted, and every part of Life that reads memory applies it.

This is not an erasure of the original. The words remain in the app they came from, in Life's message archive, in the recordings, and in the history and backups of the data folder. No part of Life removes them there.

Nothing is deleted without a preview first. The owner can preview and confirm an ordinary deletion in Life or through Ask Life. A connected assistant can preview and ask (directly or through Ask Life), and the owner confirms the card in the Life app on a phone or Mac within 10 minutes. Only the owner's phone can remove a line saved directly, and a request from a paired agent is refused.

## Steps

1. **Deletion request** (You): The owner names what to remove: a conversation, a message, a fact, a file, a matter, or some words in a line.

   The request is made in a conversation with Life. One request can name up to 200 records and 50 passages of words. If only a few words are private, such as an address, those words can be cut out while the rest of the message stays.

2. **Impact preview** (Computer): Finds everything made from the chosen words, and lists what will disappear. Nothing is written yet.

   From a message, Life follows the links to its facts, then to matters, owner requests, to-do items, situations and other texts written from them. It also finds later reactions that repeat the message.

   When only some words are cut, other records may merely contain the same words. Life lists them as staying, so that the owner can include them too.

3. **Digest confirmation** (Computer): The deletion must carry a code calculated from the exact list. If the list has changed, a new preview is needed.

   New messages can arrive between the preview and the confirmation. The code makes sure that what is deleted is exactly what was shown. If it does not match, nothing is written.

4. **Deletion record** (Stored on your computer): Adds one line that says what is deleted. For words that were cut, it stores their position and a fingerprint, not the words.

   If the line contained the deleted words, the deletion itself would keep them in memory. The fingerprint is enough to check later that the text at that position is still the same.

   Asking twice for the same deletion adds nothing. Right after the line is written, open owner requests about the content are withdrawn, and Life tries to remove linked to-do items. A to-do can remain. A notification on the computer then says how many are left, and a saved report names them. If a saved line was removed on the phone, the phone says so too.

5. **Read-time filtering** (Computer): Readers apply the deletion record to hide deleted items and blank cut words; generated files may be rebuilt.

   Because the rule is applied when something is read, it takes effect across screens, tools and agents without editing logs, and generated files are replaced as Life rebuilds them.

   Words are blanked only if the text at that position still matches the fingerprint. An offline phone learns about the deletion when it reconnects.

6. **Derived text invalidation** (Computer): Hides summaries that were written from the deleted words, until a new version is written without them.

   This covers situations, episode texts, writing styles, monthly histories and the record of a day. The deletion names each text that had been given the words, because code cannot tell which of its sentences came from them.

   A page is made of separate lines with sources, so only the lines that rest on a deleted fact are left out. See [Page and situation generation](pages.md).

7. **Day and index rebuild** (Computer): Rebuilds the affected days and the search index without the deleted content.

   This normally starts right after the deletion. If another program is writing to memory, the owner is told that it will be done in the next nightly run. What is deleted is already hidden in the meantime.

8. **Retained copies** (Stored on your computer): The words stay in the source app, the archive, the recordings, the history of the data folder and the backups.

   Life keeps these copies so that an error, a lost disk or a mistaken deletion does not destroy the owner's past. They are on the owner's computer and in the backup place the owner chose.

   Someone with access to those files could still find the words. To erase them completely, the owner must also delete them in the source app and in each of these places. See [Encrypted backups and restore](backups.md).

## Other paths

- **Fact correction** (You): The owner can say that a fact is wrong, unimportant or over, or that someone is another person.

   A wrong or unimportant fact is hidden. A fact that is over stays as history. When the owner says who someone is, all earlier facts follow without being read again.

   The owner's words are stored with the correction. They are shown to the model that writes summaries, so that it does not repeat the mistake. See [Page and situation generation](pages.md).

- **Hidden source** (You): The owner can hide a whole source from memory. Life goes on collecting it, and showing it again takes effect at once.

   No source is hidden by default. A hidden source is left out of days, search, people, facts and matters. It is still read and archived, which is what makes the choice reversible.

   This is weaker than a deletion. A summary written earlier may still mention the source, and its chats and emails can still be opened directly.

- **Sender-side deletion** (Outside service): Another person deletes or edits a message in a chat app. This is not a deletion in Life.

   The app removes the text on the owner's devices. Life learns that the message was deleted, but keeps what it had already received.

- **Message archive** (Stored on your computer): Every 5 seconds, copies new messages of connected chat networks to the owner's computer, with their later versions.

   A message that its sender deleted keeps its text. An edited message shows its last version. On a Mac, earlier versions of Apple Notes are kept as well.

   A message can be lost if it was deleted before it reached the computer, or if Life was off while more than 500 messages arrived in one chat. iMessage is not copied: Life reads it where Apple stores it. Life's code never deletes this archive. See [Message collection](messages-in.md).

Privacy and security: [Correct, hide or delete](../../memory/correct-hide-or-delete.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
