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

Ask Life runs as one continuous session with an AI provider. On each turn, Life attaches current state as data alongside the owner's ask (full context on the first turn, and only changes on later turns) so the model answers from current information without re-fetching it.

<!-- visual: context-every-turn -->

## Message structure

A phone ask reaches the host's tool server, which forwards it to the agent service on the same computer (`POST /main-session`). Life assembles the message in the order below and marks content read from chats and memory as data.

| Part | First turn | Later turns |
| --- | --- | --- |
| Earlier conversation | Fresh session only | Not sent |
| Owner situation | Full page | Changed paragraphs, and ids for the rest |
| Running matters | The 20 most pressing, one line each | Changed lines, and matters no longer running |
| Latest chats | Up to 10 chats, 3 messages each, 120 characters per message | Chats whose latest message changed, was edited, or was hidden |
| Reminders, open questions, learned suggestions | All that apply | Changed or removed |
| Changes since the last ask | Cards, replies, reactions, and settings changed on the phone | Same on every turn |
| Files, screen, time, owner's ask | Every turn | Every turn |

> **Note:** Standing instructions are not included in the message body. Life sets the agent's rules and the owner's standing instructions on the thread before each turn. If that setup fails, no turn starts.

## Tracking sent state

Life records ids and fingerprints of what it sent in `main-told.json`, without storing the text itself. After a restart, the same session still receives only changes.

The file also records the session's newest compaction. If a later ask sees a different compaction, or cannot read the record, Life sends the full state again on that turn.

## Compaction

When a session grows long, its older history is compacted into a summary.

- **Claude**: the session limit is 400,000 tokens. Starting at about 240,000 tokens, the embedded T3 server summarizes a copy of the session while the original keeps answering. The copy has no access to tools. Fifteen seconds after an answer, if nothing is running, T3 replaces the session with the compacted copy and carries over any asks sent in the meantime.
- **Codex**: compacts in the background itself.

Background compaction is on by default in **Settings → Background compaction** (`agentService.backgroundCompaction`).

## Limits and edge cases

- **Mid-turn compaction**: a single ask that pushes the session past the limit is compacted mid-turn. The rest of that turn works from the provider's summary, and Life sends full state again on the next ask.
- **Assembly timeouts**: an ask waits at most 1 second for a slow part, or 0.25 seconds for an update. Any late part is included on a later ask.
- **Words added mid-turn**: words added to a running turn include reminders, open questions, and recent events, but not the situation, matters, or chats.

## Session replacement

Life starts a new session when none exists, the provider lost the session, its context is full, or it may contain words the owner deleted.

The new session receives up to 12 recent exchanges (with answers truncated at 3,000 characters), followed by up to 4,000 characters of older owner messages. Total carried-over history is capped at 48,000 characters. The new session also receives open cards and pending work.

## In the code

All in `apps/server/src/agent-service/main-session/`:

- `main-session-digest.ts`: full or delta state, and sent-state tracking
- `main-session-prompt.ts`: ask assembly, placing the owner's ask last
- `main-session-fresh.ts`: session replacement conditions and carry-over history
- `../runtimes/t3/t3-compaction.ts`: the session's newest compaction

## Next steps

- [Ask a question](../../ask-life/ask-a-question.md#privacy-and-security): what Ask Life reads, stores, and sends, and how to turn it off
- [Question answering](../../reference/how-it-works/answer.md): full reference for how Ask Life builds context and replies
