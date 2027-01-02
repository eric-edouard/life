---
title: Standing instructions
description: Adding plain-language rules for Life, which effects code enforces, and which rely on the AI model.
code:
  - apps/server/src/memory/matters/instructions.ts
  - apps/server/src/memory/matters/apply-instruction.ts
  - apps/server/src/memory/matters/approvals-preference.ts
  - apps/server/src/memory/matters/interruption-level.ts
  - apps/server/src/host/http/tools/instruction-tools.ts
  - apps/server/src/memory/observer/learn-skills-writer.ts
  - apps/ios/Life/Settings/Areas/General/PreferencesPage.swift
  - prompts/memory-learned-skills.v*.md
---

Standing instructions are plain-language rules for how Life behaves. Rules that map to a built-in effect are enforced by code; all other rules are followed by the AI model.

## Add, edit or end a rule

Tell Ask Life a rule (for example, "Always ask before sending" or "Keep replies to one contact short"), or open **Settings**, **Automation**, **Instructions** and tap **Add instruction**. Past changes stay in earlier instructions so you can restore an older rule.

Each rule applies to everything or to one person, project, matter or channel.

## Rules code enforces

When a rule matches one of these effects, code enforces it without asking the AI:

| Category | Code-enforced rules |
| --- | --- |
| Sending | Always ask before sending, Send when I ask, Send on schedule without asking (one matter and one chat, up to 365 days, plain text only) |
| Notifications | Alert me immediately, Interrupt me, Limit interruptions, Group into one, Show it later |
| Drafts and wakes | Write drafts, No drafts, Start work on new messages immediately, Not directly |
| Matters and privacy | Treat as important, Treat as minor, Show me its matters, Keep its matters private, Handle with care |
| Spending | Spend at most (per-task dollar stop) |

Alerts cannot watch unsupported mail folders such as spam, junk or trash; Life refuses those.

## Rules the AI follows

Any rule without a built-in effect is labeled **Life follows this**. Life includes it in the AI's context when drafting, answering or observing matters, so code cannot guarantee it.

## Personality, reply format, approvals and learned skills

In **Settings**, **Preferences**, **How Life behaves** holds three texts you can edit: **Personality**, **Reply format** and **Approvals**.

**Approvals** says when an agent goes ahead and when it asks you first. By default, your request covers every step it needs, and Life asks before spending you haven't agreed to, extras that can't be undone and choices only you can make. Write your own version to be asked more or less often, for example "Ask me before every change". Agents judge by this text. It doesn't change how messages are sent.

At night, Life may also save **Learned skills** from your feedback, such as your changes to drafts and your answers on cards. A learned skill is guidance for the AI model, not a rule or a permission. You can edit or remove each one on the same page.

## Privacy and security

- Reads: Your instructions matched to the person, project, matter or channel in scope.
- Stored: Instructions are appended to a log on your computer. Editing or ending a rule appends a new line instead of erasing the old one.
- Leaves your computer: Active instructions go to your AI provider as context. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, in **Settings**, **Automation**, **Instructions**, through Ask Life, or through a connected assistant.
- Turn it off: End or replace a rule in **Settings**, **Automation**, **Instructions**, or ask Life to delete it from memory.
- Limits: Rules labeled **Life follows this** rely on model judgment. Budget rules read the first number as US dollars regardless of the currency written.

Next: [AI models and spending](ai-models-and-spending.md).
