# Explanation of Life’s verification and merge bottlenecks

On 12 December, [#3107](https://github.com/eric-edouard/life/pull/3107) needed five landing attempts. Two tested revisions went stale. [#3108](https://github.com/eric-edouard/life/pull/3108) landed on the first attempt. Both used the same Mac.

Recorded 13 December 2026, Bangkok time. This folder collects the investigation and proposed work. It does not authorize gate changes. The runner mitigation landed after the original sample under [#1650](https://github.com/eric-edouard/life/issues/1650). The other proposals have no implied delivery status.

| Question                                           | Read                                                                                                     |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| How should the next large project run?             | [Delivery strategy, first experiment and rollout criteria](delivery-strategy.md)                         |
| What slowed parallel projects?                     | [Findings and decision](parallel-findings.md) · [Four historical cases and replay](parallel-evidence.md) |
| How should we investigate large parallel projects? | [Research plan and historical replay](parallel-projects.md)                                              |
| What did the first investigation recommend?        | [Earlier synthesis and two-builder proposal](synthesis.md)                                               |
| Which existing tools fit?                          | [Open-source investigation](open-source.md)                                                              |
| Where did time go?                                 | [Life measurements and failure modes](life.md)                                                           |
| What have larger engineering teams tried?          | [Industry research and sources](industry.md)                                                             |
| Would Graphify help?                               | [Local code graph pilot and reproduction](graphify.md)                                                   |
| How do mobile journeys help?                       | [Existing maps and a two-change replay](mobile.md)                                                       |
| What exactly should change in this repo?           | [Runner, verification, queue and policy design](design.md)                                               |
| In what order, with what proof and rollback?       | [Five delivery batches and scorecard](rollout.md)                                                        |

Start with the [delivery strategy](delivery-strategy.md). It reconciles the competing proposals and identifies what still needs measurement. The debt campaign is paused.

Keep verification local. Life shares a Mac with the owner’s running services. Preserve the existing privacy boundary, independent reviews, migration approvals and exact-tree merge checks. No hosted CI, new external service or build-system migration is assumed.

The evidence snapshot is [4b0b145d1](https://github.com/eric-edouard/life/tree/4b0b145d1059733c73ffff93da61d556df4b823f). The [burndown plan](../../../plan/2026-12-12-debt-burndown.md) records the original sequencing decisions.
