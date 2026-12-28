---
title: Context sent to the model
description: What Life sends with each Ask Life message, how changes are tracked across turns, and when a session is replaced.
code:
  - apps/server/src/agent-service/main-session/main-session-digest.ts
  - apps/server/src/agent-service/main-session/main-session-prompt.ts
  - apps/server/src/agent-service/main-session/main-session-fresh.ts
  - apps/server/src/agent-service/main-session/main-session-situation.ts
  - apps/server/src/agent-service/main-session/main-session-open-items.ts
  - apps/server/src/agent-service/main-session/main-session-requests.ts
  - apps/server/src/agent-service/runtimes/t3/t3-compaction.ts
  - apps/server/src/agent-service/runtimes/t3/t3-settings.ts
  - apps/server/src/host/connector/connector-http.ts
---

Ask Life runs as one continuous session with an AI provider. When the owner sends an ask, Life attaches the current state (full context on the first turn, only changes on later turns) as data alongside the ask, so the model answers from current information without re-fetching it.

<!-- visual: context-every-turn -->

## Message structure

A phone ask reaches the host's tool server, which passes it to the agent service on the same computer (`POST /main-session`). Parts are added in this order. Content read from chats and memory is marked as data.

| Part | First turn | Later turns |
| --- | --- | --- |
| Earlier conversation | Fresh session only | Not sent |
| Owner situation | Full page | Changed paragraphs, and ids for the rest |
| Running matters | The 20 most pressing, one line each | Changed lines, and matters no longer running |
| Latest chats | Up to 10 chats, 3 messages each, 120 characters per message | Chats whose latest message changed, was edited, or was hidden |
| Reminders, open questions, learned suggestions | All that apply | Changed or removed |
| Changes since the last ask | Cards, replies, reactions, and settings changed on the phone | Same on every turn |
| Files, screen, time, owner's ask | Every turn | Every turn |

Standing instructions are not included in the message body. Life sets the agent's rules and the owner's standing instructions on the thread before each turn. If that fails, no turn starts.

## Tracking sent state

Life stores ids and fingerprints of what it sent in `main-told.json`, without storing the text. After a restart, the same session still receives only changes.

The record names the session's newest compaction. If a later ask finds a different one, or cannot read it, that ask includes the full state again.

## Compaction

A long session is compacted: its older part is replaced by a summary. On Claude, the limit is 400,000 tokens. From about 240,000, the embedded T3 server makes the summary on a copy of the session while the original keeps answering. The copy has no access to tools. Fifteen seconds after an answer, if nothing is running, T3 replaces the session with the copy. Asks sent in the meantime are carried over. Codex compacts in the background itself.

This is on by default: **Settings → Background compaction** (`agentService.backgroundCompaction`).

## Limits

- A single ask that grows the session past the limit is still compacted mid-turn. The rest of that turn works from the provider's summary. Full state is sent with the next ask.
- An ask waits at most 1 second for a slow part, or 0.25 seconds for an update. A late part is sent with a later ask.
- Words added to a running turn include reminders, open questions, and recent events, but not the situation, matters, or chats.

## Session replacement

A new session starts when none exists, the provider lost the session, its context is full, or it may contain words the owner deleted.

The new session receives up to 12 recent exchanges, with answers truncated at 3,000 characters, followed by up to 4,000 characters of older owner messages. The total history is capped at 48,000 characters. It also receives open cards and pending work.

## In the code

All in `apps/server/src/agent-service/main-session/`:

- `main-session-digest.ts`: full or delta state, and sent-state tracking
- `main-session-prompt.ts`: ask assembly, placing the owner's ask last
- `main-session-fresh.ts`: session replacement conditions and carry-over history
- `../runtimes/t3/t3-compaction.ts`: the session's newest compaction

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Ask a question](../../ask-life/ask-a-question.md#privacy-and-security).

More detail: [Question answering](../../reference/how-it-works/answer.md).
