---
title: Writing style
description: How does Life learn how the owner writes to one person, without learning from its own drafts?
---

Life stores one short description of how the owner writes to each person. Agents read it before they draft, so the same request gives a different message for a friend and for a landlord.

<!-- visual: writing-style -->

## Whose style applies

| Draft for | Style used |
| --- | --- |
| A person with a page in Life | That person's, from private chats and emails together |
| A group, or a private chat with somebody without a page | That chat's |
| An email address without a page | That address's |

Each style is one JSON file in `memory/communication-styles/`. It describes how both sides write.

## What the model reads

The sample is the newest 120 chat messages and 30 emails, from both sides, cut at 500 and 800 characters. Calls, reactions, newsletters and messages deleted from Life are left out. A message that its sender deleted can still be in the sample.

A chat message is removed when its text and chat match a draft that Life sent. Parts the owner rewrote by hand stay. Typed text counts too, unless it was translated before sending.

A sent email draft has no chat to match, so Life does not remove it, and its words can influence the style.

## What code checks

- With fewer than 5 messages from the owner, no style is made and no model is called.
- An example must have at least 8 characters and be found in a chat message by the same writer. Emails give no examples, because they can contain quoted older messages.
- A description stays even when its examples are dropped.
- Nothing checks that a draft follows the style. The owner can read a draft before it is sent.

## When it is made

When an agent opens a chat that has no style yet, it adds a line to `style-wants.jsonl`. The watcher reads it every 10 seconds and makes the style when memory is not locked by another run.

A style is made again after 30 new messages, or after the owner sends typed words or edits a draft. This waits 10 minutes and happens at most once a day for each style. The nightly run also renews styles older than a week whose messages changed.

## Translation

When the owner sends a message in another language, the model gets the owner's words, the stored style and the last 10 messages. If the style is still being made, it gets no style.

## In the code

- `apps/server/src/memory/communication-styles/style-samples.ts`: the sample and its limits
- `apps/server/src/memory/owner-requests/sent-drafts.ts`: which sent text is not the owner's
- `apps/server/src/memory/communication-styles/communication-styles.ts`: the model call and the example check
- `apps/server/src/host/watcher/style-refresh.ts`: when a style is made
- `apps/server/src/host/messaging/translate-text.ts`: translation

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Writing style and translation](../../messaging/writing-style-and-translation.md#privacy-and-security).

More detail: [Style and language of a message](../../reference/how-it-works/writing-style.md) and [Draft, approval and one send](../../reference/how-it-works/approved-send.md).
