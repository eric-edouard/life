# Explanation of the proposed workflow for large parallel Life projects

```text
Batch A    plan → independent review → build → push → code review → fix → land → verify
Batch B           plan → independent review → build → focused proof    → push → review …
Batch C           prepare examples for a shared contract → wait for that interface
```

13 December 2026 · Research decision after independent Astra and Gemini proposals and cross-examination. No workflow change, campaign restart or pilot has been authorized.

**Start the next independent outcome early. Give one change exclusive attention from final rebase through confirmed publication.** Keep expensive checks serial across the campaign. Review already-pushed work while the Mac is busy. If B can push before A starts landing without delaying A, its review can overlap A’s landing too.

## Why this is the first bet

In the [seven later debt PRs](parallel-evidence.md), the time from the first landing request through merge totaled 1,707 seconds out of 7,026. Here is the breakdown from the scheduler and GitHub clocks.

| Interval                        | Seconds | What can change it                          |
| ------------------------------- | ------: | ------------------------------------------- |
| Successful final attempts       |     900 | Faster checks on the same required coverage |
| Unsuccessful attempts           |     316 | Earlier diagnosis, fewer retries and stalls |
| Between attempts                |     253 | Faster return to the builder and repair     |
| Waiting for a landing slot      |      87 | Scheduling the Mac                          |
| Successful push ending to merge |     151 | Coordinating publication                    |

The last row comes from subtracting each final successful wrapper’s end time from the PR merge time, in order 21, 13, 14, 22, 17, 34 and 30 seconds. The first two rows count the full wrapper, including transport. All rows are disjoint. Merely removing the last two would save at most 3.4% on that trace. A publisher could also prevent stale runs, but that is a separate benefit to measure.

The other 5,319 seconds contain 3,428 between PRs and 1,891 before the first landing requests while PRs were open. Much of that was useful work. The opportunity is to find which of those minutes blocked a verified outcome and could safely overlap another task. The [runner changes](https://github.com/eric-edouard/life/commit/22a6ab515066fb38341a2cc87e197eef3480943c) came later. Fifteen successful stress runs do not establish new campaign throughput.

## Operating sequence for a future pilot

1. **Choose outcomes.** The coordinator records the original acceptance examples, retirement searches, approvals, proof still needed and rollback unit. Group issues when the same proof and rollback cover them. Separate unrelated safety risks. Record which batch supplies each contract and who can change it. Include fixtures, generated files, prompt receipts and runtime reads. Use the [impact report](../../../openspec/maintenance.md) to find consumers. A missing link never removes a check.
2. **Assign by dependency.** Start with two builders on disjoint outcomes as an experiment. One owner changes a shared interface together with a working caller and fixtures. Consumers prepare examples in parallel and wait for the interface before depending on it. Preserve the parent outcome across splits. A merged adapter alone cannot satisfy a retirement.
3. **Review before building.** Each builder owns its plan, changes and subsequent fixes. A fresh independent reviewer challenges acceptance, dependencies, irreversible actions and test coverage. Resolve findings before implementation. Use the owner’s eligible reviewer choice at dispatch. Hold for a missing approval or unavailable required reviewer. Record the wait separately.
4. **Verify and review the actual change.** Run focused tests during edits. Format first, inspect attributable lint decreases, use the existing [shrinker](../../../scripts/gates/shrink-baselines.ts) when indicated and inspect its diff. Keep the required pre-commit check and push hook. Request fresh independent code review against the pushed head, original outcomes and adverse examples. Return findings to the same builder. Keep mandatory judgment entries in the PR’s health map. Preserve the reviewed head and listed fixes or obtain renewed review as required.
5. **Establish readiness.** Run `tools/merge-pr.sh <pr> --check-only --ignore-base` after the verdict and fixes, before taking the slot. This catches malformed evidence and other early blockers. It skips final base and pass checks. A batch is eligible only with prerequisites, approvals, required branch proof, resolved findings and a valid precheck. Record eligibility even if the Mac is occupied. A review pass alone is insufficient.
6. **Select and publish.** Choose the oldest eligible batch unless an explicit priority applies. Let blocked work yield with its reason and original place recorded. Once unblocked, reconsider it at the next opening. Coordinate participating direct-main writers before the final fetch. Only the front builder rebases. Reconcile counts on the new base and preserve every required map entry. Check whether any edits changed the verdict’s validity. Use the [landing push and merge procedure](../../../docs/builders.md#review-and-merge), then verify the remote merge commit’s tree against the tested tree before releasing the turn.
7. **Close the outcome.** Check actual GitHub status, regressions and remaining proof. An independent closer traces each original promise on the integrated revision through the [epic procedure](../../../tools/close-epic.sh). Keep incomplete items open. Record the remaining requirement, including device proof or data approval, even if every PR merged.

### How to keep work moving

Keep one ready successor initially. When one is ready and another is landing, stop opening speculative branches. Use spare effort to finish missing proof. A blocked batch leaves the ready count. Refill from independent work immediately if capacity exists. Record blocked work against its owner so it cannot accumulate invisibly. If both builders are blocked externally and another outcome can finish independently, compare reassignment with the cost of adding a builder. A growing review backlog calls for reviewer capacity or fewer starts.

[Life’s builder rules](../../../docs/builders.md#review-and-merge) prohibit pushing or rebasing followers during a landing. A branch push can trigger real work through [pre-push](../../../.githooks/pre-push). Continue planning, focused analysis and independent review on available heads. Never hold the Mac while waiting for a model. If a landing fails, release the slot and reassess eligibility. A current-base recheck is required after drift.

The [merge command](../../../scripts/doors/merge-pr.ts) rereads the base and [pins the head](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request). A nonparticipant can still advance main between those calls. On a lost response check the remote PR, merge commit and tested tree before any retry. On a mismatch stop publication and investigate. Do not assume an automatic revert is safe. A combined A+B result cannot certify A alone.

## First experiment and decision thresholds

Observe four to six consecutive comparable batches after the runner fix, using existing events and a private coordinator log. Include independent and contract-heavy examples. First calculate two quantities in parallel without changing any gate.

| Question                                            | Count only                                                                                                                                                                                                                                                              |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How much earlier could review or publication start? | Time after prerequisites were satisfied while the required reviewer or Mac was available, with no earlier eligible job, hold or higher priority. Record reviewer dispatch and publisher dispatch separately.                                                            |
| How much identical testing could disappear?         | Non-live work repeated from pre-commit to push with provably equal tested bytes, comparison base, selection, commands, tools, environment and coverage. Where dirty inputs lack proof, classify as unknown. Record potential matches separately from confirmed matches. |

For each batch keep assignment, plan approval, build start, check attempts, first push, review request/start/finish, fixes, eligibility, slot request/start/finish, remote confirmation and outcome proof. Join by batch, base, head, tree and attempt. Record changed scope, cold or warm build, failure cause, machine seconds, agent minutes, tokens and spend if available. Do not export raw logs. Use the union of intervals that delay final proof. Removing one wait can expose another. Do not add the two estimates together.

Use approval to final verified outcome as the project clock. Compare repeated batches from assignment to proof, stratified by Swift involvement, risk and overlap. Use a provisional 10% of elapsed time as the threshold for investing in one recoverable cause. This is a budget choice, not a speed forecast. At the historical scale 10% means 703 seconds. The earlier [replay](parallel-evidence.md) spans both improvement and slowdown after overhead.

## Implementation order if separately approved

| Priority and cost            | Trigger and narrow change                                                                                                                                                                          | Evidence to keep it                                                                                                                                                                                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 · Coordinator time only    | Observe the two quantities. Try earlier review of already-pushed heads and immediate refill on one independent pair.                                                                               | No extra stale work. Report raw elapsed times and coordination cost. A pair establishes feasibility only.                                                                                                                 |
| 2A · Small integration       | If dispatch dominates, use existing task completion events to signal readiness, run existing prechecks and notify the single publisher. Reconcile duplicate events and restarts against live refs. | Target zero preventable verdict-format repairs and stale passes from participating writers. Investigate any eligible, uncontested dispatch delay above three minutes.                                                     |
| 2B · Higher assurance cost   | If repeats dominate, first compare predictions with normal execution on an isolated exact snapshot after formatting. Require complete inventories and final failure decisions.                     | Mutation tests must reject changed inputs, missing tests, wrong targets and interrupted runs. One false pass discards the proposed rule. Keep baselines, cases, scrub and voice evaluation live. No skips in shadow mode. |
| 2C · Change batch boundaries | If neither dominates, try a coherent combined batch or put the shared contract first.                                                                                                              | Less repeated review and integration work with the same independent outcome proof and a usable rollback.                                                                                                                  |
| 3 · Optional automation      | Only if coordination still fails, add durable local admission to existing tools, including direct writers, duplicate requests, crash recovery and priority aging.                                  | Demonstrate drift, conflict and lost-response recovery before granting publication authority. Keep one tested tree at a time.                                                                                             |

Choose one second-stage experiment at a time. Compare at least four matched pairs before expanding, showing individual outcomes and the median. Seek at least 10% lower median assignment-to-proof time with no higher cost per outcome or loss of coverage. Four pairs are directional evidence. Stop immediately for missing proof, unsafe publication, service degradation or incorrect reuse. Return to the prior ordering when rework absorbs savings. Keep the existing gates throughout.

## Where the proposals differed

Gemini challenged a fixed ready limit and prioritizing a cache before measuring dispatch. That led to refill on blocked work and the two simultaneous measurements. Astra challenged follower pushes during landing, delayed review evidence, treating all reviewed time as idle and treating shared filenames as proof of a conflict. Checking the current rules resolved those points. The [health-map change in #3107](https://github.com/eric-edouard/life/commit/a31e64ed32b9352ca43175bedcbe976cba8a0a2d) adds a review question with provenance, unlike a shrinking lint count.

The strongest alternative is a smaller number of larger, related PRs. It wins when repeated review and setup dominate and the changes genuinely share rollback. It loses when a defect holds unrelated work or acceptance becomes harder to inspect. No evidence yet selects a universal batch size. Defer speculative merge trains, new daemons, scheduler flags and cross-revision caching. The unresolved question is which delay remains largest on the repaired runner.
