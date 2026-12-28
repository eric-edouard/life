---
title: A day becomes memory
description: How does Life turn messages, recordings and mail into facts it can prove?
---

Life compresses each day in layers. Models read and write. Code decides what is let through, and every layer keeps references to the one below it.

<!-- visual: day-to-memory -->

## What each layer stores

| Layer | File | Written by |
| --- | --- | --- |
| Units | `memory/units/YYYY-MM-DD.jsonl` | Code |
| Episodes | `memory/episodes/YYYY-MM-DD.jsonl` | One model call per day, or several for a day too long for one |
| Facts | `memory/observations/YYYY-MM.jsonl` | A model, after the quote check |
| Pages | `memory/pages/` | A model, only for lines whose facts changed |

A unit points to the original words and does not copy them. A fact is called an observation in the code. Accepted facts are appended and never edited: a newer fact retires an older one with a new line in `memory/supersessions.jsonl`.

## When it runs

- **Every 30 minutes:** Life checks whether a day pass can run. It needs a nightly run that succeeded and enough AI quota. It finds new facts and refreshes the short summaries of what is true now.
- **From 05:00, once a day:** the nightly run does the same, then updates pages and writing styles, writes the report and commits the memory to its local Git repository.

Both read the last 7 days, because a recording can arrive late. The model that groups a day sees a unit that has not changed as one short line, not its full text.

## What code refuses

- A quote it cannot find in the source. It ignores accents, capitals, spacing and the style of quotation marks, dashes, ellipses and joined letters such as æ.
- A page line that cites no known fact, repeats another line or has more than 45 words.
- A commit when the memory's repository has a remote.

A found quote proves the words were said. It does not prove they are true, or that the model understood them.

## In the code

- `apps/server/src/memory/units/`: sources and units
- `apps/server/src/memory/episodes/`: the day call
- `apps/server/src/memory/units/quote-check.ts`: the quote check

More detail: [From a day to cited facts](../../reference/how-it-works/facts.md) and [Pages and situations](../../reference/how-it-works/pages.md).

## Privacy and security

- Reads: Messages, mail, notes, recordings and other enabled sources from the last 7 days.
- Stored: Units, episodes, facts and pages stay on your computer as plain files, in a local Git repository that Life refuses to commit to if it has a remote. See [Storage and encryption](../../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: The text of new and changed units, and the facts used to write pages, go to your **Memory AI** provider with card numbers, IBANs and labelled secrets removed. Photos and scanned PDFs in messages are sent once to be described, without that filter. See [What leaves your computer](../../privacy-and-security/what-leaves-your-computer.md).
- Who approves: Nobody. Memory is built automatically. You can [correct or delete](../../memory/correct-hide-or-delete.md) what it holds.
- Turn it off: Set a source to **Off** in **Settings**, **Privacy**, **Data sources**. No single switch stops memory building.
- Limits: Hiding a source from memory does not stop its text from going to your AI provider. Turning a source off keeps the facts already built from it.
