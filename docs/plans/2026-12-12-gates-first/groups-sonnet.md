# What reviewers caught in the last 2 months, grouped, and what a gate could catch

Author: research sub-agent (Sonnet). Read-only on the repo. Date of data: 20 Nov to 11 Dec 2026.

## How I counted (read this first, the numbers are approximate)

- Inputs read: all 477 "Debt verdict" sections in `reviews.md` and all 548 titles (plus bodies, sampled and keyword-checked) in `debt-issues.md`. I read every "Fixes after review", "Fix now", "Debt added", "Compound" and "Verified" line of the PRs (329 PRs have a real "Fixes after review" line; 148 have none) and every issue title.
- A "record" is one PR or one issue. One record often holds several findings, and one finding can fit two groups. So group counts overlap: they add up to more than the ~877 records (329 PRs with fixes + 548 issues). Shares below are "records touched / 877".
- Counts come from my reading plus keyword counts (`count.py`/`pr2.py` in `w/`, crude, over-count on words like "test" and "stale"). Treat each count as ±25%.
- About 60 issues are generic "leftovers / Later items" bundles (e.g. #984, #1043, #1146, #1493). They hold many mixed findings and could not be placed. They are listed as group 23.
- "Debt reduced" lines and "Compound" lines are the reviewers' own view of what a gate should have caught. I used them as evidence of catchability: ~120 PRs carry a Compound line, ~70 of them propose a concrete check.
- Time pattern worth knowing: most "flaky" issues (Dec 9), "dead export" findings and "complexity / line cap / baseline" findings cluster before the gates of 9-11 Dec landed (`real-time-in-tests`, `test-only-exports`, Periphery for iPhone, Fallow type-aware, line caps for scripts and Swift). After 10 Dec these three groups nearly vanish from the verdicts. That is evidence the gate-first approach works for them.

## 1. Table of finding groups (sorted by count)

Count = PRs + issues touching the group (approximate). Verdict: GRIT / GATE / ALREADY / JUDGMENT (details in section 2).

| # | Group | Count (PR + I) | Examples (ref: quote) | Verdict |
|---|---|---|---|---|
| 1 | Wrong behaviour, missed edge case, wrong precedence or filter in one feature | ~190 (120 + 70) | #2066 "no-op take/hand-back wrote duplicate revisions"; #2509 six passes: "withdrawn candidate, contest re-settle, lapse told once"; #2761 "flags before the verb slipped past both refusals" | JUDGMENT |
| 2 | Stale or misplaced doc, comment, glossary line, PR text | ~115 (100 + 15) | #2964 "a doc comment left on the wrong declaration when code is inserted under it (two in this PR)"; #3026 "a removed route or env flag leaves its doc line behind"; #3027 "a moved folder leaves relative paths in comments behind" | GATE (+ GRIT for orphan JSDoc) |
| 3 | Missing, weak or vacuous regression test | ~125 (80 + 45) | #2950 "a regression test that already passes on the base commit"; #1906 "added a regression assertion for `copyBridged`"; issues titled "untested areas" (#1406, #1439, #1472, #1487, #1492, #1672, #1693, #1703, #1754: 43 issues mention untested) | GATE |
| 4 | Race, cancel, stale write, turn or process lifecycle | ~115 (90 + 25) | #1981 "honored AbortSignal... guarded finishLaunchedTurn against cancellation"; #2208 "Codex steer() no longer hangs on a turn that ended before turn/start answered"; #2172 "a run writing two revisions of one matter could bypass the stale check" | JUDGMENT (+ GATE helper) |
| 5 | Swift / Kotlin UI correctness: a11y, Reduce Motion, layout, pairing-generation fences, view state | ~160 (60 + 100) | #2363 "Raw withAnimation outside Motion.swift bypasses Reduce Motion"; #2071 "takeMatterToEdit reads outside PairingGeneration/ReadFlights"; #2178 "a VoiceOver label on a container needs accessibilityElement" | ast-grep rules (GRIT-like) for ~30%, rest JUDGMENT |
| 6 | Unbounded read, full scan, per-poll or per-tick re-read, N+1 | ~85 (40 + 45) | #2261 "T3 watcher reads all of wakes.jsonl every tick"; #2766 "embedNew scans unit_search once per missing hash"; #2516/#2569 "readThread reads all people on every poll"; #3079 "EXPLAIN QUERY PLAN on readArrivalMatters catches the unindexed closed-history scan" | ALREADY (partly) + GRIT + GATE |
| 7 | Duplicate helper, second copy of a rule, rule mirrored in two languages | ~110 (50 + 60) | #1932 "voice question formatting duplicated between voice-checks.ts and AskLook.swift"; #2901 "transcriber language-mode rule in two places, server and Swift"; #2251 "Setup's source exclusions are kept twice (Mac and Windows)"; #2517 "closedCardOf repeats decisionsOf's enrichment" | GATE (mirror pins) / JUDGMENT |
| 8 | Dead code, orphan, test-only export, "delete once it has run" scaffolding | ~90 (25 + 65) | #2076 "Delete orphaned ThreadTurns.phoneAnswer"; #2886 "Delete migrateMessageSenders once it has run"; #2360 "dead answerMe and voiceGuesses(recent:), test-only callers"; #2907 "three readers with no production caller" | ALREADY |
| 9 | Flaky test: wall clock, sleep, real watcher or socket, fixed launch budget, load | ~55 (8 + 47) | #2718-#2737 (20 "Flaky:" issues on desk runtime tests); #2405 "file-trigger.test.ts: 4 timing tests fail under load"; #2744 "wait on the logged compact line, not Bun.sleep(300)" | ALREADY |
| 10 | Found by the full check after the review (lint, complexity, format, baseline, rebase skew) | ~50 PRs | #2090 "complexity split (draftToCopyOf), since fallow flagged resolveDraft"; #2947 "fix-1 formatting of two wire fixtures, found by the full check"; #2964 "three Messaging Swift lines left over the 120-column limit"; #3055 "lowers 5 stale the old linter baseline counts" | ALREADY (ordering) |
| 11 | Wire / fixture / cross-platform contract drift (server, Swift, Kotlin) | ~90 (35 + 55) | #2473 "renamed remaining answerCheck method to answerDecision in LifeAPI.kt"; #2971 "test edits that replace a whole nested JSON dictionary silently strip newly added wire fields"; #2834 "when Android joins the gate, a change under fixtures/wire/life/ should run Android's unit tests" | GATE |
| 12 | Caller or sibling not updated after a change (other call sites, other runtimes, other surfaces) | ~60 (35 + 25) | #2130 "audit every caller that takes `.at(-1)` or `[0]`, test with lines in reverse order"; #2155 "when CheckAnswer gains a field, saidOf and the edit-alone guard must include it"; #2526 "must be checked on every UICopy.later call site" | JUDGMENT (+ exhaustiveness) |
| 13 | Deletion / privacy cascade: deleted or cut data still read, searchable, or kept | ~40 (32 + 8) | #1829 "deleted words can stay searchable"; #2417 "deleted cited refs hide replies"; #2305 "a deleted ask's files never reach the answerer before the desk blanks it"; #2487 "a deletion during his tap's wait now hides the words" | GATE (reader x deletion matrix) |
| 14 | Security, trust boundary, hostile input, send guard | ~35 (28 + 7) | #2018 "a grep over the payload let an outside result naming the door hide the notice"; #2019 "a crafted MCP tool name can't close the tag"; #2049 "fails if anything outside core/secret.ts uses timingSafeEqual"; #2975 "a random QR-only secret... required for native OAuth authority" | ALREADY (partly) + JUDGMENT |
| 15 | Migration and stored-data shape (store step, index rebuild, temp migration to delete) | ~50 (15 + 35) | #1930 "named indexes stay attached to T_old, so create index if not exists silently no-ops"; #2361 "a migration selects by a parsed discriminant, never a substring"; #2624 "Delete migrateRevertFix once every store logged in shape" | JUDGMENT (+ ALREADY retiring.json) |
| 16 | File at or over the 800-line cap, split needed | ~35 (12 + 23) | #2342-#2349 (8 issues "Split X under 800 lines"); #2230 "decisions.ts below the 800-line cap"; #2515 "(799/800 lines)" | ALREADY |
| 17 | Rename, naming rule, alias left behind | ~45 (28 + 17) | #3025 "a rename finding must come from a repo-wide search for the old name, aliases included (`rg "as <oldName>"`)"; #2631 "lastAnswererRowBefore renamed latestAnswererRowBefore"; #2161 "Rename pinOf to readPin (it reads a file)"; #3070 "Fix ts-no-async-xOf.grit to match async functions with explicit return types" | GRIT (+ ALREADY names.test) |
| 18 | Stored instants compared or sliced the wrong way (strings, UTC day) | ~30 (15 + 15) | #1941 "comparing isoDateTime strings lexicographically breaks on offsets; always Date.parse"; #2246 "stored instants compare as numbers, never as strings"; #2674 "stored instants compared as moments (core/clock.ts byInstant)"; #2609 "widen the UTC-day-slice check" | GRIT |
| 19 | Test hygiene: leaked temp dir, spy not restored, test-order leak, port clash, mock hides a branch | ~30 (12 + 18) | #1872 "clean up derived-writes temp dir"; #1877 "restore spy in finally"; #1873 "bind Bun.serve fixtures to 127.0.0.1"; #2093 "main-session.test.ts before mcp.test.ts fails the poll"; #2091 "when tests mock a helper, a new branch in that helper needs a test in its own file" | GRIT (test files) |
| 20 | Gate blind spot: a gate or rule that does not cover what it claims | ~20 | #3033 "vacuous and coarse Grit gates"; #3006 "`try?` gate blind to LifeApp/"; #3023 "a regression case id not in inline-regression-cases.json passes every gate"; #3057 "whole-read ratchet no longer counts the fallback reader" | GATE (meta) |
| 21 | Prompt, model or eval finding (prompt version, case recheck, eval recall) | ~20 | #2454 "a wait's due compares instants; the writers' import test fails on a missing file"; #2524 "Attention eval fails on main: recall 66.7%"; #2466 "no per-call timeout, one hung model call kills the 600 s gate" | JUDGMENT (+ ALREADY prompts gates) |
| 22 | PR text wrong: debt plan, net lines, regression-case line missing or names no test | ~20 | #2956 "PR description Deletes and Net lines corrected"; #2379 "the hooks bug names its regression case instead of 'none'"; #2365 "the case id is in its test's name" | ALREADY (merge door) |
| 23 | Generic "leftovers / Later items" bundles | ~60 issues | #984, #1043, #1146, #1493, #1698 | not classifiable |

## 2. Verdict per group

### 1. Wrong behaviour, missed edge case (~190)
JUDGMENT. These are the real reviews: "a bad moment replaces the model's own not now instead of stacking" (#2017), "take on a closed matter" (#2066), "a payment booked without an instant matches by day" (#2055). Nothing syntactic.
Mechanical help exists only after the fact: every one of them got a regression test, so group 3's "test must fail on the base commit" check makes sure the fix is real. This group stays the main job of any slimmer review.

### 2. Stale doc, comment, glossary, PR text (~115)
GATE first, GRIT second.
- GATE `docs-resolve.test.ts`: every backticked identifier or `path:line` in `docs/**`, `.claude/rules/**`, `AGENTS.md` and `docs/glossary.md` must exist in the code (symbol or file). The reviewers asked for exactly this three times: #3014 "a doc check that fails on a backticked identifier no longer present in the code would have caught round 1's stale doc lines", #3026 (route in docs but not in `openapi.json`, env name not in `Env`), #3027 (paths in comments). Existing partial cover: `instructions-paths.test.ts` (instruction files only), `prompts-doc` check, Swift `no-retired-glossary-symbols.yml`. Why it still missed: those cover only named file sets and only paths, not identifiers or comments.
- Also GATE: glossary word list "retired terms" for TS (the Swift rule exists; no TS twin).
- GRIT (low cost): flag two consecutive JSDoc blocks, and a JSDoc block whose next node is not a declaration. Pattern: match `comment` node followed by comment node; the old linter Grit has limited comment matching, so this may need a small script instead. False-positive risk: license headers, `// @ts-` pragmas.
- Not mechanical: "the doc says bold but the font is regular" (#2294), wording after a behaviour change.

### 3. Missing, weak or vacuous regression test (~125)
GATE. The data shows three distinct shapes:
a) A fix without a test that fails when the fix is removed. Reviewers verify this by hand and write "fails without the fix" (#2509 "every regression test here was mutation-checked", #2275 "before, it passed without the roles fix", #2950 "passes on the base commit").
b) A changed branch with no test at all ("untested areas" issues, #2091 "a new branch in that helper needs a test in its own file").
c) A named regression id with no test or no registry entry (#3023).
Existing cover: `cases-check.ts` (named ids must appear in a test title), "new test file runs 10x" on landing, `inline-regression-cases.json`.
New GATE (a): for a PR labelled fix, run the PR's new/changed tests against the merge-base versions of the non-test files; at least one must fail. Cost: one extra test run on the fix subset. (b): changed-line coverage from `bun test --coverage` (lcov) intersected with the diff, fail under a floor on strict paths. Risk: coverage noise on Swift/Kotlin (needs separate tooling), generated code. (c): make `cases-check` fail on an id that is in the PR's `Regression case:` line but absent from `inline-regression-cases.json`.
JUDGMENT remains for "tests the right thing".

### 4. Race, cancel, stale write, lifecycle (~115)
JUDGMENT, with a GATE helper. Findings are about orderings: "stamp `at` before an await and append after" (#2962), "any per-turn promise a runtime hangs on its turn also resolves in `ended.then`" (#2208), "a holder a retry can supersede must check ownership before deleting its entry" (#2277), "a stop racing start" (#1969, #1981, #2435, #2664). The recurring fix is a shared parameterized runtime-contract test (#1969 Compound, #2435, #2664). GATE: one contract suite every runtime (claude, codex, pi) must pass for stop/start/steer/compaction, so a new runtime or change cannot skip a case. Partial GRIT: `await` between a `Date.now()/clock()` stamp and a log append in the same function (high false-positive rate, skip).
Existing: the old linter `noFloatingPromises`, `noMisusedPromises`, `ts-no-async-interval.grit`. They did not catch ordering bugs because those are semantic.

### 5. Swift / Kotlin UI correctness (~160)
Partly catchable with ast-grep rules (the repo already runs `rules/swift/*.yml`; the old linter GritQL is TS-only, so these would be ast-grep, not Grit).
- ast-grep: `withAnimation(` / `.animation(` outside `Motion.swift` (issue #2363 asked for it and was never filed as a rule; #2362 "scroll to bottom goes through Motion.animate (Reduce Motion)", #2315 Reduce Motion timing). False positives: previews, tests.
- ast-grep: calls of `LifeAPI`/`MCPClient` read methods outside a type that carries `PairingGeneration`/`PairingTarget` (#2071, #2410, #2457, #2935). Existing: `no-optional-pairing-target.yml` covers optional targets only.
- ast-grep: a `.accessibilityLabel` on a container without `.accessibilityElement` (#2178, one case; low value).
- ast-grep: a second `.onChange(of:)` on the same value in one view (#2288, #2542, #2389 "two duplicated assignments"): hard, skip.
- Existing and working: `no-raw-spacing-color-font`, `no-literal-sleep`, `no-fixed-height-or-single-line`, `thread-covers.test.ts`, `brand.test.ts`, design tests. Slipped: #3006 "raw style values survive behind ternaries and unmatched modifiers" (gate built from per-modifier regexes; the reviewer's own fix: "a numeric literal anywhere in a view file outside an allow-list of call names").
- JUDGMENT: spacing, layout at accessibility sizes (#2568, #2888, #2518), which tap does what.

### 6. Unbounded read, per-poll re-read, N+1 (~85)
Several gates exist; findings still slipped because they are hand-listed:
- `whole-reads.test.ts` (hand list `WHOLE`/`UNRANGED` of reader names). Missed: #3057 ("the pages' whole-history fallback is no longer counted by the ratchet", fix: extend `UNRANGED`), #2958.
- `query-plans.test.ts`, `source-query-plans.test.ts` (#2957 "each read explains a statement"). Missed: reads that are not SQL (JSONL logs: #2261 wakes.jsonl, #2962 action log, #2712 episodes files).
- `bounded-caches.test.ts` (Map caches), `ts-no-ttl-projection-expiry.grit`.
Proposed:
- GRIT: log files read whole. Pattern: `readFile($p,...)`/`Bun.file($p).text()` followed by `.split("\n")` and `JSON.parse` inside a function, outside `core/files.ts` (`readAppended`, `readLogSince`, `readLinesReverse`). Risk: small config files read once. Restrict to names ending `.jsonl`/`log` and `host/`, `desk/`, `memory/`.
- GRIT: `await read*(…)` inside `for`/`map`/`while` bodies (N+1). Pattern: `for ($x of $y) { $$ await $f($$) $$ }` where `$f` matches `/^read/`. Risk: medium (legit sequential reads, replay).
- GATE: derive `UNRANGED` from a registry (exported readers from `memory/reads`) instead of a hand list, the way #2957's Compound says ("a gate's inventory must be compared with the code it claims to cover, never hand-listed alone").
- Cannot catch: "this poll runs every second so one read of 10k rows hurts" (cost judgment; PR template line "what it reads per night at 10 years" exists).

### 7. Duplicate helper, mirrored rule (~110)
Mostly JUDGMENT; two mechanical parts.
- Existing: fallow dupes baseline, `shared-helpers.test.ts`, one-way rules, "no two exported functions share a name" (#2026 check exists in names tests). They catch copy-paste, not "same rule in two places".
- GATE `mirror-pins.test.ts`: one registry of pairs (Swift constant or rule, server constant, Kotlin, Windows script) with a test per pair, as `card-preview-parity.test.ts`, `swift-enums.test.ts`, `settings-complete.test.ts` do for their cases. Many of the issues are exactly this: #2251, #2835 (SetupPage vs WINDOWS_PAGES), #2900/#2901 (LanguageMode), #1932, #2229 (PromptPay), #2950 (`closesOpenMatters`). The gate cannot find a new mirrored rule; it only stops existing pairs drifting. So it prevents the repeat, not the first copy.
- Not mechanical: #2517, #2576, #2912 (three copies of an index-path rule).

### 8. Dead code, orphan, test-only export, delete-once-run (~90)
ALREADY. Existing: fallow dead-code (type-aware since #3061), `test-only-exports.test.ts` (landed #2979, 10 Dec), Periphery for Swift (#3063, 11 Dec), `noUnusedVariables/Imports/FunctionParameters/PrivateClassMembers`, `retiring.json` (dated countdown, #2956). After 10 Dec the verdicts show almost no "dead export" finding. Findings before that date predate the gates. The "delete X once it has run" issues are deliberate tracked debt, covered by `retiring.json`/dated exemptions; not review findings.

### 9. Flaky tests (~55)
ALREADY. `real-time-in-tests.test.ts` (9 Dec) bans `Bun.sleep`, `setTimeout`, `performance.now`, `Date.now`, real `watch(`, `Bun.serve(` in new test files with per-file shrinking CAPS; `flaky-tests.ts` + "new test 10x, edited 3x" on landing; `slow-tests.test.ts`. Residual: CAPS still allow old files (file-trigger.test.ts 15, done-seen.test.ts 17). Slipped after the gate: process-level races in runtime tests ("child startup against a fixed launch budget", #2728). That is not syntactic. Keep.

### 10. Found by the full check after the review (~50)
ALREADY, and a process fix. Fix commits whose message is "found by the full check", "fallow flagged", "lowered baseline to match main", "rebase" (#2947, #2090, #2964, #3055, #2979, #2924, #2954). The reviewer is running on a head that is not green yet, or on a pre-rebase head. Rule: start the independent review only after `bun run check` passes on the head, and after the rebase. This costs nothing and removes ~6% of records.

### 11. Wire / fixture / cross-platform drift (~90)
GATE. Existing: `wire-fixtures.test.ts`, `e2e-asks.test.ts`, `ask-coverage.test.ts`, `relay-wire.test.ts`, `decision-preview-parity.test.ts`, openapi drift for voice (#2844), "every fixture is written by a server test" (#2392). Slipped, mostly Android and renames: #2473, #2457, #2465, #2825, #2834. Proposed:
- GATE: Android unit tests run when `fixtures/wire/**` or Kit wire models change (named in #2834, #2465).
- GATE: scorer/replay fixtures parsed through each tool's own input schema (#2043 Compound).
- GATE: connector tool rename -> `rg` old name across Swift/Kotlin/docs/fixtures (#2473 "Add a cross-platform check for obsolete connector names following schema renames").
- GATE: assert fixtures are edited per key, not by replacing whole dictionaries (#2971): a diff-based check on `fixtures/wire` that a removed key needs a matching schema change.

### 12. Caller or sibling not updated (~60)
JUDGMENT with an exhaustiveness helper. Already on: the old linter `useExhaustiveSwitchCases`. Add: build lists as `Record<Kind, …>` or `satisfies Record<Kind, …>` so a new member fails the compiler (the fix chosen in #2225 "AnswerRequest.leavesOpen, the one list", #2742 "required `face` parameter makes the compiler catch a missed caller", #2934 "make a parameter required when its only caller always passes it"). A GRIT rule for this is not possible: the miss is semantic ("take `.at(-1)` of decidingOf").
Recommended review focus: the reviewer greps old name / old shape across the repo (#3025's lesson, `rg "as <oldName>"`).

### 13. Deletion / privacy cascade (~40)
GATE, then JUDGMENT. Invariant is "what he deletes is one `deleted` correction, applied at read" (AGENTS.md). Findings are readers that forgot to apply it: #2287, #2417, #2152 ("entries a deletion names"), #2487, #2589 ("deleted rows"), #3057.
- GATE `deletion-matrix.test.ts`: a registry of every exported memory reader / connector read that returns recorded content (generated from `memory/reads` exports and `host/http/tools` read definitions); each gets a standard fixture (an item, then a `deleted` correction) and must return nothing for it. A new reader without a registry row fails. This is the strongest "invariant by construction" candidate; today `memory-guard.test.ts` and `memory-writers.test.ts` cover writers and `memory-folds.test.ts` folds, not readers.
- JUDGMENT: whether a derived value (a summary, a quote) still carries deleted words.

### 14. Security, trust boundary, hostile input (~35)
Mixed. Strong existing set: `ts-send-door-signature.grit`, `ts-no-tools-in-model-calls.grit`, `ts-recorded-content-wrapped-as-data.grit`, `door-policy.test.ts`, `provider-imports.test.ts`, `plugin-boundary.test.ts`, `timingSafeEqual` import gate (#2049), send-guard tests for `OWNER_WRITES` (#2761). Findings that still slipped were logic: flags before the verb (#2761), grep over raw hook JSON (#2018), crafted tool name in tag (#2019), authority keyed on how a code is minted (#2975). Candidate GRIT (small): inspecting JSON text with a regex or `includes` instead of parsing, in `desk/runtimes/**` and `host/http/**`: `$payload.includes("...")`/`/regex/.test($stdin)` on variables named `stdin`, `payload`, `raw`. Risk: medium. And wire-keyed lookup on an object literal (`STEPS[name]`) needs `Object.hasOwn` or `Map` (#2188 `constructor`): GRIT `$obj[$key]` where `$obj` is a module-level object literal and `$key` is a function parameter; high false positives, skip or scope to `desk/`.
Compound lines already propose greps for two more: `writeAuthorizationOf` must be the only reader of `confirmed`/`said` (#2966): a cheap GATE (grep test in `scripts/gates`), valuable on strict paths.

### 15. Migration and stored-data shape (~50)
JUDGMENT, plus ALREADY for the countdown. Existing: `retiring.json`, `store-step.ts`, `desk-shape.ts`, `memory-writers.json`. Findings are about correctness of one migration (#1930 index kept on the old table, #2361 substring match, #2407 enum rename must also run through the replay upgrade, #2917). Candidate GRIT (narrow, in `**/migrat*/`, `store-step`): migration code that tests a raw line string with `.includes(`/regex instead of a parsed field (#2361). Risk: low volume, low value. The PR template already asks his OK for migrations.

### 16. File over the 800-line cap (~35)
ALREADY. `line-caps.test.ts` plus `line-caps.json` now cover server TS, scripts, Swift (#2350), and an `imports.test.ts` rule (#1986/#1997). Findings are "split X (799/800)" tracked debt created by the cap itself. Gap listed in #2352: Kotlin, Python, `apps/design`, `apps/edge`, `setup.js`. Add them (no more review time spent).

### 17. Rename, naming, alias left (~45)
GRIT + ALREADY.
- ALREADY: `names.test.ts`, `source-names.test.ts`, `tool-names.test.ts`, glossary retired symbols (Swift), "no two exported functions share a name".
- GRIT fixes: (1) repair `ts-no-async-xOf.grit` (#3070: misses async functions with explicit return types, so the rule is partly vacuous). (2) New rule: `xOf` functions must be pure: flag a function whose name ends `Of` and whose body calls `readFile|Bun.file|db.query|fetch|exec`. Source: AGENTS.md "`xOf` is pure", #2161 `pinOf` reads a file, #2631 `latest` naming, #2670 `mcpServersOffOf` reads disk (fixed to `readMcpServersOff`), #2555. False-positive risk: medium (a pure helper receiving a reader callback). (3) `import { $a as $b }` of a repo symbol: flag the alias (#3025 "dropped `readAskPage as askPageOf`"). Low risk.
- GATE: `rg "<oldName>"` in PR's retirement line (retiring.json already does this for listed patterns; #3012 "when a root file is deleted or moved, rg its name across tools/ and scripts/gates").

### 18. Stored instants compared or sliced wrong (~30)
GRIT, ~70% catchable. Rule already written in `.claude/rules/one-way.md` ("stored instants compare as numbers"); no mechanical check. Findings: #1941, #2246, #2589, #2608/#2609, #2674, #2454, #2398.
Sketch: flag `$a.$f < $b.$f`/`>`/`>=`/`<=` and `$a.$f.localeCompare($b.$f)` and `sort((a,b) => a.$f.localeCompare(...))` where `$f` matches `/(^at$|At$|^since$|^until$|^before$|Instant$|Iso$)/`; and `$x.slice(0, 10)`/`.substring(0,10)` on such fields (UTC-day slice, #2609).
False-positive risk: medium for numeric epoch fields named `at` (numbers compare fine); mitigate by flagging only when the type is a string (Grit has no types) or limiting to files that import `Instant`/ISO helpers. Existing nearby: `ts-no-epoch-date.grit`, `core/clock.ts byInstant`.

### 19. Test hygiene (~30)
GRIT on `*.test.ts` (and `test-support`). Existing: `real-time-in-tests.test.ts` (clock, sleep, serve), door fixtures refuse outside `bun test`. Candidates:
- `spyOn($o, $m)` without `mockRestore` or `afterEach`/`finally` in the file (#1877, #2093 "test leak"). Risk: medium; check by file text not AST.
- `mkdtemp(` without a matching `rm(` in `afterEach`/`finally` (#1872, #2085 "the arrival test removes its temp file").
- `Bun.serve({ port: <number>` or no `hostname:` (#1873) - already partly covered by the `Bun.serve(` ban for new files.
- A test that mocks a helper whose own file lacks the branch test (#2091): not mechanical.
- A shared test helper outside `*.test.ts` loses the test exemptions (#2939): `imports.test.ts` catches it.

### 20. Gate blind spot (~20)
GATE (meta). These show the "gates first" plan's risk: the gates themselves are leaky and a clean gate gives false confidence.
- #3033 (tracked LIFE-317) "vacuous and coarse Grit gates", #3070 (`ts-no-async-xOf` misses explicit return types).
- the lint rule fixtures exists. Add: every `.grit` rule must have a positive and negative fixture and the test must fail if the rule matches nothing in the repo AND nothing in its fixture (a vacuous rule).
- #3006 `try?` gate blind to `LifeApp/`; #3057 whole-read ratchet; #3023 case id not in registry; #2956 zones that restrict nothing; #3000 `NOT_STORED` allowlist of 43.
- Reviewer lesson in #2956/#2957: "check a new zone forbids at least one edge before adding it"; "a count that can move both ways is a snapshot, not a ratchet".

### 21. Prompt, model or eval (~20)
JUDGMENT, with ALREADY for form. `prompts-in-code.test.ts`, `prompt-versions` gate (#2988), `docs/prompts.md` check (#2375), model-stage reruns. The behavioural part (recall, wrong match) needs the eval run and a reviewer.

### 22. PR text wrong (~20)
ALREADY. `tools/merge-pr.sh` checks debt plan, `Regression case:` line, tracker issues. A fast check for "Net lines" / "Deletes" accuracy is cheap (compare to `git diff --shortstat`): GATE, low value.

### 23. Generic bundles (~60 issues)
Not classifiable. They are mostly filed by "fast / ultrafast mode" reviews (Nov 20-25), e.g. #1088, #1096, #1105, #1109. Mode no longer in use.

## 3. Top-10 shortlist (new rules that would have caught the most)

Shares are "records touched / 877", overlap allowed, my estimate of the portion the rule catches by itself (not the whole group). Together roughly 30-35% of all records; do not add them up blindly.

| Rank | Rule | Type | Catches (groups) | Est. share | Cost / risk |
|---|---|---|---|---|---|
| 1 | Fix PRs: new tests must fail on the merge-base source; changed-line coverage floor on strict paths; `cases-check` fails on ids missing from `inline-regression-cases.json` | GATE | 3, 20, 22 | ~8% | extra test run on the PR's tests only; Swift/Kotlin need their own runner |
| 2 | Docs/comments resolve: backticked identifiers and paths in docs, rules, glossary and code comments must exist; orphan/duplicate JSDoc rule | GATE + GRIT | 2, 17 (stale names) | ~6% | needs a symbol index (ts-morph or `rg`); false positives on prose examples, allow `<!-- ignore -->` |
| 3 | Review starts only on a green `bun run check` head after rebase (no new code, a merge-door rule) | process (ALREADY) | 10, 16, 8, 9 | ~5% | none |
| 4 | Unbounded-read set: log file read whole outside `core/files.ts` (GRIT), `await read*()` inside a loop (GRIT), `whole-reads` inventory generated from the reader registry (GATE) | GRIT + GATE | 6 | ~3-4% | medium FP on the loop rule; scope to `host/ desk/ memory/` |
| 5 | Mirror pins: registry of Swift/server/Kotlin/Windows rule pairs + Android tests on wire change + obsolete-connector-name grep | GATE | 7, 11 | ~3% | registry must be filled once (about 15 pairs from the issues listed) |
| 6 | Swift ast-grep rules: `withAnimation`/`.animation` outside `Motion.swift`; reads outside `PairingTarget`; style gate rewritten as "numeric literal in a view file outside an allow-list" | ast-grep | 5, 20 | ~2.5% | previews/tests exempt |
| 7 | Deletion matrix: every recorded-content reader x one `deleted` fixture | GATE | 13 | ~2% | generated registry, moderate setup |
| 8 | Instants: no `<`/`>`/`localeCompare`/`.slice(0,10)` on instant-named string fields | GRIT | 18 | ~2% | medium FP on numeric `at` |
| 9 | Test hygiene: `spyOn` with no restore, `mkdtemp` with no `rm`, test-order leak guard | GRIT (text) | 19 | ~2% | text heuristic, low volume |
| 10 | Names: repair `ts-no-async-xOf` (#3070), new `xOf` must be pure, flag `import { a as b }` aliases of repo symbols, `last*` vs `latest*` | GRIT | 17 | ~2% | `xOf` purity rule FP when a reader callback is passed |

Other cheap ones that did not make the top 10 but are in the data: `writeAuthorizationOf` is the only reader of `confirmed`/`said` (#2966, grep test); Kotlin/Python/design/edge added to line caps (#2352); `useExhaustiveSwitchCases` is already on, add `satisfies Record<Kind,…>` pattern for kind lists; regression-registry hole (#3023, part of rank 1); "ratchet that lowers only" for every gate allowlist (#3000 `NOT_STORED` 43 entries, #3005 29 dated allowances).

## 4. Mechanical vs judgment

Of the ~877 records (plus ~60 unclassifiable bundles), I estimate:
- ~20% are catchable by gates that already exist and were just early or run too late (groups 8, 9, 10, 16, 22, and the pre-gate part of 6): dead exports, flaky timing tests, complexity/format/baseline, line caps, PR text. After 10 Dec these groups almost disappear from the verdicts, which supports the plan.
- ~25% could be caught by new GRIT/GATE rules (groups 2, 3, 11, 13 partly, 17, 18, 19, 20, a third of 5 and 6, the mirrored-rule half of 7). Top-10 above covers most of it.
- ~48% need a reviewer: wrong behaviour and missed edge cases (~20% of records, group 1), race/cancel/lifecycle (~9%, group 4), UI polish and view state (~7%, rest of group 5), semantic duplicates and "same rule twice" (~4%), caller/sibling misses (~3%), deletion-cascade semantics (~2%), security logic (~3%), migration correctness (~3%), prompt/eval (~2%).
- ~7% are generic bundles.
So about 45% of what reviewers wrote is mechanical (20% already, 25% new). The largest judgment groups, which a slimmer review must still focus on, are: (1) wrong behaviour in the changed feature, especially precedence, filters, "what a no-op or a retry does", (2) concurrency and turn lifecycle in `desk/`, (3) UI state and accessibility, (4) deletion/privacy semantics, (5) security/trust boundaries on strict paths. A useful slimmer-review brief: review only strict paths (`desk/`, `host/http/`, send paths, memory writers, migrations, prompts) for behaviour and ordering, and assume the gate covers docs, tests, dead code, naming, time compares and unbounded reads.

Caveat on the new-rule estimates: false-positive rates for GRIT rules 4, 8, 9, 10 are my guess, none was run on the repo. The two strongest by evidence (reviewers proposed them in their own Compound lines more than once) are rank 1 (tests must fail on base) and rank 2 (docs resolve).
