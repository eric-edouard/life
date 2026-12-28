---
title: Two Lives
description: What crosses when one person's Life asks another's?
---

Two people can connect their Lives. One Life can then send the other a question in words. The other Life looks up the answer on its own computer, and its owner's setting decides whether the answer needs approval.

<!-- visual: two-lives -->

## What crosses

| Message | Content | Largest, encoded |
| --- | --- | --- |
| Pairing | The invite's code and each side's display name | 4 KiB |
| `ask` | An exchange id and the question | 64 KiB |
| `reply` | The same exchange id and the answer | 64 KiB |

Each message gets a receipt, or a short error. There is no message to search, list or open anything on the other computer. Both hosts use the iroh link, under `life/peer-pair/1` and `life/peer/1`.

An answer is text written by an AI model. It can mention something it read, which is why **Ask me first** is the default. The owner's AI provider also receives what the model reads.

## Who decides

- **Ask me first:** the exact answer waits on a card until the owner answers. **Send answer** sends that text once. If a delivery fails, Life tells the owner and does not retry.
- **Answer directly:** the agent sends the answer itself, within the owner's written instructions. It can still choose to ask first. The exchange appears in the owner's conversation.

If the owner picks **Don't share**, nothing is sent. The asking Life is not told.

## Limits

- An invite lasts 5 minutes and allows 5 wrong tries.
- One Life accepts 10 questions in 10 minutes from each connected Life. At most 50 messages can wait, for all connected Lives together.
- The agent that answers can only read. It has no shell, files or web, and cannot question another Life.
- A reply must match an open question sent to that same Life.
- Life removes card numbers, IBANs, keys and passwords that it recognizes. It can miss some, and does not remove other private text.

An unknown Life is closed with code 401 and a paused one with 403, before a message is read.

## Where it is stored

Each host keeps its own copy in a private `peers` folder, outside backups and exports: `state.json` for connections and settings, `exchanges.jsonl` for the history, `inbox.jsonl` for what is waiting.

## In the code

- `apps/server/src/host/connector/peer-link.ts`: the messages and checks
- `apps/server/src/host/connector/peer-store.ts`: connections, limits and history
- `apps/server/src/agent-service/peer-inbox.ts`: questions, replies and approved cards
- `apps/server/src/agent-service/registered-agent-tools/peer-tools.ts`: asking and answering

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Connect another Life](../../devices-and-connections/connect-another-life.md#privacy-and-security).

More detail: [Private connection](../../reference/how-it-works/private-connection.md) and [Agent limits](../../reference/how-it-works/agent-limits.md).
