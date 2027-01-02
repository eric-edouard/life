---
title: Automation level
description: Choose an automation preset or adjust individual switches for background work, reply drafts, and automatic to-dos.
code:
  - apps/server/src/wire/settings/automation-level.ts
  - apps/server/src/agent-service-reads/requested-work.ts
  - apps/server/src/agent-service/wakes/arrival-route.ts
  - apps/server/src/host/http/tools/todo-list-tools.ts
  - apps/server/src/host/acts/change-todo-item.ts
  - apps/server/src/wire/settings/setting-rows.json
  - apps/ios/Life/Settings/Areas/AI/AutomationPage.swift
---

By default, Life runs at **Asks first**: it watches incoming messages, drafts replies, and suggests to-dos, waiting for your approval before sending or adding them. It can still send immediately when you ask it to. To make Life wait until you ask before starting any work, switch to **Only when asked** in **Settings → Automation**.

## Choose a preset

Open **Settings → Automation** and pick a level:

| Level | Starts work alone | Drafts replies | Adds to-dos alone |
| --- | --- | --- | --- |
| **Only when asked** | No | No | No |
| **Asks first** (default) | Yes | Yes | No, suggests them |
| **Does small tasks** | Yes | Yes | A connected assistant may, up to 20 a day, from recordings of your voice |

After changing the level, you can undo the change to restore your previous switches unless you have already modified one manually.

## Fine-tune individual switches

Adjust each behavior separately in **Settings → Automation → Agents and apps**:

- **Automatic work**: turns background agent work on or off. When off, Life does not draft replies on its own. Turn off **New to-dos** separately.
- **Start only when I ask**: stops Life from starting background work on its own while keeping agents available when you ask.
- **Draft replies**: lets Life prepare reply drafts for incoming chats.
- **New to-dos**: lets a connected assistant add important to-dos that Life heard you say, without asking. It skips shared lists. If you remove an added to-do, automatic additions stop until you turn this switch on again.

> **Note:** Standing instructions can override these defaults for a specific person, project, or chat. **Start work on new messages immediately** applies even when the automation level is set to **Only when asked**.

## Privacy and security

- Reads: Incoming messages, emails, voice transcripts and matters while automatic work is on.
- Stored: Your automation settings stay on your computer.
- Leaves your computer: Background wakes send redacted source text to your AI provider. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You choose the automation level in the Life app.
- Turn it off: Pick **Only when asked** in **Settings → Automation**, or switch off **Automatic work** in **Settings → Automation → Agents and apps**.
- Limits: **Does small tasks** allows writes to your to-do app without asking. **Only when asked** does not stop Life from building your memory or opening matters.

## Next steps

- [Standing instructions](standing-instructions.md): override automation defaults for a specific person, project, matter, or channel
- [Agents](agents.md): start, steer, and stop background agents or switch to Isolated mode
