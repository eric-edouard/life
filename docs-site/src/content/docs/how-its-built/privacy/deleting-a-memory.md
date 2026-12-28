---
title: Deleting a memory
description: What does a deletion change, and which copies remain?
---

A deletion adds one record to Life's memory, and every read applies it. Stored lines are not edited, and the original words remain in several places.

<!-- visual: deleting-a-memory -->

## Preview and confirmation

`delete_from_memory` takes up to 200 record ids (`refs`) and 50 quotes to cut from inside a line (`cuts`). Without a valid `confirm`, it writes nothing and returns a preview: the records reached, the copies that stay, and a code.

The code is the first 16 hexadecimal characters of a SHA-256 digest over that exact set. The confirming call works the set out again. If the code differs, the caller gets a new preview.

The owner's own apps and the main session, on the owner's words, can call it. A registered agent is refused. A line saved directly with Life can only be deleted from the owner's phone.

## The record

Life appends one line of kind `deleted` to `memory/corrections.jsonl`:

| Field | Holds |
| --- | --- |
| `refs` | Ids that are hidden whole |
| `cuts` | For cut words: line id, start, end and a digest |
| `shown` | Generated texts that could contain the words |
| `oldHashes` | Hashes of the units as they were before |
| `said` | A digest of the request, never its words |

A cut applies only while the text at that position still matches its digest.

## What each read does

- **Message:** left out, or its cut words blanked.
- **Fact:** hidden when it cites a deleted line, or was read from a unit listed in `oldHashes`. Other facts from the same unit are hidden too, until a model reads it again. Finished chapters of voice recordings are an exception: their other facts stay visible.
- **Summary:** hidden until a version newer than the deletion exists.

Life then reads the affected days again and updates the index. If another process holds the memory lock, that work waits for the nightly run. The deletion already applies.

## Limits

- The words remain in the chat app, the message archive, recordings, the data folder's files and Git history, and backups. No code in Life removes them there.
- Copies worded differently may not be found. After a cut, other records containing the same words stay unless selected from the preview.
- A linked to-do item can stay if the to-do app refuses its removal. Life reports it.

## In the code

- `apps/server/src/memory/delete-from-memory.ts`: preview, code and the one write
- `apps/server/src/memory/corrections/deletions.ts`: how reads apply a deletion
- `apps/server/src/records/correction.ts`: the record
- `apps/server/src/host/acts/deletion-door.ts`: linked to-do items

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Correct, hide or delete](../../memory/correct-hide-or-delete.md#privacy-and-security).

More detail: [Deletion and correction](../../reference/how-it-works/deletion.md) and [Encrypted backups and restore](../../reference/how-it-works/backups.md).
