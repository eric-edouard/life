# Remove one saved line from memory [BUILT, PR review pending]

Created: 2026-12-23
Updated: 2026-12-23
Branch: thread/remove-saved-words (on top of thread/memory-rows, #5041)
Exposure: Strict (memory deletion). The independent plan review passed at 3079b35e7b.

## Goal

The owner's words, 23 December: a tap on what Life saved opens it "so that people can delete it or edit it". #5041 opens
saved words read only. This adds Remove on the phone, taking only what was made from that line.

Working means, on made-up data: a day holds three saved lines, each with a fact, and the middle one also a card and a
matter. Removing it hides those three alone, right after and after one rereading of the day.

## Why today's door is too wide

A fact stores its exact line (`told-life:<at>`) and its day's unit, which all lines saved that day share. Deleting any
chat message adds its unit (`extraUnitRefsOf`), `dependentsOf` then takes every fact of the unit, and the unit's hash is
recorded as deleted. So one Remove would take the day. No door opens a saved line by its id today: this has never run.

## Behaviour

1. **Facts.** Those citing the line go, then the cards and matters resting on them or on the line. The day's other facts
   stay, and its hash is not recorded as deleted.
2. **The question** Life asked (`told-life:<at>#asked`) goes with its answer.
3. **Records citing the day's unit.** Life tells agents to link the unit, as a saved line can't be linked by id. A matter
   event citing this unit goes when its quote is in the removed line (`locate`) and in no remaining line of that day.
   Every other matter event, and every card, citing the unit stays, unmentioned: nothing shows it holds this line.
4. **Copies** in chats, instructions, quiet lines and reminders stay and are named, even a chat answer citing the line.
5. **A matter whose opening goes is hidden**, and all its to-do items leave the list, even those from other sources. The
   sheet counts them first.
6. **Text Life wrote from that day** (day record, episodes, situations, styles) is hidden until redone. For this unit:
   - It never takes the "could be anyone's chat" branch (`isUnsaid` in `readUnitsWithWhom`), which would hide every
     person's page: a line with no question names only the owner.
   - Every stored situation whose `shown` lists the unit is hidden, even though the unit itself stays.
   - Everyone in `about` or `subjects` of the facts that go, as they resolve now, joins the unit's people there, so their
     situation is hidden too. It is written from their page, and its `shown` names the page, not the facts on it.
7. **Phone only.** Every other caller is refused.

## What the sheet says

- Title: "Remove this from memory?"
- Body: "Life forgets this and the facts it took from it."
- Said aloud: "You said this aloud. The recording stays, so Life can still learn from it."
- Cards: "This also withdraws 2 cards."
- Matters that go: "1 matter goes with it."
- To-dos that go: "1 to-do goes with it."
- Copies: "Your chat or instructions still contain these words."
- Buttons: "Remove", "Cancel". Opened when already gone: "Already removed from memory", with no Remove.

All approved.

"You said this aloud" shows when the entry has `spoken` or `wakeStart` (a "Hey Life" ask sent by the phone has only the
second) and its own words contain the saved words (`locate`). Traced in code, not on a device: those words come from
the audio that is uploaded.

## The answers the phone reads

| Answer | Shape | The sheet |
| --- | --- | --- |
| Preview | counts, `retained` by kind, `confirm`, and new: `matters` that go, `todoItems`, `saidAloud` | asks |
| Done | `at`, with or without `rebuildError`: search already hides deleted lines when read | closes as removed |
| Done, a to-do left | `at`, `todoError` | closes as removed; a report names the to-dos |
| Already removed | refusal kind `already_removed` | on opening, says so; after Remove, closes as removed |

`confirm` covers the whole set, so a changed one comes back as a new preview, and the sheet asks again.

Once the deletion stands, no to-do makes the call throw. Today `changeMatterTodoItems` stops at the first failure and
reports only an item the list app refused. The door will try each item alone, answer `todoError`, and send one report
naming every to-do left behind, whatever stopped it, for every caller. `deleteFromMemory` will take the cards' lock
before it records: today a busy lock throws after, and a retry would say "already removed" with the card still open.

## Who can do it

| Caller | Deletion today | Saved line |
| --- | --- | --- |
| The iPhone app (`isHisPhone`) | a fact, a day's unit, an instruction | allowed |
| Main session, another app on the owner's token, `bun life memory delete` | same | refused |
| A paired or registered agent | refused | refused |

The permission is a field of `DeletionHostReads`, off by default, set only by the tool for `isHisPhone`; never of
`DeletionRequest`, which callers fill in. Refusing it to an agent's shell is #5133.

## What rereading does, and the limit

A call reads the whole day, so a fact citing one line may carry something learned from another.
- Read again, the day is read whole and all its earlier facts are replaced ("a day that loses one line is read whole on
  its next reading", `extract.test.ts`: the functions that decide it, not a model run).
- Only the night does this, for its last 7 days.

This ships with the limit: rereading older days would still miss a fact another chat got from the same call. For
`docs/operations.md`:

> Removing a saved line hides every fact that cites it. A fact citing another line may still reflect it. The night
> rereads only its last 7 days. On an older day, such a fact stays, and hidden episodes and
> day records are not rebuilt. A card citing only the day stays, and so does a matter, unless its quote is in that line
> alone.

## Build

Server
1. `deletion-targets.ts`: resolve a `told-life` message from its own file, with its question. A deleted one is
   `already_removed`. No `messageAt` on the source: that would open saved lines to `fetch`, cards and drafts too.
2. `delete-from-memory.ts`: one saved line per request, alone and whole; cuts and mixed refs are refused. Its unit stays
   (`staying`), with behaviours 3 to 6.
3. `core/refused.ts`: the kind `already_removed`. `deletion-door.ts`: `todoError` and its report.
4. `instruction-tools.ts`: the save's act carries `ref: msg:told-life|told-life:<at>`. The stored act already has `ref`,
   so nothing migrates.
5. `memory-correction-tools.ts`: the permission.

Phone
6. `MemoryReceipt`: a saved row with that ref opens the words with Remove. Older rows have no ref and stay read only.
7. `SavedWordsSheet` and `LifeAPI`: preview, counts, confirm, the four answers, and a 60 s timeout on this call.
   `MCPClient.swift:511` keeps only `invalid_arguments` today: it passes `already_removed` on as a kind.

Docs: `docs/product.md`, `docs/glossary.md`, `docs/operations.md`, `.claude/rules/memory.md`.

## Checks that would expose a wrong result

Through the real door, on made-up data:
- The Goal's day: exact facts, cards and matters reached; the others still found; `oldHashes` empty.
- The same day after one rereading with new ids, including a line with two facts of the same kind, where `succeedsOf`
  takes over nothing. Run this first, on today's code without a removal: if a matter is lost there, stop and report it.
- A matter event citing the unit: quote only in the removed line, it goes; quote also in a remaining line, elsewhere or
  none, it stays and is not in the preview. A card citing the unit stays.
- Exact `shown` keys: a first line with nobody in it hides no person's page; a situation shown the unit is hidden though
  no fact came from the line.
- "Kit is allergic to nuts", saved 40 days ago, its fact on Kit's page: Kit's situation, citing only `person:kit`, is
  hidden; another person's stays.
- A matter that goes takes its to-do items, counted first; one that stays keeps them.
- A to-do refused by the list app, one never answered, and a call that throws before trying: each answers done with
  `todoError`, the other to-dos still go, and one report names those left. A busy cards' lock: refused, nothing written.
- Said aloud: words in the spoken entry, shown; typed first and then "Hey Life, remember that", not shown.
- The question goes with its answer. A day whose only line goes has no unit. Copies stay and are named.
- Two lines, a cut and mixed refs are refused. A changed set returns a new preview and writes nothing.
- One case per row of the caller table and of the answers table.
- An ordinary chat message, a voice turn and a whole unit reach exactly what they reach today.

Kit: every line of text above, the second preview, the four answers, an old row. Then one look on screen, light and dark,
when the coordinator gives the simulator turn.

## Left out

Rereading older days, Remove from the main session, choosing copies to remove, editing saved words, Remove on older rows.

## Recovery

A deletion is one appended `deleted` correction, applied at read; the line stays in `told-life.jsonl`. Reverting the code
keeps recorded removals in force. To-do items taken off the list do not come back by themselves.

## Decisions

- 2026-12-23, coordinator: every behaviour and every line of the sheet above; older days not reread.
- 2026-12-23, two plan reviews (not passed): five gaps, then two, all confirmed against the code and answered above.
- 2026-12-23, the same-kind test, before any removal: every matter stays listed after a whole reread. When a line holds
  two facts of one kind, a matter citing only the fact loses its open step until the night places it again. One citing
  the message keeps it. This is so today, with or without Remove.

## Milestones

- [x] Plan re-check passed · R02
- [x] Server: one line's reach, answers, permission, act ref · S01
- [x] Phone: Remove, counts, four answers, timeout · P01
- [ ] Phone: iOS build, Kit tests and one look on screen, light and dark · P02
- [x] Docs and checks · C01
