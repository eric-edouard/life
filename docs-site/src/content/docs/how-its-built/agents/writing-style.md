---
title: Writing style profiles
description: How Life builds a writing style profile per recipient, excludes chat messages it wrote, and applies the profile to drafting and translation.
code:
  - apps/server/src/memory/communication-styles/style-samples.ts
  - apps/server/src/memory/communication-styles/style-targets.ts
  - apps/server/src/memory/communication-styles/communication-styles.ts
  - apps/server/src/memory/owner-requests/sent-drafts.ts
  - apps/server/src/host/watcher/style-refresh.ts
  - apps/server/src/host/messaging/translate-text.ts
  - prompts/memory-*style.v*.md
---

Life reads recent chat messages and emails for a person, chat, or email address, filters out chat messages that Life wrote, and generates a JSON style profile describing how both sides write. Agents read this profile when drafting messages or translating text for that recipient.

<!-- visual: writing-style -->

## Profile selection

| Recipient | Profile used |
| --- | --- |
| Person with a page in Life | That person's profile, from private chats and emails combined |
| Group chat, or private chat with someone without a page | That chat's profile |
| Email address without a page | That email address's profile |

Each profile is one JSON file in `memory/communication-styles/` and describes how both sides write.

## Sampling and filtering

The sample includes up to the newest 120 chat messages and 30 emails from both sides, truncated at 500 characters for chats and 800 characters for emails. Calls, reactions, newsletters, and messages deleted from Life are excluded. A message deleted by its sender in the messaging app can still appear in the sample.

A chat message is excluded when its text and chat match a draft that Life sent. Parts rewritten by the owner remain. Owner-typed text is included unless it was translated before sending.

A sent email draft has no chat identifier to match, so Life does not exclude it, and its wording can influence the profile.

## Verification and limits

- With fewer than 5 messages from the owner, no profile is generated and no model is called.
- Each quoted example must be at least 8 characters long and appear verbatim in a chat message by the same writer. Emails do not supply examples because they can contain quoted older messages.
- A style description is kept even when its examples are dropped.
- No code checks whether a draft follows the profile. The owner can review a draft before sending.

## Creation and refresh triggers

When an agent opens a chat that has no profile yet, it appends a line to `style-wants.jsonl`. The watcher polls that file every 10 seconds and generates the profile when memory is not locked by another run.

A profile is regenerated after 30 new messages, or after the owner sends typed messages or edits a draft. Regeneration waits 10 minutes and runs at most once per day per profile. The nightly run also refreshes profiles older than 7 days whose underlying messages changed.

## Translation

When the owner sends a message in another language, the model receives the owner's text, the stored style profile, and the last 10 messages. If the profile is still being generated, translation runs without a profile.

## In the code

- `apps/server/src/memory/communication-styles/style-samples.ts`: sample selection and limits
- `apps/server/src/memory/owner-requests/sent-drafts.ts`: matching drafts sent by Life
- `apps/server/src/memory/communication-styles/communication-styles.ts`: model call and example verification
- `apps/server/src/host/watcher/style-refresh.ts`: creation and refresh scheduling
- `apps/server/src/host/messaging/translate-text.ts`: translation

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Writing style and translation](../../messaging/writing-style-and-translation.md#privacy-and-security).

More detail: [Writing style profiles](../../reference/how-it-works/writing-style.md) and [Draft approval and sending](../../reference/how-it-works/approved-send.md).
