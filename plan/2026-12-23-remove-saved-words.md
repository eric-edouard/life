# Remove one saved line from memory [REVIEWING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: thread/remove-saved-words (on top of thread/memory-rows, #5041)
Exposure: Strict (memory deletion). No product code before the independent plan review passes.

## Goal

The owner's words, 23 December: a tap on what Life saved opens it "so that people can delete it or edit it". #5041 opens
saved words read only. This adds Remove on the phone, and it takes only what was made from that line.

Working means, on made-up data: a day holds three saved lines with a fact on each, and a card and a matter on the
middle one. Removing the middle line hides its fact, card and matter. The other facts, cards and matters stay visible
right after, and after one rereading of the day.

## Why today's door is too wide

A fact stores its exact line (`source`: `told-life`, `told-life:<at>`) and its day's unit. For any chat message,
`planDeletion` adds the message to its day's unit (`extraUnitRefsOf`). `dependentsOf` then takes every fact of the unit,
and the unit's hash is recorded as deleted. All lines saved on one day share one unit, so one Remove would take the day.
No door opens a saved line by its id today, so this has never run.

## Behaviour

1. **Facts.** Those citing the line go, then the cards and matters resting on them or on the line. The day's other facts
   stay, and its hash is not recorded as deleted.
2. **The question** Life asked (`told-life:<at>#asked`) goes with its answer.
3. **Records citing the day's unit.** Life tells agents to link the unit, as a saved line can't be linked by id. A matter
   event citing this unit goes when its quote is found in the removed line (`locate`). Any other matter event or card
   citing the unit stays. The sheet does not mention it: nothing shows it holds this line.
4. **Copies** in chats, instructions, quiet lines and reminders stay and are named. This includes a chat whose answer
   cites the line or its fact, which today's copy match takes.
5. **A matter whose opening goes is hidden**, and its to-do items leave the list, as for a matter removed by name. This
   includes steps the matter gathered later from other sources, which is why the sheet counts them first.
6. **Text Life wrote from that day** (day record, episodes, situations, styles) is hidden until redone, with two
   corrections for this unit:
   - It never takes the "could be anyone's chat" branch (`isUnsaid` in `readUnitsWithWhom`). A line with no question
     names only the owner, so that branch would hide every person's page.
   - Every stored situation whose `shown` lists the unit is hidden, even though the unit itself stays.
7. **Phone only.** Every other caller is refused.

## What the sheet says

- Title: "Remove this from memory?"
- Body: "Life forgets this and the facts it took from it."
- Said aloud: "You said this aloud. The recording stays, so Life can still learn from it."
- Cards: "This also withdraws 2 cards."
- Matters that stay: "1 matter loses this as a source."
- Matters that go: "1 matter goes with it."
- To-dos that go: "1 to-do goes with it."
- Copies: "Your chat or instructions still contain these words."
- Buttons: "Remove", "Cancel". When already gone: "Already removed from memory", with no Remove.

All approved.

"You said this aloud" shows when the entry has `spoken` or `wakeStart`: `spoken` is set only for asks heard through the
recording pipeline (`SPOKEN_KEY`), and a "Hey Life" ask sent by the phone has only `wakeStart`. `LifeThread.swift`
already treats the two alike.
- **For the reviewer:** I have not confirmed that every ask sent by the phone leaves a recording. If one doesn't, the
  line would be untrue there.
- **Limit:** when the owner types "remember that" about something said earlier, the receipt sits on the typed entry, so
  the line does not show.

## The answers the phone reads

| Answer | Shape | The sheet |
| --- | --- | --- |
| Preview | counts, `retained` by kind, `confirm`, and new: `matters` as `{going, losingSource}` ids, `todoItems` | asks |
| Done | `at`, `reindexed: true` | closes as removed |
| Done, rebuild deferred | `at`, `rebuildError` | closes as removed: search already hides deleted lines when read |
| Already removed | refusal kind `already_removed` | says so |

`confirm` covers all of it, so a changed set comes back as a new preview, and the sheet asks again with the new counts.
A lost answer is asked again with the same `confirm`: "already removed" then means it worked.

## Who can do it

| Caller | Deletion today | Saved line |
| --- | --- | --- |
| The iPhone app (`isHisPhone`) | a fact, a day's unit, an instruction | allowed |
| Main session, another app on the owner's token, `bun life memory delete` | same | refused |
| A paired or registered agent | refused | refused |

The permission is a field of the door's host argument (`DeletionHostReads`), off by default and set only by the tool for
`isHisPhone`. It is never a field of `DeletionRequest`, which callers fill in. The `memory delete` gap in `OWNER_WRITES`
is its own PR, #5133.

## What rereading does, and the limit

A call reads the whole day, so a fact citing line C may carry something learned from line B.

- When the changed day is read again, it is read whole and every earlier fact of it is replaced. Proof: "a day that
  loses one line is read whole on its next reading" in `apps/server/src/memory/observations/extract.test.ts`. It tests
  the functions that decide this, not a model run.
- The night gathers only its last 7 days, and no other step reads an older day again.

This ships with the limit. Reading older days again is out: it would not make the claim true, as a fact from another
chat written in the same call would survive it. For `docs/operations.md`:

> Removing a saved line hides every fact that cites it. A fact citing another line may still reflect it. The night
> rereads that day's saved lines only within its last 7 days. On an older day, such a fact stays, and hidden episodes and
> day records are not rebuilt. A matter or card that cites only the day, without words from the line, stays too.

## Build

Server
1. `deletion-targets.ts`: resolve a `told-life` message from its own file, with its question. A deleted one is
   `already_removed`. No `messageAt` on the source: that would open saved lines to `fetch`, cards and drafts too.
2. `delete-from-memory.ts`: one saved line per request, alone and whole; cuts and mixed refs are refused. Its unit stays
   (`staying`), with behaviours 3 to 6.
3. `core/refused.ts`: the kind `already_removed`.
4. `instruction-tools.ts`: the save's act carries `ref: msg:told-life|told-life:<at>`. The stored act already has `ref`,
   so no stored shape changes and nothing migrates.
5. `memory-correction-tools.ts`: the permission.

Phone
6. `MemoryReceipt`: a saved row with that ref opens the words with Remove. Older rows have no ref and stay read only.
7. `SavedWordsSheet` and `LifeAPI`: preview, counts, confirm, the four answers, and a 60 s timeout on this call.

Docs: `docs/product.md`, `docs/glossary.md`, `docs/operations.md`, `.claude/rules/memory.md`.

## Checks that would expose a wrong result

Through the real door, on made-up data:
- The Goal's day: exact facts, cards and matters reached; the others still found before any rereading; `oldHashes` empty.
- The same day after one rereading with new ids, including a line with two facts of the same kind, where `succeedsOf`
  takes over nothing. Run this first, on today's code without a removal: if a matter is already lost there, stop and
  report it, as every reread day would have it.
- A matter event citing the unit: quote in the removed line, it goes; quote elsewhere or none, it stays and is not
  in the preview. A card citing the unit does the same.
- Exact `shown` keys: a first line with nobody in it hides no person's page; a situation shown the unit is hidden though
  no fact came from the line.
- A matter that goes takes its to-do items, counted first; one that only loses a source keeps them.
- The question goes with its answer. A day whose only line goes has no unit.
- Chat, instruction, quiet line and reminder copies stay and are named.
- Two lines, a cut and mixed refs are refused. A changed set returns a new preview and writes nothing.
- Preview, done, done with a deferred rebuild, already removed: each in its own shape.
- One case per row of the caller table.
- An ordinary chat message, a voice turn and a whole unit reach exactly what they reach today.

Kit: every line of text above, the second preview, the lost answer, the four answers, an old row. Then one look on
screen, light and dark, when the coordinator gives the simulator turn.

## Left out

Rereading older days, Remove from the main session, choosing copies to remove, editing saved words, Remove on rows saved
before this, and narrowing other chats' deletions.

## Recovery

A deletion is one appended `deleted` correction, and the line stays in `told-life.jsonl`. Reverting the code leaves
recorded removals in force, as they are applied at read. To-do items already taken off the list do not come back by
themselves.

## Decisions

- 2026-12-23, coordinator: reach by cited line; copies stay and are named; phone only; older days not reread; a matter
  that goes takes its to-do items; every line of the sheet; matters and cards citing only the day stay and are left out
  of the sheet; "said aloud" shows for `spoken` or `wakeStart`.
- 2026-12-23, first plan review (not passed): five gaps, all confirmed against the code and answered above.

## Milestones

- [ ] Plan re-check passed · R02
- [ ] Server: one line's reach, answers, permission, act ref · S01
- [ ] Phone: Remove, counts, four answers, timeout · P01
- [ ] Docs and checks · C01
