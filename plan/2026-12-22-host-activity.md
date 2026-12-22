# One activity read of everything the host does [REVIEWING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/mac-life-system-overview
PRs: #4636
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

1. **One arrival line, `source.arrived`**: `{source, count, units}` for the unit writer's sources, where `count` is the rise in `stats.items` and `units` the ids that rose. The five other inputs log the same line where they write or first see something new, with a count and no ids. No line when nothing arrived. No key file. `watch.index` goes.
2. **The chain is opaque ids already in Life's records.** The observer's and the appointment reader's `run.start` get `units`; the observer's `run.end` gets the `matters` it wrote; `agent-service.turn` gets its `matter`. Unit → run → matter → turn reads from the log alone. A run names what it was shown, so an item it ignored shows as read with no matter.
3. **One read, `readHostActivity`** (`host/status/`):
   - `summary`: per hour, layer and source: counts and failures.
   - `events`: every line, newest first, by cursor, filtered by layer, source or id. Acts from `readActionLog` are merged in as `{at, act, ref}`, without words.
   - `content`: one event by its id. For an arrival, the newest `count` lines of each unit, opened through `findUnit` (deletions and hidden sources applied). For an act, its `what` and `allowedBy`, checked against hidden sources.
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

- A made-up message, a voice turn, a mail and a 40-item chunk each followed by id to a settled agent turn, from the log alone.
- One test per input: the unit writer's sources and each of the five others log one arrival, and a second tick logs none.
- Each row of the caller table, allowed or refused.
- A log written from made-up data holding a phone number, an address and a sentence contains none of the three.
- Deleting and hiding remove words at `content`; `events` never has any.
- Live: one day of arrivals per source against each archive's own count.

Known limit: a message that arrives late or out of order is counted, but `content` shows the unit's newest lines, so it may show its neighbour.

## Not doing

A tracing library, a trace id, a second log or database, one line per tick of every fast job, a live stream (a poll is enough), content in the log, the overview screen.

## Milestones

- [ ] Every job is in the health read · bounded, no new contract, PR #4636
- [ ] Arrivals and refs in the log
- [ ] One activity read with three levels
- [ ] A day of live proof, and the gaps it finds against the source and job lists

## Review

22 Dec 2026, Gemini Neon on f0af27aa9: reshape. Taken: opaque ids only, no key file, the five inputs beside the unit writer, access by phone and local key, acts without words at `events`, layer from `LogKind`. Not taken: `findRef` opening a hidden source's message by its id is documented behaviour (SECURITY.md: the archive's reads still reach it), so this read checks for itself.
