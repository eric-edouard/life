# A packaged Mac check that got no Mac is asked for again at once

Status: [REVIEWING], revision 2. Approved by the owner on 28 Dec 2026 as an outcome; this plan is how.

## Why

GitHub drops a Mac job after about 15 minutes with "not acquired by Runner of type hosted… capacity constraints", and can
rerun it only once its whole run has ended. Of the 9 full promotion runs of 28 Dec that planned `Mac packaged onboarding &
Codex proof`, 5 got no Mac for it. The wait from that to the run's end was 3, 7, 11 and 36 minutes, and none in the fifth.
Nothing here adds Macs: this removes only the wait.

Revision 1 split every promotion into two runs. Review found that this changes the publication contract, repair,
verification and the switch between promoters. Dropped: the promoter already accepts outside proof for a starved Swift
job, so the packaged job gets the same.

## Outcome

Once the packaged job ends without ever starting, the promoter asks for it again within one tick, in a run of its own,
while the first run goes on. Nothing reaches production with that check missing, failed or proven for another commit.

## Design

1. **Ask.** When the packaged job of the candidate's run never started, the promoter dispatches the existing `mac-e2e`
   group on the same branch, titled `Mac package for run <primary run id>`. The title binds it to that run. State keeps
   `spare: { forRun, askedAt }`, written before the dispatch, so a restart never asks twice.
2. **Read.** The spare is the one run with that exact title, workflow, event, branch and commit. More than one, or an
   unreadable answer, counts as no answer.
3. **Settle.** `settleStarvedSwift` becomes `settleStarved`: each of the two Mac jobs that never started in any attempt can
   be settled by its own proof, Swift by the own Mac's receipt, the packaged job by a spare whose packaged job
   succeeded. Every other condition stays, and both may be settled together. A packaged job that ever had a runner
   or a step in the primary run is never settled.
4. **Verify.** `promotion-run.ts verify` reads the spare from GitHub itself by that title. The publisher, the pre-push hook
   and the evidence keep their one run id.
5. **Follow.** If the spare never started either, it has ended, so it is rerun at once, up to `MAX_RERUNS` by its own
   attempt number. When the primary run ends with only starved Mac jobs, the promoter waits for the spare, at most
   75 minutes from `askedAt`. A failed, cancelled or late spare settles nothing: today's rerun on the primary run
   answers, and a real failure there reaches repair with its logs as now.
6. **Stop.** Where the promoter gives up on or replaces the primary run, it also cancels a live spare, which would hold the
   one promotion slot for packaged checks.

`all`, the workflows and every other reader of a promotion run stay as they are, so the promoter in production and a batch
in flight need no switch.

## Milestones

- [ ] M1 · Independent plan review clear.
- [ ] M2 · Tests: asked once, across a restart; settled alone and together with Swift; refused for a failed, skipped,
  running, wrong-commit, wrong-title or doubled spare, and when the primary job ever started; starved spare rerun to
  its limit; late spare falls back; a live spare cancelled with its candidate; `verify` alone accepts and refuses the
  same cases; the promotion rehearsal passes with a spare.
- [ ] M3 · Independent strict PR review clear, landed, `docs/workflow.md` and `docs/releasing.md` updated.
- [ ] M4 · Seen live on one starved promotion. Then the line leaves "Approved, not built yet".
