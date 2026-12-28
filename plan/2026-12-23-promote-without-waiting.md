# "Promote" delivers each platform when that platform is ready [READY]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/fix-promotion-throughput
PRs: none yet

## Objective

The owner says "promote" once and keeps landing on main. Each platform reaches its users as soon as its own checks pass.

Done when, over three promotions he asked for:

- the iPhone build is in Pilots within 60 minutes of the Swift job getting a Mac, whatever the desktops do;
- no promotion repeats a job that already passed on the same commit;
- nobody pauses other work for it.

## What was measured (23 Dec 2026)

- Candidate 171f448f7544 passed every Linux, voice, server and Swift job by 20:59 UTC. It had no route to TestFlight: automatic
  delivery needs a minor release tag, which needs the whole run green. A manual upload of that commit took 13 minutes, 4 of
  them waiting for the release lane.
- The day's latest 600 runs: 66 of 219 Mac jobs got a Mac, after a median wait of 9.8 minutes (90th percentile 23).
  29 were dropped after 15 minutes in the queue. Many of the others were cancelled by a newer run.
- Five promotion runs from 18:16 UTC. The first three had real test failures. The last two had only unstarted Mac jobs.
- `mac-slot-promote` makes the Swift checks wait behind the packaged Mac job, so one starved job starves both.
- The Windows installer waits for a Mac to stage T3. Its cache is keyed by the pin's files, and nothing on main saves that
  key. A promotion branch cannot read another branch's cache, so a changed pin is always rebuilt during the promotion.
- After one retry, a second runner fault starts a whole new run and discards every job that passed.
- The Mac mini runs none of this. `2026-12-23-build-mac.md` (branch `t3/build-mini`) covers phone builds that follow main and agents' Swift
  tests, and waits for v0.19.0.

## Decisions

- **D1. The iPhone has its own finish line.** A saved owner request (commit, status) in `testflight.json`, separate from `attempt`, is handled by the
  existing detached delivery worker: production's scripts, a worktree pinned to the candidate, failures recorded and mailed once, uncertain uploads
  rechecked. It never blocks a real release. Changes the ruling of 21 Dec (Pilots at the approved tag). OPEN: the owner's yes, knowing that an early
  build also goes out before the private local checks and the release privacy audit.
- **D2. The iPhone groups are read on every tick, whatever the batch's phase**, so a failed desktop test never hides a green iPhone.
- **D3. An owner request is explicit.** `promote.sh now` is also the script's own internal kick, so that kick gets another name. A request
  survives rechecks and a busy lock, and joins a batch already running. A repaired candidate uploads again only if iOS inputs changed.
- **D4. An iPhone build that needs a newer computer is held.** Read `PhoneVersionFit`'s range at the candidate and the `Life-Protocol` range of the last
  published release with `git show`. No overlap or an unreadable value: no upload, one mail.
- **D5. External testers still wait for the public release.**
- **D6. Only jobs that never started are rerun** (no runner, no steps), on the same run, up to six times. The seventh escalates directly. A job that
  started and hung is not a missing runner. The `rerun` boolean becomes a count.
- **D7. The Swift checks and the packaged Mac job no longer share a slot** in a promotion.
- **D8. Main stages the Windows T3 when its inputs change**, with the same path, key and cross-OS flag. Staging inside the promotion stays as the fallback.
- **D9. The mini does not prove promotions.** `verify` and the pre-push hook accept only GitHub's own jobs, and a mini result would be evidence its
  caller wrote. Replaced for the Swift job alone on 28 Dec 2026, by the owner's yes: `docs/plans/2026-12-28-own-mac-swift-and-testflight-repair.md`.
  It helps by taking phone builds and agents' Swift tests off GitHub's Macs (`2026-12-23-build-mac.md`).

## Milestones

- [x] Independent plan review of c091d65789: reshape, six blockers, all taken · P0
- [x] Never-started jobs retry alone, and Mac jobs stop blocking each other · P1
- [ ] An owner's "promote" sends the iPhone build on its own checks · P2
- [ ] Windows T3 is staged from main · P3

One Strict PR each, in this order. P2 waits for the owner's yes on D1. Update `docs/releasing.md` and `docs/workflow.md` with each.

## Checks that would expose a wrong result

- P1: a never-started job reruns and passed jobs are kept; a job that started then timed out is not rerun this way; a failed test
  never counts as a missing runner; the seventh fault mails and starts no new run.
- P2: desktops pending, or failed before the iPhone turns green, still upload once; ticks during the archive start no second
  build; a failure before upload does not rebuild every tick; a timer batch or a red iPhone group uploads nothing; disjoint ranges upload
  nothing; a failed upload never fails the desktops or a release.
- P3: a changed input saves under main's scope and the next promotion's lookup hits; an unchanged one starts no Mac job; a miss still stages.

## Left out on purpose

Paid runners, a merge queue, any promotion proof from the mini, TestFlight for every batch, and splitting Mac from Windows publication.
