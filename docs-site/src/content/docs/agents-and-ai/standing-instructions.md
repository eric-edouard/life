---
title: Standing instructions
description: Add plain-language rules for Life, see which effects code enforces, and edit how Life replies and asks for approval.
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

Standing instructions are plain-language rules that shape how Life behaves across everything or for a single person, project, matter, or channel. Rules that map to a built-in effect are enforced by code; all other rules are passed to the AI model as context.

## Add, edit, or end a rule

Add a rule in either of two ways:

- **In Ask Life**: state the rule directly (for example, "Always ask before sending" or "Keep replies to one contact short").
- **In Settings**: open **Settings → Automation → Instructions** and tap **Add instruction**.

Each rule applies globally or to one person, project, matter, or channel. Past changes remain in earlier instructions so you can restore an older rule.

## Rules code enforces

When a rule matches one of these built-in effects, Life enforces it in code without asking the AI:

| Category | Code-enforced rules |
| --- | --- |
| Sending | Always ask before sending, Send when I ask, Send on schedule without asking (one matter and one chat, up to 365 days, plain text only) |
| Notifications | Alert me immediately, Interrupt me, Limit interruptions, Group into one, Show it later |
| Drafts and wakes | Write drafts, No drafts, Start work on new messages immediately, Not directly |
| Matters and privacy | Treat as important, Treat as minor, Show me its matters, Keep its matters private, Handle with care |
| Spending | Spend at most (per-task dollar stop) |

> **Note:** Alerts cannot watch unsupported mail folders such as spam, junk, or trash; Life refuses those rules.

## Rules the AI follows

Any rule without a built-in effect is labeled **Life follows this**. Life includes it in the AI's context when drafting, answering, or observing matters, so code cannot guarantee it.

## Personality, reply format, approvals, and learned skills

Open **Settings → Preferences → How Life behaves** to edit three free-text instructions and review learned skills:

- **Personality** and **Reply format**: control Life's tone and how it structures replies.
- **Approvals**: defines when an agent goes ahead and when it asks you first. By default, your request covers every step it needs, and Life asks before spending you have not agreed to, extras that cannot be undone, and choices only you can make. Write your own version to be asked more or less often (for example, "Ask me before every change"). Agents judge by this text; it does not change how messages are sent.
- **Learned skills**: at night, Life may save **Learned skills** from your feedback, such as edits you make to drafts and answers on cards. A learned skill is guidance for the AI model, not a rule or a permission. Edit or remove any learned skill on the same page.

## Privacy and security

- Reads: Your instructions matched to the person, project, matter or channel in scope.
- Stored: Instructions are appended to a log on your computer. Editing or ending a rule appends a new line instead of erasing the old one.
- Leaves your computer: Active instructions go to your AI provider as context. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, in **Settings → Automation → Instructions**, through Ask Life, or through a connected assistant.
- Turn it off: End or replace a rule in **Settings → Automation → Instructions**, or ask Life to delete it from memory.
- Limits: Rules labeled **Life follows this** rely on model judgment. Budget rules read the first number as US dollars regardless of the currency written.

## Next steps

- [AI models and spending](ai-models-and-spending.md): choose AI providers by role and configure spending limits
- [Automation level](automation-level.md): adjust the global defaults that standing instructions can override
