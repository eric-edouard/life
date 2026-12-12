# Reference for the Life verification spike

| Observation on 12–13 December 2026 | What it tells us |
| --- | --- |
| [#3107](https://github.com/eric-edouard/life/pull/3107) took 38m46s from PR creation to merge. Five landing attempts totaled 250s running and 164s queued. Main moved twice. | Those measured intervals account for 6m54s. The rest includes review and coordination. It would be wrong to attribute the entire delay to compute. |
| [#3108](https://github.com/eric-edouard/life/pull/3108) landed in one 201s run with no queue wait. | Protecting a ready change from avoidable base movement is worth testing. Two examples cannot establish a typical speedup. |
| [#1650](https://github.com/eric-edouard/life/issues/1650#issuecomment-7655986106) stalled in isolated mode. The worker used 97.9% CPU with a defunct child. The 150s guard intervened after 158s. The file passed 7/7 alone in 818ms. | Single-file success does not explain the stall. Capture execution order, process state and the workload that preceded it. |
| [#3120](https://github.com/eric-edouard/life/pull/3120) took about 230s for one scoped run and 172s on landing. The two runs had different scopes and cache states. | Measure actual step time. A smaller selection can still spend most of its time building Swift targets. |
| [#3121](https://github.com/eric-edouard/life/pull/3121) passed 4,364 server and 399 static tests before landing caught five fewer lint findings across four counts. Both #3120 and #3121 ultimately passed 5,427 server and 589 voice tests on landing. | A correct reduction in debt caused another verification cycle. Catch count changes earlier. |
| [#2789](https://github.com/eric-edouard/life/issues/2789) passed 46 focused tests. One changed file, spending-stop.ts, invalidated 19 live prompt receipts in the local comparison against 6f3298bff. No prompt text changed. | A file hash is conservative. A runtime change may still affect what a model sees. Test equivalence before narrowing it. |
| Four remaining [#3004](https://github.com/eric-edouard/life/issues/3004) runtime suites took roughly 5–6.5s apiece alone. One case waited five seconds for a deadline. | Separate slow tests from hangs. Use a controlled clock where wall time is incidental. Preserve real integration coverage. |

## Where the current implementation spends time

The [gate](../../../scripts/gates/check.ts) selects affected checks for branch work. A production landing runs broad checks and applicable Swift targets. [Successful tree records](../../../scripts/gates/check-trees.ts) are shared between worktrees. A dirty pre-commit run has no clean HEAD tree to record, so a push can repeat the work. A scoped pass cannot establish whole-tree coverage. The gate deliberately repeats checks that depend on state outside Git.

The [worker watchdog](../../../scripts/gates/run-step.ts) tracks the current file and descendant CPU progress. It bounds a stall. It does not diagnose the cause. [Isolating static tests](https://github.com/eric-edouard/life/issues/1650#issuecomment-7655681436) helped some runs but did not eliminate stalls. Synchronous Git enumeration in [core/git.ts](../../../apps/server/src/core/git.ts) is one lead. There is no proof yet that Git, Bun, a specific test or machine pressure is responsible.

The [heavy-job scheduler](../../../tools/heavy.sh) manages machine resources. The [merge command](../../../scripts/doors/merge-pr.ts) checks the base and review. A slot alone cannot prevent another writer from moving main. High load averages coincided with simulator work. Confirm CPU idle time, memory pressure, swap and actual runnable processes before blaming contention.

## Process mistakes worth correcting

Too many open branches increased rebases, status messages and handoffs. A naming change touched twenty paths in common with one debt PR. Splitting review formatting into separate agent turns added latency. Several issues also bundled unrelated acceptance criteria, so a merged PR did not always close an issue.

Keep one change landing, one in review and one prepared locally while the queue is manual. Reuse the builder for fixes. Keep unrelated edits out of the landing window. Count net closures, new issues and missing proof separately. A priority flag changes queue order only.

Independent review earned its cost. [#3111](https://github.com/eric-edouard/life/pull/3111) passed focused tests while a separate reproduction exported 4,784 rolled-back changes. [#3107](https://github.com/eric-edouard/life/pull/3107) exposed a deletion race, and #3120 exposed a startup race. Retain those checks when reducing repeated work.
