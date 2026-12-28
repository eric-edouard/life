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

Tracks open outcomes for the owner from verified source quotes and updates or closes them until resolved.

A matter represents an open outcome that can reach a clear finish (a deposit paid, a repair completed, a reply sent), along with its reason, next steps, people and waits.

Because an AI model can misread a message or evaluate it before an exchange ends, the model only proposes changes. Code verifies every quote and number against original sources, and a single writer applies accepted changes. Open matters are later checked against completed episodes during the day and reviewed at night.

The owner's controls override model readings. Matters involving money, legal affairs, health or promises are protected and cannot be dropped without new evidence. Quote verification confirms the cited text exists, not that the model interpreted it accurately.

## Steps

1. **Incoming material** (Computer): Collects new messages, emails and recordings alongside open matters they may affect.

   Code chooses when something is read and which open matters are shown beside it. The next step decides what the words mean.

   Messages and recordings are read soon after they arrive, often before the outcome is known. The comparison with episodes exists for this reason. See [Message triage and agent start](attention.md).

2. **Model change proposal** (Outside service): Proposes opening, updating or closing a matter using a tool-free model with exact source quotes.

   The model runs at the AI provider the owner chose. Each proposal names 1 to 6 sources and copies the words it rests on. It must also say what can move the matter forward: a step for the owner, or something to wait for.

   The model cannot write anything itself. It returns text, and code decides what to do with it. See [Message triage and agent start](attention.md).

3. **Evidence verification** (Computer): Verifies each quote against the source and rejects numbers of 3 or more digits absent from the source.

   Code reads the cited source and searches it for the quote. At least one source must be original: someone's words, or a record such as a payment. A summary written by Life is not enough on its own.

   A number of 3 digits or more, such as an amount, a year or a reference, must appear in the sources or already be in the matter. Shorter numbers, such as “two weeks”, are left to the model.

   Refused parts go back to the model once, with the cause. Accepted parts continue.

4. **Protected matter guard** (Computer): Blocks dropping or downgrading matters about money, legal affairs, health or promises without new evidence.

   A matter that was never judged is protected too. Life cannot drop a protected matter, close it as quiet, remove its last step, or give it a less serious reason just because it seems old.

   The change needs the owner's word, or an original line other than the one that opened the matter. A to-do item the owner ticked or removed also counts. With evidence that it is done, the matter can close as done.

   The check uses the matter as it was before the whole set of changes. A set cannot first lower the reason and then drop the matter.

5. **Serialized matter writer** (Computer): Applies accepted changes atomically after checking the matter did not change while being read.

   All changes go through the same code. They are first tried on a copy. If the matter changed while the model was reading, for example because the owner answered, the write is refused and the material is read again.

   Each change records who made it: the owner, a model or code. A field set by the owner stays as set until the owner changes it. After the owner reopens a matter, only evidence newer than the reopening can close it.

6. **Append-only matter log** (Stored on your computer): Appends every matter change in order with its sources; existing lines are never edited.

   The log on the computer is the original record. It holds each opening, step, correction, owner control and ending, with its sources. The current state of a matter is calculated from these lines, so a wrong change is corrected by another line and the history stays readable.

7. **Matter state index** (Stored on your computer): Stores the current state of each matter computed from the log, rebuildable at any time.

   The app and the agents read this database, because reading the whole log each time would be slow. It normally adds only the log's new lines.

   It is rebuilt completely when it is damaged, when its format changes, or when the owner deletes something a matter cites. After a deletion, changes that rest on the deleted words no longer count. See [Deletion and correction](deletion.md).

8. **Event wait matching** (Computer): Matches incoming messages, payments and dates against matter waits every minute without a model.

   A matter can wait for a message from a person, a payment within a range, an ended call, a recorded conversation, the owner's arrival at a place (from one building up to a city), or a date. Code checks this about once a minute.

   A precise match, such as a payment between two amounts, can close the matter directly, and one payment settles only one matter. Any other match only informs the agent: who, when and where, not the words.

   Messages that arrived while Life was disconnected are checked afterwards. See [Agent turns and waits](agent-work.md).

9. **Closed matter state** (Stored on your computer): Records a matter as done or dropped while keeping its full history and sources; reopenable by the owner.

   A matter closes on evidence that it is done, on the owner's word, or when its last step to do ends. If all steps were dropped, the matter counts as dropped.

   Ticking the linked item in the to-do list ends its step. A closed matter keeps its history and sources. See [To-do list](to-do-list.md).

## Other paths

- **Episode reconciliation** (Computer): Compares open matters against newly finished episodes every 30 minutes to flag outdated entries.

   An episode tells a whole exchange, including how it ended. One call to a fast model compares up to 20 matters with the new episodes and names each matter that has a line no longer true.

   A named matter is not changed here. It is looked at again against the original words, because an episode is written by Life and is never accepted as evidence. This look can correct an existing matter, but cannot open a new one.

   During the day the comparison is skipped when the last nightly run did not succeed, the subscription's reserve is reached, or the provider cannot be reached. Unfinished comparisons are done in the next pass. See [Fact extraction](facts.md).

- **Nightly review** (Computer): Reviews matters whose check date is due from 05:00 and closes unprotected matters quiet for 7 days.

   The review can start from 05:00, with up to 3 attempts a day. It judges single steps left open and matters whose next look is due. Code also closes matters that rest only on mail the owner moved to junk or trash.

   A matter closes as quiet when it has no step to do, waits for nothing, and had no news for 7 days. This does not apply when it is protected, put off with Later, or handled by the owner.

   A matter judged unimportant for the first time cannot be dropped in the same look. Only a later look can drop it.

- **Owner controls** (You): Lets the owner take over, defer with Later, edit steps, drop or reopen a matter.

   “I'm handling it” stops Life from starting work or notifying on that matter. Its agent then starts only on the owner's own words or answer. Writing in the draft's chat, or editing a draft by hand, has the same effect. “Let Life handle it” gives the matter back; time alone never does.

   “Later” takes a matter off the list until the chosen time. Without a time, it comes back when something changes, such as new evidence or an earlier deadline.

- **Pending closure hold** (Stored on your computer): Holds matters with only indirect completion clues until stronger evidence arrives.

   An indirect clue is not enough to close a matter. Life holds it quietly and looks for better evidence.

   The owner is asked only when the matter is about money, legal affairs, health or a promise, and nothing else can settle it.

Privacy and security: [Matters](../../matters-and-plans/matters.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
