# Life debt burndown [IMPLEMENTING]

Created: 2026-12-12
Updated: 2026-12-13
Branch: t3/december-runtime-tests
Thread: 9a5c91ef-d0c0-48fb-91bd-44ad9fac2f24
Worktree: t3-d971031a-0a4265531b60cc0c

## Objective and current state

Ship the 71 issues indexed in #3106 against 879d58ee0. Each issue body and follow-up sets its acceptance tests. Only verified outcomes count. Review amended. Merged #3107, #3108, #3112, #3109, #3111, #3114, #3116, #3117, #3118, #3119, #3120 and #3121. 56 open, fifteen net closures since triage (#2998, #3070, #1603, #2963, #2932, #2884, #2784, #2786, #2798, #2791, #2486, #3000, #2878, #2879 and #3021), no new issues in the recount. Prioritize landing reviewed work, with the next batch prepared locally. D1 passed 46 focused tests on 6f3298bff. Combine with naming review because the same source affects 19 prompt receipts. Prioritize safety and December deadlines concurrently. At each group recount open, closed, new and outstanding proof against the initial 71.

## Decisions

D01 · 2026-12-12 · Owner. Aggressive batching, one shared review, separate production verdicts. High tier Astra 6.3, mechanical Hydrogen or Composer 2.5. Four builders including coordinator. Keep heavy checks serial. Split groups at risk or size seams and record PRs here. Direct eligible tooling only.
D02 · 2026-12-12 · Agent. Preserve stored data, require explicit migration, quota and external service approvals, never change live data for proof. Each builder inventories current callers and fixtures before edits. Open questions only when concrete approval is needed.

D03 · 2026-12-12 · Review. Start notifications immediately, split connector into three changes, reproduce spend against existing assignment totals and classify project databases consistently. G begins with the naming gate and exemption inventory. Each milestone owns its adjacent tests.

D04 · 2026-12-12 · Gate evidence. R ran 1,377 passing tests. Two files exceeded the 5 s standalone limit. Rehome all 37 checks and 157 assertions by behavior under #3004 in the same push. The clock already resets in test-desk setup. For #3070 a fixture-only change exposed 16 new findings, so pair it with a reviewed mechanical rename PR.

D05 · 2026-12-12 · Owner. Approved #2789 only. Add a matter ID to desk turns through a backed-up store step. Preserve totals for uncertain history. Keep future spending and approval cards on the matter at turn start. A synthetic assignment spent $2.50 on A and incorrectly retained that spend on B after re-point and database reopen. Split this migration from D to avoid concurrent edits in #3109. No live migration from a worktree.

D06 · 2026-12-12 · Agent. Limit new work to one landing and one review once the existing queue falls to two. The owner raised the backlog and pace, and did not require an empty queue. Land reviewed independent changes first, beginning with #3107 then #3108. Hold #3111 for corrected snapshots, unreadable companions and upload tests. Keep the required checks.

## Throughput review · 2026-12-12

D07 · Agent. #3107 took 38m46s from PR to merge. Five landing attempts consumed 250s running and 164s waiting. Two passing trees went stale. #3108 landed on the first run in 201s without queueing. Main changed twice during the earlier landings. Protect the short interval between final fetch and merge. A priority flag cannot freeze main.

- Keep one landing, one independently reviewed candidate or review in progress and one local batch. Open no more until there is room. A blocked review yields its place. No unrelated main pushes from this effort during a landing.
- #3113 merged. Keep spending and routing on hold through the client cost changes. Check prompt receipts before resuming D1 (#2789), D (#2985, #2847, #2848) and the first runtime tests (#2963, #2728, #2991). Clear the 12 Dec 24 exemptions in their owning batches alongside them.
- Before review confirm which acceptance criteria the PR can finish. Keep broad remaining proof visible. Prefer several complete fixes sharing a test suite over partial changes across features. Measure net open issues, new issues, removed exemptions and safety proofs separately from PRs.
- Check review formatting with the merge door before occupying the lane. At handoff fetch main, resolve overlaps, check only affected fixtures and stale baselines, run the required landing gate once on the final tree and merge immediately through the door. Do not repeat a passed gate for an unchanged tree. Return recurring gate failures to their owner once.
- Reuse each builder for fixes. Use mechanical models for edits with deterministic proof. Keep review briefs and return messages to scope, findings, evidence and head. Reforecast after three more merges. The initial 15 to 20 PR estimate is not a delivery commitment.

## Milestones

- [x] R Restore integrity · #3111 merged at 635676e6c. #1603 closed after 60 independent tests and 5,991 landing tests. Reproduced a rollback confined to the copy and a short zero-prefixed companion. Verify file stability across the copy and validate journal headers. D01 D02 D03 #1603 host/backups/{export,restore}.ts and export.test.ts. Reuse exclusive placement for project files, accept identical bytes, preserve competitors on races and roll back only own additions. Use one project-store rule across side files, inventory and staging. Preserve standalone SQLite uploads and unrelated companions as bytes while maintaining consistent WAL snapshots, journal handling and corrupt-store reporting. Test competing creation, identical retry, byte equality and active WAL. Blocked by: none.
- [x] M Deleted files · Landed #3107 at a31e64ed3. 71 open, no net change. #1375 remains for broader read simplification and conservative clip handling. D01 D02 D03 #1375 memory/units/{read-files,message-files}, corrections and downstream reads. One deletion-aware view, never send a deleted file for description even after version drift. Test prior descriptions, missing recordings, filtered outputs and redo rules. Blocked by: none.
- [ ] S Source reads · #3112 merged at b912b95ce and closed #2998. Keep #1642 and #2588 open for unresolved account and label behavior. D01 D02 D03 #2998 #1642 #2588 sources/mail, Gmail archive and junk closures. Reuse BoundedCache with eviction tests. Pin account refresh, quoted recipients, identity and label changes on fixtures before changing archive reads. Blocked by: none for cache, split archive shape changes pending approval.
- [ ] A Apple contracts · #3114 merged at af219338d. #2784 and #2786 closed after real Mac typing, paste, four fixtures and a whole Swift run. #3116 closed #2798 at d673ee7f6. #2888 needs an available iPhone simulator. D01 D02 D03 #2786 #2784 #2798 #2888 Mac SetupComponents, LifeAppWire tests, HTTP web-address fixtures, iOS DraftBlock and option tap tests. Decode real check/status/pick lines, bind visible normalized name, verify Skip and large type on device. Blocked by: no simulator listed for large type proof.
- [ ] G Tooling · #2932 closed with 11 passing runner tests. Eight exemptions already removed. Four more slow test removals under verification leave one due December 24 and 47 due December 31. Original file trigger, Codex watch, setup and Mac LLM tests passed alone in 0.43, 0.31, 4.36 and 4.38 seconds. Measured Claude, session start, waits and Pi alone at 6.49, 5.91, 5.08 and 6.38 seconds. Preserve 73 tests and 278 assertions, isolate Pi session ownership and wake recovery, and exercise timeouts without idle waits. The six resulting files passed alone in 2.08 to 3.70 seconds. All 73 test names and 278 assertions retained. #3109 merged at 614628004 and closed #3070. Generic declarations covered by a parser fixture. D01 D02 D03 #3070 #3004 #3005 #2983 #2932 the lint rules folder, scripts/gates, scripts/evals and run-step. Test explicit return annotations, reject baseline growth, prove orphan ownership before signaling, exercise capture and stub send. Remove only proven stale exemptions, rehome named cases. Blocked by: none.
- [ ] D1 Matter spending · D05 #2789 desk-reads/{desk-schema,desk-turn-reads}, desk/store/{store-step,turn-writes}, desk/decisions/spending-stop and adjacent tests. Prove legacy totals, fresh and upgraded schema parity, mid-turn reassignment, approvals, restart and switching back. Blocked by: none.
- [ ] D Agent routing · D01 D02 D03 D05 #2985 #2847 #2848 desk assignments, wakes, ledger, decisions, host/agents. Use existing session folder on resume without creation, share last-worker resolution, show one action. Test all paths and merge conflicts against #3105. Blocked by: reconcile overlapping edits.
- [ ] T Runtime stability · #2963 closed after verifying #2979 at one hour and one millisecond below. D01 D02 D03 #2728 #2991 #2963 #2142 desk runtime tests and decision-tools.test. Pin clock boundaries, isolate startup readiness under load, retain regressions. Retire overflow patch only with upstream proof. Blocked by: D for shared fixtures.
- [ ] N Notifications · #3108 landed at 961f1337f. Tap dates, expired offline answers and row identity covered. Outstanding server eligibility, Undo, UI and simulator proof. D01 D02 D03 #1867 #2694 #2151 #2224 iOS Kit ThreadAsks, Life thread and server thread reads. Test stale refresh ordering, draft identity, tap-time Later, offline expiry, settled reloads and simulator P1/U1. Blocked by: none for notification races, approval before new stored answer history.
- [ ] C1 Paging · D01 D02 D03 #3038 host/http, client list callers and five stores. Verify limit+1 reads via spies, four phone lists page before default limits. Blocked by: N for shared clients.
- [ ] C2 Registry · D01 D02 D03 #3038 core/write-allowlists and connector registry. Generate writes and verify Pi startup plus signatures. Blocked by: C1.
- [ ] C3 Card ownership · D01 D02 D03 #3038 scripts/gates card files. Reject unlisted file and render export in writer fixtures. Blocked by: approval for new gate file.
- [ ] C4 Actions · D01 D02 D03 #1285 #1427 decisions, Apify and handoff. Verify minimum cap, input wrapping and undo only by explicit intent. Blocked by: approval before new write powers.
- [ ] F Memory reads · #3117 closed #2791 at 9bc46baa8 after 6,011 tests. #2486 stream bounded point lookups through 30,000 hashes and compare both sides of the cutoff for identical rankings. #3118 and #3119 closed #2486 and #3000. #3021 skips historical decisions on watcher startup and reset, carries typed sign-in refusals, and keeps log labels bounded. #3121 closed #3021 at 4b0b145d1 with all five items verified. D01 D02 D03 #2791 #2419 #2486 #3021 #3000 memory/matters, search, desk/main-session, records. Pin people stamp before read, bound posted-card retrieval with result parity, compare vectors on copy, keep touched IDs and refusal classes, test schema coverage. Blocked by: D for shared agent work only.
- [ ] H Source lifecycle · D01 D02 D03 #2997 #1450 #1647 #1848 sources/matrix, host/messaging, watcher and backfill. Direct single-source calls, prove relink, failed-week progress and polling gaps with independent failing sources. Keep send preflight intact. Blocked by: S and D.
- [ ] V Phone and voice · D01 D02 D03 #1497 #1985 #3011 #3062 #3067 #3008 #3015 iOS onboarding, upload, Swift gates and tokens. Prove held-page ordering and prompt state, no visual drift, compile strictness and profile rendering. Preserve approved copy pending required wording review. Blocked by: A and N.
- [ ] P Host and relay · #3120 closed #2879 at 1bd57a075. D01 D02 D03 #3018 #3017 #2777 #1638 #3020 #2879 Mac supervisor, status, pairing and relay. Fixture-test command parity, refusal recovery and device revocation. Verify installed secrets before retirement, retain rollback column until rollout proof and migration approval. Reconcile #2927. Blocked by: A.
- [ ] W Windows and Android · #3120 closed #2878 after testing unknown, stopped and started states. Windows clicks simulated. D01 D02 D03 #2878 #2775 #2460 #2693 #2465 Windows setup/supervisor, compiled search and Android client tests. Prove tray routing, web address parity, actual process tree termination, packaged search and one device answer with test data. Blocked by: P for shared command wire.
- [ ] E Evaluation and matters · D01 D02 D03 #2898 #2524 #1749 #2881 #2872 scripts/evals, current health map and retirement checks. Test supported replay window, held-place fixture, record actual model scores and compare on copy. Preserve epic close door and independent family requirement. Blocked by: F, approval for expensive recomputation.
- [ ] L Lifecycle cleanup · D01 D02 D03 #2267 #2887 #2769 #2787 #2788 host/design, phone settings, store steps and Mac continuation. Preserve active design settings, confirm installed conversions and session proof before retiring code per #2666. Blocked by: N, P and rollout evidence.
- [ ] Q Workflow · #2884 closed, report tested on 14 days of GitHub records. D01 D02 D03 #2883 #2884 #2885 #2802 #2943 scripts/doors, tools/sweep.sh and check tooling. Prove provenance, safe reporting and cache invalidation with adversarial fixtures. No auto-reopening, unsafe skips or unrelated repository edits. Blocked by: G.
- [ ] Z Reconcile and verify · D01 D02 D03 Review every issue and regression against merged main, record residuals and required proof, update #3106 and independently verify delivery. Blocked by: all preceding groups.

## Resume

Read this plan, current issue evidence and open branches. Reconcile merged heads and outstanding proof before resuming. Keep the shared plan coordinator-owned.

## Debt plan

Size: big
Risk: strict (restore, deletion, agent actions, spending, pairing and storage)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Triage Debt Issues and Plan Burndown (9a5c91ef-d0c0-48fb-91bd-44ad9fac2f24)
Inventory: rg for renameSync, putNotes, isDb and keptFileLines found host/backups/restore.ts:114,401,485, export.ts:99,299 and memory/units/message-files.test.ts:98. Other paths and gates in milestones, exact inventory per PR.
Shape: use existing owners and fixture gates. Start with one exclusive project file placement rule and one deletion-aware read.
State: none planned without approval. Preserve backup format and stored data.
Deletes: repeated classification, duplicate reads and obsolete adapters only with coverage.
Behavior: preserve live database snapshots and identical-file restores. Refuse collisions. Prevent deleted content reprocessing. Each subsequent PR pins its behavior before changing it.
Net lines: initial restore estimate +100 / -35, refine per batch.
Regression case: restore-project-exclusive
