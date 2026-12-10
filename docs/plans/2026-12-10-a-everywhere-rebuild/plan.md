# A-Everywhere Architecture Rebuild (Round 2): master orchestration plan

10 December 2026, revised after Claude Fable's critical review (`fable-review.md` beside this file; every must-fix
applied, see the Revision Log at the end). Plan only: no code, data or PR touched. Executed by one fresh orchestrator
thread from Wave 0 to Wave 5. This file is the source of truth for that thread; re-read it after every compaction.

## 0. Sources (read before acting)

| What | Where |
|---|---|
| Fresh health audit at `27b2fa5d4` (Android skipped) | `~/Work/codebase-health/life/2026-12-10-0731/{broad.md,report.md,scoreboard.json}` |
| Health map (accessibility dropped by the owner in `7d8c02343`) and scoring rules | `docs/health/map.json` on `main`, `~/.agents/skills/codebase-health-audit/{SKILL.md,grid.md}` |
| Dual blind behaviour audit `0d69a96ff → 27b2fa5d4` | `docs/handoff/2026-12-10-rebuild-behaviour-audit.md` (merged), `…-opus.md` (raw) |
| Fable's review of this plan | `docs/plans/2026-12-10-a-everywhere-rebuild/fable-review.md` |
| Round-1 lessons (21) | `~/.t3/worktrees/life/t3-2db0ade9-5ee70a77a0dd6a5a/rebuild-briefs/hcommon.md` |
| Landing and check speedups | `c0bcdc411` (head-of-queue rebasing, `--check-only --ignore-base`, `heavy.sh` preflight passthrough, REST/429-resilient `merge-pr.ts`, per-PR data-change files), `fe75f578d` (`--parallel=8` landing tests, `--parallel=4` voice tests, incremental `.build/tsc*.tsbuildinfo`) |
| Builder and repo rules | `docs/builders.md`, `AGENTS.md`, `.claude/rules/*.md` |
| Final archive migration plan (merged as #3003, `dda33934e`, **without** Fable's 7 must-fixes) | `docs/plans/2026-12-10-final-archive-migration/plan.md` |
| Stored-shape inventory | `docs/plans/2026-12-10-rebuild-data-changes/` (`00-initial.md`, `01-voice-store-v3.md`; one file per batch from now) |

Superseded: `rebuild-briefs/r2common.md` and `rebuild-briefs/r2/*.md` targeted **B**; this plan targets **A**.

## 1. Executive summary

| Metric | Value |
|---|---|
| `BEFORE` (behaviour baseline, before Round 1) | **`0d69a96ff`** (#2958) |
| `ROUND1_AFTER` (health baseline) | **`27b2fa5d4`** (#2992) |
| Counted criteria on `main` (`7d8c02343`) | **183** (the run also scored `phone.frontend.accessibility`, since retired by the owner in `7d8c02343`) |
| Below A today | **176**, each owned by exactly one batch (§3.4; Appendix A cards; Appendix B index) |
| New criteria (Wave 0 map edit, after the owner's yes) | **4**: `foundations.structure.wire-home`, `repo.gating.honest-fixtures`, `repo.simplicity.compatibility-inventory`, `mac.native.failure-visible` |
| Target | **187/187 A** (`android` parked: `--skip android`) |
| Behaviour-audit findings to reconcile | **14/14** merged findings + 3 minor notes, each with one owner and a regression case (§3.5) |
| Batches | **16**: 3 in Wave 1, 12 in Wave 2, 1 in Wave 5 |
| Builders | 10 Opus 5.5 + Sonnet 5.5 helper; 6 Gemini 4 Neon + Hydrogen helper |
| Plan reviews | 13 Claude Fable 5.2, 3 Claude Opus 5.5 |
| Code reviews (always the other provider) | 9 by Gemini 4 Neon, 5 by Opus 5.5, plus 2 light reads of non-production hunks |
| Production landings | 14 (W1-GATES and B-TOOLS-DOCS push to `main`) |

The spine: **honest gates first** (including a behaviour-baseline gate keyed by name, so the `0d69a96ff` contract is
checked by code, not by reading diffs), then **one great move**, then **one projection engine** in `core/` whose cursor
the write paths use, then the fan-out, the behaviour audit, the A loop and one migration. The F-to-A outliers each have
an owner: `relay.server.bounded-state` (B-RELAY), `mac.native.supervision` (B-MAC + B-TOOLS-DOCS swap rollback),
`phone.frontend.{atomic-tokens,view-state}` (B-APPLE), `capture.gating.read-performance` (B-CAPTURE),
`matters.gating.indexed-retirement` (B-MATTERS), `tooling.gating.tool-tests` (W1-GATES).

## 2. Wave 0 Owner Approval Gate (ask once, before Wave 1)

Nothing below is approved until the owner answers in chat; only his own words count (`AGENTS.md`). The orchestrator
sends **one** structured question (`AskUserQuestion`, or one plain message with numbered yes/no lines if the tool
cannot hold it all), records each answer verbatim with its time in §11's tracker, and acts only on yeses. A batch
whose item is pending starts on its other criteria; a "no" becomes a map-anchor amendment or a restore, never a silent
B. Approved items are added to the Wave 4 auditors' approved list.

### 2.1 Data and behaviour items

| # | Question (yes/no) | If yes | If no |
|---|---|---|---|
| A1 | Add index-only DDL to the live capture archive (`(at)` on whatsapp, bridged and github messages, phone calls, screen events; `(at)`/`(seenAt)` on note versions), applied once by the final migration, no table/row/column change? | Push the approval line to `.claude/rules/sources.md` quoting his words and time; B-CAPTURE builds `read-performance` to A | `capture.gating.read-performance` gets an anchor amendment (map edit) or stays below A with his reason |
| A2 | Matters close at read the moment their last actionable step ends (Round-1 drift, finding 6): keep? | Pin it with `matter-folds-closed-when-last-actionable-step-ends`; write it in `docs/product.md` | B-MATTERS restores the nightly `closeRetiredMatters` rule from `0d69a96ff` |
| A3 | Restore BEFORE's ending rule (finding 7): any ending not resting on a record (a link, an agent's report) → `closing` (ask him) once; all on records → closed; every ending a Drop → `dropped`? | B-MATTERS restores it (§3.5 row 7) | Keep the current fold-close for those too (pin, document) |
| A4 | Leased matter watches wake their agent only through facts-only `matter.woke` (finding 8): keep? | B-HOST deletes the `leasedWatchesOf` display; B-DESK deletes the stale comments | B-DESK restores `readMatterWakeFilters`/`wakeFiltersOf` from `0d69a96ff`; the display stays |
| A5 | Web-relay `dns.ts` name-shape check (note N3, never ruled): keep? | Keep | B-RELAY removes it |

### 2.2 A-forced changes (the A anchors change what Life does or shows)

| # | Batch | Change the A anchor forces | If no |
|---|---|---|---|
| F1 | B-MAC | Failure reason shown in the menu bar (new UI and words: life-design skill, Gemini-written copy); restart backoff instead of every 5 s | Anchor amendment for `mac.native.supervision`/`failure-visible` |
| F2 | B-DESK | Startup withdraws cards and clears watches of stopped agents; a stopped agent surfaces as a card; stop checked before each turn | Amend `desk.server.tick-recovery`/`desk.agent.spending-stops` |
| F3 | B-BASE (models) | Heavy runs on the Claude engine stop at a quota reserve (today only Codex has one); `spendGuard` on every model-calling CLI step | Amend `models.agent.quota-budgets` |
| F4 | B-RELAY | Per-key caps, idle timeouts, ACME rate limit (new refusals) | Amend `relay.server.bounded-state` |
| F5 | B-VOICE | Claim order (unattempted jobs first); search probes capped by an absolute ceiling (results can differ) | Amend `voice.scale.queue-progress`/`indexed-search` |
| F6 | B-CAPTURE | One bounded slice per copier pass (the first copy of a large source takes several passes) | Amend `capture.scale.bounded-ingest` |
| F7 | B-HOST | Status shows the last verified backup and each job's last failure; in-flight guards skip overlapping minute jobs | Amend `host.server.{backup-restore,job-supervision}` |
| F8 | B-APPLE | Onboarding pills and buttons re-skinned onto the design system (visible) | Amend `phone.frontend.atomic-tokens`/`phone.reuse.repeated-components` |
| F9 | B-APPLE | LRU bounds evict thumbnails and pages (reloads) | Amend `kit.scale.bounded-client-state` |
| F10 | B-CARDS | Paging on five connector read tools (already approved in H6; listed so audits do not flag it) | none needed |

### 2.3 Map edits (pushed by the orchestrator to `main` after his yes; `docs/**` is non-production)

| # | Edit | Exact change |
|---|---|---|
| M-a | Add the 4 new criteria | Anchors in §4 Wave 0 |
| M-b | `desk.scale.event-retention` | Question: "Does consumed desk-event history stay out of tick work, every row kept?" A: "Old consumed rows have no influence on tick work, every row is kept (owner ruling: unlimited history), and a tick-budget query-plan test holds it". Same word fix ("retention") in `desk.gating.lifecycle-work` |
| M-c | `repo.gating.merge-gate` | Anchor unchanged; question note "(no CI, documented: the trace is local)"; add the no-GitHub-Actions ruling to `AGENTS.md` so scorers read it as a written choice |
| M-d | `kit.native.background-budget` | A: "Each background activity has a stated budget enforced in code, its wake-ups and CPU time are logged against it, a test fails past budget, and work backs off on low power" (a real battery run stays a Wave 5 record, not the gate) |
| M-e | `phone.frontend.render-cost` | "…profiled on a made-up thread at least as long as the longest real one (a count, no content), result recorded" |
| M-f | Globs, once, at the start of Wave 4 | Written from the real tree after the last structural landing, explicit stage folders for `memory` (never `memory/**`: `fnmatch` `*` crosses `/`), proved by `health.py check` printing no drift |

### 2.4 Routing items

| # | Question | Default if no answer |
|---|---|---|
| R-a | Opus builders and Sonnet helpers on **Claude Primary** (`claudeAgent`)? His standing note says delegated work runs on Overflow, which is at 0% today | Wait for Overflow; never use Primary without his yes |
| R-b | Non-critical plan reviews (B-APPLE, B-MAC, B-TOOLS-DOCS) on Codex to spare Claude? | Opus |

## 3. Standing rules and invariants

These go verbatim into `rebuild-briefs/a/acommon.md` (Wave 0) and bind every builder, helper and reviewer. An earlier
brief that disagrees loses. Paths in briefs and cards are at `27b2fa5d4`: follow renames (`git log --follow`).

### 3.1 The 26 standing rules

1. **Goal:** every counted criterion in your batch reaches **A** against its exact A anchor in `docs/health/map.json`
   on `main`, not B. Read both scorers' evidence (Appendix A, `report.md`). Fix the cause, never only what a scorer saw.
2. **Behaviour baseline is `0d69a96ff`.** Every brief, plan review and code review compares against `0d69a96ff`, not
   only `27b2fa5d4`: (a) every Round-1 finding assigned to the batch is fixed or resolved as §4.5 says (after the
   owner's §2 answers), with its regression case; (b) zero new behaviour drift vs `0d69a96ff`. The
   behaviour-baseline gate (W1-GATES) checks named constants, prompts, tool texts, refusals, copy, defaults,
   schedules, commands and routes mechanically; reviewers read control-flow changes.
3. **Plumbing only.** Every feature and behaviour of the original code is kept. The only behaviour changes allowed are
   the §2.2 rows the owner approved and the §4.5 fixes. Anything else that changes what Life does or shows goes under
   "Owner questions" in the PR body and to the orchestrator at once; never decide it.
4. **Life stays STOPPED.** No backward compatibility, fallbacks, legacy readers, upgrade paths, deploy ordering or
   live-data migrations. Delete old code instead of adapting it. Redo the data model freely, never its meaning.
5. **Every stored-shape change** gets lines in its batch's own file
   `docs/plans/2026-12-10-rebuild-data-changes/<batch-id>.md`: what changed, how existing data maps. Derived stores
   say "rebuilt from source on first open". Never edit another batch's file.
6. **Never touch live data on disk**: `memory/`, the archive, `imports/`, the data repo, `~/Library/Application
   Support/Life`, `watch/voice.sqlite`. Tests use made-up data only. Nothing personal committed. Never print secrets.
7. **History is unlimited everywhere** (voice `change_log`, desk events, ledgers): never delete, trim, compact, move
   out or blank history; scale with indexes, cursors and bounded queries.
8. **No matter pins.** Life picks icon, goal, importance, projects.
9. **Golden rule.** Net-negative lines where possible, deletion over addition, and **one deterministic gate in
   `bun run check` for every rule you establish**, so the A sticks.
10. **Gates check the real thing:** production DDL and code paths, no test-only indexes or schemas, no folder-wide
    exemptions; every exemption is in the W1-GATES registry with a date and an open issue.
11. **Baselines only go down.** Never raise `line-caps.json`, `TOTAL_LINE_CAPS`, any inventory or `max`. Move or trim
    code, then lower caps to the real totals (cap == folder total).
12. **Never delete a `retiring.json` entry** while its issue is open: set its `max` to 0 (`close-epic` removes it).
13. **Slow and flaky tests (owner, 10 Dec):** a slow (over 5 s alone, the `slow-tests` gate) or flaky test met during a
    build or a landing is **deleted in the same push** and logged as one comment on the batch's single tracker issue.
    If it guards a named regression case, the case is first re-homed onto a fast deterministic test (injected clock,
    fakes). One "Purge outdated tests" commit per batch (deleted paths, duplicates, trivia, stale fixtures) listed in
    the PR body. Never drop a named regression case: re-home it. The final repo-wide purge runs in Wave 4.
14. **Regression cases:** each behaviour fix carries a test whose name contains its case id (§4.5), registered where
    `scripts/cases-check.ts` reads so no purge can drop it; the debt plan ends with `Regression case: <ids>` or
    `Regression case: none: <why>`.
15. **One PR per batch**, no size cap, small commits per concern, trailers `Agent-Model: <actual builder>`
    (`anthropic/claude-opus-5-5 (effort: medium)` or `google/gemini-4-neon (effort: high)`) and `Agent-Step: build`.
    W1-GATES and B-TOOLS-DOCS push straight to `main` (non-production), except the production hunks named in §5.
16. **Disjoint file ownership** (§4.3). Hub files take only your own lines: append, never re-sort or reformat; after a
    rebase re-run that hub's tests alone.
17. **Folder moves happen only in W1-MOVE.** A Wave-2 batch may split or rename its own files and change **import lines
    only** in other areas, each declared in its plan (import-line conflicts are mechanical).
18. **Strict paths** (`AGENTS.md`) are planned and reviewed as strict; Fable reviews those plans.
19. **Prompts:** moving prompt text byte-identical is allowed; any text change, version bump or case removal is an
    owner question.
20. **Check hygiene:** reproduce a failure alone first (one test file, biome or tsc on the named paths: light lane);
    never loop full checks; never force `--full`; never `--no-verify`; never `pkill`/`killall`.
21. **Before finishing a build round:** `bun install --ignore-scripts`; `bunx tsc --noEmit -p .` (never delete
    `.build/`: incremental `tsbuildinfo` stays warm); biome on changed files;
    `TMPDIR=$(mktemp -d /private/tmp/t.XXXX)/ bun test --isolate scripts/` (all gate tests, wherever W1-GATES put them)
    plus the tests of every changed file; voice tests (`build-server.test.ts` at least) when touching `core/`,
    `records/` or anything the voice server bundles; Swift `swift test` of touched packages through `tools/heavy.sh`.
22. **Builders do not push, land or open PRs.** Commit, write the PR body to the file in your brief, report the sha.
    The orchestrator makes the one first push, opens the PR by REST and lands it (§6).
23. **GitHub is REST-only and unpolled:** one `gh api` call to open a PR, one to update its body; never `gh pr
    view/list/checks`, never `gh` in a loop. The **orchestrator** never `sleep`-polls (it ends its turn; completion
    wakes it). A **builder** waits on its own check in one foreground command with a timeout (`docs/builders.md`).
24. **The owner's own word in chat overrides any gate** (#3002), naming what was skipped. Nobody else's words count.
25. **Gemini threads take no mid-turn steer:** send to a Gemini thread only between its turns; standing rules live in
    `rebuild-briefs/a/`. Claude threads take mid-turn messages, so shared-blocker broadcasts reach Opus builders at once.
26. **Worktree base rule:** every `delegate_task` with `isolation: "worktree"` starts with
    `git fetch && git reset --hard origin/main`; warm threads rebase (`git fetch && git rebase origin/main`) before each
    new round instead. Every completion report ends with `Bottlenecks hit & eliminated:` (or "none").

### 3.2 The 21 Round-1 bottleneck lessons (from `hcommon.md`; L4 replaced by rule 13)

L1 rebase before every check · L2 after a rebase run every static gate alone (`STATIC_TESTS`, ~25 s) plus tests of
conflicted files · L3 commit before queueing a check · L4 **a slow or flaky test is deleted and logged (rule 13)**,
never retried · L5 never sleep-poll (orchestrator) · L6 deleting or moving a file: grep tests, scripts, compiled worker
URLs (`build-server.ts`, `worker-urls.ts`), `import.meta.dir`-relative paths and script path strings in the same
commit · L7 tests write only under their per-run `$TMPDIR` · L8 data changes: your own file · L9 never
`--no-verify`, never `pkill` · L10 a shared blocker goes to the orchestrator in one line before you work around it ·
L11 never force `--full`; queue once and wait · L12 shared gate tests: edit only your lines, re-run them after each
merge · L13 never delete a `retiring.json` entry · L14 touching `core/`/`records/`: run the voice tests too · L15
GitHub burst limit is shared: one REST call to open, one to update · L16 after a conflicting rebase do not push:
commit (`Agent-Step: review-fix`), run static gates, report the sha · L17 the owner's word overrides gates · L18 the PR
body passes the merge door (`## Debt verdict` with `Plan: matched|drifted (<why>)`, `Reviewed-by:`, `Verdict:`; each
"Not done/Deferred/Follow-ups" bullet names its issue) · L19 never raise a line cap · L20 after a rebase run the
full `bun test --isolate` over the gate tests · L21 after a rebase onto a new workspace package run
`bun install --ignore-scripts` before tsc.

### 3.3 Model and warm-session routing (owner, 10 Dec 15:06, refined by Fable N1/L4)

Call `orchestrator_capabilities` once before the first `delegate_task`; run the `load-balancer` skill's `pick.py`
before each start. Targets (exact):

| Role | Target | Lifetime |
|---|---|---|
| Opus builder | `{"providerInstanceId":"claudeAgent","model":"claude-opus-5-5","options":[{"id":"effort","value":"medium"}]}`, `isolation:"worktree"` | Warm: one thread per batch for plan → build → review-fix → re-score rounds; worktree keeps `.build/` warm |
| Sonnet helper (with Opus builders) | `{"providerInstanceId":"claudeAgent","model":"claude-sonnet-5-5"}` on the builder's branch and worktree | Warm, reused via `t3_thread_send`; batched mechanical sweeps |
| Gemini builder | `{"providerInstanceId":"antigravity","model":"gemini-4-neon","options":[{"id":"thought_level","value":"high"}]}`, `isolation:"worktree"` | Warm, as above |
| Hydrogen helper (with Gemini builders) | `{"providerInstanceId":"antigravity","model":"gemini-4-hydrogen"}` on the builder's branch and worktree | Warm, batched sweeps |
| Plan review, critical | `{"providerInstanceId":"claudeAgent","model":"claude-fable-5-2","options":[{"id":"effort","value":"medium"}]}` | One per batch, no re-review |
| Plan review, other | Opus 5.5, effort `medium` (Codex only if the owner says yes to R-b) | One per batch, no re-review |
| Code review | **Cross-provider, fresh thread**: Gemini-built → Opus 5.5 (effort `medium`); Opus-built → Gemini 4 Neon (`thought_level: high`) | One per batch per round; never Codex, never Fable |
| Health scoring | The map's scorers (Gemini 4 Neon + Claude Opus 5.5); never Codex | §8 |

Quota rules (live at review: Claude Primary 49.5%, resets 16 Dec 12:00 UTC, burning ~2.5%/h; Antigravity 37.2%,
resets 13 Dec 02:30 UTC; Claude Overflow 0%):

- Never start a builder on a bucket under 20% with more than 24 h to its reset.
- Until 13 Dec 02:30 UTC Antigravity is scarce: only the three Tranche-A Gemini builders (B-APPLE, B-MAC, B-VOICE) and
  the Gemini code reviews of W1. B-BASE, B-HOST and B-TOOLS-DOCS start after that reset.
- Opus builders: at most 3 at once, in this order: the W1 trio and B-RELAY; then B-MATTERS, B-CARDS, B-CAPTURE; then
  B-MEMORY, B-DESK. Sonnet helpers take every mechanical sweep.
- A critical batch is never demoted to a cheaper model to save quota: it waits for the reset; the owner is told once,
  with the ETA. A review never falls back to the builder's own provider: it waits.
- Wave 4: one full scoring round, then `--since last` only (the code reviews already check every A clause).

### 3.4 Landing protocol (`c0bcdc411` + `fe75f578d`)

- **First push:** after a build, the orchestrator makes **one** scoped default-lane push from the builder's worktree
  while the builder is idle (that checked head is what the reviewer reads), then opens the PR by REST.
- **Head-of-queue only:** one PR lands at a time; only the head PR is rebased, and that single push is the
  `HEAVY_LANE=land` push (`--parallel=8` tests, `--parallel=4` voice tests, incremental tsc, Swift auto-skipped on a
  TS-only diff). PRs #2..#N are never rebased or pushed meanwhile; never a default-lane *rebase* push before `land`.
- **Reviewed head is never rewritten.** A clean rebase lands as is (the door's `rebasedReviewOf` accepts the reviewed
  tree merged onto base). A conflicted rebase: the builder resolves in a commit with `Agent-Step: review-fix`, the
  same cross-provider reviewer type reads only `git range-diff` (minutes), and the commit is listed under
  `Fixes after review:`.
- **Preflight in seconds:** `tools/merge-pr.sh <pr> --check-only --ignore-base` before the land push.
- **Landing budget:** a landing reruns each edited test file 3 times and each new one 10 times (`scripts/check.ts:385`):
  expect +10 to 15 minutes on the W1-MOVE and B-MEMORY landings. Time W1-MOVE's landing and put the number in the
  ETA; a flake found there follows rule 13 (delete and log), never a retry.
- **Merge yourself** through `tools/merge-pr.sh` (REST, 429-resilient); the owner only if the door refuses and no rule
  allows a fix. A `scripts/check.ts` fix on `main` → rebase the head PR promptly.
- Local helpers: `rebuild-briefs/land2.sh` uses `gh pr view/create/edit` (GraphQL) and `landq.sh` sleeps 90 s. Wave 0
  replaces them with `rebuild-briefs/a/land.sh` (§6.2): REST only, no sleep, no `Head:` rewrite.

## 4. Waves and batches

### 4.1 Wave overview

| Wave | What | Exit gate |
|---|---|---|
| **0** | Orchestrator only: the §2 Owner Approval Gate; after his yeses, push the map criteria edits and approval lines; close PR #2977; fix the migration plan doc; update `docs/builders.md` flake rule (rule 13); write `rebuild-briefs/a/`; remove every merged or empty worktree (112 exist, 15 `r2`) | His answers recorded; map edits on `main`; #2977 closed; briefs written |
| **1** | **W1-GATES** (to `main`) → **W1-MOVE** → **W1-ENGINE**, serial. During W1-MOVE the ENGINE builder writes its plan and the new files only (`core/projection.ts` + tests, `core/refused.ts` kinds); its call-site switch and refusal sweep start from `origin/main` after W1-MOVE merges | All three on `main` |
| **2** | 12 batches. **Tranche A** starts once W1-GATES is on `main` (file-disjoint from W1-MOVE/ENGINE): B-APPLE, B-MAC, B-VOICE, B-RELAY. **Tranche B** starts when W1-ENGINE lands: B-BASE (lands first in B), B-CAPTURE, B-MEMORY, B-CARDS, B-MATTERS, B-DESK, B-HOST, then B-TOOLS-DOCS. Quota order: §3.3 | Each batch planned, reviewed, built, code-reviewed |
| **3** | Serial head-of-queue landing train (§6.1 order) | All Wave-2 PRs merged; B-TOOLS-DOCS pushed |
| **4** | Glob map edit (M-f) → dual-model blind behaviour audit `0d69a96ff..HEAD` → fixes by warm builders → one full `codebase-health-audit --skip android` round, then `--since last` rounds until **187/187 A** → final repo-wide test purge | Audit clean; 187/187 A |
| **5** | B-MIGRATION → proof on a copy → owner OK → run under all locks → restart Life → 60-day recompute + carry → close #2881 → live Mac+phone E2E → email → cleanup | §9 all ticked |

### 4.2 Batch roster (Fable's 16-batch table, adopted exactly)

Opus + Sonnet where a mistake is silent and costly (data, sends, trust boundary, concurrency, or nothing reviews it);
Gemini + Hydrogen where the compiler and the gates catch mistakes. Code review always the other provider.

| # | Batch | Was | Wave | Criteria | Builder + helper | Plan review | Code review |
|---|---|---|---|---|---|---|---|
| 1 | **W1-GATES** | same | 1, first | 7 + 2 new | **Opus + Sonnet** (merge door, scrub and baseline gate; no verdict follows it) | Fable | none required; one Gemini read of the door, pre-push and scrub hunks |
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

Totals: 16 batches. Builders: 10 Opus, 6 Gemini. Plan reviews: 13 Fable, 3 Opus. Code reviews: 9 Gemini, 5 Opus, plus
2 light reads. Production landings: 14. B-MEMORY's 19 = memory 14 + `repo.structure.size-cap` + add-ons 4.

### 4.3 File-ownership matrix

#### 4.3.1 Wave 1 (serial landings)

| Batch | Owns (may edit) |
|---|---|
| W1-GATES | `scripts/**` kind-folder split (`scripts/{gates,build,release,evals,bench,gen,e2e,doors}/`; `check.ts` and the four production build scripts `scripts/{app,bundled-tools,helper,windows}.ts` **stay at the root**), `tools/**`, `.githooks/**`, `biome.json`, `.fallowrc.json` entry globs, `docs/operations.md` gate lines, and every `scripts/…` path in `docs/health/map.json` (anchors, `measured.command`s, `hubs`; M3). Not `package.json`, not `.work-on-code.json`, not `AGENTS.md` (production or owner-facing: their path edits ride in W1-MOVE; until then old script paths keep a one-line re-export) |
| W1-MOVE | Pure moves + import rewrites repo-wide; new fallow zones; gate path lines; `docs/architecture.md` folder table; the `package.json`/`.work-on-code.json`/`AGENTS.md` script-path hunk; the three inline prompts (`memory/needs.ts`, `events/events.ts`, `host/http/mcp.ts`) moved to `prompts/*.v1.md` **byte-identical** with a byte-identity test. Moves: `memory/*.ts` → `memory/{ledger,time,identity,units,episodes,observations,pages,people,search,index,reads}/`; `memory-files.ts` split by job; `draft-*.ts`, `answered-himself*`, `hand-edit*` → `memory/decisions/`; non-stored `records/` contracts → `wire/`; `core/session-exchanges.ts` → `desk/`; settings-screen catalog → `host/settings/` (or `wire/` if the phone reads it as a contract); `host/*.ts` → job-family folders. No matters subfolder decision (rule 17 covers later splits) |
| W1-ENGINE | `core/projection*.ts`, `core/refused.ts`, `core/files.ts` cursor code; then (after W1-MOVE) the index/matters engine call sites and the refusal-carrier sweep (decisions, `draft-send*`, each source's `send`, matters) and a new gate |

#### 4.3.2 Wave 2 (disjoint; paths after W1-MOVE)

| Batch | Owns | Declared hunks outside its paths |
|---|---|---|
| B-APPLE | `apps/voice/apps/ios/**` | none |
| B-MAC | `apps/mac/**`, `apps/voice/apps/mac-quiet/**` | none (`tools/swap-life.sh` is B-TOOLS-DOCS') |
| B-VOICE | `apps/voice/apps/server/**`, `apps/voice/packages/db/**`, `apps/voice/apps/identity/**`, `apps/server/src/sources/voice-server/**` | append `sameSecret` to `core/hash.ts` |
| B-RELAY | `apps/web-relay/**`, `apps/push-relay/**` | none |
| B-BASE | `apps/server/src/{core,records,wire,test-data,models}/**`, `prompts/**`, `scripts/evals/{prompt-versions,matter-eval,icon-cases}.ts` | the nine model-caller files: `host/processing-steps.ts`, `host/spending.ts`, `host/integrations.ts`, `memory/imports.ts`, `memory/spends.ts`, `memory/schedule.ts`, `core/runtimes.ts`, `core/prices.ts`, `desk/runtimes/pi/pi-runtime.ts` (lands first in Tranche B so the others rebase on it) |
| B-CAPTURE | `apps/server/src/sources/*.ts` (not `voice-server/`), `todo-list/**`, `payments/**`, `apify/**`, `web-search/**` | the `mail-lookup` import lines in the host nightly and `memory/matters/close-junked-matters.ts` |
| B-MEMORY | `apps/server/src/memory/**` except `memory/decisions/**` and `memory/matters/**`; `apps/server/src/personal/**` | import lines only (rule 17) |
| B-CARDS | `apps/server/src/memory/decisions/**`, `apps/server/src/host/http/**`, `apps/server/src/desk/door/**`, `apps/claude-plugin/**`, `.claude-plugin/plugin.json` | import lines only |
| B-MATTERS | `apps/server/src/memory/matters/**` | import lines only |
| B-DESK | `apps/server/src/desk/**` except `desk/door/**` and `desk/runtimes/pi/pi-runtime.ts`'s B-BASE hunk; `desk-store/**`; `events/**`; `scripts/evals/{question-cases,replay-life}.ts` | import lines only |
| B-HOST | `apps/server/src/host/**` except `host/http/**` and the B-BASE/B-CAPTURE hunks | `core/lock.ts`: export a runtime `SERVICES` array and add `chat-sync` |
| B-TOOLS-DOCS | `scripts/**` (non-hub, non-production), `tools/**`, `.githooks/**`, `.claude/agents/**`, `apps/voice/apps/stt-bench/**`, `apps/voice/scripts/**`, `AGENTS.md`, `*/AGENTS.md`, `.claude/rules/**`, `docs/*.md`, `SECURITY.md`, root and `apps/voice/` root files | none |

Disjointness: each production folder has one owner (`host/http/**` and `desk/door/**` belong to B-CARDS;
`memory/decisions/**` and `memory/matters/**` are carved out of B-MEMORY). Shared edits are only the declared hunks
above, import lines (rule 17) and hubs. Before Wave 2 builds, the orchestrator runs the §6.4 ownership check on each
plan.

#### 4.3.3 Hubs

| Hub | Rule |
|---|---|
| `docs/glossary.md` | Your area's block only; B-TOOLS-DOCS normalises last |
| `.fallowrc.json` | W1-MOVE writes every zone; Wave-2 batches only remove their own dated allowances |
| Gate tests (`imports`, `surfaces`, `whole-reads`, `bounded-caches`, `test-only-exports`, `layer-homes`; wherever W1-GATES puts them) | Only entries under your paths; lower or delete your own exceptions; never re-sort |
| `retiring.json`, `line-caps.json`, `TOTAL_LINE_CAPS`, the exemptions registry, `behaviour-baseline.json`/`approved-drift.json` | Lower your own entries; remove your own `approved-drift` lines as your §4.5 fixes land; never add a drift line without an owner answer |
| `check-scope.ts`, `.work-on-code.json`, `biome.json` | W1-GATES owns structure; others add one path line only if a new folder needs it |
| `docs/architecture.md`, `docs/SCHEMA.md`, `docs/product.md`, `.claude/rules/*.md` | Your area's rows only; B-TOOLS-DOCS lands last and verifies |
| `docs/plans/2026-12-10-rebuild-data-changes/<batch-id>.md` | One file per batch |
| `package.json`, `bun.lock` | Your app's dependency lines; after a rebase `bun install --ignore-scripts` and commit the lock |
| `docs/health/map.json` | Orchestrator (Wave 0 criteria, Wave 4 globs) and W1-GATES (script paths only) |

### 4.4 Coverage

Generated from `scoreboard.json` (`counted && grade != "A"`), intersected with `docs/health/map.json` on `main`
(`7d8c02343`): **176 of 176 below-A criteria mapped to one batch each, 0 orphans**; the 4 new criteria are owned
(W1-MOVE, W1-GATES ×2, B-MAC). Per-criterion A anchor (refreshed from `main`), both scorers' concrete fixes and files:
Appendix A. Index: Appendix B. The 17 uncounted `*.simplicity.earned-*`/`dependency-weight` criteria sit in their
batch's Appendix A block (keep or improve, never regress).

### 4.5 Behaviour-audit reconciliation: 14/14 findings + 3 notes, one owner each

Source: `docs/handoff/2026-12-10-rebuild-behaviour-audit.md` (numbering kept). BEFORE = `0d69a96ff`; paths at
`27b2fa5d4`, follow renames. Rows that depend on an owner answer say so (§2); nothing here is approved by default.
Every case id is registered where `scripts/cases-check.ts` reads (rule 14). The behaviour-baseline gate's
`approved-drift.json` is seeded with these drifts; each fix **removes** its line.

| # | Finding (severity) | Where | Owner | Also edits | Required fix | Regression case id(s) |
|---|---|---|---|---|---|---|
| 1 | Arrival per-tick chunk cap removed, chunk size halved (MED, both) | `memory/matters/matter-arrival.ts:54,550-551` | B-MATTERS | none | Restore `MAX_CHUNKS_PER_TICK = 4`, `MAX_CHUNK_CHARS = 48_000`; the rest of a backlog waits for the next tick | `matter-arrival-chunks-per-tick-capped` |
| 2 | `screenChunks` swallows errors (LOW/MED, both) | `matter-arrival.ts:456-458` | B-MATTERS | none | Restore `log("run.error", { ...errorOf(e), step: "matter.arrival" })` before `break` | `matter-arrival-chunk-error-logged` |
| 3 | `readSettings` strict parse throws on retired keys (LOW-MED) | `core/settings.ts:351-355` | B-MIGRATION | B-BASE keeps the strict parse and its refusing test | The migration's dry run counts the **seven** retired keys (`desk.handOut`, `desk.asksAnsweredBy`, `personal.relationshipReads`, `voice.backups`, top-level `agents`, `notifications`, `aura`); count > 0 → that strip is implemented and tested (§9.1, G1/G2) | `final-migration-replays-retired-release-steps` (settings sub-case) |
| 4 | Decision closure keyed by raw chat, not canonical (`@lid` vs phone JID) (MED, Gemini) | `memory/decisions/decision-store.ts:49-56` vs `memory/draft-contest.ts:69-104` | B-CARDS | none | `decisionChatKeyOf` uses canonical `chatKeyOf`; derived index rebuilt (data-changes line) | `decision-closure-lid-and-phone-jid-same-chat` |
| 5 | Connector `says` never tells callers to pass `cardVersion` (MED, Opus) | `host/http/tools/decision-tools.ts:163` | B-CARDS | none | One clause in `answer_decision`'s and `read_inbox`'s `says`; test that both name it and that an answer copied from `read_inbox` output succeeds | `connector-answer-says-names-card-version` |
| 6 | Matters fold-close at read when the last actionable step ends (MED, Opus) | `memory/matters/matter-events.ts:118-170` | B-MATTERS | none | **Per §2 A2.** Yes: pin + document. No: restore the nightly rule from `0d69a96ff:memory/matters/close-retired-matters.ts` | `matter-folds-closed-when-last-actionable-step-ends` (yes) or `matter-closes-at-night-not-at-read` (no) |
| 7 | Endings not resting on a record no longer enter `"closing"` (MED, Opus) | deleted `close-retired-matters.ts` | B-MATTERS | none | **Per §2 A3 (BEFORE rule, quoted in the plan):** any ending not resting on a record (a link, an agent's report) → `closing` once, never fold-close; all on records → `closed`; every ending a Drop → `dropped`. Wave 5 lists every matter that flips open → closed on replay to the owner before the run | `matter-link-only-endings-ask-him`, `matter-mixed-endings-ask-him`, `matter-all-drops-dropped` |
| 8 | Leased matter watches no longer wake their agent; UI still shows them (MED, Opus) | `host/agents-now.ts:375,404`; comments `desk/wakes/desk-polls.ts:95,281`, `event-queue.ts:71` | B-HOST | B-DESK (comments, or the restore) | **Per §2 A4.** Yes: delete `leasedWatchesOf` and its display; B-DESK deletes the comments; `retiring.json` entries for both names at max 0. No: B-DESK restores `readMatterWakeFilters`/`wakeFiltersOf` from `0d69a96ff` | `agents-now-shows-only-heard-wakes` (yes) or `leased-matter-watch-wakes-agent` (no) |
| 9 | `host/migrate.ts` deleted: 8 rewrites owed (MED, Opus) | `529a38257`; `fd16cd81f^:apps/server/src/host/migrate.ts` | B-MIGRATION | none | **Count, don't rebuild (G1):** one predicate each from `fd16cd81f^` (`isOldCorrection`, `attention:` keys, old decision names, `OLD_FILE`, missing senders, the seen-decisions file, old calendar tags, retired settings keys); count 0 on the copy and the live preflight → recorded, no code; count > 0 → that one rewrite with its test | `final-migration-replays-retired-release-steps` (asserts the eight counts) |
| 10 | Unranged search reads `searched_texts`, lags corrections (LOW-MED, Opus) | `memory/search.ts` | B-MEMORY | none | Catch the index up through the engine cursor (bounded) before an unranged query; a new or corrected episode is found by its current text | `search-unranged-sees-corrected-episode-text` |
| 11 | Matters LOW drifts (Opus) | `matter-arrival.ts`, `matter-catch.ts`, `matter-controls.ts`, `matter-list.ts`, `matter-observer.test.ts:306` | B-MATTERS | none | Restore BEFORE: (a) appointment candidates marked seen only after all their items settle; (b) `MAX_CATCH_CHUNKS = 25`, `UNIT_BLIND` skips only unit rules; (c) `stepEndingsOf` counts a code-ended step with only a derived proof ref; (d) `waitingIdsOf` keeps `!s.isClosing`; (e) `observer-namesake-relative` back to a live eval fixture. If #2993's plan records one as intended, it becomes an owner question, not a silent keep | `matter-appointment-seen-after-screening`, `matter-catch-chunk-cap-25`, `matter-catch-unit-blind-only-unit-rules`, `matter-step-ending-derived-proof-counts`, `matter-waiting-excludes-closing`, `observer-namesake-relative` |
| 12 | Decisions: duplicate settlement in SQL; complaints see only open cards (LOW, Opus) | `decision-store.ts` `nextSettledOf`; `decisions.ts:638` | B-CARDS | none | One settlement definition (SQL stores the fold's result); complaints restored to all cards unless `docs/product.md` says open only (then an owner question) | `inbox-settled-one-definition`, `caretaker-complaints-see-all-cards` |
| 13 | Memory/host test and staleness gaps (LOW, Opus) | `index-writer.ts:370`; `watch.test.ts`, `nightly.test.ts`; `bun life memory status` | B-MEMORY | B-HOST (re-home the two host tests; docs-commands gate) | A `truth/` edit re-derives name-dependent rows; host tests re-homed; the `memory status` verb stays retired (one way: `bun life status`) with a gate that every documented command exists | `index-truth-edit-rederives-names`, `voice-off-staleness-reindex`, `nightly-voice-naming-without-lifelog`, `documented-commands-exist` |
| 14 | Tooling test gaps (LOW, Opus) | deleted `scripts/workflow-scripts.test.ts`; designs-app `ui-copy` test | B-TOOLS-DOCS | B-APPLE (Swift copy check) | A workflow-scripts gate for what still exists; the Swift-side curly-apostrophe copy check (accessibility checks are retired by the owner, not restored) | `workflow-scripts-run`, `phone-ui-copy-curly-apostrophes` |
| N1 | First launch depends on `lifeToken` minted before the first voice read | `host/voice.ts:66` | B-HOST | none | Startup mints the token before any voice read; tested | `voice-token-minted-before-first-read` |
| N2 | Three voice migration-recovery tests dropped; code still there | `apps/voice/apps/server` `undoNewestMigrations` paths | B-VOICE | none | Delete the unexercised recovery code (no compatibility) or re-test it if live | `voice-migration-recovery-deleted-or-tested` |
| N3 | Web-relay tightenings never explicitly ruled | `apps/web-relay/{signup,dns}.ts` | B-RELAY | none | Per §2 A5 | none: owner answer |

Coverage: 14/14 findings and 3/3 notes have exactly one owner.

## 5. Batches

Each block: what A needs beyond the scorers' fixes ("A delta"), findings, gates, deletions, stored shapes. Every
criterion's exact A anchor and both scorers' fixes are in **Appendix A** under the same batch id; briefs paste it.

### Wave 0 (orchestrator, before any builder)

1. **Owner Approval Gate** (§2): one question; record answers; act only on yeses.
2. **Map criteria edit** (after M-a..M-e yeses): push to `main`, then `health.py check` prints `map ok`. Confirm
   `phone.frontend.accessibility` is gone (`7d8c02343`) and `wire/**` is in `foundations` (`ac3dfde42`). New criteria:

   | New criterion | A | B | C | D | E | F |
   |---|---|---|---|---|---|---|
   | `foundations.structure.wire-home` | Every non-stored cross-boundary contract lives in `wire/`, `records/` holds only stored records, and a gate fails a non-stored schema in `records/` or a stored one in `wire/` | `wire/` holds the contracts; the few elsewhere carry a written reason | `wire/` exists but several non-stored contracts sit in `records/` or `core/` | Contracts mixed with stored records with no reason | No home for contracts | A wire change silently changes a stored shape on a traced path |
   | `repo.gating.honest-fixtures` | Every performance and shape gate runs on the production schema and code path (no test-only indexes or schemas), every exemption is listed once with a date and an open issue, and the check fails when one is past due or its issue is closed | Production shapes; exemptions listed with issues, a few undated | Most gates on production shapes; some test-only fixture or undated folder exemption | Several gates on test-only shapes or whole-folder exemptions | Gates do not test production | A gate passes while the guarded production path breaks its rule (traced) |
   | `repo.simplicity.compatibility-inventory` | Every compatibility or legacy path is listed once with its removal condition and due date, the check fails on an unlisted one, and after the rebuild the list holds only owner-approved entries | Listed with conditions, a few undated | Partly listed | Named "earned until X" in comments only | No list | A compatibility path rewrites or misreads stored data on a traced path |
   | `mac.native.failure-visible` | Every helper failure (start failure, crash loop, decode failure, unreachable server) reaches the menu bar and status within one interval with its reason, none is swallowed by `try?`, each case tested | Most reach the menu bar; a few `try?` with written reasons | Some visible, others swallowed | Logged only | No signal | A crash-looping helper or decode failure leaves the menu bar showing healthy (traced) |

3. **Approval lines** (only those he said yes to): `.claude/rules/sources.md` (A1, quoting him), the no-GitHub-Actions
   line in `AGENTS.md` (M-c).
4. **Close PR #2977** (superseded by #2993's `derived/matter-deliveries.json`): one REST comment naming #2993, close;
   tick #2881's "PR 7b" box with that comment URL.
5. **Fix the migration plan doc on `main`** with Fable's 7 fixes and G1–G4 (§9.1).
6. **`docs/builders.md`:** replace "rerun once, then file an issue" with rule 13.
7. **`rebuild-briefs/a/`:** `acommon.md` (§3 verbatim), `review-plan.md`, `review-code.md` (§7), one brief per batch
   (§7.1 template + its §5 block + its Appendix A block), `land.sh` (§6.2), and a per-batch tracker issue for rule 13.
8. **Clean up worktrees:** remove every merged or empty worktree (112 exist, 15 `r2`; verify `git log main..<branch>`
   is empty or merged first), before 16 warm worktrees arrive.

### W1-GATES: honest gates, the behaviour-baseline gate and the scripts split (Opus + Sonnet; Fable plan review)

- **Criteria (7 + 2 new):** `tooling.gating.tool-tests` (F), `tooling.structure.script-folders` (D),
  `repo.gating.{baselines-shrink,merge-gate,privacy-scrub}` (C), `repo.gating.{check-coverage,speed-flakiness}` (B);
  new `repo.gating.honest-fixtures`, `repo.simplicity.compatibility-inventory`.
- **A delta:**
  - **Behaviour-baseline gate (before any move):** `scripts/gates/behaviour-baseline.json`, generated once from
    `0d69a96ff`: every production `SCREAMING_CASE` constant with a literal value (number, string, regex), every prompt
    file's hash, every connector tool name and `says` text, every refusal string, `UICopy`/`PhoneCopy` strings,
    settings defaults, launchd schedules, CLI command names, voice OpenAPI routes, keyed by name (moves don't matter).
    `behaviour-baseline.test.ts` in `STATIC_TESTS` compares HEAD; a difference passes only when listed in
    `approved-drift.json` (name, before, after, owner ruling or §4.5 row). Seed it with the 11 approved Round-1
    changes and the current Round-1 drifts (findings 1, 5, 11b would have been caught mechanically).
  - Script kind folders, tests beside their script; `check.ts` and the four production build scripts stay at root;
    every `scripts/…` path in `map.json` rewritten (anchors, measured commands, hubs) and each measured command re-run
    to prove it prints a number; `rebuild-briefs/a/` path lists regenerated (M3).
  - `tool-tests`: tests for the door, close-epic, release targets, swap, heavy lane, check scope, flaky handling, each
    with a rejection case; stubbed tests for `tools/swap-life.sh` and `tools/release-main.sh`; `py compile` for
    `apps/voice/apps/identity/` and `stt-bench/`; broaden `SCANS_REPO`.
  - `baselines-shrink`: one "baselines never rise" check over every inventory, run by the door and by pre-push on
    non-production pushes; a required `due` on every `retiring.json` entry, failing once past.
  - `merge-gate` (no CI, a documented choice): the door writes `Merged-through-door: <head sha> <passed tree>` on each
    merge; `tools/sweep.sh` and pre-push list any `main` merge without it; pre-push records the passed tree so a
    `--no-verify` push leaves a trace; `hasPassedWhole` checks Swift when the diff touches Swift.
  - `privacy-scrub`: `what-leaves.test.ts` on every push including the non-production path; scans `.json`, `.jsonc`,
    `.toml`, `.plist`, `.github/`, `prompts/`; broader `CREDENTIAL_SOURCE`.
  - `check-coverage`: gate code and configs checked by their own fast tests on non-production pushes; each exclusion
    written with its reason.
  - `speed-flakiness` (rule 13): per-file test times recorded; a `slow-tests` gate fails a file over **5 s alone**
    (confirm the number from one timed run); a flaky test is removed in the same push, so "fixed or removed within a
    stated time" holds with time zero.
  - `honest-fixtures`: `scripts/gates/exemptions.json` (path, reason, issue, due) read by every folder skip; seeded with
    the `memory/matters/` exemptions (#2881) and capture's test-only indexes (due: B-CAPTURE landing, if A1 is yes).
  - `compatibility-inventory`: every legacy path gets a dated `retiring.json` entry; a scan fails on an unlisted
    `legacy|compat|old[A-Z]|pre-v` reader pattern. Seed: legacy appointment identity, pre-bucket voice jobs,
    pre-November callbacks, hosted-era storage provider, Kit `OldJob`, matter `split`/`merged_into`, `takes: person`,
    `removedLegacyJson`, `attachLegacyRuntimes`, decision-owner-reads fallback, settings `connector:false`, events
    rev-0, ledger-store legacy instruction asks.
  - Delete `scripts/design-accessibility.test.ts` and its `DESIGN_TESTS` entries (owner ruling, `7d8c02343`).
- **Deletions:** duplicated cap checks folded into one baseline check. **Data changes:** `w1-gates.md`: none.

### W1-MOVE: the great move (Opus + Sonnet; Fable plan review; Gemini code review)

- **Criteria (4 + 1 new):** `memory.structure.file-jobs` (D), `memory.structure.stage-folders` (C),
  `foundations.structure.layer-homes` (C), `host.structure.job-folders` (C); new `foundations.structure.wire-home`.
- **A delta:** memory stage and read folders; `memory-files.ts` (792 lines, 94 exports), `who.ts`,
  `communication-style-read.ts`, `zones.ts` split by job; one fallow zone per memory folder in a one-way order, each
  of today's wrong-way imports (`refs.ts` → decisions; `extract.ts`, `instructions.ts`, `complaint-record.ts` →
  matters; `words.ts`, `communication-style*`, `voice-naming.ts` → decisions; `who.ts` → units; `zones.ts` →
  `memory-files.ts`) a dated allowance in `.fallowrc.json` + the exemptions registry (due: B-MEMORY landing);
  decisions files into `memory/decisions/`; `records/` stored only, contracts to `wire/` (wire-home gate);
  `core/` multi-layer only; the single-layer gate stops counting `core/` itself; host job folders with entry points at
  the root; the three inline prompts moved byte-identical; the `package.json`/`.work-on-code.json`/`AGENTS.md` script
  paths.
- **Behaviour:** renames plus import lines only, outside the split files; the behaviour-baseline gate stays green;
  L6 greps (worker URLs, `import.meta.dir`, script path strings) in the same commit.
- **Landing:** time it (L2 budget) and put the number in the ETA. **Data changes:** `w1-move.md`: none.

### W1-ENGINE: one projection engine and typed refusals (Opus + Sonnet; Fable plan review; Gemini code review)

- **Criteria:** `foundations.scale.append-reader` (C). Feeds 12 (Appendix A "Depends on").
- **Sequencing (W2):** during W1-MOVE: plan (Fable) and new files only (`core/projection.ts` with crash, torn-tail and
  inode tests; `core/refused.ts` kinds). After W1-MOVE merges: call-site switch and refusal sweep from `origin/main`.
  Two commit groups in one PR (engine; refusal carrier) so the reviewer diffs every refusal string against
  `0d69a96ff` on its own.
- **A delta:** one JSONL→SQLite mirror replacing the three engines (about 3,400 lines → target **≤ −1,500** net);
  in-place folding the only `readAppended` mode (`readMatterLog`, `readTodoLedger`); typed `Refused` with closed kinds
  incl. `may-have-gone` replacing message prefixes and `{ refused }` objects; a gate fails prefix parsing.
- **Behaviour:** refusal wording byte-identical (baseline gate). **Data changes:** `w1-engine.md`: `index.sqlite`,
  `matter-index.sqlite` (derived, rebuilt on first open).

### B-APPLE (Kit + phone; Gemini + Hydrogen; Opus plan review; Opus code review)

- **Criteria (21):** kit 13 (`kit-responsibilities`, `bounded-client-state` at D) + phone 8 (`atomic-tokens`,
  `view-state` at F; `copy-owned-once` at D).
- **A delta (Kit):** `LifeConnector` split into ordered targets (`LifeWire` at the bottom, `LifeTransport`,
  `LifeMessaging`, `LifeThreadState`, `LifeNavigation`) with line budgets, the compiler holding the order; phone
  import lines follow in the same PR; non-optional `PairingTarget`; option and step meaning from wire fields; bounded
  `ChatPageStore`/`MessagingStore` (F9); `ifNot` versioning and after-cursor deltas; one store per data kind; every
  destination a value in Kit's navigation model; scan timeouts; per-device trait tables; glossary word "card".
  `background-budget` per amended anchor M-d: budgets enforced and logged in code, a test fails past budget, back-off
  on low power.
- **A delta (phone):** onboarding onto the design system (F8): pills and buttons onto `PillStyle`/`QuietChip`,
  `minHeight` instead of fixed heights, token fonts that scale and `lineLimit(1)` guards so text never clips;
  choreography and permission/pairing transitions into a testable `OnboardingStore` (no `Task.sleep` choreography in
  views); the 87 repeated strings into `UICopy`/`PhoneCopy`/`GlanceCopy` with **no wording change** (differing pairs →
  owner question); `ThreadView` lazy with stable identity, parsing cached outside `body`; `render-cost` per amended
  anchor M-e: a simulator performance test on a made-up thread at least as long as the longest real one, result
  recorded; single-feature organisms out of `DesignSystem/`; screen-rule gates per the refreshed anchor.
- **Findings:** 14 (Swift copy check). **Data changes:** `b-apple.md`: none expected.

### B-MAC (Gemini + Hydrogen; Opus plan review; Opus code review)

- **Criteria (6 + 1 new):** `mac.native.supervision` (F), 4 at C, `mac.native.concurrency` (B); new
  `mac.native.failure-visible`.
- **A delta (F1 must be yes):** per-command exponential backoff, crash-loop/unreachable state, sleep/wake; failures on
  `MenuBarIcon`/`MenuBar` with the reason (life-design skill, Gemini-written words); typed decode failures, no `try?` on
  state; the app waits on the server's `SetupCatalog`; `Brand.swift` tokens, no raw values; setup state one replayable
  model; `SetupParts.swift` split; strict concurrency with a short written unchecked list. Self-rollback of a failed
  update is B-TOOLS-DOCS' swap rollback. **Data changes:** `b-mac.md`: none.

### B-VOICE (Gemini + Hydrogen; Fable plan review; Opus code review)

- **Criteria (16):** `voice.modularity.pipeline-zones` (D), 7 at C, 8 at B.
- **A delta:** break all five two-way stage pairs and delete their reverse allowances (also lifts
  `repo.modularity.layer-order`); a `store/` zone owns SQL; `sameSecret` in `core/hash.ts`; retire `oldChapterLatency`,
  `splitSuggestions`, pre-v6 `speakerKinds`, pre-bucket jobs, pre-November callbacks, hosted-era storage (retiring
  entries to 0); claim order and probe ceiling (F5); bounded reconcile; query-plan tests for claim and search; a
  passages-read bound; `maybeBilled` refusal inside `retry()`/`back()`; one glossary word per concept.
- **Behaviour:** OpenAPI routes unchanged (baseline gate); 14-day events and 90-day diagnostics cleanups kept;
  `change_log` never compacted. Note N2. **Data changes:** `b-voice.md`: `transcription_jobs.lastAttemptAt` + index,
  search filter columns, through the voice server's own migrator.

### B-RELAY (Opus + Sonnet; Fable plan review; Gemini code review)

- **Criteria (4):** `relay.server.bounded-state` (F, both scorers), three at B.
- **A delta (F4 must be yes):** every map keyed by a free identifier gets a per-key and a total bound with eviction,
  enforced before allocation (per-key caps on the 500 sign-up and 2,000 visitor slots); `acmeHandler` on :80
  rate-limited, concurrency-capped, short timeout on `req.signal`; idle timeout on `serveMac` connections; a rejection
  test per rule; a test fails if a relay imports the server; previous release restorable by one command. No new
  dependency.
- **Behaviour:** push-relay limits unchanged (`MAX_BODY_BYTES = 4096`, 300/h per token, 3,000/h per IP); N3 per A5.
  Relays deploy only at the Wave 5 restart. **Data changes:** `b-relay.md`: none.

### B-BASE (foundations + models; Gemini + Hydrogen; Fable plan review; Opus code review; lands first in Tranche B)

- **Criteria (14):** foundations 7 (`file-jobs`, `one-helper`, `truth-status-parsers`, `voice-shared-surface`,
  `record-compatibility` at C; `bounded-caches`, `foundation-checks` at B) + models 7 (`one-entry`,
  `prompts-versioned`, `eval-gates`, `quota-budgets` at C; `calls-see-no-tools`, `provider-routing`, `prompt-checks`
  at B).
- **A delta:** one file per stored record; `sha256Hex` and one repair lock everywhere (gate bans
  `new Bun.CryptoHasher("sha256")` outside `core/hash.ts`); one owner-entry and frontmatter parser; the voice-shared
  surface listed with `core/proc.ts` free of Life-only imports; `SKIPPED_FILES` empty with old-line fixtures; every cache
  states its bound and eviction (gate). Models: `EDITED_IN_PLACE` empty (W1-MOVE moved the prompts); a suite per stage
  (add `memory-matter-filter`, `memory-matter-observer`, `memory-icons`), a bump fails until cases re-run; every caller
  names a tier, spend per call, `spendGuard()` before heavy work and on every model-calling CLI step (F3; the nine
  declared caller files); providers differ only inside their file; one tier → model table; one empty-tools test per
  provider.
- **Findings:** 3 (keeps the strict parse: `settings-refuses-retired-keys`). **Data changes:** `b-base.md`: none expected.

### B-CAPTURE (Opus + Sonnet; Fable plan review; Gemini code review)

- **Criteria (14):** `capture.gating.read-performance` (F), `capture.modularity.source-contract` (D), 9 at C, 3 at B.
- **A delta:** `read-performance` (A1 must be yes): query plans and whole-reads run on the **exact production DDL**
  opened by `archive-store.ts`/`archived.ts`; test-only index injection deleted; openers create the `(at)`/`(seenAt)`
  indexes from one exported statement list that the final migration applies once. `source-contract`/`public-surface`
  (measured A = 0): skipped-mail and message-id lookup become a Descriptor capability, the two callers' import lines
  switch, the two surface CAPS go to 0. Persisted watermarks, one bounded slice per pass (F6), typed archive records,
  required shapes, `StoreShapeError` to status; one descriptor inventory; shared normalizers.
- **Behaviour:** `QUIET_MS`/`IN_PLACE_MS`/`ALWAYS_MS`, WhatsApp type-59, `INCOMING_LIMIT = 501` unchanged.
  **Data changes:** `b-capture.md`: archive index DDL (migration row); watermark state files (derived).

### B-MEMORY (memory + add-ons; Opus + Sonnet; Fable plan review; Gemini code review)

- **Criteria (19):** memory 14 (`pipeline-layers`, `pure-domain` at D; 11 at C; `whole-reads` at B, measured A = 0)
  + `repo.structure.size-cap` (B, measured A = 0) + add-ons 4 (`changed-periods` at D; `addon-ownership` at C;
  `addon-wiring`, `off-means-off` at B).
- **A delta:** remove every W1-MOVE dated allowance (ids and pure predicates move down); pure time math takes the zone
  table; read models, appends and sends are separate modules; one named writer per ledger (route `pages.ts:584`,
  `episodes.ts:538`, `extract.ts:683,709,719`, `zones.ts:384`, `closeness.ts:524`) with a writer-inventory gate; every
  I/O `xOf` → `readX` (ratchet 0); scoped re-derivation on a correction or `truth/` edit; per-period cursors for
  `exchange-counts.ts` and `mentions.ts`; extract lanes flush per call; `rebuild-derived` with rebuild-and-compare
  tests; whole-reads memory entries to 0; `units.test.ts` (1,043 lines) split so `CAPS` is empty; legacy appointment
  identity retired (receipts rewritten once by the migration); query plans on real calls. Add-ons: unchanged runs short
  -circuit on durable cursors; add-on hooks registered from `personal-add-ons.ts`; the wiring gate runs every entry
  point with the add-on off; off → on catches up from the cursor.
- **Findings:** 10, 13. **Data changes:** `b-memory.md`: legacy arrival receipt ids (migration row, owner OK list);
  derived cursor files.

### B-CARDS (decisions + connector; Opus + Sonnet; Fable plan review; Gemini code review)

- **Criteria (20):** decisions 7 (`poll-projections` at D) + connector 13.
- **A delta:** constant-work polls (projection reused, card slices refreshed from the engine cursor); one card-state
  fold for phone, connector, desk and gate; one exported send entry taking the answered card and its shown draft;
  crash-injection tests per send step; send-path pins and rejecting fixtures; `agent-questions.ts` split; strict
  schemas for `correct_memory`/`read_new_events`, unknown fields refused, typed refusals; paging on five read tools
  (F10); one shared `request_decision` flow; capabilities on `Caller`; door types in `door-wire.ts`; plugin release
  gate hashes every shipped file; one admission layer per port, device-bound revocable tokens; writing tools one list
  equal to the doc.
- **Findings:** 4, 5, 12. **Behaviour:** refusal wording, `.strict()`, `MAX_HELD_POLLS = 32`, `READ_BUDGET = 30,000`
  unchanged. **Data changes:** `b-cards.md`: decision index `chat_key` canonical (derived).

### B-MATTERS (Opus + Sonnet; Fable plan review; Gemini code review)

- **Criteria (13):** `matters.gating.indexed-retirement` (F), `matters.scale.{incremental-fold,bounded-passes}` (D),
  7 at C, 3 at B.
- **A delta:** appends validate against the projection for touched ids; batched multi-event writes; sweeps, `lookAt`,
  `screenChunks`, arrival select due/open/recently-closed rows in SQL; bounded `MatterNow` reads; delete the folder-wide
  matters skips; every #2881 `retiring.json` entry to 0; one actionable-step predicate, one due-look helper; delete the
  `closing` fallback in `isAwaitingHisWord`, the `matter-index.json` removal and the `unit_` branch; no-op events
  skipped; `matter-seen.json` per chunk; `policyHash` omitted when unchanged.
- **Findings:** 1, 2, 6, 7, 11; the plan quotes `0d69a96ff:memory/matters/close-retired-matters.ts` for 6/7.
  All 24 #2993 regression ids stay. **Epic #2881:** ticks PR 8–15 and Section 5 with proof URLs.
- **Data changes:** `b-matters.md`: matter-index indexes (derived); `matter-seen.json` per chunk; `policyHash` absence.

### B-DESK (Opus + Sonnet; Fable plan review; Gemini code review)

- **Criteria (16):** `desk.agent.turn-evals` (D), 10 at C, 5 at B.
- **A delta:** question cases in replay mode and a replay per runtime in `bun run check`; briefs and the gate wired to
  suites, a bump re-runs its cases; `event-retention` per amended anchor M-b: **no new table**, every row kept; the
  scanning queries the scorers cite get indexes or bounds, held by a tick-budget query-plan test; card work batched per
  pass; composite `turn(assignment_id, started_at)` index; reactions indexed; tick budgets tested; explicit
  `TurnContext`; startup reconciliation exactly once with kill-at-each-step tests (F2); one `asDataOf` packet builder;
  `readSpentSince` for Claude and Codex, spend per turn per runtime, stop before each turn, a stopped agent surfaces as
  a card (F2); root tests into zone folders, `desk/integration/`; desk-SQL scan covers `desk-store/`.
- **Findings:** 8 (comments, or the restore per A4). **Data changes:** `b-desk.md`: new indexes (store steps).

### B-HOST (Gemini + Hydrogen; Fable plan review; Opus code review)

- **Criteria (12):** 10 at C, 2 at B.
- **A delta:** command modules out of `bridges.ts`, `voice.ts`, `archive.ts`, `watch.ts`; typed job results; one
  module per platform; `PROCESSING_STEPS` drives order and outcomes; action-log pages read only requested candidates;
  `core/lock.ts` exports a runtime `SERVICES` array incl. `chat-sync`, held by `chat-sync-command.ts`; in-flight guards
  and job status (F7); a restic restore drill test; status shows the last verified backup (F7); release-safety check
  with a repeat-execution fixture; glossary renames.
- **Findings:** 8 (UI), 13 (host tests, docs-commands gate), N1. **Data changes:** `b-host.md`: the `chat-sync` lock.

### B-TOOLS-DOCS (tooling + repo docs; Gemini + Hydrogen; Opus plan review; non-production, last)

- **Criteria (9):** `tooling.scripts.{one-way-to-run,shared-helpers,no-drift}`, `tooling.infra.{release-rollback,
  secrets}`, `repo.gating.e2e-key-flows`, `repo.structure.{instructions-accurate,workspace-shape}`,
  `repo.modularity.layer-order` (all C).
- **A delta:** one phone install/OTA entry; `parseScriptArgs` everywhere; delete `keychain-from-env.sh`,
  `bench-decisions.ts`; `.work-on-code.json` tested against `isProductionFile`; release targets one declared list;
  relays redeploy the previous image on a failed deploy or probe; **swap health rollback** in `tools/swap-life.sh`;
  **phone: keep the previous `.ipa` and re-serve it on a failed verify**; one "rolled back twice" mail within a cycle;
  release logs through `scrub-check.ts --mask`; e2e scenarios on made-up data (capture → memory → page; ask → card →
  answer → fake bridge send) run by nightly QA and required green on the release sha by `release-main.sh` (**the
  nightly e2e first runs at the Wave 5 restart**: nobody waits for it in Wave 3). Docs: `architecture.md` matches the
  tree; `instructions-paths.test.ts` over all docs; retired matter references gone; delete `apps/voice/.argent/flows/`,
  `bts.jsonc`; fold `apps/voice` root duplicates; Android's parked status stated; `apps/design` zone; verify voice zones
  and mail-lookup caps.
- **Review:** one Opus read of the `release-main.sh` and `swap-life.sh` hunks before push.
- **Findings:** 14 (tooling half).

### B-MIGRATION (Wave 5): §9.

### 5.1 Gates and net-line targets per batch (each batch also ships one "Purge outdated tests" commit)

| Batch | Gates it adds (each with a rejecting fixture) | Net prod lines target |
|---|---|---|
| W1-GATES | behaviour baseline, baselines-never-rise, `retiring.json` `due`, exemptions registry, compatibility scan, what-leaves on every push, `slow-tests` (5 s), door trailer sweep, tool tests | n/a (non-prod) |
| W1-MOVE | memory fallow zones, wire-home, single-layer fix, prompt byte-identity | ≤ +200 (moves) |
| W1-ENGINE | engine crash/torn-tail/inode tests, refusal-carrier gate | **≤ −1,500** |
| B-APPLE | target order (compiler), bounded stores, wire semantics, screen rules, onboarding tokens, copy-once, budget tests | < 0 |
| B-MAC | supervisor backoff/crash-loop, no-`try?`-on-state, raw-value gate | < 0 |
| B-VOICE | one-way zones, query plans (claim, search), passages bound, retiring at 0 | **< −300** |
| B-RELAY | per-key bounds, no-server-import | < 0 |
| B-BASE | `CryptoHasher` ban, cache bounds, `SKIPPED_FILES` empty, suite per stage, tier per caller, empty tools per provider | < 0 |
| B-CAPTURE | production-DDL query plans, surface CAPS 0, copier slice bound | < 0 |
| B-MEMORY | writer inventory, names ratchet 0, whole-reads 0, no-full-rebuild budget, real-call query plans, add-on off gate | **< −500** |
| B-CARDS | send-path pins + shown≠sent, crash injection, constant-work poll, strict schemas, page bounds, plugin hash | < 0 |
| B-MATTERS | matters exemptions removed, #2881 entries 0, bounded-pass budget | **< −400** |
| B-DESK | question cases + replay per runtime, tick budgets incl. event query plans, kill-at-step recovery, SQL scan | < 0 |
| B-HOST | release entry points, host zones, restore drill, job status, documented commands exist | < 0 |
| B-TOOLS-DOCS | `parseArgs` ban, `.work-on-code.json` sync, release-target list, e2e on release sha, instructions paths | n/a |

## 6. Landing train and babysit runbook

### 6.1 Landing order (Wave 3)

W1-GATES (push) → W1-MOVE → W1-ENGINE → B-RELAY → B-MAC → B-APPLE → B-VOICE → B-BASE → B-CAPTURE → B-MEMORY →
B-CARDS → B-MATTERS → B-DESK → B-HOST → B-TOOLS-DOCS (push). Hard order only: W1 before Tranche B; B-BASE first in
Tranche B (its declared hunks); B-CAPTURE before B-MATTERS and B-HOST (mail lookup). A batch not ready at its turn
lands at the next free slot.

### 6.2 One landing (orchestrator; `rebuild-briefs/a/land.sh <pr> <worktree>`; only while the builder is idle)

```sh
# After the build (once): the first push and the PR
cd <worktree> && git push -u origin HEAD                    # one scoped default-lane push: the head the reviewer reads
gh api repos/eric-edouard/life/pulls -f title='<title>' -f head=<branch> -f base=main -F body=@<body>   # one REST call
# ... cross-provider code review on that head; fixes listed under `Fixes after review:`; body updated once by REST

# At head of queue:
git fetch -q origin
git rebase -q origin/main || { git rebase --abort; echo CONFLICT; }
#   CONFLICT: the builder resolves in a commit with `Agent-Step: review-fix` (L16), runs STATIC_TESTS + the gate tests
#   + conflicted files' tests, reports the sha; the same reviewer type reads only `git range-diff`; the commit goes
#   under `Fixes after review:`. Never rewrite the reviewed `Head:`.
bun install --ignore-scripts                                # L21
TMPDIR=$(mktemp -d /private/tmp/t.XXXX)/ bun test --isolate \
  $(bun -e 'import {STATIC_TESTS} from "./scripts/check-scope.ts"; console.log(STATIC_TESTS.join(" "))')   # L2
(cd ~/Work/life && git pull -q --ff-only && tools/merge-pr.sh <pr> --check-only --ignore-base)   # seconds
HEAVY_LANE=land git push --force-with-lease origin HEAD     # the one land push: whole check, --parallel=8/4
(cd ~/Work/life && git pull -q --ff-only && tools/merge-pr.sh <pr>)      # REST, 429-resilient; merge yourself
```

- A failed land push: read the failing step, reproduce it alone, send the fix to the warm builder (a slow or flaky
  test: delete and log, rule 13), re-run that step, then one new land push. Never re-queue blindly.
- W1-GATES and B-TOOLS-DOCS: `git push origin HEAD:main` after their gate tests; pre-push runs only `scrub` (plus
  design tests for `docs/design/**`), after the light reads in §4.2.
- After each merge: only the next head-of-queue builder rebases; broadcast one line to builders whose hubs changed
  (Gemini threads: at their next turn).

### 6.3 Warm-builder reuse

- Plan: brief → `PLAN.md` → fresh plan reviewer → must-fixes to the **same** builder → build. No re-review.
- Code review: fresh cross-provider thread per round → must-fixes to the same builder → `Fixes after review:` → land.
- Re-score rounds (Wave 4): each below-A criterion's new evidence, A anchor and both `fix` texts go to its owning
  warm builder (Appendix B), one message per builder per round; the builder rebases, builds in the same worktree, one PR
  per round, fresh cross-provider review, train.
- Each builder starts its helper once on its own branch/worktree and reuses it with batched sweep jobs; it checks the
  helper's diff before committing on top.

### 6.4 Ownership check (once per plan, once per built branch)

Every file a `PLAN.md` names, and `git diff --name-only origin/main...HEAD`, must be inside the batch's §4.3 paths,
a declared hunk, an import line (rule 17) or a hub line. Anything else is a must-fix before build or landing.

### 6.5 Babysit loop (every sweep)

1. Read **every** active builder, helper and reviewer thread one by one, every worktree's `git status`/`git log -1`,
   the heavy-lane queue (`ls -la /private/tmp/life-tools/queue /private/tmp/life-tools/*`), each running check log's
   tail, and quotas (`pick.py`).
2. Fix shared blockers first (red `main`, a gate everyone hits, a hub conflict, a tooling or check bottleneck reported
   by a builder: fix it once and broadcast), then per-batch blockers.
3. Report one table; add each lesson as a numbered "A-lesson" in `rebuild-briefs/a/acommon.md` and broadcast it:

   | Agent / worktree | Before | What I did | After | Proof | Bottleneck |
   |---|---|---|---|---|---|
   | B-MEMORY `a-b-memory` | land check red: names gate | sent the fix rule; reran the test alone | green | `<sha>`, log line | names gate slow to find (none new) |

4. Machine health: `uptime`, `memory_pressure`, `df -h /`. Past **900 GB** used: clean `.build/` of merged worktrees,
   `node_modules` of finished ones, stale `/private/tmp/t.*`, old simulator data; shut down idle booted simulators
   (`xcrun simctl list devices booted`). Load above 20: hold new heavy jobs.
5. Never `sleep`-poll; wait on `t3_background_wait` or completion notifications; past 10 minutes post one progress line.
6. Progress line after each checkpoint: `🟩🟩🟩🟩⬜⬜⬜⬜⬜⬜ 40% — 🔄 landing B-MEMORY · ⏳ B-DESK review`.

## 7. Brief and review templates

### 7.1 Builder brief (`rebuild-briefs/a/<batch>.md`)

```md
# A-round batch <BATCH-ID>: <areas>
Builder: <model>. Worktree: delegate_task isolation "worktree"; first command `git fetch && git reset --hard
origin/main`; branch `a/<batch-id>`. PR body file: rebuild-briefs/a/b/<batch-id>.md. Data-changes file:
docs/plans/2026-12-10-rebuild-data-changes/<batch-id>.md. Tracker issue for deleted tests: #<n>.
Read first: rebuild-briefs/a/acommon.md (26 rules, 21 lessons, A-lessons), AGENTS.md, docs/builders.md,
~/.agents/skills/golden-rule/SKILL.md, plan.md §2 (owner answers recorded in §11), §4.3, §4.5, §5 <BATCH-ID>,
Appendix A <BATCH-ID>. Paths in your cards are at 27b2fa5d4: follow renames.

Goal: every criterion below at **A** against its exact A anchor on main. BEFORE=0d69a96ff (behaviour),
ROUND1_AFTER=27b2fa5d4 (health). The behaviour-baseline gate must stay green; only the §4.5 rows you own remove
approved-drift lines.
You own: <§4.3 paths>. Declared hunks: <list>. Import lines elsewhere: declare each. Hubs: your lines only.

## Criteria (<n>): pasted from Appendix A
## Behaviour findings you own (§4.5), with the owner's answers where they apply
## Approved A-forced changes for your batch (§2.2 rows answered yes); a "no" row means: do not build it
## Gates, net-line target (§5.1)

PHASE 1 NOW: write PLAN.md at your worktree root: milestones; per criterion the exact change (file:line) that meets
every clause of its A anchor; per finding the fix (quote the BEFORE code where §4.5 says so) and test names; full
`## Debt plan` (Track, Signed, Inventory with rg counts, Shape, State, Deletes, Net lines, Regression case line);
"Owner questions" (or none). No code. Final message: PLAN.md path + 5 lines + `Bottlenecks hit & eliminated:`.
Plan-review must-fixes arrive in this thread; apply them and build. Start ONE warm helper (<Sonnet|Hydrogen>) on your
branch for mechanical sweeps and reuse it.
```

### 7.2 Plan review (Fable for critical batches, Opus otherwise; `rebuild-briefs/a/review-plan.md`)

```md
Independent plan review, A-round batch <BATCH-ID>. Read-only; do not edit files.
Read: ~/.agents/skills/golden-rule/{plan-review.md,architecture.md}, AGENTS.md, docs/builders.md,
rebuild-briefs/a/acommon.md, plan.md §2 (+ answers in §11), §4.3, §4.5, §5 <BATCH-ID>, Appendix A <BATCH-ID>, PLAN.md.
Judge, in order:
1. A anchors: for EVERY criterion quote each clause of its A anchor (docs/health/map.json on main) and name the
   planned change; reaching only B anywhere is a must-fix.
2. Gates: each rule held by a deterministic gate in `bun run check` with a rejecting fixture, on production paths.
3. Behaviour vs 0d69a96ff: each owned §4.5 finding fixed as written (with the owner's answer), case id named; for
   every behaviour the plan touches read the BEFORE code (`git show 0d69a96ff:<path>`, follow renames). Any change to
   what Life does or shows that is not a §4.5 row or a yes-answered §2.2 row is a must-fix (move it to Owner questions).
4. Net-negative, simplest shape, no new layer without need.
5. Strict paths handled as strict; stored-shape lines present; no live data touched.
6. Ownership: §4.3 paths, declared hunks, import lines, hub lines only.
7. Debt plan complete with a Regression case line; slow/flaky handling per rule 13.
Final message: `Plan review: approve` or `Plan review: revise`; numbered must-fixes; at most 5 nice-to-haves.
```

### 7.3 Code review (cross-provider, fresh thread; `rebuild-briefs/a/review-code.md`)

```md
Independent code review and debt verdict, A-round batch <BATCH-ID>, PR <url>, head <sha>. Read-only.
Follow ~/.agents/skills/golden-rule/SKILL.md (debt verdict). Read AGENTS.md, docs/builders.md,
rebuild-briefs/a/acommon.md, plan.md §2 (+ answers in §11), §4.5, §5 <BATCH-ID>, Appendix A <BATCH-ID>, PLAN.md.
List each failure under Fix now with file:line:
(a) Debt verdict: debt reduced or added; net lines (`git diff --shortstat origin/main...HEAD`); deferrals name issues.
(b) A anchors: quote each clause of every owned criterion's A anchor and point to the code and the gate that make it
    true. Anything short of A is Fix now.
(c) Findings: each owned §4.5 row fixed as written; its case id in a test name that fails without the fix
    (revert-check one test locally); the id registered for scripts/cases-check.ts.
(d) Behaviour vs 0d69a96ff: the behaviour-baseline gate is green and approved-drift.json gained no line without an
    owner answer; then read BEFORE and AFTER of every function whose control flow changed. Report "0 unintended
    drifts" explicitly, or list them.
(e) Honest gates (production paths, no folder exemptions, no raised baselines: `git diff origin/main --
    scripts/line-caps.json` only decreases); made-up test data; nothing personal; no live data.
(f) Every deleted test has its line on the batch's tracker issue and any regression case it held is re-homed.
(g) Stored shapes: every change has a line in docs/plans/2026-12-10-rebuild-data-changes/<batch-id>.md.
Final message: the `## Debt verdict` block ready to paste (Reviewed-by: <your own model id>, Plan: matched|drifted
(<why>), Head: <sha>, Verdict: debt reduced|debt added, Fix now: …), then "A anchors: n/n", "Findings: n/n",
"Unintended drifts vs 0d69a96ff: 0" (or the list).
```

## 8. Wave 4: behaviour audit and the A loop

### 8.1 Glob map edit (M-f)

After the last structural landing: write the area globs from the real tree (explicit memory stage folders, not
`memory/**`), push to `main` (his yes in §2.3), `health.py check` shows no drift.

### 8.2 Dual-model blind behaviour audit (`0d69a96ff..HEAD`)

- Two fresh, blind, read-only threads at once: Gemini 4 Neon (`thought_level: high`) and Claude Opus 5.5 (effort
  `medium`). Same task as the Round-1 audit, per area, following renames: every outcome, feature, default, limit,
  wiring and shown string; preserving refactors, unintended drift, questionable deltas, tests lost; line counts.
  The orchestrator merges both files into `docs/handoff/<date>-a-round-behaviour-audit.md`, every discrepancy verbatim.
- Approved list they must not flag: the 11 approved Round-1 changes; the §2 items the owner answered yes; the
  `approved-drift.json` entries tied to an owner answer; "accessibility checks removed (owner, 10 Dec)"; deleted slow or
  flaky tests logged per rule 13.
- Each finding → owning warm builder → fix + case → fresh cross-provider review → train. Re-audit only changed areas
  until both report zero unintended drift.

### 8.3 Health loop to 187/187 A

1. Keep the 0731/0732 runs and `readings.jsonl` in place: they are the C → A trend, and a run without `--since`
   already scores everything.
2. `python3 ~/.agents/skills/codebase-health-audit/health.py suggest`, then one `delegate_task` (role `research`,
   target = its `fable.target`) with the task: `Read ~/.agents/skills/codebase-health-audit/SKILL.md and run its
   "Orchestrator" section on /Users/ericedouard/Work/life (bucket: <fable.bucket>; start options: --skip android); skip
   step 5 (the library-swap check), owner's word; report back to thread <this thread id>.` Scorers are the map's;
   never Codex. End your turn; its report wakes you.
3. Each criterion below A → its owning warm builder (Appendix B), one message per builder per round → PR → review →
   train.
4. Re-score with `--since last --skip android` and the same step-5 skip. Repeat 3–4 until 187/187 A.
5. A criterion below A for **3 rounds on the same evidence** goes to the owner as an anchor or product question.
6. Final repo-wide test purge (one production PR): the warm B-BASE builder runs it across every area (deleted paths,
   duplicates, trivia; never a registered case id), cross-provider review, train.

## 9. Wave 5: final archive migration and finish

### 9.1 B-MIGRATION build (Opus + Sonnet; Fable plan review; Gemini code review)

From `docs/plans/2026-12-10-final-archive-migration/plan.md` on `main`, fixed in Wave 0 with:

- [ ] **Fable 1 + G4:** the copy proof sets `LIFE_OWNER_DATA_DIR`, `LIFE_STATE_DIR` and `LIFE_MACHINE_DIR="$trial/machine"`
  (the capture archive is in `MACHINE_DIR/archive`). The real run sets **none** of them: `core/platform.ts` throws
  when `LIFE_MACHINE_DIR` is set on his own Life.
- [ ] **Fable 2:** drop exactly `RETIRED_MATTER_CORRECTION_KINDS` plus a named predicate for matter `deferred`; keep
  `matter-reopened`; delete the parse-only schemas in the same change.
- [ ] **Fable 3 + G3:** hold every service in B-HOST's runtime `SERVICES` array (`archive`, `gateway`, `watch` (the
  doc's "watcher"), `desk`, `chat-sync`), `memory-lock.ts` `locked`, and the night's own `NIGHT_LOCK`, for the whole
  run; preflight refuses if any is held or if any `com.ericedouard.life*` launchd job is loaded (the voice server holds
  no service lock, yet its store is migrated).
- [ ] **Fable 4:** the local barrier lifts on local proof; the calendar retag retries on each start until done (never
  blocks the restart); the phone migrates through its own library migrator (never blocks the restart).
- [ ] **Fable 5:** the voice store opener already converts non-3 stores; preflight counts `chapters`/`jobs` rows first;
  name who runs the feed replay while the watcher is parked; fix the stale change-list line.
- [ ] **Fable 6:** hold the voice server start until the owner OKs `search_clusters`; preflight checks applied voice
  migrations.
- [ ] **Fable 7:** drop `trial/phone`; prove the phone change with `LibraryCacheTests` on a fixture.
- [ ] **G1 + G2:** for the 8 retired `host/migrate.ts` steps, the dry run counts old-shape lines with one predicate
  each from `fd16cd81f^` (incl. the seven retired settings keys); count 0 → recorded, no code; count > 0 → that rewrite
  and its test only. Case `final-migration-replays-retired-release-steps` asserts the counts.
- [ ] Every row of every `docs/plans/2026-12-10-rebuild-data-changes/*.md` is a migration row with a test, "derived:
  rebuilt on first open", or "none"; includes the capture index DDL (if A1 yes) and B-MEMORY's legacy arrival receipts.
- [ ] B4: the dry run lists every matter that would flip open → closed on replay; sent to the owner before the run.
- [ ] The plan's six synthetic regression cases; dry run only counts.

### 9.2 Proof, run, restart

- [ ] Owner's OK list (plain words, dry-run counts on a copy, the B4 flip list, `search_clusters`); his yes recorded.
- [ ] Copy proof (three env vars, offline adapters): dry run → apply → apply again (zero changes) → crash injections →
  readers open → documented CLI reads on fixture refs.
- [ ] Recompute trial on the copy: one day-chunk (cost, ETA), then three days; then ask him for the 60-day run.
- [ ] Run from Life.app (never a worktree; no env overrides), all locks held, backup first, journal on.
- [ ] Restart Life: `launchctl list | grep com.ericedouard.life` shows every label `host/launchd.ts` defines (voice
  server held until the `search_clusters` OK); `bun life status` all green. The nightly e2e runs for the first time.
- [ ] 60-day matters recompute (resumable), then carry the **10 owner and 43 agent** open matters with ids unchanged;
  compare old and new; every #2881 Keep case passes.
- [ ] Tick #2881's last boxes with URLs; `tools/close-epic.sh 2881`; a fresh Gemini 4 Neon reviewer checks the close.
- [ ] Live E2E on Mac and phone (made-up actions, no sends): connector reads, a pendant voice note reaches memory and
  the phone thread, a Life-only action, the menu bar healthy; phone screenshots via `device_open`/`device_screenshot`;
  a battery reading on the iPhone Duo recorded for `kit.native.background-budget` (a record, not a gate).
- [ ] Email the owner (`resend`, `RESEND_PERSONAL_API_KEY`, from `Claude <alerts@send.ericedouard.com>`): what was
  done, the A result, migration counts, anything left for him.
- [ ] Cleanup: each worktree's `node_modules` and `.build/` (never `.env*`), dev servers, simulators; delete `PLAN.md`
  files (content is in PR bodies); keep worktrees; say "ready to close".

## 10. Risk register and open items

| # | Risk or open item | Owner decision? | Handling |
|---|---|---|---|
| R1 | The §2 gate is unanswered or partly "no" | Yes | Batches build their other criteria; a "no" becomes an anchor amendment or a restore, never a silent B |
| R2 | `repo.gating.merge-gate` without CI | Asked in §2.3 M-c | Trailer + sweep + pre-push record; the no-Actions ruling written in `AGENTS.md` |
| R3 | Quota: Antigravity 37.2% (reset 13 Dec 02:30 UTC), Claude Primary 49.5% (reset 16 Dec), Overflow 0% | R-a, R-b | §3.3 schedule; never demote a critical batch; a review waits rather than falling back to the builder's provider |
| R4 | `phone.frontend.copy-owned-once` across phone, Mac and mail may force one wording | Yes, when two differ | No wording change; differing pairs to the owner (UI words by Gemini, his pick) |
| R5 | Prompts: any text change, bump or case removal | Yes | Owner question; moves stay byte-identical (gate) |
| R6 | Behaviour #11/#12 restores may contradict #2993 or `docs/product.md` | Maybe | Becomes an owner question, never a silent keep |
| R7 | Landing repeats of edited tests (+10–15 min on W1-MOVE, B-MEMORY) | No | Timed; flakes deleted and logged (rule 13) |
| R8 | 16 warm worktrees: disk and CPU | No | Wave 0 removes stale worktrees; babysit cleans past 900 GB |
| R9 | Relay changes are live services | No | Deploy and probe at the Wave 5 restart |
| R10 | Matters replay may close previously open matters (B4) | Yes | The flip list goes to him before the Wave 5 run |
| R11 | The 5 s `slow-tests` threshold | No | Confirmed from one timed run in W1-GATES before the gate turns on |

## 11. Tracker (tick as steps land)

- **Owner answers recorded verbatim (Wave 0 gate, 2026-12-10):**
  - **Hard ruling (16:10 +07:00):** `NEVER Codex anywhere (not for code reviews, not for plan reviews, not for builders; drop R-b from Section 2.4 and keep non-critical plan reviews on Opus).`
  - **M-a–M-f + T1 (16:12 +07:00):** `(Recommended) Yes to all: M-a through M-f and 5 s slow-test cap (T1)`
  - **R-a (16:12 +07:00):** `(Recommended) Yes, run Opus builders and Sonnet helpers on Claude Primary`
  - **Cleanup (16:12 +07:00):** `(Recommended) Delete all 18 r2/* worktrees and branches, close #2977 and #2978, keep #2444 parked and #2881 open until Wave 5`
  - **A1–A5 (16:14 +07:00):** `(Recommended) Yes to all A1-A5 (archive indexes, immediate close + ask on non-record endings, facts-only wakes, DNS check)`
  - **F1–F10 (16:14 +07:00):** `(Recommended) Yes to all F1-F10 (all 10 A-forced changes above)`
- [x] Wave 0: §2 question sent · answers recorded here (A1–A5, F1–F10, M-a–M-f, T1, R-a, Cleanup; R-b dropped) ·
  map criteria edit (`tooling.gating.honest-fixtures` placed in `tooling.gating` because `repo.gating` is at `health.py`'s max 6/cell; `health.py check` = `map ok`, 186 counted + `repo.simplicity.compatibility-inventory` = 187 A targets) · approval lines (`.claude/rules/sources.md`, `AGENTS.md`) · #2977 & #2978 closed (#2881 PR 7b ticked) · migration doc fixed (Fable's 7 fixes + G1–G4) · `docs/builders.md` flake rule · `rebuild-briefs/a/` · tracker issue #3004 · 18 `r2/*` + clean merged worktrees removed
- [ ] Wave 1: W1-GATES pushed · W1-MOVE merged (landing time: __) · W1-ENGINE merged
- [ ] Wave 2 tranche A: B-APPLE · B-MAC · B-VOICE · B-RELAY
- [ ] Wave 2 tranche B: B-BASE · B-CAPTURE · B-MEMORY · B-CARDS · B-MATTERS · B-DESK · B-HOST · B-TOOLS-DOCS
- [ ] Wave 3: all landed (§6.1 order)
- [ ] Wave 4: glob edit · behaviour audit clean · 187/187 A · final test purge merged
- [ ] Wave 5: §9 all ticked

## Debt plan

- Track: orchestration plan (non-production doc).
- Shape: 16 batches in 5 waves; Wave 1 adds the behaviour-baseline gate, removes the three duplicated projection
  engines and the flat memory folder before the fan-out, so Wave 2 work is disjoint.
- Deletes: three cursor engines, legacy and compatibility paths (W1-GATES inventory), retired scripts, slow, flaky and
  stale tests (rule 13, one purge commit per batch, the final purge).
- Regression case: every behaviour fix names its id in §4.5; the migration's in §9.1.

## Revision Log (Fable Review Applied)

| Item | Resolution |
|---|---|
| B1 Fabricated approvals | Every default-approval phrase removed; archive indexes, findings 6/7/8 and the `dns.ts` check are yes/no items A1–A5 in the single Wave 0 Owner Approval Gate (§2); the `sources.md` line is pushed only after his yes, quoting him |
| B2 A-forced changes | §2.2 table F1–F10, one yes/no each; "no" → anchor amendment; approved rows join the Wave 4 approved list; rule 3 rewritten |
| B3 Unreadable diffs | W1-GATES adds the name-keyed behaviour-baseline gate + `approved-drift.json` before any move; review check (d) and rule 2 use it |
| B4 Finding 7 rule | Row 7 restores BEFORE: any non-record ending → `closing`, all records → closed, all Drops → `dropped`; three case ids; Wave 5 flip list to the owner |
| B5 `Head:` rewrite | `sed` removed; clean rebase lands as is; conflicts resolved in a `review-fix` commit read by range-diff (§3.4, §6.2) |
| B6 Not disjoint | Rule 17 amended (import lines allowed, declared); W1-MOVE moves the three inline prompts; models merged into B-BASE (Tranche B, lands first) with the nine caller files declared; B-HOST's `core/lock.ts` `SERVICES` hunk declared; W1-GATES leaves the four build scripts at root and its `package.json` hunk rides in W1-MOVE |
| N1 Builder split | §3.3 routing and §4.2 table: 10 Opus+Sonnet, 6 Gemini+Hydrogen; cross-provider code review; trailer names the actual builder; rule 25 for Gemini only; reviews wait, never fall back; Claude Primary asked (R-a) |
| N2 No library swaps | All references removed (sources, B-KIT, B-RELAY, §5.1, risks, debt plan); B-RELAY target `< 0`, no new dependency; Wave 4 audit skips step 5 |
| N3 Accessibility retired | Counts 183 / 176 / 187; the card, its index row, the live proof risk and the accessibility-labels case id removed; screen-rules card refreshed from `main`; W1-GATES deletes `design-accessibility.test.ts` and its `DESIGN_TESTS` entries; `minHeight`, scaling fonts and `lineLimit(1)` guards kept under `atomic-tokens`; auditors' approved list updated |
| N4 Slow and flaky tests | Rule 13 and L4 rewritten (delete and log on one tracker issue per batch, re-home cases first); `slow-tests` gate at 5 s with per-file times; `Bottlenecks hit & eliminated:` in every report; Bottleneck column in the sweep table; review check (f); `docs/builders.md` updated in Wave 0 |
| M1 Anchor amendments | §2.3 M-b..M-e (event retention: no new table, every row kept; merge-gate note + `AGENTS.md` line; background budget in code; render cost on a made-up long thread); phone `.ipa` rollback added to B-TOOLS-DOCS |
| M2 One glob edit | Map edits are non-production pushes after his yes; criteria in Wave 0; globs once at Wave 4 start (§8.1) with explicit memory stage folders |
| M3 Scripts paths | W1-GATES rewrites every `scripts/…` path in `map.json` (anchors, measured commands, hubs), re-runs measured commands, regenerates brief path lists; `acommon.md` says paths are at `27b2fa5d4` |
| W1 Tranche A start | Starts once W1-GATES is on `main` |
| W2 ENGINE sequencing | New files and plan during W1-MOVE; call sites and refusal sweep after it merges; two commit groups |
| W3 MOVE scope | Folder moves, prompt moves, `package.json` hunk; matters subfolder line deleted; L6 greps listed |
| L1 First push | Orchestrator's one scoped default-lane push and REST PR open (§3.4, §6.2) |
| L2 Landing repeats | Budgeted (+10–15 min), timed on W1-MOVE, flakes per rule 13 |
| L3 Idle landing | Orchestrator lands only while the builder is idle; builders wait on checks in one foreground command; rule 23 split |
| L4 Quota | §3.3 schedule: 20%/24 h rule, Gemini limited to three Tranche-A builders until the reset, ≤ 3 Opus builders in a set order, no demotion, one full scoring round then `--since last`, Codex offered (R-b) |
| G1 Retired steps | Count old-shape lines first; rewrite only where the count is above 0 |
| G2 Seven settings keys | `agents`, `notifications`, `aura` added (finding 3, §9.1) |
| G3 Locks | `SERVICES` array incl. `chat-sync`, `NIGHT_LOCK`, no loaded `com.ericedouard.life*` job |
| G4 Env vars | Proof sets all three; the real run sets none |
| Nice-to-haves | Runs and `readings.jsonl` kept (§8.3); every merged or empty worktree removed in Wave 0; Appendix A now precedes Appendix B; B-MEMORY counted one way (19); nightly e2e first runs at the Wave 5 restart; case ids registered for `cases-check.ts`; one light Opus read of release and swap hunks |

---

## Appendix A: criterion cards by batch

Generated from `~/Work/codebase-health/life/2026-12-10-0731/scoreboard.json` and `docs/health/map.json` on `main`
(`7d8c02343`). Each card: current grade (the lower scorer), the exact A anchor from the current map, both scorers'
concrete fixes (trimmed at about 650 characters; full text in `report.md`), dependencies and files (at `27b2fa5d4`;
follow renames). "To A" text is the scorer's fix toward the next grade: the A anchor is the bar, and §5 adds the A delta.
Amended anchors (§2.3) replace the quoted ones once pushed.

### W1-GATES: 7 counted below-A criteria + 2 new (`repo.gating.honest-fixtures`, `repo.simplicity.compatibility-inventory`, anchors in §4 Wave 0)

- **`tooling.gating.tool-tests`** now **F** (Gemini F, Opus B) DISPUTED
  - A anchor: `bun run check` runs tests for the merge door, epic close, release targets, the swap, the heavy lane, check scope and flaky-test handling, each with a rejection case
  - To A (Gemini): Trigger `py compile` in scripts/check-scope.ts for both apps/voice/apps/identity/ and apps/voice/apps/stt-bench/, add line-caps.test.ts, voice-zones.test.ts, push-categories.test.ts (and other non-import repo scanners) to STATIC_TESTS and broaden SCANS_REPO in scripts/check-scope.test.ts to catch Glob/readdirSync/readFileSync scanners, and add direct stubbed tests for tools/swap-life.sh and tools/release-main.sh.
  - Files (at 27b2fa5d4; follow renames): `scripts/check-scope.ts`, `scripts/check-scope.test.ts`, `scripts/build-and-swap.test.ts`, `scripts/release-targets.test.ts`, `scripts/merge-pr.test.ts`, `scripts/close-epic.test.ts`, `scripts/swap-wait.test.ts`, `scripts/heavy-lane.test.ts` …
- **`tooling.structure.script-folders`** now **D** (Gemini D, Opus C)
  - A anchor: Every script sits in a folder named for its kind, each file's name says what it does, tests sit beside their script
  - To A (Gemini): Group scripts/ into kind folders (gates/, builds/, releases/, evals/, benches/, e2e/, doors/) keeping each .test.ts beside its script and check.ts at the root, and update references in package.json, tools/, .fallowrc.json, scripts/check-scope.ts, and docs.
  - To A (Opus): Split scripts/ into kind folders (scripts/gate/ for check, check-scope, check-trees, check-swift-targets, flaky-tests, run-step, scrub-check, cases-check; scripts/build/ for app, helper, bundled-tools, windows; scripts/release/ for release, testflight, install-phone-ota, ota-*; scripts/eval/ for bench*, eval, matter-eval, replay*, question-cases, model-replay, voice-naming-score; scripts/gen/ for prompts-doc, life-icons, tray-icons, readme-images, catalog-metadata). Move repo-wide gate tests into scripts/gates/. Rename eval.ts to fact-eval.ts. Update the paths in package.json, check.ts, check-scope.ts, .fallowrc.json entry globs, tools/*.sh …
  - Files (at 27b2fa5d4; follow renames): `scripts/check.ts`, `scripts/check-scope.ts`, `package.json`, `.fallowrc.json`, `tools/merge-pr.sh`, `tools/close-epic.sh`, `tools/build-and-swap.sh`, `tools/release-main.sh` …
- **`repo.gating.baselines-shrink`** now **C** (Gemini C, Opus C)
  - A anchor: Every exception inventory and file cap is exact and may only go down, and every legacy or compatibility path has a dated retirement entry that fails the check once due
  - To A (Gemini): Add a required due date to RetiringEntry in scripts/retiring.ts that fails scripts/retiring.test.ts once past due; add the untracked legacy/compatibility paths (matter-index.ts removedLegacyJson, attachLegacyRuntimes, decision-owner-reads fallback, settings connector:false, events rev-0 compatibility, ledger-store legacy instruction asks) to scripts/retiring.json; extend scripts/merge-pr.ts to refuse raising any numeric cap across all baseline JSON/test tables compared against base.
  - To A (Opus): Generalise checkLineCapsMerge into one 'baselines never rise' check over every inventory (CAPS, LONG_LINES, TOTAL_LINE_CAPS, retiring max, screen-rules-caps, ui-copy-repeats) run by the door and by the pre-push hook on non-production pushes to main; add a `due` date to retiring.json entries that fails once past; add retiring entries for legacyWallStart, the legacy arrival ids and connector:false
  - Files (at 27b2fa5d4; follow renames): `scripts/retiring.ts`, `scripts/retiring.json`, `scripts/retiring.test.ts`, `scripts/merge-pr.ts`, `scripts/imports.test.ts`, `scripts/check.ts`, `scripts/check-scope.ts`
- **`repo.gating.merge-gate`** now **C** (Gemini C, Opus C)
  - A anchor: The pre-push hook runs the check on what the diff touches and whole on a landing push, merges go only through the one merge door on the PR's current head, and neither can be skipped without leaving a trace
  - To A (Gemini): Add a lightweight GitHub branch protection rule or merge-attestation workflow that requires a verifiable check/door receipt on the PR head SHA (making bypasses visible on GitHub), and tighten hasPassedWhole in scripts/check-trees.ts to verify entry.swift when the PR diff touches Swift or Swift-read files.
  - To A (Opus): Record each door merge (a trailer or a git note naming the verdict head and passed tree) and add a sweep step (tools/sweep.sh) that lists main's PR merges since a date without that record; have the pre-push hook log --no-verify-free pushes' passed tree so a main commit with no passed record shows
  - Files (at 27b2fa5d4; follow renames): `.github/workflows/merge-gate.yml`, `scripts/merge-pr.ts`, `scripts/check-trees.ts`, `.githooks/pre-push`, `tools/sweep.sh`
- **`repo.gating.privacy-scrub`** now **C** (Gemini C, Opus C)
  - A anchor: `bun run check` runs the scrub over every diff against the owner's own names and handles, scripts/what-leaves.test.ts fails on any host the security doc does not name, and tests use only made-up people
  - To A (Gemini): Run scripts/what-leaves.test.ts on non-production pushes touching scripts/, tools/, .github/, or prompts/ in scripts/check.ts; expand scripts/what-leaves.test.ts to scan .toml, .json (filtering fixtures/designs), .plist, .github/, and prompts/, plus case-insensitive host constants and template-literal hosts; broaden CREDENTIAL_SOURCE in scripts/scrub-check.ts to cover additional token formats (Resend, Fly, Stripe).
  - To A (Opus): Run what-leaves.test.ts on every push (it is a fast static scan) including the non-production fast path in scripts/check.ts; add .json (minus fixtures with reserved hosts) and .jsonc to its SCANNED list
  - Files (at 27b2fa5d4; follow renames): `scripts/what-leaves.test.ts`, `scripts/check.ts`, `scripts/scrub-check.ts`, `scripts/check-scope.ts`
- **`repo.gating.check-coverage`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` covers every app and package (TypeScript, Swift, the relays) with lint, types, fallow, tests, scrub, cases and evals, and anything left out is written down with its reason
  - Gap to A (scorer why, no fix given at B): Every gated app gets lint, types and tests with documented exclusions; A falls because the gate's own code and lint/boundary configs are exempt from it (an owner ruling, written), so a broken gate reaches main and surfaces only on the next production push, and evals run only on the owner's Mac or on matching diffs
  - Files (at 27b2fa5d4; follow renames): `scripts/check.ts`, `scripts/check-scope.ts`, `tsconfig.json`, `.fallowrc.json`, `docs/operations.md`
- **`repo.gating.speed-flakiness`** now **B** (Gemini B, Opus B)
  - A anchor: A push's check runs only what its diff touches, steps run in parallel, per-step times are recorded, and a test that fails then passes alone is filed and fixed or removed within a stated time
  - Gap to A (scorer why, no fix given at B): Scoped, parallel, timed, and flakes are filed rather than blocking; A needs a stated time within which a filed flake is fixed or removed
  - Files (at 27b2fa5d4; follow renames): `scripts/check.ts`, `scripts/check-scope.ts`, `scripts/flaky-tests.ts`, `scripts/run-step.ts`, `docs/operations.md`

### W1-MOVE: 4 counted below-A criteria + 1 new (`foundations.structure.wire-home`, anchors in §4 Wave 0)

- **`memory.structure.file-jobs`** now **D** (Gemini D, Opus D)
  - A anchor: Every file has one job its name states, and none exports unrelated families of functions
  - To A (Gemini): Split memory-files.ts into focused modules (paths, observation-status, episode-folds, fact-checks, git-commit, correction-writes), split pure time math from zone-store I/O in zones.ts, and separate pure person folding from disk/source readers in who.ts.
  - To A (Opus): Split memory-files.ts by job: paths into memory-paths.ts (drop the barrel re-export), observation status folds into their own file, correction/verdict writers into their own file, commitMemory into a git-commit file; move callers.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/memory-files.ts`, `apps/server/src/memory/memory-paths.ts`, `apps/server/src/memory/zones.ts`, `apps/server/src/memory/who.ts`, `apps/server/src/memory/units.ts`
- **`foundations.structure.layer-homes`** now **C** (Gemini C, Opus C)
  - A anchor: Every core/ module is a shared foundation with importers in two or more layers or a written reason, records/ holds only stored-record schemas, and wire or UI vocabulary has its own home
  - To A (Gemini): Move non-stored wire and UI schemas out of records/ into wire/ (main-session-wire.ts, answer-icon.ts, the non-stored wire parts of registered-agent.ts, and the Lucide catalog from life-icon.ts), and move single-feature settings/setup UI catalogs out of core/ into host/ or wire/.
  - To A (Opus): Move the Settings-screen catalog (setting-definitions.ts, setting-rows.json, setting-sections.ts, setting-editor.ts, mac-step-catalog.ts, mac-step-words.json) to its owning layer (host/settings/ or wire/ if the phone reads it as a contract), keeping only the Settings schema in core/settings.ts; move records/main-session-wire.ts to wire/; make the single-layer gate in scripts/surfaces.test.ts not count core/ itself as an importer layer.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/records/main-session-wire.ts`, `apps/server/src/records/registered-agent.ts`, `apps/server/src/records/answer-icon.ts`, `apps/server/src/records/life-icon.ts`, `apps/server/src/core/mac-step-catalog.ts`, `apps/server/src/core/mac-step-words.json`, `apps/server/src/core/setting-editor.ts`, `apps/server/src/core/session-exchanges.ts` …
- **`host.structure.job-folders`** now **C** (Gemini C, Opus C)
  - A anchor: Every file sits in a folder named for its job family, the root holds only entry points
  - To A (Gemini): Group flat apps/server/src/host/*.ts files into job-family folders (jobs/, commands/, messaging/, outputs/, actions/) keeping only entry points (cli.ts, gateway.ts) at the root, and add matching zones in .fallowrc.json.
  - To A (Opus): Group host/ into job-family folders (night/: nightly, processing-steps, backfill, report; watcher/: watch, watch-jobs, watcher-health, hear; messaging/: chat-*, bridges, sign-in*, portal-joins; decisions/: decision-*, answer-*, inbox; backups/: backup, restore, export; setup/: init, mac-steps, computer, setup-languages), leaving cli.ts and gateway.ts as the root's entry points; update .fallowrc.json zone patterns.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/cli.ts`, `apps/server/src/host/nightly.ts`, `apps/server/src/host/watch.ts`, `apps/server/src/host/archive.ts`, `apps/server/src/host/backup.ts`, `apps/server/src/host/bridges.ts`, `apps/server/src/host/chat-sync.ts`, `apps/server/src/host/voice.ts` …
- **`memory.structure.stage-folders`** now **C** (Gemini C, Opus C)
  - A anchor: Every file sits in a folder named for its stage or read, the root holds only cross-stage entry points, and a newcomer finds a stage's code from the folder list
  - To A (Gemini): Group flat files in apps/server/src/memory/ into stage and read folders (units/, episodes/, observations/, pages/, people/, search/, ledger/, time/) leaving only cross-stage entry points at the root, and add ordered fallow zones for them.
  - To A (Opus): Split the flat root into stage folders (units/, episodes/, observations/, people/, pages/, search/ for index-writer+memory-store+memory-reads, ledger/, sends/ for draft-*), keeping only cross-stage entry points at the root; update scripts/imports.test.ts pins and fallow zones.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/memory-files.ts`, `apps/server/src/memory/units.ts`, `apps/server/src/memory/episodes.ts`, `apps/server/src/memory/extract.ts`, `apps/server/src/memory/pages.ts`, `apps/server/src/memory/who.ts`, `apps/server/src/memory/search.ts`, `apps/server/src/memory/index-writer.ts` …

### W1-ENGINE: 1 counted below-A criteria

- **`foundations.scale.append-reader`** now **C** (Gemini C, Opus C)
  - A anchor: Consumers use incremental views with bounded retention and never materialise unrelated historical rows
  - To A (Gemini): Make in-place folding the default (or sole) mode of readAppended, migrate readMatterLog in memory/matters/matter-events.ts and readTodoLedger in host/inbound.ts to mutate in place (returning read-only views) or read via durable SQLite cursors, and remove the matters/ and inbound.ts exemptions in scripts/bounded-caches.test.ts.
  - To A (Opus): Make in-place the only mode of readAppended (drop the copying start(before) path) and give the matter log and the to-do ledger fold an append-only shape that needs no snapshot copy; callers needing isolation take their own cheap view.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/core/files.ts`, `apps/server/src/memory/matters/matter-events.ts`, `apps/server/src/host/inbound.ts`, `scripts/bounded-caches.test.ts`

### B-APPLE: 21 counted below-A criteria

- **`phone.frontend.atomic-tokens`** now **F** (Gemini F, Opus C) DISPUTED
  - A anchor: Tokens feed atoms, molecules and composed screens, with no parallel numeric scale
  - To A (Gemini): Replace fixed heights and raw point fonts in SetupPill, NumberedSteps, OnboardingActionButton, OnboardingQuietButton, and RecordingWidget with minHeight/Metrics tokens and scaling TypeStep or text-style fonts that allow wrapping at accessibility Dynamic Type sizes; burn down remaining raw numeric CAPS/SYSTEM_CAPS in DesignSystem/, LifeUI/, DictationField.swift, Watch/, and Widgets/.
  - To A (Opus): Move OnboardingBlocks/FlowPrimitives and StateGlyph sizes onto Metrics and TypeStep; add a stack-spacing rule (spacing: <number> other than 0) to scripts/design-system.test.ts and lower it; make DesignCatalog's thread gaps the Metrics.Spacing defaults or name them in Metrics.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Life/Onboarding/OnboardingBlocks.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingFlowPrimitives.swift`, `apps/voice/apps/ios/Widgets/RecordingWidget.swift`, `apps/voice/apps/ios/Watch/App/LifeWatchApp.swift`, `apps/voice/apps/ios/Life/DesignSystem/Row.swift`, `apps/voice/apps/ios/Life/DesignSystem/StateGlyph.swift`, `apps/voice/apps/ios/LifeUI/DraftBlock.swift`, `scripts/design-system.test.ts`
- **`phone.frontend.view-state`** now **F** (Gemini F, Opus D) DISPUTED
  - A anchor: State transitions can be replayed without the UI or implicit global pairing state
  - To A (Gemini): Move onboarding stage choreography and permission/pairing flow transitions out of OnboardingFlowView and OnboardingView into OnboardingStore (or a testable Kit state machine) with explicit single-flight cancellation and no sleep-gated UI locks after stage reveal; disable footer buttons whenever transitions cannot accept input; extract ChatComposer translation/betterWording orchestration and CardFullScreenView resolution/auto-return logic into explicit state owners.
  - To A (Opus): Move the onboarding access step machine into OnboardingStore (or Kit) as a replayable state with its beats as Motion durations; move CardFullScreenView's tapped/rated optimism into LifeStore's ActionState.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Life/Onboarding/OnboardingFlowView.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingFlowView+Pair.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingView.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingStore.swift`, `apps/voice/apps/ios/Life/Messaging/ChatComposer.swift`, `apps/voice/apps/ios/Life/Items/CardFullScreenView.swift`, `apps/voice/apps/ios/Life/Connector/LifeStore+Actions.swift`, `apps/voice/apps/ios/Life/Messaging/ChatPage.swift`
- **`kit.modularity.kit-responsibilities`** now **D** (Gemini D, Opus C)
  - A anchor: Each client feature composes these interfaces with no catch-all connector dependency
  - To A (Gemini): Break the cross-folder cycles and enforce a one-way layer order across separate targets: wire models at the bottom (no transport/action/store imports), transport/API over wire models returning typed responses, observable stores over transport/wire, and navigation referencing only route values rather than stores or MCPError.
  - To A (Opus): Have `LifeAPI` return decoded models (it already names every tool once) and map transport failures to one read outcome, so stores never touch JSON text or MCPError cases. Back it with a target split, so stores cannot import transport.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Package.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/LifeAPI.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Models/Decision.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Models/ChatStrip.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/MessagingStore.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/ChatPageStore.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Navigation/DraftLanding.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Thread/ThreadCards.swift` …
- **`kit.scale.bounded-client-state`** now **D** (Gemini D, Opus B) DISPUTED
  - A anchor: Long sessions keep bounded resident state while persisted work resumes without loss
  - To A (Gemini): Bound ChatPageStore.thumbs and pages (sliding window / LRU), evict closed ChatPageStore entries in MessagingStore beyond a small LRU cap, replace Playback.manifests' full-archive static cache with a bounded/windowed index, add size/count pruning to ReadCache, and add bounded buffering or pause-download backpressure on DrainCoordinator's persist queue.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/ChatPageStore.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/MessagingStore.swift`, `apps/voice/apps/ios/Kit/Sources/AudioPipeline/Playback.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/ReadCache.swift`, `apps/voice/apps/ios/Kit/Sources/Capture/DrainCoordinator+Drain.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/PictureCache.swift`, `apps/voice/apps/ios/Kit/Sources/AudioPipeline/MicCapture.swift`, `apps/voice/apps/ios/Kit/Sources/PendantProtocol/Fragment.swift` …
- **`phone.frontend.copy-owned-once`** now **D** (Gemini D, Opus C)
  - A anchor: Each shown string has one owner (the server's catalog or one client table), shared wording is never retyped per screen, and the same thing has the same words on the phone, the Mac and mail
  - To A (Gemini): Move the 87 repeated shown strings from inline view literals into UICopy, PhoneCopy, or Shared/GlanceCopy.swift (starting with common actions like Copy, Close, Settings, Open Settings, Not sent, Pairing, and reachability errors), standardize curly apostrophes across all phone targets, and burn down scripts/ui-copy-repeats.json toward zero.
  - To A (Opus): Move the capped repeats into PhoneCopy/UICopy, starting with pairing and recording words, and lower scripts/ui-copy-repeats.json as each lands.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/LifeUI/UICopy.swift`, `apps/voice/apps/ios/LifeUI/PhoneCopy.swift`, `apps/voice/apps/ios/Shared/GlanceCopy.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingFlowView+Pair.swift`, `apps/voice/apps/ios/Life/Settings/PairingCard.swift`, `apps/voice/apps/ios/Life/DesignSystem/ThreadComponents.swift`, `apps/voice/apps/ios/Life/DesignSystem/PageShell.swift`, `scripts/ui-copy-repeats.json` …
- **`kit.frontend.navigation-owner`** now **C** (Gemini C, Opus B)
  - A anchor: Every destination is a value in Kit's navigation model, each tab keeps its own path, deep links and notifications enter through the same door, and views never push on their own
  - To A (Gemini): Move route destination types (including SettingsPath and Forward steps) into Kit's navigation model and drive modal stacks from Kit state instead of view-owned NavigationStack/NavigationLink paths.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/LifeConnector/Navigation/TabbedPages.swift`, `apps/voice/apps/ios/Life/Root/OutsideThread.swift`, `apps/voice/apps/ios/Life/Settings/SettingsScreen.swift`, `apps/voice/apps/ios/Life/Settings/SectionParts.swift`, `apps/voice/apps/ios/Life/Messaging/ForwardSheet.swift`, `scripts/thread-covers.test.ts`
- **`kit.frontend.store-fetching`** now **C** (Gemini C, Opus B)
  - A anchor: Each kind of data has one store that joins in-flight reads, cancels superseded ones, invalidates on the facts that change it and is the only thing views read
  - To A (Gemini): Move the remaining LifeStore read domains into dedicated Kit stores, route MessageVersions/Forward/chat-file reads through store state rather than view-local @State, and hold optimistic chat marks in one place shared by list, archived, and open chat pages.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/ChatPageStore.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/ChatListStore.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/MessagingStore.swift`, `apps/voice/apps/ios/Life/Connector/LifeStore.swift`, `apps/voice/apps/ios/Life/Messaging/MessageVersions.swift`, `apps/voice/apps/ios/Life/Messaging/ForwardSheet.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/ReadState.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/LatestRead.swift`
- **`kit.modularity.paired-context`** now **C** (Gemini C, Opus C)
  - A anchor: Pairing-specific work cannot use another pairing's transport or queued delivery by accident
  - To A (Gemini): Require a non-optional PairingTarget (or bound paired client) on every LifeAPI operation, unify requestTypedDecision and requestTypedCard, and replace loose mayQueue booleans with an explicit DeliveryMode enum.
  - To A (Opus): Make `PairingTarget` non-optional on every LifeAPI write and per-card read (callers pass the current pairing's), and give writes an explicit delivery mode like AnswerRoute.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/LifeConnector/LifeAPI.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/MCPClient.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/AnswerRoute.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/MessagingStore.swift`, `apps/voice/apps/ios/Life/Connector/LifeStore.swift`, `apps/voice/apps/ios/Life/Connector/LifeStore+Asks.swift`, `apps/voice/apps/ios/Life/Connector/LifeStore+Actions.swift`
- **`kit.native.background-budget`** now **C** (Gemini C, Opus B)
  - A anchor: Each background activity has a stated budget (wake-ups, scan duty, upload batch), battery use is measured and recorded, and work backs off on low power
  - To A (Gemini): Add a bounded scan timeout / explicit stopScan transition to ConnectionMachine and DrainCoordinator so discovery never scans indefinitely, and guard Uploader.backUp snapshot/pack loops with canRunHeavyWork() and a per-round budget.
  - Depends on / note: Wave 0 anchor amendment M1 (budget enforced and logged in code; battery run is a Wave 5 record only)
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/Capture/ConnectionMachine.swift`, `apps/voice/apps/ios/Kit/Sources/Capture/DrainCoordinator.swift`, `apps/voice/apps/ios/Kit/Sources/Upload/Uploader+Backup.swift`, `apps/voice/apps/ios/Kit/Sources/Capture/CoreBluetoothTransport.swift`, `apps/voice/apps/ios/Kit/Sources/Upload/Uploader.swift`, `apps/voice/apps/ios/Kit/Sources/AudioPipeline/DerivedAudioWorker.swift`, `apps/voice/apps/ios/Kit/Sources/Health/HealthOutbox.swift`
- **`kit.native.calibration-knobs`** now **C** (Gemini C, Opus B)
  - A anchor: Every hardware-dependent value is a named constant in one place per device with its source, and device differences are data rather than branches
  - To A (Gemini): Group per-device hardware traits and timings into a data table per DeviceKind, and name the inline framing, opcode, and audio-buffer literals in Omi.swift, PreparedAudio.swift, and MicCapture.swift.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/PendantProtocol/DeviceKind.swift`, `apps/voice/apps/ios/Kit/Sources/PendantProtocol/Omi.swift`, `apps/voice/apps/ios/Kit/Sources/Capture/DeviceCodec.swift`, `apps/voice/apps/ios/Kit/Sources/Capture/DrainCoordinator.swift`, `apps/voice/apps/ios/Kit/Sources/AudioPipeline/PreparedAudio.swift`, `apps/voice/apps/ios/Kit/Sources/AudioPipeline/MicCapture.swift`
- **`kit.reuse.wire-semantics`** now **C** (Gemini C, Opus C)
  - A anchor: All clients compose canonical payloads, take option and step meanings from the wire rather than hard-coded ids, and keep displayed goals with no local wire policy
  - To A (Gemini): Carry option semantics (later/hand-over/organization) and delivery step semantics on wire fields rather than matching hard-coded string ids in Swift, and share a lightweight wire package between Kit and apps/mac instead of duplicating Integration in LifeAppWire.
  - To A (Opus): Have the wire carry an option's role (later, start, is-them) and a step's meaning, or keep one Kit table of them, and delete the copies in Life/Items views.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/LifeConnector/Models/Decision.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Models/ChatStrip.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/LifeAPI.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Models/Integration.swift`, `apps/mac/Sources/LifeAppWire/Integration.swift`, `apps/mac/Package.swift`, `apps/voice/apps/ios/Life/Items/CardFullScreenView.swift`, `apps/voice/apps/ios/Life/Items/VoicesRow.swift` …
- **`kit.scale.incremental-sync`** now **C** (Gemini C, Opus B)
  - A anchor: Reconnect resumes cursors, and unchanged data costs no repeated decode or collection rebuild
  - To A (Gemini): Add ifNot versioning to readSettings, readPeople, readInstructions, and readRegisteredAgents (and paginate full instruction history), fetch incremental after-cursor deltas in ChatPageStore on message arrivals, and merge page-one updates into ChatListStore without discarding loaded later pages.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/LifeConnector/LifeAPI.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/ChatPageStore.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/ChatListStore.swift`, `apps/voice/apps/ios/Life/Connector/LifeStore.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/MessagingStore.swift`
- **`kit.structure.glossary-names`** now **C** (Gemini C, Opus C)
  - A anchor: Every wire and state type uses the glossary word, and a word means the same on the phone, the Mac and the server
  - To A (Gemini): Align LifeConnector's card/decision types with the glossary word 'card' (retire the Items/ folder and ThreadItem.swift/ThreadCards.items naming in favor of Cards/ThreadCard), disambiguate storage vs capture incident names, and replace the Ogg vendor tag 'lifelog' with 'life'.
  - To A (Opus): Rename `Channel` to the glossary's word (e.g. `NetworkName`) and add a glossary line for any phone-only concept a type names.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/LifeConnector/Items/ThreadItem.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Thread/ThreadCards.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Thread/OpenedAsks.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Thread/AskViewResolution.swift`, `apps/voice/apps/ios/Kit/Sources/SourceStore/Incident.swift`, `apps/voice/apps/ios/Kit/Sources/AudioPipeline/PreparedAudio.swift`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Models/Channel.swift`, `docs/glossary.md`
- **`kit.structure.target-shape`** now **C** (Gemini C, Opus C)
  - A anchor: Every target is one responsibility with a line budget, extensions link only the targets they need
  - To A (Gemini): Split LifeConnector into ordered targets (LifeWire/models, LifeTransport/OAuth+MCP, LifeMessaging, LifeThreadState, LifeNavigation) so LifeUI and LifeNotificationContent link only LifeWire without MacLinkFramework, LifeNotificationService skips Messaging/Thread/Navigation, and extract widget status types out of Capture so LifeWidgets drops Capture.
  - To A (Opus): Split LifeConnector along its folders: a transport target (MCPClient, OAuth, LifeHTTP, SSE, MCPError, LifeToken, Credentials), a wire-models target (Models/ decoding types such as Decision, DecisionNotification, ChatWire), and the stores (Messaging/, Thread/, Navigation/). The notification extensions then link transport + models only.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Package.swift`, `apps/voice/apps/ios/project.yml`, `apps/voice/apps/ios/Kit/Sources/LifeConnector`
- **`phone.frontend.render-cost`** now **C** (Gemini C, Opus C)
  - A anchor: Long lists are lazy with stable identity, images are decoded at display size off the main thread, view bodies do no I/O or heavy computation, and scrolling is profiled on the longest real thread
  - To A (Gemini): Switch ThreadView's ScrollView content to LazyVStack (or keep Show earlier windowed lazily) and cache ThreadTimeline / AnswerPart parsing outside body; move LinkCard, FileBubble, and QRImage decoding/rendering off the main thread and out of body (caching decoded UIImage/CGImage via @concurrent helper and shared CIContext); memoize MarkdownView blocks/attributed runs, ChatPage day grouping, and ChatComposer language detection on input changes rather than recomputing per redraw.
  - To A (Opus): Hold ThreadTimeline in LifeThread (recomputed on entries change) and draw the thread's lines in a LazyVStack with stable ids.
  - Depends on / note: Wave 0 anchor amendment M1 (made-up thread at least as long as the longest real one)
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Life/Thread/ThreadView.swift`, `apps/voice/apps/ios/Life/DesignSystem/LinkCard.swift`, `apps/voice/apps/ios/Life/DesignSystem/ChatMedia.swift`, `apps/voice/apps/ios/LifeUI/CardBlocks.swift`, `apps/voice/apps/ios/LifeUI/LifeWords.swift`, `apps/voice/apps/ios/Life/Messaging/ChatPage.swift`, `apps/voice/apps/ios/Life/Messaging/ChatComposer.swift`
- **`phone.gating.screen-rules`** now **C** (Gemini C, Opus B)
  - A anchor: `bun run check` runs scripts/surfaces.test.ts, scripts/shown-kinds.test.ts and scripts/ui-copy.test.ts over every screen, each rejecting a violating fixture
  - To A (Gemini): Exclude all DesignSystem/Catalog/ files from readAppViews() in scripts/shown-kinds.ts:158, add rejecting fixtures and non-ask shown-kind view coverage to scripts/shown-kinds.test.ts and scripts/ask-coverage.test.ts. (Its design-accessibility clause is dropped: owner ruling, 10 Dec.)
  - Files (at 27b2fa5d4; follow renames): `scripts/shown-kinds.ts`, `scripts/shown-kinds.test.ts`, `scripts/ask-coverage.test.ts`, `scripts/thread-covers.test.ts`, `scripts/ui-copy.test.ts`, `scripts/surfaces.test.ts`, `scripts/check.ts`
- **`phone.reuse.repeated-components`** now **C** (Gemini C, Opus C)
  - A anchor: Screens compose canonical components with no copied layout or duplicated interaction policy
  - To A (Gemini): Consolidate SetupPill, OnboardingActionButton, OnboardingQuietButton, and SkipAccessPill onto PillStyle and QuietChip (extending PillStyle with morphing/approved state if needed), unify ChoiceCards and OnboardingOptionCard into one option-card component, unify SetupExample and OnboardingCompactPreview, and extract the shared pairing confirm/progress/error body between PairingCard and OnboardingFlowView+Pair.
  - To A (Opus): Give PillStyle the loading/approved states (ActionPillState) and draw SetupPill, OnboardingActionButton and OnboardingQuietButton with it; fold AirySetupRow into Row.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Life/DesignSystem/PillStyle.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingBlocks.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingFlowPrimitives.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingFlowView+Pair.swift`, `apps/voice/apps/ios/Life/Settings/PairingCard.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingFlowView.swift`
- **`phone.structure.feature-folders`** now **C** (Gemini C, Opus C)
  - A anchor: Every screen's files sit in its feature folder, the design-system folder holds only primitives, each file holds one view or one helper
  - To A (Gemini): Move single-feature organisms out of Life/DesignSystem/ into their owning feature folders (MatterComponents -> Items/, ChatMedia/ChatMessageParts/ForwardPreview/NotSentBubble/SuggestionChips/TranslationRow -> Messaging/, SettingsControls/SettingsNote -> Settings/), move PairOffer out of Settings/PairingCard.swift into a shared pairing module, and split multi-component grab-bag files (MessagingComponents.swift, OnboardingFlowPrimitives.swift, OnboardingBlocks.swift, ThreadComponents.swift, AskComponents.swift, DictationField.swift) into focused one-view-or-cohesive-unit files.
  - To A (Opus): Move matter organisms to Items/ (or a Matters/ folder) and settings rows to Settings/; split ThreadComponents, MessagingComponents and OnboardingFlowPrimitives into one view per file; move HealthReporter and IncidentNotifier out of Root/ into the features they serve.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Life/DesignSystem/MatterComponents.swift`, `apps/voice/apps/ios/Life/DesignSystem/ChatMedia.swift`, `apps/voice/apps/ios/Life/DesignSystem/ChatMessageParts.swift`, `apps/voice/apps/ios/Life/DesignSystem/AskComponents.swift`, `apps/voice/apps/ios/Life/DesignSystem/SettingsControls.swift`, `apps/voice/apps/ios/Life/DesignSystem/ThreadComponents.swift`, `apps/voice/apps/ios/Life/Messaging/MessagingComponents.swift`, `apps/voice/apps/ios/Life/Onboarding/OnboardingFlowPrimitives.swift` …
- **`kit.gating.wire-state`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` runs Kit's wire and state suites and scripts/wire-fixtures.test.ts over the inventory of client paths, rejecting wire drift and invalid transitions
  - Gap to A (scorer why, no fix given at B): Fixtures come from the server's tests, so they cannot drift from what the server sends. Action sequencing, pairing changes and reconnect have deterministic Swift tests the gate runs. Not A: no inventory of client paths checks that every tool a client calls has a fixture and a transition test.
  - Files (at 27b2fa5d4; follow renames): `scripts/wire-fixtures.test.ts`, `scripts/check-swift-targets.ts`, `apps/voice/apps/ios/Kit/Tests/LifeConnectorTests/ModelsTests.swift`, `apps/voice/apps/ios/Kit/Tests/LifeConnectorTests/ActionStateTests.swift`, `apps/voice/apps/ios/Kit/Tests/LifeConnectorTests/ThreadCardsTests.swift`, `apps/voice/apps/ios/Kit/Tests/LifeConnectorTests/ChatListStoreTests.swift`
- **`kit.native.capture-durability`** now **B** (Gemini B, Opus A)
  - A anchor: One authority decides what may be acknowledged (a contiguous durable prefix), every protocol goes through it, and tests kill the process between write and acknowledge
  - Gap to A (scorer why, no fix given at B): One authority (PageSink.ackableIndex) decides the contiguous durable prefix, and both device protocols acknowledge only through it, fenced by connection generation and drain id. A test simulates a crash between the pack write and its receipt and checks the ackable index stays at the last committed page.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/ios/Kit/Sources/Capture/DrainCoordinator+Drain.swift`, `apps/voice/apps/ios/Kit/Sources/SourceStore/PageSink.swift`, `apps/voice/apps/ios/Kit/Sources/SourceStore/SourceStore.swift`, `apps/voice/apps/ios/Kit/Sources/Capture/DeviceCodec.swift`, `apps/voice/apps/ios/Kit/Tests/SourceStoreTests/SourceStoreTests.swift`
- **`phone.gating.visual-reuse`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` runs scripts/design-system.test.ts over screens, primitives and the accessory targets (Widgets, Watch, notifications), with documented exceptions, caps that only go down and rejecting fixtures for raw styles and wrong imports
  - Gap to A (scorer why, no fix given at B): Screens, primitives and accessory targets all have passing guards with caps and fixtures; Shared/ primitives escape and the cap ratchet is a convention (exact-equal caps) not a lower-only check, so B not A.
  - Files (at 27b2fa5d4; follow renames): `scripts/design-system.test.ts`, `scripts/surfaces.test.ts`, `scripts/brand.test.ts`, `scripts/check.ts`, `apps/voice/apps/ios/Shared/BatteryGlyph.swift`
- `kit.simplicity.earned-machinery` now C (uncounted; keep or improve, never regress). A: Every protocol has two or more conformers or a test seam with a reason, every cache is measured, and no path for a retired build remains
- `phone.simplicity.earned-machinery` now C (uncounted; keep or improve, never regress). A: Every wrapper, modifier and state holder has two or more uses or a reason, and no screen or route for a retired design remains

### B-MAC: 6 counted below-A criteria + 1 new (`mac.native.failure-visible`, anchors in §4 Wave 0)

- **`mac.native.supervision`** now **F** (Gemini F, Opus D) DISPUTED
  - A anchor: Every supervised command restarts with backoff, sleep and wake are handled, an update that fails health checks rolls back by itself, and each case has a test
  - To A (Gemini): Add per-command exponential backoff and crash-loop/unreachable health state to Supervisor, surface helper startup and crash-loop failures on MenuBarIcon and MenuBar (plus user notification), observe NSWorkspace sleep/wake in LifeApp to recheck supervised helpers and due nightly work on wake, implement a Sparkle/post-update health check with automatic rollback (or backup swap), and add SupervisorTests for backoff, crash-loop surfacing, sleep/wake, and rollback.
  - To A (Opus): Give `keep` an exponential backoff with a crash-loop ceiling that flips a broken state the menu shows; clear `integrations` or mark them stale when the gateway read fails; observe wake to refresh at once; add a Sparkle delegate that health-checks `life app` after an update and reinstalls the previous build on failure; test each case.
  - Files (at 27b2fa5d4; follow renames): `apps/mac/Sources/LifeAppCore/Supervisor.swift`, `apps/mac/Sources/LifeApp/LifeApp.swift`, `apps/mac/Sources/LifeApp/MenuBar.swift`, `apps/mac/Sources/LifeApp/Helper.swift`, `apps/mac/Tests/LifeAppCoreTests/SupervisorTests.swift`
- **`mac.frontend.brand-tokens`** now **C** (Gemini C, Opus C)
  - A anchor: Every colour, font, spacing and radius comes from one brand file that follows the shared tokens, with no raw value in a view
  - To A (Gemini): Add spacing, small-radius, and missing type-step/opacity tokens to Brand.swift (aligned with tokens.css where shared), replace raw padding, spacing, cornerRadius, font sizes, and colour literals across LifeApp views, and drive the apps/mac caps in scripts/design-system.test.ts down to zero.
  - To A (Opus): Add the brand's spacing and size tokens to Brand.swift (from assets/brand/tokens.css), replace raw paddings, radii, off-scale font sizes and `.white` in SetupParts, MenuBar, NetworkSignInView and SetupAddress, and lower the caps in scripts/design-system.test.ts.
  - Files (at 27b2fa5d4; follow renames): `apps/mac/Sources/LifeApp/Brand.swift`, `apps/mac/Sources/LifeApp/SetupParts.swift`, `apps/mac/Sources/LifeApp/MenuBar.swift`, `apps/mac/Sources/LifeApp/NetworkSignInView.swift`, `apps/mac/Sources/LifeApp/SetupAddress.swift`, `apps/mac/Sources/LifeApp/SetupWindow.swift`, `apps/mac/Sources/LifeApp/MessagesAutomationTile.swift`, `apps/mac/Sources/LifeApp/SetupSteps/MessagingStep.swift` …
- **`mac.frontend.setup-state`** now **C** (Gemini C, Opus C)
  - A anchor: Setup's pages and their order come from the one catalog, the flow's state is one model outside the views, an opened page is kept until he leaves it, and the flow can be replayed in a test
  - To A (Gemini): Move each step's answer label, readiness predicate, and primary-button action onto Setup (following SourcesStep's sourcesAnswer/connectOrAdvance pattern), fix Setup.read(from:) so advance() moves from .far before or independently of isKnown(.far) flipping, and replay full step transitions in SetupFlowTests.
  - To A (Opus): Move FarStep's answer/read, BackupStep's start and PhoneStep's mode into Setup (covered by SetupFlowTests), and drop or shrink the built-in page list.
  - Files (at 27b2fa5d4; follow renames): `apps/mac/Sources/LifeAppCore/Setup.swift`, `apps/mac/Sources/LifeApp/SetupSteps/YouStep.swift`, `apps/mac/Sources/LifeApp/SetupSteps/AIStep.swift`, `apps/mac/Sources/LifeApp/SetupSteps/LangsStep.swift`, `apps/mac/Sources/LifeApp/SetupSteps/MessagingStep.swift`, `apps/mac/Sources/LifeApp/SetupSteps/FarStep.swift`, `apps/mac/Sources/LifeApp/SetupSteps/BackupStep.swift`, `apps/mac/Sources/LifeApp/SetupAddress.swift` …
- **`mac.modularity.helper-verbs`** now **C** (Gemini C, Opus C)
  - A anchor: The app never reads Life's files or repeats a default, every answer's shape is defined once on the server and decoded in one wire target, and a new setting needs no app code
  - To A (Gemini): Remove repeated defaults by waiting on life app's SetupCatalog instead of duplicating SetupCatalog.builtIn (or generating it), surfacing an unavailable state instead of defaulting to .scribe in SetupLanguages.swift, serving pricing/cap copy from the server payload, and adding server-written wire fixtures for SetupSettings, VoiceStatus, and WebAddress answers.
  - To A (Opus): Have the helper own source toggling (`life settings sources add|remove <name>`), send the memory language default and per-network method notes in `life app`/the integrations read, and shrink `builtIn` to the pages only (or none, showing a wait until the first answer).
  - Files (at 27b2fa5d4; follow renames): `apps/mac/Sources/LifeAppWire/SetupAnswers.swift`, `apps/mac/Sources/LifeAppCore/SetupLanguages.swift`, `apps/mac/Sources/LifeAppCore/Setup.swift`, `apps/mac/Sources/LifeApp/SetupSteps/LangsStep.swift`, `apps/mac/Sources/LifeApp/SetupSteps/AIStep.swift`, `apps/mac/Tests/LifeAppWireTests/LifeAppWireTests.swift`, `apps/mac/Sources/LifeAppCore/SetupSources.swift`, `apps/mac/Sources/LifeAppCore/SetupAI.swift` …
- **`mac.structure.target-jobs`** now **C** (Gemini C, Opus C)
  - A anchor: Every target is one responsibility, every file one view or one helper, and none is a grab bag
  - To A (Gemini): Split SetupParts.swift into cohesive component files (page chrome, form controls, status/flow rows, cards), move SetupAddress.swift into Sources/LifeApp/SetupSteps/AddressStep.swift, and split QuietCore/Helper.swift into focused modules for Core Audio watching, WebSocket transport, and LLM CLI execution.
  - To A (Opus): Split QuietCore/Helper.swift into Audio.swift, the socket/outbox Helper and a ModelRunner file; move NetworkSignInView's Catcher into LifeAppCore beside NetworkSignIn (testable) and the window manager into its own file; move step-specific parts (SourceRow, MailMock, KeyBlock, FlowLinesView) next to their steps.
  - Files (at 27b2fa5d4; follow renames): `apps/mac/Sources/LifeApp/SetupParts.swift`, `apps/mac/Sources/LifeApp/SetupAddress.swift`, `apps/voice/apps/mac-quiet/Sources/QuietCore/Helper.swift`, `apps/mac/Sources/LifeApp/NetworkSignInView.swift`, `apps/mac/Sources/LifeAppCore/NetworkSignIn.swift`
- **`mac.native.concurrency`** now **B** (Gemini B, Opus B)
  - A anchor: Strict concurrency is complete on every target, process and socket callbacks hop to their owning actor, and unchecked annotations sit on a short written list
  - Gap to A (scorer why, no fix given at B): Both packages build under Swift 6 strict concurrency; the two unchecked escapes each carry a written reason and process, socket and Core Audio callbacks hop to their owner (main actor or the helper's queue). No short written list of the escapes, so not A.
  - Files (at 27b2fa5d4; follow renames): `apps/mac/Package.swift`, `apps/voice/apps/mac-quiet/Package.swift`, `apps/mac/Sources/LifeAppCore/Supervisor.swift`, `apps/mac/Sources/LifeApp/SetupWindow.swift`, `apps/mac/Sources/LifeApp/NetworkSignInView.swift`, `apps/voice/apps/mac-quiet/Sources/QuietCore/Helper.swift`, `apps/voice/apps/mac-quiet/Sources/voice-quiet/StayAwake.swift`, `apps/voice/apps/mac-quiet/Sources/voice-quiet/main.swift`
- `mac.simplicity.earned-machinery` now B (uncounted; keep or improve, never regress). A: The app holds supervision, setup and the menu bar and nothing that duplicates the phone or the server

### B-VOICE: 16 counted below-A criteria

- **`voice.modularity.pipeline-zones`** now **D** (Gemini D, Opus C)
  - A anchor: Each zone has an explicit narrow API and the zones form an acyclic order
  - To A (Gemini): Extract shared primitives out of downstream stage folders to break all five bidirectional folder edges (move voice-vectors, voice-linkage, naming-thresholds, and recognized-rows under speakers/ or a shared lower layer; move interval unioned out of thin-phone/page-rules; invert mac/quiet-ranges -> cut/grouping and cut -> transcribe dependencies), tighten .fallowrc.json voice zones into an acyclic DAG, and move the ElevenLabs realtime token fetch from routes/live-words.ts into transcribe/elevenlabs.ts.
  - To A (Opus): Give each table family one store module (jobs, passages, quiet ranges, assignments) that owns its SQL, make services call them, and add a voice-store zone in .fallowrc.json that only services may import.
  - Files (at 27b2fa5d4; follow renames): `.fallowrc.json`, `apps/voice/apps/server/src/routes/live-words.ts`, `apps/voice/apps/server/src/transcribe/elevenlabs.ts`, `apps/voice/apps/server/src/cut/cutter.ts`, `apps/voice/apps/server/src/cut/timeline-spans.ts`, `apps/voice/apps/server/src/mac/quiet-ranges.ts`, `apps/voice/apps/server/src/speakers/decide.ts`, `apps/voice/apps/server/src/speakers/profiles.ts` …
- **`voice.gating.scale-retirement`** now **C** (Gemini B, Opus C)
  - A anchor: `bun run check` runs query-plan and whole-read guards and dated scripts/retiring.json entries over search, queues, backup and every legacy path, each with a rejection test
  - To A (Opus): Add explain-query-plan tests for the job claim and search's candidate query, a bound test on passages read per query, and retiring.json entries for the pre-bucket and pre-20-Nov branches.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/reads/search.test.ts`, `apps/voice/apps/server/src/transcribe/jobs.test.ts`, `scripts/retiring.json`, `scripts/whole-reads.test.ts`
- **`voice.pipeline.paid-work-once`** now **C** (Gemini B, Opus C)
  - A anchor: Each rule has one authority function every path goes through, a crash at any step resumes without paying again or losing a page, and tests inject a crash at each step
  - To A (Opus): Move the maybeBilled refusal into retry() and back() in job-sends.ts (fail instead of requeue when the send may be billed) and drop the per-caller checks.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/transcribe/job-sends.ts`, `apps/voice/apps/server/src/transcribe/job-results.ts`, `apps/voice/apps/server/src/transcribe/jobs.ts`
- **`voice.reuse.live-model`** now **C** (Gemini C, Opus C)
  - A anchor: Retired adapters and obsolete configuration names have no production callers
  - To A (Gemini): Retire oldChapterLatency from GET /status and latency.ts (and drop its retiring.json allowance to 0), remove dead splitSuggestions and pre-v6 speakerKinds conversions once old rows are migrated or dropped, retire pre-bucket PUT /jobs/{jobId}/audio when backfill is complete, and drop the unused quick_transcriptions table in a migration.
  - To A (Opus): Backfill or retire pre-bucket jobs and pre-20-Nov sends with one migration (owner's OK), then delete the compatibility branches and add scripts/retiring.json entries at max 0 for them.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/reads/status.ts`, `apps/voice/apps/server/src/reads/latency.ts`, `apps/voice/apps/server/src/reads/feed.ts`, `apps/voice/apps/server/src/naming/naming-queue.ts`, `apps/voice/apps/server/src/routes/backup.ts`, `apps/voice/apps/server/src/backup/backup.ts`, `apps/voice/packages/db/src/schema/transcription-jobs.ts`, `scripts/retiring.json` …
- **`voice.reuse.shared-primitives`** now **C** (Gemini C, Opus B)
  - A anchor: Common primitives compose identically across the process boundary, with no caller-specific fork
  - To A (Gemini): Move constant-time secret comparison (same) into a paths-free module in apps/server/src/core/ (e.g., core/hash.ts) so app.ts and elevenlabs.ts use it and extend scripts/imports.test.ts to cover apps/voice/; extract route-pattern matching and cursor validation to a shared paths-free helper if kept in both processes.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/core/hash.ts`, `apps/server/src/core/secret.ts`, `apps/voice/apps/server/src/app.ts`, `apps/voice/apps/server/src/transcribe/elevenlabs.ts`, `scripts/imports.test.ts`, `apps/voice/apps/server/src/config.ts`, `apps/voice/apps/server/src/intelligence/runs.ts`, `apps/voice/apps/identity/app.py`
- **`voice.scale.indexed-search`** now **C** (Gemini C, Opus C)
  - A anchor: Candidate and ranking work stays bounded as unrelated history grows
  - To A (Gemini): Cap probedClusters by an absolute passage/cluster ceiling (not a linear share of total history), combine cluster probing with date/person filters (and add a normalized passage_people join table indexed by person_id), and remove the full-table retired-conversation delete scan in indexStale by deleting passages on conversation retirement.
  - To A (Opus): Probe a fixed number of passages (or clusters) rather than a share, apply the cluster probe with date filters too, and index person ids in a join table instead of scanning json_each.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/reads/search-clusters.ts`, `apps/voice/apps/server/src/reads/search.ts`, `apps/voice/packages/db/src/schema/conversations-and-runs.ts`, `scripts/query-plans.test.ts`
- **`voice.scale.queue-progress`** now **C** (Gemini C, Opus B)
  - A anchor: Per-stage backpressure and bounded retry scheduling preserve ingest and ACK progress
  - To A (Gemini): Track lastAttemptAt (or backoff/attempt count) on transcription_jobs so claim serves unattempted jobs before retried/put-back ones via an index, bound reconcile batch size, and bound namingQueue/readVoiceMap refreshes so they do not scan unfiltered speakerAssignments/voiceProfiles or recompute every historical card on each edit.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/transcribe/jobs.ts`, `apps/voice/apps/server/src/transcribe/job-sends.ts`, `apps/voice/apps/server/src/transcribe/job-results.ts`, `apps/voice/apps/server/src/naming/naming-queue.ts`, `apps/voice/apps/server/src/speakers/profiles.ts`, `apps/voice/packages/db/src/schema/transcription-jobs.ts`, `apps/voice/apps/server/src/naming/naming-cache.ts`, `apps/voice/apps/server/src/naming/excerpts.ts`
- **`voice.structure.glossary-names`** now **C** (Gemini C, Opus C)
  - A anchor: Every concept has one glossary name used identically in the server, the wire and Life's client
  - To A (Gemini): Align wire and code names to single glossary terms: rename field dictation route/module or distinguish suppressed quiet dictation cleanly, unify 'ignore' and 'unknown' stranger actions, rename Life's client turnRef/readVoices helpers to avoid shadowing server meanings, and plan retirement of 'identity' vs 'speech service' and 'lifelog' identifiers.
  - To A (Opus): Qualify the speaker meaning everywhere (speaker voice / voice group) in code and routes, add it to docs/glossary.md, and rename the remaining lifelog strings outside stored formats (test titles, comments).
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/routes/speakers.ts`, `apps/voice/apps/server/src/naming/naming-queue.ts`, `apps/voice/apps/server/src/change-log.ts`, `apps/server/src/sources/voice-server/voice-turns.ts`, `apps/server/src/sources/voice-server/voice-server-speakers.ts`, `apps/voice/apps/server/src/backup/export.ts`, `apps/voice/apps/server/src/cut/audio.ts`, `docs/glossary.md` …
- **`voice.gating.process-contract`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` runs the openapi contract test and the Life-to-voice check in scripts/zones-and-cycles.test.ts over both sides, each rejecting a boundary violation
  - Gap to A (scorer why, no fix given at B): Contract and no-direct-import checks pass in the gate; they lack rejection cases and miss relative-path imports, so not A.
  - Files (at 27b2fa5d4; follow renames): `scripts/check.ts`, `scripts/zones-and-cycles.test.ts`, `apps/server/src/sources/voice-server/voice-server-contract.test.ts`
- **`voice.modularity.connection-state`** now **B** (Gemini B, Opus B)
  - A anchor: Explicit state transitions connect transport and pipeline modules that can each be replaced
  - Gap to A (scorer why, no fix given at B): Transport, the audio pipeline and policy are separate modules; state transitions are implicit callbacks over closure state rather than an explicit state machine, so not A.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/mac/mac-socket.ts`, `apps/voice/apps/server/src/mac/mac-events.ts`, `apps/voice/apps/server/src/mac/llm-dispatch.ts`, `apps/voice/apps/server/src/services.ts`
- **`voice.modularity.rest-boundary`** now **B** (Gemini A, Opus B)
  - A anchor: Life talks to the voice server only through the declared REST contract, with no implementation or database coupling
  - Gap to A (scorer why, no fix given at B): Life talks to the voice server only through REST and imports no voice code or database; the host still knows the archive's file path and checks it exists, a small storage coupling that keeps it from A.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/voice-server/voice-server-call.ts`, `apps/server/src/sources/voice-server/voice-store.ts`, `apps/server/src/host/voice.ts`, `scripts/zones-and-cycles.test.ts`
- **`voice.pipeline.dictation-held`** now **B** (Gemini A, Opus B)
  - A anchor: One quiet-range check guards every exit (cutter, claim, each send, each identity request), a refused piece resumes without resending earlier ones, and tests cover each exit
  - Gap to A (scorer why, no fix given at B): Every exit where audio leaves checks the quiet ranges; the check is implemented in two or three places rather than one function, so not A.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/cut/cutter.ts`, `apps/voice/apps/server/src/transcribe/jobs.ts`, `apps/voice/apps/server/src/naming/excerpts.ts`, `apps/voice/apps/server/src/thin-phone/page-labels.ts`, `apps/voice/apps/server/src/mac/quiet-ranges.ts`
- **`voice.scale.streamed-backup`** now **B** (Gemini B, Opus B)
  - A anchor: Resumable chunked backup limits repeated work to changed or failed chunks
  - Gap to A (scorer why, no fix given at B): Backup holds bounded memory and never blocks ingest, but each daily run re-hashes every staged file, so repeated work is not limited to changed chunks (A).
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/backup/backup.ts`, `apps/voice/apps/server/src/backup/export.ts`, `apps/voice/apps/server/src/backup/archive-copy-worker.ts`, `apps/voice/apps/server/src/backup/restic.ts`
- **`voice.server.access-capability`** now **B** (Gemini B, Opus B)
  - A anchor: Capabilities bind explicit route rights and can be revoked independently
  - Gap to A (scorer why, no fix given at B): Life, readers, the map, the Mac and the phone hold distinct enforced capabilities, each revocable alone; the phone's device token opens every route (including Life-only writes like POST /notifications) rather than an explicit list, so not A.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/app.ts`, `apps/voice/apps/server/src/config.ts`
- **`voice.server.store-upgrades`** now **B** (Gemini B, Opus B)
  - A anchor: Every store has a version, each change is one ordered migration or a rebuild from source, upgrades are tested from every prior version, and no reader patches shape at open
  - Gap to A (scorer why, no fix given at B): Every store upgrades through versioned migrations or a declared rebuild; no test upgrades from every prior version, so not A.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/packages/db/src/index.ts`, `apps/voice/packages/db/src/journal.test.ts`, `apps/server/src/sources/voice-server/voice-store.ts`
- **`voice.structure.stage-folders`** now **B** (Gemini B, Opus B)
  - A anchor: Every file sits in a folder named for its stage, the source root holds only entry points, and no file is a grab bag
  - Gap to A (scorer why, no fix given at B): Stages have their own folders and the root is a short list of one-job cross-stage files; a few shared helpers sit in a stage folder (error reporting under phone/, the audio store under cut/) and config.ts doubles as the home of wire primitives, so not A.
  - Files (at 27b2fa5d4; follow renames): `apps/voice/apps/server/src/app.ts`, `apps/voice/apps/server/src/services.ts`, `apps/voice/apps/server/src/config.ts`, `apps/voice/apps/server/src/phone/diagnostics.ts`, `apps/voice/apps/server/src/cut/audio-store.ts`
- `voice.simplicity.earned-machinery` now C (uncounted; keep or improve, never regress). A: Every queue, cache, flag and provider seam has a measured need or two real uses, and no setting exists that never changes

### B-RELAY: 4 counted below-A criteria

- **`relay.server.bounded-state`** now **F** (Gemini F, Opus F)
  - A anchor: Every map keyed by a free identifier has a per-key and a total bound with eviction, limits are enforced before allocation, and abuse cannot push out honest users
  - To A (Gemini): Add rate limits, a concurrency cap, and a short timeout (wired to req.signal) to acmeHandler on port 80; add an idle timeout to serveMac connections plus a per-connection stream concurrency cap and read timeout in answerStream; enforce per-IP/per-name connection caps on serveTls and reject oversized ClientHello lengths before Buffer.concat; cap macDialer's open map and signupDesk's writes queue depth; and refresh key order on hit in limitOf.
  - To A (Opus): Give each sign-up connection a short lifetime or idle timeout (a sign-up needs seconds) and count slots so idle ones go first; on 443 add a per-source connection cap (enable Fly's proxy_proto handler on the TCP service to see the client address) alongside the total, and set explicit [[services.concurrency]] in fly.toml; await or cap concurrent answerStream calls per connection; add a test per limit.
  - Files (at 27b2fa5d4; follow renames): `apps/web-relay/relay.ts`, `apps/web-relay/signup.ts`, `apps/web-relay/relay.test.ts`, `apps/web-relay/signup.test.ts`, `apps/web-relay/fly.toml`, `apps/web-relay/WIRE.md`
- **`relay.gating.relay-tests`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` runs the relay's test files (relay, sni, signup, names, dns, app-attest, image) with a rejection case for each rule, and a test fails if the relay imports the server
  - Gap to A (scorer why, no fix given at B): The check runs every relay test file named in A, with rejection cases for routing, naming, DNS, attestation and sign-up, and an import test; fakes are tight (attestations are built by a real CA chain, and the pinned root rejects them). Not A: several written wire rules (connection caps, the desk's ask limit, hello limits) have no rejection case.
  - Files (at 27b2fa5d4; follow renames): `scripts/check.ts`, `scripts/imports.test.ts`, `apps/web-relay/relay.test.ts`, `apps/web-relay/sni.test.ts`, `apps/web-relay/signup.test.ts`, `apps/web-relay/names.test.ts`, `apps/web-relay/dns.test.ts`, `apps/web-relay/app-attest.test.ts` …
- **`relay.infra.declared-deploy`** now **B** (Gemini B, Opus B)
  - A anchor: Image and deploy config are files in the repo, secrets live only in the host's secret store, a deploy is one documented command from a merged commit, and the previous release can be restored by one command
  - Gap to A (scorer why, no fix given at B): Declared image and config, secrets outside the repo, deploy is one command run from merged main, and rollback is documented. Not A: restoring the previous release needs a lookup of its image first, not one command, and the web relay's store has no migration step (CREATE TABLE IF NOT EXISTS only), so a shape change relies on the note in fly.toml.
  - Files (at 27b2fa5d4; follow renames): `apps/web-relay/fly.toml`, `apps/web-relay/Dockerfile`, `apps/web-relay/image.test.ts`, `apps/push-relay/fly.toml`, `apps/push-relay/Dockerfile`, `apps/push-relay/image.test.ts`, `tools/release-main.sh`
- **`relay.modularity.self-contained`** now **B** (Gemini B, Opus B)
  - A anchor: Each relay imports nothing outside its folder, shares only a written wire with the Mac and the phone, and can be deployed from its folder alone
  - Gap to A (scorer why, no fix given at B): No relay imports the server (a test enforces it) and each relay builds from its folder alone with its own lockfile; both wires are written. Not A: the push relay shares code, not only a written wire, with the voice server and the Mac (they import its Push schema and APNs request builder), and the Mac's side of the web wire re-declares the sign-up shapes by hand rather than from a contract both sides check.
  - Files (at 27b2fa5d4; follow renames): `apps/web-relay/relay.ts`, `apps/web-relay/signup.ts`, `apps/web-relay/WIRE.md`, `apps/web-relay/Dockerfile`, `apps/push-relay/relay.ts`, `apps/push-relay/push.ts`, `apps/push-relay/apns-request.ts`, `apps/push-relay/WIRE.md` …
- `relay.simplicity.small-relay` now B (uncounted; keep or improve, never regress). A: No framework, store or feature beyond routing, challenges, sign-up and limits

### B-BASE: 14 counted below-A criteria

- **`foundations.library.record-compatibility`** now **C** (Gemini C, Opus B)
  - A anchor: Each stored record has one strict schema, every older stored version stays parseable or has a migration in the same change, and fixtures of old lines prove it
  - To A (Gemini): Remove observation.ts and matter-event.ts from SKIPPED_FILES in records/stored-lines.test.ts (and drop deleted matter-version.ts), add historical old-line fixtures for every versioned/evolved stored record (MadeBy without engine, Verdict without topics, retired Correction kinds, legacy ReadReply/LedgerEntry/Extracted shapes), and bring stored schemas outside records/ (decisions, instructions, complaints, told-life) under the same compatibility test suite.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/records/stored-lines.test.ts`, `apps/server/src/memory/decisions/agent-question-lines.ts`, `apps/server/src/records/observation.ts`, `apps/server/src/records/matter-event.ts`, `apps/server/src/core/files.ts`, `.claude/rules/memory.md`, `docs/plans/2026-12-10-rebuild-data-changes/00-initial.md`
- **`foundations.library.voice-shared-surface`** now **C** (Gemini C, Opus A) DISPUTED
  - A anchor: The shared files are one declared list, each free of Life-only imports, and the voice server depends on nothing outside it
  - To A (Gemini): Separate the voice-server runtime shared surface from voice dev scripts in scripts/layer-homes.test.ts, decouple core/proc.ts from Life-only core/platform.ts/core/paths.ts (extracting a pure cliEnv helper if needed), remove paths/platform/proc/git from the voice-server shared list, and update docs/architecture.md:253 to name scripts/layer-homes.test.ts.
  - Files (at 27b2fa5d4; follow renames): `scripts/layer-homes.test.ts`, `apps/server/src/core/proc.ts`, `apps/server/src/core/platform.ts`, `apps/server/src/core/paths.ts`, `apps/voice/apps/server/scripts/eval-voices.ts`, `docs/architecture.md`, `scripts/zones-and-cycles.test.ts`, `scripts/check-scope.ts` …
- **`foundations.reuse.one-helper`** now **C** (Gemini C, Opus C)
  - A anchor: Each job has one helper listed in docs/helpers.md and no layer keeps a private copy
  - To A (Gemini): Replace direct Bun.CryptoHasher('sha256') calls in desk-store/ask-files.ts and host/design-catalog-store.ts with sha256Hex from core/hash.ts, replace takeRepairLock in core/files.ts with withSyncLock from core/lock.ts, centralize phone digit extraction, and add core/hash.ts to docs/helpers.md.
  - To A (Opus): Route the hand-rolled JSONL reads through core/files.ts (rowsOf, or a lenient variant if torn-line skipping is the intended meaning, listed in docs/helpers.md) and day arithmetic through core/clock.ts; add a shared-helpers.test.ts rule for JSON.parse of split lines outside core/files.ts.
  - Depends on / note: W1-ENGINE (takeRepairLock / cursor helpers folded into the engine)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk-store/ask-files.ts`, `apps/server/src/host/design-catalog-store.ts`, `apps/server/src/core/files.ts`, `apps/server/src/core/hash.ts`, `apps/server/src/memory/reach.ts`, `apps/server/src/host/init.ts`, `docs/helpers.md`, `apps/server/src/memory/communication-style-read.ts` …
- **`foundations.reuse.truth-status-parsers`** now **C** (Gemini C, Opus B)
  - A anchor: Consumers compose canonical records and named projections without any local reinterpretation
  - To A (Gemini): Share owner-entry and markdown-frontmatter/me.md parsing helpers in a records/ or core-adjacent module reachable by models/, memory/, and host/; give projected agent state a distinct type name from stored AgentStatus; and unify ObservationStatusInputs construction and watcher card projection.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/records/truth.ts`, `apps/server/src/models/prompt-parts.ts`, `apps/server/src/memory/read-truth.ts`, `apps/server/src/host/change-directory-entry.ts`, `apps/server/src/records/registered-agent.ts`, `apps/server/src/host/agents-now.ts`, `apps/server/src/memory/index-writer.ts`, `apps/server/src/host/status/snapshot.ts`
- **`foundations.structure.file-jobs`** now **C** (Gemini C, Opus C)
  - A anchor: Every file has one job its name states, every record has its own file
  - To A (Gemini): Split records/observation.ts into one file per stored record (correction.ts, extracted.ts, supersession.ts, unresolved.ts, inferred-person.ts, contact-person.ts, imported.ts, closeness.ts) and split core/files.ts into focused modules (atomic file I/O, JSONL streaming/cursors, stamp caches, and FDA readability).
  - To A (Opus): Split core/files.ts by job (file stamps and kept readers, appended folds and cursors, atomic and JSON writes); split core/names.ts so each enum lives with the concept it names (source names beside sources, engines beside models' names); move Correction, InferredPerson and Closeness out of records/observation.ts into their own records/ files and list them in docs/SCHEMA.md.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/records/observation.ts`, `apps/server/src/core/files.ts`, `apps/server/src/core/platform.ts`, `apps/server/src/core/paths.ts`, `apps/server/src/core/names.ts`, `docs/SCHEMA.md`
- **`models.agent.eval-gates`** now **C** (Gemini C, Opus C)
  - A anchor: Every stage has named regression cases, a prompt version bump fails the check until its cases are re-run, and the outcome is recorded with the change
  - To A (Gemini): Register memory-matter-filter, memory-matter-observer, and memory-icons in SUITES in scripts/prompt-versions.ts, add regression suites for uncovered model stages, and enforce actual suite execution or verifiable run artifacts on prompt version bumps.
  - To A (Opus): Give each model stage a case script in SUITES (start with pages, situations, matter-observer via matter-eval.ts, desk-gate), and have the re-check record a digest of the suite's output file that the check verifies exists, so a bump cannot land without its cases actually run.
  - Files (at 27b2fa5d4; follow renames): `scripts/prompt-versions.ts`, `scripts/prompt-versions.test.ts`, `prompts/versions.json`, `scripts/check.ts`, `scripts/matter-eval.ts`
- **`models.agent.prompts-versioned`** now **C** (Gemini C, Opus C)
  - A anchor: Every prompt is a versioned file in prompts/, none is built inline in code, a behaviour change always takes a new version, and the prompts doc is generated from the files
  - To A (Gemini): Move the remaining inline agent instructions in mcp.ts, events.ts, and needs.ts into versioned prompts/*.v1.md files, remove the EDITED_IN_PLACE exemption from scripts/prompt-versions.ts, and remove unused memory-matter-observer.v10.md and .v11.md.
  - To A (Opus): When the matters rebuild lands, drop EDITED_IN_PLACE and give each matter prompt its digest; move the pinned instruction strings in memory/needs.ts, events/events.ts and host/http/mcp.ts into prompts/ files read through briefText, lowering INSTRUCTIONS_IN_CODE to zero.
  - Depends on / note: W1-MOVE (the three inline prompts moved byte-identical)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/mcp.ts`, `apps/server/src/events/events.ts`, `apps/server/src/memory/needs.ts`, `scripts/prompts-in-code.test.ts`, `scripts/prompt-versions.ts`, `scripts/prompt-versions.test.ts`, `prompts/versions.json`, `scripts/prompts-doc.ts` …
- **`models.agent.quota-budgets`** now **C** (Gemini C, Opus C)
  - A anchor: Every caller names one of the declared tiers, spend is recorded per call, heavy work checks the reserve before starting, and a backfill is bounded by the amount he set
  - To A (Gemini): Require spendGuard() on every model-calling CLI step in host/processing-steps.ts, add spendGuard() to scripts/matter-eval.ts and scripts/icon-cases.ts, re-check guard(engine) between batches in memory/imports.ts, and include today's live model.run billed spend in monthBudgetOf.
  - To A (Opus): Give the claude provider a quota read (or an equivalent-dollar budget from memory/spends.ts) so hasQuota/spareQuota hold on every engine, and let spendGuard count 'equivalent' spend against the reserve for subscription engines.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/processing-steps.ts`, `apps/server/src/host/spending.ts`, `apps/server/src/memory/imports.ts`, `scripts/matter-eval.ts`, `scripts/icon-cases.ts`, `apps/server/src/models/llm.ts`, `apps/server/src/models/providers/claude.ts`, `apps/server/src/models/quota.ts` …
- **`models.modularity.one-entry`** now **C** (Gemini C, Opus C)
  - A anchor: Every call goes through the one entry and its cache, providers differ only inside their own file, and a new provider is one file plus its registration
  - To A (Gemini): Replace ProviderCheck's Claude/OpenRouter-specific fields with generic requirement-status results returned by each provider's check(), move quota.ts and routers.ts under providers/, and expose billing basis and default runtime capability on Provider so memory/spends.ts, core/runtimes.ts, and host/integrations.ts stop branching on provider names.
  - To A (Opus): Make ProviderCheck provider-neutral (a list of named requirements met/unmet, which IntegrationTerms already lists) so claude.ts alone knows about Claude Code; move the per-engine pricing basis ('equivalent' vs billed, the price row) onto the Provider entry (pricedAs already exists) so spends.ts reads it instead of branching on names; move OPENROUTER_DEEPSEEK's model id into providers/api-engines.ts and have prices.ts key off it; have piRouteOf return the router URL so pi-runtime.ts holds no OpenRouter host; fix docs/architecture.md:236 to say where the cache lives.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/models/model-call.ts`, `apps/server/src/models/llm.ts`, `apps/server/src/models/quota.ts`, `apps/server/src/models/routers.ts`, `apps/server/src/models/providers/claude.ts`, `apps/server/src/models/providers/codex.ts`, `apps/server/src/models/providers/api-engines.ts`, `apps/server/src/host/integrations.ts` …
- **`foundations.gating.foundation-checks`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` runs fallow's zones and scripts/imports.test.ts over all of core/ and records/ (layer order, the voice-shared list, no production import of test-data/), plus old-line fixtures for every stored record, each with a rejection case
  - Gap to A (scorer why, no fix given at B): Layer order, the voice-shared list and test-data isolation are held by passing checks over every foundation file. Not A: no old-line fixtures per stored record (stored-lines tests today's shape only), and the single-layer gate counts a core-internal importer as a second layer, which lets host-only Settings vocabulary (core/mac-step-catalog.ts, core/setting-sections.ts) pass.
  - Files (at 27b2fa5d4; follow renames): `.fallowrc.json`, `scripts/layer-homes.test.ts`, `scripts/surfaces.test.ts`, `scripts/imports.test.ts`, `scripts/zones-and-cycles.test.ts`, `scripts/shared-helpers.test.ts`, `apps/server/src/records/stored-lines.test.ts`
- **`foundations.scale.bounded-caches`** now **B** (Gemini B, Opus B)
  - A anchor: Every cache has a stated bound and eviction, keyed on file stamps, and its resident size is independent of history length
  - Gap to A (scorer why, no fix given at B): Every long-lived core cache has an entry bound with LRU eviction and is keyed on file stamps, so none serves stale rows. Not A: entries are bounded by count, not by size, and a readAppended fold holds a whole history (for example the matter log), so resident size still grows with history length.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/core/cached.ts`, `apps/server/src/core/files.ts`, `apps/server/src/core/sqlite.ts`, `apps/server/src/core/log-line.ts`, `apps/server/src/core/lock.ts`
- **`models.agent.calls-see-no-tools`** now **B** (Gemini B, Opus B)
  - A anchor: One call builder gives every provider an empty tool set and an empty working folder, prompts name the owner only by placeholder, and a test asserts both for every provider
  - Gap to A (scorer why, no fix given at B): Every provider call is tool-free by construction in providers/ (CLI flags plus one empty-folder runner; the API body has no tools), and model-call prompts name the owner by {{owner}} with the owner rule prepended. Not A: the isolation test covers claude and codex only (no assertion that an API-engine body carries no tools), and no check rejects a pronoun for the owner; agent briefs in prompts/ do use he/his (prompts/ask-pages.v1.md:8, …
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/models/providers/claude.ts`, `apps/server/src/models/providers/codex.ts`, `apps/server/src/models/providers/cli-engines.ts`, `apps/server/src/models/routers.ts`, `apps/server/src/models/prompt-parts.ts`, `apps/server/src/models/llm.test.ts`
- **`models.agent.provider-routing`** now **B** (Gemini B, Opus B)
  - A anchor: One table maps each tier to a model per provider, the chosen provider is read in one place, and no caller names a model id
  - Gap to A (scorer why, no fix given at B): One tier→model table per provider, assembled in PROVIDERS, and callers name tiers only. The OpenRouter → allmodels fallback (api-engines.ts:43) is his documented choice of 8 Nov, so it is not a hidden fallback. A fails on the engine being read in several places with a duplicated default.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/models/llm.ts`, `apps/server/src/models/providers/claude.ts`, `apps/server/src/models/providers/codex.ts`, `apps/server/src/models/providers/api-engines.ts`, `apps/server/src/memory/run.ts`, `apps/server/src/host/voice-switches.ts`, `apps/server/src/core/settings.ts`
- **`models.gating.prompt-checks`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` runs scripts/prompts-in-code.test.ts, scripts/prompts-doc.test.ts and the model-replay tests over every prompt and provider, with rejection cases for inline prompts, pronouns for the owner and a stale prompts doc
  - Gap to A (scorer why, no fix given at B): Passing checks cover no-inline-prompts, the generated prompts doc and version digests for every prompt file, plus provider import boundaries and CLI isolation. Not A: no rejection case for a pronoun naming the owner, the isolation test skips the API engines, and the model-replay tests (scripts/model-replay.test.ts) cover the desk's agent replays, not every prompt and provider. Allowlists are pinned counts, not wide enough for F.
  - Files (at 27b2fa5d4; follow renames): `scripts/prompts-in-code.test.ts`, `scripts/prompts-doc.test.ts`, `scripts/prompt-versions.test.ts`, `scripts/provider-imports.test.ts`, `scripts/imports.test.ts`, `scripts/check-scope.ts`, `apps/server/src/models/llm.test.ts`
- `foundations.simplicity.earned-generality` now C (uncounted; keep or improve, never regress). A: Every option, parameter and abstraction has two or more distinct uses, and nothing is configurable that never varies
- `models.simplicity.provider-layer` now B (uncounted; keep or improve, never regress). A: Every abstraction in the call path serves two or more live providers, and no option exists that no caller sets

### B-CAPTURE: 14 counted below-A criteria

- **`capture.gating.read-performance`** now **F** (Gemini F, Opus C) DISPUTED
  - A anchor: `bun run check` runs scripts/whole-reads.test.ts and scripts/query-plans.test.ts over every registered source read path, with rejection fixtures and exception lists that only shrink
  - To A (Gemini): Run source-query-plans.test.ts against the exact production DDL opened by archive-store.ts and archived.ts (removing the synthetic test-only index injection once the real archive index migration lands), add Apple's real date indexes to store-fixtures.ts so BASELINE drops SCAN m and SCAN a to zero (catching any predicate regression), remove the phone.ts epoch exception in whole-reads.test.ts, and add newest/holding/messageAt/zoneSamples/pictures/photos read paths to the query-plan suite.
  - To A (Opus): Make the fixtures open stores with the live openers' DDL only (move the planned indexes into the openers when they ship), so the baseline shows today's scans and shrinks as indexes land; add source readers to scripts/whole-reads.test.ts (no read without a since bound).
  - Depends on / note: W1-GATES (honest-fixtures gate) + the owner's yes on the archive indexes (Wave 0 gate, item A1)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/source-query-plans.test.ts`, `apps/server/src/sources/messaging-query-plans.test.ts`, `apps/server/src/test-data/store-fixtures.ts`, `apps/server/src/sources/archive-store.ts`, `apps/server/src/sources/archived.ts`, `scripts/whole-reads.test.ts`
- **`capture.modularity.source-contract`** now **D** (Gemini D, Opus C)
  - A anchor: Adding a source changes only its descriptor and its declared registration
  - To A (Gemini): Either move skipped-mail reading and mail message-id resolution onto a Descriptor capability (or retire close-junked-matters / skipped-mail lookup if obsolete) so zero callers outside sources/ import sources/mail-lookup.ts, then delete the two CAPS entries in scripts/surfaces.test.ts.
  - To A (Opus): Derive SOURCE_NAMES order and CUT_ORDER from one declared list (e.g. each descriptor carries its cut rank, and a generated or checked names list stays in core); move readSkippedMail behind a Descriptor capability so the two mail-lookup caps drop to 0.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/mail-lookup.ts`, `apps/server/src/sources/contract.ts`, `apps/server/src/sources/mail-sources.ts`, `apps/server/src/host/nightly.ts`, `apps/server/src/memory/matters/close-junked-matters.ts`, `scripts/surfaces.test.ts`, `apps/server/src/memory/sources.ts`, `apps/server/src/core/names.ts`
- **`capture.modularity.archive-adapters`** now **C** (Gemini C, Opus B)
  - A anchor: Archive and adapters evolve independently through typed records
  - To A (Gemini): Replace positional SQLQueryBindings[][] arguments in archive-store.ts with typed record interfaces per archive store, and move archive cursor/latest-state queries (latest note versions, bridged stream cursor, Gmail cursors/known ids, WhatsApp existing message checks) into archive-store.ts methods so adapters never hold raw archive SQL queries.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/archive-store.ts`, `apps/server/src/sources/whatsapp-copy.ts`, `apps/server/src/sources/whatsapp-details.ts`, `apps/server/src/sources/bridged-copy.ts`, `apps/server/src/sources/gmail-copy.ts`, `apps/server/src/sources/notes-copy.ts`, `apps/server/src/sources/phone.ts`, `apps/server/src/sources/screen.ts` …
- **`capture.modularity.capabilities`** now **C** (Gemini C, Opus C)
  - A anchor: New source capabilities compose without editing existing consumer policy
  - To A (Gemini): Express the remaining downstream feature gates as explicit Descriptor capabilities (for example, directory/Google-backed flags, photo-description provider capability, activity-stint capability, and skipped-mail capability) and query enabledSources().filter(...) instead of naming 'mail', 'gmail', 'photos', 'screen', or 'told-life' in host and memory modules.
  - To A (Opus): Express the named cases as capabilities: give the ids a descriptor-owned idParts rule (github's last-slash split) instead of the name branch in idPartsOf; have screen/photos/mail steps find the source by its hook (readySources().find(s => s.photos)) rather than by name.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/contract.ts`, `apps/server/src/host/nightly.ts`, `apps/server/src/memory/contact-people.ts`, `apps/server/src/host/integrations.ts`, `apps/server/src/host/describe-photos.ts`, `apps/server/src/memory/payment-slip.ts`, `apps/server/src/memory/screen-blocks.ts`, `apps/server/src/memory/naming-day.ts` …
- **`capture.pipeline.source-shape-drift`** now **C** (Gemini C, Opus B)
  - A anchor: Each reader checks the outside store's shape when it opens it, a mismatch marks that source unreadable in status while the others continue, and fixtures pin every supported shape
  - To A (Gemini): Make shape a required parameter on withHomeserver and withBridgeDb, propagate StoreShapeError out of contacts.ts so status marks Contacts unreadable, validate each source's full read shape in its status/newest check (including imessage-chats columns), and add Zod schema validation for google-contacts, google-calendar-events, web-search, and apify payloads plus unknown-field diagnostics for Biome SEGB records.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/matrix-homeserver.ts`, `apps/server/src/sources/contacts.ts`, `apps/server/src/sources/whatsapp.ts`, `apps/server/src/sources/imessage.ts`, `apps/server/src/sources/mail.ts`, `apps/server/src/sources/photos.ts`, `apps/server/src/sources/google-contacts.ts`, `apps/server/src/sources/google-calendar-events.ts` …
- **`capture.reuse.normalization`** now **C** (Gemini C, Opus C)
  - A anchor: Adapters compose canonical parsers without branching shared policy per caller
  - To A (Gemini): Replace inline digit stripping in whatsapp.ts and whatsapp-bridge.ts with digitsOf, replace mail-lookup.ts's prefix and header parsing with messageIdOfMail and normalizeMessageId, unify Instagram export's audio/media MIME fallback into fileMimeOf, and delete mail-accounts.ts.
  - To A (Opus): Use digitsOf everywhere a phone becomes digits; move phone display formatting next to handleKey; factor one 'append version when it differs from the latest of its key' SQL helper in archive-store.ts parameterised by key and compared columns.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/contract.ts`, `apps/server/src/sources/whatsapp.ts`, `apps/server/src/sources/whatsapp-bridge.ts`, `apps/server/src/sources/mail-lookup.ts`, `apps/server/src/sources/mail-accounts.ts`, `apps/server/src/sources/instagram-export.ts`, `apps/server/src/sources/imessage.ts`, `apps/server/src/sources/archived.ts` …
- **`capture.reuse.registration`** now **C** (Gemini C, Opus B)
  - A anchor: One descriptor addition supplies every consumer with no parallel edit
  - To A (Gemini): Derive the settings source choices and labels (or generate/validate setting-rows.json's source choices) from the single descriptor inventory, and collapse CUT_ORDER + DESCRIPTORS in memory/sources.ts into one ordered list so adding a source does not duplicate its name and label across multiple files.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/sources.ts`, `apps/server/src/core/names.ts`, `apps/server/src/core/setting-rows.json`, `apps/server/src/core/setting-definitions.ts`, `apps/server/src/records/zone.ts`
- **`capture.scale.bounded-ingest`** now **C** (Gemini C, Opus B)
  - A anchor: Per-source scheduling bounds memory and gives fresh input progress during a backlog
  - To A (Gemini): Cap each synchronous copier pass to one bounded slice (matching bridged-copy.ts's single-slice-per-pass model) with a persisted cursor in whatsapp-copy.ts, whatsapp-details.ts, notes-copy.ts, phone.ts, and screen.ts so host/archive.ts round-robins across sources during a backlog without starvation.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/archive.ts`, `apps/server/src/sources/whatsapp-copy.ts`, `apps/server/src/sources/whatsapp-details.ts`, `apps/server/src/sources/notes-copy.ts`, `apps/server/src/sources/phone.ts`, `apps/server/src/sources/screen.ts`, `apps/server/src/sources/bridged-copy.ts`
- **`capture.scale.incremental-copies`** now **C** (Gemini C, Opus C)
  - A anchor: Unchanged polls do constant work, and recovery resumes without replaying unchanged data
  - To A (Gemini): Persist a source watermark (max ZDATE / Z_PK for phone.ts, max ZMODIFICATIONDATE1 plus periodic lightweight deletion check for notes-copy.ts) and persist store stamps in the archive checkpoint so restarts and incremental edits only inspect rows changed since the watermark.
  - To A (Opus): Give copyPhone a watermark (ZCALLRECORD Z_PK or ZDATE high-water plus a short overlap for late updates) and copyNotes a ZMODIFICATIONDATE1 watermark so a change reads only changed rows.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/phone.ts`, `apps/server/src/sources/notes-copy.ts`, `apps/server/src/sources/whatsapp-copy.ts`
- **`capture.scale.windowed-queries`** now **C** (Gemini C, Opus C)
  - A anchor: Indexed cursor reads bound both examined and returned rows
  - To A (Gemini): Ship the planned archive migration adding (at) indexes on whatsapp/bridged/github messages, phone calls, screen events, and (at)/(seenAt) on notes versions (plus a targeted index for WhatsApp type=59 calls), replace phone.ts's readPhone(new Date(0)) with an indexed key/time lookup, and scope bridged-read-through.ts room membership queries to the requested rooms.
  - To A (Opus): Ship the planned (at) indexes in the live openers (or the final migration) for whatsapp, phone, screen, notes, github and bridged archives, and replace the native-store scans (imessage.read, mail.read, photos.read) with windowed seeks where the native index allows.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/archive-store.ts`, `apps/server/src/sources/archived.ts`, `apps/server/src/sources/whatsapp.ts`, `apps/server/src/sources/phone.ts`, `apps/server/src/sources/bridged-read-through.ts`, `apps/server/src/sources/imessage.ts`, `apps/server/src/sources/mail.ts`, `apps/server/src/sources/photos.ts`
- **`capture.structure.source-files`** now **C** (Gemini C, Opus C)
  - A anchor: Every source file has one job its name states, families share a name prefix
  - To A (Gemini): Split normalization helpers out of sources/contract.ts into a dedicated sources/normalize.ts module, separate archive copiers/parsers from readers in screen.ts, phone.ts, apple-health.ts, and assistants.ts (matching the notes.ts / notes-copy.ts pattern), move readGmailAccounts out of the gmail.ts send module, and remove the unused mail-accounts.ts wrapper.
  - To A (Opus): Split contract.ts into the Descriptor types (contract.ts) and named helper files (e.g. handles.ts for phone/mail normalization, send-rules.ts for windowProblemOf/mentionsAt/laterPartFailed); move archived.ts's DDL (matrixArchive, BRIDGED_CHAT_TABLES, messageDetailsOf, openArchive, insertAll, insertDetails) into archive-store.ts and the phone display formatting next to contacts; split whatsapp-bridge.ts pictures from its send lookups.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/contract.ts`, `apps/server/src/sources/screen.ts`, `apps/server/src/sources/phone.ts`, `apps/server/src/sources/apple-health.ts`, `apps/server/src/sources/assistants.ts`, `apps/server/src/sources/gmail.ts`, `apps/server/src/sources/mail-accounts.ts`, `apps/server/src/sources/archived.ts` …
- **`capture.gating.contract-surface`** now **B** (Gemini A, Opus B)
  - A anchor: `bun run check` runs scripts/source-names.test.ts and the import-surface checks over the full registry, each with a rejecting fixture
  - Gap to A (scorer why, no fix given at B): Read source-names.test.ts, surfaces.test.ts, memory/sources.test.ts, check-scope.ts. Name branches and source import boundaries are gated with rejecting fixtures and exact caps that must shrink; registration completeness is tested. Not A: registration completeness has no rejecting fixture (no test proves an unregistered or doubly listed source fails).
  - Files (at 27b2fa5d4; follow renames): `scripts/source-names.test.ts`, `scripts/surfaces.test.ts`, `apps/server/src/memory/sources.test.ts`
- **`capture.modularity.public-surface`** now **B** (Gemini –, Opus –)
  - A anchor: No imports of source internals from outside sources/
  - Gap to A (scorer why, no fix given at B): 
  - Depends on / note: B-CAPTURE changes the two callers' import lines (host nightly, matters close-junked-matters) as declared hunks; measured A = 0 surface CAPS
- **`capture.pipeline.safe-recopy`** now **B** (Gemini A, Opus B)
  - A anchor: A re-run, a crash mid-copy or a changed source never removes or rewrites an archived row, and a test per source re-runs and interrupts its copy
  - Gap to A (scorer why, no fix given at B): Read archive-store.ts, notes-copy.ts, phone.ts, screen.ts, whatsapp-copy.ts/gmail-copy.ts checkpoints, archived.ts insertAll. No copy deletes or updates an archived row; re-runs dedupe against existing versions; cursors move in the same transaction or after commit. Not A: phone.ts and notes-copy.ts have no re-run/interrupt test (no phone.test.ts; tests exist for whatsapp-copy, gmail-archive, archive-store).
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/sources/phone.ts`, `apps/server/src/sources/notes-copy.ts`
- `capture.simplicity.earned-contracts` now C (uncounted; keep or improve, never regress). A: Every contract has two or more backends or a written reason, and no descriptor field exists that no consumer reads

### B-MEMORY: 19 counted below-A criteria

- **`addons.scale.changed-periods`** now **D** (Gemini D, Opus D)
  - A anchor: An unchanged run does constant work, and one change updates only the dependent add-on projections
  - To A (Gemini): Make readHistoryWork short-circuit on unchanged durable cursors (sourcesChanged, repliesChanged, correctionsChanged, peopleStamp, closedMonth, from, pendingMonths) before reading full history or summaries, map dirtyChats/changed inputs to only affected (person, month) pairs, restrict monthCallsOf to dirtyMonths only, and only run tellStory for people whose closed-year months or story eligibility changed. In personas(), check time-eligibility before invoking withPeople() and track per-person change watermarks so unchanged eligible people skip full-history group/direct scans.
  - To A (Opus): Use the cursors already scanned: when sourcesChanged, correctionsChanged, repliesChanged are all false and peopleStamp/closedMonth are unchanged, return the stored pendingMonths without digesting; otherwise digest only people whose chats are in dirtyChats (plus summary/correction changes), reusing monthIndex for everyone else.
  - Depends on / note: W1-ENGINE
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/personal/histories.ts`, `apps/server/src/personal/addon-cursors.ts`, `apps/server/src/personal/personas.ts`, `apps/server/src/host/processing-steps.ts`
- **`memory.modularity.pipeline-layers`** now **D** (Gemini D, Opus C)
  - A anchor: Each stage exposes only the records and operations its next consumers need
  - To A (Gemini): Move shared ID schemas and pure ref predicates (AgentQuestionId, isAskPage, matter merge map interface) into records/ or low-level memory primitives, invert extract.ts's step-ending callback and communication-style/words sent-drafts dependency so high-level sub-domains (decisions/, matters/) depend strictly on lower pipeline stages, and add ordered memory sub-zones to .fallowrc.json.
  - To A (Opus): Move shared closeness levels (levelsWith, personallyClose, contextPeopleBy) into a people-level module below episodes/extract; have search read situations through a read-only situation reader; encode stage order in the zones check once stage folders exist.
  - Depends on / note: W1-MOVE (stage folders + zones with dated allowances)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/refs.ts`, `apps/server/src/memory/extract.ts`, `apps/server/src/memory/instructions.ts`, `apps/server/src/memory/words.ts`, `apps/server/src/memory/communication-style-read.ts`, `apps/server/src/memory/communication-styles.ts`, `apps/server/src/memory/voice-naming.ts`, `apps/server/src/memory/situation-parts.ts` …
- **`memory.modularity.pure-domain`** now **D** (Gemini D, Opus C)
  - A anchor: Rules compose independently of storage, and callers supply all context explicitly
  - To A (Gemini): Separate pure time-zone arithmetic (accepting an explicit ZoneLine[] or tz parameter) from zone-file I/O, require explicit zone/closeness/inferred/ledger inputs in shared domain utilities (dayUnitId, meetingTimeOf, organizationTestOf, stageOf, tasksOf), and keep disk reading in dedicated reader entry points.
  - To A (Opus): Make zone-dependent rules take a zone list (or zoneAt function) as a parameter, with one reader (readZones) at the step's edge; keep a thin convenience wrapper only at entry points.
  - Depends on / note: W1-MOVE (memory/time/ home)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/zones.ts`, `apps/server/src/memory/unit-ids.ts`, `apps/server/src/memory/arrival-appointments.ts`, `apps/server/src/memory/memory-files.ts`, `apps/server/src/memory/ref-kinds.ts`, `apps/server/src/memory/complaint-record.ts`, `apps/server/src/memory/who.ts`, `apps/server/src/memory/people-stamp.ts`
- **`addons.modularity.addon-ownership`** now **C** (Gemini C, Opus C)
  - A anchor: A disabled add-on has no memory dependency, and a new add-on kind composes the same contract
  - To A (Gemini): Move add-on-specific part grammar, deletion keys, and situation-cite/section hooks behind optional contracts registered from personal/personal-add-ons.ts (including an add-on kept-out state list for export.ts and a single extraLiveOf helper reused by person-parts.ts), and dispatch step add-ons from one add-on step descriptor list rather than bespoke branches in processing-steps.ts and nightly.ts.
  - To A (Opus): Make personal-add-ons.ts the one supplier: export one `addOnInputsNow()` (parts, situation readings incl. extraLiveOf, description suffix) that host consumers take whole; have readPerson use situationReadingsNow().extraLiveOf instead of its own closure; move each part builder next to its add-on entry so the inventory owns parts, not just their names.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/personal/personal-add-ons.ts`, `apps/server/src/personal/person-parts.ts`, `apps/server/src/memory/read-part.ts`, `apps/server/src/memory/deletions.ts`, `apps/server/src/memory/situations.ts`, `apps/server/src/memory/page-format.ts`, `apps/server/src/memory/model-context.ts`, `apps/server/src/memory/index-writer.ts` …
- **`memory.gating.append-deletion`** now **C** (Gemini C, Opus C)
  - A anchor: `bun run check` covers the full writer inventory (one named writer per file, the one lock, the one deletion door) and rejects a bypass fixture for each
  - To A (Gemini): Add a static gate test covering the full memory writer inventory (one allowed file per owned JSONL/store constant, catching direct appendJsonl/Bun.write bypasses including pages.ts:584), pin deleteFromMemory doors, and verify lock acquisition across non-append memory writers with synthetic bypass rejection tests.
  - To A (Opus): Add one gate test that finds every appendJsonl/writeWhole/Bun.write on a memory/ path, maps it to the writer list in .claude/rules/memory.md, and fails on an unlisted writer or one outside locked (except the listed single-line appends), with a bypass fixture.
  - Files (at 27b2fa5d4; follow renames): `scripts/imports.test.ts`, `apps/server/src/memory/pages.ts`, `apps/server/src/memory/memory-files.ts`
- **`memory.gating.pipeline-performance`** now **C** (Gemini C, Opus C)
  - A anchor: `bun run check` runs scripts/whole-reads.test.ts, scripts/zones-and-cycles.test.ts and read-budget tests over the whole path inventory, rejecting synthetic regressions, with exception lists that only shrink
  - To A (Gemini): Run scripts/query-plans.test.ts against real memory-reads.ts, index-writer.ts, and search.ts calls (like voice does), add a read-budget/no-full-rebuild test for incremental reindex(), extend scripts/whole-reads.test.ts to cover unbounded readReplies() and includeAllKeepAt, and add ordered memory zones in .fallowrc.json.
  - To A (Opus): Add a reindex work test (a correction touching one observation reprojects only it) and make the whole-read baseline shrink-only (fail when a count rises, like scripts/retiring.test.ts).
  - Depends on / note: W1-ENGINE
  - Files (at 27b2fa5d4; follow renames): `scripts/query-plans.test.ts`, `scripts/whole-reads.test.ts`, `apps/server/src/memory/index-writer.test.ts`, `.fallowrc.json`
- **`memory.modularity.read-write-sends`** now **C** (Gemini C, Opus B)
  - A anchor: A consumer can depend on a read-only interface without gaining write or send access
  - To A (Gemini): Move write/append/commit exports (recordCorrection, appendVerdicts, commitMemory, noteZones, recordInstruction, pickIcons, dropStyleWants, styleOrWant) out of shared read modules into dedicated writer modules so read-only consumers import read-only interfaces.
  - Depends on / note: W1-MOVE (memory-files.ts split)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/memory-files.ts`, `apps/server/src/memory/zones.ts`, `apps/server/src/memory/instructions.ts`, `apps/server/src/memory/icon-picks.ts`, `apps/server/src/memory/communication-style-read.ts`, `apps/server/src/memory/told-life.ts`, `apps/server/src/memory/draft-send.ts`, `apps/server/src/memory/memory-reads.ts` …
- **`memory.modularity.record-ownership`** now **C** (Gemini C, Opus C)
  - A anchor: Record ownership stays consistent across correction, deletion and derived projections
  - To A (Gemini): Route pages.ts:584 through a batch writer beside recordCorrection in the corrections module (e.g., recordCorrections), document it in .claude/rules/memory.md, and ban direct appendJsonl(CORRECTIONS, ...) outside that owner in scripts/imports.test.ts.
  - To A (Opus): Route pages.ts's hand-edit corrections through one corrections writer (e.g. recordCorrections(list) beside recordCorrection) and pin all appends to CORRECTIONS in scripts/imports.test.ts.
  - Depends on / note: W1-MOVE (memory/ledger/ home)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/pages.ts`, `apps/server/src/memory/memory-files.ts`, `scripts/imports.test.ts`
- **`memory.pipeline.cached-reruns`** now **C** (Gemini C, Opus C)
  - A anchor: Every model stage is keyed on its input and prompt version, an unchanged re-run makes zero calls and zero writes, a partial failure resumes at the failed unit, and tests prove each
  - To A (Gemini): Flush each completed extract lane's observations, supersessions, and extracted marker per call (with tests for mid-run resume), write each page as its batch finishes and check PAGES_PROMPT in buildOne, and short-circuit makeCommunicationStyle when readStyleOf(want.ref)?.inputs matches.
  - To A (Opus): Append each lane's observations and its extracted lines together as the lane finishes (one append per lane), so a killed run resumes at the unfinished units; add a test that kills after one lane and re-runs with zero calls for it.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/extract.ts`, `apps/server/src/memory/pages.ts`, `apps/server/src/memory/communication-styles.ts`, `apps/server/src/memory/extract.test.ts`
- **`memory.pipeline.derived-rebuildable`** now **C** (Gemini C, Opus B)
  - A anchor: Every derived folder is listed, a documented command rebuilds each from memory alone, and a test rebuilds and compares
  - To A (Gemini): Provide CLI rebuild commands for mentions, vectors, and chat-search (or one unified rebuild-derived command), add rebuild-and-compare tests for deterministic derived stores (exchange-counts, mentions, passages), and record owner page edits immediately or stop relying on held appointments.json state.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/pages.ts`, `apps/server/src/memory/appointments.ts`, `apps/server/src/memory/mentions.ts`, `apps/server/src/memory/vectors.ts`, `apps/server/src/memory/chat-search-index.ts`, `apps/server/src/host/processing-steps.ts`, `apps/server/src/memory/index-writer.ts`, `apps/server/src/memory/memory-store.ts` …
- **`memory.reuse.canonical-folds`** now **C** (Gemini C, Opus C)
  - A anchor: New read models compose the folds without copying status or deletion rules
  - To A (Gemini): Replace excludedEpisodeIdsOf in memory-reads.ts with hiding()/deletionsOf() (including not-important and unit-deletion awareness), extract one shared ObservationStatusInputs fold builder over an explicit row source (removing the depth-8 divergence), and reuse latestInUseOf in changes.ts.
  - To A (Opus): Replace excludedEpisodeIdsOf and the inline kind==='wrong' filters with one exported fold (e.g. hiddenIdsOf(corrections)) used by memory-reads, extract and episodes.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/memory-reads.ts`, `apps/server/src/memory/memory-files.ts`, `apps/server/src/memory/index-writer.ts`, `apps/server/src/memory/changes.ts`, `apps/server/src/memory/extract.ts`, `apps/server/src/memory/episodes.ts`
- **`memory.reuse.identity-recipes`** now **C** (Gemini C, Opus C)
  - A anchor: Legacy recipes are absent from live paths and identity is stable across stage composition
  - To A (Gemini): Complete the #2872 retirement by migrating or expiring persisted legacy arrival receipts and removing legacyWallStart, legacyInstant, matchesLegacyUnzoned, legacyArrivalIdOf, and remapLegacyArrival.
  - To A (Opus): Delete the legacy arrival recipe (legacyWallStart, legacyArrivalIdOf, remapLegacyArrival) and record the stored-id change for the end-of-rebuild migration.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/arrival-appointments.ts`, `apps/server/src/memory/zones.ts`, `scripts/retiring.json`
- **`memory.scale.incremental-index`** now **C** (Gemini C, Opus C)
  - A anchor: Unrelated history adds no read or write work to an ordinary update
  - To A (Gemini): Scope readStatusInputsFromDb to the dirty unit/observation/supersession closure (reusing memory-reads.ts's bounded hydration), handle single-record corrections/deletions and summary appends incrementally instead of full peopleStamp/summaries rebuilds, and only trigger applyFull on true directory/fold changes.
  - To A (Opus): Split the people stamp from corrections: compute the observations and units a new correction names (by cursor on corrections.jsonl) and refresh only those; re-project people-dependent rows only for the people whose entries changed.
  - Depends on / note: W1-ENGINE (core projection engine)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/index-writer.ts`, `apps/server/src/memory/people-stamp.ts`, `apps/server/src/memory/memory-store.ts`
- **`memory.scale.night-work`** now **C** (Gemini C, Opus C)
  - A anchor: Every night step reads through a stored cursor, an unchanged night does constant work, and each step states what it reads per night at ten years of data
  - To A (Gemini): Maintain incremental per-year/per-month cursors for exchange-counts.ts and mentions.ts so nightly runs read only new messages since the last cursor (removing readWithPeople(new Date(0))), bound pages.ts and nightly whatIsNew to observations changed since the last run via memory-reads.ts, and document 10-year nightly read complexity per step.
  - To A (Opus): Keep per-person day counts incrementally (a cursor over new events since the last night, folded into a stored count table) instead of reading every year each night.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/exchange-counts.ts`, `apps/server/src/memory/mentions.ts`, `apps/server/src/memory/closeness.ts`, `apps/server/src/memory/pages.ts`, `apps/server/src/memory/recorded-days.ts`, `apps/server/src/host/nightly.ts`, `apps/server/src/host/processing-steps.ts`
- **`memory.structure.glossary-names`** now **C** (Gemini C, Opus C)
  - A anchor: Every exported name follows the rules, each helper name has one meaning in the folder, and every concept uses its glossary word
  - To A (Gemini): Rename the ratcheted async *Of functions and sync I/O *Of functions (askOf, askPlaceOf, stageOf, communicationStylesOf, readStyleOf, readSituationsOf) to readX names (or make them accept explicit inputs), shrink scripts/names.test.ts CAPS to zero, and extend the gate to catch sync I/O in *Of exports.
  - To A (Opus): Rename the capped async xOf names to readX and the sync disk-reading ones (peopleStampOf -> readPeopleStamp, askOf -> readAsk, askPlaceOf -> readAskPlace); extend scripts/names.test.ts to flag sync xOf that call fs/sqlite readers.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/closeness.ts`, `apps/server/src/memory/communication-style-read.ts`, `apps/server/src/memory/complaint-record.ts`, `apps/server/src/memory/deletion-targets.ts`, `apps/server/src/memory/find-refs.ts`, `apps/server/src/memory/memory-files.ts`, `apps/server/src/memory/open-by-id.ts`, `apps/server/src/memory/payments-read.ts` …
- **`addons.gating.addon-wiring`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` (scripts/plugin-release.test.ts and the add-on tests) inventories every add-on key, fails on one missing from the single step list, and runs each entry point with the add-on off
  - Gap to A (scorer why, no fix given at B): A passing check ties every add-on key to the one inventory and the one step list, and the main entry points are run with add-ons off. Not A: the off test hard-codes personas and histories rather than iterating PERSONAL_ADD_ONS, so a new add-on gets no off-run automatically, and the night entry point (runNight/prepareYearWork) is never run with add-ons off; it relies on each step's own gate being tested.
  - Files (at 27b2fa5d4; follow renames): `scripts/plugin-release.test.ts`, `apps/server/src/host/add-ons-off.test.ts`
- **`addons.pipeline.off-means-off`** now **B** (Gemini B, Opus B)
  - A anchor: Off means no call, no stored output and nothing shown from any entry point, turning on catches up from the stored cursor, and turning off again leaves the core unaffected, each tested
  - Gap to A (scorer why, no fix given at B): Off stops every entry point (night steps, CLI, direct step calls, person read, situations, search), turning on resumes from stored inputs and monthIndex, and stored output is kept and hidden. Not A: the documented dry-run estimate reads all sources and writes the add-on cursor file while the add-on is off (a stored output from an off add-on), and the turn-off-again path for the night itself is not covered by a test.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/personal/histories.ts`, `apps/server/src/personal/personas.ts`, `apps/server/src/personal/person-parts.ts`, `apps/server/src/host/add-ons-off.test.ts`
- **`memory.scale.whole-reads`** now **B** (Gemini –, Opus –)
  - A anchor: No whole-history read calls
  - Gap to A (scorer why, no fix given at B): 
  - Depends on / note: measured A = 0 memory entries in scripts/whole-reads.test.ts BASELINE (today readEpisodes, readObservations)
- **`repo.structure.size-cap`** now **B** (Gemini –, Opus –)
  - A anchor: No files over the 800-line cap
  - Gap to A (scorer why, no fix given at B): 
  - Depends on / note: measured A = 0 keys in CAPS + TOTAL_LINE_CAPS (today only apps/server/src/memory/units.test.ts at 1043)
- `addons.simplicity.earned-seam` now C (uncounted; keep or improve, never regress). A: The contract has exactly the hooks the existing add-ons use, each with two or more users or a written reason
- `memory.simplicity.earned-machinery` now C (uncounted; keep or improve, never regress). A: Every cache is measured, every abstraction has two or more uses, and no compatibility path outlives its dated retirement

### B-CARDS: 20 counted below-A criteria

- **`decisions.scale.poll-projections`** now **D** (Gemini D, Opus D)
  - A anchor: Repeated unchanged reads do constant work, and a mutation updates only the affected projections
  - To A (Gemini): Reuse the last valid base/inbox projection across the lock period (refreshing only fast card/decision slices from decisions.jsonl/index.sqlite instead of forcing buildBaseProjection every 5s while locked), and fix decision-store.ts nextSettledOf so settled cards leave the is_settled_raw = 0 index.
  - To A (Opus): Keep the base projection across lock periods keyed on its inputs' stamps (as outside the lock) instead of force-rebuilding every 5 s, and make readMatterRecords incremental over the observation and episode appends (or read through index.sqlite) so a mutation updates only the matters it touches.
  - Depends on / note: W1-ENGINE
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/decisions/decisions.ts`, `apps/server/src/memory/decisions/decision-poll-slices.ts`, `apps/server/src/memory/decisions/decision-store.ts`, `apps/server/src/memory/matters/matters.ts`
- **`connector.agent.tool-definitions`** now **C** (Gemini C, Opus B)
  - A anchor: A new surface adapts the definitions with no cast and no copy of validation or run logic
  - To A (Gemini): Unify request_decision's shared withdraw/keep/preview/owner-card policy flow into one function parameterized by minimal persistence hooks (connector vs desk assignment), and eliminate surface-only schema rewrites and type casts in shared-write.ts and door-mcp.ts.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/tools/request-decision.ts`, `apps/server/src/host/http/tools/decision-tools.ts`, `apps/server/src/host/http/tools/shared-write.ts`, `apps/server/src/desk/door/door-caller.ts`, `apps/server/src/desk/door/door-mcp.ts`, `apps/server/src/host/http/tools/shared-writes.ts`, `apps/server/src/desk/door/door-tool.ts`, `apps/server/src/host/http/mcp-tool.ts`
- **`connector.gating.registry-release`** now **C** (Gemini C, Opus C)
  - A anchor: `bun run check` runs scripts/tool-names.test.ts and scripts/plugin-release.test.ts over the registry, prose (skills, prompts, glossary) and shipped plugin files, rejecting a name or version drift
  - To A (Gemini): Include apps/claude-plugin/door-wire.ts and non-version manifest fields of .claude-plugin/plugin.json (or hash every shipped file under apps/claude-plugin/ excluding only version/tests) in scripts/plugin-release.test.ts and update the release digest.
  - To A (Opus): Make plugin-release.test.ts digest every shipped plugin file (all of apps/claude-plugin except .claude-plugin/plugin.json's version), door-wire.ts included; have tool-names.test.ts parse the phone's MCPLifeAPI tool names (and the plugin hooks' callDoor names) and fail on any not registered; derive the door file list from the doorTool() definitions instead of hand-listing it.
  - Files (at 27b2fa5d4; follow renames): `scripts/plugin-release.test.ts`, `scripts/tool-names.test.ts`, `apps/server/src/host/http/tools/connector-tools.test.ts`
- **`connector.modularity.door-wire`** now **C** (Gemini C, Opus C)
  - A anchor: Plugin and runtimes consume the contract without importing each other's implementation
  - To A (Gemini): Move the shared door RPC/guard/spending payload types and URL helpers into door-wire.ts (or a dedicated pure door-client module alongside it), have connector-reads.ts and spending-in-turn.ts derive URLs via doorUrlsOf, stop pi-extension.ts from importing apps/claude-plugin/hooks/, and guard read_packet in hooks/life.ts on whether the registered door tools include it.
  - To A (Opus): Put the guard and spending payload schemas in door-wire.ts and parse them on both sides; derive every door URL from doorUrlsOf (store the agent id with the door, not just the mcp url) and drop the .replace calls; move callDoor/rpc into door-wire.ts (or a shared door-client file beside it) so pi-extension.ts stops importing claude-plugin/hooks/.
  - Files (at 27b2fa5d4; follow renames): `apps/claude-plugin/door-wire.ts`, `apps/claude-plugin/hooks/door.ts`, `apps/claude-plugin/hooks/life.ts`, `apps/server/src/desk/door/desk-door.ts`, `apps/server/src/desk/runtimes/connector-reads.ts`, `apps/server/src/desk/runtimes/spending-in-turn.ts`, `apps/server/src/desk/runtimes/pi/pi-extension.ts`, `scripts/imports.test.ts`
- **`connector.modularity.surface-wording`** now **C** (Gemini C, Opus B)
  - A anchor: Shared operations stay surface-agnostic as new clients or roles are added
  - To A (Gemini): Expose a boolean capability on Caller/WriteCaller (such as isHisRead, askVia, canWriteQuietLine, requiresSaid) so tool runs and openMatter never inspect server.mode or agent.role, and move surface-specific clauses out of shared says strings into surface adapters.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/tool-call.ts`, `apps/server/src/host/http/mcp-tool.ts`, `apps/server/src/host/http/tools/shared-write.ts`, `apps/server/src/host/http/tools/decision-tools.ts`, `apps/server/src/host/http/tools/matter-tools.ts`, `apps/server/src/host/http/tools/agent-tools.ts`, `apps/server/src/host/http/tools/his-word-tools.ts`, `apps/server/src/host/http/tools/mac-and-app-tools.ts` …
- **`connector.scale.connector-budgets`** now **C** (Gemini C, Opus C)
  - A anchor: Budgets compose across tool adapters with no hidden materialisation or retained history
  - To A (Gemini): Push limit/cursor paging into read_open_todo_items, read_people_and_organizations, read_instructions, read_matters (open/running), and read_registered_agents with a bounded default limit, cap read_payments' date span, and apply output budgeting to string responses as well as JSON objects on budgeted reads.
  - To A (Opus): Push limits and cursors into the reads that take open ranges (read_payments, read_places_visited, read_people_and_organizations' list) so `paged` passes limit/cursor to the read instead of slicing after it; give his own apps a (larger) declared budget too, so no tool answer is unbounded.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/mcp-tool.ts`, `apps/server/src/host/http/tools/todo-list-tools.ts`, `apps/server/src/host/http/tools/memory-read-tools.ts`, `apps/server/src/host/http/tools/instruction-tools.ts`, `apps/server/src/host/http/tools/matter-tools.ts`, `apps/server/src/host/http/tools/agent-tools.ts`, `apps/server/src/host/http/tools/money-tools.ts`
- **`connector.server.input-validation`** now **C** (Gemini C, Opus C)
  - A anchor: Every tool parses its input by its declared schema before any work, unknown fields are refused, and each refusal is a typed answer the caller can act on
  - To A (Gemini): Replace z.record(z.string(), z.unknown()) in correct_memory and read_new_events with strict schemas at the tool boundary, replace raw Error throws and { error } returns across open-matter.ts, door-mcp.ts, door-caller.ts, appointment-tools.ts, matter-tools.ts, messaging-tools.ts, decision-tools.ts, and request-decision.ts with typed Refused (notDone/notAsked) instances, and remove the UNTYPED_REFUSALS allowlist in scripts/door-policy.test.ts.
  - To A (Opus): Express the one-of and alone rules as schema refinements (z.union / .refine) so they fail as invalid_arguments; turn every remaining `throw new Error(...)` refusal in host/http/tools and desk/door into notDone/notAsked/Refused; widen door-policy.test.ts to flag any `throw new Error` in those folders.
  - Depends on / note: W1-ENGINE (typed Refused sweep)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/tools/his-word-tools.ts`, `apps/server/src/host/http/tools/event-tools.ts`, `apps/server/src/desk/door/open-matter.ts`, `apps/server/src/desk/door/door-mcp.ts`, `apps/server/src/desk/door/door-caller.ts`, `apps/server/src/host/http/tools/appointment-tools.ts`, `apps/server/src/host/http/tools/matter-tools.ts`, `apps/server/src/host/http/tools/messaging-tools.ts` …
- **`connector.structure.tool-files`** now **C** (Gemini C, Opus C)
  - A anchor: Every tool file holds one domain's tools, shared contract files hold only shared shapes
  - To A (Gemini): Move askCard out of shared-write.ts and door-caller.ts into a dedicated decision-asking adapter, move single-tool TurnRules presets into their owning tool files with a generic predicate, and trim WriteCaller to capabilities used by two or more shared writes.
  - To A (Opus): Split mac-and-app-tools.ts into its two domains and his-word-tools.ts by domain (memory corrections/deletions vs directory); move tool-specific WriteCaller fields (askCard, canContinueOnMac, needsTapConfirm, byOf, askedVia) out of the shared contract into per-tool capability objects built by each surface's adapter, so shared-write.ts holds only what several tools read.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/tools/shared-write.ts`, `apps/server/src/host/http/tools/request-decision.ts`, `apps/server/src/host/http/tools/decision-tools.ts`, `apps/server/src/desk/door/door-caller.ts`, `apps/server/src/desk/door/turn-refusal.ts`, `apps/server/src/desk/door/work-tools.ts`, `apps/server/src/host/http/tools/mac-and-app-tools.ts`, `apps/server/src/host/http/tools/his-word-tools.ts` …
- **`decisions.gating.send-path-pins`** now **C** (Gemini C, Opus B)
  - A anchor: `bun run check` pins the send path's importers in scripts/imports.test.ts, runs scripts/decision-preview-parity.test.ts and scripts/answer-taps.test.ts, and rejects a fixture that sends outside the door or drifts shown text from sent text
  - To A (Gemini): Add rejecting fixtures and sendOnAnswer/sendBubbles/path.send( pins to scripts/imports.test.ts; add an end-to-end shown-versus-sent parity test (with a drift-rejecting fixture) verifying that the draft rendered by decisionShownOf/inbox equals the Outgoing payload sent by sendDraft; add scripts/decision-preview-parity.test.ts and scripts/answer-taps.test.ts to STATIC_TESTS in scripts/check-scope.ts.
  - Depends on / note: W1-ENGINE (typed Refused on send paths)
  - Files (at 27b2fa5d4; follow renames): `scripts/imports.test.ts`, `scripts/decision-preview-parity.test.ts`, `scripts/check-scope.ts`, `scripts/answer-taps.test.ts`, `scripts/check.ts`, `apps/server/src/memory/draft-send.test.ts`, `apps/server/src/host/answer-stale-revision.test.ts`
- **`decisions.reuse.card-state`** now **C** (Gemini C, Opus C)
  - A anchor: One fold defines card state, every reader (phone, connector, desk, gate) and writer uses it, and a new state is one change there
  - To A (Gemini): Fix nextSettledOf in decision-store.ts to read SendFailed.error and settle send_back and non-act answers using canonical actOf/stateOf logic; pass mergedMattersFor and canonical chat keys into decision-store.ts closure expansion (or share one canonical settlement predicate); route decision-after-answer.ts and main-session-prompt.ts through agentQuestionsNow/readAgentQuestionById.
  - To A (Opus): Derive the index's is_settled from the fold itself (store the JS isSettledRead result when a card's line is folded) or at least read SendFailed's `error`; replace quick-suggestions' local predicate with isSendingOf.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/decisions/decision-store.ts`, `apps/server/src/memory/decisions/agent-questions.ts`, `apps/server/src/memory/decisions/decision-after-answer.ts`, `apps/server/src/desk/main-session/main-session-prompt.ts`, `apps/server/src/memory/decisions/agent-question-state.ts`, `apps/server/src/host/quick-suggestions.ts`
- **`decisions.structure.card-files`** now **C** (Gemini C, Opus C)
  - A anchor: Every file is one named step, the send path's files are identifiable by name
  - To A (Gemini): Split agent-questions.ts into read/settlement vs request/withdraw/keep modules; move doneSeenShownOf/maybeLineOf/notSentOf out of line-schema and mutation files into card rendering; extract AnswerDecisionFields and cardVersionOf out of life-decisions.ts into a dedicated card-version/answer-schema file; extract withDraftConfirms out of draft-ask.ts and move draft-*.ts, hand-edit.ts, and answered-himself.ts under memory/decisions/.
  - To A (Opus): Split agent-questions.ts into the read and settlement (agent-questions.ts) and the writes (requestDecision and appendWithdrawals in decision-ask.ts); move ASK_DETAIL_PAGES, DECISION_RULES and askPageOf into their own decision-pages.ts; move openAgentQuestionOf next to readOpenDecision in agent-questions.ts.
  - Depends on / note: W1-MOVE (draft-*.ts into memory/decisions/)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/decisions/agent-questions.ts`, `apps/server/src/memory/decisions/agent-question-lines.ts`, `apps/server/src/memory/decisions/life-decisions.ts`, `apps/server/src/memory/decisions/decision-after-answer.ts`, `apps/server/src/memory/decisions/decisions.ts`, `apps/server/src/memory/draft-ask.ts`, `apps/server/src/memory/decisions/decision-request.ts`, `apps/server/src/memory/hand-edit.ts` …
- **`connector.gating.boundary-checks`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` enumerates every route and tool, fails on a writing tool outside the documented list, a route reachable with no token and a door-contract drift (scripts/door-hardening.test.ts and the connector tests), each with a rejecting fixture
  - Gap to A (scorer why, no fix given at B): Passing checks cover the write list, token admission on every route (by inventory) and the door contract (by examples), so B. A fails: the write list isn't tied to the documented list and has no rejecting fixture, and the door contract is checked by examples, not by a contract test over door-wire.ts.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk/door/route-admission.test.ts`, `apps/server/src/host/http/tools/connector-tools.test.ts`, `apps/server/src/desk/life-plugin.test.ts`, `scripts/door-policy.test.ts`
- **`connector.reuse.capability-policy`** now **B** (Gemini B, Opus B)
  - A anchor: Role policies compose structured capabilities, with no control flow on tool names or prose names
  - Gap to A (scorer why, no fix given at B): Inside the connector and the door, admission comes from definitions and caller capabilities, gated against name comparisons. A fails: the send guard still admits by a tool-name list (a checked mirror) and shared runs branch on role strings rather than composed capabilities.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/mcp-tool.ts`, `apps/server/src/host/http/tools/shared-write.ts`, `apps/server/src/desk/door/turn-refusal.ts`, `apps/server/src/desk/door/door-mcp.ts`, `apps/server/src/desk/runtimes/send-guard.ts`, `scripts/door-policy.test.ts`
- **`connector.reuse.registration-path`** now **B** (Gemini B, Opus B)
  - A anchor: Adding an extension changes its definition and its one declared registration, with no parallel schema
  - Gap to A (scorer why, no fix given at B): Each kind (tool, Events request, hook) has one registrar every surface uses. A fails: adding a write also means editing the CONNECTOR_WRITES name mirror (kept so the send guard can be bundled alone), and adding any tool means editing the signature and order snapshots too.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/mcp-tool.ts`, `apps/server/src/host/http/mcp.ts`, `apps/server/src/desk/door/door-mcp.ts`, `apps/server/src/host/http/tools/shared-write.ts`, `apps/server/src/core/write-allowlists.ts`, `apps/claude-plugin/hooks/hooks.json`
- **`connector.scale.server-lifetime`** now **B** (Gemini B, Opus B)
  - A anchor: Idle instances and subscribers are retired, and active state is never rebuilt per request
  - Gap to A (scorer why, no fix given at B): Instance lifetimes are explicit (one request) and every subscriber queue is capped and retired on abort or token end, so B holds. A fails: active server state is rebuilt on every request rather than reused.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/mcp.ts`, `apps/server/src/host/http/mcp-tool.ts`, `apps/server/src/desk/door/desk-door.ts`, `apps/server/src/host/event-stream.ts`, `apps/server/src/host/event-poll.ts`
- **`connector.server.auth-at-boundary`** now **B** (Gemini A, Opus B)
  - A anchor: One admission layer per port fronts every route, nothing registers outside it, the local port adds loopback, origin and local-key checks, and tokens are bound to their paired device and revocable
  - Gap to A (scorer why, no fix given at B): Every data route sits behind one admission per port and paired tokens are revocable and bound to their client (phones to their endpoint ids). A fails on 'nothing registers outside it': on the public port each route group adds admitted() itself rather than one layer fronting the port (the inventory test is what catches a miss).
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/auth.ts`, `apps/server/src/host/http/server.ts`, `apps/server/src/host/http/mcp.ts`, `apps/server/src/host/local-key.ts`, `apps/server/src/desk/door/desk-door.ts`, `apps/server/src/host/http/mac-link.ts`
- **`connector.server.write-allowlist`** now **B** (Gemini A, Opus B)
  - A anchor: The writing tools are one declared list equal to the documented one, each write goes through its one named writer, and reads cannot write
  - Gap to A (scorer why, no fix given at B): Every writing tool is on the documented list and goes through its named writer, so B. A fails: nothing stops a `read` from writing, and two reads already change Life-side state (a lease, made suggestions), harmless but not structurally prevented.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/core/write-allowlists.ts`, `apps/server/src/host/http/tools/connector-tools.test.ts`, `apps/server/src/host/http/tools/his-word-tools.ts`, `apps/server/src/host/http/tools/messaging-tools.ts`, `apps/server/src/host/http/tools/instruction-tools.ts`, `apps/server/src/host/http/tools/mac-and-app-tools.ts`
- **`decisions.modularity.send-door`** now **B** (Gemini B, Opus B)
  - A anchor: One exported send entry exists, each source's send function is importable only by it, and the entry takes the answered card and its shown draft rather than free text
  - Gap to A (scorer why, no fix given at B): Every send goes through answerAgentQuestion, which writes his answer first and sends only the stored card's draft on its outgoing option via his app. A is not met: a source's send method is reachable by any module holding enabledSources(), and sendDraft itself does not require an answered card.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/decisions/answer-agent-question.ts`, `apps/server/src/memory/decisions/decision-send.ts`, `apps/server/src/memory/draft-send.ts`, `apps/server/src/memory/draft-send-parts.ts`, `apps/server/src/desk/wakes/arrival-route.ts`, `apps/server/src/memory/answered-himself.ts`, `scripts/imports.test.ts`
- **`decisions.server.answer-validation`** now **B** (Gemini B, Opus B)
  - A anchor: Every request and answer is parsed by its schema, an answer names the card revision it saw and is refused if the card moved, and refusals are typed and shown
  - Gap to A (scorer why, no fix given at B): Requests (Ask) and answers are schema-validated and an acting answer must name the cardVersion it saw; a revised or edited card is a new id, so an answer to the old one is refused. A is not met: refusals are free-text `Not done:` strings (only STALE_DECISION is a named constant), not a typed set the clients switch on, and answerAgentQuestion itself does not check the version (it trusts its one production caller).
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/http/tools/decision-tools.ts`, `apps/server/src/memory/decisions/life-decisions.ts`, `apps/server/src/memory/decisions/answer-decision.ts`, `apps/server/src/memory/decisions/answer-agent-question.ts`, `apps/server/src/memory/decisions/agent-questions.ts`, `apps/server/src/host/memory-command.ts`, `apps/server/src/host/correct-matter.ts`
- **`decisions.server.send-once`** now **B** (Gemini B, Opus A)
  - A anchor: A started line is written before the send and its outcome after, a crash between leaves it unknown and never retried, the text sent is checked against the shown draft, and tests inject a crash at each step
  - Gap to A (scorer why, no fix given at B): Start and outcome are both recorded, a crash between leaves it `may have gone` and never retried, only `not sent:` reopens a card, the sent draft is the stored line whose digest he answered against, and the variants (remainder, hand edit as a new card, edit via replacesMessage, typed cards) go through the same sendInTurn. Crash points are each covered by a test.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/decisions/answer-agent-question.ts`, `apps/server/src/memory/decisions/decision-send.ts`, `apps/server/src/memory/draft-send.ts`, `apps/server/src/memory/draft-send-parts.ts`, `apps/server/src/memory/decisions/agent-question-state.ts`, `apps/server/src/memory/decisions/answer-decision.ts`, `apps/server/src/memory/hand-edit.ts`, `apps/server/src/sources/contract.ts`
- `connector.simplicity.earned-surface` now C (uncounted; keep or improve, never regress). A: Every tool, parameter and role has a live caller, and no compatibility alias exists without a pilot user
- `decisions.simplicity.earned-variants` now C (uncounted; keep or improve, never regress). A: Every card kind, option and state has a live producer and consumer, and none exists for a retired flow

### B-MATTERS: 13 counted below-A criteria

- **`matters.gating.indexed-retirement`** now **F** (Gemini F, Opus C) DISPUTED
  - A anchor: `bun run check` runs scripts/whole-reads.test.ts and scripts/retiring.test.ts over every matter consumer, rejecting whole-fold and expired-legacy fixtures, with the exemption list counting down
  - To A (Gemini): Remove the folder-wide matters/ skips from scripts/whole-reads.test.ts, scripts/bounded-caches.test.ts, and scripts/test-only-exports.test.ts (replacing them with exact shrinking-only per-file baselines if any remain), delete or wire readDueWatchesIndexed, fix readMatterLog's cloning readAppended, and add matter-index.sqlite query-plan assertions to scripts/query-plans.test.ts.
  - To A (Opus): Remove the matters skip from scripts/whole-reads.test.ts and baseline the folder's current whole reads so they only shrink; lower the fold-call rule in scripts/retiring.json to max 0.
  - Depends on / note: W1-GATES (exemption registry) + W1-ENGINE
  - Files (at 27b2fa5d4; follow renames): `scripts/whole-reads.test.ts`, `scripts/bounded-caches.test.ts`, `scripts/test-only-exports.test.ts`, `scripts/query-plans.test.ts`, `scripts/retiring.json`, `apps/server/src/memory/matters/matter-events.ts`, `apps/server/src/memory/matters/matter-index-reads.ts`, `apps/server/src/memory/matters/matters.ts`
- **`matters.scale.bounded-passes`** now **D** (Gemini D, Opus C)
  - A anchor: Bounded scheduling guarantees progress with no repeated work on unchanged matters
  - To A (Gemini): Index due/open/recently-closed/feedback-marked matters in matter-index-schema.ts and query only open/due or bounded reopen-window rows in sweepMatters, lookAt, screenChunk, and readDueWatchesIndexed; replace defaultObserverReaders' readMatterBook call with indexed per-matter open steps.
  - To A (Opus): Add a next_due column to the index (nextLook or recheck) and query due open/closing rows; give arrival screening open/closing plus candidate rows only.
  - Depends on / note: W1-ENGINE
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-index-schema.ts`, `apps/server/src/memory/matters/matter-index.ts`, `apps/server/src/memory/matters/matter-index-reads.ts`, `apps/server/src/memory/matters/matter-sweep.ts`, `apps/server/src/memory/matters/matter-arrival.ts`, `apps/server/src/memory/matters/matter-observer-readers.ts`
- **`matters.scale.incremental-fold`** now **D** (Gemini D, Opus D)
  - A anchor: Recovery replays only the missing suffix in bounded batches and keeps revisions consistent
  - To A (Gemini): Have appendMatterEvents validate against the durable SQLite projection for touched matter ids (with incremental suffix catch-up in bounded batches), batch multi-event writes in appendHis and closeJunkedMatters via appendMatterEvents, and stop cloning the full array in readMatterLog.
  - To A (Opus): Validate appends against the index's stored fold state for the touched matters (matter_json, holds_json, accepted_json, as growInTx already does) instead of refolding the whole log, and batch appendHis drafts into one appendMatterEvents call.
  - Depends on / note: W1-ENGINE
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-events.ts`, `apps/server/src/memory/matters/matter-index.ts`, `apps/server/src/memory/matters/matter-controls.ts`, `apps/server/src/memory/matters/close-junked-matters.ts`
- **`matters.modularity.migration-isolation`** now **C** (Gemini B, Opus C)
  - A anchor: Bounded one-time migration modules can be deleted without changing live domain APIs
  - To A (Opus): Delete the matter-index.json removal in matter-index.ts and the unit_ anchor branch in matters.ts resolveSteps once the rebuild's one-time migration has run.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-index.ts`, `apps/server/src/memory/matters/matters.ts`
- **`matters.modularity.public-reads`** now **C** (Gemini C, Opus C)
  - A anchor: Consumers depend on one canonical domain shape and know nothing of the fold or the index
  - To A (Gemini): Migrate isOutOf and remaining readMatterBook / MatterView consumers onto canonical MatterNow public reads in matter-index-reads.ts, and retire liveMatterBook / MatterView adapters once callers switch.
  - To A (Opus): Make the index reads return merge-followed, people-resolved matters (one canonical current shape), drop per-caller readMergedInto/resolveMatterPeople, and fold GateMatter/HandOutMatter/MatterRow into views derived from that one shape.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matters.ts`, `apps/server/src/memory/matters/matter-list.ts`, `apps/server/src/memory/matters/matter-observer-readers.ts`, `apps/server/src/memory/matters/matter-thread.ts`, `apps/server/src/memory/matters/matter-situations.ts`, `apps/server/src/desk/wakes/arrival-route.ts`, `apps/server/src/memory/matters/matter-index-reads.ts`, `apps/server/src/memory/matters/matter-delivery.ts` …
- **`matters.pipeline.idempotent-passes`** now **C** (Gemini C, Opus C)
  - A anchor: A re-run over the same input appends nothing, a write on a stale revision is dropped so his controls win, a crash mid-pass resumes with no duplicate event, and each pass has a test for it
  - To A (Gemini): Skip emitting or accepting no-op revised/watch events when all fields match current state; flush matter-seen.json per chunk in runMatterArrival; omit policyHash (instead of passing '') in matter-sweep.ts:279 when absent; pass expectedRevisions for quietSteplessClosuresOf; and add re-run idempotence, stale-revision, and mid-pass crash-resume tests for arrival, observer, and sweep.
  - To A (Opus): Refuse a revised or watch event whose fields equal the matter's current ones in the fold (VALID), and add one arrival re-run test asserting the log is unchanged.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-observer-actions.ts`, `apps/server/src/memory/matters/matter-events.ts`, `apps/server/src/memory/matters/matter-arrival.ts`, `apps/server/src/memory/matters/matter-sweep.ts`, `apps/server/src/memory/matters/matter-arrival.test.ts`, `apps/server/src/memory/matters/matter-observer.test.ts`, `apps/server/src/memory/matters/matter-sweep.test.ts`
- **`matters.reuse.lifecycle-predicates`** now **C** (Gemini C, Opus C)
  - A anchor: Lifecycle composition keeps the documented ended-step retirement behaviour with no fallback predicate
  - To A (Gemini): Remove the '|| v.status === "closing"' fallback from isAwaitingHisWord, unify actionable step-kind checks into one canonical predicate shared by matter-events.ts and matter-steps.ts, and stop computing unused step-derived lifecycle for log matters.
  - To A (Opus): Export one isActionableStepKind from matter-events.ts and use it in matter-steps.ts and matter-sweep.ts; drop lifecycle from MatterReading/matterOf (owner steps only need 'has an open step'); drop the redundant status check in isAwaitingHisWord and alias isActiveMatter to one exported predicate.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-steps.ts`, `apps/server/src/memory/matters/matter-events.ts`, `apps/server/src/memory/matters/matter-sweep.ts`, `apps/server/src/memory/matters/matter-candidates.ts`
- **`matters.reuse.subject-effects`** now **C** (Gemini C, Opus C)
  - A anchor: Domain helpers compose across desk, connector and phone reads with no conversion-specific policy
  - To A (Gemini): Make isOutOf accept canonical MatterNow directly; share one due-look helper (with live preferences/overrides and consistent watch.until handling) between matter-sweep.ts and waitingIdsOf; and return m.heldSince from readOpenMatterHolders.
  - To A (Opus): Resolve people inside the index reads (or inside matterSubjectOf via the people map) so every subject is derived from the same resolved record; remove the per-caller fallbacks.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-list.ts`, `apps/server/src/memory/matters/matter-sweep.ts`, `apps/server/src/memory/matters/matter-attention.ts`, `apps/server/src/memory/matters/matter-folds.ts`, `apps/server/src/desk/wakes/arrival-route.ts`, `apps/server/src/memory/matters/matter-filter.ts`, `apps/server/src/memory/matters/matter-index-reads.ts`, `apps/server/src/memory/matters/matter-delivery.ts` …
- **`matters.scale.indexed-reads`** now **C** (Gemini C, Opus C)
  - A anchor: Repeated reads and updates touch only affected matter revisions, however long the log
  - To A (Gemini): Serve single and open connector/thread reads from bounded indexed MatterNow and memory-store queries instead of readMatterBook/readMatterRecords, and read touched matter fold state from matter-index.sqlite inside appendMatterEvents.
  - To A (Opus): Serve single-matter reads (oneMatter, readMatterThread, chat-page, answer-decision) from readMatterByIdIndexed plus that matter's own records; make the book read open/closing rows plus a bounded closed page, and read only the episodes its steps cite.
  - Depends on / note: W1-ENGINE
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matters.ts`, `apps/server/src/memory/matters/matter-list.ts`, `apps/server/src/memory/matters/matter-thread.ts`, `apps/server/src/memory/matters/matter-events.ts`, `apps/server/src/memory/matters/matter-index-reads.ts`
- **`matters.structure.matter-files`** now **C** (Gemini C, Opus C)
  - A anchor: Every file is one job its name states in glossary words
  - To A (Gemini): Split hand-out gating and out-mode/hold reads out of matter-list.ts into dedicated domain modules; move matterSubjectOf and chat lookups out of matter-filter.ts; move matterGatesOf out of matters.ts into matter-delivery.ts; move CLI helpers out of matter-sweep.ts; and rename matter-folds.ts to reflect owner-hold reads.
  - To A (Opus): Split matter-list.ts into a list/rows read and a hand-out file (handOutGateOf, readHandOutMatters, agentForMatterOf, readMatterHolds); move matterEventsReachedOf and recordInstantsNow out of matter-events.ts next to their readers; rename matter-folds.ts to what it does (merge and holder reads); remove the orphaned comment and mid-file import in matter-steps.ts and the stale pin comments.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-list.ts`, `apps/server/src/memory/matters/matter-filter.ts`, `apps/server/src/memory/matters/matter-controls.ts`, `apps/server/src/memory/matters/matters.ts`, `apps/server/src/memory/matters/matter-delivery.ts`, `apps/server/src/memory/matters/matter-folds.ts`, `apps/server/src/memory/matters/matter-sweep.ts`, `apps/server/src/memory/matters/matter-events.ts` …
- **`matters.gating.model-invariants`** now **B** (Gemini B, Opus B)
  - A anchor: `bun run check` covers every write path and rejects dual-model, pin-authority and lifecycle-violation fixtures
  - Gap to A (scorer why, no fix given at B): Lifecycle, owner authority (the retired pin's successor), snapshot-writer bans and index-vs-fold consistency all have passing deterministic checks in bun run check. Not A: writers outside the folder (host/matter-waits.ts:303, desk/door/open-matter.ts:123, memory/decisions/answer-decision.ts:589) are not covered by a matters fixture here.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-events.test.ts`, `apps/server/src/memory/matters/matter-log-reads.test.ts`, `apps/server/src/memory/matters/matter-index.test.ts`, `scripts/retiring.json`, `scripts/imports.test.ts`
- **`matters.modularity.lifecycle-home`** now **B** (Gemini B, Opus B)
  - A anchor: Domain rules have no dependency on legacy migration, presentation or dispatch
  - Gap to A (scorer why, no fix given at B): Admission and lifecycle transitions are pure functions in matter-events.ts and matter-support.ts; every writer (controls, sweep, arrival, junk close, host/matter-waits.ts:303, desk/door/open-matter.ts:123, desk/assignments/assignment-writes.ts:194, memory/decisions/answer-decision.ts:589) goes through appendMatterEvents, so no presentation change can open or close a matter. Not A: the quiet-close lifecycle rule sits in the sweep and depends on …
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-events.ts`, `apps/server/src/memory/matters/matter-support.ts`, `apps/server/src/memory/matters/matter-sweep.ts`, `apps/server/src/memory/matters/matter-steps.ts`, `apps/server/src/memory/matters/matter-controls.ts`, `apps/server/src/memory/matters/close-junked-matters.ts`, `apps/server/src/host/matter-waits.ts`, `apps/server/src/desk/door/open-matter.ts` …
- **`matters.pipeline.event-write-model`** now **B** (Gemini B, Opus B)
  - A anchor: All live consumers use current event and projection types, and legacy models exist only in bounded migration code
  - Gap to A (scorer why, no fix given at B): The event log is the only live write model: every writer, inside and outside the area, emits events through appendMatterEvents, model passes are revision-checked, and the index and book are derived. Not A: callers still consume several projection shapes (MatterView, GateMatter, HandOutMatter) rather than one current event projection type.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/memory/matters/matter-events.ts`, `apps/server/src/memory/matters/matter-sweep.ts`, `apps/server/src/memory/matters/matter-arrival.ts`, `apps/server/src/memory/matters/matter-index.ts`, `apps/server/src/memory/matters/matter-controls.ts`, `apps/server/src/memory/matters/matter-delivery.ts`
- `matters.simplicity.earned-model` now C (uncounted; keep or improve, never regress). A: Every event kind, field and status has a live writer and reader, and nothing remains for a retired design beyond parse-only history

### B-DESK: 16 counted below-A criteria

- **`desk.agent.turn-evals`** now **D** (Gemini C, Opus D)
  - A anchor: `bun run check` runs the question cases and a replay for each runtime, a brief's version bump re-runs its cases, and a case is removed only with the owner's yes
  - To A (Gemini): Wire worker-brief, desk-brief, caretaker-brief, and desk-gate to replay suites in scripts/prompt-versions.ts, parameterize question-cases.ts and replay-life.ts across all live runtimes (claude, codex, pi), and run a deterministic replay smoke gate in bun run check whenever a desk brief version changes.
  - To A (Opus): Run the question cases in replay mode (no model cost) as a required gate step when prompts/ or a brief changes, and add recorded replays for the worker and caretaker briefs and for Codex and pi turns.
  - Files (at 27b2fa5d4; follow renames): `scripts/prompt-versions.ts`, `scripts/question-cases.ts`, `scripts/replay-life.ts`, `apps/server/src/desk/desk-helper.ts`, `scripts/check.ts`, `prompts/versions.json`, `scripts/check-scope.ts`
- **`desk.agent.content-is-data`** now **C** (Gemini C, Opus C)
  - A anchor: One packet builder marks all recorded content as quoted data, the wake kinds are a closed list, and tests feed instruction-shaped content and assert that nothing acts on it
  - To A (Gemini): Wrap embedded notes, peer summaries, matter fields, and carried main-session exchanges through a single asDataOf packet quoting helper, route Codex web search through Life's wrapped search tool (or disable server-side unmarked web search on Codex turns), and add an injection-shaped packet test asserting no action or wake fires.
  - To A (Opus): Wrap file reads of recorded content (outside the agent's own folder) as data like other outside results, wrap recorded strings in wake payloads (chatName) through asDataOf, and add a test that feeds instruction-shaped message text, chat names and tool results through a fake runtime and asserts no door act or send follows.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk/assignments/agent-packet.ts`, `apps/server/src/desk/assignments/packet-records.ts`, `apps/server/src/desk/main-session/main-session-fresh.ts`, `apps/server/src/desk/runtimes/send-guard-hook.ts`, `apps/server/src/desk/runtimes/codex/codex-app-runtime.ts`, `apps/server/src/desk/agent-packet.test.ts`, `apps/server/src/desk/runtimes/tool-results.ts`, `apps/server/src/desk/wakes/wake-rule.ts` …
- **`desk.agent.spending-stops`** now **C** (Gemini C, Opus C)
  - A anchor: Every runtime reports spend per turn, the stop is checked before each turn starts, a stopped agent surfaces as a card, and no runtime path skips it, tested per runtime
  - To A (Gemini): Implement readSpentSince for Claude and Codex session logs so cut turns record their spend on restart recovery, include SPENDING_TOOLS (subagent and web_search) tool-result costs inside pi-extension.ts's turnBilledOf during in-turn checks, and verify spending stop state before answer-wake launches when a stop card was declined or still blocks further spend.
  - To A (Opus): Pass the computed usage on every Codex end (failed, interrupted, stopped), and read a cut turn's spend from Claude's transcript and Codex's rollout as pi does (readSpentSince), with a test per runtime that a failed turn's tokens count toward the stop.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk/runtimes/claude/claude-sdk-runtime.ts`, `apps/server/src/desk/runtimes/codex/codex-app-runtime.ts`, `apps/server/src/desk/runtimes/codex/codex-sessions.ts`, `apps/server/src/desk/runtimes/pi/pi-extension.ts`, `apps/server/src/desk/agent-turns/recover-agent-turns.ts`, `apps/server/src/desk/wakes/wake-due.ts`, `apps/server/src/desk/runtimes/codex/codex-turn-watch.ts`, `apps/server/src/desk/runtimes/codex/codex-app-runtime.test.ts`
- **`desk.gating.lifecycle-work`** now **C** (Gemini C, Opus C)
  - A anchor: `bun run check` covers every lifecycle path (wait events, close, recover, retention) and tick budgets, rejecting malformed transitions and unbounded work
  - To A (Gemini): Add tests for event retention pruning, add tick-budget assertions covering gateDecisions with N pending cards and handOutNext with N active assignments, add turn-writes.ts:196, complaintsAtWork, newestChatEventPayloadsOf, lastTurnOf, and offeredOf to desk-query-plans.test.ts, and add crash-between-commit-and-cleanup recovery tests for agent-changes and closeWithdrawing.
  - To A (Opus): Add a tick-budget test (a tick over a large seeded store stays within a fixed query count and STARTS_PER_TICK) and a retention test once consumed events are retired; replace short Bun.sleep waits with awaited run promises or the test clock.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk/decisions/card-work-budget.test.ts`, `apps/server/src/desk/desk-query-plans.test.ts`, `apps/server/src/desk/agent-turns/stage2b-reliability.test.ts`, `apps/server/src/desk/desk-tick.test.ts`, `apps/server/src/desk/wakes/wake-rule.ts`, `apps/server/src/desk/main-session/main-session-steer.test.ts`
- **`desk.gating.store-zones`** now **C** (Gemini C, Opus C)
  - A anchor: `bun run check` runs fallow's desk zones and the desk-SQL scan in scripts/imports.test.ts over every desk module, rejecting an SQL bypass and a wrong-way import
  - To A (Gemini): Extend scripts/imports.test.ts's desk SQL write scan to cover apps/server/src/desk-store/ (explicitly allowlisting or moving store-copies.ts into desk/store/) and remaining server folders, broaden the write pattern beyond literal db.run/db.exec to catch prepared statement writes and DDL, and add a rejecting test verifying a wrong-way desk fallow zone import fails.
  - To A (Opus): Extend the desk-SQL write scan to all of apps/server/src (allowing only desk/store/ and test-support/), and move rehomeRestoredDeskNotes's write into desk/store/ (or name it as the one allowed restore-copy writer).
  - Files (at 27b2fa5d4; follow renames): `scripts/imports.test.ts`, `apps/server/src/desk-store/store-copies.ts`, `apps/server/src/desk/store/desk-writes.ts`
- **`desk.modularity.turn-context`** now **C** (Gemini C, Opus C)
  - A anchor: Each mode can evolve without changing the other's parameters or state handling
  - To A (Gemini): Introduce an explicit discriminated TurnMode/TurnContext contract (wake vs ask) passed into claim, settle, and recover so mode-specific settlement outcomes, reminder eligibility, unbegun rollback, and restart reconciliation live in mode adapters rather than MAIN_ASK conditionals and optional threadEntryId fields inside shared agent-turns code.
  - To A (Opus): Give wake and ask each an explicit turn context (its claim extras, its settle outcome, its recovery rule) passed to one claim/settle core, so settle-agent-turn.ts and recover-agent-turns.ts no longer test MAIN_ASK and run-agent-turn.ts drops the one-caller hooks.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk/agent-turns/run-agent-turn.ts`, `apps/server/src/desk/agent-turns/settle-agent-turn.ts`, `apps/server/src/desk/agent-turns/recover-agent-turns.ts`, `apps/server/src/desk/store/turn-writes.ts`, `apps/server/src/desk/main-session/main-session.ts`, `apps/server/src/desk/wakes/wake-due.ts`
- **`desk.scale.card-work`** now **C** (Gemini C, Opus C)
  - A anchor: Unchanged cards cost no rebuild, and the query count stays bounded as history grows
  - To A (Gemini): Batch lastTurns and matter lookups across all pending cards once per gateDecisions pass, and precompute the assignment-to-asked map once per tick in handOutNext and endAgentsWithoutDecision using only non-terminal or assignment-scoped decisions instead of calling decisionAssignmentsOf(db, allDecisions) inside the per-assignment loop.
  - To A (Opus): Resolve owners once per tick for the cards that matter (open or pending only) and share that map across gate, hand-out and desk-polls; batch isFollowUpOf into one turns-by-assignment read for all pending cards.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk/decisions/gate.ts`, `apps/server/src/desk/wakes/hand-out-tick.ts`, `apps/server/src/desk/decisions/decision-asks.ts`, `apps/server/src/desk-store/decision-owner-reads.ts`, `apps/server/src/desk/wakes/desk-polls.ts`, `apps/server/src/desk/decisions/card-work-budget.test.ts`
- **`desk.scale.event-retention`** now **C** (Gemini C, Opus C)
  - A anchor: Old consumed data has no influence on tick work, and cleanup is scheduled incrementally
  - To A (Gemini): Add an incremental retention sweep in desk-tick.ts that prunes old consumed/dropped event rows past a bounded retention window, narrow turn-writes.ts:196 to delete turn_input rows only for the current turn's settled event refs, index complaintsAtWork on open caretaker assignments without rescanning closed history, and add a descending (assignment_id, rowid) index or bounded query for newestChatEventPayloadsOf.
  - To A (Opus): Retire consumed/dropped event rows (and their turn_input) past a window in a scheduled incremental step, keeping only what readers of history (handed checks, seen ids) need, or move them to an archive table; window the caretaker event reads to open assignments first.
  - Depends on / note: Wave 0 anchor amendment M1 (every row kept; no event_history table)
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk/store/turn-writes.ts`, `apps/server/src/desk-store/desk-read.ts`, `apps/server/src/desk-store/agent-reads.ts`, `apps/server/src/desk-store/desk-schema.ts`, `apps/server/src/desk/desk-tick.ts`, `apps/server/src/desk-store/desk-shape.ts`, `apps/server/src/desk/store/desk-writes.ts`
- **`desk.scale.spend-thread-reads`** now **C** (Gemini C, Opus B)
  - A anchor: Repeated unchanged reads do constant work with bounded resident caches
  - To A (Gemini): Index thread_entry reactions by latest reaction timestamp (or bound by recent entry id window), add a composite index on turn(assignment_id, started_at) so lastTurnOf uses an index seek, index or window postedSinceOf by delivery timestamp, index life_work_handoff by life-work id, and eliminate full thread_entry scans in offeredOf and undeletedThreadEntriesOf.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk-store/desk-schema.ts`, `apps/server/src/desk-store/thread-reads.ts`, `apps/server/src/desk/main-session/main-session-prompt.ts`, `apps/server/src/desk/main-session/main-session-fresh.ts`, `apps/server/src/desk/main-session/main-session-lines.ts`, `apps/server/src/desk/main-session/life-work-live.ts`
- **`desk.server.tick-recovery`** now **C** (Gemini C, Opus B)
  - A anchor: Every step claims before it acts and settles after, a crash at any point is recovered on the next tick exactly once, and tests kill the tick at each step
  - To A (Gemini): Persist a pending-cleanup or reconciliation pass on startup/tick that withdraws open cards and clears watches belonging to stopped agents or closed assignments (making agent-changes.ts and closeWithdrawing crash-idempotent), and record turn-launch intent / turn_input freeze before dispatching the runtime subprocess in run-agent-turn.ts with crash-kill tests across each step.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk/agent-turns/run-agent-turn.ts`, `apps/server/src/desk/moves/agent-changes.ts`, `apps/server/src/desk/assignments/assignment-writes.ts`, `apps/server/src/desk/agent-turns/recover-agent-turns.ts`, `apps/server/src/desk/agent-turns/stage2b-reliability.test.ts`
- **`desk.structure.zone-folders`** now **C** (Gemini C, Opus C)
  - A anchor: Every file sits in the zone its job belongs to, folder names are unique in meaning, tests sit beside what they test
  - To A (Gemini): Move the 24 zone-specific root test files under apps/server/src/desk/ into the zone folders they test (assignments/, agent-turns/, wakes/, desk-store/, decisions/, main-session/), move claude-code.d.ts into apps/claude-plugin/ (or desk/door/), and either extract wake-rule.ts into its own folder or align its zone with wakes/.
  - To A (Opus): Move each root test beside the folder it tests (agent-packet.test.ts → assignments/, desk-query-plans.test.ts → desk-store/ or store/, oversight*.test.ts beside their module); move claude-code.d.ts into runtimes/claude/; rename desk-store/ to say it is the desk's reads (or fold reads and writes under one desk store folder with read/write files); move wake-rule.ts to its own folder matching its fallow zone.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/desk/agent-packet.test.ts`, `apps/server/src/desk/assignments.test.ts`, `apps/server/src/desk/assignment-ownership.test.ts`, `apps/server/src/desk/desk-query-plans.test.ts`, `apps/server/src/desk/agent-health-reads.test.ts`, `apps/server/src/desk/turn-context.test.ts`, `apps/server/src/desk/turns-ended.test.ts`, `apps/server/src/desk/failed-turns.test.ts` …
- **`desk.modularity.dispatch-spine`** now **B** (Gemini B, Opus B)
  - A anchor: Each phase has explicit input and output and a dependency order, with no parallel lifecycle authority
  - Gap to A (scorer why, no fix given at B): Read desk-tick.ts, run-agent-turn.ts, settle-agent-turn.ts, recover-agent-turns.ts, wake-due.ts, main-session.ts compaction. The tick is one ordered list of phases and every turn goes through runAgentTurn's claim/settle; no other launch path. Not A: phases pass state through the store and an in-process active-turn map (active-turns.ts) rather than explicit inputs and outputs, and the main session's compaction (main-session.ts:182-223) runs the …
- **`desk.modularity.sql-ownership`** now **B** (Gemini B, Opus B)
  - A anchor: Store operations expose domain transitions, and no caller holds a writable database handle
  - Gap to A (scorer why, no fix given at B): Every live write is a named function in desk/store/. Not A: callers across wakes/, agent-turns/, decisions/ hold the writable Database (desk.db) and run their own reads on it (e.g. assignments/session-agent.ts:46-50, decisions/decision-asks.ts:46-50), and the store exposes row operations (closeAssignmentRow, writeWait) more than domain transitions.
- **`desk.reuse.runtime-selection`** now **B** (Gemini B, Opus A)
  - A anchor: Capability-driven selection composes provider specifics with no name-based policy outside runtimes
  - Gap to A (scorer why, no fix given at B): Files read: runtime-fallback.ts, session-agent.ts, contract.ts, wake-due.ts, main-session.ts, settle-agent-turn.ts. One selector, one session builder for wake, reminder, main session, continue-on-Mac and moves; callers branch on capabilities, never on a runtime's name; the pi fallback's name policy stays inside runtimes/.
- **`desk.reuse.store-operations`** now **B** (Gemini B, Opus B)
  - A anchor: Lifecycle callers compose canonical transitions without knowing their SQL or event bookkeeping
  - Gap to A (scorer why, no fix given at B): One wait write and one row close that always gives back events and releases the matter lease; every close goes through closeAssignmentRow. Not A: callers must pick among three layered closes (row, withdrawing, fenced) and know which bookkeeping each adds; endNotStarted skips closeWithdrawing's matter-watch clear and card withdrawal.
- **`desk.server.store-steps`** now **B** (Gemini B, Opus B)
  - A anchor: Every shape change is one numbered step, steps are idempotent and tested from every prior version, a restore from an older copy runs the missing steps, and no code alters tables outside a step
  - Gap to A (scorer why, no fix given at B): Column changes happen only through ordered, guarded steps that run once, roll back whole and leave a dated copy, and a store that skipped one is refused rather than misread. Not A: steps are deleted once they ran on his store (store-step.ts:17-19), so a restore from an older copy cannot run the missing steps and stays refused; steps are not numbered or tested from every prior version.
- `desk.simplicity.earned-machinery` now C (uncounted; keep or improve, never regress). A: Every flag, contract member and cache has a live user and a reason, and nothing is threaded through layers that one place could decide

### B-HOST: 12 counted below-A criteria

- **`host.gating.host-boundaries`** now **C** (Gemini C, Opus B)
  - A anchor: `bun run check` runs scripts/zones-and-cycles.test.ts and work-budget tests over the inventory of host paths, rejecting a coupling and a budget regression
  - To A (Gemini): Add a host-windows boundary zone in .fallowrc.json, scale decisions and fact-check answers in action-log-pagination.test.ts, add readAnsweredCorrections to scripts/whole-reads.test.ts, and extend scripts/bounded-caches.test.ts to guard long-lived Maps/Sets in host/ daemons.
  - Files (at 27b2fa5d4; follow renames): `.fallowrc.json`, `scripts/zones-and-cycles.test.ts`, `scripts/whole-reads.test.ts`, `scripts/bounded-caches.test.ts`, `apps/server/src/host/action-log-pagination.test.ts`, `scripts/imports.test.ts`
- **`host.gating.release-safety`** now **C** (Gemini B, Opus C)
  - A anchor: `bun run check` runs scripts/migrations.test.ts over every release entry point, rejecting a worktree run and a repeat-execution fixture, with an unmarked-caller list that only shrinks
  - To A (Opus): Replace the file-name ratchet with a check over every release entry point (any code run at app start that rewrites stored data) asserting it goes through one runner that calls isAppState, takes the lock and records completion, with a worktree-run and a repeat-run rejection fixture.
  - Files (at 27b2fa5d4; follow renames): `scripts/migrations.test.ts`, `apps/server/src/core/platform.ts`
- **`host.modularity.cli-io-policy`** now **C** (Gemini C, Opus C)
  - A anchor: Jobs reuse domain operations without rebuilding command-line or presentation context
  - To A (Gemini): Return typed structured results from sign-in.ts, backup.ts, nightly.ts, bridges.ts, archive.ts, watch.ts, and mac-access.ts, extract mentions aggregation from memory-command.ts, and keep console output and exit codes solely in CLI adapters.
  - To A (Opus): Move CLI-only fields (cliOptions, cliSilent, cliPublishUnits, spendsOnCli) into memory-command.ts's own table keyed by step name; move import routing and the historical cutoff from cli.ts into memory/imports or host/restore as one function; have backup()/runNight return results and let cli.ts print them.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/sign-in.ts`, `apps/server/src/host/backup.ts`, `apps/server/src/host/nightly.ts`, `apps/server/src/host/bridges.ts`, `apps/server/src/host/archive.ts`, `apps/server/src/host/watch.ts`, `apps/server/src/host/mac-access.ts`, `apps/server/src/host/memory-command.ts` …
- **`host.modularity.job-shape`** now **C** (Gemini C, Opus C)
  - A anchor: Each job phase can be replaced without changing argument parsing or unrelated scheduling
  - To A (Gemini): Extract Commander builders and interactive terminal flows out of bridges.ts, voice.ts, archive.ts, and watch.ts into dedicated command modules, move cli.ts's import workflow into a domain helper, and split runNight in nightly.ts into named phases.
  - To A (Opus): Split runNight into its phases (steps, matters, report/mail, run state) as named functions in their own modules; move the watcher's hearing queue (fold/hearings/retries) and owed-sync out of listen() into a hearing module the loop calls.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/nightly.ts`, `apps/server/src/host/bridges.ts`, `apps/server/src/host/voice.ts`, `apps/server/src/host/archive.ts`, `apps/server/src/host/cli.ts`, `apps/server/src/host/watch.ts`, `apps/server/src/host/watch-jobs.ts`
- **`host.modularity.platform-seam`** now **C** (Gemini C, Opus C)
  - A anchor: Each platform-specific job has one module per platform behind a shared interface, and nothing else branches on the platform
  - To A (Gemini): Move platform-specific implementations (cloud folders, computer probe, setup pane opening, app keep-alive, Claude installer, voice child launch) into named per-platform modules behind shared interfaces, remove direct ./windows/ imports from mac-steps.ts, and isolate host/windows/ in .fallowrc.json.
  - To A (Opus): Put each platform job behind one interface with a Mac and a Windows module (service install: launchd vs windows/supervise; cloud folders; computer facts; bridges availability) and have shared jobs call it instead of testing WINDOWS.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/archive.ts`, `apps/server/src/host/backup.ts`, `apps/server/src/host/bridges.ts`, `apps/server/src/host/computer.ts`, `apps/server/src/host/voice.ts`, `apps/server/src/host/mac-steps.ts`, `apps/server/src/host/sign-in.ts`, `apps/server/src/host/cli.ts` …
- **`host.reuse.phase-inventory`** now **C** (Gemini C, Opus B)
  - A anchor: Step order and outcomes derive from the one list, with no parallel bookkeeping
  - To A (Gemini): Register matters, icons, and matter-situations in PROCESSING_STEPS once the matters rebuild lands, remove the duplicate CLI registration in memory-command.ts, and drive nightly.ts step execution and steps.at labels from PROCESSING_STEPS.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/processing-steps.ts`, `apps/server/src/host/nightly.ts`, `apps/server/src/host/memory-command.ts`, `scripts/processing-steps.test.ts`, `apps/server/src/host/backfill.ts`
- **`host.scale.action-log-window`** now **C** (Gemini C, Opus B)
  - A anchor: Cursor pages process only the requested candidates, whatever the unrelated history
  - To A (Gemini): Replace full-history agentQuestionsNow() and readAnsweredCorrections() scans in action-log.ts with bounded reverse/indexed readers (e.g. querying index.sqlite decision_lines/decision_cards and reverse-scanning fact-check answers), and scale both sources in action-log-pagination.test.ts.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/action-log.ts`, `apps/server/src/host/action-log-pagination.test.ts`, `scripts/whole-reads.test.ts`
- **`host.server.backup-restore`** now **C** (Gemini B, Opus C)
  - A anchor: Each backup is encrypted and verified after it runs, a restore into a copy is exercised by a test or scheduled drill, and status shows the last verified backup
  - To A (Opus): Add a drill (test with a real local restic repository, or a monthly scheduled job) that snapshots, runs `restic restore` into a temp root and imports it with restore(); record the last successful check and drill in backup.json and show it in the report line.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/backup.ts`, `apps/server/src/host/restore.test.ts`, `apps/server/src/core/restic.ts`
- **`host.server.job-supervision`** now **C** (Gemini C, Opus C)
  - A anchor: Every job has a declared schedule and lock timeout, a status line with its last success and failure reason, restarts after a crash without overlap, and a stuck job shows in status within one interval
  - To A (Gemini): Add "chat-sync" to Service in core/lock.ts and call hold("chat-sync") in chat-sync-command.ts, add in-flight guards to done-seen minute jobs in watch-jobs.ts, and surface chat-sync, backup, watch-jobs failures, and stuck-lock warnings in status/life.ts and status/snapshot.ts.
  - To A (Opus): Give each WATCH_JOBS row a name and record its last success and last failure in the watcher's health file, shown by status/snapshot.ts; add a lock timeout or a status card for a lock held past its interval.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/core/lock.ts`, `apps/server/src/host/chat-sync-command.ts`, `apps/server/src/host/chat-sync.ts`, `apps/server/src/host/watch-jobs.ts`, `apps/server/src/host/status/mac.ts`, `apps/server/src/host/status/life.ts`, `apps/server/src/host/status/snapshot.ts`, `apps/server/src/host/watcher-health.ts` …
- **`host.structure.glossary-names`** now **C** (Gemini C, Opus B)
  - A anchor: Every concept uses its glossary word, and each file's name says what it does
  - To A (Gemini): Rename retired snapshot/host identifiers (reminders -> todo-list, check/Fact checks/checkWithEventZones -> decision, automaticTranscriberOf -> automaticLanguageModeOf, matter-waits -> matter-watches) and give inbound.ts and hear.ts descriptive domain filenames.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/status/snapshot.ts`, `apps/server/src/host/inbox.ts`, `apps/server/src/host/nightly.ts`, `apps/server/src/host/matter-waits.ts`, `apps/server/src/host/computer.ts`, `apps/server/src/host/inbound.ts`, `apps/server/src/host/hear.ts`, `apps/server/src/host/done-seen.ts` …
- **`host.reuse.release-mechanism`** now **B** (Gemini B, Opus B)
  - A anchor: One mechanism runs every one-time step under the lock with a durable marker, and each step has a dated retirement
  - Gap to A (scorer why, no fix given at B): Host has no one-time step running outside a mechanism: release migrations were deleted under the 10 Dec rebuild ruling and nothing else in host runs a repair. Not A: host keeps no mechanism with durable markers and dated retirement for the end-of-rebuild migration; it will have to be rebuilt.
  - Files (at 27b2fa5d4; follow renames): `scripts/migrations.test.ts`, `.claude/rules/memory.md`
- **`host.scale.release-work`** now **B** (Gemini A, Opus B)
  - A anchor: Start-up cost depends only on pending steps, and recovery resumes bounded unfinished work
  - Gap to A (scorer why, no fix given at B): With release migrations deleted, host's start-up does no historical work for finished steps. Not A: there are no pending steps and no resumable-recovery path to check, so the A clause about recovery could not be verified.
  - Files (at 27b2fa5d4; follow renames): `apps/server/src/host/app-answer.ts`, `scripts/migrations.test.ts`
- `host.simplicity.earned-machinery` now B (uncounted; keep or improve, never regress). A: Every command, setting and schedule has a live user, and no finished migration or compatibility step remains past its retirement date

### B-TOOLS-DOCS: 9 counted below-A criteria

- **`repo.gating.e2e-key-flows`** now **C** (Gemini C, Opus C)
  - A anchor: Each key flow has an end-to-end run on made-up data that the check or the release runs, and a UI change is proved live before it is called done
  - To A (Gemini): Add made-up-data end-to-end scenarios covering capture-to-memory and real server ask -> card -> answer -> send (with a fake local send sink), and gate phone/Mac releases in tools/release-main.sh on a recent green e2e:phone and e2e:demo pass for the release SHA (or run fast headless E2E flows in check).
  - To A (Opus): Add an e2e-demo scenario that feeds a made-up chat and voice day through the demo Life's watcher and night and asserts the resulting observation and its page, and one that answers a draft card and asserts the fake bridge received exactly that text; make tools/release-main.sh refuse a release when the last nightly-qa run on that sha failed
  - Files (at 27b2fa5d4; follow renames): `scripts/e2e-demo.ts`, `scripts/demo.ts`, `tools/release-main.sh`, `scripts/nightly-qa.ts`
- **`repo.modularity.layer-order`** now **C** (Gemini C, Opus C)
  - A anchor: The documented layer order holds with no exception, apps share only declared contracts, and a new layer or app declares its place
  - To A (Gemini): Make voice's fallow zones one-way by moving shared naming/speaker primitives and thin-phone page rules into lower-layer modules so voice-logic no longer mutually imports voice-speakers and voice-thin-phone; declare wire/ in docs/architecture.md and add a zone for apps/design in .fallowrc.json; finish retiring the 2 mail-lookup surface caps in scripts/surfaces.test.ts.
  - To A (Opus): Give voice an order (db <- logic <- speakers <- thin-phone <- routes, or merge speakers' shared primitives into a lower zone), drop the reverse allowances from .fallowrc.json, move the few reverse imports (naming thresholds, voice vectors) below; add wire/ to docs/architecture.md's diagram
  - Depends on / note: B-VOICE (voice zones one-way), B-CAPTURE (mail-lookup caps to 0), W1-MOVE (wire/ declared)
  - Files (at 27b2fa5d4; follow renames): `.fallowrc.json`, `docs/architecture.md`, `apps/voice/apps/server/src/speakers/decide.ts`, `apps/voice/apps/server/src/cut/timeline-spans.ts`, `apps/voice/apps/server/src/services.ts`, `scripts/surfaces.test.ts`, `apps/voice/apps/server/src/speakers`, `apps/voice/apps/server/src/naming` …
- **`repo.structure.instructions-accurate`** now **C** (Gemini C, Opus C)
  - A anchor: Every path, command, name and invariant the instructions state is true of the code, generated docs are checked for staleness, and a change that falsifies a line updates it in the same PR
  - To A (Gemini): Add wire/ to docs/architecture.md's layer diagram and folder table and update CORE_USED_BY_VOICE to scripts/layer-homes.test.ts; update apps/voice/apps/server/AGENTS.md to the current stage-folder paths; reconcile AGENTS.md and .work-on-code.json with scripts/check-scope.ts (add apps/push-relay/** and .dockerignore, drop packages/); remove the 24 retired matter references from docs/ and .claude/rules/; add scripts/instructions-paths.test.ts to STATIC_TESTS and extend it to check docs/architecture.md and relative paths in nested AGENTS.md files.
  - To A (Opus): Rewrite the matters rows of docs/architecture.md and docs/helpers.md for the rebuilt code; add wire/ to the layer diagram and folder table; extend scripts/instructions-paths.test.ts to architecture.md, helpers.md and glossary.md and to bare `*.ts` names (resolve against git ls-files); either drop the origin/main reads from catalog-gallery and marks tests (compare against a committed baseline) or reword the AGENTS.md rule
  - Depends on / note: every batch's doc lines; B-TOOLS-DOCS lands last and verifies
  - Files (at 27b2fa5d4; follow renames): `AGENTS.md`, `.work-on-code.json`, `docs/architecture.md`, `docs/SCHEMA.md`, `docs/tasks.md`, `.claude/rules/desk.md`, `apps/voice/apps/server/AGENTS.md`, `scripts/instructions-paths.test.ts` …
- **`repo.structure.workspace-shape`** now **C** (Gemini C, Opus C)
  - A anchor: Every top-level folder and app has one stated purpose in the architecture doc, nothing retired or stray remains tracked, and generated output is ignored
  - To A (Gemini): Delete the retired apps/voice/.argent/flows/ directory, add .env.device-token to root .gitignore, and remove or document the pre-fold duplicate root files in apps/voice/ (LICENSE, SECURITY.md, .gitattributes).
  - To A (Opus): Delete bts.jsonc; fold apps/voice/{LICENSE,SECURITY.md,.gitignore,.gitattributes} into the root ones and apps/voice/scripts/ into scripts/ (package.json script paths follow); state Android's parked status in architecture.md's apps row
  - Files (at 27b2fa5d4; follow renames): `.gitignore`, `apps/voice/.argent/flows/accessibility-large-type.yaml`, `apps/voice/.argent/flows/conversation-reading.yaml`, `apps/voice/.argent/flows/export.yaml`, `apps/voice/.argent/flows/library-browse-search.yaml`, `apps/voice/.argent/flows/pendant-conditions-bluetoothOff.yaml`, `apps/voice/.argent/flows/pendant-conditions-busyElsewhere.yaml`, `apps/voice/.argent/flows/pendant-conditions-corruptPage.yaml` …
- **`tooling.infra.release-rollback`** now **C** (Gemini C, Opus C)
  - A anchor: Each target's release is declared in one list, builds from a merged commit, verifies the new version is healthy, rolls back by itself on failure, and a release that keeps rolling back is surfaced within one cycle
  - To A (Gemini): Record the previous Fly image before deploying life-push and hostedbyme in tools/release-main.sh and automatically run `fly deploy --image <prev>` if the deploy fails; keep at least one prior .ipa in scripts/install-phone-ota.ts for fast revert.
  - To A (Opus): In release-main.sh, record each relay's previous image before deploying and redeploy it when the deploy or a post-deploy health probe fails, then mail the result. For the phone, check the OTA feed serves the new build number before marking it released. Put the targets in one declared list (one table of target -> touches/release/verify/rollback functions) instead of four case arms.
  - Depends on / note: also: keep the previous .ipa and re-serve it on a failed verify; one 'rolled back twice' mail
  - Files (at 27b2fa5d4; follow renames): `tools/release-main.sh`, `scripts/install-phone-ota.ts`, `tools/release-targets.zsh`, `scripts/release-targets.test.ts`, `docs/releasing.md`
- **`tooling.infra.secrets`** now **C** (Gemini C, Opus B)
  - A anchor: Every secret is read at use from the Keychain, a gitignored file or the secret manager, never echoed, logs redact them, and the scrub step fails on one in a diff
  - To A (Gemini): Delete scripts/keychain-from-env.sh, pipe release-main.sh/build-and-swap.sh/e2e-phone.ts logs through scrub-check.ts --mask (and pass only needed env vars in release-main.sh), line-buffer maskCredentials in scripts/run-step.ts, and broaden CREDENTIAL_SOURCE in scripts/scrub-check.ts for Resend/HF/Fly tokens.
  - Files (at 27b2fa5d4; follow renames): `scripts/keychain-from-env.sh`, `tools/release-main.sh`, `tools/build-and-swap.sh`, `scripts/e2e-phone.ts`, `scripts/run-step.ts`, `scripts/scrub-check.ts`, `scripts/scrub-check.test.ts`, `scripts/release.ts` …
- **`tooling.scripts.no-drift`** now **C** (Gemini C, Opus C)
  - A anchor: Every script is run by the check, a test or a documented command that the docs name correctly, and one with no caller is deleted
  - To A (Gemini): Delete retired scripts/keychain-from-env.sh, wire or document (or remove) bench-decisions.ts, icon-cases.ts, and tray-icons.ts, sync .work-on-code.json with scripts/check-scope.ts (with a test pinning them together), and note that `bun run voices` is retired.
  - To A (Opus): Delete scripts/keychain-from-env.sh and scripts/bench-decisions.ts. Name icon-cases.ts and tray-icons.ts in docs/operations.md, or delete them. Fix the tools/ row in docs/architecture.md. Generate .work-on-code.json's production/directToMain lists from isProductionFile (or add a check-scope.test.ts case that compares them), and add apps/push-relay/** and .dockerignore.
  - Files (at 27b2fa5d4; follow renames): `scripts/keychain-from-env.sh`, `scripts/bench-decisions.ts`, `scripts/icon-cases.ts`, `scripts/tray-icons.ts`, `.work-on-code.json`, `scripts/check-scope.test.ts`, `docs/architecture.md`, `docs/operations.md`
- **`tooling.scripts.one-way-to-run`** now **C** (Gemini C, Opus B)
  - A anchor: Every job has one command listed in the agent instructions, and no second script or flag set does the same job differently
  - To A (Gemini): Consolidate phone install/OTA behind one documented entry point with explicit delivery modes or mark install:phone:ota as the primary path in apps/voice/AGENTS.md, and document or retire standalone scripts (bench-decisions.ts, icon-cases.ts).
  - Files (at 27b2fa5d4; follow renames): `package.json`, `apps/voice/scripts/install-phone.ts`, `scripts/install-phone-ota.ts`, `scripts/bench-decisions.ts`, `scripts/icon-cases.ts`, `AGENTS.md`, `docs/releasing.md`, `tools/release-main.sh` …
- **`tooling.scripts.shared-helpers`** now **C** (Gemini C, Opus C)
  - A anchor: Every script uses the shared run-step, argument and workspace helpers, with none re-implemented
  - To A (Gemini): Migrate the remaining 15 scripts from raw parseArgs to scripts/script-cli.ts (parseScriptArgs/parseArgsOrThrow), route custom Bun.spawn/run helpers through core/proc or run-step where applicable, standardize temp directories on withScratchDir/testWorkspace, and tighten scripts/script-helpers.test.ts to disallow direct node:util parseArgs imports outside script-cli.ts.
  - To A (Opus): Move every script to parseScriptArgs (with usage) and drop parseArgsOrThrow, or keep one of the two. Extend script-helpers.test.ts to flag a raw node:util parseArgs import outside script-cli.ts. Add a long-running-child helper (spawn plus kill-on-exit) to core/proc or script-cli and use it in replay*.ts, question-cases.ts and e2e-demo.ts.
  - Files (at 27b2fa5d4; follow renames): `scripts/script-helpers.test.ts`, `scripts/script-cli.ts`, `apps/voice/apps/stt-bench/src/bench.ts`, `apps/voice/scripts/events.ts`, `apps/voice/scripts/install-phone.ts`, `apps/voice/scripts/symbolicate.ts`, `scripts/bench.ts`, `scripts/bench-decisions.ts` …
- `repo.simplicity.dependency-weight` now C (uncounted; keep or improve, never regress). A: Every dependency has live use that a few lines could not replace, versions are pinned once, and no package or config layer exists for a single consumer without a reason
- `tooling.simplicity.earned-tools` now C (uncounted; keep or improve, never regress). A: Every tool, flag and config file has a live user, and none remains for a retired workflow

### B-MIGRATION: 0 counted below-A criteria

No health criterion: owns behaviour findings 3 and 9 and the final migration (§8).

## Appendix B: criterion index (176 below-A + 4 new criteria → batch)

| # | Criterion | Now | Batch |
|---:|---|:---:|---|
| 1 | `addons.gating.addon-wiring` | B | B-MEMORY |
| 2 | `addons.modularity.addon-ownership` | C | B-MEMORY |
| 3 | `addons.pipeline.off-means-off` | B | B-MEMORY |
| 4 | `addons.scale.changed-periods` | D | B-MEMORY |
| 5 | `capture.gating.contract-surface` | B | B-CAPTURE |
| 6 | `capture.gating.read-performance` | F | B-CAPTURE |
| 7 | `capture.modularity.archive-adapters` | C | B-CAPTURE |
| 8 | `capture.modularity.capabilities` | C | B-CAPTURE |
| 9 | `capture.modularity.public-surface` | B | B-CAPTURE |
| 10 | `capture.modularity.source-contract` | D | B-CAPTURE |
| 11 | `capture.pipeline.safe-recopy` | B | B-CAPTURE |
| 12 | `capture.pipeline.source-shape-drift` | C | B-CAPTURE |
| 13 | `capture.reuse.normalization` | C | B-CAPTURE |
| 14 | `capture.reuse.registration` | C | B-CAPTURE |
| 15 | `capture.scale.bounded-ingest` | C | B-CAPTURE |
| 16 | `capture.scale.incremental-copies` | C | B-CAPTURE |
| 17 | `capture.scale.windowed-queries` | C | B-CAPTURE |
| 18 | `capture.structure.source-files` | C | B-CAPTURE |
| 19 | `connector.agent.tool-definitions` | C | B-CARDS |
| 20 | `connector.gating.boundary-checks` | B | B-CARDS |
| 21 | `connector.gating.registry-release` | C | B-CARDS |
| 22 | `connector.modularity.door-wire` | C | B-CARDS |
| 23 | `connector.modularity.surface-wording` | C | B-CARDS |
| 24 | `connector.reuse.capability-policy` | B | B-CARDS |
| 25 | `connector.reuse.registration-path` | B | B-CARDS |
| 26 | `connector.scale.connector-budgets` | C | B-CARDS |
| 27 | `connector.scale.server-lifetime` | B | B-CARDS |
| 28 | `connector.server.auth-at-boundary` | B | B-CARDS |
| 29 | `connector.server.input-validation` | C | B-CARDS |
| 30 | `connector.server.write-allowlist` | B | B-CARDS |
| 31 | `connector.structure.tool-files` | C | B-CARDS |
| 32 | `decisions.gating.send-path-pins` | C | B-CARDS |
| 33 | `decisions.modularity.send-door` | B | B-CARDS |
| 34 | `decisions.reuse.card-state` | C | B-CARDS |
| 35 | `decisions.scale.poll-projections` | D | B-CARDS |
| 36 | `decisions.server.answer-validation` | B | B-CARDS |
| 37 | `decisions.server.send-once` | B | B-CARDS |
| 38 | `decisions.structure.card-files` | C | B-CARDS |
| 39 | `desk.agent.content-is-data` | C | B-DESK |
| 40 | `desk.agent.spending-stops` | C | B-DESK |
| 41 | `desk.agent.turn-evals` | D | B-DESK |
| 42 | `desk.gating.lifecycle-work` | C | B-DESK |
| 43 | `desk.gating.store-zones` | C | B-DESK |
| 44 | `desk.modularity.dispatch-spine` | B | B-DESK |
| 45 | `desk.modularity.sql-ownership` | B | B-DESK |
| 46 | `desk.modularity.turn-context` | C | B-DESK |
| 47 | `desk.reuse.runtime-selection` | B | B-DESK |
| 48 | `desk.reuse.store-operations` | B | B-DESK |
| 49 | `desk.scale.card-work` | C | B-DESK |
| 50 | `desk.scale.event-retention` | C | B-DESK |
| 51 | `desk.scale.spend-thread-reads` | C | B-DESK |
| 52 | `desk.server.store-steps` | B | B-DESK |
| 53 | `desk.server.tick-recovery` | C | B-DESK |
| 54 | `desk.structure.zone-folders` | C | B-DESK |
| 55 | `foundations.gating.foundation-checks` | B | B-BASE |
| 56 | `foundations.library.record-compatibility` | C | B-BASE |
| 57 | `foundations.library.voice-shared-surface` | C | B-BASE |
| 58 | `foundations.reuse.one-helper` | C | B-BASE |
| 59 | `foundations.reuse.truth-status-parsers` | C | B-BASE |
| 60 | `foundations.scale.append-reader` | C | W1-ENGINE |
| 61 | `foundations.scale.bounded-caches` | B | B-BASE |
| 62 | `foundations.structure.file-jobs` | C | B-BASE |
| 63 | `foundations.structure.layer-homes` | C | W1-MOVE |
| 64 | `host.gating.host-boundaries` | C | B-HOST |
| 65 | `host.gating.release-safety` | C | B-HOST |
| 66 | `host.modularity.cli-io-policy` | C | B-HOST |
| 67 | `host.modularity.job-shape` | C | B-HOST |
| 68 | `host.modularity.platform-seam` | C | B-HOST |
| 69 | `host.reuse.phase-inventory` | C | B-HOST |
| 70 | `host.reuse.release-mechanism` | B | B-HOST |
| 71 | `host.scale.action-log-window` | C | B-HOST |
| 72 | `host.scale.release-work` | B | B-HOST |
| 73 | `host.server.backup-restore` | C | B-HOST |
| 74 | `host.server.job-supervision` | C | B-HOST |
| 75 | `host.structure.glossary-names` | C | B-HOST |
| 76 | `host.structure.job-folders` | C | W1-MOVE |
| 77 | `kit.frontend.navigation-owner` | C | B-APPLE |
| 78 | `kit.frontend.store-fetching` | C | B-APPLE |
| 79 | `kit.gating.wire-state` | B | B-APPLE |
| 80 | `kit.modularity.kit-responsibilities` | D | B-APPLE |
| 81 | `kit.modularity.paired-context` | C | B-APPLE |
| 82 | `kit.native.background-budget` | C | B-APPLE |
| 83 | `kit.native.calibration-knobs` | C | B-APPLE |
| 84 | `kit.native.capture-durability` | B | B-APPLE |
| 85 | `kit.reuse.wire-semantics` | C | B-APPLE |
| 86 | `kit.scale.bounded-client-state` | D | B-APPLE |
| 87 | `kit.scale.incremental-sync` | C | B-APPLE |
| 88 | `kit.structure.glossary-names` | C | B-APPLE |
| 89 | `kit.structure.target-shape` | C | B-APPLE |
| 90 | `mac.frontend.brand-tokens` | C | B-MAC |
| 91 | `mac.frontend.setup-state` | C | B-MAC |
| 92 | `mac.modularity.helper-verbs` | C | B-MAC |
| 93 | `mac.native.concurrency` | B | B-MAC |
| 94 | `mac.native.supervision` | F | B-MAC |
| 95 | `mac.structure.target-jobs` | C | B-MAC |
| 96 | `matters.gating.indexed-retirement` | F | B-MATTERS |
| 97 | `matters.gating.model-invariants` | B | B-MATTERS |
| 98 | `matters.modularity.lifecycle-home` | B | B-MATTERS |
| 99 | `matters.modularity.migration-isolation` | C | B-MATTERS |
| 100 | `matters.modularity.public-reads` | C | B-MATTERS |
| 101 | `matters.pipeline.event-write-model` | B | B-MATTERS |
| 102 | `matters.pipeline.idempotent-passes` | C | B-MATTERS |
| 103 | `matters.reuse.lifecycle-predicates` | C | B-MATTERS |
| 104 | `matters.reuse.subject-effects` | C | B-MATTERS |
| 105 | `matters.scale.bounded-passes` | D | B-MATTERS |
| 106 | `matters.scale.incremental-fold` | D | B-MATTERS |
| 107 | `matters.scale.indexed-reads` | C | B-MATTERS |
| 108 | `matters.structure.matter-files` | C | B-MATTERS |
| 109 | `memory.gating.append-deletion` | C | B-MEMORY |
| 110 | `memory.gating.pipeline-performance` | C | B-MEMORY |
| 111 | `memory.modularity.pipeline-layers` | D | B-MEMORY |
| 112 | `memory.modularity.pure-domain` | D | B-MEMORY |
| 113 | `memory.modularity.read-write-sends` | C | B-MEMORY |
| 114 | `memory.modularity.record-ownership` | C | B-MEMORY |
| 115 | `memory.pipeline.cached-reruns` | C | B-MEMORY |
| 116 | `memory.pipeline.derived-rebuildable` | C | B-MEMORY |
| 117 | `memory.reuse.canonical-folds` | C | B-MEMORY |
| 118 | `memory.reuse.identity-recipes` | C | B-MEMORY |
| 119 | `memory.scale.incremental-index` | C | B-MEMORY |
| 120 | `memory.scale.night-work` | C | B-MEMORY |
| 121 | `memory.scale.whole-reads` | B | B-MEMORY |
| 122 | `memory.structure.file-jobs` | D | W1-MOVE |
| 123 | `memory.structure.glossary-names` | C | B-MEMORY |
| 124 | `memory.structure.stage-folders` | C | W1-MOVE |
| 125 | `models.agent.calls-see-no-tools` | B | B-BASE |
| 126 | `models.agent.eval-gates` | C | B-BASE |
| 127 | `models.agent.prompts-versioned` | C | B-BASE |
| 128 | `models.agent.provider-routing` | B | B-BASE |
| 129 | `models.agent.quota-budgets` | C | B-BASE |
| 130 | `models.gating.prompt-checks` | B | B-BASE |
| 131 | `models.modularity.one-entry` | C | B-BASE |
| 132 | `phone.frontend.atomic-tokens` | F | B-APPLE |
| 133 | `phone.frontend.copy-owned-once` | D | B-APPLE |
| 134 | `phone.frontend.render-cost` | C | B-APPLE |
| 135 | `phone.frontend.view-state` | F | B-APPLE |
| 136 | `phone.gating.screen-rules` | C | B-APPLE |
| 137 | `phone.gating.visual-reuse` | B | B-APPLE |
| 138 | `phone.reuse.repeated-components` | C | B-APPLE |
| 139 | `phone.structure.feature-folders` | C | B-APPLE |
| 140 | `relay.gating.relay-tests` | B | B-RELAY |
| 141 | `relay.infra.declared-deploy` | B | B-RELAY |
| 142 | `relay.modularity.self-contained` | B | B-RELAY |
| 143 | `relay.server.bounded-state` | F | B-RELAY |
| 144 | `repo.gating.baselines-shrink` | C | W1-GATES |
| 145 | `repo.gating.check-coverage` | B | W1-GATES |
| 146 | `repo.gating.e2e-key-flows` | C | B-TOOLS-DOCS |
| 147 | `repo.gating.merge-gate` | C | W1-GATES |
| 148 | `repo.gating.privacy-scrub` | C | W1-GATES |
| 149 | `repo.gating.speed-flakiness` | B | W1-GATES |
| 150 | `repo.modularity.layer-order` | C | B-TOOLS-DOCS |
| 151 | `repo.structure.instructions-accurate` | C | B-TOOLS-DOCS |
| 152 | `repo.structure.size-cap` | B | B-MEMORY |
| 153 | `repo.structure.workspace-shape` | C | B-TOOLS-DOCS |
| 154 | `tooling.gating.tool-tests` | F | W1-GATES |
| 155 | `tooling.infra.release-rollback` | C | B-TOOLS-DOCS |
| 156 | `tooling.infra.secrets` | C | B-TOOLS-DOCS |
| 157 | `tooling.scripts.no-drift` | C | B-TOOLS-DOCS |
| 158 | `tooling.scripts.one-way-to-run` | C | B-TOOLS-DOCS |
| 159 | `tooling.scripts.shared-helpers` | C | B-TOOLS-DOCS |
| 160 | `tooling.structure.script-folders` | D | W1-GATES |
| 161 | `voice.gating.process-contract` | B | B-VOICE |
| 162 | `voice.gating.scale-retirement` | C | B-VOICE |
| 163 | `voice.modularity.connection-state` | B | B-VOICE |
| 164 | `voice.modularity.pipeline-zones` | D | B-VOICE |
| 165 | `voice.modularity.rest-boundary` | B | B-VOICE |
| 166 | `voice.pipeline.dictation-held` | B | B-VOICE |
| 167 | `voice.pipeline.paid-work-once` | C | B-VOICE |
| 168 | `voice.reuse.live-model` | C | B-VOICE |
| 169 | `voice.reuse.shared-primitives` | C | B-VOICE |
| 170 | `voice.scale.indexed-search` | C | B-VOICE |
| 171 | `voice.scale.queue-progress` | C | B-VOICE |
| 172 | `voice.scale.streamed-backup` | B | B-VOICE |
| 173 | `voice.server.access-capability` | B | B-VOICE |
| 174 | `voice.server.store-upgrades` | B | B-VOICE |
| 175 | `voice.structure.glossary-names` | C | B-VOICE |
| 176 | `voice.structure.stage-folders` | B | B-VOICE |
| N1 | `foundations.structure.wire-home` | new | W1-MOVE |
| N2 | `repo.gating.honest-fixtures` | new | W1-GATES |
| N3 | `repo.simplicity.compatibility-inventory` | new | W1-GATES |
| N4 | `mac.native.failure-visible` | new | B-MAC |
