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

When an incoming message, email, or voice recording needs follow-through, Life opens a matter to track it. Each matter keeps the goal, open steps, and anything you are waiting on until the work finishes or you close it.

## How a matter moves

1. Life reads new messages, emails, and voice turns from enabled sources and opens or updates a matter.
2. Each matter records a goal, open steps, and waits such as a reply, payment, call, place, or date.
3. When a matching event arrives or a wait time passes, code wakes the matter so Life can check what changed.
4. The matter stays open until its steps finish or you close or drop it.

Open a matter's page in the iPhone or Android app to see what needs you, what is still open, and its full history.

## Control a matter

Update a matter from its page in the Life app, by telling Ask Life, or through a connected assistant such as ChatGPT or Claude:

| Action | What happens |
| --- | --- |
| **I'm handling it** | Puts the matter on hold and stops automatic work until you hand it back |
| **Later** | Hides the matter until a time you choose, or until something changes |
| **Done** | Closes the matter and ticks off linked to-dos |
| **Drop** | Closes the matter as dropped and removes linked to-dos without ticking them |
| **Reopen** | Reopens a closed matter and unticks linked to-dos |

> **Note:** When you update a matter through a connected assistant, Life trusts that assistant to report your words accurately.

## Privacy and security

- Reads: Messages, emails and voice transcripts from enabled sources, plus standing instructions.
- Stored: Matter history and indexes stay on your computer as plain files. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Redacted source text goes to your AI provider when Life updates matters or checks waits. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: Life opens and updates matters automatically. You control closing, dropping, reopening and putting a matter on hold.
- Turn it off: Turn off sources in **Settings → Privacy → Data sources**, or hide a matter in **Settings → Privacy → Hidden**.
- Limits: A stranger's message can open a matter, though unattended agent turns on it stay read-only. Life can still open matters from a source you only hid.

## Next steps

- [Requests and undo](requests-and-undo.md): review the decision cards Life shows and which answers can be undone
- [Message triage and agent start](../how-its-built/agents/from-message-to-work.md): read how incoming activity opens matters and wakes agents
