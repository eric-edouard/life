# Finishing Android parity: coordinating and reviewing [READY]

Reference for the coordinator and the reviewers of [the work orders](work-orders.md). Builders read [Finishing Android parity](finish.md) and don't need this page.

## Roles

| Role | Who | Does | Never |
| --- | --- | --- | --- |
| Coordinator | The parity thread | Picks orders, writes briefs, owns the shared files, sends to review, lands, updates the state table | Builds features beside coordinating |
| Builder | `gemini-helium` on `antigravity`, `thought_level: high` (the owner's rule of 24 December), one warm thread per track | One order at a time, start to end | Merges, starts agents, widens the order |
| Reviewer | A fresh session each time, on the model `model-router` names for a strict review | Reads the exact head against this page | Fixes what it reviews |
| Owner | | Wants, spending, new third parties, real devices | Is asked what code or docs can answer |

At most three builders, on different tracks. Only one order that edits `answers/` runs at a time. No new order starts while more than six Android PRs are open, or while main's Android run is red.
A stack is at most two PRs. A third means the order was cut wrongly: stop and tell the coordinator.

## The coordinator's loop

1. Read the state table in [the work orders](work-orders.md), open PRs, and main's last Android run. Red comes first.
2. Land what is clear: record the reviewed head and proof, then `tools/merge-pr.sh`. One queue at a time.
3. Send finished heads to review. Send findings back to the same builder in one message.
4. Start the next order whose "after" orders have landed. Copy the brief below and add only what the builder can't find.
5. After each landing: update the row marks, the state table, and `apps/android/AGENTS.md` with the lines builders left.
6. Once a day: `git log <last commit read>..origin/main -- apps/ios fixtures/wire` and give each new behaviour a row and an order.
7. After each wave: one main build, one pictures run, and one mail to the owner with what to look at.
8. After each milestone (Foundation, Messaging, Cards/Thread, Settings, Outside/Push, Voice, Computer, Other): run an independent `intent-verifier` pass (`model-router --task intent`, Helium, fresh context) against `origin/main` and its inventory rows to verify real parity (owner, 24 December).

If the same kind of finding comes back twice, add it to the traps here.

## Before an order starts

1. Its "after" orders have landed, not only passed review.
2. Read the order against main for ten minutes: do its files exist, does an open PR touch them, does Android decode the wire fields it needs?
3. Its rules fit in about thirty. When a builder's rule list shows they don't, cut the order and write the cut into the work orders.
4. A new entry point several features will use (a send, a player, a permission) is designed by the coordinator in the order itself.

A dry run of the first send order on 23 December found six mistakes in the order before any code was written. A review of these pages then found eleven more, several of them rules stated the wrong way round. For an order marked *strict*, let the
builder stop after its rule list and read the list before it goes on.

## The reviewer's steps

1. Read the order, its rows, then the Swift files, before the Kotlin.
2. Take the PR's rule list. For each rule find the Kotlin line and the test. Then look for Swift rules missing from the list: the worst bugs were there.
3. Walk each action through: double tap, lost connection before and after leaving, restart, old pairing, another device acting first, refusal.
4. Walk the traps. Read the callers and the server handler, not only the diff.
5. Report **clear** or **not clear** for one exact head. A blocker has a file and line, a concrete failing case and the smallest fix. Everything else is a note. Say what you did not check.

After a fix, a new reviewer reads the delta. Small text or test changes are read by the coordinator.

## The builder's brief

```text
Order <id> of docs/plans/2026-12-23-android-parity/work-orders.md, in eric-edouard/life.
Read finish.md beside it first and follow its steps, then the order. Own worktree, branch t3/android-<piece>.
Main today: <sha>. Landed since the order was written that touches it: <PRs>.
Known and not in the order: <facts only>.
Start no agents. Merge nothing. No Gradle, emulator or suite on this Mac.
Finish with the report form in finish.md.
```
