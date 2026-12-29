---
title: "History import into memory"
description: "Imports older messages and exported archives into memory one week at a time, newest month first, within owner-set limits."
code:
  - apps/server/src/core/settings.ts
  - apps/server/src/core/shape-report.ts
  - apps/server/src/host/backups/assistant-import.ts
  - apps/server/src/host/commands/import-command.ts
  - apps/server/src/host/health/spending.ts
  - apps/server/src/host/integrations/backfill-estimate.ts
  - apps/server/src/host/integrations/integrations.ts
  - apps/server/src/host/integrations/paused-import-requests.ts
  - apps/server/src/host/integrations/paused-imports.ts
  - apps/server/src/host/night/backfill.ts
  - apps/server/src/host/windows/setup/setup-steps.js
  - apps/server/src/host/windows/whatsapp-import.ts
  - apps/server/src/memory/episodes/episodes.ts
  - apps/server/src/memory/historical-collection.ts
  - apps/server/src/memory/intake/imports.ts
  - apps/server/src/memory/observations/extract.ts
  - apps/server/src/memory/people/conversation-summaries.ts
  - apps/server/src/memory/runs/schedule.ts
  - apps/server/src/memory/units/historical-zones.ts
  - apps/server/src/sources/archive/archive-store.ts
  - apps/server/src/sources/assistants/assistants-exports.ts
  - apps/server/src/sources/assistants/assistants-unpack.ts
  - apps/server/src/sources/instagram/instagram-export-copy.ts
  - apps/server/src/sources/instagram/instagram-export.ts
  - apps/server/src/sources/whatsapp/whatsapp-export.ts
  - prompts/import-keep.v*.md
---

Imports older messages and exported archives into memory one week at a time, newest month first, within owner-set limits.

Life imports older messages, emails, recordings and exported chat archives into memory one week at a time, starting with the newest month. Nothing older than the default 7-day window is processed until the owner chooses a range.

Because years of history can consume significant AI allowance and time, Life estimates duration and cost first, processes one week at a time, and pauses at configured limits. Daily work has priority: historical backfill runs only after the latest nightly run succeeds.

An interrupted week resumes where it stopped, and already-processed items are not sent to a model again.

Exports from ChatGPT, Claude, WhatsApp and Instagram remain on the owner's computer as separate copies. Historical extraction covers imported material only within the selected period.

## Steps

1. **History range selection** (You): Sets the backfill range to 3 months, 1 year, all history, or none. Setup suggests 1 year; no choice disables backfill.

   This choice is also the approval to use the AI provider for it. “Everything” is offered only if a source can say when its oldest item was written.

   The owner can choose an earlier date later. The weeks already read are kept.

2. **Duration and cost estimate** (Computer): Counts items in the selected period and estimates processing hours and per-use cost when applicable.

   Each kind of item has a fixed average, for example 600 tokens for a message and 9,000 for a recorded conversation. A token is a piece of a word, the unit in which AI use is measured. Life assumes 2 million tokens an hour.

   A price is shown only if the provider charges for each use. With a subscription, the text says that it is included. The result is a rough estimate, and it does not price what the model writes back.

3. **Usage limit check** (Computer): Checks the monthly spend cap and subscription allowance before each batch, pausing above 75% usage by default.

   The 75% is a default the owner can change. It leaves a reserve for the owner's own use of the same subscription. A monthly amount in dollars applies only if the owner sets one.

   If the provider does not say how much is used, Life does only one part of the work and then waits for the next half hour. A pause loses nothing. The owner can also choose a separate AI provider for the past. See [AI accounts and models](ai-models.md).

4. **Week selection** (Computer): Selects the next unread week, newest month first, and runs for up to 20 minutes per 30-minute cycle.

   The period ends 7 days before today, because the daily work already covers the last days. Inside a month, the oldest week comes first, so that events are read in their order.

   A week that fails 3 times is skipped and shown as skipped. One damaged week therefore does not block years of others.

5. **Weekly unit collection** (Computer): Splits the week into local days and indexes them for search. Voice notes follow the Speech to text setting and can use the cloud.

   The owner may have been in another country. Life finds the time zone of each past day from sent emails and photos. A day whose zone cannot be determined is left out, so that nothing is filed under a guessed date.

   Photos and files are only mentioned by name here. Voice recordings of the voice server are not collected again.

6. **Episode and fact extraction** (Outside service): Processes the week with the same episode grouping, fact extraction and quote check as daily runs.

   There is no separate, cheaper method for old material, so a fact from last year is as reliable as one from today. With a subscription, only one model call runs at a time, and the memory is free for other work between two calls. See [Fact extraction](facts.md).

7. **Conversation summaries** (Outside service): Generates short topic summaries for older conversations once all selected weeks are processed.

   This comes last because a summary needs the whole conversation. The same limits apply. Pages about people take in the older facts during the nightly runs. See [Page and situation generation](pages.md).

## Other paths

- **Archive export import** (You): Accepts a user-downloaded export archive from another service without fetching from that service.

   ChatGPT and Claude exports are added in Life's window on a Mac: the downloaded file or its folder. WhatsApp's “Export chat” gives a `.zip` or text file, and Instagram gives a folder in the format JSON. All four can also be added with a command, and WhatsApp `.zip` or `.txt` files in the setup page on Windows.

   A file from outside is not trusted. Life unpacks only the conversation files, and refuses links, paths outside the folder and archives that would become abnormally large.

- **Assistant chat filtering** (Outside service): Reads the title and the owner's first 3,000 characters with a fast model to keep conversations about the owner's life.

   Many conversations with an assistant are about code or general questions and say nothing about the owner. Reading all of them for facts would cost much and add noise. The assistant's own answers are not given to the model. If the model is unsure, the conversation is kept.

   A preview first shows how many conversations are new and how many model calls are needed. Ten conversations are judged in each call. A conversation that is not kept gives no facts, but search can still find it. If the owner stops the import, “Continue” judges only the rest.

- **Chat export merge** (Stored on your computer): Adds exported WhatsApp and Instagram messages to the network archive, skipping confirmed duplicates.

   A WhatsApp file does not say whether 03/04 is in March or April. Life looks for a number above 12 in the file, and otherwise reads the day first. If it is not sure that two messages are the same, it keeps both.

   For Instagram, Life finds the matching chat by its identifier, or by three messages sent at the same moments. A message within 2 seconds and with the same words counts as already known. See [Deletion and correction](deletion.md).

- **Unrecognized format handling** (You): Offers a structure-only draft email to the developer when an export cannot be parsed, with no message content.

   Services change their formats without notice. The description contains patterns of file names, names of fields and counts, and no message. It is offered once as a draft, and leaves the computer only if the owner sends it. It needs a connected email account.

   An export that Life recognizes but cannot read is kept, and is tried again after an update. Any other unreadable file is refused and not kept. See [App updates](updates.md).

Privacy and security: [History and imports](../../sources/history-and-imports.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
