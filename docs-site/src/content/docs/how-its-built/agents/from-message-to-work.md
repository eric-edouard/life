---
title: From a message to work
description: How does a new message lead to a draft that nobody asked for?
---

A model judges what a message means. Code decides what may happen next. A message with nothing to follow stops at the first step.

<!-- visual: message-to-work -->

## Where a model runs

| Step | Who | What it can do |
| --- | --- | --- |
| Judgment | A model without tools | Return a proposal, and ask code for at most 12 lookups in 3 rounds |
| Proof, matter, checks | Code | Refuse, store, or queue a turn |
| Agent's turn | An agent in the T3 server | Use its tools, with full or read-only access |
| Wait | Code | Compare events with stored conditions |

The proposal can name projects and areas. Code checks the form of those names, not that they exist. It also checks the sources: each must have been read in this run. A quoted message must contain the quote, and a number of 3 digits or more must be in a source or already in the matter. This shows that the words exist, not that the model understood them.

## What stops the work

- **Nothing to follow:** no matter is opened.
- **Proof refused:** the model gets the refused parts back once.
- **Automation level:** at “Only when asked”, news starts no agent, unless the owner gave a standing instruction for it.
- **Unknown writer:** no agent starts. For a reply, an agent can start with read-only access.
- **Spending:** each piece of work has a limit only when the owner set a monthly amount or a budget. At that limit, Life asks whether to continue. When the month's amount is used up, automatic work is delayed.
- **The owner has it:** when the owner handles the matter, news starts no turn.

The agent is told who wrote, when and where. It opens the words itself, as data.

## What starts the next turn

A wait names a person, a payment, a place or another event, with an end date. An event normally waits for 60 quiet seconds and for 10 minutes since the last turn. A precise match, such as a payment within a range, can close the matter with no turn at all.

One kind of wait does use a model: a condition written as a meaning. The same judgment step looks for it in new messages.

## In the code

- `apps/server/src/memory/intake/arrival-gate.ts`: when a chat is ready to read
- `apps/server/src/memory/observer/matter-observer.ts`: the judgment and its second try
- `apps/server/src/memory/matters/matter-writer.ts`: the one writer of matters
- `apps/server/src/agent-service/wakes/arrival-route.ts`: whether news reaches an agent
- `apps/server/src/agent-service/wakes/wake-due.ts`: the last checks before a turn
- `apps/server/src/host/matters/matter-waits.ts`: waits

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Agents](../../agents-and-ai/agents.md#privacy-and-security).

More detail: [How Life decides what to do](../../reference/how-it-works/attention.md), [How Life keeps a matter true](../../reference/how-it-works/matters.md) and [How an agent works and waits](../../reference/how-it-works/agent-work.md).
