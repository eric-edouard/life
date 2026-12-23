# Remove one saved line from memory [REVIEWING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: thread/remove-saved-words (on top of thread/memory-rows, #5041)
Exposure: Strict (memory deletion). No product code before the independent plan review clears.

## Goal

The owner's words, 23 December: a tap on what Life saved opens it "so that people can delete it or edit it". #5041 opens
saved words read only. This adds Remove, and it takes only what was made from that line.

Working means, on made-up data: a day holds three saved lines, with a fact on each, a card and a matter on the middle
one. Removing the middle line hides its fact, card and matter. The other two facts, their cards and their matters stay
visible right after, and after the next night.

## Why today's door is too wide

A fact stores its exact line (`source`: `told-life`, `told-life:<at>`) and its day's unit. For any chat message,
`planDeletion` adds the message to its day's unit (`extraUnitRefsOf`), and `dependentsOf` then takes every fact of the
unit and records the unit's hash as deleted. All lines saved on one day share one unit, so one Remove would take the day.
Today no door opens a saved line by its id, so this has never run.

## Approved behaviour

1. Reach: facts citing that line, then the cards and matters resting on those facts or on the line itself. The day's
   other facts stay and its unit hash is not recorded as deleted.
2. The question Life asked (`told-life:<at>#asked`) goes with its answer.
3. Copies in chats, instructions, quiet lines and reminders stay, and the preview lists them (`retained`). This includes
   a chat whose answer cites the line or its fact, which today's copy match takes (`threadEntriesHolding`, by refs as
   well as words). A matter event that only repeats the words stays too.
4. The day's derived reads (day record, episodes, situations, styles) are hidden until redone, as for any deletion.
5. The phone shows the counts, waits longer than a read, and asks again when the answer is a second preview.

What he reads before confirming:

- Title: "Remove this from memory?"
- Body: "Life forgets this and what it learned from it."
- When reached: "This also withdraws 2 cards." and "1 matter loses this as a source."
- When a matter was opened from it, so the matter itself goes: "1 matter goes with it." New line, needs approval: the
  door hides a matter whose opening rests on what is removed, and "loses this as a source" would be untrue there.
- When copies stay: "Your chat or instructions still contain these words."
- Buttons: "Remove", "Cancel"

## Does the day's rereading replace a fact informed by the removed line?

A call reads the whole day, so a fact citing line C may carry something it learned from line B.

**Yes, once the day is read again. But only days in the night's last 7 are read again.**

- The changed day is read whole, never continued from its old reading, and that reading replaces every earlier fact of
  the day. Proof: the new case in `apps/server/src/memory/observations/extract.test.ts` ("a day that loses one line is
  read whole on its next reading"). It covers a middle line, the last line and a day read in two parts. It tests the
  functions that decide this, not a model run.
- Until then the informed fact stays visible, also proven there. If the line was the day's only one, the unit goes and
  nothing of it stands.
- The night gathers `lastDays(now, DAYS)`, with `DAYS = 7` (`units/gather.ts`, `night/nightly.ts`). The door republishes
  an older day's unit (`readDaysAgain`) but calls no model. Only the history backfill reads older weeks, each once, so an
  informed fact on an older day already read stays for good.
- The same limit already affects every other chat message, the other way round: deleting one on an older day hides all
  that day's facts, and nothing brings the innocent ones back. Not changed here.
- A fact in another day, written while a call was shown the removed fact as an earlier one, is not found by any
  deletion today. Not changed here.

**Decision D1, for the reviewer and coordinator.** Recommended: the night also reads older days that lost a saved line.
Without it, "what it learned from it" is not fully true for old lines. No new stored state: the days come from the
`deleted` corrections naming a `told-life` line, due while the unit's latest reading is older than that deletion. Each
runs `episodes` and `extract` over that one day, on a full gather (the backfill's text-only gather leaves voice out),
under the night's own lock and spending guard. Cost: a few model calls per old day, once. The alternative is to ship
without it and record the limit in `docs/operations.md`.

## Who could newly do what

| Caller | Can do today | With an open door | This plan |
| --- | --- | --- | --- |
| The iPhone app (`isHisPhone`) | delete a fact, a whole day's unit, an instruction | remove one saved line | allowed |
| Main session, on the owner's words of that turn | same | same | allowed: narrower than the whole day it can already take |
| Another app paired on the owner's token (a chat assistant) | same, as the tool accepts any token with no agent claim | same | refused |
| A paired or registered agent | refused (`isHisOnly`, `allowedAgentRoles: ["main"]`) | refused | refused |
| `bun life memory delete` | same as the phone | same | refused |

The door takes an explicit permission for saved lines, off by default. Only the tool sets it, for `isHisPhone` or the
main session. A caller that forgets it is refused.

Two things seen, not changed here:
- An app paired on the owner's token can already delete a whole day. This plan neither widens nor narrows that.
- `memory delete` is missing from `OWNER_WRITES`, while `instructions delete` is there, so the CLI's own check does not
  refuse it to a registered agent's shell. It deserves its own small fix. Saved lines are safe from it by the default above.

## Build

Server
1. `deletion-targets.ts`: resolve a `told-life` message from its own file. No `messageAt` on the source: that would also
   open saved lines to `fetch`, cards, matters and drafts, which nobody asked for.
2. `delete-from-memory.ts`: a saved line goes alone, one per request, whole. Mixed refs and cuts are refused. Its unit is
   treated like a voice chapter that stays (`staying`): not reached, its hash not recorded, its derived reads hidden, its
   day republished. Word matches and thread entries go to `retained`, bound to `confirm`.
3. `instruction-tools.ts`: the save's act carries `ref: msg:told-life|told-life:<at>`. The stored act already has `ref`,
   so no stored shape changes and nothing migrates.
4. `memory-correction-tools.ts`: the permission above.
5. D1, if approved.

Phone
6. `MemoryReceipt`: a saved row with that ref opens the words with Remove. Rows saved before this have no ref and stay
   read only.
7. `SavedWordsSheet`: Remove, preview, confirm with counts. A changed preview shows the new counts and asks again; it
   never reads as done. A lost answer says it is not known yet and reads again; it never says "failed".
8. `LifeAPI`: the call passes its own `timeout`, 60 s, as the door may republish and reindex.
9. Removed already: the sheet says "Already removed from memory" and offers no Remove.

Docs: `docs/product.md`, `docs/glossary.md`, `.claude/rules/memory.md`, `docs/operations.md`, `SECURITY.md` if its list
of who can delete changes.

## Checks that would expose a wrong result

- The Goal's day, through the real door: exact facts, cards and matters reached; the other two facts still found by
  search before any rereading; `oldHashes` empty.
- The question goes with its answer. A day whose only line goes has no unit.
- The saving chat, an instruction, a quiet line, a reminder and a matter event holding the words all stay and are listed.
- Mixed refs, a cut and two lines are refused. A changed plan returns a new preview and writes nothing.
- One case per row of the caller table, allowed and refused.
- An ordinary chat message, a voice turn and a whole unit reach exactly what they reach today.
- D1: a day 30 days old is due once, then not again. A failed call leaves it due.
- Phone, by Kit tests: counts in the text, second preview asks again, timeout, lost answer, already removed, old row.
- One look on screen, light and dark, when the coordinator gives the simulator turn.

## Left out

Choosing copies to remove from the sheet, editing saved words, Remove on rows saved before this, and narrowing other
chats' deletions.

## Recovery

A deletion is one appended `deleted` correction, and the source line stays in `told-life.jsonl`. Reverting the code
leaves recorded removals in force, as they are applied at read.

## Milestones

- [ ] Independent plan review · R01
- [ ] Server: one line's reach, permission, act ref · S01
- [ ] Night reads older days that lost a line (D1) · S02
- [ ] Phone: Remove, counts, second preview, timeout · P01
- [ ] Docs and checks · C01
