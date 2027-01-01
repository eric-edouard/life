# A deleted conversation's summary stays hidden when voice is off or rebuilding [DRAFTING]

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

It reaches `read_day`, `search`, `fetch person:me/conversation/…` and the night's day records. The reader dates from
#2958 (10 Dec 2026); #6216 did not cause it. Also: a stored chapter unit's id is not `voiceUnitId(conversation, day)`, so
deleting one may not hide its summary even with the store caught up; prove it, then cover it by the same lookup.

## Approach

No stored shape changes and no migration: the answer is already in stored units.

1. One helper reads the deleted `unit_…` refs' stored rows, deleted ones included (`readRawUnitsByIds`): the voice ones
   give `key`, `start`, `end`; other sources are ignored; ids with no stored row are **unplaced**.
2. `storedSummariesOf` hides a line when a turn of it is gone or cut, or its instant is inside a deleted voice unit's span,
   or the line was made before an unplaced unit's deletion (fail closed: it may be that conversation).
3. It also hides a later part: a line made before that deletion that starts after the hidden line, on the same local day
   its last turn is, or within `CONVERSATION_ENDS_AFTER` of it. Repeated along the chain, for three parts or more. The
   store that knows the exact cut is unavailable, so another conversation later that day may hide until it is back.
4. `heldSummariesOf` also counts a turn as gone when its conversation is a deleted unit's `key` and its instant is in the
   span, which covers chapters. Its `voiceUnitId` check stays for units with no stored row.

Rejected: opening the voice store while voice is off (`voice-off-summary-no-store`), storing units on new summaries (does
nothing for existing ones), hiding every summary while unavailable (loses the reason the fallback exists).

## Input classes and checks

Regression cases in `conversation-summaries.test.ts`, each failing before the fix, for voice off and rebuilding:
unit deleted; turn of part 1 deleted; cut in part 1; unit with no stored row (older summaries hide, one made after shows);
another day's summary and a deleted chat unit change nothing; no deletion shows all. Store caught up: a deleted chapter
unit hides its summary; another conversation at the same time stays. Existing cases stay green.

## Milestones

- [ ] Independent plan review · M1
- [ ] Fix and regression cases · M2
- [ ] Independent strict review, land on main · M3

## Outcome
