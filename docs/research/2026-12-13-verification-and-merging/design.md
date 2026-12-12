# Explanation of a local verification and merge pipeline

A Windows-only fix should show exactly which tests ran, which results were reused and why. If one test process hangs, the next run should be able to identify the unfinished work and reproduce the same sequence. If main advances, publication should stop until the new combination has valid evidence.

Proposed 13 December 2026. Evaluate open-source options for each part before writing a replacement. Extend the current commands where possible. The queue can start as a local command with durable state in the Git common directory. It needs no always-on service to prove the design.

## 1. Make hangs diagnosable and recoverable

Record a run ID, revision, tool versions, worker count, ordered file list, seed if available, current file, elapsed time, child lifecycle and last meaningful progress. Capture a short local stack sample and resource summary before the existing deadline, without logging raw arguments, environment variables, test input or private data. Bound retention and sampling overhead. Keep normal output in the existing step logs.

Reproduce the stalled group on synthetic fixtures. Compare the same sequence with an isolated file, a fresh process, different concurrency, and subprocess-heavy work separated from other tests. Try alternative subprocess handling only where the trace supports it. Include idle and loaded runs. Distinguish a dead child, a busy child making progress, a blocked parent, a long legitimate test and an assertion failure. A timeout alone identifies none of them.

Partition the selected tests into stable groups balanced by recent duration. Give each a fresh process and separate temporary state. Record an explicit expected test inventory and final results. Only terminate descendants owned by this run, checking process identity before signaling. Keep completed groups for identical verified inputs. Retry an interrupted group once in a clean process and retain both outcomes. Preserve failure classification and slow-test rules. An incomplete report, persistent hang or unexplained missing test blocks the candidate.

## 2. Make verification incremental

Use the existing [whole-tree records](../../../scripts/gates/check-trees.ts) as the conservative fallback. First bridge the common pre-commit to push gap. A staged snapshot may supply evidence only if execution used those exact bytes, including generated inputs, with no unaccounted working changes. Recompute after automatic formatting and after the run. A commit that differs gets a fresh check.

For a reusable step, fingerprint its command, check implementation, selected tests, declared files and transitive dependencies, lockfiles, relevant configuration, generated assets, platform, architecture, toolchain, allowed environment and coverage mode. Include the comparison base and selection rules where they affect scope. Unknown dependencies force a run. Never let a scoped result satisfy a broader request.

Write successes atomically after the runner has checked actual coverage and made its final slow-test and failure decisions. Do not cache interrupted, ambiguous or failed results. Keep evidence local, version it and bound storage. Leave baseline verification, cases, privacy scrub, voice evaluation and other checks of external state live. Run proposed cache hits in shadow mode first and compare them to actual results. A false pass disables that rule immediately. See [#2802](https://github.com/eric-edouard/life/issues/2802) for the earlier invalidation concern.

## 3. Coordinate publication across worktrees

Submit a reviewed change with its PR number, exact head, priority and evidence. Deduplicate submissions. Check verdict syntax, unresolved findings, permissions and conflicts before taking the landing slot. Record the active owner and recovery state, and reconcile with GitHub after interruption or a lost response.

One publisher fetches main, constructs the candidate, rechecks review validity, runs the required checks and calls [the merge command](../../../tools/merge-pr.sh). Hold publication ownership through confirmation. Participating direct-to-main documentation and tooling writers use the same short publication queue. The existing [heavy lane](../../../tools/heavy.sh) still schedules compute. Neither a local lock nor a priority flag prevents outside pushes. Enforce the expected base and head at publication, stop on drift and compare the resulting tree with the tested tree.

Start with one PR. A conflict yields its slot and returns a precise reason. Allow bounded priority with aging to avoid starvation. Keep review and lightweight preparation moving. If independent writers cannot be coordinated reliably, keep the conservative recheck.

For a later experiment, combine two compatible reviewed changes, expanding to four only with evidence. Preserve individual review links, commit attribution, closure accounting and rollback. Never publish untested intermediate main states by marking each PR green from the final group result. Require a supported atomic publication path through the merge policy. Until it exists, simulate grouping only. Split a failed group, test the subsets and retain a regression when only their interaction fails. Avoid grouping migrations, privacy-sensitive work or tightly overlapping edits initially.

Five three-minute checks would cost 15 serial minutes. Two groups would cost six and one group three, before integration, failures or retries. These are arithmetic illustrations, not measured savings.

## 4. Automate shrinking baselines and review evidence

Run the existing [baseline shrinker](../../../scripts/gates/shrink-baselines.ts) early on an isolated candidate. Limit edits to reductions attributable to the change. Show old and new counts, reject increases, new exemptions and unrelated churn, and include the final diff in the reviewed or explicitly recorded fix revision. Run again to prove idempotence. Never silently approve behavior changes.

Have the reviewer emit a versioned record containing repository, PR, reviewed head, reviewer identity, verdict, findings, required fixes, tracked issues and evidence. Render Markdown from that record. Bind it to independently verifiable reviewer provenance. JSON in an editable PR body alone does not solve [#2883](https://github.com/eric-edouard/life/issues/2883). Require explicit fix references and preserve clean-rebase equivalence. Reject altered heads, copied verdicts, unresolved findings and missing evidence. Compare both parsers before retiring the existing path.

## 5. Track dependencies at the right level

Keep imports, runtime file reads, generated contracts, fixtures and prompt inputs distinct. The [graph experiment](graphify.md) demonstrates why. Compare the exact rendered prompt, tool schema, context selection, ordering, truncation, model configuration and behavior on representative fixtures. A changed comment may be irrelevant. A changed runtime branch with identical text may still require evaluation. Keep conservative hashes when equivalence is uncertain. Respect existing approval requirements.

## 6. Separate feedback by cost and risk

| Moment                      | Proposed responsibility                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| During edits                | Focused tests, formatting and diagnostics on changed files                                       |
| Before review               | Affected suites, types, contracts, architecture and regression proof                             |
| Before publication          | Required landing coverage on the exact candidate, review validity, privacy and safety invariants |
| Periodic and release checks | Additional endurance, compatibility and performance measurements                                 |

This schedule adds opportunities for feedback. Moving a mandatory check later requires an explicit policy decision. Deletion, migration, archive, backup, privacy and outgoing-action safeguards remain in force.

Use the [delivery scorecard](rollout.md) to decide which parts earn their ongoing maintenance.
