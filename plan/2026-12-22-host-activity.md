# One activity read of everything the host does [REVIEWING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/mac-life-system-overview
Work-Outcome: The owner can see everything his host takes in, works out and does, from one line an hour down to the message itself, through one read that every surface shares.

## Goal

The owner wants a host overview (Capture, Memory, Agents) on the Mac and Windows. His ruling of 22 Dec 2026: build the clean shared interface first, so the screen forces the code clean instead of adding plumbing. He also wants levels of detail, "literally everything that's happening including the content". The screen itself is a later plan with its own design pick.

## Verified on the live log, 22 Dec 2026

- One log, one writer (`core/log.ts`): 84,011 lines in 8 days, none malformed.
- Every source reaches memory through `memory/units/unit-writer.ts`. `diffUnits` knows which units changed and their source; the callers in `watch-index.ts` drop it. No line says what arrived.
- `watch.index` is 7,036 of 19,536 lines a day. Of 2,586 today, 2,577 added and removed no unit.
- Raw refs last from arrival to agent: `MatterBatchItem.ref`, matter event `refs`, the turn's `matter_id` and `turn_input`. No trace id is needed.
- Job health reads only names in `JOB_TIMEOUTS`. `watch.requests_for_owner` failed 106 times today, unseen. Seven more jobs keep a status file and are not listed.
- `openById` already opens any ref, with deletions applied.

## Shape

1. **Arrivals, at the one door.** The unit writer's callers log `source.arrived` once per source and write that brought new items: `{source, count, refs, units}`, ids only. New items are those whose event key is not in a small file of today's keys in the watch state (ids only, the pattern of `matter-seen.json`), so late and out-of-order messages count and a restart repeats nothing. The night and a backfill log a count per source with no refs. `watch.index` goes.
2. **Runs name what they read.** `memory.matter-observer` and `memory.arrival-appointments` put their items' refs on `run.start`. The matter log and the agent service store already hold the rest of the chain.
3. **One read, `readHostActivity`** (`host/status/`), his token only, on the connector and the local key, never on an agent's `reads` surface:
   - `level: "summary"`: per hour, layer and source: counts, failures.
   - `level: "events"`: every line, newest first, by cursor, filtered by layer, source or `ref`. It merges the log with `readActionLog`, which already holds settings, sends and to-do changes.
   - `level: "content"`: the same events, with the words behind a line's refs, read through `openById` at that moment, at most 20 refs a page.
   A `ref` filter returns one item's path: arrived, read, matter, turn.
4. **Layer is worked out in one place**, from the line's `category`, as an exhaustive map: a new kind with no layer fails to compile.
5. **Successful backups log `run.end`.**

## Rules kept

- The log holds no content. Words are read when asked for, so a deleted message shows as deleted everywhere, and nothing is stored twice.
- A failure to log or to keep the key file never stops a write to memory.
- No stored memory changes shape. Older log lines stay readable: they show without refs.

## Who can read content

| Caller | Result |
|---|---|
| His phone's token, his Mac's local key | all levels |
| Registered agent, `reads` turn, paired agent app | tool not offered; refused |
| A ref he deleted | shown as deleted, no words |
| A source he hid from memory | shown as hidden, no words |
| A ref that no longer resolves | the line stays, "no longer there" |

## Checks

- A made-up message goes in and is followed by its ref to an agent turn through `readHostActivity` alone.
- Same message seen by two ticks, a restart between them, and one arriving out of order: one arrival each.
- Deleting it removes its words from every level. Hiding its source does too.
- No words in the log: the existing content net, plus a test that writes a known sentence and greps the log.
- Live: one day of arrivals per source against each archive's own count.

## Not doing

A tracing library, a second log or database, a live stream (a poll is enough), content in the log, the overview screen.

## Milestones

- [ ] Every job is in the health read · bounded, no new contract, separate PR
- [ ] Arrivals and refs in the log
- [ ] One activity read with three levels
- [ ] A day of live proof, and the gaps it finds against the source and job lists
