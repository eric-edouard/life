# What today's gates still miss: review findings against `origin/main` (e3190e626, 12 Dec 2026)

Read-only research. All counts are approximate. Two units differ: **Grok** counts findings by keyword (about 1,930, first
match wins, upper bounds for the loose groups); **Sonnet** counts PRs plus issues that touch a group (about 877 records plus
60 unclassifiable bundles, overlapping, "±25%"). Neither is truth, so the table gives both. Labels come from opening the
gates, not from the group files.

## 0. Gate facts I verified (and two claims in the group files that are wrong or thin)

- **The old linter**: `preset: all` plus every nursery rule at `error` (the old lint config), held by the old lint baseline
  (252 file+rule keys, about 82k existing findings; any rise fails, `bun scripts/gates/shrink-baselines.ts` shrinks).
  Includes `noFloatingPromises`, `noMisusedPromises`, `useAwaitThenable`, `noAwaitInLoops` (4 left), `noUnsafeTypeAssertion`,
  `useStrictBooleanExpressions`, `noExcessiveLinesPerFile` (800), `noExcessiveLinesPerFunction`, `noUnused*`, `useNamedCaptureGroup`,
  `useExplicitType`. 18 Grit rules in the lint rules folder (fixtures in the lint rule fixtures, one "bad" per rule).
- **Fallow** (`.fallowrc.json`, `rules/fallow/life.json`): zones and boundaries, unused exports (type-aware), complexity ceilings
  (cyclomatic 20, cognitive 25, CRAP 350), suppression ratchet, pure/clock/SQL policy rules. `check:dupes` is an exact fingerprint
  inventory of clones "spanning directories" (`docs/health/gates.md`), so a clone inside one folder is not obviously covered.
- **Swift**: 22 ast-grep rules in `rules/swift/`, SwiftLint baseline, Periphery (Kit, LifeWire, Mac, iPhone), `swift-ceilings.json`.
- **scripts/gates/** (91 test files): `baselines.test.ts` (`risesOf`: nothing rises against the merge base; "a new fallow or the old linter
  allowance needs its `exemptions.json` row", so a row is self-serve), `real-time-in-tests.test.ts` (regex on
  `Bun.sleep|setTimeout|setInterval|watch(|performance.now|Date.now|Bun.serve`, per-file CAPS), `flaky-tests.ts` (new test file
  10x, edited 3x on a landing), `whole-reads.test.ts` (hand lists `WHOLE`, `REQUIRED_BOUND_MIN_ARGS`), `query-plans`,
  `source-query-plans`, `voice-query-plans` (SCAN only), `bounded-caches.test.ts` (in-memory Map/Set only), `test-only-exports.test.ts`,
  `shared-helpers.test.ts` (hash, `DAY` only), `instructions-paths.test.ts` (paths, `bun run` scripts, folder table; **no
  glossary or identifier check**, no code comments), `behaviour-baseline.test.ts` + `approved-drift.json` (constants, prompts,
  refusals), `refusal-carriers`, `prompts-in-code`, `what-leaves`, `imports`, `layer-homes`, `zones-and-cycles`, `tool-files`,
  `wire-fixtures`, `ask-coverage`, `decision-preview-parity`, `swift-enums`, `relay-wire`, `inline-regression-cases`.
- **Merge door** (`scripts/doors/merge-pr.ts`, `checkPrForMerge`): verdict on the head, issue refs, closing refs, deferral
  bullets each need a tracker. It has **no** check that a `Regression case:` id is in `inline-regression-cases.json`, and no gate
  requires a production diff to carry a test (grep of `check.ts`, `check-scope.ts`, hooks: nothing).
- **Wrong in the Grok file**: "`line-caps.test.ts` fails a non-test file over its ceiling". `line-caps.json` holds 3 matter
  prefixes (exact totals). The per-file 800 cap is the old linter `noExcessiveLinesPerFile` + the baseline. The outcome is the same
  (CAUGHT NOW), the gate name is not.
- **Thin in the Sonnet file**: "add a GRIT for `await read*()` in a loop". The old linter `noAwaitInLoops` already errors on every
  `await` in a loop, ratcheted. N+1 reads in loops are CAUGHT NOW; what slips is a poll that reads the same big thing per tick.

## 1. Merged groups, labelled against today's gates

Labels: **CAUGHT** a gate refuses the same shape on the next PR; **PARTLY** a gate refuses one form; **MISSED** no gate looks.
"Mech?" = could a rule see it (G gate, R grit/ast-grep, J judgment only).

| # | Group | Grok | Sonnet | Label | Gate (or what slips) | Mech? |
|--:|---|--:|--:|---|---|---|
| 1 | One-off behavior, edge case, wrong precedence in one feature | 1315 | ~190 | MISSED | nothing syntactic. Disagreement is the bucket: Grok's is the residual of keyword matching (68%), Sonnet's split-out groups (1, 4, 12, 15, 21 below) give ~48% of records | J |
| 2 | Lifecycle, race, cancel, stale write, generation fence | 69 | ~115 | PARTLY | The old linter `noFloatingPromises`, `noMisusedPromises`, `useAwaitThenable`, `ts-no-async-interval.grit`. Ordering bugs (stamp before await, supersede, stop racing start) slip | J |
| 3 | Wrong population, filter, window, pagination bound | 54 | in 1 | MISSED | `whole-reads`/query-plans see unbounded, not a wrong predicate or a page that drops ties | J |
| 4 | Missing, weak or vacuous regression test | 70 | ~125 | MISSED | `inline-regression-cases` only keeps already-listed ids named; merge door skips the `Regression case:` ledger check; no "diff touches a test" or "test fails on base" gate | G |
| 5 | Stale doc, comment, glossary, doc path | 53 | ~115 | PARTLY | `instructions-paths` (instruction files only, paths/scripts); Swift `no-retired-glossary-symbols`. Identifiers, zone names, routes, env flags, comment paths, orphan JSDoc slip | G/R + J prose |
| 6 | Duplicate helper, second copy, mirrored rule, hand-kept parallel list | 51 | ~110 | PARTLY | `check:dupes` (cross-directory text clones), `shared-helpers` (hash, `DAY`). Same rule in two languages or two lists slips | G (pairs) + J |
| 7 | Flaky or wall-clock test | 50 | ~55 | CAUGHT (mostly) | `real-time-in-tests` + CAPS, `flaky-tests` 10x/3x. Slips: a fixed timeout literal or child-start budget with no `sleep` call | R |
| 8 | Dead code, unused symbol, test-only export | 49 | ~90 | CAUGHT (mostly) | The old linter `noUnused*`, Fallow unused exports, `test-only-exports`, Periphery, `retiring.json`. Slips: dead option property, dead constant, dead branch only a gate runs | J |
| 9 | Wire, fixture, client decode, cross-platform drift | 47 | ~90 | PARTLY | `wire-fixtures`, `ask-coverage`, `decision-preview-parity`, `swift-enums`, `relay-wire`. Android is parked (10 Dec). Phone `LifeRef` grammar vs `refs.ts`, renames across Swift/Kotlin slip | G |
| 10 | What a person sees (copy, card, a11y, layout, Reduce Motion) | 34 | ~160 (UI) | PARTLY | `ui-copy`, `design-system`, `brand`, `thread-covers`, ast-grep `no-raw-spacing-color-font` (now with nested-expression fixtures), `no-fixed-height-or-single-line`. No rule for `withAnimation`/`.animation` outside `Motion.swift`; layout is judgment | R + J |
| 11 | Baseline, cap, gate count that can rise; gate blind spots | 28 | ~20 | CAUGHT for rises, PARTLY for blind spots | `baselines.test.ts` `risesOf`, `exemptions.test.ts`. Slips: hand-listed inventories (`whole-reads`), rules vacuous in one syntactic form (`ts-no-async-xOf`, #3070, still open), exemption rows added to widen a zone (PR #3074) | G |
| 12 | Unbounded read, full scan, per-poll or per-tick re-read | 24 | ~85 | PARTLY | `whole-reads` (hand list), 3 query-plan gates (SCAN only; `SEARCH ... USING INDEX x (status=?)` passes), `bounded-caches` (Map/Set), `noAwaitInLoops`. JSONL log reads, per-poll people reads, on-disk caches slip | G + J |
| 13 | File over the 800-line cap | 21 | ~35 | CAUGHT | The old linter `noExcessiveLinesPerFile` 800 + baseline; Swift `swift-ceilings.json`, `APPLE_TARGET_LIMITS` | n/a |
| 14 | Privacy, scrub, "this read is wider than the privacy line" | 12 | in 10 | PARTLY | `what-leaves` (new host), `scrub-check`. A wider read of his data is judgment | J |
| 15 | Silent or invisible failure (skipped row, dropped field, `try?`) | 11 | in 1 | PARTLY | `ts-no-silent-catch.grit` (promise `.catch` only), `noEmptyBlockStatements`, Swift `no-try-optional` (ratchet). A row skipped with no log slips | J |
| 16 | Wrong layer, folder or file home | 9 | in 6 | CAUGHT for imports | Fallow zones, `imports`, `layer-homes`, `zones-and-cycles`, `tool-files`. "This type belongs elsewhere" is judgment | J |
| 17 | Prompt text, owner pronoun, model/eval behavior | 8 | ~20 | PARTLY | `prompts-in-code`, 2 Grit rules, prompt receipts (`prompts/rechecks`), `model-stage-reruns`. Recall/eval results need the eval | J |
| 18 | Lock timeout, lost cross-process write | 6 | in 2 | MISSED | no rule; most hits are one site each | J |
| 19 | Security, origin, traversal, send door | 5 | ~35 | PARTLY | `ts-send-door-signature.grit`, `door-policy`, `provider-imports`, `plugin-boundary`, `timingSafeEqual` import gate. The check itself done wrong (`..`, loopback, stale-check bypass) is logic | J |
| 20 | ISO instant compared or sliced as a string, UTC day | 4 | ~30 | PARTLY | `ts-no-epoch-date.grit`, `imports` UTC-day regex, Swift `no-ambient-now`. No rule for `<`/`localeCompare` on instants. My spot check: real count 5-8, Grok is nearer (see section 2) | R |
| 21 | Regression-case id or PR text wrong (debt plan, not-done tracker, ledger) | 4 | ~20 | PARTLY | merge door catches missing verdict, tracker, `## Not done` bullets (PRs #3058, #3068 were predicted by their reviewers); the id-in-ledger check is missing | G |
| 22 | String thrown where a typed refusal belongs | 4 | in 17 | CAUGHT | `refusal-carriers.test.ts`; `UNTYPED_REFUSALS` gone in #3041 | n/a |
| 23 | Raw style value, brand token | 3 | in 10 | CAUGHT | ast-grep `no-raw-spacing-color-font` ratchet "including nested expressions", rejection fixtures for ternaries and modifiers (the #3006 hole is closed per `gates.md`) | n/a |
| 24 | Migration, schema, index version, sqlite rebuild | 2 | ~50 | PARTLY | `ts-no-raw-pragma-user-version.grit`, `retiring.json`, `behaviour-baseline` (constant values), store-step tests. "Fold or SCHEMA changed, `INDEX_VERSION` not bumped" is not seen (PR #3079) | G + J |
| 25 | Deletion or privacy cascade (a reader forgets `deleted`) | spread | ~40 | MISSED | `memory-guard`, `memory-writers`, `memory-folds` cover writers and folds, not readers | G (registry) |
| 26 | Caller or sibling not updated; rename left an alias | spread | ~60+45 | PARTLY | `names`, `tool-names`, `source-names`, `retiring.json`, `useExhaustiveSwitchCases`. A repo symbol re-exported `as old` slips | R + J |
| 27 | Found late by the full check (lint, format, baseline, rebase) | none | ~50 | CAUGHT | `bun run check` / pre-push already refuse it; the review ran on a head that had not passed. Process, not a rule | n/a |
| 28 | Test hygiene: temp dir not removed, spy not restored, hand-kept count | in 7 | ~30 | PARTLY | The old linter `useDisposables`, `useSpyOn`, `noTestHooks`; no `mkdtemp`-without-`rm` or spy-restore rule | R (low value) |
| 29 | Generic "later items" bundles (fast mode, 20-25 Nov) | in 1 | ~60 | n/a | mode retired; not classifiable | n/a |

Disagreements on counts, with the spot checks (2-3 refs each, in `reviews.md` and `debt-issues.md`):

- **Docs (53 vs 115)**: #3026 (voice doc "still documents the removed `GET /capabilities`") real; #3027 ("stale Voice-relative paths in
  comments and three wrong doc paths", tracked) real, and it proves comments are uncovered; #2964's doc-comment-on-wrong-declaration
  is a Compound lesson. Sonnet counts Compound-line advice as a hit, Grok counts only findings. Merged: ~70 (range 53-115).
- **Instants (4 vs 30)**: real findings are #1941, #2246 (round 2) and #2608's proposed widening; #2398 and #2674 (Sonnet refs) are not
  about instants. Grok is right: ~5-8.
- **Unbounded reads (24 vs 85)**: #2261, #2516/#2569 (per-poll `readPeople`), #2712 are real; Sonnet also folds in the per-tick and cache
  groups. Mine, by finding text: ~22 PRs + ~24 issues, so ~45.
- **Dead code (49 vs 90)**: #2907 is deliberate scaffolding "delete if #2881 closes with none" (tracked, not a miss); #2076, #1934 real.
  Sonnet includes "delete once it has run" lines. Merged ~65.
- **Missing test (70 vs 125)**: strict reading of PR text gives only ~8 PRs, but ~53 issues mention untested areas (bundles).
- **Duplicates (51 vs 110)**: #1932, #2501 real; Sonnet also counts "mirror" pairs and renames. Merged ~75.

## 2. Ground truth: the 34 PRs merged on 11 Dec (#3039 to #3081)

No PR in `reviews.md` is dated 12 Dec. There are 34 on 11 Dec (the "~34" in the brief), 20 with at least one Fix-now, Tracked
or Debt-added item, 14 clean (#3047, #3048, #3049, #3052, #3054, #3059, #3063, #3064, #3065, #3066, #3075, #3077, #3080, #3081;
#3052 and #3081 carry only nits). Several of the 34 are the gating PRs themselves (#3061, #3063, #3064, #3066, #3068, #3069), so
"the gates of their day" were those of 10 Dec to mid 11 Dec; today's main contains all of them.

Labels re-checked against main now. F = finding. "src" = Fix now (FN), tracked issue (TR), or debt added (DA).

| F | PR | Finding (short) | Group | src | Today's gate | Mech? |
|--:|---|---|---|---|---|---|
| 1 | 3039 | glossary "matter index" row still says "due watches", "a `meta` row" | 5 | FN | MISSED: no glossary phrase/identifier check | G |
| 2 | 3039 | second copy of the actionable-step rule (`ACTIONABLE`/`isActionable`, LIFE-325) | 6 | TR | PARTLY: sits in `fallow-dupes-baseline.json` as a known clone, not a new rise | J |
| 3 | 3039 | `keepNewer` option of `openProjection` has no production caller (LIFE-328) | 8 | TR | MISSED: Fallow sees exports, not option properties | J |
| 4 | 3039 | busy error after the append reported as "nothing written" (LIFE-329, unreachable today) | 2 | TR | MISSED | J |
| 5 | 3040 | hand-kept count `REAL_WATCH_CASES = 4` in test module state (LIFE-330) | 28 | TR | MISSED | J |
| 6 | 3041 | guard's malformed 200 pinned by no test | 4 | FN | MISSED | G |
| 7 | 3041 | oversize `/mcp` (413) test left the route | 4 | FN | MISSED | G |
| 8 | 3042 | `reconcileDesk` clears matter watches it does not own on every start | 2 | FN | MISSED | J |
| 9 | 3042 | a first turn that never began clears the watch; comment at `assignment-writes.ts:187` now wrong | 2/5 | FN | MISSED | J |
| 10 | 3042 | missing table no longer made on open; preempted compaction drops its spend (LIFE-331) | 2 | TR | MISSED | J |
| 11 | 3043 | style refresh turned the job card red (30 min timeout missing) | 1 | FN | MISSED | J |
| 12 | 3043 | `JOB_TIMEOUTS` is a second hand-kept list of job names (LIFE-334) | 6 | TR | MISSED | G |
| 13 | 3043 | healthy minute jobs write at each start and end, ~30,000 writes a day (LIFE-334) | 12 | TR | MISSED | J |
| 14 | 3043 | bridge removal and QR drawing are domain work in the CLI adapter (LIFE-332) | 16 | TR | PARTLY: Commander import and Command-typed params ratchet, domain work not | J |
| 15 | 3044 | an inherited past deadline refuses the whole matter action | 1 | FN | MISSED (strict path) | J |
| 16 | 3044 | a default look every 15 min in the last day, each a model call | 1 | FN | MISSED | J |
| 17 | 3045 | spend of a cut compaction (strict path `turn-writes.ts`) asserted by no test | 4 | FN | MISSED | G |
| 18 | 3045 | three lint findings the push gate refuses (format, unnamed capture group, untyped const) | 27 | FN | CAUGHT: pre-push / `bun run check` (the old linter, `useNamedCaptureGroup`, `useExplicitType`) | n/a |
| 19 | 3045 | `openDeskHelper` park path has no test (LIFE-335) | 4 | TR | MISSED | G |
| 20 | 3046 | `const Icon`: PascalCase name for a folder path used once | 28 | FN | MISSED (the old linter's default naming allows PascalCase consts; I did not run the repo's config on it) | J |
| 21 | 3046 | build cache never prunes old bridge and git binaries, ~205 MB per ref (LIFE-336) | 12 | TR | MISSED: `bounded-caches` is Map/Set only | J |
| 22 | 3050 | `docs/operations.md:314` and a comment still give the picture index without `handles` | 5 | FN | MISSED | G |
| 23 | 3050 | `GUARDED_FOLDERS` is a second list beside each source's own declaration; direct touches bypass it (LIFE-339) | 6 | TR | MISSED (Swift has `no-default-file-manager`, TS nothing) | G |
| 24 | 3055 | `2 * DAY` phone bound repeats `MAX_CALL` in `bridged-reads.ts` | 6 | FN | PARTLY: `noMagicNumbers` may flag the literal, not the shared rule | J |
| 25 | 3055 | `UNPLANNED` is an empty array still declared and filtered on | 8 | FN | MISSED: it is "used" | J |
| 26 | 3055 | `newestScreen` opens the archive twice, IIFE around an open db | 12 | FN | MISSED | J |
| 27 | 3055 | 5 stale the old linter baseline counts | 11 | FN | CAUGHT: `baselines-shrink` demands exact counts | n/a |
| 28 | 3056 | `isOwnerRead` hides an absent owner persona's rebuild for up to a week | 1 | FN | MISSED | J |
| 29 | 3056 | `macDialer.stream` `catch` deletes a concurrent visitor's connection | 2 | FN | MISSED | J |
| 30 | 3057 | whole-read ratchet no longer counts the pages' full fallback (`readObservationRows` exported) | 11 | FN | PARTLY: fixed (`readKeptObservationRows` is in `WHOLE`), but the inventory is still a hand list | G |
| 31 | 3058 | helper-thread notices between turns hit the parent's compaction and `lastThreadTotal` | 2 | FN | MISSED (strict path) | J |
| 32 | 3058 | `answeredCorrectionActsGen` drops older history when a page boundary ties | 3 | FN | MISSED | J |
| 33 | 3058 | `desk-store` -> `desk-reads` left in `architecture.md:229`; deleted glob in `health/map.json:198` | 5 | FN | MISSED for the doc name | G |
| 34 | 3058 | PR body `## Not done here (tracked)` heading and tracker per bullet | 21 | FN | CAUGHT: merge door `checkDeferrals` | n/a |
| 35 | 3060 | read-time void can void a winning answer in flight (strict send path) | 2 | FN | MISSED | J |
| 36 | 3060 | `takeMattersHeAnswered` throws on a busy index after `Answered` is written, aborting the send | 2 | FN | MISSED | J |
| 37 | 3060 | `pollDecisions` still reads `agentQuestionsNow` (LIFE-348) | 12 | TR | PARTLY: counted by `whole-reads` (`agentQuestionsNow` is in `WHOLE`), baselined, so known | n/a |
| 38 | 3060 | `expandBySameChat` takes `min(first_seq)` across all open chats (LIFE-349) | 3 | TR | MISSED | J |
| 39 | 3061 | 7 I/O files inside `core-pure`; `core-pure -> core-io` allowed | 11 | FN | PARTLY: fixed with `Bun.spawn` ban and rejecting fixtures; a zone's file list stays hand-made | G |
| 40 | 3068 | `withoutNewSwiftRules` drops any non-`swift-` key from the rise check | 11 | FN | CAUGHT: fix-1 added rejecting cases (`swift-new-ast-rule`) | n/a |
| 41 | 3068 | PR body `## Not done` bullets lack `#3067` | 21 | FN | CAUGHT: merge door `ISSUE_REF` | n/a |
| 42 | 3069 | `ts-no-async-xOf.grit` misses async functions with an explicit return type (#3070) | 11 | TR | MISSED: pattern unchanged on main, fixture has the no-return-type form only | G |
| 43 | 3074 | gate weakened: 6 fallow allowances, 6 exemption rows, an `imports` carve-out to host moved tests | 11 | FN | PARTLY: the gate wants an exemptions row, the author supplied it, a reviewer refused | J |
| 44 | 3074 | `matrixEventJsonSchema` defined identically in two files of one folder | 6 | FN | PARTLY: dupes gate is cross-directory | G |
| 45 | 3074 | `AGENTS_SECTION` has two unsynced copies (plugin vs `wire/`) | 6 | FN | MISSED | G |
| 46 | 3078 | Instagram matching scanned the whole archive per chat (round 1, fixed) | 12 | FN | PARTLY: `source-query-plans` runs listed readers only | J |
| 47 | 3078 | unused forward `afterId` carried through four signatures (round 1, fixed) | 8 | FN | PARTLY: `noUnusedFunctionParameters` skips a parameter that is passed on | J |
| 48 | 3078 | unknown-argument check in two places (round 1, fixed) | 6 | FN | MISSED | J |
| 49 | 3079 | fold change (`APPLY.watch`) without bumping `INDEX_VERSION` 16 -> 17; stale `watch.since` after upgrade | 24 | FN | MISSED: `behaviour-baseline` compares constant values, not "fold changed" | G |
| 50 | 3079 | `readArrivalMatters` third `OR` branch scans every closed matter via a weak index | 12 | FN | MISSED: found by hand with `EXPLAIN QUERY PLAN`; the gates ban `SCAN` only | J |
| 51 | 3079 | orphaned JSDoc at end of `matter-filter.ts` after an export was deleted | 5 | FN | MISSED | R |

Tally of the 51 (the #3077 fix-1/fix-2 and #3043 rounds 1-2 items are not in the text and not counted; #3052's two nits and
#3081's notes are left out):

- **CAUGHT NOW: 5** (#18, 27, 34, 40, 41): 10%. All five are "the review ran before the gate", not a hole.
- **PARTLY: 10** (#2, 14, 24, 30, 37, 39, 43, 44, 46, 47): 20%. 6 judgment, 3 gate-shaped, 1 known baselined item.
- **MISSED: 36**: 70%. 13 are mechanical with a new rule or gate (#1, 6, 7, 12, 17, 19, 22, 23, 33, 42, 45, 49 = gate; #51 = grit);
  23 are judgment (behavior, race, lifecycle, ties, cost, nits).
- Judgment, MISSED + PARTLY: 29 of 51 (57%).
- Strict paths (`desk/`, `memory/matters`, `memory/decisions`, send paths): #8, 9, 10, 15, 16, 17, 31, 35, 36, 38, 49 = 11 of 51,
  all MISSED. 9 of the 11 are judgment; the other two are a missing test (#17) and the `INDEX_VERSION` bump (#49).

## 3. Ranked shortlist: new rules for MISSED and PARTLY groups

Estimated findings = a mix of the two historic counts (Grok/Sonnet, caught share only) and the 51 above. "Hist" is of ~1,930
(Grok scale). Order is value per effort. None of these is run; false-positive notes are guesses.

| R | Rule | Type | Hist | Post-11-Dec (of 51) | Cost / false-positive risk |
|--:|---|---|--:|--:|---|
| 0 | **Process**: start the independent review only on a head where `bun run check` passed, after the rebase | process | 40-50 PR records (Sonnet group 10) | 2 (#18, 27) | free; removes the cheapest findings |
| 1 | **docs-resolve**: every backticked identifier, zone, route, env flag, `path:line` in `docs/glossary.md`, `docs/architecture.md`, `.claude/rules/*`, `docs/operations.md`, `docs/health/map.json` and `// path` comments resolves by `git grep -wF`; allow `<!-- ignore -->` | GATE (extend `instructions-paths.test.ts`) | 25-55 | 4 (#1, 22, 33, + #9 comment) | moderate; prose examples are the false positives. Reviewers asked for this in #3014, #3026, #3027 |
| 2 | **Test for the fix**: (a) merge door refuses a `Regression case:` id absent from `inline-regression-cases.json` or from a test in the diff; (b) a diff touching a strict path with no test diff fails; (c) heavy, optional: run the PR's tests on base source, at least one must fail | GATE | 30-45 | 4 (#6, 7, 17, 19; (a)+(b) catch ~1, (c) ~2) | (a)(b) cheap; (c) one extra test run; Swift needs its own |
| 3 | **Mirror pins and derived lists**: one registry of pairs (job names vs `JOB_TIMEOUTS`, `GUARDED_FOLDERS` vs source declarations, `AGENTS_SECTION` x2, Swift/TS rules); prefer `satisfies Record<Kind, ...>` so the compiler pins it | GATE + code | 35-60 | 4 (#12, 23, 45, 24) | registry filled once (~15 pairs); stops repeats, cannot find a new copy |
| 4 | **Gate the gates**: each Grit rule's fixture list gets one bad case per syntactic form (explicit return type, arrow, method); `whole-reads` inventory derived from exported SQL readers, not hand-listed; a new fallow zone must forbid one edge its parent allows | GATE | 5-10 | 4 (#30, 39, 42, 43) | cheap; fixes #3070 |
| 5 | **`INDEX_VERSION` follows the fold**: record a hash of `foldMatterEvents` + `SCHEMA` text beside `INDEX_VERSION` (like `approved-drift.json`); mismatch fails unless the version moved | GATE | 2-4 | 1 (#49) | cheap; strict path, a silent stale index is the worst case here |
| 6 | **Orphan comment**: a comment that is the last node of a file, or two JSDoc blocks in a row | GRIT/script | 5-10 | 1 (#51) | The old linter Grit comment matching is limited, may need a script; license headers and `@ts-` pragmas are the false positives |
| 7 | **Deletion-reader matrix**: every exported reader that returns recorded content gets a standard fixture (an item, then a `deleted` correction) and must hide it; a new reader without a row fails | GATE | 30-40 | 0 | needs a generated registry; high value for the invariant, but 0 of the 51 |
| 8 | **Instants**: `<`, `>`, `localeCompare`, `.slice(0, 10)` on fields named `at`, `*At`, `since`, `until`, `*Iso` | GRIT | 5-8 | 0 | medium false positives on numeric `at`; scope to files importing the ISO helpers |
| 9 | **Test timeouts**: a numeric literal of 1000 or more passed as `timeout`, `deadline`, `within` or `waitFor` in `*.test.ts` | GRIT | 15-25 (process-start budgets, the open half of group 7) | 0 | moderate; allow-list for per-test `{ timeout }` options |
| 10 | **Swift**: `withAnimation(`/`.animation(` outside `Motion.swift`; reads outside a `PairingTarget` type | ast-grep | 5-15 | 0 | previews and tests exempt |
| 11 | **Aliases**: `import { a as b }` of a repo symbol | GRIT | 2-5 | 0 | low |
| 12 | **Test hygiene**: `mkdtemp` with no `rm`, `spyOn` with no restore | GRIT (text) | 10-20 | 0 (#5 not covered) | text heuristic, low volume |

Rank by combined evidence: 0, 1, 2, 3, 4, 5. Rules 6-12 are each under ~10 historic findings or have 0 post-11-Dec hits; add them
only if the owner wants the last few percent. Left off on purpose: a pronoun lint ("himself" is an ordinary word), an
empty-catch extension (the silent findings are skipped rows), a lock-timeout Grit (6 findings, one site each), a plan-quality
gate for #50 (needs a measured 10-year fixture, so it stays a reviewer's `EXPLAIN QUERY PLAN`).

## 4. Share missed, and what a slimmer review must still read

On Grok's scale (~1,930 findings) about **78%** are judgment only (the one-off bucket 68%, lifecycle, wrong filter, generation
fences, privacy reads, silent skips, security logic), about **10-12%** are shapes the gates now refuse outright (line cap, dead
exports, flaky timing, baselines, typed refusals, style tokens, layer imports, most of the lint/format found late), and about
**10-12%** are mechanical but still open (tests, docs, mirrors, wire drift, unbounded reads, instants, migration version). On
Sonnet's scale (records, overlapping) the same split reads 20% / 25% / ~48%. The post-11-Dec ground truth is the stricter
read: of 51 findings, **5 (10%)** would be caught now, **10 (20%)** partly, **36 (70%)** missed, and 29 (57%) of all 51 are
judgment (missed or only partly caught). So today's gates miss or only half-catch **about 80-90% of findings by count**, and the five
cheap rules above (0 to 5) would move roughly **15-20 points** of that into "caught", not more: the rest is behavior. The
slimmer review must still read, on strict paths first (`desk/`, `memory/matters`, `memory/decisions`, send paths, store steps,
`prompts/`, `host/http/`): (1) lifecycle and ordering, meaning stop, steer, supersede, a write after an await, a second process
racing a first (group 2; 9 of the 11 strict-path findings are judgment); (2) what a changed rule does on the edge, such as an inherited
deadline, a tie at a page boundary, an absent persona (groups 1, 3); (3) the error path after something was persisted
(#36, #4); (4) whether a reader honours a deletion and whether a wider read breaches the privacy line (25, 14); (5) a
widened allowance or exemption (#43): the gate asks for a row, only a person asks whether the row is right; (6) what the phone
shows or does on an old build. Everything else in the table (docs, dead code, caps, baselines, timing, lint, tracker text) is
the gates' job once rules 1 to 5 are in, and a review that also ran on an unfinished head would drop out.

Caveats: no GRIT sketch above was run on the repo; the 51-finding list leaves out items the review text did not spell out (#3077
fix-1/fix-2, #3043 rounds 1-2); #20's naming verdict is from the old linter's default, not the repo's config; counts are ±25%.
