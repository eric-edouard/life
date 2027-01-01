# A deleted conversation's summary stays hidden when voice is off or rebuilding [DONE]

Created: 2027-01-01
Updated: 2027-01-01
Branch: t3/deleted-conversation-summaries
Work-Outcome: A summary written from words the owner deleted never shows, whatever state the voice store is in.

## Problem

`currentSummaries` (`apps/server/src/memory/people/conversation-summaries.ts`) has two readers. With a caught-up voice
store, `heldSummariesOf` maps each turn to its conversation and hides everything a deletion reached. With voice off, or
while the store rebuilds or can't be read, `storedSummariesOf` has only the stored line, whose keys name turns
(`job:index@instant author`) and no conversation. It checks turn refs and cuts alone. Reproduced with made-up data:

| Store | Whole conversation-day deleted (`unit_…`) | One turn of part 1 deleted |
| --- | --- | --- |
| caught up | hidden | both parts hidden |
| voice off | **all its summaries show** | **part 2 shows, though written from part 1's summary** |
| rebuilding | **all its summaries show** | **part 2 shows** |

It reaches `read_day`, `search` (and `summary-index-work.ts`), `fetch person:me/conversation/…`, the night's day records and
`personal/histories.ts`, all through `currentSummaries`. Every tag from v0.9.0 has this reader (from #2958); #6216 did not cause it.

A second cause, for chapter units only (a retired format, stored before conversation-days; nothing makes them now): deleting
one erases its stored row, because `writeUnits` carries kept rows over through `readUnitDays`, which leaves deleted ones out.
Life then no longer knows which conversation it was: its summary can show with the store caught up, and its conversation
stops being "frozen", so `voiceUnitsOf` builds it again as a conversation-day under a new id, so its words come back to memory. Both shown by a failing test.

## Approach

No stored shape changes and no migration.

1. **Reader without a store** (`storedSummariesOf`). Besides its turn check, hide a line made before a deletion that touched a
   day any of its turns is on. A deletion already records this: `shown` holds `day-record:<day>` for its days and the three
   after (`dayRecordKeysOf`), folded in `Deletions.hidden` with its instant, so the test is the existing
   `isHiddenUntilRedone(shownKeyOf.dayRecord(day), line.at, d)` on every turn's local day.
   - It is a test of each line alone, before any choice of the newest, so a rebuilt part 1 never shields an old part 2.
   - Later parts are covered across midnight by the three days after; a part spanning two days by testing every turn.
   - It needs no stored unit row.
2. **Deletions with no recorded day** (24 Nov to 23 Dec 2026, before #4815, and `preserveComputerCallTwinDeletions`): a `deleted` line
   with no `day-record:` key in `shown` whose `refs` or `cuts` name a `unit_…` or a turn hides every line made before it in
   this reader. Its newest instant is one field of `Deletions`.
3. **Writer keeps what it did not read.** `writeUnits` carries kept rows over from the stored file as it is, deleted ones
   included; every read of units still leaves them out (`undeleted`). `voiceUnits` decides which conversations are frozen from the
   stored chapters, deleted ones included, and still returns only undeleted ones.
4. **Reader with a store** (`heldSummariesOf`): a turn is also gone when its conversation is a deleted voice unit's `key` and its
   instant is in its `start` to `end` (`readRawUnitsByIds`), compared as instants.

Cost accepted: while voice is off or rebuilding, a deletion of anything on a day (a chat message too) hides that day's and the
next three days' older summaries. They return with the store. This is memory's rule already: hiding one too many costs a
redo, one too few shows words he deleted. Nothing is read again by a model because of 1 or 2: this reader returns no `stale`.

Not repairable: a chapter deleted before this change has lost its row, so 4 cannot place it. Reported, not guessed: failing closed
with a caught-up store would summarise older conversations again, a model spend that needs the owner's yes.

Rejected: stored spans for the reader without a store (rows can be gone), chaining parts by silence (media and long turns
break it), opening the voice store while voice is off (`voice-off-summary-no-store`), hiding every summary while unavailable.

## Checks

Each new case fails before the fix. Voice off and rebuilding, each: unit deleted; its row also missing; turn and cut in part 1
(both parts hide); a part over midnight with the second day's unit deleted; part 1 made again and part 2 not; part 2 after
midnight, more than 5 minutes later; a deletion with no recorded day, for a unit, a turn and a cut; one made after the deletion shows; a day out of
reach stays; no deletion shows all. Cases use a deletion written by the real door where the day keys matter. Store caught
up: a chapter deleted through `deleteFromMemory` keeps its row, hides its summary, is absent from every unit read and its
conversation is not built again; another conversation at the same time stays. Existing cases stay green.

## Milestones

- [x] Independent plan review · M1
- [x] Reader, writer and regression cases · M2
- [x] Independent strict review, land on main · M3

## Outcome

Both readers and the writer changed as planned. With the chapter kept in place but its conversation no longer frozen, the
deletion's own rebuild wrote a new undeleted unit for it: the worse half of the second cause, now covered by the same case.

The strict review found two more, both fixed here. The night read a deleted conversation's words again (the voice server keeps
them, and the deletion names the unit alone), sent them to the model and stored a summary newer than the deletion; the voice
cards' read did the same. Both now cut their conversations through `readSpokenConversations`. And a chapter's row was looked up
in the index, which can be a write behind: it is read from the day files (`readDeletedUnitOf`), replacing step 4's `readRawUnitsByIds`.
Summaries such nights already stored are newer than the deletion, so the reader without a store also hides every line on a day
a whole unit was deleted, whenever it was made. Left: one made again after a unit deletion that recorded no day.

The recheck found the same cause one layer down: a conversation-day deleted whole was built again from its turns by the watcher's
arrival reads and by `gather`, for the naming, matter, episode and extraction models. A chat-day had it too. `gather` and
`voiceUnits` now leave out a deleted unit, and `writeUnits` keeps its row.
