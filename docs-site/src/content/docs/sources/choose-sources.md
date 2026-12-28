---
title: Choose sources
description: Data sources Life can read on Mac and Windows, and how to hide or disable a source.
code:
  - apps/ios/Kit/Sources/LifeNavigation/Navigation/SettingsMap.swift
  - apps/ios/Life/Settings/Areas/PrivacySheets.swift
  - apps/server/src/memory/units/source-registry.ts
  - apps/server/src/sources/shared/contract.ts
---

Life reads the sources that are on in **Settings**, **Privacy**, **Data sources**. Ask Life and your agents' history start on. Setup can turn on voice, and connecting Google turns on Gmail. You can keep a source in memory, hide it from memory while still archiving it, or turn it off.

## Available sources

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

Open **Settings**, **Privacy**, **Data sources**, tap a source and choose:

| Choice | What happens |
| --- | --- |
| **In memory** | Life reads it and uses it in memory and answers |
| **Hidden from memory** | Life still reads and archives it, but leaves it out of memory results |
| **Off** | Life stops reading it. Existing memory stays unless you also hide it |

## Privacy and security

- Reads: Only enabled sources, through the permissions and sign-ins you grant.
- Stored: Archived copies and the memory built from them stay on your computer, not encrypted by Life. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Life strips known card numbers, IBANs and labelled secrets from text sent to your AI provider. It does not filter images or PDFs.
- Who approves: You can change each source and grant permissions. Agents cannot change sources.
- Turn it off: Set a source to **Off** in **Settings**, **Privacy**, **Data sources**, or revoke its OS permission.
- Limits: Turning a source off does not erase archive copies or memory already built from it. See [Deletion and retention](../privacy-and-security/deletion-and-retention.md).

Next: [Mail, calendar, notes and calls](mail-calendar-notes-and-calls.md).
