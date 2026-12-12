# Reference for researching large parallel projects in Life

> If another builder had been available yesterday, which verified outcome could have shipped earlier, by how much, and what would have blocked it next?

13 December 2026 · Research plan · [Findings](parallel-findings.md) and [replay](parallel-evidence.md) published, no live pilot

Find what determines elapsed time from approval of a large project to verification of its last required outcome. Decide how to split work, how many agents to run at each stage and how to integrate their changes. Allow different answers for unrelated fixes and tightly coupled rebuilds.

The [earlier synthesis](synthesis.md) found shorter PR lifetimes alongside similar merge rates. Those cohorts changed several things at once. Treat two builders, one open PR and independent Gemini reviews as a candidate. Keep builder count, open PR count, review capacity and publication order separate throughout.

## Study status, 13 December

The [four cases](parallel-evidence.md) support a bounded replay of preparation and admission. Open boxes below mark incomplete evidence. Rotated logs, missing assignment and cost records and different workloads prevent a full serial control, a price for speculative grouping or an optimal agent count. The [decision](parallel-findings.md) gives the smallest observation that could change the recommendation.

## 1. Establish where parallel work actually stalled

Start with one reconstructed wave. Use it to check evidence quality and estimate research cost before expanding.

| Historical case                                                                                                          | Question to answer                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Debt burndown](../../../plan/2026-12-12-debt-burndown.md) and [#3106](https://github.com/eric-edouard/life/issues/3106) | Across the first five overlapping PRs and the next seven, when was independent work ready but unable to advance? End observation at the owner pause. |
| [Architecture rebuild](../../plans/2026-12-10-a-everywhere-rebuild/plan.md)                                              | Which wave boundaries protected shared contracts? Which made independent work wait? Verify actual batches against Git and reviews.                   |
| [Matters postmortem](../../plans/2026-12-09-matters-full-migration/why-it-stopped-short.md)                              | Would a faster schedule still have detected the unfinished live write path? Score incomplete objectives as incomplete even if the epic closed.       |
| [Messaging wave](../../plans/2026-12-08-chats-tab/wave2-merged.md)                                                       | Reserve a separate cross-platform case to challenge the conclusions. Check for overlap with the rebuild before treating it as independent.           |

- [ ] Freeze the original outcomes, acceptance tests, scope amendments, approvals and rules in force. Distinguish planned, assigned, active, blocked, reviewed, merged and verified work. Keep interrupted projects separate from completed ones.
- [ ] Join Git history, PR and issue events, private T3 timestamps, reviewer handoffs, local heavy-job and step logs by batch, revision and time. Include work before PR creation, direct pushes and competing projects. Keep raw logs private. Mark missing intervals and uncertain joins.
- [ ] Draw the actual dependencies between batches. Separate prerequisites from scheduling choices. Check overlapping files, renames, generated outputs, fixtures, prompt receipts and shared contracts against actual conflicts and repeat work. File overlap alone proves no conflict.
- [ ] Reconstruct simultaneous builders, reviewers, ready changes, queued jobs and running checks over time. Trace backwards from each verified milestone to find what delayed it. Count overlapping time once. Report total agent and machine work separately.
- [ ] For each delay, ask whether removing it would have advanced the milestone. Separate necessary defect repair and approval waits from coordination, context recovery, provider limits, stale bases, repeated checks, runner failures and machine contention. Check idle CPU and memory pressure alongside simulator load.

**First deliverable.** A timeline per case and ranked constraints with observed minutes, plausible recoverable ranges, confidence, contrary evidence and missing data. Include one smooth batch and one costly retry. If the evidence cannot distinguish a shortage of ready work from a shortage of capacity, specify the smallest additional observation needed. Stop before selecting a workflow.

## 2. Match outside practices to measured problems

For each material constraint, start from the [industry sources](industry.md) and [open-source inventory](open-source.md). Check original engineering reports, code and failure accounts. Record workload, mechanism, before and after, assumptions, operational cost and what fails when transplanted to Life.

| Investigate                                                   | Question for Life                                                                                                                         |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Shopify and GitHub                                            | When do merge queues, speculative checks, grouping and splitting failed groups earn back their cost?                                      |
| Google, Meta and Uber                                         | How do dependency analysis, ownership, caching and test selection handle changes shared across batches?                                   |
| Chromium and Microsoft                                        | How much work survives a hung worker or flaky test? What evidence survives a retry?                                                       |
| AI-assisted engineering teams and public multi-agent projects | How do coordinators allocate work, preserve intent across handoffs and bound review load? Look for comparable traces and failed attempts. |

Include a technique only where its mechanism addresses an observed delay. Price its ongoing maintenance on one Mac. Preserve local verification, independent reviews, approval boundaries and the existing publication rules. No PR Actions or new off-device source or data transfers.

## 3. Seek independent counterarguments

Give up to three independent researchers the same anonymized evidence and constraints before showing the earlier recommendation. One argues for simpler batching and fewer handoffs, one for more parallelism and better scheduling, one tries to break both on safety and completeness. Each must name a disconfirming observation, estimate cost and explain which delay remains. Compare disagreements against traces. Record unresolved dissent. Choose models and budget before launching this phase.

## 4. Replay the alternatives

- [x] Reproduce the observed sequence first. Explain discrepancies before trusting predictions. Use only information available when each scheduling decision was made.
- [ ] Vary one factor at a time. Compare serial work, two builders with bounded PRs, dependency-based waves and adaptive admission. Then vary batch boundaries, review timing, integration branches, queue order and speculative groups where justified. Include the current workflow unchanged.
- [ ] Hold outcomes, required proof, hardware and available quota fixed. Replay real conflicts, drift, review findings and hangs. Vary unknown durations and failure rates. Never credit a combined pass to untested intermediate trees. Use [graph](graphify.md) and [journey](mobile.md) evidence for discovery only.
- [ ] Compare elapsed time to identical verified milestones, net closures per hour, rework, machine minutes, review load, tokens, spend, regressions and missed objectives. Show where adding a builder stops helping. Report ranges and raw extremes for small samples. Test the ranking on the reserved case.

## 5. Return a decision for the owner

Deliver the ranked diagnosis, evidence gaps, alternatives rejected, strongest counterargument and preferred operating model by project type. Distinguish observations, simulations and assumptions. Reject any option that loses required proof. If rankings reverse under plausible assumptions, propose a measurement to resolve the uncertainty. Otherwise describe the smallest reversible pilot, its success criteria, cost and stop conditions.

Research ends with that decision. No live pilot, campaign restart, gate changes or implementation are authorized by this document.
