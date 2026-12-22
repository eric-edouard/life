# Handed work is kept per ask [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: handed-work-keeps-every-result
Issue: [#4620](https://github.com/eric-edouard/life/issues/4620)
PRs: none yet

## Goal

Every ask the main session hands to an agent owes its own result, even when one thread entry hands the same agent two asks, or hands it another while the first is undelivered or unread.

Today `handed_work` (primary key entry and assignment) and its record, cursor `work:<entry>:<assignment>`, hold one ask per entry and assignment. The second is dropped, its worker does it, and `report_work_result` answers "Not done". The owner approved the stored change on 22 Dec 2026.

## Change

The told ask's ledger id is already the idempotency key of the ledger and of `ask.told`. It becomes the key here too.

1. **Store:** `handed_work` gains `ask text not null primary key`, and an index on the entry the old key served; the other columns stay. The record moves to `work:<entry>:<ask>`: the entry stays first, so deleting it still removes each record (`thread-writes.ts`).
2. **`recordToldWork`:** `insert or ignore` by ask. The conditions of `recordHandedWork` on dates, subject and unread results go: a replay is the same id, a new ask is a new id. Nothing is recorded on an entry he deleted.
3. **`moveHandedWork`:** by ask, one update of `assignment_id`; the record's name no longer changes. It moves the ask from where it is now, so a second move works too, and an old record of the same entry on the new worker no longer hides it. A waiter that awaited the old worker awaits the new one as well, and keeps the old one while a result of it is unread.
4. **Reads** join on ask, `handedActivityOf` included, which builds the record's name itself. `HANDED_END` is worked out per ask (`estimateOf` too). `handedWorkOfEntry` still gives one row per assignment, the oldest ask still owed, else the newest, so the phone and the main session's history show what they show today. `toldOnMatterOf` gives an entry's words once per kind.
5. **`report_work_result`** takes optional `asks`: the told asks this result answers. Without it, one report settles every ask its worker was given and still owes, as today. What is still owed comes back with the receipt. Added after the PR review: records alone did not save a second result reported on its own, because the first report settled both.
6. **Unchanged:** an ask it was never given stays owed; wakes; the wire.

Not chosen: folding the record into `handed_work`'s columns. It would touch every read and the deletion for no gain here.

## Migration (category C)

`STORE_STEPS` gains `handed-work-per-ask`, `STORE_VERSION` 21 to 22. `runStoreSteps` takes the backup and runs it in one transaction.

- Copy to a temporary table, drop, create under the final name, insert. Never `alter table … rename`: two triggers name the table, and SQLite refuses it by default (this Mac's build allows it, so only Windows might have failed).
- **Keep each `rowid`**: subject boundaries (`subjectBoundaryOf`) compare it.
- `ask` comes from the row's record. A row without one (handed before 17 Dec, or whose entry he deleted) keeps its history under `before:<entry>:<assignment>`, which no ledger id can equal.
- Should two rows hold the same ask (a move replayed by older code), the newest row takes it and the other counts as without a record.
- Each record is renamed with its value untouched. A record with no row is read by nothing today and goes.

Live store, read-only, 22 Dec: 24 rows, 7 with a record, no duplicate ask, 4 results owed on open work.

## Proof

- Regression case `handed-work-second-ask-lost`: the issue's three cases, each failing on main, with requests-only on and off.
- Replay of a told ask, delivered or not, changes nothing. Deleting an entry with two asks removes both records.
- The step on a made-up v21 store: owed, delivered, unread, without a record, duplicate ask; rowids kept, records readable, same shape as a fresh store, a second run does nothing.
- The step on a private copy of the live store: same rows and same owed results before and after. Counts only leave the Mac.

## Outcome

- Independent plan review (Opus 5.6, 487cacb8a4): reshape. Both blockers are folded in above: the reader that builds the record's name itself, and the rename.
- The three cases fail on main and pass here, requests-only on and off.
- Private copy of the live store: 24 rows, 7 records and every other cursor identical, 4 still owed, 0.7 s. The copy is deleted.
- Not run on a Windows host: the step test sets SQLite's default (`legacy_alter_table = 0`) instead.

## Milestones

- [x] Plan review · H1
- [x] Code, step and tests · H2
- [ ] Review and merge · H3
- [ ] Live on the owner's Mac · H4
