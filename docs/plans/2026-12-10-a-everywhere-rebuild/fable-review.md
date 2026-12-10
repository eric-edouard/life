# Fable review: A-Everywhere Rebuild master plan

10 December 2026. Reviewer: Claude Fable 5.2, independent, read-only (no code, data, `plan.md` or git touched).
Reviewed: `plan.md` §0–§10 in full, Appendix B index (all 177 rows, machine-checked), Appendix A cards spot-checked.
Checked against: `broad.md`, `scoreboard.json` (both scorers' raw evidence), `docs/health/map.json` on `main`,
`grid.md`, `health.py`, both behaviour audits, `docs/builders.md`, `AGENTS.md`, `c0bcdc411`, `fe75f578d`,
`scripts/merge-pr.ts`, `scripts/check.ts`, `scripts/check-scope.ts`, `core/lock.ts`, `core/platform.ts`,
`0d69a96ff` and `fd16cd81f^` sources, live quotas (`load-balancer/pick.py`), `launchctl`, GitHub (#3003, #2977, #2881).

## Verdict

**Revise, then go.** The spine is right (gates → move → one engine → fan-out → audit → A loop → one migration) and
the coverage is real: 177/177 criteria and 14/14 findings each have one owner; I found no orphan. But the plan is not
yet safe to hand to an orchestrator: 6 blockers (B1–B6) would cause either a fabricated owner approval, a silent
behaviour change, or a stalled fan-out, and the 4 new owner rulings touch about 30 lines. 24 must-fixes below, each with
its exact fix. Recommended structure: **16 batches instead of 21** (Wave 2: 12 instead of 17; 14 landings instead of 18).

Facts verified while reviewing (so nobody re-checks):

- **#3003 is merged** (`dda33934e`, 08:07 UTC), without the 7 fixes: the doc on `main` still says `watcher`, sets two
  env vars, and has `trial/phone`. I could not find my earlier review text on the PR (no comments); I verified each of
  the 7 items in §8.1 against the merged doc and the code instead. All 7 are real and correctly stated.
- **Accessibility is already out of the map**: `7d8c02343` on `main` (the owner's own commit) removed
  `phone.frontend.accessibility` and the accessibility clause of `phone.gating.screen-rules`.
- Life is fully stopped: no `com.ericedouard.life*` job is loaded. #2977 and #2881 are open. 70 open `debt` issues
  (cap 80). 112 git worktrees exist, 15 of them `r2`.
- Quotas now: **Claude Primary (`claudeAgent`) 49.5% left**, resets 16 Dec 12:00 UTC, burning 2.5%/h;
  **Antigravity 37.2% left**, resets 13 Dec 02:30 UTC; Claude Overflow 0% (resets 15:00 UTC today); Codex 100%.

---

## Must-fix

### Blockers

**B1. The plan writes owner approvals the owner has not given.** Wave 0 item 4 appends "Owner OK (10 Dec 2026)" for
index DDL on the live archive to `.claude/rules/sources.md`; §3.5 encodes findings 6, 7, 8 as "confirmed defaults";
R8 says "mention them so he can overrule". `AGENTS.md`: a change to the archive needs his OK, and "only his own words
count, never another agent quoting him". Findings 6 and 8 also *keep* a Round-1 drift, which is exactly what he asked
never to slip through.
Fix: Wave 0 sends him **one** structured question with these four yes/no items (plus B2's list and M1's map edits)
before any affected build; the `sources.md` line is pushed only after his yes, quoting his words and time. Builders
of B-MATTERS, B-HOST, B-DESK and B-CAPTURE start on their other criteria meanwhile. Delete the phrase "confirmed
default" from the plan.

**B2. Rule 3 ("plumbing only") contradicts the A anchors, and the plan says "Owner questions: none expected".** These
planned A fixes change what Life does or shows:

| Batch | Change the A anchor forces |
|---|---|
| B-MAC | Failure reason shown in the menu bar (new UI and new words: needs the life-design skill and Gemini-written copy); restart backoff instead of every 5 s |
| B-DESK | Startup withdraws cards and clears watches of stopped agents; a stopped agent surfaces as a card; stop checked before each turn |
| B-MODELS | Heavy runs on the Claude engine stop at a quota reserve (today only Codex has one); `spendGuard` on every model-calling CLI step |
| B-RELAY | Per-key caps, idle timeouts, ACME rate limit (new refusals) |
| B-VOICE | Claim order (unattempted jobs first); search probes capped by an absolute ceiling (results can differ) |
| B-CAPTURE | One bounded slice per copier pass (first copy of a large source takes several passes) |
| B-HOST | Status shows last verified backup and each job's last failure; in-flight guards skip overlapping minute jobs |
| B-PHONE | Onboarding pills and buttons re-skinned onto the design system (visible) |
| B-KIT | LRU bounds evict thumbnails and pages (reloads) |
| B-CONNECTOR | Paging on five read tools (already approved in H6: list it so audits do not flag it) |

Fix: add this table to the plan as "A-forced changes", get one yes/no per row in the Wave 0 question, and add the
approved rows to the Wave 4 auditors' approved list. A row he refuses becomes a map-anchor amendment (M1), not a
silent B.

**B3. The 0d69a96ff contract rests on reviewers reading diffs that will be unreadable.** After W1-MOVE (every memory
file moved, `memory-files.ts` split six ways) and the scripts split, `git diff -M 0d69a96ff..HEAD -- <globs>` is tens
of thousands of lines with broken rename detection; a medium-effort reviewer cannot "read BEFORE and AFTER for every
changed rule" and will write "0 unintended drifts" anyway. Round 1 proves it: two blind auditors each missed what the
other found.
Fix: W1-GATES adds one deterministic gate, before any move:
- `scripts/gates/behaviour-baseline.json`, generated once from `0d69a96ff`: every production `SCREAMING_CASE`
  constant with a literal value (number, string, regex), every prompt file's hash, every connector tool name and
  `says` text, every refusal string, `UICopy`/`PhoneCopy` strings, settings defaults, launchd schedules, CLI command
  names, voice OpenAPI routes. Keyed by name, not path, so moves do not matter.
- `behaviour-baseline.test.ts` in `STATIC_TESTS` compares HEAD to it; a difference passes only when listed in
  `approved-drift.json` (name, before, after, the owner ruling or §3.5 row).
- Seed `approved-drift.json` with the 11 approved changes and the current Round-1 drifts; each §3.5 fix **removes**
  its line. It would have caught findings 1, 5 and 11b mechanically.
Reviewers then spend their effort on logic drift only. Review template (d) becomes: baseline gate green, plus read
BEFORE and AFTER of every function whose control flow changed.

**B4. Finding 7 restores the wrong rule.** `0d69a96ff:memory/matters/close-retired-matters.ts` says: `closed` (or
`dropped` when every ending was a Drop) **when each step ended on a record, else `closing`**. So one link ending
among record endings also asked him. The plan's row 7 restores `closing` only "when every ended step is `by: link`",
and lets the mixed case fold-close.
Fix: row 7 becomes "any ending not resting on a record (a link, an agent's report) → `closing` once, never
fold-close; all on records → close; every ending a Drop → `dropped`". B-MATTERS' plan must quote the BEFORE function
and test the three cases (`matter-link-only-endings-ask-him`, plus `matter-mixed-endings-ask-him`,
`matter-all-drops-dropped`). Wave 5 adds: list every matter that flips open → closed on replay, to the owner, before the run.

**B5. Landing rewrites the reviewed `Head:` and would merge unreviewed conflict resolutions.** §5.2 runs
`sed "s/^Head: .*/Head: $(git rev-parse HEAD)/"` after the rebase. The door already accepts a clean rebase by itself
(`rebasedReviewOf` in `scripts/merge-pr.ts`: the reviewed tree merged onto base). The `sed` only matters when the
rebase conflicted, which is exactly when the tree changed without review.
Fix: delete the `sed` line. Clean rebase: land as is. Conflicted rebase: the builder resolves in a commit with trailer
`Agent-Step: review-fix`, the same cross-provider reviewer type reads the `git range-diff` only (minutes), and the
commit is listed under `Fixes after review:`.

**B6. The fan-out is not actually disjoint.** Verified in the code:
- **B-MODELS** edits other batches' files: its inline prompts live in `memory/needs.ts` (B-MEMORY),
  `events/events.ts` (B-DESK), `host/http/mcp.ts` (B-CONNECTOR); both scorers' `quota-budgets` and `one-entry` fixes
  touch `host/processing-steps.ts`, `host/spending.ts`, `host/integrations.ts`, `memory/imports.ts`,
  `memory/spends.ts`, `memory/schedule.ts`, `core/runtimes.ts`, `core/prices.ts`, `desk/runtimes/pi/pi-runtime.ts`. It also
  names `scripts/evals/*` paths that exist only after W1-GATES. It cannot be in Tranche A.
- **Rule 17 blocks criteria the plan assigns to Wave 2.** `matters.structure.matter-files`,
  `decisions.structure.card-files`, `capture.structure.source-files`, `connector.structure.tool-files` need splits and
  renames of files imported from other areas (`matter-list.ts`, `matter-folds.ts`, `agent-questions.ts`).
- **B-HOST** edits `core/lock.ts` (`chat-sync` service), which B-FOUND owns. Undeclared.
- **W1-GATES is not purely non-production.** `package.json` is strict production, and so are
  `scripts/{app,bundled-tools,helper,windows}.ts` by exact path in `isProductionFile`, `.work-on-code.json` and `AGENTS.md`.
Fix:
1. Rule 17 becomes: "Folder moves happen only in W1-MOVE. A Wave-2 batch may split or rename its own files and
   change **import lines only** in other areas, declared in its plan." Import-line conflicts are mechanical.
2. W1-MOVE also moves the three inline prompts to `prompts/*.v1.md` byte-identical (a pure move, already
   Fable-reviewed, with a byte-identity test). Models then merges into B-BASE in Tranche B (see the table), with the
   nine caller files above as declared hunks, landing first in Tranche B.
3. Declare B-HOST's `core/lock.ts` hunk; it exports a runtime `SERVICES` array (today `Service` is only a type, so
   R14's "B-MIGRATION reads `Service` from code" is impossible as written).
4. W1-GATES leaves the four build scripts at `scripts/` root, and its `package.json` script-path edit rides in the
   W1-MOVE PR (first production landing). Until then the old script paths keep a one-line re-export.

### The four new owner rulings

**N1. Builders split (ruling 1).** Replace §2.3, §3.2, rule 15's hard-coded trailer and §6 with the table in
"Recommended batch and model table". Rules that change with it:
- Code review is cross-provider, fresh thread: Gemini-built → Claude Opus; Opus-built → Gemini 4 Neon. Never Codex,
  never Fable. §6.3's `Reviewed-by: claude-opus-5-5` becomes the reviewer's own model.
- Trailer: `Agent-Model:` names the actual builder (`anthropic/claude-opus-5-5` or `google/gemini-4-neon`).
- Rule 25 (no mid-turn steer) and the `reset --hard origin/main` first command stay for **Gemini** threads. Claude
  threads take a mid-turn message, so shared-blocker broadcasts reach Opus builders at once.
- A review never falls back to the builder's own provider when a quota is short: it waits.
- Which Claude bucket: the plan targets `claudeAgent`, which is **Claude Primary**; his standing note says delegated
  work runs on Overflow, never Primary. Overflow is at 0% now. One line in the Wave 0 question: "Opus builders on
  Primary: yes?"

**N2. No wheels (ruling 2).** Remove: §0 rows 11 (the `wheels-todo.json` mention) and 12; B-KIT "Wheels" line; B-RELAY
"Wheels (verified replace)" lines (no `cbor-x`, no `apns2`, so no new dependency and no `SECURITY.md` check); §4.1
B-RELAY "homemade CBOR and APNs code (wheels)" and its target `< −300` → `< 0`; R11; the Debt plan's "homemade CBOR
and APNs code". §7.2 step 3: add to the audit task "skip step 5 (wheels check), owner's word", as the 0731 run did,
or each Wave 4 round starts one.

**N3. Accessibility nuked (ruling 3).** The map part is done (`7d8c02343`); Wave 0 only runs `health.py check` to confirm.
Update the plan:
- Counts: **183 counted, 176 below A, target 187/187** (not 184 / 177 / 188) in §1, §3.4, §7.2, §10, Appendix B title.
- Remove Appendix B row 132, the Appendix A card (lines 1928–1931), R1, and B-PHONE's "accessibility A" live proof.
  B-PHONE owns 8 criteria.
- Finding 14: drop `phone-accessibility-labels` and "accessibility checks"; keep `phone-ui-copy-curly-apostrophes`.
- The `phone.gating.screen-rules` card (lines 1939–1941) quotes the old anchor: refresh it from the map.
- W1-GATES deletes `scripts/design-accessibility.test.ts` and its entries in `DESIGN_TESTS`.
- Dropped from B-PHONE and B-KIT: VoiceOver labels, the 44-point audit, WCAG contrast, the Reduce Motion switch of the
  29 `.animation` calls. **Kept** under `atomic-tokens`: `minHeight` instead of fixed heights, token fonts that scale,
  and the `lineLimit(1)` guards, so text never clips.
- Add "accessibility checks removed (owner, 10 Dec)" to the Wave 4 auditors' approved list.

**N4. Slow and flaky tests, bottlenecks (ruling 4).** The plan says the opposite in four places.
- Rule 13 / L4 ("run alone twice, note it, move on") and W1-GATES "a filed flake carries a due date (7 days)" →
  "A slow or flaky test met during a build or a landing is deleted in the same push and logged in the batch's one
  tracker issue. If it guards a named regression case, the case is re-homed first on a fast deterministic test
  (injected clock, fakes)." This also meets the `repo.gating.speed-flakiness` A anchor ("fixed or removed within a
  stated time": the stated time is now zero).
- Define "slow" or nobody can apply it: W1-GATES records per-file test times (the same A anchor asks for per-step
  times) and adds a `slow-tests` gate: a test file over **5 s alone** fails. Pick the number from one timed run.
- **One tracker issue per batch**, a comment per deleted test, not one issue each: 70 `debt` issues are open and 80
  triggers a forced burndown.
- §6.1 brief: every completion report ends with `Bottlenecks hit & eliminated:` (or "none"). §5.5 step 3: a shared
  tooling or check bottleneck comes to the orchestrator in one line; the orchestrator fixes it once and broadcasts.
  Add a "Bottleneck" column to the sweep table.
- §6.3: the reviewer checks each deleted test has its tracker line and its case re-homed.
- `docs/builders.md` still says "rerun once, then file an issue": update it in Wave 0 (non-production).

### Map and criteria (Wave 0)

**M1. Four anchors need amending, in the same owner-approved map edit as the 4 new criteria.**

| Criterion | Problem | Exact fix |
|---|---|---|
| `desk.scale.event-retention` | Question says "retired", A says "cleanup"; Gemini's fix is to prune. His ruling: history unlimited. Opus already accepts keeping rows | Question: "Does consumed desk-event history stay out of tick work, every row kept?" A: "Old consumed rows have no influence on tick work, every row is kept (owner ruling: unlimited history), and a tick-budget query-plan test holds it". Then **drop the `event_history` table and its store step**: the three scanning queries the scorers cite get indexes or bounds. Fewer moving parts on a strict path, no second copy to keep consistent. Same word fix in `desk.gating.lifecycle-work` ("retention") |
| `repo.gating.merge-gate` | The A anchor already fits no-CI ("neither can be skipped without leaving a trace"); "No CI" is a documented decision (`docs/operations.md:99`). Only Gemini's fix asks for a workflow | Keep the plan's fix (door trailer, sweep, pre-push record), which is Opus's fix verbatim. Add to the question: "(no CI, documented: the trace is local)". Put the no-Actions ruling in `AGENTS.md` too, so a scorer reads it as a written choice |
| `kit.native.background-budget` | "Battery use is measured and recorded" needs his pendant and phone; Opus already grades B on code alone | A: "Each background activity has a stated budget enforced in code, its wake-ups and CPU time are logged against it, a test fails past budget, and work backs off on low power". A real battery run stays in Wave 5's live proof as a record, not as the gate. Delete R3's dependency |
| `phone.frontend.render-cost` | "Profiled on the longest **real** thread" means his data | "…profiled on a made-up thread at least as long as the longest real one (a count, no content), result recorded". A simulator performance test on fixture data proves it. Delete R2's "ask the owner before profiling his phone" |

Also flag in B-TOOLING's brief: `tooling.infra.release-rollback` A asks that **every** target rolls back by itself and
that a release that keeps rolling back is surfaced within one cycle. The plan covers relays and the Mac swap, but for
the phone only "feed verified". Add: keep the previous `.ipa` and re-serve it on a failed verify, and one "rolled back
twice" mail.

**M2. One map edit for globs, not two PRs, and no waiting on a merge.**
- `docs/health/map.json` is `docs/**`: non-production, straight to `main`. The owner pushed `7d8c02343` that way
  himself. Replace "map PR for the owner to merge" and R9 with: his yes in chat on the listed edits, then the
  orchestrator pushes.
- Wave 0 pushes the **criteria** edits (4 new, M1's amendments). Builders read anchors from the map, so they must be there first.
- The **globs** change once, right after the last structural landing (start of Wave 4), written from the real tree and
  proved by `health.py check` printing no drift. Nothing is scored between Wave 0 and Wave 4, so pre- and post-move
  globs never need to coexist. (They could: `health.py` treats a glob matching nothing as drift, not an error. But a
  folder list guessed in Wave 0 would be wrong by Wave 4: `desk/integration/`, `host/settings/`, the Kit targets.)
- Use explicit stage folders for `memory`, not `memory/**`: `health.py` matches with `fnmatch`, where `*` crosses
  `/`, so `memory/**` would also claim `decisions/` and `matters/`.

**M3. The scripts split breaks the map and the plan's own paths.** 26 criteria name `scripts/<file>` in their A anchor
or `measured.command` (6 measured), and the map's `hubs` list names `scripts/imports.test.ts` and
`scripts/retiring.json`. After W1-GATES moves them to `scripts/gates/`, scorers find the named file missing and
measured commands fail. §3.3.3, W1-MOVE and rule 21 also use the old paths.
Fix: W1-GATES owns, in its own push, a mechanical rewrite of every `scripts/…` path in `map.json` (anchors, measured
commands, hubs), re-runs each measured command to prove it still prints a number, and regenerates the path lists in
`rebuild-briefs/a/`. Add to `acommon.md`: "paths in your cards are at `27b2fa5d4`; follow renames".

### Wave 1

**W1. Tranche A starts when W1-GATES is on `main`, not "during Wave 1".** Every batch edits script hubs
(`retiring.json`, `line-caps.json`, `surfaces.test.ts`); starting before the split means rebasing over 159 moved files.
W1-GATES is hours of work: wait for it.

**W2. W1-ENGINE must not be built in parallel with W1-MOVE and rebased.** It rewrites `memory/index-writer.ts`,
`matter-index*.ts`, `draft-send*.ts` and each source's `send`: the very files W1-MOVE moves and splits. Rebasing a
−1,500-line rewrite across a mass rename is the worst conflict in the plan.
Fix: during W1-MOVE, the ENGINE builder writes its plan (Fable review) and the **new files only**: `core/projection.ts`
with its crash, torn-tail and inode tests, and `core/refused.ts` kinds. The call-site switch and the refusal sweep start
from `origin/main` after W1-MOVE merges. Two commit groups in one PR (engine; refusal carrier) so the reviewer can diff
every refusal string against `0d69a96ff` on its own.

**W3. W1-MOVE scope.** Folder moves, the three prompt moves (B6), the `package.json` hunk (B6). It does **not** decide
matters subfolders "if known now" (delete that line; rule 17 as amended covers it). Its review check stays: renames
plus import lines only, and compiled worker URLs (`build-server.ts`, `worker-urls.ts`), `import.meta.dir`-relative
paths and path strings in scripts are grepped in the same commit (L6).

### Landing and quotas

**L1. The first push is missing from the runbook.** A PR cannot be opened by REST before its branch is on origin, and
rule 22 says builders never push. Add: after the build, the orchestrator makes **one** scoped default-lane push (this
is the checked head the reviewer reads) and opens the PR. At head of queue: one rebase, one `HEAVY_LANE=land` push. That
is consistent with `c0bcdc411` (it forbids a default-lane *rebase* push before `land`, not the first push).

**L2. Budget the "changed tests repeated" step.** On a landing, each edited test file runs 3 times and each new one 10
times (`scripts/check.ts:385`; "10 for all took 14 minutes on 128 files"). An A-round batch edits hundreds of test
files: expect +10 to 15 minutes on the W1-MOVE and B-MEMORY landings. Time W1-MOVE's landing, put the number in the
ETA, and treat any flake it finds under N4 (delete and log), never as a retry.

**L3. Land only while the builder thread is idle** (the orchestrator pushes from the builder's worktree), and the
builder waits on a check in one foreground command with a timeout, as `docs/builders.md` says; plan rule 23's "end your
turn" applies to the orchestrator only. Everything else in §2.4 and §5.2 uses `c0bcdc411` and `fe75f578d` correctly:
head-of-queue only, `--check-only --ignore-base` first, preflight outside the lane, `--parallel=8/4`, warm
`.build/tsc*.tsbuildinfo`, REST-only door.

**L4. Quota: the plan's "17 warm Gemini builders" cannot run on 37% of Antigravity, and ten Opus builders at once
would empty Claude Primary in under a day at today's burn.** Fix, in §2.3 and R10:
- Run `pick.py` before each start. Never start a builder on a bucket under 20% with more than 24 h to its reset.
- Until 13 Dec 02:30 UTC Antigravity is the scarce one: only the three Tranche A Gemini builders (B-APPLE, B-MAC,
  B-VOICE) plus Gemini reviews of W1. B-BASE, B-HOST and B-TOOLS-DOCS start after the reset, which is about when
  W1-ENGINE lands anyway.
- Opus builders: at most 3 at once, in this order: W1 trio and B-RELAY, then B-MATTERS, B-CARDS, B-CAPTURE, then
  B-MEMORY, B-DESK. Sonnet helpers take every mechanical sweep.
- A critical batch is never demoted to Gemini to save quota: it waits for the reset. He is told once, with the ETA.
- Wave 4: each full scoring round costs both buckets (16 areas × 2 scorers, Opus at high effort). The code review
  already checks every A clause, so run one full round, then `--since last` only.
- Codex sits at 100% and may do plan reviews by his standing rule. Offer him, in the Wave 0 question: "non-critical
  plan reviews (B-APPLE, B-MAC, B-TOOLS-DOCS) on Codex to spare Claude?" Default stays Opus.

### Wave 5 (migration)

**G1. Do not rebuild the 8 retired release steps blind.** `fd16cd81f` is titled "Delete **already-run** release
migrations": they ran at every start of his installed app. Writing 8 rewrites with 8 tests for data that is very
likely already converted resurrects about 450 deleted lines.
Fix: the migration's dry run **counts old-shape lines** for each of the 8 (one predicate each, taken from
`fd16cd81f^:host/migrate.ts`: `isOldCorrection`, `attention:` keys, old decision names, `OLD_FILE`, missing senders,
the seen-decisions file, old calendar tags, retired settings keys). Count 0 on the copy and on the live preflight:
recorded in the report, no rewrite code. Count above 0: that one rewrite is implemented with its test. This is still
"zero discrepancy", proved instead of assumed. Regression case stays `final-migration-replays-retired-release-steps`,
now asserting the counts.

**G2. The retired settings keys are seven, not four.** Finding 3 and §8.1 list `desk.handOut`, `desk.asksAnsweredBy`,
`personal.relationshipReads`, `voice.backups` (from `withoutRetiredOf`). `migrate.ts` also dropped top-level `agents`,
`notifications` and `aura` (`GONE`). All seven go in the count of G1.

**G3. Locks.** Fable 3 is right (`watch`, not `watcher`; `chat-sync` as the fifth once B-HOST adds it, via the runtime
`SERVICES` array of B6). Add to the preflight: the night's own lock (`NIGHT_LOCK` in `memory-lock.ts`, separate from
`locked`), and "no `com.ericedouard.life*` launchd job loaded" (the voice server is its own process and holds no
service lock, yet its store is migrated).

**G4. Fable 1 detail.** `core/platform.ts` throws when `LIFE_MACHINE_DIR` is set on his own Life. So the copy proof sets
all three variables, and the real run sets none; the plan's "every proof command sets all three" must not leak into
the run step.

---

## Answers to the six questions

1. **Granularity.** 17 Wave-2 batches is too many; 8 would mix strict and non-strict work or make PRs no reviewer can
   hold. Merge only where the files already couple: Kit + Phone (the Kit target split rewrites every phone import; the
   plan already orders them and declares hunks), Decisions + Connector (shared card-state fold, `request_decision`,
   findings 5 and 12, typed refusals), Memory + Add-ons (add-on hooks and deletion keys register into memory),
   Foundations + Models (both small, both land first), Tooling + Repo docs (both non-production, both last). Result:
   12, with 4 fewer landings and 5 fewer review threads.
2. **0d69a96ff contract.** Not airtight: B1 (approvals by default), B2 (forced changes unlisted), B3 (unverifiable
   diffs), B4 (one fix restores the wrong rule), B5 (conflict resolutions unreviewed). Also: the three non-production
   batches get no review at all, yet B-TOOLING changes release and rollback behaviour; give its `release-main.sh` and
   `swap-life.sh` hunks one fresh Opus read. Register every new case id where `scripts/cases-check.ts` reads, so the
   final test purge cannot drop one.
3. **Wave 1 and the map.** GATES → MOVE → ENGINE is right, with W1, W2, W3, M2 and M3.
4. **Criteria vs rulings and hardware.** M1. Capture's `(at)`/`(seenAt)` indexes: right fix, needs his own yes (B1).
   Fold-close and link-only: B4. `matter.woke` vs `leasedWatchesOf`: deleting the display is right if he confirms
   facts-only wakes (B1); if he says restore, B-DESK restores `wakeFiltersOf` from `0d69a96ff` instead.
5. **Migration.** All 7 items correct; #3003 is merged; add G1–G4.
6. **Speedups and quota.** L1–L4.

---

## Recommended batch and model table

Opus + Sonnet where a mistake is silent and costly (data, sends, trust boundary, concurrency, or nothing reviews it).
Gemini + Hydrogen where the compiler and the gates catch mistakes. Code review always the other provider.

| # | Batch | Was | Wave | Criteria | Builder + helper | Plan review | Code review |
|---|---|---|---|---|---|---|---|
| 1 | **W1-GATES** | same | 1, first | 7 + 2 new | **Opus + Sonnet** (the merge door, scrub and baseline gate; no verdict follows it) | Fable | none required; one Gemini read of door, pre-push and scrub hunks |
| 2 | **W1-MOVE** | same | 1, second | 4 + 1 new | **Opus + Sonnet** (blocks everyone; touches every strict path; takes mid-turn steer) | Fable | Gemini 4 Neon |
| 3 | **W1-ENGINE** | same | 1, third | 1 (feeds 12) | **Opus + Sonnet** | Fable | Gemini 4 Neon |
| 4 | **B-APPLE** | B-KIT + B-PHONE | 2A | 21 | Gemini + Hydrogen | Opus (Fable if the plan changes OAuth or MacLink logic) | Opus |
| 5 | **B-MAC** | same | 2A | 6 + 1 new | Gemini + Hydrogen | Opus | Opus |
| 6 | **B-VOICE** | same | 2A | 16 | Gemini + Hydrogen | Fable (auth, store) | Opus |
| 7 | **B-RELAY** | same | 2A | 4 | **Opus + Sonnet** (public trust boundary) | Fable | Gemini 4 Neon |
| 8 | **B-BASE** | B-FOUND + B-MODELS | 2B, lands first | 14 | Gemini + Hydrogen | Fable (`prompts/`) | Opus |
| 9 | **B-CAPTURE** | same | 2B | 14 | **Opus + Sonnet** (the archive is the only copy; watermarks; each `send`) | Fable | Gemini 4 Neon |
| 10 | **B-MEMORY** | B-MEMORY + B-ADDONS | 2B | 19 | **Opus + Sonnet** (`memory/` writers) | Fable | Gemini 4 Neon |
| 11 | **B-CARDS** | B-DECISIONS + B-CONNECTOR | 2B | 20 | **Opus + Sonnet** (send door, connector) | Fable | Gemini 4 Neon |
| 12 | **B-MATTERS** | same | 2B | 13 | **Opus + Sonnet** (ledger writers, 9 findings, #2881) | Fable | Gemini 4 Neon |
| 13 | **B-DESK** | same | 2B | 16 | **Opus + Sonnet** (strict, recovery, store steps) | Fable | Gemini 4 Neon |
| 14 | **B-HOST** | same | 2B | 12 | Gemini + Hydrogen (mostly structure; strict files held by the plan review) | Fable | Opus |
| 15 | **B-TOOLS-DOCS** | B-TOOLING + B-REPO | 2B, last | 9 | Gemini + Hydrogen | Opus | none required; one Opus read of release and swap hunks |
| 16 | **B-MIGRATION** | same | 5 | n/a | **Opus + Sonnet** | Fable | Gemini 4 Neon |

Totals: 16 batches (was 21). Builders: 10 Opus, 6 Gemini. Plan reviews: 13 Fable, 3 Opus. Code reviews: 9 by Gemini,
5 by Opus, plus 2 light reads. Production landings: 14 (was 18).

Landing order: W1-GATES (push) → W1-MOVE → W1-ENGINE → B-RELAY → B-MAC → B-APPLE → B-VOICE → B-BASE → B-CAPTURE →
B-MEMORY → B-CARDS → B-MATTERS → B-DESK → B-HOST → B-TOOLS-DOCS (push). Hard order only: W1 before Tranche B; B-BASE
first in Tranche B (its declared hunks); B-CAPTURE before B-MATTERS and B-HOST (mail lookup).

---

## Nice-to-have

1. §7.2 step 1 moves the 0731/0732 runs and `readings.jsonl` into an archive folder. Keep them: a run without
   `--since` already scores everything, and the readings are the only proof of the C → A trend.
2. Wave 0 cleanup: 112 worktrees exist. Remove every merged or empty one, not only the 15 `r2` ones, before 16 warm
   worktrees with `node_modules` and Swift `.build/` are added.
3. Appendix B is printed before Appendix A; swap them. Appendix A cards carry pre-split `scripts/` paths (M3).
4. §3.2 says B-MEMORY "(14) + size-cap" while §4 says 15: same thing, say it one way.
5. B-TOOLING's nightly e2e "required green on the release sha" while Life is stopped: state that it first runs at the
   Wave 5 restart, so nobody waits for it in Wave 3.
