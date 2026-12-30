---
title: Memory deletion
description: How Life records a memory deletion, filters it on read, and leaves source copies unchanged.
code:
  - apps/server/src/host/acts/deletion-door.ts
  - apps/server/src/host/acts/pending-deletions.ts
  - apps/server/src/host/http/tools/memory-correction-tools.ts
  - apps/server/src/memory/corrections/deletions.ts
  - apps/server/src/memory/delete-from-memory.ts
  - apps/server/src/memory/deletion-targets.ts
  - apps/server/src/records/correction.ts
---

A deletion request appends one record to Life's memory corrections log instead of modifying stored files. Every memory read filters out the deleted records, while the original text remains in source apps, archives and backups.

<!-- visual: deleting-a-memory -->

## Preview and confirmation

`delete_from_memory` accepts up to 200 record ids (`refs`) and 50 substrings to redact inside a line (`cuts`). Without a valid `confirm` digest, it writes nothing and returns a preview listing the affected records, the copies that remain, and a confirmation digest.

The digest is the first 16 hexadecimal characters of a SHA-256 hash over that exact set. The confirming call recomputes the set; if the digest differs, it returns a new preview.

The owner's apps, the main session or a worker quoting the owner's request, and a connected assistant can call it. When a connected assistant asks to confirm a deletion (directly, through `ask_life`, or via a worker started on those words), Life sends a card to confirm in the Life app on the owner's phone or Mac within 10 minutes instead of deleting immediately. Paired agents and read-only turns are rejected. A line saved directly in Life can only be deleted from the owner's phone.

## Deletion record

Life appends one record of kind `deleted` to `memory/corrections.jsonl`:

| Field | Contents |
| --- | --- |
| `refs` | Record ids hidden whole |
| `cuts` | Redacted substrings: line id, start, end and digest |
| `shown` | Generated texts that could contain the deleted content |
| `oldHashes` | Hashes of the units before deletion |
| `said` | Digest of the deletion request, never its text |

A cut applies only while the text at that position still matches its digest.

## Read filtering

| Record type | Read behavior |
| --- | --- |
| Message | Omitted whole, or cut substrings blanked |
| Fact | Hidden when it cites a deleted line or came from a unit listed in `oldHashes`. Other facts from the same unit are hidden until a model re-reads it, except finished chapters of voice recordings, whose other facts stay visible |
| Summary | Hidden until a version newer than the deletion exists |

Life then re-reads the affected days and updates the search index. If another process holds the memory lock, that work waits for the nightly run, while the deletion already applies on read.

## Limits

- The original text remains in the chat app, the message archive, voice recordings, the data folder's files and Git history, and backups. No code in Life erases those copies.
- Copies worded differently may not be matched. After a cut, other records containing the same text remain unless selected from the preview.
- A linked to-do item remains if the to-do app rejects removal. Life reports the failure.

## In the code

- `apps/server/src/memory/delete-from-memory.ts`: preview, confirmation digest and write
- `apps/server/src/memory/corrections/deletions.ts`: read-time filtering
- `apps/server/src/records/correction.ts`: deletion record schema
- `apps/server/src/host/acts/deletion-door.ts`: linked to-do item removal

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Correct, hide or delete](../../memory/correct-hide-or-delete.md#privacy-and-security).

More detail: [Deletion and correction](../../reference/how-it-works/deletion.md) and [Encrypted backups and restore](../../reference/how-it-works/backups.md).
