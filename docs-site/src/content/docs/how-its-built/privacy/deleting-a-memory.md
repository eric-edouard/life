---
title: Memory deletion
description: How Life records a memory deletion, filters it on read, and leaves source copies unchanged.
code:
  - apps/server/src/agent-service/main-session/thread-deletions.ts
  - apps/server/src/agent-service/store/thread-writes.ts
  - apps/server/src/host/acts/deletion-door.ts
  - apps/server/src/host/acts/pending-deletions.ts
  - apps/server/src/host/http/tools/memory-correction-tools.ts
  - apps/server/src/memory/corrections/deletions.ts
  - apps/server/src/memory/delete-from-memory.ts
  - apps/server/src/memory/deletion-targets.ts
  - apps/server/src/records/correction.ts
---

Life removes selected records or passages from memory reads as soon as it records a confirmed deletion. Because facts cite messages and summaries depend on facts, Life tracks record IDs across layers so it can trace every dependent record, hide affected results immediately, and rebuild them without the deleted material.

<!-- visual: deleting-a-memory -->

## Preview and confirmation

Deletion is a two-step operation through `delete_from_memory`, which accepts up to 200 record IDs (`refs`) and 50 substrings to redact inside a line (`cuts`):

1. **Preview**: Calling `delete_from_memory` without a valid `confirm` digest writes nothing. It returns a preview listing the affected records, any copies that remain elsewhere, and a confirmation digest (the first 16 hexadecimal characters of a SHA-256 hash over that exact set).
2. **Confirm**: Calling again with that digest recomputes the affected set. If the recomputed digest matches, Life records the deletion; if anything changed, Life returns a new preview instead of deleting.

Who can trigger a deletion depends on the caller:

- **Owner's apps, Ask Life session, or a worker quoting the owner's request**: Can preview and confirm directly. A line saved directly in Life can only be deleted from the owner's phone.
- **Connected assistant**: When a connected assistant asks to confirm a deletion (directly, through `ask_life`, or via a worker started on those words), Life sends an owner request card to the Life app on the owner's phone or Mac instead of deleting immediately. The owner has 10 minutes to confirm.
- **Paired agents and read-only turns**: Rejected.

## Deletion record

On confirmation, Life appends one record of kind `deleted` to `memory/corrections.jsonl`:

| Field | Contents |
| --- | --- |
| `refs` | Record IDs hidden whole |
| `cuts` | Redacted substrings: line ID, start, end, and digest |
| `shown` | Generated texts that could contain the deleted content |
| `oldHashes` | Hashes of the units before deletion |
| `said` | Digest of the deletion request, never its text |

A substring cut applies only while the text at that position still matches its digest.

## Read filtering and rebuild

Life applies deletion records on every read and then re-reads the affected days to update the search index.

| Record type | Read behavior |
| --- | --- |
| Message | Omitted whole, or cut substrings blanked |
| Fact | Hidden when it cites a deleted line or came from a unit listed in `oldHashes`. Other facts from the same unit are hidden until a model re-reads it, except finished chapters of voice recordings, whose other facts stay visible |
| Summary | Hidden until a version newer than the deletion exists |

If another process holds the memory lock, the re-read and index update wait for the nightly run while read filtering takes effect immediately.

## Life thread entries

When the owner deletes a Life thread entry, Life hides it immediately. On its next pass, the agent service clears the stored question, answer, screen, and file names in the thread database while keeping the row's ID. An offline phone learns about the deletion when it refreshes.

## Limits

- **Original files remain**: Filtering a memory leaves source files and append-only memory files intact. Copies can remain in archives, recordings, Git history, and backups, and restoring an older backup can bring deleted content back.
- **Sent provider payloads**: Deletion cannot recall text that an AI provider already received.
- **Paraphrased copies**: Copies worded differently may not match automatically. After a substring cut, other records containing the same text remain unless selected from the preview.
- **Linked to-do items**: A linked to-do item remains if the to-do app rejects removal; Life reports the failure.

## In the code

- `apps/server/src/memory/delete-from-memory.ts`: preview, confirmation digest, and write
- `apps/server/src/memory/corrections/deletions.ts`: read-time filtering
- `apps/server/src/records/correction.ts`: deletion record schema
- `apps/server/src/host/acts/deletion-door.ts`: linked to-do item removal

## Next steps

- [Correct, hide or delete](../../memory/correct-hide-or-delete.md#privacy-and-security): what memory deletion reads, stores, and sends, and how to use it
- [Deletion and correction reference](../../reference/how-it-works/deletion.md): full deletion semantics and edge cases
- [Encrypted backups and restore reference](../../reference/how-it-works/backups.md): how backups interact with deleted records
