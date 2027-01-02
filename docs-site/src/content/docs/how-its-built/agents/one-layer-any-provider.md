---
title: Switching AI providers
description: How Life separates stored work from provider sessions, hands off an agent between providers, and rolls back failed switches.
code:
  - apps/server/src/agent-service/moves/agent-moves.ts
  - apps/server/src/agent-service/moves/moved-lines.ts
  - apps/server/src/agent-service/assignments/agent-packet.ts
  - apps/server/src/agent-service/contracts/contract.ts
  - apps/server/src/agent-service/runtimes/t3/*.ts
  - scripts/packaging/embedded-t3-pin.json
---

Life stores agent state and matter data on the host, while the embedded T3 server runs the active provider session. When the owner switches an agent between Claude, Codex, or Pi, Life stops the current session, commits the move, and starts a new session from stored state rather than transferring live conversation memory.

<!-- visual: any-provider -->

## State ownership

| Component | Stored data |
| --- | --- |
| Life agent service | Agents, assignments, turns, waits, cost, and moves in `agent-service.sqlite` |
| Life memory | Matters and working notes in `matter-log.jsonl`; drafts and questions in `requests-for-owner.jsonl` |
| Embedded T3 server (a pinned T3 version with Life's patches) | Session state, transcript history, streaming, tool calls, and usage. Listens on the host only |
| AI provider | Model and account executing inference |

Life calls every provider through one interface, `Runtime`. If the chosen account cannot run, the turn is refused with a reason. Life does not fall back to another provider on its own. The only exception is Ask Life: when its usual account reaches a usage limit, it can continue on the **Backup AI** the owner chose.

## Switch procedure and timeouts

A switch request creates one row in the `move` table. It moves either an entire agent to another provider or a single matter to another agent. When moving an entire agent, Life waits until the embedded T3 server reports the old session as stopped so one agent never has two sessions using its tools concurrently.

Two timeouts govern every move:

- **10 minutes to finish**: counted from the request. Any turn still running at 10 minutes is stopped.
- **30 minutes to begin**: counted from the commit, or from the first assignment opened after it. If the first turn fails before it begins, or does not begin in time, one transaction restores the previous provider and session (or the matter's previous agent). If a reopened session fails, Life first replaces it with a fresh session. An agent with no pending work has no 30-minute start timeout until work arrives.

When the new session starts, Life passes it the matter, working notes, active waits, unread events, and open requests. If the assignment uses workspace files, Life instructs the new session to read those files first because they are newer than any note.

## Data not transferred

Life does not copy the previous conversation transcript into the new session; instead, the new session receives a link to the transcript when one exists. Any finding not saved in working notes, the matter, or a workspace file can be lost across a switch.

If the owner switches back within 24 hours, Life attempts to reopen the previous session. For Ask Life, the reopened session receives the exchanges that happened on other providers in between as data.

## In the code

- `apps/server/src/agent-service/moves/agent-moves.ts`: commit, timeouts, and rollback
- `apps/server/src/agent-service/moves/moved-lines.ts`: handoff instructions for the new session
- `apps/server/src/agent-service/assignments/agent-packet.ts`: initial context for a new session
- `apps/server/src/agent-service/contracts/contract.ts`: `Runtime` interface
- `apps/server/src/agent-service/runtimes/t3/`: embedded T3 server and client

## Next steps

- [AI models and spending](../../agents-and-ai/ai-models-and-spending.md#privacy-and-security): what provider calls read, store, and send, and how to turn them off
- [Agent turns and waits](../../reference/how-it-works/agent-work.md): full reference for assignments, turns, and sessions
- [Agent permissions](../../reference/how-it-works/agent-limits.md): how Life enforces tool and spending limits across providers
