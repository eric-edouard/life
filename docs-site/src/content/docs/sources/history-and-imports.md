---
title: History and imports
description: Setting the history start date, importing ChatGPT and Claude exports and limiting AI usage.
code:
  - apps/ios/Life/Onboarding/Day/PastPage.swift
  - apps/ios/Life/Settings/Areas/HistorySheet.swift
  - apps/mac/Sources/LifeApp/SetupSteps/FarStep.swift
  - apps/server/src/host/commands/import-command.ts
  - apps/server/src/host/integrations/backfill-estimate.ts
  - apps/server/src/host/night/backfill.ts
  - apps/server/src/sources/assistants/**
  - apps/server/src/sources/instagram/instagram-export.ts
  - apps/server/src/sources/whatsapp/whatsapp-export*.ts
  - apps/server/src/sources/whatsapp/whatsapp-history.ts
---

By default, Life reads the last 7 days of your enabled sources into memory. You can pick an earlier start date in **History**, import ChatGPT and Claude exports, and assign a cheaper AI model for older history.

## History start date

- Default: the last 7 days until you pick a start date.
- Open **Settings**, **Privacy**, **Data sources** and open **History** to choose a date. Each range shows how long reading it takes and, with a provider billed per use, what it costs before you tap **Start reading**.
- Life reads the newest month first.
- Moving the date earlier backfills older messages, emails and notes. Moving it forward skips older items not yet read.

## Import ChatGPT and Claude exports

1. Export your conversation history as a `.zip` file from ChatGPT or claude.ai.
2. Run `bun life import "/path/to/export.zip"` on your computer, with the path of your file.
3. Life checks the archive for unsafe paths, keeps the export in your imports folder and indexes your own messages for search.

Conversations about your life become memory. Opening a matched conversation still shows the full thread, including assistant replies.

Chat attachments also enter memory: documents and PDFs extract text locally, chat photos and the first 4 pages of scanned PDFs are described once by your fast AI model, and chat voice notes follow **Speech to text**, so some or all of their audio can go to the cloud.

## Import WhatsApp and Instagram exports

Run `bun life import` on the `.zip` or `.txt` file from WhatsApp's **Export chat** (or the folder holding it), or on the folder of an Instagram data download in JSON format. Messages that Life already has are skipped when it can confirm they are the same.

On a Mac, setup also offers **Older WhatsApp chats**, which adds chats from before you linked Life from WhatsApp on that Mac. It needs **Full Disk Access**.

## AI quota and spending limits

Reading months or years of history uses significant AI quota.

- Pick a separate model under **History AI** in **Settings**, **AI usage**, **Accounts and models**.
- With a Claude or ChatGPT subscription, **Background work limit** caps how much quota background history uses.
- With OpenRouter, **Spending limit** in **Settings**, **AI usage** slows or pauses background work at your monthly budget.

## Privacy and security

- Reads: Enabled sources back to your **History** date, imported ChatGPT, Claude, WhatsApp and Instagram exports, and chat attachments.
- Stored: Imported exports stay on your computer and are not rewritten or deleted without your approval. Original `.zip` files stay where you saved them.
- Leaves your computer: History and import text goes to your chosen **History AI** or **Memory AI** provider. Chat photos and the first 4 pages of scanned PDFs go once to your AI provider. Chat voice notes follow **Speech to text**, so some or all of their audio can go to the cloud.
- Who approves: You confirm **History** date changes and run imports yourself.
- Turn it off: Move **History** forward, lower **Spending limit**, or turn off the source in **Settings**, **Privacy**, **Data sources**.
- Limits: Life's secret filter does not inspect images or scanned PDF pages sent for description.

Next: [Search](../memory/search.md).
