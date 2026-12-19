# Speed up parallel delivery in Life [IMPLEMENTING]

Created: 2026-12-13
Updated: 2026-12-13
Branch: t3/synthesize-life-engineering-research
Worktree: t3-8089746e-68784ce105acf027
PRs: none for the first tooling batch. Subsequent changes follow the active path rules.

## Objective

Finish more independently verified outcomes per hour on large projects. Start with two builders, one publisher and free hosted capacity for portable checks. Move work off the Mac only after proving equal coverage. Keep private verification local. Use Actions for parallel verification. Keep one local coordinator responsible for ordering changes and the existing merge tool responsible for publishing production PRs.

## Current state

Life is back at [eric-edouard/life](https://github.com/eric-edouard/life) under a personal Free account. The repository ID stayed the same. Fetch and push use the personal URL. Actions is enabled with read-only default workflow permissions. Release is active. The retired check and tray workflows remain disabled. The branch rules protect against deletion and force pushes. No hosted PR checks have run as part of this change.

The [seven-PR trace](../docs/research/2026-12-13-verification-and-merging/delivery-strategy.md) took 7,026 seconds. Landing waits were 87 seconds. Failed attempts consumed 316 seconds and intervals between attempts another 253. Those intervals include repairs. The remaining work includes useful review, proof and development. A later successful 103-second verification on #3122 was overtaken by a runner change. Shared execution was observed on #3123, but CPU throttling was never established. Use the runner after 22a6ab515 and e6e9b7d28 as the comparison. Do not credit the rollout for those fixes.

## What to optimize first

Use the [study index](../docs/research/2026-12-13-verification-and-merging/index.md) and [research method](../docs/research/2026-12-13-verification-and-merging/parallel-projects.md) as the evidence record. The ranking is by likely decision value. The times below overlap and cannot be added as savings.

1. **Finish coherent work.** In the [four campaign comparison](../docs/research/2026-12-13-verification-and-merging/parallel-evidence.md), the first five debt PRs shared only counters and review records across six overlapping pairs. Two rebuild PRs shared 48 product paths. The rebuild hit five conflicts and a combined size failure. Messaging needed a stable wire shape. Matters closed with a writer still present. Reconcile counters at landing, put a shared contract first, and have an independent closer prove the original outcome on integrated main. Require a migration approval before dependent work. Never count an adapter as retirement.
2. **Reduce repeated execution and infrastructure failures.** [Life's check history](../docs/research/2026-12-13-verification-and-merging/life.md) and [runner synthesis](../docs/research/2026-12-13-verification-and-merging/synthesis.md) show why. #3121 ran scoped checks for 59s and 53s before a broader landing. A dirty pass cannot certify a formatted commit. In a later #3123 attempt, other jobs overlapped 124 of 149 seconds despite zero scheduler wait. One local eight-worker probe beat ten workers, 65.32s versus 79.76s. Use measured runner capacity and keep isolation. Never copy Mac worker counts to smaller hosted machines.
3. **Prevent stale work before buying queue capacity.** #3107 took 38m46s. Five attempts accounted for 250s running and 164s queued, with two stale passes inside those figures. #3108 spent 29m44s between review and landing but had zero recorded landing wait. Measure only time when review, approval, dependency and machine availability actually permit dispatch. #3122 and #3123 crossed runner changes and are partial observations.
4. **Remove rework without losing review.** #3119 through #3122 reviews took roughly 99, 137, 182 and 143 seconds. Three late baseline failures cost 35s in wrappers. Reuse existing findings and targeted shrinking instead of a second universal scan. Deletion, startup and backup defects found during review were product work. Format verdicts once and track context recovery, provider retries and tokens separately.

The [outside comparisons](../docs/research/2026-12-13-verification-and-merging/industry.md) and [counterarguments](../docs/research/2026-12-13-verification-and-merging/parallel-findings.md) support bounded starts from Shopify, a single publication order from GitHub and moving independent work past blockers from Uber. Use Chromium's ordered replay, Google's failure classification and Bazel's explicit inputs. Their batch sizes and speedups do not transfer. An earlier replay gave 443–798s gross overlap assuming half the candidate work could move. An illustrative 515s coordination cost could erase the gain. Start with two builders and adjust by completed outcomes.

## Decisions

**D01 · 2026-12-13 · Owner** Enable Actions for Life and retire unused workflows. The temporary organization allowlist included only Life and is empty after transfer. Preserve tag and manual releases, signing, attestations and release-only secrets. Before a future release validate the restored repository identity in provenance, GitHub App access and release instructions. Never retag to test this.

**D02 · 2026-12-13 · Agent proposal** Start work by outcome. The coordinator records acceptance examples, rollback, file ownership, approvals, dependencies and proof still owed. Batch issues sharing proof and rollback. Split independent risks. One builder owns each shared interface, generated output and consuming fixture until integrated. Include prompt receipts, runtime reads and journey links. A changed spending contract once invalidated 19 receipts. Missing graph edges never justify skipping tests. Keep one ready successor. Refill when blocked and stop opening branches if review backs up. Never wait for a model while holding a heavy slot.

**D03 · 2026-12-13 · Agent proposal** Borrow three [TStack](https://github.com/t3dotgg/tstack/tree/1b7c50ecfdd85154180fa0282a75a7f635ea451e/skills) practices in the existing builder guide. Install no parallel skill suite.

1. From full-send, keep the same builder accountable through remote confirmation. Use existing T3 completion events for handoffs. Record acceptance, head, base, proof and open findings in one handoff. A wake prompts a fresh state check.
2. From sol-loop, retain independent plan review before implementation and separate independent code review of the pushed head. Collect all actionable findings in one pass with stable IDs, severity, resolution and proof. Fix together. For listed fixes, focus subsequent checks on changes and unresolved findings where policy permits. Reopen full review for changed intent, new risks or invalid provenance. After three rounds escalate unresolved blockers to the coordinator. Never waive them. Keep mandatory regression cases, judgment records and approved reviewer routing. Preserve the adverse backup scenario that caught 4,784 rolled-back changes.
3. From modernize, compare stale intent with current main before spending another verification. Drop superseded work only with authority. Compare old and rebased patches with git range-diff, inspect conflicts and rerun affected proof. Preserve retirement requirements across splits. Never let followers auto-rebase or auto-push during a landing.

**D04 · 2026-12-13 · Agent proposal** Use current gates first. Format and inspect staged changes, shrink only attributable stale counts and reconcile the health map before review and after rebase. Run the existing verdict precheck with --check-only --ignore-base. The oldest eligible batch with approval, fixes, required proofs and precheck gets the turn, subject to explicit priority. Release on failure. Coordinate participating direct pushes from final fetch through remote confirmation. Only the front builder rebases and pushes in the land lane. Keep [the merge door](../scripts/doors/merge-pr.ts) and verify the resulting remote tree. A lost response requires reconciliation before retry. Head pinning cannot prevent an outside base update. On mismatch freeze publication and investigate.

**D05 · 2026-12-13 · Agent proposal** Use standard [GitHub runners](https://docs.github.com/en/actions/reference/limits) for public synthetic workloads. Start with two Linux jobs per revision and at most two macOS jobs across the project. Free allows 20 simultaneous jobs including five Macs, subject to availability. Budget zero paid compute. No larger runners, paid storage expansion or Blacksmith. Cancel superseded advisory runs by PR, never a required landing result or a release. Avoid artifacts initially. Keep dependency caches bounded, separated by trust, platform, lock and tool version. Never reuse a cache as proof.

**D06 · 2026-12-13 · Agent proposal** Separate public execution from authorization. Use pinned actions, read-only contents, no persisted credentials, no secrets, no write or identity grants, no self-hosted runners and no privileged execution of PR code. Before allowing PR workflows, including same-repository branches, isolate release secrets in a protected environment scoped to approved release refs. Validate tag trust and manual release permissions, test unsigned dry runs, then remove repository-level copies after release continuity is proven. Never expose release secrets to an arbitrary manual ref. Review workflow changes as trust changes. No live store, settings, private fixtures, raw traces or local paths in public jobs or logs. Keep scrub before any push. Baselines, cases, scrub and voice evaluation remain live locally. Never run untrusted fork code on the owner Mac. Use [GitHub's security guidance](https://docs.github.com/en/actions/reference/security/secure-use).

**D07 · 2026-12-13 · Owner amendment** Return to personal ownership and use GitHub Actions for CI. This supersedes the organization queue proposal and selects hosted synthetic checks for the next implementation. Update [the repository policy](../AGENTS.md#workflow) alongside the approved rollout before introducing PR jobs. Keep all local safeguards until a separate cutover decision. Free [standard public runners](https://docs.github.com/en/billing/concepts/product-billing/github-actions) remain available. GitHub's [native merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) requires organization ownership.

## Milestones

- [x] M1 Confirm transferred repository and plan rollout · D01. Blocked by: none.
- [x] M2 Review with Gemini and resolve findings · D02–D06. Blocked by: M1.
- [x] M3 Verify and publish the plan only · D01. Blocked by: M2.
- [x] M4 Restore personal ownership and verify Actions · D07. Blocked by: M3.
- [x] M5 Integrate all investigations into the personal-account plan · D02–D07. Blocked by: M4.
- [x] M6 Gemini review of the amended plan · D07. Blocked by: M5.
- [x] M7 Resolve findings and publish the amendment · D07. Blocked by: M6.
- [x] M8 Ship coordinated builder workflow and approval preflight · D08. Blocked by: M7. Coordinator owns docs/builders.md, the plan, tools/sweep.sh, its focused test and readiness checks including full SHA pinning. Export anonymous scheduler timings locally and correct the load-only hold advice.
- [x] M9 Verify publication against remote squash · D08. Blocked by: M7. First builder owns scripts/doors/merge-pr.ts and focused door tests for normal, lost-response and mismatch results.
- [x] M10 Make runner prerequisites portable · D08. Blocked by: M7. Second builder owns check.ts, slow-tests.ts, flaky-tests.ts, run-step.ts, check-scope.ts test selection and focused runner tests for portable temp paths, scheduling and process parsing.
- [x] M11 Integrate the first batch and check deployment scope · D08. Blocked by: M8, M9, M10. Coordinator runs focused checks and verifies deployment scope.
- [x] M12 Reconcile hosted CI policy and test the published runner on Ubuntu · D12. Blocked by: M11.
- [x] M13 Validate release refs and versions before signing · D14, D15. Blocked by: M12. Release workflow, release guide and script-helpers tests only. No settings or credential changes in this step. Check refs, credentials, manual inputs and no-publish behavior.
- [x] M14a Repair clean Mac packaging and enforce release path review · D21. Blocked by: M13. One PR owns scripts/packaging/{app,helper,helper.test}.ts, scripts/gates/check-scope{,.test}.ts, AGENTS.md, the pre-push hook and its range tests, policy mirror and builder and operations docs.
- [ ] M14b Verify the protected rehearsal and release isolation · D15, D21. Blocked by: M14a. Repeat the manual dry run on published main. Require approval for tag signing and separate permission for removing repository copies. Prove denied refs and separate agent identity before PR execution.
- [ ] M15 Compare portable CI against required local checks · D06, D15. Blocked by: M14b for PR triggers. Portable workflow, shared gate inventory and runner tests. Compare exact trees and failures before proposing branch substitution.
- [x] M16 Serialize participating publishers · D04, D16. Blocked by: M13. tools/merge-pr.sh and new tools/push-main.sh for participating direct pushes, shared Git lock, builders guide and disposable Git tests.
- [x] M17 Consolidate review findings and early checks · D03, D16. Blocked by: M16. Review handoff, baseline and door precheck helpers and focused tests. Retain independent verdicts.
- [x] M18 Trial deterministic reuse without skipping checks · D16. Blocked by: M17. Gate timing and tree helpers, invalidation tests and private comparison results.
- [ ] M19 Validate selection and measure throughput · D16. Blocked by: M18. Scope and test inventory, mobile journey evidence, sweep reporting and matched outcomes.

**D08 · 2026-12-13 · Owner** Ship the ready pieces together with parallel Gemini builders. Gate tooling and builder guidance are direct-main changes under the existing workflow. Keep the live secret boundary, mandatory checks and approval rules intact. Preserve separately gated rollout steps below.

**D09 · 2026-12-13 · Implementation** All seven action references in Release already used full commit IDs. Enabled and verified repository SHA pinning without changing allowed actions. Live preflight found repository-scoped release secrets, no protected environment or tag ruleset, and only an admin identity available to this checkout. Keep PR execution off until separation and denied-ref checks are demonstrated. No credential was read or moved.

**D10 · 2026-12-13 · Integration** Keep standalone slow and flaky scratch-space tests together. The shared fixture runs for either script. The Mac test suite exercises BSD and GNU process snapshots, recycled PIDs and a simulated non-Darwin scheduler. Neither Docker context had a running daemon. A native Ubuntu test remains necessary before hosted cutover.

**D11 · 2026-12-13 · Verification** A read-only replay against the actual squash of #3128 matched the independently fetched PR head, its tree, parent and trace. The moved-base CLI fixture timed out twice under load at five seconds. It now has the same 30-second budget as the other multi-process door tests. All 16 focused tests passed together. No publication retry or live test merge was needed.

**D12 · 2026-12-13 · Delivery review** Independent verification found Release was the only active workflow. Open the hosted trial on already published main for runner and dependency changes only. No PR trigger, arbitrary ref input, secret, signing step, persisted checkout token, shared build output or merge authority. Compare GNU process discovery and the two synthetic test files against the Mac. Keep automatic publication conditional on observed races and recovery tests. Disabled historical workflow records are retained for audit.

**D13 · 2026-12-13 · Hosted trial** The workflow is active. The Mac found its process and passed 24 tests with 114 assertions. GitHub declined the [first job](https://github.com/eric-edouard/life/actions/runs/49028083236) before allocating a runner. [Attempt 3](https://github.com/eric-edouard/life/actions/runs/49028083236/attempts/3) on the same revision passed live GNU process discovery and all 24 tests with 114 assertions on Ubuntu. Bun 1.4.2 ran the tests in 2.21 seconds. The job took 15 seconds excluding queue time. This single sample establishes compatibility for those two test files only.

**D14 · 2026-12-13 · Owner** Implement sequentially in one checkout. Use fresh Opus Overflow reviewers. No parallel builders for this rollout. Work down the list, advancing independent local work when an external approval blocks a step.

**D15 · 2026-12-13 · Release boundary** The current release workflow accepts manual builds from any ref, persists checkout credentials and writes a version to the runner environment without validating it first. Restrict dispatch to main, preserve pushed version tags and validate both against existing release consumers before use. Turn off persisted checkout credentials. Test the actual YAML and execute the version step on synthetic inputs, including newlines. These are local safeguards only. Do not attach an unprotected environment or mistake an in-file guard for protection against a modified workflow.

Stage protected environments only with approval. Before binding them verify reviewer, bypass and tag versus branch restrictions through GitHub. Use the existing authorized sources without printing secrets. D35 removes the reviewer for main-only rehearsals. Tag releases still require owner approval. Remove repository secrets only with separate authorization after proof. A missing recovery source, an unverified agent identity, or an untested denied ref keeps PR execution off. Keep the current main-only synthetic job available. Do not grant release or administrator access to a new identity. Keep the existing release path recoverable throughout.

**D16 · 2026-12-13 · Local delivery** Use the publication recovery contract below. Exercise two publishers with one common Git directory and an outside writer. Preserve check-only and direct docs behavior. Keep review automation advisory and derive one handoff from current proof. Trial reuse by comparing one deterministic step with actual results. Do not use cache hits or graph edges to skip proof. Use synthetic trials if no authorized campaign is active and label unmeasured production outcomes. Do not resume paused work.

**D17 · 2026-12-13 · Owner and review amendment** Minimize review count with cohesive sequential batches. The owner approved staging the seven credentials in protected tag and manual environments and running a nonpublishing rehearsal. Keep live staging separate from the ref validation change. Require explicit approval to delete repository copies, enable PR execution or replace local proof. Move the scope tests and policy mirror together. Keep raw pushes outside the coordinated protocol and detect their effects.

Validate one x.y.z version before checkout and keychain access, and pass the same output to Windows, including uploads. The Windows compiler adds a fourth numeric component. No shipped tags or release records exist. Reject suffixes, quotes, extra lines and wrong event/ref pairs. Only manual main and push events for version tags qualify. A manual rehearsal must have no upload, publication or attestation. Keep the approval tied to the exact workflow revision.

**D18 · 2026-12-13 · Staging** The manual and tag environments each have the approved reviewer, admin bypass disabled, one typed ref rule and all seven secret names. Repository copies remain. Approval of this rehearsal is not authorization to delete secrets or enable PR triggers. Check the signed manual run, including Windows, for no attestation or publication. If signing fails, hold releases and correct the environment without falling back to an unprotected ref.

**D19 · 2026-12-13 · Owner** Only the personal repository owner may update main. A separate update ruleset permits only the repository admin role. The sole administrator is the owner. Preserve the independent no-force and no-deletion rules with no bypass. A process using owner credentials has owner access. A separate builder identity must publish through the owner-controlled path. Revisit the admin exception before any ownership or role change.

**D20 · 2026-12-13 · Release review** Independent review passed the ref, version, environment and publication guards. The manual path still inherits tag-job token permissions. Keep it limited to reviewed main with owner approval. A successful rehearsal alone does not prove repository secrets are inaccessible to other jobs.

**D21 · 2026-12-13 · Owner and rehearsal** The owner requires review for workflows, local Actions and release scripts. The [first dry run](https://github.com/eric-edouard/life/actions/runs/49055458952) failed before notarization. No tag or release was created. The output parent was missing when entitlement writes raced recursive child directory creation. Keep existing app cleanup and Sparkle-only behavior. In the packaging helper, await creation of the output root before writing either entitlement, with both writes still parallel. Exercise a missing nested directory and an existing one with synthetic strings. Rerun the real manual build only after landing.

Classify .github/workflows/**, .github/actions/** and scripts/release/** once in the existing classifier and mirror in production, strict and direct exceptions. Keep issue templates and ordinary docs direct. Apply that predicate to the outgoing main range before expensive work. Use hook-provided OIDs, fail closed on unresolved ranges, include both sides of moves and intermediate commits, and cover non-main pushes, additions, deletion, move-out, mixed docs, and change-then-revert in disposable Git. Keep the merge door's existing previous_filename treatment. This is local review enforcement. A GitHub admin can still act outside the hook. No changes to account permissions, PR triggers or credential copies in this PR.

**D22 · 2026-12-13 · Review amendment** Protect the pre-push guard itself, scope policy, packaging, imported CLI and lane helpers, and the two scheduler scripts executed by the Mac packager. Check local imports from all three build entry points and the strict mirror. Move output setup to helper.ts and exercise it from helper.test.ts. No parallel builders.

## Implementation checkpoints after planning

| Checkpoint                      | What must be true to advance                                                                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Coordination                 | Approve the operating trial. Record matched local baselines and confirm that a blocked batch yields without losing its place.                                                    |
| 2. Policy and release isolation | Record the PR CI exception in AGENTS.md, approve trust-path review changes and release credential separation, and prove denied refs cannot sign. Keep local checks mandatory.    |
| 3. Advisory comparison          | Compare hosted and local inventories, failures and critical-path time. Stop the comparison after the sample. Do not leave duplicate work running indefinitely.                   |
| 4. Branch cutover               | Obtain separate owner approval for the exact list of local branch checks being replaced. Reject incomplete evidence and demonstrate local fallback before switching.             |
| 5. Publication                  | Exercise lock recovery and remote tree verification on disposable refs before automating. Preserve the direct docs path. Remote substitution at landing is outside this rollout. |

## Proposed rollout

1. **Local coordination first.** The existing gate telemetry and test already name eric-edouard/life. Preserve them and group historical measurements by repository ID across the transfer. Update docs/builders.md and existing handoff instructions. Exercise two disjoint builders and a contract-heavy pair. Test stale base, duplicate completion, blocked reviewer, a participating direct push and lost merge response. The coordinator admits one campaign-wide heavy job at a time. Leave the three default slots in tools/heavy.sh unchanged for unrelated work. Do focused work while it runs. Keep the existing slow-test and isolation rules. Record overlap of other jobs, memory pressure and observed CPU performance during slow reruns. Do not use load average or a booted simulator as a proxy for throttling.
2. **Hosted comparison.** Before running PR CI, complete these prerequisites in order.
   - **Protect the execution path.** Move .github/workflows/**, .github/actions/** and scripts/release/** out of direct-to-main treatment into production and strict review in .work-on-code.json, AGENTS.md and scripts/gates/check-scope.ts. Cover additions, renames, deletions and mixed diffs in check-scope.test.ts. Include scripts that can alter trusted evidence in the review boundary. Keep unrelated issue templates on the docs path. Public Free lacks [push rulesets for file paths](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets). Enforce review locally and isolate privileges independently. Do not rely on a blanket PR requirement or a shared admin bypass. Require full action SHA pinning for Life after checking release compatibility.
   - **Separate signing.** Bind the signing job in release.yml to a protected release environment. Use a v* tag ruleset restricting creation, updates and deletion to the release authority. Scope deployment to protected v* tags. Require a distinct non-admin agent identity without workflow-edit, tag bypass, release approval or administration rights. A narrower token for the same privileged user alone does not prove separation. Test denied writes and approvals with the actual agent identity. If separation fails, keep CI local. Preserve manual no-publish builds via a separately protected manual path on reviewed main with explicit owner approval for signing. Keep [self-review prevention](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) off where the sole reviewer also dispatches the build. Require owner review for secret access on both paths and disallow bypass. Verify permitted and denied refs, credential isolation, signing and no publication before cutover. Provision all seven current secrets from their authorized source into the appropriate protected environments. GitHub cannot export their values. Remove repository copies only after authorized validation. If a secret cannot be recovered or manual behavior cannot be preserved, stop before adding PR workflows.
   - **Make the shared runner portable.** Use the OS temporary directory in check.ts, slow-tests.ts and flaky-tests.ts. Run the same portable steps on hosted Ubuntu without the Mac scheduler or memory_pressure. Restrict inHeavyLane to Darwin. Test run-step.ts process identity, process start time and cleanup against GNU and BSD ps fixtures. Ubuntu reports baselines, cases, scrub and voice evaluation as local obligations, never as hosted passes. No environment flag may disable local controls or mint local proof. Fetch origin/main and sufficient history for a verified merge base. Missing history forces full applicable coverage or a visible failure. Test on a clean Linux checkout with no /private/tmp and no owner data.
   - **Compare without granting merge authority.** Add one advisory workflow separate from release.yml. Its results never block admission or hold the publication lock. Start with manual runs on reviewed public commits. Then use pull_request on the candidate merge commit. Use frozen dependencies, the same Bun version, explicit OS and Xcode versions. Reuse check-scope.ts and check.ts inventories. Try portable Bun tests and type checks on Ubuntu, Python compile alongside them, then synthetic Swift package tests on Apple Silicon when selected. Keep platform-sensitive cases and signing on their original paths. Compare identical checked trees on both systems, including test IDs, counts, exclusions, exit reasons, cold setup and queue times. Never label a Linux run a macOS pass.
3. **Replace branch work only.** Shadow the exact branch head before switching. Compare the final formatted snapshot and the actual executed suite. The pre-push hook cannot wait for a job that starts after push.
   - **Before upload.** Keep the full pre-commit gate. Retain applicable local privacy, what-leaves, baseline, case, voice, platform and other unproven checks. On approved production branches only, remove equivalent portable Bun subsets, TypeScript checks and Python compilation from the branch push after parity. Keep the direct-main path intact.
   - **After upload.** Trigger once for the exact pushed head, including the first branch push. Use a trusted workflow definition from the default branch, for example via dispatch with a pinned candidate input. Verify the actual checked-out candidate SHA independently of the dispatch ref. Never confuse the default branch run SHA or a synthetic PR merge SHA with the tested head. Remove the overlapping advisory trigger. Run review concurrently. Verify results before requesting publication.
   - **Admission.** Have the merge tool precheck verify repository ID, trusted workflow revision and producer, exact head and tree, base, selection, command, toolchain, environment, completed shards and suite inventory against local obligations. Reject PR-controlled assertions, spoofed names, missing files and cancelled, skipped or failed jobs. A real failure goes to the builder. Missing evidence requires equivalent local execution before admission. No local result overrides a server-required check.
   - **Landing.** Always run the existing whole local landing gate with applicable Swift coverage. The full local pass on the final rebased tree supersedes branch evidence for integration. Never import a hosted branch pass into life-check-passed. Avoid a second hosted run on the landing push by dispatching only from the ordinary branch path. No hosted wait inside the publication lock. If future landing offload is approved, first teach the door to verify the exact candidate's trusted remote result plus local obligations. Remove only proven equivalents in the same cutover.

4. **Coordinate publication across worktrees.** Start with the coordinator and existing PR state. Automate admission only if races persist. The local coordination trial needs no new service. Do not enable auto-merge or rely on merge_group.

## How to replace the organization queue

| Capability            | Personal repository implementation                                                                                                                                                                                                                                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ready list            | One coordinator orders approved PRs and participating direct pushes by readiness. Record head, base, dependencies and blocked reason. A PR label or event is a hint. Recheck the live verdict and proof before admission.                                                                                 |
| Parallel validation   | Let independent branch jobs and reviews overlap. On a changed head, discard old readiness. Defer dependent work until its prerequisite has landed. Actions concurrency controls compute only. It cannot serialize a local push or enforce review.                                                         |
| Exclusive publication | Take a separate publication lock in the shared Git common directory before final fetch. Keep it through remote confirmation. All participating direct writers take the same lock without entering the heavy lane. Keep publication before heavy in lock order. Never acquire it inside the pre-push hook. |
| Exact revision        | Rebase only the front PR. Reconcile shared files, confirm review remains valid, run the full landing push, require results for the new revision and publish through tools/merge-pr.sh. Only local landing proof is required inside the turn. Yield on failure.                                            |
| Recovery              | A conflict goes back to its builder. Move to the next independent ready change. On restart or a lost response, inspect the live PR, main, squash commit, trace and tested tree before retry. Confirm a lock owner is gone and reconcile before reclaiming. Never silently expire a live writer.           |

**Recovery contract.** Write the lock owner PID, process start time, unique attempt, worktree, PR or direct ref, head, base, tested tree and phase atomically. Verify identity before reclaiming a dead process, including PID reuse. In scripts/doors/merge-pr.ts replace success based solely on the API response or merged flag. On both normal and lost responses fetch the actual squash SHA, verify its parent against the admitted base, tree against passedTree and trace against the reviewed PR. Confirm reachability from remote main even if it advanced. For direct pushes verify the expected commit and fast-forward ancestry. Freeze admission on mismatch or unresolved state, without blind retries. Exercise duplicate notifications, termination after publish and a concurrent outside push.

**Example.** A and B are ready. C requires A. Test A and B in parallel. Publish A first. If A fails, B goes next and C waits. If A lands, refresh B against the new main only when B reaches the front. A docs push during A waits for confirmation, then refreshes and uses its fast path. No speculative combined pass can certify an individual change.

**Limit.** The lock covers participating worktrees on one Mac. A different clone, the GitHub UI or an integration can still move main. The [merge API](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) pins the PR head. Re-read the base immediately before the merge and verify the resulting tree afterward. This detects a race but cannot guarantee prevention. Test [strict up-to-date required checks](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) on a disposable branch, including admin bypass, stale heads, missing jobs and direct docs pushes. Do not enforce on main if this breaks direct publication or requires an unsafe bypass. Keep one publisher and document residual risk. Avoid a second workflow with write access.

**Optional later optimization.** If measured stale work still dominates, preview A+B in a disposable local tree before A lands. Use git merge-tree for textual conflicts and targeted contract tests for semantic conflicts. Accept no publication credit from the preview. Discard successors whenever an input changes. Stop if the preview competes with required work.

## Verification experiments within the rollout

These apply the [original design](../docs/research/2026-12-13-verification-and-merging/design.md), [rollout tests](../docs/research/2026-12-13-verification-and-merging/rollout.md) and [open-source comparison](../docs/research/2026-12-13-verification-and-merging/open-source.md) to hosted execution. Reuse existing tools before adding infrastructure.

- **Runner health, stage 1.** Keep the shipped synchronous spawn protection and corrected timing inventory for [#1650](https://github.com/eric-edouard/life/issues/1650). Compare the pinned Bun, guarded path and upstream fix on a disposable checkout before removing any guard. Replay the same ordered file group. Inject a busy worker, stalled child, orphan, crash, missing report and real assertion failure. Capture a short private stack sample before terminating only owned processes. Distinguish timeout, flake and product failure. Test built-in orphan cleanup, timing updates and Mac utility priority separately for measured benefit. Do not lose slow-file enforcement or mask failures on retry.
- **Review integrity, stage 1.** Prove downward-only baseline edits are attributable, idempotent and reject increases or unrelated edits. Keep reviewer judgments in the health map. Generate the existing Markdown from one finding record. For [#2883](https://github.com/eric-edouard/life/issues/2883), an editable PR body, shared account or Git note cannot authenticate the reviewer. Require an independently verified reviewer identity and head binding before trusting automated verdicts. Exercise forged heads, listed fixes, missing regression evidence and clean versus substantive rebases. Until then retain the current independent review and manual scrutiny.
- **Test discovery, stage 2.** Keep Bun changed tests, non-import edges, Fallow, Swift file reads and explicit prompt inputs. Compare Fallow audit --base against the pinned comparison ref and --test-only-exports with existing coverage before retiring any duplicate rule. Use Understand Anything and symbol impact for discovery. [Graphify](../docs/research/2026-12-13-verification-and-merging/graphify.md) found 9/9 TypeScript imports but missed two Swift reads and one prompt edge. Record revision and reason for suggestions. Invalidate on drift. On uncertainty expand coverage. Do not introduce predictive skips, a new build system or a required graph service.
- **Mobile, stage 2.** Use [OpenSpec journey evidence](../docs/research/2026-12-13-verification-and-merging/mobile.md). File matching for #3120 suggested setup J007 but missed pairing J008. Check unknown, stopped and started hosts, then a rejected replacement preserving the previous connection using synthetic credentials. Keep #3121 malformed sign-in and watcher replacement checks on the server. Focus Xcode tests on affected targets and reserve device proof for changed handoffs. Record actual platform, scenario, test ID, revision and result from test reports or xcresult. A link or simulator pass is not device proof.
- **Reuse, stage 3.** For [#2802](https://github.com/eric-edouard/life/issues/2802) expose per-step progress and fail cheap prerequisites early. Shadow one deterministic step before broadening. Include fixtures, dependency lock, generated files, renames, deletions, configuration and platform in invalidation tests. Write successes atomically only after full inventory and slow or flaky decisions. No credit for unknown, failed or interrupted work. For the 19 prompt receipts invalidated despite 46 focused passes, compare rendered inputs, routing, tools and behavior on approved synthetic examples. Keep receipts invalid unless the existing owner establishes equivalence. Prompt changes and expensive reruns still need approval.
- **Cost and scale, stage 4.** Start with existing local timings, JUnit and Swift results. From stage 1, export private Chrome Trace JSON from existing timestamps to inspect overlapping tasks locally. Keep diagnostics private and skip a permanent dashboard. Defer paid capacity until a matched trial shows net value. Blacksmith's [free tier](https://docs.blacksmith.sh/blacksmith-runners/overview.md) is shared across runner sizes. A six-core Mac consumes 20 base minutes per minute. Prefer standard public GitHub runners. Keep Bors-style split and retry as a diagnostic idea only. Reproduce failures separately and together before assigning blame. No group publication without atomic publication, per-change approval and independently verified traceability.

## Acceptance and rollback

Compare at least four matched pairs by Swift scope, risk and shared files. Track both project approval to final proof and assignment to integrated proof, wall time per net issue closed, outcomes per hour, review cycles, stale runs, developer and agent time, spend and Mac responsiveness. Report individual observations and median. Report p95 only with enough observations and include the sample size. Historical #3106 through #3121 yielded 15 net closures in 4h11m20s, or 16m45s per closure. Separate triage closures from delivered fixes. Treat small samples as directional. Count overlapping delays once. Reopens and regressions count against throughput. Aim for at least 10% lower median elapsed time without higher cost per outcome, missing tests, new regressions or degraded services. This is a decision threshold, not a prediction. Expand only the stage that earns its cost.

On privacy exposure, stale approval, false pass, tree mismatch or service impact stop immediately. Freeze admissions, reconcile in-flight work, restore the last verified local proof path before removing required hosted checks, then disable only the pilot. Keep Release available. Revert ordering if retries erase savings. Never auto-revert published product changes.

## Independent review · 13 December

Gemini requested a reshape. The revised sequence puts repository attribution first, scopes heavy work to the campaign, protects workflow changes and signing before hosted trials, and makes the shared gate portable. It chooses post-push branch proof over reusing synthetic merge results at landing. The review covered the original draft. The subsequent ownership change removed the telemetry rename and replaced the native queue. Gemini then reviewed the personal-account amendment and requested a second reshape. The plan now limits substitution to branch checks, separates release authority from agent access, adds GNU process and live-step handling, requires verified remote squash recovery, and names rollout checkpoints and low-cost experiments. The final corrections have not had a further review.

## Open questions

The next nonpublishing rehearsal needs fresh owner approval after the icon repair. Keep the seven repository copies until separate deletion approval. Before PR execution, prove ref restrictions and identity separation and confirm the policy change. Replacing required local checks needs its own decision.

## Outcome

17 of 20 milestones complete. [#3135](https://github.com/eric-edouard/life/pull/3135) repaired clean builds and protected sensitive paths. [#3136](https://github.com/eric-edouard/life/pull/3136) serialized participating pushes and landings across worktrees sharing a Git directory. Other clones, raw pushes and GitHub writes can still race. [#3138](https://github.com/eric-edouard/life/pull/3138) added the review summary, early lint warnings and replay evidence. All three published squash trees matched local proof.

Signing isolation, hosted parity and end-to-end measurement remain open. PR execution stays off. The campaign remains paused.

## Debt plan for release isolation

Size: medium
Risk: strict (release packaging and review boundary)
Signed: codex/gpt-6.3-astra (effort: medium)
Inventory: scripts/packaging/app.ts:180-191, scripts/release/release.ts:148, scripts/gates/check-scope.ts:41, scripts/doors/door-helpers.ts:184, .githooks/pre-push:7, .work-on-code.json:11. Searched helper.entitlements, isProductionFile, previous_filename, directToMain and --no-renames.
Shape: one ordered packaging step and one release-path predicate shared by local check selection and the outgoing main guard. Preserve the existing merge door.
State: no durable state. The packaging caller owns the output directory.
Deletes: retire the stale UUID_LINE exception now that release/dsyms.ts is scanned again. Remove unordered entitlement writes and broad direct-push eligibility for signing and CI paths.
Behavior: fresh directories work on local and hosted builds. Sensitive changes require the normal reviewed PR path. Ordinary docs and owner access are unchanged.
Net lines: about +286 / -76 including tests, policy and docs.
Regression case: release-clean-output-and-review

## Publication turn implementation

**D23 · 2026-12-13 · Evidence** [#3135](https://github.com/eric-edouard/life/pull/3135) landed with verified tree c7a83380. Restored branch coverage for all protected tools and hooks. The [new rehearsal](https://github.com/eric-edouard/life/actions/runs/49057733370) needs owner approval. M17 should catch a stale lint count (4,612 to 4,609) before landing. The slow-file reruns in slow-tests.ts use a pool of two. Five files flagged during a 45 s check overlapping another worktree ran in 2.68 to 3.15 s separately. Two other flagged files measured 3.58 and 2.94 s with the landing slot reserved. Preserve limits and tests.

**D24 · Local turn** Keep the existing merge door as the sole PR authority. Put one blocking Unix flock in the common Git directory using Python's standard library, with no daemon or heavy slot while waiting. tools/merge-pr.sh --check-only stays unlocked. Plain merge takes the turn for final verification and merge. Add --land NUMBER for the full turn in the clean PR worktree. Require the local tip to match the open same-repo main PR, precheck the verdict before expensive work, fetch and rebase only when needed, and push only to its branch with an explicit lease on its previous head. Recheck the pinned PR head and admitted base inside the existing door before its single merge attempt. A conflict stops before publication, releases the turn and leaves resolution to the builder. Never rewrite main. Duplicate or stale requests stop before publishing.

tools/push-main.sh takes the same turn for a clean direct branch, fetches and allows only a fast-forward containing non-production commits as determined by check-scope.ts. Reject stale branches with instructions to refresh and retry. Push an exact revision with ordinary hooks. Verify ancestry and reachability on fresh origin/main even if it advanced. No automatic retry on a lost response. Raw Git is outside coordination. Update docs/builders.md and repo guidance.

Use an atomic private attempt record alongside the permanent lock. Persist identity and phase before side effects. Mark publishing immediately before the PR PUT or direct push and clear only on verified publication. Inherit the lock in the publishing subprocess. Fail closed on an unresolved record even if the kernel released the lock. Document manual reconciliation under lock, matching the attempt and process identity, checking live refs and trace before clearing. Never reclaim on age. Test two worktrees on a disposable bare remote, competing publishers, check-only, dirty and stale inputs, interruption and outside advancement. No real API writes in tests.

**D25 · Review amendment** Require strict review for both shell entry points, merge-pr.ts and the publication helper. Reserve the turn through the HEAVY_LANE=land push. Docs wait behind active landings but keep lightweight checks. Record PID, process start, attempt ID, worktree, PR or ref, head, base, tree and phase. Once the lock is free discard abandoned preparation. Freeze uncertain publishing, including termination after a write. Test that and duplicate requests. Replace manual ordering and pre-land instructions in docs/builders.md.

## Debt plan for the publication turn

Size: medium
Risk: strict (publication and scope)
Signed: codex/gpt-6.3-astra (effort: medium)
Inventory: tools/merge-pr.sh:6, scripts/doors/merge-pr.ts:581,635,750, scripts/gates/check-scope.ts:92, .githooks/pre-push:9, docs/builders.md:61. Searched merge-pr.sh, NON_IMPORT_EDGES, HEAVY_LANE, checkOnly and verifyRemoteSquash.
Shape: one shared publication turn around the existing preflight, push and verified merge. Preserve one verdict and scope implementation.
State: local common Git directory owns the lock and attempt record. No hosted service.
Deletes: replace manual coordination and the gap between final fetch and confirmation for participants.
Behavior: docs wait for publication but keep lightweight checks. Check-only remains unlocked. Unresolved publication freezes new writers pending reconciliation.
Net lines: estimated +350 / -15 including disposable Git tests.
Regression case: publication-turn-recovery

**D26 · 2026-12-13 · Advisory work** [#3136](https://github.com/eric-edouard/life/pull/3136) used the new landing turn and published the verified tree. The last push reused that local tree and reran four live checks. A separate scoped run failed under overlapping load in 89 seconds and passed after draining the other job. Keep absolute times distinct from causal savings.

For M17 surface potential the old linter reductions from the already computed changed-file inventories. Show one read-only review summary from the existing PR verdict, proof for the head tree only and the early door check. Neither proves base freshness. For M18 replay immutable base and candidate objects through the existing baseline comparison twice, retaining one successful result only in memory and comparing the next actual outcome. M19 pairs each historical change with itself, reports selection and journey evidence, and keeps device and campaign outcomes separate. These non-production diagnostics grant no merge credit, change no thresholds and produce no hosted writes.

### Local replay results · 13 December 2026

On the uncommitted diff against 5953c2001, `tools/sweep.sh --review NUMBER` reads the existing verdict, never writes it, and runs the door precheck without acquiring the publication lock. On #3136 the summary showed the reviewed head, the different current head, the three listed fixes and whole-tree proof. A synthetic tilde-fenced example had been mistaken for a real review. Both the handoff and the shared parser now ignore it. No body authenticates a reviewer. Scoped lint reductions are hints only. An unrelated count increase still fails, and global shrink remains manual.

Run `tools/heavy.sh bun scripts/bench/delivery.ts a31e64ed3 961f1337f 1bd57a075 4b0b145d1`. Each row compares the current baseline checker on one local parent and candidate tree with a second actual execution on exactly that pair. Inputs include platform, Bun and Git. The checker stays loaded in one process. No persistent cache, gate skips or authority to merge. Current scope rules count both sides of renames. Extra entries are selection inputs, not counts of executed tests.

| Change | Paths | Swift selected | Extra entries | First / repeat, ms | Journey IDs from exact paths |
| ------ | ----: | -------------- | ------------: | -----------------: | ---------------------------- |
| #3107  |    10 | No             |            66 |        2121 / 2090 | J033                         |
| #3108  |     8 | Yes            |             1 |        2205 / 2129 | J004, J034, J035             |
| #3120  |    31 | Yes            |            69 |        2185 / 2049 | J007, J009, J011, J014, J054 |
| #3121  |    16 | No             |            66 |        2119 / 2090 | J011                         |

All eight baseline runs returned zero errors. The median repeat was 2.09 seconds, an upper bound on avoided work in this small sample before lookup cost. No basis for cross-tree reuse. Synthetic tests rejected unknown prior success and changes to base, environment, fixtures, generated content, lockfile, config, moves and deletions. Neither the four replays nor the actual landing of #3136 establish a campaign speedup, cost per closure or p95. Keep the four matched end-to-end comparisons for an authorized campaign.

Replayed [the mobile evidence method](../docs/research/2026-12-13-verification-and-merging/mobile.md) with both sides of moves. #3120 still missed J008. Retain it for the host pairing contract. On the Mac, Bun ran the Windows setup-state tests (unknown, stopped and started), network-sign-in and style-refresh tests including cursor replacement. All 23 tests passed. The iOS S2 test for preserving a prior pairing could not start because Xcode had no matching destination and the device list was empty. No simulator or device claim. Keep the journey open.

Fallow 3.56.0 audit against 5953c2001 on the eleven-file advisory diff took 11.86 s. Its audit verdict passed but the required type-aware analysis failed. The test-only export scan took 13.12 s and reported 72 candidates with the same incomplete analysis. Both exited 1. Keep existing gate coverage. No deletion or new required scanner.

**D27 · 2026-12-13 · Strict review amendment** The advisory audit found that the shared Markdown parser determines what the merge door accepts. Treat this whole batch as strict. Protect scripts/doors/door-helpers.ts in the release set and mirror with the same review as merge-pr.ts. Directly test mixed, longer and tilde fences in door-helpers.test.ts, retaining existing backtick semantics. Test the input matcher against every mutated Git tree. Run the existing door precheck before the summary to fetch missing refs. Report the summary even on a failed precheck, preserve the failed exit and explicitly label proof as head-only. The early check does not establish base freshness or authenticate authors. No automatic approvals or skipped checks.

**D28 · Plan review** The merge entry point imports six previously unprotected scripts including the shared exemptions reader. Protect all six and walk local imports in the scope test. An unfinished fence makes the PR body ambiguous. Reject it before reading the verdict, including when it hides a required fix.

## Debt plan

Size: medium
Risk: strict (shared publication parser)
Signed: codex/gpt-6.3-astra (effort: medium)
Inventory: scripts/doors/door-helpers.ts:5,74,158, scripts/doors/merge-pr.ts:235, scripts/gates/check-scope.ts:11, .work-on-code.json:28, scripts/gates/check.ts:247, scripts/gates/ts-static.ts:205, scripts/gates/baselines.ts:696 and tools/sweep.sh:4. Searched unfencedLines, verdictSectionOf, RELEASE_FILES, scopedLintProblemsOf and checkBaselinesMerge.
Shape: share the verdict parser and existing preflight. Keep the benchmark separate from pass records.
State: no new durable state. Hold the first successful baseline result only for the paired replay.
Deletes: replace the backtick-only fence counter and retire direct eligibility for the shared publication helper.
Behavior: door-helpers.ts and the other five merge dependencies require strict review instead of direct pushes. Fenced review examples cannot act as a verdict. Scoped reductions warn without changing counts. No new mandatory checks or hosted execution.
Net lines: estimated +370 / -20 with evidence and tests.
Regression case: merge-door-mixed-fences

**D29 · 2026-12-13 · Verification checkpoint**

- Review caught an unfinished Markdown fence hiding unchecked work in linked issues. The shared checklist reader now blocks both closure paths. The corrected [#3138](https://github.com/eric-edouard/life/pull/3138) landed as `2714aa26e` after whole-tree checks.
- One scoped check for #3138 waited 75 seconds and ran for 40 seconds. Queue time alone exceeded execution time here. Keep measuring them separately. This does not establish thermal throttling or a campaign-wide bottleneck ranking. The 2.09 s median baseline replay saving ceiling does not justify a new cache.
- Compared the [Ubuntu run](https://github.com/eric-edouard/life/actions/runs/49028083236/attempts/3) with a fresh Mac export of the same revision `75df82686` using a frozen install. All 24 passing test names matched, with 114 assertions each. Test time was 2.21 s on Ubuntu and 16.63 s on the Mac. A separate Mac run on `2714aa26e` took 2.66 s. These samples exclude setup and queueing and cover only two files. They cannot establish a hosted speedup or equivalent failure detection.
- Keep phone pairing in scope despite the missing file match. M19 still needs a working iOS destination and four comparable campaign pairs before evaluating throughput and cost per outcome.

**D30 · M14b · Release icon prerequisite**

The owner approved [the second rehearsal](https://github.com/eric-edouard/life/actions/runs/49057733370). Keychain setup passed. The Mac build failed because `rsvg-convert` was missing. Cleanup passed, publishing and attestation were skipped and Windows never started. Both protected environments still have seven secrets and the repository copies remain. Resume with a new manual run on the reviewed main revision after the repair. Each run requires fresh owner approval.

## Debt plan for the hosted icon prerequisite

Size: medium
Risk: strict (release workflow)
Inventory: .github/workflows/release.yml:52, scripts/packaging/app.ts:327, scripts/gates/script-helpers.test.ts:205 and docs/releasing.md:71. Searched converter calls, packaged tools and job setup. The existing icon builder needs PNG and PDF output.
Shape: install [librsvg](https://formulae.brew.sh/formula/librsvg) with Homebrew on the Mac runner and check rsvg-convert before keychain setup. Extend the workflow test to require setup before credentials. Smoke-test both real icon formats locally. Document the prerequisite.
State: runner only. Homebrew supplies the converter version from its current formula. Skip the automatic update. No new cache, credential or permission. No changes to triggers, Windows, publication or the signing approval boundary.
Deletes: remove the implicit dependency on the runner image supplying the converter.
Behavior: fail early if the converter is unavailable. Keep the existing icon renderer and release commands.
Net lines: estimated +18 / -0 excluding this record.
Regression case: release-icon-prerequisite

**D31 · M14b · Select the hosted compilers**

[Rehearsal three](https://github.com/eric-edouard/life/actions/runs/49064391806) passed icon setup and keychain creation, then failed running Go for messaging bridges. Cleanup succeeded. Attestation, publication and Windows were skipped. The [exact runner image](https://github.com/actions/runner-images/blob/macos-15-arm64/20261207.0585/images/macos/macos-15-arm64-Readme.md) caches Go but defaults to Xcode 16.4. The mac, voice-quiet and LifeWire manifests require Swift tools 6.2.

## Debt plan for the release toolchain

Size: medium
Risk: strict (release workflow)
Signed: codex/gpt-6.3-astra (effort: medium), thread: CI speedup
Inventory: .github/workflows/release.yml:30, scripts/packaging/bundled-tools.ts:205, app.ts:199, helper.ts:106, scripts/release/release.ts:136, scripts/gates/script-helpers.test.ts:237 and docs/releasing.md:74. Traced build subprocesses, Go and C compiler discovery, Swift manifests and signing tools.
Shape: select the image's Xcode 26.3 through job DEVELOPER_DIR and Go 1.27.4 through SHA-pinned actions/setup-go with dependency caching off. The pinned Mautrix modules request go1.27.4. Set GOTOOLCHAIN=local and verify the version so the compiler cannot switch during signing. Extend pre-keychain setup to check compiler and packaging commands, resolve notarization tools and parse both Swift roots plus LifeWire. Test workflow ordering and run the portable part locally. Document prerequisites.
State: ephemeral Mac runner only. No changes to privileges, credentials, approvals, triggers, Windows or publication.
Deletes: replace the icon-only setup and implicit compiler defaults with one toolchain preflight.
Behavior: diagnose missing prerequisites before signing credentials load. A fresh manual rehearsal on reviewed main still needs owner approval.
Net lines: estimated +38 / -8 excluding the plan.
Regression case: release-toolchain

**D32 · M14b · Swift release compiler recovery**

[Rehearsal four](https://github.com/eric-edouard/life/actions/runs/49065503312) passed toolchain validation and keychain setup. Xcode 26.3 could not type-check the notification draft expression at OwnerRequestNotification.swift:277. Cleanup succeeded. Windows, attestation and publication were skipped. The earlier approval covered that run only. After a failed rehearsal, continue the authorized repair and review through the next protected run. Stop at the deployment approval or a concrete blocker.

## Debt plan for notification draft compilation

Size: medium
Risk: normal (formatting implementation, no copy or action changes)
Signed: codex/gpt-6.3-astra (effort: medium), thread: CI speedup
Inventory: LifeWire OwnerRequestNotification.drafted and its caller, DraftReadyNotification.words, Kit QuotedFileTests and the shared owner request fixtures.
Shape: append concrete strings in display order. Exercise the public notification path with a quoted draft and check the entire body.
State: no shared state, transport, send or storage changes.
Deletes: replace the long mixed-type expression with concrete rows and a separate optional detail group.
Behavior: preserve bubbles, files, quote fallback, reactions, mentions and mail fields. Check local Swift tests, then the approved hosted build for compiler compatibility.
Net lines: estimated +32 / -14 excluding this record.
Regression case: notification-draft-release-compiler

**D33 · M14b · Required repair during verification**

The D32 check failed at load 32. The publication recovery group exceeded 30 seconds and two signal tests exceeded 10 seconds waiting for a marker. All passed twice alone. Follow [the existing flake rule](../docs/builders.md) and [tracker](https://github.com/eric-edouard/life/issues/3004) in this push. No timeout increases, waivers or dropped scenarios.

## Debt plan for the verification repair

Size: medium
Risk: strict (test selection)
Signed: codex/gpt-6.3-astra (effort: medium), thread: CI speedup
Inventory: publication-recovery.test.ts and publication_test.py, scripts/gates/check-runner-cleanup.test.ts and check-runner-fixture.ts, check-scope.ts and its test. Searched both old filenames and traced the signal, slow-step, publication and scope paths.
Shape: retire both failing test files. Keep the interrupted Git push and reconciliation real. Separate it from guard, outside advance and landing assertions, reducing repeated process setup. Exercise actual runner cancellation in a minimal fixture with only the required steps, publish the temp path before readiness, and always reap the runner on failure. Keep sibling failure and both detached child cases. Update every affected test edge and assertion.
State: disposable fixtures only. No changes to production runtime, approval, timeouts, enforcement or the publication commands.
Deletes: remove both flaky wrappers, unnecessary work in the fixture and duplicated assertions. Keep named regressions and real process checks.
Behavior: retain early branch coverage of every affected gate. Run focused cases before the scoped check, then the reviewed landing.
Acceptance: under five seconds per replacement file alone, plus the landing repetitions. Wait on process readiness or exit.
Net lines: target no growth in fixture code.
Regression case: publication-turn-recovery

**D34 · M14b · Landing findings**

Use a neutral fictional sender for the notification test. Replaying the previous publication test paths in memory restored every prior naming fingerprint. Refresh only the unrelated-domain fingerprint for the replacement paths. No classifier or exception changes.

The next gate measured 6.1 s and 5.6 s for the combined signal and platform files. Apply D33's isolation per child process. Keep all five scenarios, share their test edges in one list, and preserve timeouts and full landing repeats.

**D35 · M14b · 2026-12-13 · Automatic rehearsal signing**

The owner authorized removing the reviewer from `release-manual` only. GitHub confirmed branch `main` only for rehearsals and owner approval for `v*` tags, with administrator bypass disabled and seven secrets in each environment. This supersedes D20 for rehearsals. A workflow on main can now use rehearsal credentials without a second approval. Keep strict workflow review. Restore the required reviewer on `release-manual` to roll back.

[PR #3142](https://github.com/eric-edouard/life/pull/3142) passed the full gate. After the rebase GitHub briefly returned the previous PR head. The door refused it, then reused the verified tree after the remote refs agreed. [The next rehearsal](https://github.com/eric-edouard/life/actions/runs/49076684772) was approved before this settings change.
