# Start the own Mac's Swift check early when GitHub queues it

Date: 2026-12-29

## Problem

On 29 Dec 2026, 5 of 5 promotions whose `iOS & macOS Swift checks (macOS)` job got no GitHub Mac sat idle for **17.7 to 23.8 minutes** waiting for GitHub to cancel the unstarted job before the promoter asked the owner's Mac mini to run it (`604f7e10c1a5` 17.7m, `268f650536d3` 22.6m, `20f4e0bcb1a1` 23.8m, `b4b6b078a38b` 18.0m, `7319b5512be7` 18.4m). Once started, the mini finishes Swift in 6–31 minutes (6 minutes warm). Because the mini cannot start until GitHub gives up, every starved promotion pays the full GitHub starvation wait plus the full mini build time sequentially.

## Change

Small, strict-path change in two files plus tests:

1. **`scripts/doors/promotion-run.ts`**:
   - Add and export `isSwiftQueuedFor(jobs, now, graceMs)`: true iff:
     - `Static checks (Linux)` is `completed` with `conclusion === "success"` and a finite `Date.parse(completed_at)`.
     - `iOS & macOS Swift checks (macOS)` is `queued` with no runner (`(j[RUNNER_NAME] ?? "") === ""`) and no steps (`(j.steps?.length ?? 0) === 0`).
     - `now - Date.parse(staticJob.completed_at) >= graceMs`.
2. **`scripts/doors/promotion.ts`**:
   - Define `SWIFT_QUEUE_GRACE_MS = 2 * MINUTE`.
   - In `askOwnMacForSwift`, allow asking the own Mac when `isSwiftStarved(jobs)` **or** `isSwiftQueuedFor(jobs, io.now(), SWIFT_QUEUE_GRACE_MS)` (still gated by `io.hasSwiftMac`, no existing receipt, and at most once per candidate via `state.swift?.candidate === candidate`).
   - Log a clear line distinguishing early queue start from post-cancellation start.

## Trust boundary and invariants

- **Unchanged:** `settleStarved`, `settledByOutsideProof`, `verifyRunOf`, and `promotion-swift.ts` are untouched.
- A mini receipt still counts **only** when GitHub's Swift job never started (`isNeverStarted`) across all attempts of the run, for the exact candidate SHA, with every step of `hostedGroups.apple` proven.
- If GitHub assigns a Mac after the 2-minute grace window, GitHub's own result wins (pass or fail) and the mini receipt is ignored.
- Static failure never wastes mini work because `Static checks (Linux)` must pass first.
- `SWIFT_WAIT_MS` (60 min) still comfortably covers both the early start and any remaining run duration.

## Verification

Unit tests in `scripts/doors/promotion-swift.test.ts`:
1. Starts own Mac early when Static passed `>= 2 min` ago and Swift is `queued` with no runner/steps while run is `in_progress`.
2. Does not start early before 2 min, before Static passes, or when Swift is `in_progress` / has a runner / has steps.
3. Early passing receipt settles a later-cancelled Swift job immediately with zero reruns.
4. Early passing receipt is ignored if GitHub later runs Swift and fails it.
