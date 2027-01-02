---
title: Writing style profiles
description: How Life builds a writing style profile per recipient, excludes chat messages and emails it wrote, and applies the profile to drafting and translation.
code:
  - apps/server/src/memory/communication-styles/style-samples.ts
  - apps/server/src/memory/communication-styles/style-targets.ts
  - apps/server/src/memory/communication-styles/communication-styles.ts
  - apps/server/src/memory/owner-requests/sent-drafts.ts
  - apps/server/src/host/watcher/style-refresh.ts
  - apps/server/src/host/messaging/translate-text.ts
  - prompts/memory-*style.v*.md
---

Life reads recent chat messages and emails for a person, chat, or email address, filters out text that Life itself wrote, and generates a JSON style profile describing how both sides write. Agents read that profile when drafting messages or translating text for that recipient.

<!-- visual: writing-style -->

## Profile selection

Each profile is stored as one JSON file in `memory/communication-styles/` and describes how both sides write.

| Recipient | Profile used |
| --- | --- |
| Person with a page in Life | That person's profile, from private chats and emails combined |
| Group chat, or private chat with someone without a page | That chat's profile |
| Email address without a page | That email address's profile |

## Sampling and filtering

Life samples up to the newest 120 chat messages and 30 emails from both sides, truncating chat messages at 500 characters and emails at 800 characters. Calls, reactions, newsletters, and messages deleted from Life are excluded. A message deleted by its sender in the messaging app can still appear in the sample.

Life excludes any chat message or email that matches a draft Life sent (matched by chat and text for chats, or by Gmail send ID or recipient and body for emails). Parts rewritten by the owner stay in the sample. Owner-typed text is included unless it was translated before sending.

## Verification and limits

- **Minimum sample**: with fewer than 5 messages from the owner, Life does not generate a profile and makes no model call.
- **Verbatim examples**: each quoted example must be at least 8 characters long and appear verbatim in a chat message by the same writer. Emails do not supply examples because they can contain quoted older messages.
- **Dropped examples**: a style description is kept even when its examples fail verification and are dropped.
- **No post-draft check**: no code checks whether a generated draft follows the profile. The owner can review any draft before sending.

## Creation and refresh triggers

- **Initial creation**: when an agent opens a chat that has no profile yet, it appends a line to `style-wants.jsonl`. The watcher polls that file every 10 seconds and generates the profile when memory is not locked by another run.
- **Activity refresh**: Life regenerates a profile after 30 new messages, or after the owner sends typed messages or edits a draft. Regeneration waits 10 minutes and runs at most once per day per profile.
- **Nightly refresh**: the nightly run refreshes profiles older than 7 days whose underlying messages changed.

## Translation

When the owner sends a message in another language, the model receives the owner's text, the stored style profile, and the last 10 messages. If the profile is still being generated, translation runs without a profile.

## In the code

- `apps/server/src/memory/communication-styles/style-samples.ts`: sample selection and limits
- `apps/server/src/memory/owner-requests/sent-drafts.ts`: matching drafts sent by Life
- `apps/server/src/memory/communication-styles/communication-styles.ts`: model call and example verification
- `apps/server/src/host/watcher/style-refresh.ts`: creation and refresh scheduling
- `apps/server/src/host/messaging/translate-text.ts`: translation

## Next steps

- [Writing style and translation](../../messaging/writing-style-and-translation.md#privacy-and-security): what style profiles read, store, and send, and how to turn them off
- [Writing style profiles](../../reference/how-it-works/writing-style.md): full reference for sampling, profile fields, and refresh rules
- [Draft approval and sending](../../reference/how-it-works/approved-send.md): how Life versions and sends drafts
