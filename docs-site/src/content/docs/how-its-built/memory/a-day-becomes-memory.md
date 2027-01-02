---
title: Memory processing pipeline
description: Pipeline that converts messages, recordings, mail and notes into units, episodes, cited facts and pages.
code:
  - apps/server/src/host/night/nightly.ts
  - apps/server/src/host/night/processing-steps.ts
  - apps/server/src/memory/episodes/**
  - apps/server/src/memory/observations/**
  - apps/server/src/memory/pages/**
  - apps/server/src/memory/runs/schedule.ts
  - apps/server/src/memory/store/commit-memory.ts
  - apps/server/src/memory/units/**
---

Life converts messages, voice transcripts, mail, notes, and code commits into structured memory across four layers: units, episodes, facts, and pages. Deterministic host code splits sources into units and validates every model output, while AI models group units into episodes, extract facts backed by source quotes, and update summary pages.

<!-- visual: day-to-memory -->

## Storage layers

Each layer stores explicit references to the layer beneath it so every summary traces back to raw source text.

| Layer | File | Written by |
| --- | --- | --- |
| Units | `memory/units/YYYY-MM-DD.jsonl` | Host code |
| Episodes | `memory/episodes/YYYY-MM-DD.jsonl` | One model call per day, or several when a day exceeds one call's size |
| Facts | `memory/observations/YYYY-MM.jsonl` | AI model, after quote verification |
| Pages | `memory/pages/` | AI model, only for lines whose underlying facts changed |

A unit points to the original source text without copying it. In the codebase, a fact is called an observation. Accepted facts are append-only and never edited in place; when a newer fact replaces an older one, Life appends a record to `memory/supersessions.jsonl`.

## Processing schedule

Life runs two passes on a fixed schedule, and both read the last 7 days so late-arriving recordings are included. Unchanged units are passed to the episode-grouping model as a single summary line rather than their full text.

- **Day pass (every 30 minutes)**: Life checks whether a day pass can run, requiring a succeeded nightly run and available AI quota. When eligible, it extracts new facts and refreshes current-state summaries.
- **Nightly run (once a day, from 05:00)**: Life extracts new facts, refreshes current-state summaries, updates pages and writing styles, generates the daily report, and commits the memory repository to its local Git history.

## Validation rules

Before writing model output to disk, host code rejects any record that breaks these checks:

- **Unverified quotes**: Life rejects a fact if its quote does not match the source text. Comparison ignores accents, letter case, whitespace, quotation mark styles, dashes, ellipses, and ligatures such as `æ`.
- **Invalid page lines**: Life rejects a page line that cites no known fact, duplicates another line, or exceeds 45 words.
- **Remote Git repositories**: Life refuses to commit if the local memory repository has a Git remote configured.

> **Note:** Quote verification confirms that the quoted text appears in the source. It does not verify that the statement is factually true or that the model interpreted it accurately.

## In the code

- `apps/server/src/memory/units/`: source readers and unit splitting
- `apps/server/src/memory/episodes/`: day-level episode grouping
- `apps/server/src/memory/units/quote-check.ts`: quote verification

## Privacy and security

- Reads: Messages, mail, notes, voice recordings and other enabled sources from the last 7 days.
- Stored: Units, episodes, facts and pages stay on the host as plain files in a local Git repository that Life refuses to commit to if a remote is configured. See [Storage and encryption](../../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Text of new and changed units, and facts used to write pages, are sent to the configured **Memory AI** provider with card numbers, IBANs and labelled secrets redacted. Photos and scanned PDFs in messages are sent once for description without that redaction filter. See [What leaves your computer](../../privacy-and-security/what-leaves-your-computer.md).
- Who approves: None. Memory processing runs automatically. The owner can [correct or delete](../../memory/correct-hide-or-delete.md) stored records.
- Turn it off: Set a source to **Off** in **Settings → Privacy → Data sources**. No single switch disables memory processing.
- Limits: Hiding a source from memory does not stop its text from being sent to the AI provider. Turning a source off retains facts already extracted from it.

## Next steps

- [Fact extraction](../../reference/how-it-works/facts.md): how observations are extracted, quoted, and superseded
- [Page and situation generation](../../reference/how-it-works/pages.md): how Life builds cited pages and current-state summaries
