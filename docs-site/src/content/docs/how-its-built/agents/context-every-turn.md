---
title: Context on every turn
description: What does Ask Life know when a question arrives, and how does that survive a long conversation?
---

Ask Life is one long session with an AI provider. Life adds the current picture to each message, so the model does not have to look it up or remember it.

<!-- visual: context-every-turn -->

## What one message holds

In this order. What Life read from chats and memory is marked as data.

| Part | Whole | Later |
| --- | --- | --- |
| Earlier conversation | Fresh session only | Not sent |
| The owner's situation | The full page | Changed paragraphs, and ids for the rest |
| Running matters | The 20 most pressing, one line each | Changed lines, and those no longer running |
| Latest chats | Up to 10 chats, 3 messages each, 120 characters a message | Chats whose latest message changed, was edited or was hidden |
| Reminders, open questions, learned suggestions | All that apply | Changed or gone |
| Since the last ask | Cards, replies, reactions and settings changed on the phone | The same, every time |
| Files, screen, time, then the owner's words | Every time | Every time |

Standing instructions are not in the message. Life sets the agent's rules and the owner's standing instructions on the thread before each turn. If that fails, no turn starts.

## How Life knows what was told

Life keeps ids and fingerprints of what it sent in `main-told.json`, not the text. After a restart, the same session gets only changes.

When the provider reports a compaction, Life deletes that file. The next ask then carries everything again. On Claude, Life asks for compaction at 400,000 tokens. Life sets no other size or age limit.

## Limits

- After a compaction in the middle of a turn, the rest of that turn works from the summary. The whole picture comes with the next ask.
- An ask waits at most 1 second for a slow part, or 0.25 seconds for an update. A late part comes with a later ask.
- Words added to a running turn bring reminders, questions and recent events, but not the situation, matters or chats.

## When a session is replaced

A new session starts when there is none, the provider lost it, its context is full, or it may hold words the owner deleted.

It gets up to 12 recent exchanges, with answers cut at 3,000 characters, then up to 4,000 characters of older words from the owner. The total is at most 48,000 characters. It also gets the cards still waiting and the work still owed.

## In the code

All in `apps/server/src/agent-service/main-session/`:

- `main-session-digest.ts`: whole or changed, and what was told
- `main-session-prompt.ts`: the ask itself, the owner's words last
- `main-session-fresh.ts`: when a session is replaced, and what it is told

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Ask a question](../../ask-life/ask-a-question.md#privacy-and-security).

More detail: [From a question to an answer](../../reference/how-it-works/answer.md).
