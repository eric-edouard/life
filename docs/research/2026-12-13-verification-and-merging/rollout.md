# Reference for the five proposed delivery batches

On 13 December 2026 the first decision is whether existing software can cover each job. Compare adoption, adaptation and custom code before choosing a stack. Keep the runner investigation under [#1650](https://github.com/eric-edouard/life/issues/1650) separate from the open-source research. These are proposed milestones, not implementation approvals or a PR count.

## Delivery order

| Batch | Priority and scope                                                                                                    | Evidence required to advance                                                                                                                                                                                        | Rollback                                                                               |
| ----- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1     | P0. Diagnose runner hangs, add capture and ordered replay, then isolate recoverable groups. Start timing immediately. | Reproduce a hang or document the remaining uncertainty. Inject a stalled child, busy child, crash, missing report and genuine assertion failure. Show correct containment, complete coverage and measured overhead. | Restore the original executor and watchdog. Retain diagnostic evidence.                |
| 2     | P0. Automate shrinking baseline corrections and validate structured review evidence.                                  | Demonstrate a clean reduction, rejected increase, rejected unrelated change, idempotence, a valid rebase, a forged verdict and an unresolved fix. Compare with the current merge decision.                          | Return to explicit shrinking and the existing review command.                          |
| 3     | P0. Queue one publication at a time across worktrees.                                                                 | Race two candidates and a direct writer. Simulate a changed base, conflicting head, interrupted publisher, lost response and duplicate submission. Verify no stale merge or double publication.                     | Stop admission, reconcile in-flight state and resume the current manual merge command. |
| 4     | P1. Compute per-step results in shadow mode, refine dependency discovery and run prompt equivalence experiments.      | Replay changed fixtures, renames, deleted files, changed tools, Swift reads, generated assets, altered prompt behavior and dirty trees. Compare every proposed skip with full execution.                            | Discard the new cache namespace. The current gate remains authoritative.               |
| 5     | P1. Enable proven reuse selectively. Pilot grouped landings only if queue depth warrants it.                          | No false passes in the agreed observation sample. Show actual time saved. Verify atomic tree publication, individual provenance, failure isolation and an interaction-only failure before enabling groups.          | Disable grouping and reuse independently. Resume one verified candidate at a time.     |

Prepare the first three in parallel where file ownership permits. Serialize heavy experiments. Batch 4 can measure during earlier work. Batch 5 depends on 1, 3 and 4 plus trustworthy review evidence. A recurring build-health report is P2, while raw measurements are needed from day one.

## Scorecard

Start with [step outcomes](../../../scripts/gates/check-outcome.ts), local check timings and the heavy-job history. Join them with candidate, base, head, tested tree, scope, queue wait, attempt, retry reason and actual publication. Keep raw logs private. Record unknown causes explicitly. Separate branch checks from landings, cold builds from warm ones, and Swift changes from server-only work.

| Measure                         | Proposed target or decision rule                                                                                                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Median scoped check and landing | Under 30s and 120s respectively. Report p95 as well.                                                                                                                              |
| Repeat check after a small fix  | Under 30s with equivalent coverage                                                                                                                                                |
| Stalls and evidence             | Aim for zero hangs. Every stall should leave a diagnostic record. Count stalls per 100 runs and time to recover.                                                                  |
| Work lost on interruption       | Less than 5% of already completed verification time repeated after a stall                                                                                                        |
| Stale attempts                  | Less than 5% of landing attempts invalidated by base movement                                                                                                                     |
| Redundant compute               | Less than 10% of verification time spent repeating identical reusable inputs                                                                                                      |
| Incorrect reuse                 | Zero tolerated. One false pass disables that rule. Report sample size and untested conditions.                                                                                    |
| Manual interventions            | Zero routine queue negotiations, baseline decrease repairs or verdict formatting repairs                                                                                          |
| Agent coordination              | Under 5% of active agent time on verification logistics. Track coordination turns and tokens where available.                                                                     |
| Throughput                      | Explore the earlier 2–3× aspiration against actual comparable changes per machine-hour. Also report elapsed review-to-merge time, net issue closures, regressions and reversions. |

Use the first 20 representative landings as a provisional baseline where history permits. Report missing timing data. Compare equivalent workloads after each batch and investigate the slowest examples. Twenty observations cannot establish safety for rare failures. Do not enable caching solely because a time target was met.

## Decision after each batch

Keep the simplest option that preserves correctness and reduces total work. If startup overhead dominates small groups, increase group duration. If few candidates wait together, defer grouped publication. If dependency equivalence is expensive to maintain, keep the broader check. If a change shifts cost into additional retries or manual steps, count it against the gain.
