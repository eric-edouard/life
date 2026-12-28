# The packaged Mac check runs on its own

Status: [REVIEWING]. Approved by the owner on 28 Dec 2026 as an outcome; this plan is how.

## Why

GitHub can rerun a job only once its whole run has ended. On 1.6.0 GitHub gave `Mac packaged onboarding & Codex proof` no
Mac, and the retry waited about 50 minutes for the rest of the run.

## Outcome

A packaged Mac check that never got a Mac is asked for again within one promoter tick of its own end, while the other
checks go on. Nothing reaches production with that check missing, skipped, failed or proven for another commit.

## Design

1. **Workflow** (`portable.yml`, `scripts/gates/hosted-plan.ts`). One new dispatch group, `all-but-mac-packaged`: all that
   `all` plans, without the packaged Mac job. `all` is unchanged, because the promoter in production dispatches it until
   this lands there. The packaged check's own run is the existing `mac-e2e` group. Runs are keyed by ref and group, so the
   two never cancel each other.
2. **Dispatch** (`promotion-run.ts`, `promotion.ts`). The promoter starts both runs on the same branch and commit. The
   second has its own exact title, `Promote vX.Y.Z · Mac package`. State gains `packaged: { priorRun, run, reruns }`.
   If the second dispatch fails, the candidate fails as infrastructure, as a failed first one does today.
3. **Finding each run.** Both share branch, commit and workflow, so `findRun` also matches the exact title. Neither run can
   stand in for the other.
4. **Following.** Each tick reads both. The packaged run alone: never started, rerun it at once, up to `MAX_RERUNS` of its
   own; failed for the code, the candidate fails now, as any early failure does. The candidate goes on to its local checks
   only when both runs verify.
5. **Proof before production** (`promotion-run.ts verify`, called by the publisher and the pre-push hook). It takes both run
   ids and reads both from GitHub. The packaged run must be this repository's `portable.yml`, dispatched, on this branch
   and commit, with that title, and its packaged job must have succeeded, not been skipped. A missing second id is refused.
6. **Cancelling.** Wherever the promoter cancels a doomed run, it cancels both.

## Not in it

The Swift check: when starved it already goes to the owner's own Mac. Windows and Linux jobs: they were not starved.

## Order

One PR. Production's promoter keeps using `all` until this is promoted, then dispatches the pair. No state conversion: a
candidate in flight at the switch has no `packaged` state, so it is dispatched again instead of read half-way.

## Milestones

- [ ] M1 · Independent plan review clear.
- [ ] M2 · Tests: starved packaged run rerun while the main run still goes; code failure fails early; each run refused in the
  other's place; missing, skipped, wrong commit and wrong title refused by `verify`; in-flight state dispatched again; the
  promotion rehearsal passes with two runs.
- [ ] M3 · Independent strict PR review clear, landed, `docs/workflow.md` and `docs/releasing.md` updated.
- [ ] M4 · Seen live: one promotion proven by its two runs. Then the line leaves "Approved, not built yet".
