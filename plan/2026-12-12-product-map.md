# Life product map and journey coverage [IN PROGRESS]

Created: 2026-12-12
Updated: 2026-12-12
Branch: t3/mobile-e2e-testing-evaluation
Worktree: t3-79b2d73f-307c008f5e67d889

## Objective

Answer “What can I do with Life today?” by user goal, including what happens automatically,
where each outcome is available, what can go wrong and what has actually been tested.
Use the result to choose pilot release checks without slowing ordinary development.

## Current state and restart point

Resume at **agree on grouping**. Review the [proposed hierarchy](../docs/research/2026-12-12-product-discovery/index.md)
and [journey list](../docs/research/2026-12-12-product-discovery/journeys.md). The owner has not approved the seven
groups or final wording. Keep the LIFE-J identifiers stable when changing groups. Review the boundary
between decisions and delivery first. Check newer product changes against the pinned revision before publication.

Compare with [the provisional inventory](../openspec/README.md). The 13 areas and 64 journeys at
`bfcfede98` mix platforms, UI components and goals. They are comparison material only.
OpenSpec validated their structure. The local Understand Anything graphs came from that same
draft and are neither independent evidence nor a full semantic scan. The lightweight scanner
missed Kotlin. No automatic refresh or PR check exists yet.

The evidence-backed inventory, gaps and proposed hierarchy are ready for discussion.
Keep discovery read-only on production code. Leave the existing specs in place until classification.
The owner authorized substantial token use for mapping and requested no subagents. Work in the
current session, including when a tool normally delegates. Use code and synthetic fixtures only.

## Decisions

- **D01 · 2026-12-12 · Owner.** Capture, Memory and Action explain Life above the domains.
  The last name is provisional. These are ways to explain a journey, never mandatory folders.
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

## Milestones

- [x] **Discover (D01–D03).** Inventory iPhone, Watch, Android, Mac, Windows, connectors and
      background work. Trace controls, gestures, deep links, notifications, voice commands, settings,
      scheduled work and integrations to outcomes. Record the actor, trigger, prerequisites,
      success, refusal, offline and recovery paths, code references and tests. Save progress by area.
- [x] **Reconcile (D02–D03).** Compare implementation against guides, decisions, tests and
      observed behaviour on synthetic data. Account for each discovered entry point with a journey,
      an explicit exclusion or an open gap. Flag unreachable, inferred and contradictory behaviour.
      Report denominators and unknowns per surface. Never infer completeness from the journey count.
- [ ] **Agree on grouping (D01–D02).** Show the owner a proposed hierarchy, overlaps and
      representative journeys spanning several areas. Resolve the top-level wording and boundaries.
- [ ] **Publish (D03).** Replace the provisional inventory with agreed OpenSpec scenarios.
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

## Open questions

Which boundaries best fit actual user goals? Does the built-in domain view answer product
questions once populated? Decide after discovery, before building another interface.

## Outcome

Discovery and reconciliation are complete for the documented scope at `118a861c3`. The 111 observations
and 64 provisional requirements have primary assignments in a proposal with 60 journeys. See
[the comparison](../docs/research/2026-12-12-product-discovery/comparison.md) and
[verification gaps](../docs/research/2026-12-12-product-discovery/guides.md). Grouping, device verification,
publication, automation and pilot checks remain open.
