---
title: Matters
description: How Life opens, updates and wakes matters from incoming activity, and how to hold, close or drop them.
code:
  - apps/server/src/memory/matters/matter-controls.ts
  - apps/server/src/memory/matters/matter-hidden-sources.ts
  - apps/server/src/memory/observer/matter-observer.ts
  - apps/server/src/host/matters/matter-waits.ts
  - apps/ios/Life/Items/MatterFullScreenView.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/matters/MatterPage.kt
---

Life watches incoming messages, emails and voice recordings to open a matter when something needs follow-through. It tracks the goal, open steps and waits until the matter closes.

## Matter lifecycle

1. Life reads new messages, emails and voice turns and opens or updates a matter.
2. Each matter holds a goal, open steps, and waits such as a reply, payment, call, place or date.
3. When a matching event arrives or a wait time passes, code wakes the matter so Life can check what changed.
4. A matter stays open until its steps finish or you close or drop it.

A matter's page in the iPhone and Android apps shows what needs you, what is still open and its history.

## Control a matter

Change a matter from its page or by telling Ask Life:

| Action | What happens |
| --- | --- |
| I'm handling it | Puts the matter on hold and stops automatic work until you hand it back |
| Later | Hides the matter until a time you choose, or until something changes |
| Done | Closes the matter and ticks off linked to-dos |
| Drop | Closes the matter as dropped and removes linked to-dos without ticking them |
| Reopen | Reopens a closed matter and unticks linked to-dos |

You can change a matter in Life, through Ask Life or through an assistant you connected, such as ChatGPT or Claude. Life trusts that assistant to report your words.

## Privacy and security

- Reads: Messages, emails and voice transcripts from enabled sources, plus standing instructions.
- Stored: Matter history and indexes stay on your computer as plain files. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Redacted source text goes to your AI provider when Life updates matters or checks waits. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: Life opens and updates matters automatically. You control closing, dropping, reopening and putting a matter on hold.
- Turn it off: Turn off sources in **Settings**, **Privacy**, **Data sources**, or hide a matter in **Settings**, **Privacy**, **Hidden**.
- Limits: A stranger's message can open a matter, though unattended agent turns on it stay read-only. Life can still open matters from a source you only hid.

How it works: [Message triage and agent start](../how-its-built/agents/from-message-to-work.md).

Next: [Requests and undo](requests-and-undo.md).
