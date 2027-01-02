---
title: Choose sources
description: Data sources Life can read on Mac and Windows, and how to hide or disable a source.
code:
  - apps/ios/Kit/Sources/LifeSettingsMeta/Settings/SettingsMap.swift
  - apps/ios/Life/Settings/Areas/Privacy/PrivacySheets.swift
  - apps/server/src/memory/units/source-registry.ts
  - apps/server/src/sources/shared/contract.ts
---

Life reads only the data sources you enable in **Settings → Privacy → Data sources**. Ask Life and your agents' history start on by default; setup can turn on voice, and connecting Google turns on Gmail.

For each source, you choose whether Life uses it in memory, archives it while keeping it out of memory results, or stops reading it altogether.

## Available sources

Platform availability and local storage depend on how each source connects to your computer:

| Source | Mac | Windows | Stored copy |
| --- | --- | --- | --- |
| WhatsApp, LINE, Instagram, Messenger, LinkedIn, Telegram | Yes | Yes | Archived locally |
| iMessage, Apple Mail | Yes | No | Read in place |
| Gmail, Google Contacts | Yes | Yes | Gmail archived locally |
| Google Calendar | Yes | Yes | Read on demand |
| Apple Notes, Phone and FaceTime calls, Screen Time | Yes | No | Archived locally (no call audio) |
| Apple Photos | Yes | From a second Mac | Metadata in place; descriptions stored locally |
| Words on screen (**Remember the screen**) | Yes | Yes | Stored locally, used only when you search or ask |
| Pendant audio, health and places | From phone | From phone | Stored locally |
| ChatGPT and Claude exports | Yes | Yes | Imports folder |
| Payments | Plugin only | Plugin only | Read on demand |

## Hide or turn off a source

Open **Settings → Privacy → Data sources**, tap a source, and choose its mode:

| Choice | What happens |
| --- | --- |
| **In memory** | Life reads the source and uses it in memory and answers |
| **Hidden from memory** | Life still reads and archives the source, but leaves it out of memory results |
| **Off** | Life stops reading the source. Existing memory stays unless you also hide it |

## Privacy and security

- Reads: Only enabled sources, through the permissions and sign-ins you grant.
- Stored: Archived copies and the memory built from them stay on your computer. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Life strips known card numbers, IBANs and labelled secrets from text sent to your AI provider. It does not filter images or PDFs.
- Who approves: You can change each source and grant permissions. Agents cannot change sources.
- Turn it off: Set a source to **Off** in **Settings → Privacy → Data sources**, or revoke its OS permission.
- Limits: Turning a source off does not erase archive copies or memory already built from it. See [Deletion and retention](../privacy-and-security/deletion-and-retention.md).

## Next steps

- [Mail, calendar, notes and calls](mail-calendar-notes-and-calls.md): connect Google accounts and sync Apple Mail, Notes, calls and contacts
- [Photos, health and places](photos-health-and-places.md): enable local photo descriptions, health sync and phone location
- [History and imports](history-and-imports.md): set how far back Life reads and import past exports
