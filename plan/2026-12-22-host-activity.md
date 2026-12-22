# One activity read of everything the host does [REVIEWING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/mac-life-system-overview
PRs: #4636, #4641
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

1. **What came in and what memory wrote are two facts, each logged where it is known.**
   - `source.arrived` `{source, count}`, only where code already counts new items: an archive copy (`Copied.messages` in `archive.ts`: chats, mail, notes), the to-do list (`todo-list-read.ts`), message files (`message-files.ts`) and assistant imports (`imports.ts`).
   - `memory.units` `{source, units}`: the unit ids a unit writer wrote (`diffUnits`' `written`), with no count of messages. It covers every source, those Life reads straight from an app's store included (iMessage, Apple Mail, calls, health, screen time, voice). It replaces `watch.index`.
   - Neither line when nothing came in or was written. A regrouped conversation, a changed day or an edit is "memory updated", never "arrived".
   - Payments and places log nothing: they are windows read again by whoever waits on them, and nothing in Life knows which are new. The read says so rather than guess.
2. **The chain is opaque ids already in Life's records.** The observer's and the appointment reader's `run.start` get `units`. After `appendMatterEvents` accepts a chunk, one `matter.written` `{matter, units}` per matter written, its units those of the chunk's items the matter cites: an item it ignored links to nothing, and a refused write logs nothing. `agent-service.turn` gets its `matter`. Unit → matter → turn reads from the log alone.
3. **One read, `readHostActivity`** (`host/status/`):
   - `summary`: per hour, layer and source: items in, units written, failures.
   - `events`: every line, newest first, by cursor, filtered by layer, source or id. Acts from `readActionLog` are merged in as `{at, act, ref}`, without words: one page is the newest of both, cut at the page size.
   - `content`: one event by its id. For `memory.units`, a page of each unit's words as they are now, through the same reader as `fetch` (`readFetch`), so his deletions, cuts and hidden sources apply. For an act, what `read_action_log` already shows the same caller.
4. **Layer comes from `LogKind`**, one exhaustive map: a new kind with no layer does not compile.
5. **Supervised jobs that run every 30 minutes or less often log `run.end` on success**, the backup included. Faster ones log failures and recoveries only: their latest success is in the health read.

## Rules kept

- The log holds no content and no raw message ref. Words are read when asked for and stored once.
- A failure to log never stops a write to memory.
- No stored memory changes shape. Older lines stay readable without ids.

## Who can read it

| Caller | Result |
|---|---|
| His phone's app (`isHisPhone`), through the connector | all levels |
| His Mac's or PC's own app, local key, loopback route in `status-reads.ts` | all levels |
| Paired model app (ChatGPT, Claude) | refused |
| Registered agent, full power or `reads`; paired agent app; main session | not offered; refused |
| Any website or other device | refused by the existing admission |
| A deleted message, a hidden source, a unit no longer there | the line stays, its words do not; the read says which when `findUnit` can tell, else "not available" |

## Checks

- A made-up message, a voice turn and a mail each followed by id to a settled agent turn, from the log alone.
- A chunk of 40 items where one unit is ignored and another writes a matter: the ignored one links to no matter. A stale or busy write logs none.
- One test per counted input: new items log one `source.arrived` with the right count, a second tick logs none.
- A regrouped voice conversation, a unit that moves day, an edited message and a screen-time stint log `memory.units` and never `source.arrived`.
- Each row of the caller table, allowed or refused.
- A log written from made-up data holding a phone number, an address and a sentence contains none of the three.
- At `content`: a deleted message, a deleted unit and a hidden source show no words. `events` never has any.
- Live: one day of `source.arrived` per archive against that archive's own row count.

## Not doing

A tracing library, a trace id, a second log or database, one line per tick of every fast job, a live stream (a poll is enough), a poller or seen-file for payments and places, content in the log, the overview screen.

## Milestones

- [ ] Every job is in the health read · bounded, no new contract, PR #4636
- [ ] Arrivals and refs in the log
- [ ] One activity read with three levels
- [ ] A day of live proof, and the gaps it finds against the source and job lists

## Review

22 Dec 2026, Gemini Neon on f0af27aa9: reshape. Taken: opaque ids only, no key file, the five inputs beside the unit writer, access by phone and local key, acts without words at `events`, layer from `LogKind`. Not taken: `findRef` opening a hidden source's message by its id is documented behaviour (SECURITY.md: the archive's reads still reach it), so this read checks for itself.

22 Dec 2026, Gemini Neon on aad88c897: reshape. Taken: a rise in a unit's items is not an arrival, so counts come only from where new items are counted; matter links per matter and after the write is accepted; no payments and places; the added checks. Not taken: leaving acts out, since one entry point is what the owner asked for.
