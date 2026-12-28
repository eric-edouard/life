---
title: Message triage and agent start
description: How incoming messages are triaged by a model, verified in code, stored as matters, and routed to an agent.
code:
  - apps/server/src/memory/intake/arrival-gate.ts
  - apps/server/src/memory/observer/matter-observer*.ts
  - apps/server/src/memory/matters/matter-writer.ts
  - apps/server/src/agent-service/wakes/arrival-route.ts
  - apps/server/src/agent-service/wakes/wake-due.ts
  - apps/server/src/host/matters/matter-waits.ts
  - prompts/memory-matter-observer.v*.md
---

When a new message arrives, a model without tools proposes whether it requires follow-up and which matter it belongs to. Code verifies the proposal against the source text, stores the matter, and checks authorization and budget rules before starting an agent turn. Messages classified as noise stop at triage.

<!-- visual: message-to-work -->

## Processing stages

| Stage | Runner | Permitted actions |
| --- | --- | --- |
| Triage | Model without tools | Return a proposal and request up to 12 code lookups across 3 rounds |
| Verification, storage, gating | Code | Refuse the proposal, write the matter, or queue an agent turn |
| Agent turn | Agent in the embedded T3 server | Run tools with full or read-only access |
| Wait | Code | Match incoming events against stored wait conditions |

The proposal can name projects and areas. Code checks the format of those names, not whether they exist. It also checks every cited source: each must have been read during the run. A quoted message must contain the exact quote, and any number of 3 or more digits must appear in a source or already exist in the matter. These checks verify that the cited text exists, not that the model interpreted it accurately.

## Conditions that block an agent start

| Condition | Result |
| --- | --- |
| Nothing to follow (noise) | No matter is opened |
| Verification refused | Refused parts are returned to the model once for retry |
| Automation level set to “Only when asked” | New messages do not start an agent, unless a standing instruction applies |
| Unknown sender | No agent starts. For a reply, an agent can start with read-only access |
| Spending limit | A per-work limit applies only when the owner set a monthly amount or a budget. At that limit, Life asks whether to continue. When the monthly amount is used up, automatic work is delayed |
| Owner handling the matter | New messages do not start a turn |

When an agent starts, it receives the sender, timestamp, and chat location. It reads the message text itself as data.

## Waits and subsequent turns

A wait specifies a person, payment, place, or other event, along with an end date. Matching events normally wait for 60 quiet seconds and for 10 minutes since the previous turn. An exact match, such as a payment within a range, can close the matter without starting an agent turn.

One wait type uses a model: a condition expressed by meaning. The triage step evaluates incoming messages against it.

## In the code

- `apps/server/src/memory/intake/arrival-gate.ts`: chat readiness timing
- `apps/server/src/memory/observer/matter-observer.ts`: triage model call and retry
- `apps/server/src/memory/matters/matter-writer.ts`: single writer for matters
- `apps/server/src/agent-service/wakes/arrival-route.ts`: routing new messages to agents
- `apps/server/src/agent-service/wakes/wake-due.ts`: pre-turn checks
- `apps/server/src/host/matters/matter-waits.ts`: wait evaluation

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Agents](../../agents-and-ai/agents.md#privacy-and-security).

More detail: [Message triage and agent start](../../reference/how-it-works/attention.md), [Matter tracking](../../reference/how-it-works/matters.md) and [Agent turns and waits](../../reference/how-it-works/agent-work.md).
