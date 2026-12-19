# Review findings, grouped (20 Nov – 12 Dec 2026)

Approximate counts from the two extracts. About **1,930 findings**: **856** from debt-verdict text on **333** of the 477 PRs (the other 144 recorded no catch), and **1,078** from all **548** debt issues. An issue that lists several later items is counted once per item. A PR that only cites an issue number is not counted again; the issue body is.

Assignment is by keywords on the finding text, first match wins. Groups built from a narrow phrase (flaky, "no test", line cap, full scan, glossary) are fairly tight. Groups built from a common verb (filter, undo, baseline, himself, parity) run hot: treat those counts as an upper bound, about **20–30%** noise, and the quotes below are the clean examples, not the average line. Nits marked "not filed" are left out. Epic checklist lines (the matters migration, the health-audit resume) are included when they were in the extract; they inflate the one-off row more than the mechanical ones.

The Grit rules in the lint rules folder and most of the structural gates in `scripts/gates/` landed **9–11 Dec**. Almost every finding below is from before that. "ALREADY" means the rule would refuse the same shape on the next PR. "Slipped after" is called out only where a finding is dated after the rule.

## 1. Groups

Sorted by count. Share is of ~1,930.

| Group | Count | Share | Examples |
|---|---:|---:|---|
| One-off behavior or design judgment | 1315 | 68% | Issue #2811 "Writing `connector.origin` while `connector` is false turns the connector back on." Issue #2124 "`byMatterRank` compares only two your-move cards and ties every other pair." Issue #2514 "A draft to a new 1:1 chat is never withdrawn when he writes there himself." |
| Missing or non-failing test | 70 | 3.6% | Issue #1762 "No test for a `pictures` block with one non-file ref." Issue #1722 "`known`'s persistence across a relaunch has no test." PR #1906 "added a regression assertion for `copyBridged` returning 0 on an unadded bridge." |
| Wrong lifecycle or stuck state | 60 | 3.1% | Issue #1656 "An expired or withdrawn stop card leaves the work waiting forever." Issue #1730 "An `aura` act overwrites a halo draft he is tuning." Issue #2385 "`turn_input` keeps every settled event's rows forever." |
| Wrong population, filter, or bound | 54 | 2.8% | Issue #1988 "`checks.ts` filters an always-empty map (no `ending` checks emit)." PR #1934 "sliced chats to `>= since`, filtered `!e.bulk`, and bounded group `fromMe` to 6h." PR #1968 "filtered `begun_at !== null` so an unbegun retry keeps `NOTES.md`." |
| Stale comment, doc, or glossary | 53 | 2.7% | Issue #1715 "Name `voice.speakers` once in the glossary; docs call it speaker recognition." Issue #2879 "The UI and glossary say pair, while the step id says phone." PR #1913 "updated stale comments in `ThreadView.swift` and `voice-checks.ts`." |
| Duplicate helper or a second copy | 51 | 2.6% | Issue #1932 "Deduplicate voice question formatting between `voice-checks.ts` and `AskLook.swift`." Issue #1936 "`readContext` runs the chat-group pass twice." Issue #2501 "Goal and plan rendering is duplicated across both files." |
| Load-flaky or wall-clock test | 50 | 2.6% | Issue #1707 "The build-host test waits 5 s for the server to start." Issue #2728 "Desk runtime tests race child startup against a fixed launch budget." PR #2779 "replaced fixed sleeps in `heavy-lane.test.ts`." |
| Dead code, unused symbol, or dead fallback | 49 | 2.5% | Issue #2077 "Delete dead `ThreadRowSlots` and `LifeStore.rowSlots`." Issue #2076 "Delete orphaned `ThreadTurns.phoneAnswer`." PR #1934 "removed dead `c.company ?? c.direct` fallbacks." |
| Wire, fixture, or client decode drift | 47 | 2.4% | Issue #2503 "`LifeRefPage` re-implements the server's ref grammar with no parity test." Issue #2278 "An installed build reads no `blocking`; the badge shows every open card." PR #3024 "`read_settings`' fixture without its `version`." |
| What a person sees (copy, card, screen) | 34 | 1.8% | Issue #977 "`Check.guessedName` falls back on the server's question wording." Issue #1110 "Done's check-in label is built inline." Issue #1533 "The Glow page picks its group by the name The edge." |
| Baseline, cap, or gate count that can rise | 28 | 1.5% | PR #2957 "Exact statement counts were a snapshot, not a ratchet: any added indexed query failed and the only fix was bumping a number." Issue #3067 "Shrink the new ast-grep baselines (literal sleeps 44, `Date()` 35)." PR #2956 "A fallow zone whose allow list equals its parent's restricts nothing." |
| Unbounded read, full scan, or cold drain | 24 | 1.2% | Issue #2712 "`findEpisode` stats every episodes file (~3,650 at 10 years) on each fetch." Issue #2261 "The watcher reads all of `wakes.jsonl` every tick." Issue #1345 "`episodesWhere(() => true)` reads every episode each night." |
| File over a line cap | 21 | 1.1% | Issue #2230 "Split `decisions.ts` below the 800-line cap." Issue #1986 "Add an automated `<= 800` check for non-CAPS server files." Issue #2593 "`recognize.test.ts` is 982 lines." |
| Privacy, scrub, or what leaves the Mac | 12 | 0.6% | Issue #1585 "`SECURITY.md` is silent on `read_handed_conversation`." Issue #1459 "A password field may offer to save to Passwords; SECURITY.md says never the Keychain." Issue #3017 "Verify no owner secret lives only in the legacy Keychain passthrough." |
| Silent or invisible failure | 11 | 0.6% | Issue #1660 "A project file ending `-wal` is skipped without being named." Issue #1658 "`eta` without `doing` is dropped silently while the door says Done." Issue #1642 "A revoked second Google account drops out silently." |
| Generation fence or stale async result | 9 | 0.5% | PR #1922 "Fenced `LiveWords.feed` by generation." Issue #984 "`refreshOnForeground` skips for 30 s even right after pairing another Life." Issue #2935 "Capture the pairing generation at tap time so a retry never crosses a newer pairing." |
| Wrong layer, folder, or file home | 9 | 0.5% | Issue #2387 "`FetchArgs` lives in `mcp-appointments.ts`; it belongs in its own file." Issue #2251 "Setup's hidden sources are hardcoded on the Mac and again on Windows." Issue #2872 "Break the memory, matters, and decisions import cycle." |
| Prompt text or an owner pronoun | 8 | 0.4% | Issue #2386 "Short agent-facing texts still in code (`you are back on it`)." PR #2369 "The caretaker's `{{owner}}'s complaint` restored." Several other hits are the ordinary word "himself", not a prompt. |
| Lock timeout or a lost cross-process write | 6 | 0.3% | PR #1918 "Added `timeoutMs = 10_000` to `withSyncLock`, and `try/finally` around the lock release." Issue #2906 "Deleting a corrupt index takes no lock between processes." Issue #2836 "Cross-process settings freshness is re-read per caller." |
| Security, origin, traversal, or the send door | 5 | 0.3% | PR #1926 "A `..` traversal guard was missing in `resolveNotesPath`." PR #2172 "A run writing two revisions could bypass the stale check after his control." PR #1925 "One `isLoopbackOrigin` edge case." |
| Date, zone, or string time compare | 4 | 0.2% | Issue #986 "An all-day URL uses UTC midnight, so behind UTC it lands the day before." Issue #1306 "Instants compared as text in `readMatterPins` and `retirements.ts`." PR #1941 "Comparing `isoDateTime` strings lexicographically breaks on offsets and fractional seconds." |
| Regression-case id left off the ledger | 4 | 0.2% | PR #3023 "`capture-archive-store-ownership` is in the Debt plan and named by a test, but not in `inline-regression-cases.json`." PR #3007 "Five new case ids are held by nothing today." |
| String thrown where a typed refusal belongs | 4 | 0.2% | Issue #3021 "`open-matter.ts` still has 4 `UNTYPED_REFUSALS`." PR #3024 "A refusal thrown as `new Error(\"Not done: …\")` loses its kind." |
| Raw style value or brand token | 3 | 0.2% | Issue #2785 "`Plate` uses a raw radius 22 instead of a Brand token." PR #3006 "A numeric literal behind a ternary or an unlisted modifier (`.opacity(`, `.lineSpacing(`) survives the style gate." |
| Sqlite rebuild or schema version | 2 | 0.1% | PR #1930 "After `alter table T rename to T_old`, named indexes stay on `T_old`, so `create index if not exists` no-ops and `drop table T_old` deletes them." PR #3079 "Bump `INDEX_VERSION` on any change to the fold or the schema." |
| Legacy path still reachable | 1 | 0.1% | Issue #2482 "Undo of Mark as done reopens the legacy store only, not the matter log." |

The three one-count leftovers from the pass (a cache burned on rejected runs, an empty `UNPLANNED` list left in the query-plan gate, the legacy undo path) are folded into unbounded read, baseline, and the last row. The table sums to the ~1,930.

## 2. Catchability

### One-off behavior or design judgment (~1,315)

**JUDGMENT.** This is the pile that does not share a code shape: a switch that turns its parent on, a sort that is not a total order, a draft that is not withdrawn, a badge that counts the wrong cards, a price taken from the future. No syntactic rule can see them. Within the pile, the nouns that show up are the phone and card screen (~250), matters and memory (~190), the desk and wakes (~75), chat and the archive (~60), setup and release (~50), and voice (~40). About half the pile does not even share one of those nouns. A slimmer review still has to read these.

### Missing or non-failing test (~70)

**GATE, partial.** `scripts/gates/inline-regression-cases.test.ts` (10 Dec) only checks that an id already on the ledger is still named by some test. It does not notice a behavior change with no new test, and it does not notice a test that passes on the merge base. The review's own compound notes say this twice: a test that already passes on the base (PR #2953), and a case id in the Debt plan that is not in the JSON (PR #3023).

A gate can refuse a production diff that touches no test, and can refuse a `Regression case:` line whose id is absent from `inline-regression-cases.json`. It cannot know whether the assertion fails on the old code. That second half stays a reviewer (or a mutation check, which is a different, heavier gate). Roughly half of the 70 are "there is no test"; the rest are "the test does not pin the bug".

### Wrong lifecycle or stuck state (~60)

**JUDGMENT.** Waiting forever, an overwrite of an in-progress draft, rows kept after settle, undo restoring the wrong thing. The word "undo" also matched a few epic checklist lines, so the true count is a bit under 60. The shape is a state machine, not a pattern.

### Wrong population, filter, or bound (~54)

**JUDGMENT.** Upper bound. The keyword net also caught fix descriptions that merely say "filtered". The real ones are "this read includes rows it should not" or "the bound is the wrong window". `whole-reads.test.ts` and the query-plan gates catch an unbounded scan, not a wrong predicate.

### Stale comment, doc, or glossary (~53)

**GATE for paths and identifiers. JUDGMENT for prose.** `scripts/gates/instructions-paths.test.ts` (10 Dec) fails when a path or `bun run` script in the live instruction files does not exist. It does not read `glossary.md` for a backticked name, and it does not look at comments in code. A second check, "every backticked identifier in `docs/glossary.md`, `docs/architecture.md`, and the rule files exists in the tree", would have caught the glossary and path leftovers (Issue #2879, PR #1968). A comment that is merely wrong ("speaker recognition" vs the setting name) is still judgment. About half of this group is that kind of prose.

### Duplicate helper or a second copy (~51)

**ALREADY for a textual clone. JUDGMENT for the same job written twice.** Fallow's duplicate pass and `scripts/gates/shared-helpers.test.ts` (one hash helper, one `DAY`) cover copy-paste and the two helpers Life has already decided to have once. The findings here are the other kind: voice question text in Swift and in TypeScript (Issue #1932), two chat-group passes (Issue #1936), goal rendering in two files (Issue #2501). A Grit rule cannot see that two functions are the same job.

### Load-flaky or wall-clock test (~50)

**GATE. Partly ALREADY, and the hole is specific.** `scripts/gates/real-time-in-tests.test.ts` (9 Dec) bans `Bun.sleep`, `setTimeout`, `watch(`, `performance.now`, `Date.now`, and `Bun.serve` in tests, with a shrinking cap per old file. `flaky-tests.test.ts` and `slow-tests.test.ts` record a flake after it happens; they do not stop the pattern.

34 of these 50 are dated 9 Dec, one load spike, each failing desk-runtime test filed on its own ("did not answer within 5 s", then passed alone). The gate does not see a timeout literal inside an expectation. A test may still wait on a child process with a fixed budget and never call `Bun.sleep`. That is the rule that was missing. Issue #2959 is the new gate's own test flaking under load the next day, so the gate did not end the class of failure.

### Dead code, unused symbol, or dead fallback (~49)

**ALREADY for an unused export. JUDGMENT for a dead fallback.** the old linter's `noUnusedVariables` / `noUnusedFunctionParameters`, Fallow's unused-export pass, and `scripts/gates/test-only-exports.test.ts` (10 Dec) cover a symbol with no production caller. They do not cover `c.company ?? c.direct` when both names are used and one branch is dead by meaning (PR #1934). Nothing in this group is dated after 11 Dec in a way that shows the unused-export gate letting a dead export through; the findings predate it.

### Wire, fixture, or client decode drift (~47)

**GATE, partly ALREADY.** `wire-fixtures.test.ts`, `ask-coverage.test.ts`, `decision-preview-parity.test.ts`, `swift-enums.test.ts`, and `e2e-asks.test.ts` already pin pieces: every ask kind has a fixture, the card docs match the phone, Swift enums match. They missed `LifeRefPage` re-implementing `refs.ts` (Issue #2503), a fixture missing a field the server now requires (PR #3024), and an old phone build not reading a new field (Issue #2278). The open rule is narrow: the phone's ref grammar is generated or checked against `refs.ts`, the same way `decision-preview-parity` already checks the card. "The badge counts the wrong set on an old build" stays judgment.

### What a person sees (~34)

**JUDGMENT.** `ui-copy.test.ts`, `design-system.test.ts`, `design-decisions.test.ts`, and `thread-covers.test.ts` already pin specific product rules (shared copy, no raw styles on a screen, nothing drawn over the thread). The findings are one-off wording and layout calls. A new lint rule would not have caught them.

### Baseline, cap, or gate count that can rise (~28)

**ALREADY, with one shape it used to miss.** `scripts/gates/baselines.test.ts` (10 Dec) fails a cap, a key, or a set item that goes up. `exemptions.test.ts` fails a past-due or unused exemption row. PR #2957 is the case the old gates missed: an exact statement count that is not a shrink-only baseline, so the only fix for a new indexed query was to bump the number. The query-plan gates were then rewritten as ratchets. PR #2956 is the other hole: a new fallow zone whose allow list equals its parent's. A short check, "a new zone must forbid at least one edge its parent allows", is the leftover. The keyword also matched a few epic lines that merely say "ratchet", so the true count is closer to 20.

### Unbounded read, full scan, or cold drain (~24)

**ALREADY for a reader on the list. GATE for a reader that is not.** `whole-reads.test.ts` (10 Dec) counts calls of a fixed set (`episodesWhere`, `readEpisodes`, `currentSummaries`, and the indexed readers called with too few arguments) and fails if the count rises. `query-plans.test.ts`, `source-query-plans.test.ts`, and `voice-query-plans.test.ts` (10–11 Dec) fail a `SCAN` outside a shrinking baseline. `ts-no-epoch-date.grit` (11 Dec) flags `new Date(0)`.

They missed, until they were written, exactly this group: `episodesWhere(() => true)` (Issue #1345), `findEpisode` stating every file (Issue #2712), `readWakes` with no tail (Issue #2261). PR #2957's tracked debt is the remaining hole: the desk gate names about 30 readers by hand, so a new desk reader with a full scan passes. The rule is "every exported function that runs SQL is in the inventory", not another hand list.

### File over a line cap (~21)

**ALREADY.** `scripts/gates/line-caps.test.ts` and `line-caps.json` (10 Dec) fail a non-test TypeScript file over its ceiling, and import lines do not count. Several of these issues are the request to add that gate (Issue #1986) or to split a file the cap already names (Issue #2230, Issue #2593). No new rule. A file sitting just under the cap is judgment about whether to split.

### Privacy, scrub, or what leaves (~12)

**ALREADY for a new host. JUDGMENT for a new read of his data.** `what-leaves.test.ts` (28 Nov) fails a host that `SECURITY.md` does not name. These findings are not new hosts. They are "this read is wider than the privacy line says" (Issue #1585) or "the system may offer to save a password" (Issue #1459). A reviewer still has to judge the read.

### Silent or invisible failure (~11)

**GRIT for an empty catch. JUDGMENT for a skip.** `ts-no-silent-catch.grit` (11 Dec) flags `promise.catch(() => {})` and the same with `undefined`. It does not flag Swift `try?`, a branch that `continue`s, or a row skipped with no log (Issue #1660, Issue #1658). Those are "this result is dropped", which is the behavior, not the catch syntax. Extending the grit rule to `catch { return }` and to `try?` in production Swift would catch a couple of shapes and miss most of this group. False-positive risk: a `try?` on a truly optional lookup.

### Generation fence or stale async result (~9)

**JUDGMENT.** A generation counter, a 30 s foreground skip, a warm task that outlives its run. The bug is which value the callback closes over. No syntactic pattern distinguishes a correct generation check from a missing one. One hit in the count is an API that merely has a `generation` parameter.

### Wrong layer, folder, or file home (~9)

**ALREADY for an import edge. JUDGMENT for "this type does not belong here".** `zones-and-cycles.test.ts`, `layer-homes.test.ts`, and `imports.test.ts` (10 Dec) fail a forbidden import and a cycle. Issue #2872's import cycle is that gate. Issue #2387 (`FetchArgs` in the wrong file) and Issue #2251 (the same exclusion list on two platforms) do not create a bad import. `tool-files.test.ts` already checks that a connector tool file holds one domain; it did not know `fetch` had been left in the appointments file. A gate would have to know the tool's domain. That is a list, and it already exists for tools that are registered.

### Prompt text or an owner pronoun (~8)

**ALREADY, and the count is noisy.** `prompts-in-code.test.ts` (6 Dec) fails a long string that talks to its reader ("you", "your") outside `prompts/`. `ts-no-tools-in-model-calls.grit` and `ts-recorded-content-wrapped-as-data.grit` (11 Dec) cover the two model-call shapes. The real leftovers are short notes that the length heuristic skips (Issue #2386). The pronoun rule ("name `{{owner}}`, never a pronoun") is not a reliable regex: "himself" appears in ordinary sentences. False-positive risk of a pronoun lint is high.

### Lock timeout or a lost cross-process write (~6)

**GRIT for a missing timeout or a missing `finally`. JUDGMENT for which lock.** Flag `withSyncLock(` with no `timeoutMs`, and a lock acquire whose release is not in `finally`. That is PR #1918. It would not have seen "deleting the index takes no lock" (Issue #2906), because the bug is the absence of a call. False-positive risk: a lock held across a process on purpose, which Life has a few of.

### Security, origin, traversal, or the send door (~5)

**ALREADY for the send signature. JUDGMENT for the check itself.** `ts-send-door-signature.grit` (11 Dec) requires an `AnsweredSend` parameter on an exported send. `imports.test.ts` already restricts where send paths are called. The findings that remain are specific checks done wrong: `..` not rejected (PR #1926), loopback parsed too loosely (PR #1925), a second write slipping past a stale check (PR #2172). A grit rule can flag `path.join` whose result is not passed through a normalize-and-reject-`..` helper, with a real false-positive risk on joins that are not file paths. It cannot judge an origin check.

### Date, zone, or string time compare (~4)

**GRIT, and part of it is ALREADY.** `imports.test.ts` already flags `Date.now()`, `new Date()`, and `toISOString().slice(0, 10)` outside the clock helper. `ts-no-epoch-date.grit` flags `new Date(0)`. What is not flagged is `a < b` or `a.localeCompare(b)` where both sides are ISO strings (Issue #1306, PR #1941), and a UTC-midnight all-day date (Issue #986). A grit rule: a `<` / `>` / `localeCompare` whose operands are `.at`, `.iso`, or a call that returns an ISO string, unless the call is `byInstant` / `Date.parse`. False-positive risk: string ids and day names (`YYYY-MM-DD` day keys are an ordered format on purpose). Keep the rule to values that contain `T` or that the code calls an instant.

### Regression-case id left off the ledger (~4)

**GATE.** Small, and exact. `inline-regression-cases.test.ts` checks the ledger against the tests. It does not read the PR body's `Regression case:` line, so an id named in the plan and in a test title but missing from the JSON passes (PR #3023). The check belongs next to the merge door, which already reads the verdict: every id in that line is in `active` or `retired`. False-positive risk is low. Four findings is the floor; the same miss is easy and was called out as a compound rule.

### String thrown where a typed refusal belongs (~4)

**ALREADY.** `refusal-carriers.test.ts` fails `new Error("not sent:")` and the other refusal prefixes on the swept paths, and a prefix read back from words. Issue #3021 is the residue on paths the sweep had not reached yet (`open-matter.ts`), tracked as a shrinking baseline, not a missing rule. No new rule. One of the four bullets is a full-file parse that matched only because the issue title says "untyped refusals".

### Raw style value or brand token (~3)

**GATE, and the current one is too narrow.** `design-system.test.ts` and `brand.test.ts` count raw styles per file and only shrink. PR #3006's review said the count is built from per-modifier regexes, so a number inside a ternary or an unlisted modifier (`.opacity(`, `.lineSpacing(`, `.tracking(`) does not count. The fix the review asked for is the rule: in a view file, a numeric literal outside an allow-list of calls fails. False-positive risk: frame sizes and animation durations that are not tokens. The allow-list is the false-positive control, and it has to be a list, not a regex of modifiers.

### Sqlite rebuild or schema version (~2)

**GRIT, partly ALREADY.** `ts-no-raw-pragma-user-version.grit` (11 Dec) flags a raw `user_version` write; schema versions go through the release runner. It does not flag the rebuild trap in PR #1930: `alter table T rename to T_old` followed by `create index if not exists`, which silently no-ops because the named index is still on `T_old`. The pattern is small and sharp: in one function, a `rename to` and later a `create index if not exists` on the original name, with no `drop index` in between. False-positive risk: a function that renames one table and creates an index on another. Require the same table name.

### Legacy path still reachable (~1)

**ALREADY as a list, not as a detector.** `retiring.test.ts` (10 Dec) fails when a listed old name is found more often than its `max`. It cannot know that a path is legacy until someone adds the name. Issue #2482 is one missed call site of a store the migration replaced. That is a reviewer, then a retiring row.

## 3. Top 10 rules that would have caught the most

Shares are of ~1,930. "Open" means the gate that exists today still misses this shape. "Landed" means a rule added 6–11 Dec now covers it, and the findings are why it exists. Landed rules are listed because they are the ones that pay; they are not proposed again.

| # | Rule | Kind | Findings | Share | Status |
|---|---|---|---:|---:|---|
| 1 | A production behavior diff names a test, and that test's case id is on the ledger. The Debt plan's `Regression case:` line is checked the same way. | GATE | ~70, of which ~30 are "no test at all" and 4 are a missing ledger id | ~2–4% | Open. `inline-regression-cases.test.ts` only protects ids already listed. |
| 2 | A test does not wait on a fixed wall-clock budget: no `Bun.sleep` / `Date.now` (landed) and no "answer within N seconds" for a child process. | GATE | ~50, 34 of them one load spike on 9 Dec | ~2.6% | Half landed (`real-time-in-tests.test.ts`). The process-timeout half is open. |
| 3 | An unused export, unused parameter, or test-only production export fails. | GATE | ~40 of the 49 (the rest are dead fallbacks) | ~2% | Landed 10 Dec: the old linter unused rules, Fallow, `test-only-exports.test.ts`. |
| 4 | A backticked identifier in the glossary, architecture doc, and rule files exists in the tree. Paths in those files already have to exist. | GATE | ~25 of the 53 (the rest are prose comments) | ~1.3% | Paths landed (`instructions-paths.test.ts`). Identifiers are open. |
| 5 | A textual duplicate, and the two helpers already chosen (hash, `DAY`), stay one. | GATE | ~15 of the 51 (the rest are the same job, rewritten) | ~0.8% | Landed: Fallow dupes, `shared-helpers.test.ts`. The rest is judgment. |
| 6 | A call of a known whole-history reader, or a `SCAN` outside the baseline, fails. Every exported SQL reader is in the inventory. | GATE | ~24 | ~1.2% | The lists landed 10–11 Dec (`whole-reads`, `query-plans`, `source-query-plans`). The desk inventory is still a hand list (the open part). |
| 7 | A cap, exemption, or gate count only shrinks. A new fallow zone must forbid an edge its parent allows. | GATE | ~20 of the 28 | ~1% | Shrink-only landed (`baselines.test.ts`). The no-op zone check is open and small. |
| 8 | The phone's ref grammar and each pinned fixture field match the server, the way card preview parity already does. | GATE | ~15 of the 47 | ~0.8% | Pieces landed (`decision-preview-parity`, `ask-coverage`, `wire-fixtures`, `swift-enums`). `LifeRef` vs `refs.ts` is open. |
| 9 | A non-test file over its line ceiling fails. | GATE | ~21 | ~1.1% | Landed (`line-caps.test.ts`). |
| 10 | An ISO instant compared with `<`, `>`, or `localeCompare` fails, and so does `create index if not exists` after `rename to` on the same table. | GRIT | ~6 | ~0.3% | Open. Epoch dates, `Date.now`, and raw `user_version` already fail. |

Together the open rows (1, the open half of 2, 4, the open half of 6, the zone check in 7, 8, 10) are on the order of **120–160 findings, about 6–8%**. The rows that have already landed cover on the order of **150–200 findings, about 8–10%**, which is why those gates were worth adding. None of the ten is a behavior rule.

Rules considered and left off the shortlist because the count is real but the catch is poor: a pronoun lint (the word "himself" is ordinary), an empty-catch extension (most "silent" findings are a skipped row, not an empty `catch`), a lock-timeout grit (6 findings, and only the ones that already call `withSyncLock`).

## 4. What a slimmer review would still be for

About **one in five** findings has a shape a lint rule or a test gate can refuse. That fifth is not mostly new work: the unused-export, line-cap, shrink-only baseline, whole-read, query-plan, prompt-in-code, refusal-prefix, send-signature, and real-time-in-tests rules landed in the last days of this window and now cover the shapes reviewers had been repeating. What is still open, and worth adding, is the shortlist above, and it is a further **6–8%**, not a second half.

The other **four fifths** are judgment. The biggest block by far is the one-off behavior row, about **1,300 findings, 68%**: a wrong result, a stuck state, a case the author did not think of. It does not cluster into a lint pattern. The slices a reviewer should still read on purpose, because they recur as themes even though each instance is different, are:

- Phone and card behavior, including what an old build does with a new field (~250 in the one-off pile, plus the 34 "what a person sees" and much of the wire/fixture group).
- Matters, memory, and people: the wrong row kept, the wrong store written, a deletion that does not reach (~190).
- Lifecycles that get stuck or overwrite in-flight work (~60, and more inside the one-off pile): waits, undo, settle, a warm task that outlives its run.
- Desk turns and wakes (~75): a stop, a steer, a spending check, a session handed back wrong.
- The same job written twice (~35 of the duplicate group) and a name or a comment that drifted (~25 of the doc group). Those look mechanical and are not, once the textual clone and the dead path have been taken out by Fallow and `instructions-paths`.

A review that stopped reading diffs and only watched the gates would still miss roughly **three quarters** of what these reviews caught. The gates are worth having because that remaining quarter is the same shapes over and over, and because the judgment work gets easier once the diff is no longer full of dead code, full scans, and tests that sleep.
