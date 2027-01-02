---
title: Identity matching
description: Resolution of phone numbers, chat handles, email addresses and voice identities across four ranked sources.
code:
  - apps/server/src/memory/needs-owner/owner-request-context.ts
  - apps/server/src/memory/needs-owner/owner-request-model.ts
  - apps/server/src/memory/people/contact-people.ts
  - apps/server/src/memory/people/name-reading.ts
  - apps/server/src/memory/people/read-people.ts
  - apps/server/src/memory/people/same-person.ts
  - apps/server/src/memory/people/who.ts
---

Life resolves every phone number, chat handle, email address, and voice identifier to a person by checking four sources in a fixed priority order and taking the first match. Resolution runs at read time, so corrections take effect without rewriting stored facts.

<!-- visual: who-is-who -->

## Source priority

Life checks these four sources from top to bottom and stops at the first match.

| Source | File | Written by |
| --- | --- | --- |
| Owner corrections | `memory/corrections.jsonl` | The owner's answers and corrections |
| Directory | `truth/` | The owner, or Life on the owner's instruction |
| Contact cards | `memory/people-contacts.jsonl` | Host code, nightly, only for cards referenced by messages |
| Model inference | `memory/people-inferred.jsonl` | The day-processing model, after quote verification |

An owner correction can also exclude a person, in which case Life skips that match and continues to the next source.

Model inferences take effect starting at confidence 0.5. At confidence 0.85 or above, Life stops asking the owner for confirmation. Model inferences are never written to the directory.

## Record matching rules

Life matches identifiers across sources using deterministic rules:

- **Phone numbers**: Match when their last 9 digits are equal.
- **Email addresses**: Match when equal, case-insensitively.
- **Other account IDs**: Match when equal, case-insensitively. A Telegram ID never matches a phone number.
- **Contact cards**: Also match a directory entry by full name, or by first name and birthday together.

> **Note:** If a contact card's name matches one person and its phone number matches another, Life links it to neither and asks the owner. A name shared by two directory entries is never used to match.

## Name-only matches

When an unconfirmed model inference (at any confidence in use, including 0.85 or above) or an unfolded contact card shares a full name with another record and shares no identifier, Life asks the owner once whether they are the same person. Life includes the distinguishing evidence and asks even when no open matter or stored fact depends on the pair. Undated duplicate questions sort below dated requests.

The owner's answer appends to `memory/corrections.jsonl`, and Life never asks about that pair again:

| Answer | Record in `memory/corrections.jsonl` |
| --- | --- |
| Same person | `same-person`, linking one record to the other |
| Different | `not-this-person`, for each phone number or account ID on the inference |

## Read-time resolution

Each stored fact keeps its original person ID and source identifier. On read, Life resolves both through the current four sources and caches the resolved people index until one of those source files changes.

Corrections apply on the next read without re-running AI models on past conversations. Existing pages keep their current text until the next nightly page update.

## In the code

- `apps/server/src/memory/people/name-reading.ts`: source priority
- `apps/server/src/memory/people/who.ts`: record matching rules
- `apps/server/src/memory/people/read-people.ts`: read-time resolution and cache
- `apps/server/src/memory/people/same-person.ts`: duplicate detection
- `apps/server/src/memory/people/contact-people.ts`: contact card extraction

## Next steps

- [People and organizations](../../memory/people-and-organizations.md#privacy-and-security): what identity matching reads, stores, and sends, and how to turn it off
- [Identity matching reference](../../reference/how-it-works/identity.md): detailed resolution rules and edge cases
- [Speaker identification](../../reference/how-it-works/speakers.md): how voice embeddings resolve to people
