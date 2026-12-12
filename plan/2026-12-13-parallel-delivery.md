# Speed up parallel delivery in Life [READY]

Created: 2026-12-13
Updated: 2026-12-13
Branch: t3/synthesize-life-engineering-research
Worktree: t3-8089746e-68784ce105acf027
PRs: none for planning

## Objective

Finish more independently verified outcomes per hour on large projects. Start with two builders, one publisher and free hosted capacity for portable checks. Move work off the Mac only after proving equal coverage. Keep private verification local. Try GitHub's merge queue last, only if it can enforce Life's rules.

## Current state

The public repository is now MAD-repos/life. Actions was disabled across the organization. On 13 December the selected list went from empty to Life alone. Release is the only active workflow. The two obsolete PR experiments were disabled with their history preserved. No release was dispatched. Enabling the service does not change [the local PR policy](../AGENTS.md#workflow). All rollout work below is proposed.

The [seven-PR trace](../docs/research/2026-12-13-verification-and-merging/delivery-strategy.md) took 7,026 seconds. Landing waits were 87 seconds. Failed attempts consumed 316 seconds and intervals between attempts another 253. Those intervals include repairs. The remaining work includes useful review, proof and development. A later successful 103-second verification on #3122 was overtaken by a runner change. Shared execution was observed on #3123, but CPU throttling was never established. Use the runner after 22a6ab515 and e6e9b7d28 as the comparison. Do not credit the rollout for those fixes.

## Decisions

**D01 · 2026-12-13 · Owner** Enable Actions for Life and retire unused workflows. Keep the organization allowlist narrow. Preserve tag and manual releases, signing, attestations and release-only secrets. Before a future release validate the new repository identity in provenance, GitHub App access and release instructions. Never retag to test this.

**D02 · 2026-12-13 · Agent proposal** Start work by outcome. The coordinator records acceptance examples, rollback, file ownership, approvals, dependencies and proof still owed. Batch issues sharing proof and rollback. Split independent risks. One builder owns each shared interface, generated output and consuming fixture until integrated. Include prompt receipts, runtime reads and journey links. A changed spending contract once invalidated 19 receipts. Missing graph edges never justify skipping tests. Keep one ready successor. Refill when blocked and stop opening branches if review backs up. Never wait for a model while holding a heavy slot.

**D03 · 2026-12-13 · Agent proposal** Borrow three [TStack](https://github.com/t3dotgg/tstack/tree/1b7c50ecfdd85154180fa0282a75a7f635ea451e/skills) practices in the existing builder guide. Install no parallel skill suite.

1. From full-send, keep the same builder accountable through remote confirmation. Use existing T3 completion events for handoffs. Record acceptance, head, base, proof and open findings in one handoff. A wake prompts a fresh state check.
2. From sol-loop, retain independent plan review before implementation and separate independent code review of the pushed head. Collect all actionable findings in one pass with stable IDs, severity, resolution and proof. Fix together. For listed fixes, focus subsequent checks on changes and unresolved findings where policy permits. Reopen full review for changed intent, new risks or invalid provenance. After three rounds escalate unresolved blockers to the coordinator. Never waive them. Keep mandatory regression cases, judgment records and approved reviewer routing. Preserve the adverse backup scenario that caught 4,784 rolled-back changes.
3. From modernize, compare stale intent with current main before spending another verification. Drop superseded work only with authority. Compare old and rebased patches with git range-diff, inspect conflicts and rerun affected proof. Preserve retirement requirements across splits. Never let followers auto-rebase or auto-push during a landing.

**D04 · 2026-12-13 · Agent proposal** Use current gates first. Format and inspect staged changes, shrink only attributable stale counts and reconcile the health map before review and after rebase. Run the existing verdict precheck with --check-only --ignore-base. The oldest eligible batch with approval, fixes, required proofs and precheck gets the turn, subject to explicit priority. Release on failure. Coordinate participating direct pushes from final fetch through remote confirmation. Only the front builder rebases and pushes in the land lane. Keep [the merge door](../scripts/doors/merge-pr.ts) and verify the resulting remote tree. A lost response requires reconciliation before retry. Head pinning cannot prevent an outside base update. On mismatch freeze publication and investigate.

**D05 · 2026-12-13 · Agent proposal** If approved, use standard [GitHub runners](https://docs.github.com/en/actions/reference/limits) for public synthetic workloads. Start with two Linux jobs per revision and at most two macOS jobs across the project. Free allows 20 simultaneous jobs including five Macs, subject to availability. Budget zero paid compute. No larger runners, paid storage expansion or Blacksmith. Cancel superseded advisory runs by PR, never distinct merge groups or releases. Avoid artifacts initially. Keep dependency caches bounded, separated by trust, platform, lock and tool version. Never reuse a cache as proof.

**D06 · 2026-12-13 · Agent proposal** Separate public execution from authorization. Use pinned actions, read-only contents, no persisted credentials, no secrets, no write or identity grants, no self-hosted runners and no privileged execution of PR code. Before allowing PR workflows, including same-repository branches, isolate release secrets in a protected environment scoped to approved release refs. Validate tag trust and manual release permissions, test unsigned dry runs, then remove repository-level copies after release continuity is proven. Never expose release secrets to an arbitrary manual ref. Review workflow changes as trust changes. No live store, settings, private fixtures, raw traces or local paths in public jobs or logs. Keep scrub before any push. Baselines, cases, scrub and voice evaluation remain live locally. Never run untrusted fork code on the owner Mac. Use [GitHub's security guidance](https://docs.github.com/en/actions/reference/security/secure-use).

## Milestones

- [x] M1 Confirm transferred repository and plan rollout · D01. Blocked by: none.
- [x] M2 Review with Gemini and resolve findings · D02–D06. Blocked by: M1.
- [x] M3 Verify and publish the plan only · D01. Blocked by: M2.

## Proposed rollout after approval

1. **Local coordination first.** First correct the old repository identifier in scripts/gates/check-outcome.ts and its assertion in check-outcomes.test.ts. Verify a synthetic gate event is attributed to MAD-repos/life before comparing times. Update docs/builders.md and existing handoff instructions. Exercise two disjoint builders and a contract-heavy pair. Test stale base, duplicate completion, blocked reviewer, a participating direct push and lost merge response. The coordinator admits one campaign-wide heavy job at a time. Leave the three default slots in tools/heavy.sh unchanged for unrelated work. Do focused work while it runs. Keep the existing slow-test and isolation rules. Record overlap of other jobs, memory pressure and observed CPU performance during slow reruns. Do not use load average or a booted simulator as a proxy for throttling.
2. **Hosted comparison.** After explicit PR CI approval, complete these prerequisites in order.
   - **Protect the execution path.** Move workflow files and local actions out of direct-to-main treatment into production and strict review in .work-on-code.json, AGENTS.md and scripts/gates/check-scope.ts. Cover additions, renames, deletions and mixed diffs in check-scope.test.ts. Include scripts that can alter trusted evidence in the review boundary. Keep unrelated issue templates on the docs path. Protect workflow changes on the server as well. Require full action SHA pinning for Life after checking release compatibility.
   - **Separate signing.** Bind the signing job in release.yml to a protected release environment. Restrict tag creation and deployment to approved release tags. Preserve manual no-publish builds via a separately protected manual path on reviewed main with explicit approval for signing. Verify permitted and denied refs, credential isolation, signing and no publication before cutover. Provision all seven current secrets from their authorized source into the appropriate protected environments. GitHub cannot export their values. Remove repository copies only after authorized validation. If a secret cannot be recovered or manual behavior cannot be preserved, stop before adding PR workflows.
   - **Make the shared runner portable.** Use the OS temporary directory in check.ts, slow-tests.ts and flaky-tests.ts. Run the same portable steps on hosted Ubuntu without the Mac scheduler or memory_pressure. No environment flag may disable local controls or mint local proof. Fetch origin/main and sufficient history for a verified merge base. Missing history forces full applicable coverage or a visible failure. Test on a clean Linux checkout with no /private/tmp and no owner data.
   - **Compare without granting merge authority.** Add one advisory workflow separate from release.yml. Start with manual runs on reviewed public commits. Then use pull_request on the candidate merge commit. Use frozen dependencies, the same Bun version, explicit OS and Xcode versions. Reuse check-scope.ts and check.ts inventories. Try portable Bun tests and type checks on Ubuntu, Python compile alongside them, then synthetic Swift package tests on Apple Silicon when selected. Keep platform-sensitive cases and signing on their original paths. Compare identical checked trees on both systems, including test IDs, counts, exclusions, exit reasons, cold setup and queue times. Never label a Linux run a macOS pass.
3. **Remove duplication only where proven.** Before changing .githooks/pre-push, check-trees.ts or check.ts, evaluate formatted immutable snapshots in shadow mode. A dirty checkout alone earns no credit. Bind evidence to repository, tree, base and comparison scope, workflow revision, command, toolchain, platform, environment, suite inventory and completion. Require a trusted verifier independent of PR-controlled scripts. Reject changed inputs, missing files, skipped or cancelled jobs, spoofed check names and incomplete shards. Test each rejection. A pre-push hook cannot await a run that only starts after push. After explicit policy approval, keep the full pre-commit gate. Retain all local-only and platform checks on push, including scrub, what leaves, baselines, cases and voice evaluation wherever applicable. Defer only the duplicated portable branch subset to a required post-push result before admission. Trigger that subset against the exact branch SHA even on the first push before a PR exists. Avoid also running it on pull_request for identical inputs. Check the exact pushed head for branch proof and separately identify any synthetic merge tree. If they differ, never transfer credit. A missing hosted result requires equivalent local execution for the current door. Where a hosted check is required by branch protection, a local result alone cannot unblock it. Keep pre-commit and whole landing checks until separately approved. Preserve one inventory and delete redundant invocation paths only at cutover.
4. **Queue only if stale landings remain expensive.** Exercise a disposable branch with the [native queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) before any main rule. Require pull_request and merge_group checks, initially one PR per group and one build at a time. No path-filtered required check that can remain pending. Require each constituent to pass. Verify the exact group SHA, tree, base, ordered heads, fresh approvals and local proof. A+B never certifies A. On failure remove the blocker, regenerate affected successors and rerun. Never reuse invalidated groups.

   The current door requires main in the head, a local whole-tree pass and a squash trailer. It performs the merge itself. GitHub's queue owns publication and creates synthetic commits. These cannot both publish. Before any cutover prove a trusted required status on the group, equivalent review and retirement enforcement, trace continuity, direct-push policy and remote tree reconciliation. No public workflow can mint the local verdict. Test nonproduction pushes, bypass attempts, moving base, revoked approval, conflict, service outage and lost acknowledgments. If any invariant fails, keep the current door and a single local publisher. Never run both writers as fallback.

## Acceptance and rollback

Compare at least four matched pairs by Swift scope, risk and shared files. Capture assignment to integrated proof, wall time per net issue closed, outcomes per hour, review cycles, stale runs, developer and agent time, spend and Mac responsiveness. Report individual observations and median. Treat small samples as directional. Count overlapping delays once. Reopens and regressions count against throughput. Aim for at least 10% lower median elapsed time without higher cost per outcome, missing tests, new regressions or degraded services. This is a decision threshold, not a prediction. Expand only the stage that earns its cost.

On privacy exposure, stale approval, false pass, tree mismatch or service impact stop immediately. Freeze admissions, reconcile in-flight work, restore the last verified local proof path before removing required hosted checks, then disable only the pilot. Keep Release available. Revert ordering if retries erase savings. Never auto-revert published product changes.

## Independent review · 13 December

Gemini requested a reshape. The revised sequence puts repository attribution first, scopes heavy work to the campaign, protects workflow changes and signing before hosted trials, and makes the shared gate portable. It chooses post-push branch proof over reusing synthetic merge results at landing. The review covered the original draft. These amendments have not had a second review.

## Open questions

Only service enablement and cleanup were authorized. The first rollout decision is whether to permit synthetic PR Actions with the protections above. Relaxing mandatory local checks and changing direct-main exceptions for a native queue each need a separate decision. Until then the current rules stand.

## Outcome

Planning and administrative cleanup only. No PR CI, production changes, new gates or campaign restart.

## Debt plan

Size: big
Risk: strict (authorization, public execution and private proof)
Signed: codex/gpt-6.3-astra (effort: medium)
Inventory: AGENTS.md:195, .githooks/pre-push:9, scripts/gates/check.ts:337, scripts/gates/check-trees.ts:10, scripts/doors/merge-pr.ts:355, docs/builders.md:53. Searched for hasPassedWhole, LIVE, isProductionFile and merge_method.
Shape: keep one test inventory and one publication authority. Reuse existing event and review mechanisms.
State: no new service. Coordinator owns the handoff. Existing gate owns local evidence. Hosted results remain advisory until separately accepted.
Deletes: no code in planning. Retire duplicated execution only after parity and rollback tests.
Behavior: current production and privacy rules stay effective throughout planning.
Net lines: planning document only. Estimate implementation per approved stage.
