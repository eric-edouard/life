# Main's Linux tests run all day, and red ones are repaired [IN PROGRESS]

Created: 2026-12-28
Branch: t3/main-tests-watch
Work-Outcome: a merge that breaks main's server, voice or static checks is found within about 15 minutes and repaired, even while the promoter is busy with a frozen batch, and no merge ever waits for it.

## Why

- The owner approved this on 28 Dec: "Keep `main` continuously repaired in the background (zero PR wait): run Linux server tests + Swift lint on `main` pushes (concurrency-cancelling older runs) and auto-repair". `plan/2026-12-28-one-hour-releases.md` M05 shipped a 10-minute promotion cadence instead, which does nothing while a batch is being repaired.
- 28 Dec: three batches in a row failed server tests, each on breakage that had landed while the one before was frozen.
- He refused a gate on each merge: 7 minutes is too slow at about 270 merges a day.

## Design

One function, `main_tests`, in `tools/release-main.sh`, beside `crash_watch` and on its pattern (every computer tick, held or busy, each call bounded, never able to fail the lane). That script runs main's own code, so this works as soon as it lands instead of after a promotion.

1. **Run.** Read the newest `workflow_dispatch` runs of `portable.yml` on `main` titled exactly `Life CI`. If none is queued or running and the newest tested commit is not `origin/main`, dispatch `gh workflow run portable.yml --ref main -f group=linux`. So there is one run at a time and it always takes the newest commit. Nothing is cancelled: at one merge every 5 minutes and 7 minutes a run, cancelling would mean never finishing.
2. **Repair.** When the newest finished run failed, start ONE repair coordinator through `LIFE_RELEASE_AGENT` (role `coordinate`) and record the time in `main-tests.repair-at`. While main stays red, start another only after 2 hours. A green run removes the mark, so the next breakage starts at once. A cancelled run is not a failure.
3. **The brief** gives the run and the failed job names, and tells the coordinator to: reuse fixes already on main or in open PRs, including the promotion batch's own repair (`life-promotion.json`); land through `tools/merge-pr.sh` with main's usual review rules; never weaken a test; finish when a newer run on main passes, fixing what newly breaks meanwhile.

Swift lint, the other half of the approval, already runs in `Static checks (Linux)` on every PR (#6255).

## Not doing

- No new workflow, no change to the merge door, the promoter or what a promotion must prove. A green run here is never promotion evidence.
- No mail: repairs are routine. The state shows in `release-main.sh status`.

## Risks

- **Two agents on one failure** (this and the batch's coordinator). The brief points each at the other's PRs; both land through main, so a duplicate shows up as an open PR.
- **Model spend:** at most one coordinator per 2 hours while red.
- **Hosted capacity:** Linux only, one run at a time. No Mac or Windows runner.
- **A lost dispatch:** the next tick (2 minutes) sees no run for the head and tries again.

## Proof

- Fixture tests on the real script (`scripts/release/release-*.test.ts` pattern, stub `gh` and launcher): dispatches when the head is untested; not while one runs; not when the head is already tested; a failure starts one coordinator; a second failure within 2 hours starts none; green clears the mark; cancelled starts none; `gh` failing or hanging leaves the lane working.
- Live on the mini: a dispatched run on main's tip, and a repair coordinator started on a real red run.

## Milestones

- [ ] M1 · Independent plan review clear
- [ ] M2 · `main_tests`, its tests, docs (`docs/workflow.md`, `docs/releasing.md`), independent PR review, landed
- [ ] M3 · Seen live: run, failure, repair, green
