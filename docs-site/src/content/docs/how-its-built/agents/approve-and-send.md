---
title: Draft approval and sending
description: How Life versions message drafts, records approval, runs pre-send checks, and prevents duplicate sends.
code:
  - apps/server/src/memory/needs-owner/answer-submitted-request.ts
  - apps/server/src/memory/owner-requests/owner-request-version.ts
  - apps/server/src/memory/owner-requests/owner-request-send.ts
  - apps/server/src/memory/owner-requests/draft-send.ts
  - apps/server/src/memory/owner-requests/send-outcome.ts
  - apps/server/src/memory/owner-requests/submitted-request-events.ts
  - apps/server/src/host/owner-requests/scheduled-sends.ts
---

An approval binds to one hashed version of one stored draft. Life appends a `send-started` record before handing the message to a messaging network, so a crash never triggers a duplicate send.

<!-- visual: one-draft-one-send -->

## Draft event log

Each draft is stored as an append-only sequence of events in `memory/requests-for-owner.jsonl`. One lock guards each read, check, and write.

| Event | Meaning |
| --- | --- |
| `asked` | Initial draft with its target chat fixed |
| `draft-edited` | Text edited by the owner |
| `answered` | Approval referencing the approved version digests |
| `send-scheduled` | Approval of a draft with a future send time (up to 365 days ahead) |
| `send-unscheduled` | Schedule cancelled by an owner app |
| `send-started` | Marker written before the message leaves the host |
| `sent` or `send-failed` | Final send outcome |

A version identifier is 16 characters of a SHA-256 digest covering the text, recipient, files, and options. The draft itself has a second digest, which code verifies again immediately before writing `send-started`.

## Pre-send checks

Before writing `send-started`, Life checks that the messaging network can send and that every attached file still matches its recorded digest. In a chat or an email reply thread, it also checks for newer messages since the draft was written, for Life's own words sent from outside that chat (not owner-typed messages, drafts sent from the chat's own page, or a brand-new email with no thread).

A failure at this stage records the outcome as not sent, and a crash during checks never marks the send uncertain. Two sends to the same chat do not run concurrently: the second waits.

## Send outcomes

| Outcome | State | Owner action |
| --- | --- | --- |
| Sent | Confirmed by the messaging network, or by the Messages app for iMessage | Undo, where the network supports it |
| Not sent | Nothing left the host | Send again with a new approval |
| Uncertain | No confirmation received, or Life stopped during handoff | Check in the messaging app |

Life never retries a send automatically. If Life stops immediately after `send-started`, the outcome is uncertain even when nothing left the host, because the log cannot distinguish the two cases.

A multi-message draft can stop partway through. Messages already sent remain sent. Any remaining messages known not to have left become a new draft.

## Approval sources

Approval can come from the owner's app or from an assistant connected by the owner. An explicit request to send in Ask Life can also count as approval. A scheduled draft fires once by code within 2 hours of its set time; past 2 hours it records a failure, reopens the draft and never retries. A full-power recurring task can send a plain text message into one chat under a time-limited `send-on-schedule` standing instruction (up to 365 days) granted by the owner, subject to six code checks and overridden by `ask-before-send`. These checks cover Life's own send path. An agent with full access can invoke other programs directly, and Life does not block sends through those programs.

## In the code

- `apps/server/src/memory/needs-owner/answer-submitted-request.ts`: approval handling
- `apps/server/src/memory/owner-requests/owner-request-version.ts`: version digests
- `apps/server/src/memory/owner-requests/owner-request-send.ts`: single-attempt send and outcome recording
- `apps/server/src/memory/owner-requests/draft-send.ts`: pre-send checks
- `apps/server/src/memory/owner-requests/send-outcome.ts`: outcome classification

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Approve and send a message](../../messaging/approve-and-send-a-message.md#privacy-and-security).

More detail: [Draft approval and sending](../../reference/how-it-works/approved-send.md) and [Agent permissions](../../reference/how-it-works/agent-limits.md).
