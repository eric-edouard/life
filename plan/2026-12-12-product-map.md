# Life product map and journey coverage [PAUSED]

Created: 2026-12-12
Updated: 2026-12-14
Branch: t3/mobile-e2e-testing-evaluation
Thread: b1b6e7a5-e3a4-425c-a3a4-1ee4536ed866
Worktree: t3-79b2d73f-307c008f5e67d889

## Objective

Answer “What can I do with Life today?” by user goal, including what happens automatically,
where each outcome is available, what can go wrong and what has actually been tested.
Use the result to choose pilot release checks without slowing ordinary development.

## Current state and restart point

The owner paused both schedules at 40 of 50 changes. The earlier viewer and graph
instructions no longer apply. Preserve the pilot findings and leave the
schedules paused. Product mapping and the choice of pilot E2E checks remain open.

## Decisions

- **D01 · 2026-12-12 · Owner.** Capture, Memory and Action explain Life above the domains.
  A single journey can span all three.
  For example, a message records a promise, Life remembers the agreement with its source,
  and the owner asks Life to add a task. Count the outcome once. A direct action can stand alone.
- **D02 · 2026-12-12 · Owner-approved direction.** Discover first, then group by intent.
  Try domain → capability → journey → scenario. Record platform, device, trigger, permission
  and entry point as attributes. Multiple paths can lead to one goal. Keep cross-cutting
  controls such as backup and access management easy to find without forcing a fit.
- **D03 · 2026-12-12 · Owner selected tools.** OpenSpec holds agreed behaviour.
  Understand Anything maps implementation and relationships. Derive visual views from those records.
  A source link, a test assertion and a passing run on a specific build are distinct evidence.
  Never change the expected outcome merely because the implementation changed.
- **D04 · 2026-12-12 · Owner.** Assess every change. A justified “no product impact” is a normal
  result. Preserve stable identifiers. Reorganizing domains requires a separate product decision.
  Refresh affected references and views without rewriting unrelated specifications.
- **D05 · 2026-12-12 · Agent proposal.** Use the existing local checks and review process.
  Keep simulator runs targeted during development. Reserve broad regression runs for separate
  batches and real hardware for behaviour that depends on it.
- **D06 · 2026-12-12 · Owner-approved direction.** Engineering audits own criteria and grades.
  Product mapping owns user promises, scenarios and observed results. Evaluate answer quality
  separately using expected facts and sources. Keep the three judgments independent.
  Link high-risk scenarios to relevant criteria by stable ID, test path and revision.
  A weaker grade prompts targeted review. It never changes a promise or a test result.
  Keep unrelated work independent. No shared score, mandatory link or extra run per PR.
- **D07 · 2026-12-12 · Owner.** Navigate the product map by the seven domains in the linked index.
  Use Capture, Memory and Action to explain Life across them. Give each journey one primary home
  and link other paths to its stable ID. This decision covers the map only. It leaves the app's
  tabs and the review of individual product promises unchanged.

- **D08 · 2026-12-12 · Agent.** Automate change detection, consistency checks and rendering locally.
  The agent already implementing the change judges meaning. The existing reviewer checks that judgment.
  No extra model calls, network dependency, simulator, scheduled job or automatic spec rewrites in a hook.
- **D09 · 2026-12-12 · Agent.** Start with advisory impact reports and measure them before enforcing
  objective failures. File matches are leads. Missing links cannot rule out a new feature.

- **D10 · 2026-12-12 · Agent.** A local comparison of `5f1589c7` to its parent found 30 app
  files changed and zero matches to the published evidence paths. Include this type-only change
  as a control. Unlinked files need consideration even when the final answer is no impact.

- **D11 · 2026-12-12 · Agent after Gemini review.** Separate offline branch previews from
  PR assessment. The hook cannot see the PR body. Check the reasoning before review, while
  changes are still easy. Exempt routine work outside product scope from manual explanations.
- **D12 · 2026-12-12 · Agent after Gemini review.** Refresh on demand through one open command.
  Dropped checkout and merge hooks because they affect every worktree and cannot keep old HTML
  copies current. Display the snapshot revision so readers can tell what they opened.

- **D13 · 2026-12-12 · Owner.** Reopen publication quality before enforcing maintenance.
  Keep agreed requirements in OpenSpec. Show typical ordered actions separately from conditions.
  Derive structural relationships from source. Use stable journey IDs to navigate between views.
  Check actual rendered views with an independent reviewer and iterate on weaknesses.

- **D14 · 2026-12-12 · Owner.** Isolate mapping until the views are satisfactory. Leave the shared branch,
  rename work, hooks and PR process alone. Revisit enforcement separately after map review.

- **D15 · 2026-12-12 · Owner.** Prefer standard tools. Compare native analyses with the earlier
  projection at `dc34ee556`. Keep only the optional OpenSpec reader for coverage and evidence.
  The reader may consume native layers but must never write a graph.

## Map quality

- [x] Verify both tools against their upstream workflows and exercise a disposable change.
- [x] Replace the evidence-only architecture, add process steps and tours, preserve linked checks.
- [x] Review rendered views for discovery, flow clarity, traceability and honesty. Fix and recheck.

- [x] Run independent native domain extraction and scan with tests and docs.
- [x] Complete 190 native analysis batches, review links and assign layers.
- [ ] Validate native output, compare the domain views and inspect the dashboard.
- [x] Remove duplicate graph writers and verify the optional reader in isolation.

## Advisory pilot · 2026-12-13

**D16 · Owner approved.** Supersedes the proposed hook and trailer rollout below.
Ship a silent pilot covering 30–50 landed changes including PRs and direct pushes.
No hooks, required PR text, merge changes, automatic spec writes or CI. Review the plan with Gemini.

**D17 · Agent.** Keep the existing reader and native graphs. A local Bun report walks first-parent
commits in order, compares each to its first parent, indexes evidence at both ends and retains
unlinked paths. A path hit only suggests a journey. The agent checks actual changes against
the intended outcomes, including no-hit diffs. Test rename, deletion, unseen behavior, mixed
changes, reverts, empty ranges, invalid history and a real replay. Check OpenSpec and guide separately.

**D18 · Agent.** Run a fresh nightly T3 assessment off the merge path with a durable local
cursor and per-revision findings. Start with 32 recent changes. Check missed journeys, needless
edits, duration and model usage where available. Propose minimal amendments, including no change.
Use a dedicated local checkout for native refresh, preserve the last good graphs, run the official
incremental skill and refresh domain after relevant changes. Batch full rebuilds separately.
Never advance a graph revision by hand. Keep failed work retryable. Show how to inspect and stop.
Only consider enforcement after reviewing measured results separately.

**D19 · Owner · 2026-12-13.** Use OpenSpec list/show, strict validation and native
proposal, verification and archive workflows for intentional behavior changes. Use
Understand Anything’s understand-diff for focused impact, understand for incremental
or full analysis and understand-domain for flows. No custom graph writer, classifier
or spec merger. Life only joins evidence links to changed paths and records review progress.

**D20 · 2026-12-13 · Gemini audit accepted.** Use a private standalone clone, a durable
per-commit record and bounded nightly review. Share the evidence reader. Recognize changes
already amended and deduplicate open suggestions. Separate weekly native analysis because
over 30 structural changes trigger full analysis. See [operations](../openspec/maintenance.md)
for retry, review limits and trial criteria. No custom graph or live checkout writes.

## Earlier enforcement proposal (deferred, not pilot instructions)

**Success.** Every supported PR and direct push to main gets an assessment of its net effect.
An internal change can land with zero catalog edits. A user-visible change reaches the smallest
relevant set of scenarios, the search page and both graphs. No generated files enter git.

### Change decisions

The implementing agent reads the actual diff, including unlinked additions, prompts, defaults,
permissions and background work. Ask what a person can now do, see, lose or recover on each surface.
Follow shared behavior into other journeys. Record one short reason per distinct effect in the PR body
under `Product impact`. Use the same `Product-impact: <effect> <IDs if known> | <reason>` lines
as commit trailers for direct changes that need judgment. For example,
`Product-impact: none | Renamed internal types without changing the wire format`.
Use none, evidence, repair, change, add or retire. Require live ID references for evidence, repair,
change and add, and an explicit retirement for retire. Include the assessed head in the PR section.
Flag a stale assessment when the head changes. Refresh it with the existing review. The agent proposes edits in the same change. The reviewer checks the reasoning against the diff.

| Effect                      | Smallest appropriate change                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- |
| No observable change        | Give a reason. Leave the map alone. Automatically explain changes wholly outside M2 scope.                      |
| File move or stronger proof | Update evidence only. Preserve dated runs and their original revisions.                                         |
| Regression repaired         | Preserve the promise. Link the regression case. A test file alone proves no run.                                |
| Changed behavior            | Amend only the affected conditions, platforms or outcomes under existing IDs.                                   |
| New outcome                 | Look for an existing goal first. Allocate a fresh ID only for a distinct goal.                                  |
| Removed outcome             | Record the ID, reason and successor if any in a retirement list. Remove live references and never reuse the ID. |

Mixed changes may need several rows. If intent is uncertain, flag the specific discrepancy in review.
Never turn accidental behavior into a requirement. Keep regrouping separate. No owner review queue.

### Delivery and proof

- [ ] **M1 · One reader (D03, D08).** Extract the catalog reader from
      [the generator](../scripts/gen/product-map.mjs). Accept an explicit Git tree or local preview.
      Use TypeScript for the reader and reporter with the existing script argument and Git helpers.
      Preserve dependency-light local generation and test it in a fresh checkout.
      Keep one source of truth in OpenSpec. Validate unique active and retired IDs, exact evidence pairs,
      scenarios, repository-relative tracked targets, examples and cross-links. Validate dated evidence
      against its record, not the latest test names. Derive counts in the index or check them for drift.
      Run strict OpenSpec validation on spec edits during authoring. Keep the hook self-contained.
- [ ] **M2 · Explain the diff (D04, D09).** Build a local read-only report from base and candidate
      trees. Compare paths on both sides including deletes and renames. Index source and test references
      in both catalogs. Report impacted IDs and why, unmatched product paths, actual spec/evidence changes
      and assessment gaps. Reuse [production scope](../scripts/gates/check-scope.ts) plus catalog,
      `docs/use/**`, `docs/product.md` and linked paths on either side. Automatically explain diffs
      wholly outside that scope without a trailer or PR section. An unlinked production path stays in
      scope. Include a staged preview.
      Keep reports in command output. No per-change files in the repo.
- [ ] **M3 · Wire both routes (D08, D09, D11).** Put the reviewer rule in [AGENTS.md](../AGENTS.md)
      and the author step in [the builder guide](../docs/builders.md). Align the direct-to-main list
      in `.work-on-code.json` with `openspec/**`. Run the report before requesting review. Surface
      missing or stale assessments early in the existing pre-land check-only run.
  - In [pre-push](../.githooks/pre-push), outside the cached check, preserve stdin for tracing.
    Skip tags and deletes. For every new or updated non-main branch, including force-pushed
    rebases, preview the full diff from the merge base of local `origin/main` and the proposed tip.
    Never fetch or warn about missing PR text or trailers on this route.
  - For direct main pushes compare the remote old object to the proposed tip. Check each
    in-scope commit’s trailers and the net effect. Never let one reason cover unrelated commits.
    Report missing bases as unknown. Document how bypassing local hooks limits coverage.
  - In [the merge door](../scripts/doors/merge-pr.ts) compare the fetched base to the prospective
    merged tree for check-only and actual merges, including non-production PRs. Read the PR body,
    rerun on changed heads or bases and preserve existing gates. Never execute candidate code
    to inspect a tree. Warnings explain the next action and do not stop a merge during the trial.
- [ ] **M4 · Refresh views (D03, D04, D12).** Extend the generator with `--open` to rebuild
      from local HEAD before opening. Use `--staged` for a distinct preview of the index.
      Show the revision or preview label and rebuild command in the footer. Standalone HTML is
      a snapshot. Sync the checkout and reopen through the command for remote changes.
      Keep native analysis independent and opt-in. Validate the reader output separately.
      Preserve unrelated analyses and the last good generation on failure. Report stale output
      and recovery steps. Never present a local build as a confirmed push.
- [ ] **M5 · Prove and roll out (D09).** Use synthetic Git repositories and stub PR input, no live
      refs or owner data. Replay the cases below. Observe the first ten real changes including both
      routes, compare warnings with actual diffs and record misses, false alarms and added latency.
      Target under one second p95 locally. If slow or noisy, keep advisory and fix the cause.
      Only after review promote reproducible catalog corruption or broken current links to a failure.
      Keep semantic hints advisory. Revert the hook and door calls independently if needed.

| Exercise                                                       | Required result                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Internal rename, unrelated docs, edit then revert              | No promise churn. Move only a referenced path when needed.                                        |
| New unlinked feature, shared file, changed restriction         | Surface unknown paths and all affected IDs. A changed rule appears once in each applicable view.  |
| Regression fix, historical run, removed journey                | Preserve the original promise and dated proof. Reject reuse and stale example links.              |
| Two branches add the same ID, stale base, dirty checkout       | Detect the collision on the combined tree. Ignore unstaged files. Recheck the new base.           |
| New branch, later fix, force-pushed rebase                     | Preview the entire PR each time without asking for trailers. Flag stale PR text at check-only.    |
| Routine tooling change, mixed tooling and production diff      | Explain the first automatically. Require judgment for the second.                                 |
| Cached check, multi-commit direct push, skipped or failed push | Assess the exact range despite cache. Surface bypass limits. Never claim success before delivery. |
| Broken link, interrupted build, unrelated graph                | Explain the failure, leave prior files intact and demonstrate recovery.                           |

## Open questions

The trial determines which warnings are useful and whether structural errors are ready to block.
New E2E checks and release policy remain separate milestones.

## Milestones

- [x] **Discover (D01–D03).** Inventory iPhone, Watch, Android, Mac, Windows, connectors and
      background work. Trace controls, gestures, deep links, notifications, voice commands, settings,
      scheduled work and integrations to outcomes. Record the actor, trigger, prerequisites,
      success, refusal, offline and recovery paths, code references and tests. Save progress by area.
- [x] **Reconcile (D02–D03).** Compare implementation against guides, decisions, tests and
      observed behaviour on synthetic data. Account for each discovered entry point with a journey,
      an explicit exclusion or an open gap. Flag unreachable, inferred and contradictory behaviour.
      Report denominators and unknowns per surface. Never infer completeness from the journey count.
- [x] **Agree on grouping (D01–D02, D07).** Use seven domains for navigation and three concepts for explanation.
- [x] **Publish (D03).** Replace the provisional inventory with agreed OpenSpec scenarios.
      Link stable identifiers to source and test evidence. Rebuild the graphs from a clean checkout
      and check that a person can find a capability, its paths, restrictions and verification status.
- [x] **Maintain (D16–D17).** Join first-parent changes to evidence on both revisions.
- [x] **Check drift (D18–D20).** Activate nightly advisory assessment and separate native refresh.
- [ ] **Choose pilot checks (D05).** Prioritize high-consequence and common journeys.
      Measure duration and first-attempt failures before requiring a release pass. Recheck the
      nightly Mac job and release gate. The initial inspection found no loaded nightly job and
      no requirement for a passing phone run on the release commit.

## Views

OpenSpec holds conditions and outcomes. The path guide gives example actions in order.
The native Domain tab shows examples inferred from code. The standalone scan produced five domains,
ten flows and thirty source-linked steps. It covered phone pairing, transcription and decision cards.
Backup recovery and uncertain sends still need the catalog. The optional reader relates explicit
OpenSpec references to native structural layers by file path.

At `dc34ee556` the standard scan covered 4,107 paths including all 489 files in the earlier
focused graph. Ten layers have 74 named groups. The tour follows 34 files in 11 steps.
Swift package imports expand to many files. Treat an import as a dependency, never proof of a
runtime call. The map did not discover the specific iOS decision request crossing into the server.
Use the scenario and evidence notes to trace that boundary. The reader worked with no graph
and left both saved graphs byte-for-byte unchanged in a fixture.

### Earlier prototype checks at `dc34ee556`

The first independent review found illegible overview labels, isolated phone files, vague evidence
and a story that opened on its last action. The guide now starts stories at capture, highlights the
current action, separates recovery cases and names related iOS methods. Native canvas zoom
remains a viewer limitation. The matrix lets a reader trace the links without zooming.

The second review found missed exceptions, incomplete drill-down and unrelated mobile files.
Explicit scenario labels now identify limits on 50 journeys. Ten show a gap. Matrix cells list
the matching files for either implementation or checks. The focused phone layer went from
475 to 123 files and includes the iOS decision request across the connector boundary.

Exercised a disposable OpenSpec change, validated both graph schemas and all seven current specs,
selected all 60 journeys and tested the populated matrix cells. The generator refused an unrelated
graph and a duplicate route in a fixture. No device test results are inferred from these checks.
No publication, workflow enforcement, hook or merge change is part of this local iteration.

## Outcome

Discovery and reconciliation are complete for the documented scope at `118a861c3`. The 111 observations
and 64 provisional requirements have primary assignments in the map of 60 journeys. See
[the comparison](../docs/research/2026-12-12-product-discovery/comparison.md) and
[verification gaps](../docs/research/2026-12-12-product-discovery/guides.md). Device verification,
pilot checks and enforcement remain open.

The 32-commit replay from `553a60e7a` to `d51155a3e` selected 15 changes for review,
including five without direct evidence matches. Two had catalog edits. The report took
1.5 seconds locally excluding model review. These are routing counts, not accuracy results.

Gemini reviewed the pilot plan. Tests cover linked moves, unlinked prompts, irrelevant plans,
mixed changes, reverts, dirty state and invalid ranges. A fresh checkout passed strict validation
of seven domains and generated 60 journeys with 274 linked files. Two local T3 schedules are
enabled for 01:50 daily review and 02:15 Sunday refresh (Bangkok). Execution and snapshot
publication are separate from scheduling. The earlier local graphs are stale until refresh.
