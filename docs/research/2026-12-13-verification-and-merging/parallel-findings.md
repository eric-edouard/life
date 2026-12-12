# Explanation of what slowed parallel Life projects

> Of the first five debt PRs, six pairs touched the same files. Every shared path was in the health map and lint counts. In the architecture rebuild, two PRs shared 48 application or package paths. Replaying those two situations calls for different decisions.

13 December 2026 · [Research question](parallel-projects.md) · [Timelines, replay and limitations](parallel-evidence.md)

## Decision

Choose the next batch by what it can finish independently. Keep one change in final verification and publication. Allow independent work through review while that happens. Begin with one additional prepared change as a low-cost experiment. The record does not establish an optimal builder count or justify a permanent one-PR limit.

The distinguishing question is **what would another builder finish before the current constraint clears?** A reviewable fix with its own tests is useful. A third branch waiting to rewrite the same contract mostly creates another integration job.

| Situation | Where parallel work helps | What should wait |
| --- | --- | --- |
| Independent fixes, shared counters or documentation | Prepare separate fixes and reviews. Assign reconciliation to the person landing each change. | Recompute shared counts on the current base. Never take one side wholesale. |
| Shared API, writer, schema, prompt input or large move | One owner establishes the contract. Others can prepare failing cases and evidence against the agreed interface. | Hold dependent edits until the interface is stable. Recheck the integrated behavior after rebasing. |
| Reviewed work piling up | Switch available effort to reproductions, resolving review findings and preparing the next eligible landing. | Pause new branches when neither review nor publication can take another change. |
| Independent outcome blocked on approval or external proof | Yield to another eligible outcome. Document what remains and who owns it. | Never count the blocked outcome as delivered. |

This revises the [earlier proposal](synthesis.md). A PR is a poor measure of active work. Count assignments under construction, changes ready for review, reviewed changes awaiting publication and outcomes awaiting proof separately. Choose one PR per independently reversible outcome or coherent set sharing the same proof. Neither one PR per issue nor one PR per builder is a useful target.

## Constraints ranked by decision value

1. **Unfinished objectives and coupled changes.** Highest consequence, high confidence. Matters closed with a live adapter. The rebuild had five resolved conflicts and a combined-file failure after independent work passed. No scheduling gain compensates for a missed objective. Check the original acceptance list independently against the final tree.
2. **Repeated checks and late repairs.** High measured exposure, uncertain savings. In six debt handoffs, the incoming checkout ran logged jobs for 1,833 of 3,428 seconds between PRs. Review exposed real defects and preflight exposed stale counts. Separate those from exact repeats before investing in caching. The [runner mitigation](https://github.com/eric-edouard/life/issues/1650#issuecomment-7657498939) landed after the sample. Rebaseline before pricing any runner improvement.
3. **Choosing which reviewed change gets the Mac.** High confidence in delay, moderate in cause. #3108 waited 29m44s from review completion to landing start, yet the scheduler charged it zero wait. Only 87s of the later 7,026s window was recorded campaign landing wait. Observe readiness before admission and coordinate direct pushes through confirmation.
4. **Review handoffs and context recovery.** Measurable local costs, incomplete aggregate. Two formatting corrections consumed about 193s of agent time. One happened after a successful landing check. Prepare the required format once and distinguish completion notifications from acceptance. Preserve independent challenge. The backup review caught 4,784 rolled-back changes.
5. **Speculative merging and larger pools.** Weakest evidence for investment. The same Mac runs owner services. Neither seven open-to-merge times nor machine load identifies spare capacity. A third builder, more test workers and a second speculative tree consume different resources. Measure each separately.

These ranks reflect consequence and strength of evidence. The intervals overlap and cannot be summed as savings.

## Which outside techniques transfer?

| Source | Mechanism and limit | Decision for Life |
| --- | --- | --- |
| [Shopify](https://shopify.engineering/successfully-merging-work-1000-developers) | Eight changes per batch and three batches ahead balanced risk against spare CI capacity. | Borrow bounded admission. Larger groups increase the cost of isolating failure. No evidence for three speculative builds on one Mac. |
| [GitHub](https://github.blog/engineering/engineering-principles/how-github-uses-merge-queue-to-ship-hundreds-of-changes-every-day/) | Removing blocked entries and grouping eligible changes accompanied 33% lower mean wait to ship. | Keep a ready order across participating writers. A local agreement costs coordination and cannot stop remote drift. Do not transfer the percentage. |
| [Uber](https://www.uber.com/nl/en/blog/bypassing-large-diffs-in-submitqueue/) | A smaller change can bypass a conflicting predecessor after verifying the relevant combinations. | Before checking, choose an independent ready change if the first is blocked. After checking starts, avoid invalidating it. Multiple speculative paths are expensive here. |
| [Google](https://research.google/pubs/what-breaks-google/) and [Meta](https://engineering.fb.com/2018/11/21/developer-tools/predictive-test-selection/) | Google batches broader checks after submission. Meta trained selection on historical outcomes, reporting over 99.9% regression detection with a third of dependent tests. | Use impact to order feedback. Keep required checks before publication. Life lacks comparable training evidence and [missed cross-language edges](graphify.md). |
| [Chromium](https://www.chromium.org/developers/testing/fixing-flaky-tests/fixing_flaky_unittests/) and [Microsoft](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-test-vstest) | Changing test groups reveals order effects. Hang diagnostics distinguish a stuck worker from ordinary failure. | Preserve ordered replay and minimal local diagnostics. Protect private data and count retry costs. Check [what already shipped](https://github.com/eric-edouard/life/commit/22a6ab515066fb38341a2cc87e197eef3480943c) first. |
| [Anthropic](https://www.anthropic.com/research/building-c-compiler) and [Cursor](https://cursor.com/blog/scaling-agents) | A shared kernel failure drew agents to the same bug. A reference compiler isolated work. Cursor reported lock contention and unnecessary integration overhead. | Give each builder an independent failure to resolve. Use a coordinator for ownership and original scope. Avoid an extra reviewer just for status reconciliation. These are experience reports without a matched Life comparison. |

Keep the [existing tools](open-source.md) and [journey evidence](mobile.md). The [new map pilot](../../../openspec/maintenance.md) already offers advisory impact checks. No new service, branch protection, hosted CI, graph dependency or change to approval rules is justified by this study.

## What could change the decision?

Three independent Astra reviewers received the same short cohort summary without the earlier recommendation. One favored fewer handoffs, one preferred overlapping reviews, and the safety reviewer challenged both with a new caller added during a rename. Their shared model and summary limit independence. They supplied arguments, not three independent datasets.

The strongest objection is that two simultaneous reviews could uncover problems earlier than one local batch waiting for a PR slot. Conversely, a coherent combined change can eliminate a review and landing but enlarge rollback scope. The replay changes sign under modest overhead. It cannot choose a universal policy.

If the owner restarts the campaign, first observe one pair without changing the workflow. Record when the next batch is actually ready, why it cannot advance, which base it needs, and minutes spent redoing work. If independent ready work waits, compare early review against local preparation on matched pairs. If shared contracts dominate, test contract-first sequencing instead. Keep the same approval, independent review, privacy, regression and exact-tree requirements. Include plan-review time in both comparisons.

Use approval through verified outcomes, agent and machine minutes, spend, new debt and reopenings. Stop on lost coverage, an unverified intermediate tree, a missed retirement, service degradation or rework that consumes the gain. Return to the previous ordering. A pair tests feasibility only. No campaign, pilot or enforcement change was started.
