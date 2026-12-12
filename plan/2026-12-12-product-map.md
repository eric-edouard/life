# Life product map and journey coverage [REVIEWING]

Created: 2026-12-12
Updated: 2026-12-12
Branch: t3/mobile-e2e-testing-evaluation
Thread: b1b6e7a5-e3a4-425c-a3a4-1ee4536ed866
Worktree: t3-79b2d73f-307c008f5e67d889

## Objective

Answer “What can I do with Life today?” by user goal, including what happens automatically,
where each outcome is available, what can go wrong and what has actually been tested.
Use the result to choose pilot release checks without slowing ordinary development.

## Current state and restart point

Resume at **maintenance**. The [published inventory](../openspec/README.md) holds 60 journeys
and 161 scenarios in seven domains. The old 13-area draft at `bfcfede98` remains comparison material.
Both Understand Anything graphs and the local search page derive from the specs and evidence.
Maintenance is planned below. No automatic refresh or PR check exists yet. Start with M1.

Keep product mapping read-only on production code.
The owner authorized substantial token use for mapping and Gemini reviews only. Keep builds in this thread. Use code and synthetic fixtures only.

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

## Automatic maintenance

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

| Effect | Smallest appropriate change |
| --- | --- |
| No observable change | Give a reason. Leave the map alone. Only known plan-only paths get an automatic explanation. |
| File move or stronger proof | Update evidence only. Preserve dated runs and their original revisions. |
| Regression repaired | Preserve the promise. Link the regression case. A test file alone proves no run. |
| Changed behavior | Amend only the affected conditions, platforms or outcomes under existing IDs. |
| New outcome | Look for an existing goal first. Allocate a fresh ID only for a distinct goal. |
| Removed outcome | Record the ID, reason and successor if any in a retirement list. Remove live references and never reuse the ID. |

Mixed changes may need several rows. If intent is uncertain, flag the specific discrepancy in review.
Never turn accidental behavior into a requirement. Keep regrouping separate. No owner review queue.

### Delivery and proof

- [ ] **M1 · One reader (D03, D08).** Extract the catalog reader from
  [the generator](../scripts/gen/product-map.mjs). Accept an explicit Git tree or local preview.
  Keep one source of truth in OpenSpec. Validate unique active and retired IDs, exact evidence pairs,
  scenarios, repository-relative tracked targets, examples and cross-links. Validate dated evidence
  against its record, not the latest test names. Derive counts in the index or check them for drift.
  Run strict OpenSpec validation on spec edits during authoring. Keep the hook self-contained.
- [ ] **M2 · Explain the diff (D04, D09).** Build a local read-only report from base and candidate
  trees. Compare paths on both sides including deletes and renames. Index source and test references
  in both catalogs. Report impacted IDs and why, unmatched product paths, actual spec/evidence changes
  and assessment gaps. Reuse [production scope](../scripts/gates/check-scope.ts) plus catalog,
  product guides and linked paths. Never infer no impact from an empty match. Include a staged preview.
  Keep reports in command output. No per-change files in the repo.
- [ ] **M3 · Wire both routes (D08, D09).** Document the agent step in the builder guide and review
  instructions. Run the report in [pre-push](../.githooks/pre-push) outside the cached check,
  preserving stdin for tracing. Use the remote old and proposed new objects for each main update.
  Handle new branches against the merge base with locally known main, skip deleted refs and tags,
  and report missing bases explicitly. For direct pushes evaluate each commit’s trailers and the net diff. Never let one reason cover unrelated commits.
  In [the merge door](../scripts/doors/merge-pr.ts) compare the fetched base to the prospective
  merged tree, including check-only and non-production PRs. Use the PR body, rerun on changed
  heads or bases, preserve existing gates. Never execute candidate code to inspect a tree.
  A missing assessment warns with the exact next action. Explain when a route bypasses local hooks.
- [ ] **M4 · Refresh views (D03, D04).** Give the local open command one rebuild step before it
  opens the page. Use post-merge and post-checkout hooks to refresh existing map outputs on
  relevant local updates. Opening an old standalone HTML copy cannot refresh it. Label the revision and distinguish a staged preview.
  Rebuild ignored outputs together, validate before replacing, preserve unrelated analyses and
  the last good generation on failure. Clearly report a stale view and the rebuild command.
  A rejected push must never be presented as published. Remote changes become visible on local sync.
- [ ] **M5 · Prove and roll out (D09).** Use synthetic Git repositories and stub PR input, no live
  refs or owner data. Replay the cases below. Observe the first ten real changes including both
  routes, compare warnings with actual diffs and record misses, false alarms and added latency.
  Target under one second p95 locally. If slow or noisy, keep advisory and fix the cause.
  Only after review promote reproducible catalog corruption or broken current links to a failure.
  Keep semantic hints advisory. Revert the hook and door calls independently if needed.

| Exercise | Required result |
| --- | --- |
| Internal rename, unrelated docs, edit then revert | No promise churn. Move only a referenced path when needed. |
| New unlinked feature, shared file, changed restriction | Surface unknown paths and all affected IDs. A changed rule appears once in each applicable view. |
| Regression fix, historical run, removed journey | Preserve the original promise and dated proof. Reject reuse and stale example links. |
| Two branches add the same ID, stale base, dirty checkout | Detect the collision on the combined tree. Ignore unstaged files. Recheck the new base. |
| Cached check, multi-commit direct push, skipped or failed push | Assess the exact range despite cache. Surface bypass limits. Never claim success before delivery. |
| Broken link, interrupted build, unrelated graph | Explain the failure, leave prior files intact and demonstrate recovery. |

## Open questions

The trial determines which warnings are useful and whether structural errors are ready to block.
Scheduled drift review, new E2E checks and release policy remain separate milestones.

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
- [ ] **Maintain (D04).** Assess each PR and direct change against affected journeys.
      A refactor can move evidence alone. A bug fix restores the existing promise and adds a
      regression case. A changed promise updates the smallest affected scenario. Add a journey
      only for a distinct outcome. Record removals explicitly. Review the assessment with the diff.
      Validate identifiers, references and specs locally. Check that a no-impact change produces
      no catalog edits and a changed rule reaches every affected view without duplicate journeys.
- [ ] **Check drift (D04–D05).** Trial nightly review of changed areas and weekly deeper
      reconciliation. Report discrepancies with evidence. Never let a periodic job reorganize the map.
- [ ] **Choose pilot checks (D05).** Prioritize high-consequence and common journeys.
      Measure duration and first-attempt failures before requiring a release pass. Recheck the
      nightly Mac job and release gate. The initial inspection found no loaded nightly job and
      no requirement for a passing phone run on the release commit.

## Views

Understand Anything groups journeys by domain and orders cases within each journey.
The local search page adds cross-domain examples, evidence links and historical run details.
A scenario is an alternative condition, not a mandatory next step.

## Outcome

Discovery and reconciliation are complete for the documented scope at `118a861c3`. The 111 observations
and 64 provisional requirements have primary assignments in the map of 60 journeys. See
[the comparison](../docs/research/2026-12-12-product-discovery/comparison.md) and
[verification gaps](../docs/research/2026-12-12-product-discovery/guides.md). Device verification,
automation and pilot checks remain open.
