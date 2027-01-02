---
title: "Matter tracking"
description: "Tracks open outcomes for the owner from verified source quotes and updates or closes them until resolved."
code:
  - apps/ios/Life/Items/MatterFullScreenView.swift
  - apps/server/src/events/event-channels.ts
  - apps/server/src/events/wait-filters.ts
  - apps/server/src/host/matters/correct-matter.ts
  - apps/server/src/host/matters/matter-waits-replay.ts
  - apps/server/src/host/matters/matter-waits.ts
  - apps/server/src/host/night/matter-night.ts
  - apps/server/src/host/night/processing-steps.ts
  - apps/server/src/memory/matters/matter-candidates.ts
  - apps/server/src/memory/matters/matter-controls.ts
  - apps/server/src/memory/matters/matter-events.ts
  - apps/server/src/memory/matters/matter-hidden-sources.ts
  - apps/server/src/memory/matters/matter-index-reads.ts
  - apps/server/src/memory/matters/matter-index.ts
  - apps/server/src/memory/matters/matter-look.ts
  - apps/server/src/memory/matters/matter-protection.ts
  - apps/server/src/memory/matters/matter-steps.ts
  - apps/server/src/memory/matters/matter-support.ts
  - apps/server/src/memory/matters/matter-writer.ts
  - apps/server/src/memory/observer/matter-arrival.ts
  - apps/server/src/memory/observer/matter-episodes.ts
  - apps/server/src/memory/observer/matter-observer-actions.ts
  - apps/server/src/memory/observer/matter-observer.ts
  - apps/server/src/memory/observer/matter-reread.ts
  - apps/server/src/memory/observer/matter-sweep.ts
  - apps/server/src/memory/units/quote-check.ts
  - apps/server/src/records/matter-event.ts
  - prompts/memory-matter-observer.v*.md
  - prompts/memory-matters-behind.v*.md
---

A matter tracks an open outcome for the owner that can reach a clear finish—such as a deposit paid, a repair completed, or a reply sent—together with its reason, next steps, people involved, and active waits.

Because an AI model can misread a message or evaluate it mid-exchange, the model only proposes changes. Deterministic code verifies every quote and multi-digit number against original sources, and a single serialized writer applies accepted changes. Open matters are later checked against finished episodes during the day and reviewed again overnight.

> **Note:** Owner controls always override model readings. Matters involving money, legal affairs, health, or promises are protected and cannot be dropped without new evidence. Quote verification confirms that the cited text exists, not that the model interpreted it accurately.

## Steps

1. **Incoming material** (Computer): Pairs new messages, emails, and recordings with the open matters they may affect.

   Deterministic code decides when material is evaluated and which open matters appear alongside it; the model step interprets what the words mean. Because messages and recordings arrive before an exchange finishes, later episode reconciliation catches outcomes that settle afterward. See [Message triage and agent start](attention.md).

2. **Model change proposal** (Outside service): Proposes opening, updating, or closing a matter using a tool-free model with exact source quotes.

   Running on the owner's chosen AI provider, each proposal cites 1 to 6 sources, copies the supporting quotes, and specifies what moves the matter forward (either an owner step or a wait condition). The model has no write access; it returns text that code validates and applies. See [Message triage and agent start](attention.md).

3. **Evidence verification** (Computer): Verifies every quote against its source and rejects numbers of 3 or more digits absent from the source or existing matter.

   Code checks each cited source for the exact quote. At least one source must be primary—someone's words or a record such as a payment—never a summary written by Life alone.

   Any number of 3 or more digits (such as an amount, year, or reference code) must appear in the cited sources or already exist in the matter; shorter numbers such as “two weeks” are left to the model. Rejected parts return to the model once with the reason, while accepted parts proceed.

4. **Protected matter guard** (Computer): Blocks dropping or downgrading matters involving money, legal affairs, health, or promises without new evidence.

   Unjudged matters are protected under the same rule. Life cannot drop a protected matter, close it as quiet, remove its last step, or downgrade its reason only because it is old.

   Changing a protected matter requires the owner's word, an original source line other than the one that opened it, or a linked to-do item the owner ticked or removed. With evidence of completion, it can close as done. The guard evaluates against the matter's state before the batch, preventing a batch from downgrading a reason and dropping the matter in the same pass.

5. **Serialized matter writer** (Computer): Applies accepted changes atomically after verifying the matter did not change mid-read.

   All writes pass through one writer that dry-runs changes on a copy first. If the matter changed while the model was running—for example, because the owner answered—the write is rejected and the material is re-evaluated.

   Every change records its actor (owner, model, or code). Fields set by the owner stay locked until the owner edits them, and a reopened matter can close again only on evidence newer than the reopening.

6. **Append-only matter log** (Local storage): Appends every matter event in order with its sources; existing lines are never edited.

   The log is the source of truth, recording every opening, step, correction, owner control, and closure. Current state is derived from these lines, so mistakes are fixed by appending a correction while keeping the full history intact.

7. **Matter state index** (Local storage): Stores the computed current state of every matter for fast reads by the app and agents.

   Normally, the index applies only newly appended log lines. It rebuilds completely if damaged, after a format change, or when the owner deletes content cited by a matter—at which point changes resting on deleted words no longer count. See [Deletion and correction](deletion.md).

8. **Event wait matching** (Computer): Matches incoming messages, payments, and dates against matter waits about once a minute without a model.

   A matter can wait for a message from a person, a payment within a range, an ended call, a recorded conversation, the owner's arrival at a place (from one building up to a city), or a date.

   A precise match—such as a payment within the expected range—can close the matter directly, and one payment settles at most one matter. Other matches notify the agent of who, when, and where without passing message text. Messages that arrived while Life was offline are checked once Life reconnects. See [Agent turns and waits](agent-work.md).

9. **Closed matter state** (Local storage): Marks a matter as done or dropped while keeping its full history and sources; the owner can reopen it at any time.

   A matter closes on completion evidence, on the owner's word, or when its final step ends. If every step was dropped, the matter closes as dropped. Ticking a linked to-do item completes its step. See [To-do list](to-do-list.md).

## Other paths

- **Episode reconciliation** (Computer): Compares open matters against newly finished episodes every 30 minutes to flag outdated entries.

  One fast-model call checks up to 20 open matters against newly completed episodes and flags any matter containing a line that is no longer true. Flagged matters are not modified directly: Life re-evaluates them against the original sources, since Life-generated episodes are never accepted as evidence. This pass can update existing matters but never opens new ones.

  During the day, reconciliation is skipped if the last nightly run failed, the subscription reserve is reached, or the AI provider is unreachable; unfinished checks carry over to the next pass. See [Fact extraction](facts.md).

- **Nightly review** (Computer): Reviews due matters from 05:00 (up to 3 attempts per day) and closes unprotected matters quiet for 7 days.

  The review checks open single steps and matters whose check date has arrived, and code closes any matter supported only by mail the owner moved to junk or trash.

  An unprotected matter with no remaining steps, no active waits, and 7 days without news closes as quiet—unless it is deferred with **Later** or owned by the owner. A matter judged unimportant for the first time cannot be dropped in the same review; only a later review can drop it.

- **Owner controls** (Owner): Lets the owner take over, defer with **Later**, edit steps, drop, or reopen a matter.

  Choosing **I'm handling it** stops automated work and notifications on that matter; its agent runs only on the owner's direct words or answer. Replying in the draft's chat or manually editing a draft triggers the same takeover. Choosing **Let Life handle it** returns control—time alone never does.

  Choosing **Later** hides a matter until the specified time, or (if no time is set) until something changes, such as new evidence or an earlier deadline.

- **Pending closure hold** (Local storage): Holds matters with only indirect completion clues quietly while looking for stronger evidence.

  Life asks the owner to settle a pending closure only when the matter involves money, legal affairs, health, or a promise and no other evidence can resolve it.

## Next steps

- [Matters](../../matters-and-plans/matters.md#privacy-and-security): privacy and security details for matter tracking
- [How it works](../how-it-works.md): overview of every subsystem in Life
