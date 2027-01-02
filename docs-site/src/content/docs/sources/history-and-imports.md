---
title: History and imports
description: Setting the history start date, importing ChatGPT and Claude exports and limiting AI usage.
code:
  - apps/ios/Life/Settings/Areas/General/HistorySheet.swift
  - apps/mac/Sources/LifeApp/SetupSteps/FarStep.swift
  - apps/server/src/host/commands/import-command.ts
  - apps/server/src/host/integrations/backfill-estimate.ts
  - apps/server/src/host/night/backfill.ts
  - apps/server/src/sources/assistants/**
  - apps/server/src/sources/instagram/instagram-export.ts
  - apps/server/src/sources/whatsapp/whatsapp-export*.ts
  - apps/server/src/sources/whatsapp/whatsapp-history.ts
---

By default, Life reads the last 7 days of your enabled sources into memory. You can pick an earlier start date in **History**, import ChatGPT, Claude, WhatsApp and Instagram exports, and assign a separate AI model or spending cap for older history.

## Set the history start date

Open **Settings → Privacy → Data sources → History** to choose how far back Life reads. Before you tap **Start reading**, each range displays how long reading it takes and, with a provider billed per use, what it costs.

- **Default range**: the last 7 days until you choose an earlier date.
- **Reading order**: Life reads the newest month first.
- **Changing the date**: moving the date earlier backfills older messages, emails and notes; moving it forward skips older items not yet read.

## Import ChatGPT and Claude exports

1. Export your conversation history as a `.zip` file from ChatGPT or claude.ai.
2. Run the import command on your computer with the path to your file:

```bash
bun life import "/path/to/export.zip"
```

3. Life checks the archive for unsafe paths, keeps the export in your imports folder, and indexes your own messages for search.

Conversations about your life become memory. Opening a matched conversation still displays the full thread, including assistant replies.

### Chat attachments

Life also brings chat attachments into memory:

- **Documents and PDFs**: Life extracts text locally.
- **Photos and scanned PDFs**: your fast AI model describes chat photos and the first 4 pages of scanned PDFs once.
- **Voice notes**: audio follows your **Speech to text** setting, so some or all of it can go to the cloud.

## Import WhatsApp and Instagram exports

Run `bun life import` on the `.zip` or `.txt` file from WhatsApp's **Export chat** (or the folder holding it), or on the folder of an Instagram data download in JSON format. Life skips messages it already has when it can confirm they are the same.

> **Note:** On a Mac, setup also offers **Older WhatsApp chats**, which adds chats from before you linked Life from WhatsApp on that Mac. It requires **Full Disk Access**.

## Control AI quota and spending

Reading months or years of history uses significant AI quota. You can cap or separate that usage in **Settings → AI usage**:

- **History AI**: pick a separate model in **Settings → AI usage → Accounts and models**.
- **Background work limit**: with a Claude or ChatGPT subscription, caps how much quota background history uses.
- **Spending limit**: with OpenRouter, slows or pauses background work once you reach your monthly budget.

## Privacy and security

- Reads: Enabled sources back to your **History** date, imported ChatGPT, Claude, WhatsApp and Instagram exports, and chat attachments.
- Stored: Imported exports stay on your computer and are not rewritten or deleted without your approval. Original `.zip` files stay where you saved them.
- Leaves your computer: History and import text goes to your chosen **History AI** or **Memory AI** provider. Chat photos and the first 4 pages of scanned PDFs go once to your AI provider. Chat voice notes follow **Speech to text**, so some or all of their audio can go to the cloud.
- Who approves: You confirm **History** date changes and run imports yourself.
- Turn it off: Move **History** forward, lower **Spending limit**, or turn off the source in **Settings → Privacy → Data sources**.
- Limits: Life's secret filter does not inspect images or scanned PDF pages sent for description.

## Next steps

- [Search](../memory/search.md): search messages, notes and imported conversations across your memory
- [Choose sources](choose-sources.md): enable, hide or turn off individual data sources
- [Deletion and retention](../privacy-and-security/deletion-and-retention.md): review how Life retains and deletes archived data
