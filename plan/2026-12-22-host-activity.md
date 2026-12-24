# One activity read of everything the host does [DONE]

Created: 2026-12-22
Updated: 2026-12-24
Branch: t3/host-activity-read
PRs: #4636, #4639, #4641, #4648, #4656
Work-Outcome: The owner can see everything his host takes in, works out and does, from one line an hour down to the message itself, through one read that every surface shares.

## Goal

The owner wants a host overview (Capture, Memory, Agents) on the Mac and Windows. His ruling of 22 Dec 2026: build the clean shared interface first, so the screen forces the code clean instead of adding plumbing. He also wants levels of detail, "literally everything that's happening including the content". The screen itself is a later plan with its own design pick.

## Verified on the live log, 22 Dec 2026

- One log, one writer (`core/log.ts`): 84,011 lines in 8 days, none malformed.
- Messages, mail, voice, photos, health, notes and screen time reach memory through `memory/units/unit-writer.ts`. `diffUnits` knows which units changed, their source and item counts; `watch-index.ts` drops it. No line says what arrived.
- Five inputs have their own writer: the to-do list (`todo-list-read.ts`), message files (`message-files.ts`), assistant imports (`imports.ts`), payments and places (read by `events/event-channels.ts`). Git is stored only: nothing arrives.
- `watch.index` is 7,036 of 19,536 lines a day. Of 2,586 today, 2,577 added and removed no unit.
- Raw message refs hold phone numbers, mail ids and site names, change form between stages, and leave `turn_input` when a turn settles. Unit and matter ids (`unit_…`, `matter_…`) are opaque, already allowed in the log (`IDS`) and stable.
- `isHisOnly` refuses agent claims only: a paired ChatGPT or Claude app passes it. `isHisPhone` is the phone alone.
- `readActionLog` returns the owner's words and draft text on every act.

## Shape

1. **What came in is counted when it is read; what memory wrote is logged.**
   - *Items in*, per hour and source: the dated messages the sources themselves hold for that hour (`readSourceEvents`, the reader every memory step uses), his deletions applied and hidden sources left out (`isSourceHidden`), so an edit, a regrouping or old mail being fetched is never "new". An imported export (`imported`) is left out: it came in the day he dropped it in, and its run says so. No arrival line and no counter: the archive's own count also takes edits, deletions, attachments and history.
   - `memory.units` `{source, units}`: the unit ids the watcher's two writers wrote (`publishTodayUnits`, `syncVoiceUnits`), from their one door (`indexLocked`), for every source. None when nothing was written. It replaces `watch.index`. The night's rebuild (`publishUnits`) keeps its own run lines.
   - Payments, places and the to-do list have no unit: payments and places are windows read again by whoever waits on them; the to-do list already logs `sync.pull` with its line count.
2. **The chain is opaque ids already in Life's records.** The observer's and the appointment reader's `run.start` get `units`. After `appendMatterEvents` accepts a chunk, one `matter.written` `{matter, units}` per matter written, its units those of the chunk's items the matter cites: an item it ignored links to nothing, and a refused write logs nothing. `agent-service.turn` gets its `matter`. Unit → matter → turn reads from the log alone.
3. **One read, `host/status/host-activity.ts`**, a function a level:
   - `summary`: per hour, layer and source: items in (counted from the sources), units written, failures.
   - `events`: every line, newest first, by cursor, filtered by layer, source or id. Acts from `readActionLog` are merged in as `{at, act}`, without words or `ref` (a chat act's ref holds a phone number). A page never splits one instant, since `readActionLog` pages by strict `before`; it is not read when the filter leaves acts out. An act's id carries its instant, so `content` reads that instant alone.
   - `content`: one event by its id. For `memory.units`, a page of each unit's words as they are now, through the same reader as `fetch` (`readFetch`), so his deletions, cuts and hidden sources apply. For an act, what `read_action_log` already shows the same caller.
4. **Layer comes from `LogKind`**, one exhaustive map: a new kind with no layer does not compile.
5. **The backup logs `run.end` when it succeeds.** It was the one long job whose success only its status file knew. The night, the backfill and the hourly to-do read already log what they did; a line per tick would say "ended" where nothing ran.

## Rules kept

- The log holds no content and no raw message ref. Words are read when asked for and stored once.
- A failure to log never stops a write to memory.
- No stored memory changes shape. Older lines stay readable without ids.

## Who can read it

| Caller | Result |
|---|---|
| His phone's app | not yet: no phone screen reads it. Then `isHisPhone`, through the connector, all levels |
| His Mac's or PC's own app, local key, loopback route in `status-reads.ts` | all levels |
| Paired model app (ChatGPT, Claude) | refused |
| Registered agent, full power or `reads`; paired agent app; main session | not offered; refused |
| Any website or other device | refused by the existing admission |
| A deleted message, a hidden source, a unit no longer there | the line stays, its words do not; the read says which when `findUnit` can tell, else "not available" |

## Checks

- A made-up message, a voice turn and a mail each followed by id to a settled agent turn, from the log alone.
- A chunk of 40 items where one unit is ignored and another writes a matter: the ignored one links to no matter. A stale or busy write logs none.
- What memory wrote logs one `memory.units` per source, ids alone; a tick that wrote nothing logs none.
- Items in: an edited message, a regrouped voice conversation and a fetched old mail add nothing to the hour they were read in.
- One page of two acts at the same instant shows both, and the next page neither.
- Each row of the caller table, allowed or refused.
- A log written from made-up data holding a phone number, an address and a sentence contains none of the three.
- At `content`: a deleted message, a deleted unit and a hidden source show no words. `events` never has any.
- Live: one day of items in per source against each archive's own rows for that day, and how long one day's summary takes.

## Not doing

A tracing library, a trace id, a second log or database, one line per tick of every fast job, a live stream (a poll is enough), a poller or seen-file for payments and places, content in the log, the overview screen.

## Milestones

- [x] Every job is in the health read · bounded, no new contract, #4636 and #4641
- [x] What memory wrote, and the id chain, in the log, #4648
- [x] One activity read with three levels, local routes
- [x] A day of live proof, and the gaps it finds against the source and job lists (24 December, on the log of the 23rd)
  - Works: the summary answers in under a second with nothing unreadable; a page of events and one unit or act in content answer well under a quarter of a second; a unit id leads to its matter, and the matter to its agent turn. Gmail, Instagram, LINE, phone and notes matched their archive's rows exactly; the others differed for known reasons (reactions, joined screen stints, hidden duplicate voice turns). iMessage and Mail could not be compared (no Full Disk Access from a terminal).
  - Gaps: every nightly start after 22 December was cut short, so no backup was made (#5317). Recurring failures are in #5318. The `localDate is not defined` errors of 22 December did not come back in the logs of the 23rd or the morning of the 24th.

## Review

22 Dec 2026, Gemini Neon on f0af27aa9: reshape. Taken: opaque ids only, no key file, the five inputs beside the unit writer, access by phone and local key, acts without words at `events`, layer from `LogKind`. Not taken: `findRef` opening a hidden source's message by its id is documented behaviour (SECURITY.md: the archive's reads still reach it), so this read checks for itself.

22 Dec 2026, Gemini Neon on aad88c897: reshape. Taken: a rise in a unit's items is not an arrival, so counts come only from where new items are counted; matter links per matter and after the write is accepted; no payments and places; the added checks. Not taken: leaving acts out, since one entry point is what the owner asked for.

22 Dec 2026, Gemini Neon on c5e2fd2b6: reshape, one blocker: the archive's copy count takes edits, deletions, attachments and backfill, so it is not a count of arrivals. Settled by deletion: no arrival line at all, items are counted from their own dates when read. Its notes on act ids, page boundaries, `ref`s and `isHisPhone` are taken. The id chain and `content` through `readFetch` were confirmed buildable as written.

22 Dec 2026, Gemini Neon on #4656 at 5aaeddefa849: blocked on paging and cost, access clean. Taken: a page merges the log and the acts under one limit and ends only when both do; the voice count reads the day's turns alone; a hidden source is never read; an act's id survives another's deletion; deleted and hidden units tested for real.

22 Dec 2026, Gemini Neon on 501323ffafbe: the first findings settled, one new blocker: lines out of order could move the acts' cursor forward and repeat an act. Taken with its fix and its case as a test.
