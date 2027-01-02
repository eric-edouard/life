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

Every outgoing message draft is versioned by hash, and an approval binds to one exact version. Before Life hands a message to a messaging network, it appends a `send-started` record under lock so a crash or restart never triggers a duplicate send.

<!-- visual: one-draft-one-send -->

## Draft event log

Life stores each draft as an append-only sequence of events in `memory/requests-for-owner.jsonl`. A single lock guards every read, check, and write.

| Event | Meaning |
| --- | --- |
| `asked` | Initial draft with its target chat fixed |
| `draft-edited` | Text edited by the owner |
| `answered` | Approval referencing the approved version digests |
| `send-scheduled` | Approval of a draft with a future send time (up to 365 days ahead) |
| `send-unscheduled` | Schedule cancelled by an owner app |
| `send-started` | Marker written before the message leaves the host |
| `sent` or `send-failed` | Final send outcome |

Each version identifier is 16 characters of a SHA-256 digest covering the text, recipient, files, and options. The draft also carries a second digest, which code verifies again immediately before writing `send-started`.

## Pre-send checks

Before writing `send-started`, Life verifies that the messaging network can send and that every attached file still matches its recorded digest. In a chat or an email reply thread, Life also checks for newer messages since the draft was written when sending Life's own words from outside that chat. That newer-message check does not apply to owner-typed messages, drafts sent from the chat's own page, or a brand-new email with no thread.

If any pre-send check fails, Life records the outcome as not sent. A crash during these checks never marks the send uncertain. Two sends to the same chat do not run concurrently: the second waits until the first finishes.

## Send outcomes

| Outcome | State | Owner action |
| --- | --- | --- |
| Sent | Confirmed by the messaging network, or by the Messages app for iMessage | Undo, where the network supports it |
| Not sent | Nothing left the host | Send again with a new approval |
| Uncertain | No confirmation received, or Life stopped during handoff | Check in the messaging app |

Life never retries a send automatically. If Life stops immediately after writing `send-started`, the outcome is recorded as uncertain even when nothing left the host, because the event log cannot distinguish the two cases.

A multi-message draft can stop partway through. Messages already sent remain sent, and any remaining messages known not to have left become a new draft.

## Approval sources

Life accepts approval for a draft through four paths:

- **Owner's app or paired assistant**: approval can come from the owner's Life app or from an assistant connected by the owner.
- **Ask Life**: an explicit request to send in Ask Life can count as approval.
- **Scheduled drafts**: a scheduled draft fires once by code within 2 hours of its set time. Past 2 hours, Life records a failure, reopens the draft, and never retries.
- **Recurring tasks (`send-on-schedule`)**: a full-power recurring task can send a plain text message into one chat under a time-limited `send-on-schedule` standing instruction (up to 365 days) granted by the owner, subject to six code checks and overridden by `ask-before-send`.

> **Warning:** These checks cover Life's own send path. An agent with full access can invoke other programs directly, and Life does not block sends through those programs.

## In the code

- `apps/server/src/memory/needs-owner/answer-submitted-request.ts`: approval handling
- `apps/server/src/memory/owner-requests/owner-request-version.ts`: version digests
- `apps/server/src/memory/owner-requests/owner-request-send.ts`: single-attempt send and outcome recording
- `apps/server/src/memory/owner-requests/draft-send.ts`: pre-send checks
- `apps/server/src/memory/owner-requests/send-outcome.ts`: outcome classification

## Next steps

- [Approve and send a message](../../messaging/approve-and-send-a-message.md#privacy-and-security): what draft sending reads, stores, and sends, and how to turn it off
- [Draft approval and sending](../../reference/how-it-works/approved-send.md): full reference for approval rules and send states
- [Agent permissions](../../reference/how-it-works/agent-limits.md): how Life restricts what registered agents can run and send
