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

Life imports older messages, emails, recordings, and exported chat archives into memory one week at a time, starting with the newest month. Nothing older than the default 7-day daily window is processed until the owner picks a range.

Because years of history can consume substantial AI allowance and time, Life estimates duration and cost up front, works through one week at a time, and pauses at configured limits. Daily processing always comes first: historical backfill runs only after the latest nightly run succeeds. An interrupted week resumes where it stopped, and items already processed are never sent to a model again.

Exports from ChatGPT, Claude, WhatsApp, and Instagram stay on the owner's computer as separate copies. Historical extraction processes imported material only within the selected date range.

## Steps

1. **History range selection** (Owner): Chooses a backfill range of 3 months, 1 year, all history, or none. Setup suggests 1 year; leaving it unset disables backfill.

   Selecting a range also authorizes AI provider usage for that backfill. “Everything” appears only when a source can report the date of its oldest item. The owner can extend the range further back later without reprocessing weeks already read.

2. **Duration and cost estimate** (Computer): Counts items in the selected period and estimates runtime and per-use cost where applicable.

   Life applies fixed token averages per item type—for example, 600 tokens for a message and 9,000 for a recorded conversation (a token is a piece of a word, the unit AI providers meter)—and assumes 2 million tokens per hour.

   A dollar estimate is shown only for metered pay-per-use providers; for subscriptions, Life notes that usage is included. The estimate is approximate and excludes output tokens written by the model.

3. **Usage limit check** (Computer): Verifies the monthly spend cap and subscription allowance before each batch, pausing above 75% usage by default.

   The 75% cap is configurable and reserves headroom for the owner's own use of the same subscription. A monthly dollar limit applies only when the owner sets one.

   If a provider does not report remaining allowance, Life processes one batch and waits for the next 30-minute cycle. Pausing loses no progress. The owner can also assign a separate AI provider for historical backfill. See [AI accounts and models](ai-models.md).

4. **Week selection** (Computer): Picks the next unread week, newest month first, and runs for up to 20 minutes per 30-minute cycle.

   The backfill range ends 7 days before today because daily runs already cover the last week. Within each month, Life reads the oldest week first so events unfold in chronological order.

   Any week that fails 3 times is marked skipped so one damaged week cannot block years of remaining history.

5. **Weekly unit collection** (Computer): Splits the week into local days and indexes them for search. Voice notes follow the Speech to text setting and may use the cloud.

   To place travel days on the right date, Life infers each past day's time zone from sent emails and photos. Days whose time zone cannot be determined are omitted rather than filed under a guessed date.

   Photos and files are recorded by name only, and voice server recordings are not re-collected.

6. **Episode and fact extraction** (Outside service): Runs the week through the same episode grouping, fact extraction, and quote verification pipeline used for daily runs.

   Life does not use a cheaper shortcut for older data, so a fact from last year carries the same quote verification as one from today. On a subscription, only one model call runs at a time, leaving memory free for other work between calls. See [Fact extraction](facts.md).

7. **Conversation summaries** (Outside service): Generates short topic summaries for older conversations once every selected week has finished.

   Summaries run last because they require the full conversation, and they follow the same usage limits. Person pages absorb the older facts during subsequent nightly runs. See [Page and situation generation](pages.md).

## Other paths

- **Archive export import** (Owner): Imports user-downloaded export archives directly from disk without connecting to the external service.

  ChatGPT and Claude exports (file or folder) are added through Life's window on macOS. WhatsApp's “Export chat” produces a `.zip` or `.txt` file, and Instagram produces a JSON export folder. All four can also be imported via command, and WhatsApp `.zip` or `.txt` files can be added on the Windows setup page.

  External archives are treated as untrusted: Life unpacks only conversation files and rejects symbolic links, paths outside the target folder, and archives that expand to abnormal sizes.

- **Assistant chat filtering** (Outside service): Uses a fast model to read each chat's title and the owner's first 3,000 characters, keeping conversations that are about the owner's life.

  Many assistant chats cover coding or general questions unrelated to the owner's life. Filtering avoids wasting quota and adding noise. The assistant's own replies are excluded from the prompt, and any chat the model is unsure about is kept.

  A preview shows how many conversations are new and how many model calls filtering will take, judging 10 conversations per call. Filtered-out conversations produce no facts but remain searchable. If the owner stops an import partway through, **Continue** evaluates only the remaining chats.

- **Chat export merge** (Local storage): Merges exported WhatsApp and Instagram messages into the network archive while skipping confirmed duplicates.

  Because WhatsApp exports do not specify whether `03/04` means March 4 or April 3, Life checks for any day value above 12 in the file and defaults to day-first otherwise. When unsure whether two messages match, Life keeps both.

  For Instagram, Life matches the existing chat by its identifier or by three messages sent at the same timestamps. A message with identical text within 2 seconds counts as a duplicate. See [Deletion and correction](deletion.md).

- **Unrecognized format handling** (Owner): Offers a structure-only draft email to the developer when an export cannot be parsed, containing no message content.

  Services change export formats without notice. The draft includes only file name patterns, field names, and counts—never message text. It is offered once, requires a connected email account, and leaves the computer only if the owner sends it.

  Recognized exports that Life cannot parse yet are kept on disk and retried after an update; unrecognized unreadable files are rejected and not kept. See [App updates](updates.md).

## Next steps

- [History and imports](../../sources/history-and-imports.md#privacy-and-security): privacy and security details for backfill and archive imports
- [How it works](../how-it-works.md): overview of every subsystem in Life
