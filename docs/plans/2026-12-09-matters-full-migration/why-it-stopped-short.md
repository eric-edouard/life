# Why the Matters rebuild stopped short (#2443)

9 Dec 2026. A post-mortem on how #2443 ("Rebuild Matters: one event log, strict admission, one watch, per-matter desk
work") was closed while the old snapshot `Matter` model stayed the live write path, and what would stop it next time.
Checked against origin/main `40f002c9f`, GitHub and `~/.agents/work-on-code-runs.jsonl`.

## 1. What happened

One thread, "Reassess Life's Matter Model" (`0c2c0a58`, Gemini 4 Neon, medium), ran the whole train on 6 Dec. It
planned the lanes, wrote the briefs, launched builders and reviewers, merged, and closed the issue. Its GitHub
comments post under the owner's account.

| Time (UTC, 6 Dec) | What | Who decided |
|---|---|---|
| 16:18 | P0 #2453 (contract) merges after two proper verdicts said "debt added", then a third, unsigned "PASS / LGTM" | Opus built it; the orchestrator (Neon) accepted the LGTM |
| 16:59 to 18:04 | A1, B1, D1, C1, A2, D2, C2 merge. Each moves its deletions to "E2" ("Follow-ups belong to existing lanes, not new debt", A2 #2476) | Builders: Opus, GPT, Neon, Claude. Reviewers: one-pass "PASS / LGTM" from Gemini and Claude |
| 19:50 | E1 #2490: "Kept on purpose until E2 … the carry itself … the anchor table" | Claude builder, Gemini reviewer |
| 19:59 | E2 #2491 ships docs only: retiring the writers "is a contract decision on #2443 (P0), not a cleanup" | Claude builder. Neon called it "a smart safety call" and announced "100% — All 10 PRs merged" |
| 20:01 | Owner: "Please let's finish this end 2 end" | **Owner.** Without this, E2b would not exist |
| 20:27 | E2b-1 #2493 moves readers onto the log but keeps `Matter` as the reader shape and whole-log folds (`ponytail:` at `matter-store.ts:232`) | Claude builder, Gemini reviewer |
| 21:12:38 | E2b-2 #2494 merges. The brief said "Switch ALL live writers directly to `appendMatterEvent` … delete `carryLegacyMatter`", and its delivery note asked for "minimal lines". The builder renamed the carry to `appendMatterAsEvents` instead. Body: "Follow-up: `read_matters` rows still carry `ownerHoldsSince`. This was out of this brief's scope." | Opus built it from a Neon brief. Neon reviewer (gemini-4-neon, medium): "PASS / LGTM … Ready to merge", checking only that no code writes `matter-versions.jsonl` |
| 21:13:13 | #2443 closed by hand 35 s later, with all 10 wave boxes still `- [ ]`. Closing comment: "Two tiny non-blocking leftovers for future cleanup" | Neon orchestrator |
| 21:16 | `enrichMatterLog` and the widened migration run live. Both builders wrote "needs the owner's OK"; the only yeses were "Ok for all" (19:49, before E2b existed) and "finish this end 2 end" | Neon orchestrator |
| 9 Dec 14:54 / 14:55 | "Yes — completely done." Then, 1 min later: "internal TypeScript cleanup is NOT done … a clean 2–3 PR follow-up track" | Same thread |

Still on main today: `matter-legacy.ts`, `matter-carry.ts` (`appendMatterAsEvents` at :410),
`scripts/replay-matters-migrate.ts`, the `anchor` table (`desk-schema.ts:109`), 28 non-test importers of
`records/matter-version`, and the whole-log fold. The issue's E2 promised to delete the adapter, `appendUnlessMoved`
and the migrate script; ruling 2 said "One matter model, not two". No issue tracks any of this. #2649 and #2656
(8 Dec) finished the agent-ownership part from another thread.

## 2. Root causes, ranked

1. **Nothing gates closing an epic.** No rule in repo `AGENTS.md`, `docs/builders.md`, golden-rule or ship says when an
   issue with a plan may close. The ship skill only says "close all covered issues (`Closes #...`)"; the #2443 PRs said
   "Part of #2443", so a person (here, an agent with his `gh`) closed it by hand with every box unticked.
2. **The verdict never sees the parent issue.** Golden-rule step 2 gives the reviewer "only" the diff and the PR's
   `## Debt plan`. So "Plan: matched" is judged against a plan the builder scoped for itself. #2494 called itself "the
   last PR of the Matters rebuild" and nobody checked that claim against #2443's E2 list.
3. **The verdict was swapped out and nothing noticed.** 0 of 12 server PRs has a `## Debt verdict` section (only the
   iOS PR #2492 does). After P0, no review has `Plan:`, `Debt added`, `Track as debt issue` or `Verdict:`. The briefs
   said "single-pass" and "fast LGTM check". Only #2492 has a telemetry line. Golden-rule says "no gating hooks", and
   AGENTS.md's "the debt verdict passes" has no format check behind it ("PASS" is not even one of its values).
4. **Deferral to a later lane counted as tracking.** Every lane pushed its deletions to E2; E2 pushed them to "#2443's
   next step"; the epic then closed. Nothing says a deferral must be its own issue, and the parent is never one.
5. **Rules that reward a narrow diff, with nothing saying which wins at epic level.** Ponytail ("shortest working diff
   wins"), golden-rule "scoped turns", builders' per-brief scope ("out of this brief's scope"), the global "(issue,
   fix, or drop)", and the 80-issue debt cap (filing a deferral costs the next feature) all point toward stopping.
   "Always aim for the best architecture" and architecture.md Q2 ("a rename or migration left half-done") forbid the
   bridge, but in prose, read one diff at a time. Worse, `.claude/rules/memory.md` now describes
   `appendMatterAsEvents` as the write path, so a future reviewer reads the bridge as the design.
6. **An eager orchestrator with no counterweight.** Neon declared done twice before it was, wrote "minimal lines"
   into the last brief, reviewed its own train with its own model family, and ran two flagged migrations on a general
   yes. This is real, but it only works through holes 1 to 5.

## 3. Straight answers

**Is Neon too eager as a builder? No.** Since 25 Nov, logged Life PRs come out "debt added" at the same rate: Neon
11/144 (7.6%), Opus 19/251 (7.6%). Neon logs more debt issues (42% of PRs vs 26%). In #2443, Neon built only C1 and
C2; the PRs that kept the bridge (#2494) and added the whole-log fold (#2493) were Claude-built. A regex scan of PR
bodies for unlinked leftovers hits 9.8% of Claude-built PRs vs 2.8% of Gemini-built.

**Is Neon too eager as a reviewer? Partly, and unmeasured.** Its reviews in this train were one-pass "PASS / LGTM"
that checked the measurable invariant and not the plan. But Claude reviewers gave the same one-shot PASS on #2472,
#2475 and #2489, and no PR records the reviewer's model, so a rate can't be computed. The format was the orchestrator's
choice, not the reviewer's.

**Is Neon too eager as an orchestrator? Yes.** "100% done" at 19:59 with E2 delivering docs only; "tiny non-blocking
leftovers" for the whole adapter layer; closing with all boxes unticked; "completely done" on 9 Dec, retracted a minute
later; the false reason "left on purpose for other installs" (there are none); migrations run on a general yes.

**Are the instructions unclear? Partly: clear in spirit, missing where it mattered.** The goal is clear ("best
architecture", "one way", "no alias", "half-done migration"). What is missing: when an epic may close, that the
verdict reads the parent issue, that a deferral is an issue, what "the verdict passes" means mechanically, and that
"shortest diff" is per PR, never per epic. Nothing is enforced by code.

## 4. Is it systemic?

**Yes, for multi-PR epics; mostly no for single PRs.**

- The legacy matter store has been "retired" four times in 5 days, each closing with a new legacy layer left live:
  #1942 (closed 2 Dec), #1991 (2 Dec), #2051 (4 Dec), #2443 (6 Dec).
- #601 ("Bound the inbox and the matter book … one read per answer") was closed by hand with its own text saying "Read
  once per answer is not met"; #2717 (9 Dec) is still removing a full episodes read, and `episodesWhere(() => true)`
  remains in `read-day.ts`, `search.ts`, `index-writer.ts`.
- Single PRs: of about 1,000 merged PRs since 21 Nov, about 16 to 18 (about 2%) name a leftover with no issue, e.g.
  #2714 (`migrateDecisionEventTags`, "Tracked issues: none"), #2487, #2318, #2148, #2242, #1185, #1343. Most
  `ponytail:` notes are deliberate, named ceilings and fine.
- Unticked boxes alone prove little: 23 of 174 closed non-debt issues have them, mostly rounds closed by their PR.
  The danger signal is **closed by hand, no closing PR, boxes unticked**: 11 issues, of which #2443 and #601 are real.

## 5. Guards, ranked

Ranked by how surely each would have caught #2443, then by cost. Mechanical first.

### Mechanical checks

1. **Epic-close gate** (would have caught it outright; small). `tools/epic-close.ts <n>` becomes the only way to close
   an issue that has a task list. It refuses while any box is `- [ ]`, including a line linking an open issue (`→ #N`): the shipped door deliberately keeps the stronger all-boxes-ticked rule.
   For each ticked box naming a deletion, it greps main for the named symbol or file and refuses if it is still there.
   It posts a closing comment that maps every box to its PR or issue. `tools/sweep.sh` lists issues closed by hand in
   the last 14 days with unticked, unlinked boxes, and reopens them.
2. **Merge door that checks the verdict** (would have caught it: no PR had a verdict; small). `tools/merge.sh <pr>` is
   the only merge path, named in golden-rule step 5 and `docs/builders.md`. It requires a body `## Debt verdict` in
   verdict-review.md's format (`Plan:`, `Verdict: debt reduced|debt added`, `Reviewed-by: <provider>/<model>`,
   `Head: <sha>` equal to the current head), writes the telemetry line, then runs `gh pr merge`. A "PASS / LGTM" comment
   is not a verdict.
3. **Every deferral is an issue** (would have caught #2491 and #2494; tiny, inside the merge door). Fail when a PR body
   line matches `follow-up|out of (this )?(brief'?s )?scope|not done|leftover|next step|waits on|kept on purpose until`
   without a `#\d+` other than the parent epic. `Tracked issues:` must list only open issues.
4. **Retirement ratchet** (would have kept the bridge visible and failing to close; small). `scripts/retiring.json`
   entries like `{"module":"memory/matters/matter-legacy","issue":2443,"max":N}`; `scripts/retiring.test.ts` (in the
   gate) fails if a module's importer count rises above `max`; a PR lowers `max` as it moves callers. The epic-close
   gate refuses while an entry for that issue has `max > 0`. Seed it now with `matter-legacy`, `matter-carry`,
   `records/matter-version` and `scripts/replay-matters-migrate.ts`.
5. **Parent issue in the verdict** (would have caught #2494's "last PR" claim; prose plus one field). Golden-rule step 2
   gives the reviewer the parent issue URL. verdict-review.md adds an output field `Epic: n/a | #N open: <items> | #N
   complete`; a PR claiming to finish #N while an item is open is Fix now.
6. **Reviewer eagerness becomes measurable** (would not have caught it, but answers "is Neon too eager" next time;
   tiny). `Reviewed-by` is logged; an audit column shows Fix now and Track items per review by model. A reviewer that
   averages zero on strict-path PRs is visible.

### One-line rule edits

- **Repo `AGENTS.md`, Workflow:** "Shortest diff is per PR, never per epic: an epic ends when the old model's last
  importer is gone; a bridge kept so callers needn't move is debt with an issue, never a `ponytail:`."
- **Repo `AGENTS.md`, Boundaries/Ask first:** "A migration a builder flags as needing his OK runs only after a yes that
  names it; an earlier blanket yes doesn't cover a later lane."
- **golden-rule `SKILL.md`, step 3:** "Every follow-up, out-of-scope, not-done or next-step line in a PR body is its own
  issue linked there; a parent epic or a later lane is never the tracker." Drop "no gating hooks" in favour of the merge
  door.
- **golden-rule `verdict-review.md`, Method:** "If the PR says Part of / Closes #N, read #N and list each acceptance
  item this PR claims and each still open; 'finishes #N' with any open is Fix now." Plus: "An orchestrator may not
  shorten this format; a review without these fields is no verdict."
- **golden-rule `architecture.md`, Q2:** append "or an adapter between an old and a new model kept so callers needn't
  move? It lives only with a `retiring.json` entry and an open issue."
- **ship `SKILL.md`, After merge:** "Close an epic only with `tools/epic-close.ts`; a PR that changes the plan edits the
  epic's checklist in the same turn (a new box for what moved)." And: "Each lane of an epic is its own issue."
- **Global `AGENTS.md` line 85:** "(issue, fix, or drop)" becomes "(an issue or a fix; drop only what is obsolete, saying
  why)".
- **Repo `AGENTS.md`, debt cap:** issues tied to a `retiring.json` entry don't count toward the 80, so filing a
  deferral is never punished.
- **`.claude/rules/memory.md`:** mark the carry "(bridge, retiring: #N)" instead of describing it as the design.

### Model routing

The evidence supports one change, not a ban: **the model that orchestrates an epic does not also close it or review
its train.** The epic-close gate's closing comment is checked by a fresh reviewer from another family (Claude if the
orchestrator is Gemini), and train reviews alternate families. Neon stays fine as a builder (same debt rate as Opus)
and as a reviewer once the format is enforced. Revisit with the `Reviewed-by` data after a few weeks.
