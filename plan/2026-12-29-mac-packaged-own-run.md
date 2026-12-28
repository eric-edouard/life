# A packaged Mac check that got no Mac is asked for again at once

Status: [REVIEWING], revision 4. Approved by the owner on 28 Dec 2026 as an outcome; this plan is how.

## Why

GitHub drops a Mac job after about 15 minutes with "not acquired by Runner of type hosted… capacity constraints", and can
rerun it only once its whole run has ended. Of the 9 full promotion runs of 28 Dec that planned `Mac packaged onboarding &
Codex proof`, 5 got no Mac for it. The wait from that to the run's end was 3, 7, 11 and 36 minutes, and none in the fifth.
Nothing here adds Macs: this removes only the wait.

Revision 1 split every promotion into two runs. Review found that this changes the publication contract, repair,
verification and the switch between promoters. Dropped: the promoter already accepts outside proof for a starved Swift
job, so the packaged job gets the same.

The gate's list of expected skips lacked `Prune Mac app build caches`, so no outside proof could count at all. That is fixed
first, on its own (#6410).

## Outcome

Once the packaged job ends without ever starting, the promoter asks for it again within one tick, in a run of its own,
while the first run goes on. Nothing reaches production with that check missing, failed or proven for another commit.

## Design

1. **Ask once per attempt.** When the packaged job of the candidate's run never started, the promoter dispatches the
   existing `mac-e2e` group on the same branch, titled `Mac package for run <primary run id>`, through GitHub's dispatch
   endpoint with `return_run_details=true`, which answers with `workflow_run_id`. It is kept beside the own Mac's Swift
   receipt as `<candidate>-package.json`: `{ primary, attempt, askedAt, spare?, isAccepted }`, first written without
   `spare`, so a restart or a lost answer never asks twice.
2. **Settle.** `settleStarvedSwift` becomes `settleStarved`: each of the two Mac jobs that never started in any attempt can
   be settled by its own proof, Swift by the own Mac's receipt, the packaged job by an accepted
   record. Both may be
   settled together. Every other condition stays. A packaged job that ever had a runner or a step in the primary run
   is never settled.
3. **Accept, then verify.** Only the promoter sets `isAccepted`, under its lock, when the recorded run completed within
   75 minutes of `askedAt` (GitHub's own completion time) and is this repository's `portable.yml`, dispatched, on the
   candidate's branch and commit, titled for this primary run, with its packaged job succeeded. `promotion-run.ts
   verify` requires an accepted record, rereads that exact run from GitHub with the same checks, then reads the record
   again and refuses if it changed or went. A run someone started by hand is never looked for. The publisher and the
   pre-push hook keep their one run id.
4. **Fall back.** When the primary run has ended with only starved Mac jobs, the promoter waits for the spare, at most
   75 minutes after asking. If the spare fails, starves or is late, the promoter deletes the record, then cancels the
   spare, then reruns the primary run as today. A deleted record can never count later. A real failure in that rerun
   reaches repair with its logs, as now. The spare itself is never rerun; a primary attempt
   that starves again asks for a new one, so `MAX_RERUNS` bounds both.
5. **Stop.** Giving up on or replacing the candidate deletes the record and cancels the spare the same way, since it would
   hold the one promotion slot for packaged checks.
6. **Finding the primary run.** `findRun` skips runs titled as spares.

`all`, the workflows and every other reader of a promotion run stay as they are, so the promoter in production and a batch
in flight need no switch.

## Milestones

- [ ] M1 · Independent plan review clear.
- [ ] M2 · Tests: asked once, across a restart and a lost dispatch answer; settled alone and together with Swift, from a
  real full job list with its skipped jobs; an unexpected skip refused; refused for a failed, skipped, running,
  unrecorded, unaccepted, wrong-commit or wrong-primary spare, and when the primary job ever started; a late spare refused, also across a
  restart and after the fallback; a record deleted during `verify` refused; the dispatch request asks for run details
  and a 204 answer counts as lost; record deleted and spare cancelled before the primary rerun and with its candidate; `verify` gives the same
  answers after the branch is deleted; the rehearsal models `mac-e2e` as its own run.
- [ ] M3 · Independent strict PR review clear, landed, `docs/workflow.md` and `docs/releasing.md` updated.
- [ ] M4 · Seen live on one starved promotion. Then the line leaves "Approved, not built yet".
