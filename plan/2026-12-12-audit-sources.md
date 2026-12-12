# Require the evidence each audit question needs [PAUSED]

Created: 2026-12-12
Updated: 2026-12-12
Branch: audit/pilot-scope
Thread: mcp:launch:a75aa2180cc3c817f2f4eb83bc6fd50c8d4708619e931475a8290bbab52226d4
Worktree: life-audit-evidence
PRs: stacked on #3099, requires codebase-health-audit #65

## Objective
Keep all 98 selected criteria, the same grade anchors and 111 deferred IDs. Supply complete evidence for the pilot, test missing sources and quantify the effect across all areas without model calls.

## Current state
Offline replay complete. Review, landing and paid validation on hold.

## Decisions
- D1 (2026-12-12, owner) Separate the engine from the UI. Keep grading and review calls off.
- D2 (2026-12-12, agent) Use explicit cross-area files for shared implementations and separate gate tests. Include page add-on tests, event handlers, shared brand tokens and native manifests. Keep all other assets excluded.
- D3 (2026-12-12, agent) Retain open A checks wherever a complete set of files remains unproven. No mode or threshold changes.

- D4 (2026-12-12, preflight) Include add-on activation and reads, admission routes, plugin adapters and paged readers, Swift decoding and defaults, and deployment scripts. The five packets now total 526,570 estimated tokens per scorer. Compare by ID after checking the rubric, since evidence changes invalidate historical hashes.

## Open questions
Can two independent scorers reach 21 supported B decisions and 20 exact grades on the pilot? Does each selected scope still cover its owners when the code moves?

## Milestones
- [x] D1 compare packet contents under the same saved tools and 150k budget.
- [x] D2 require every input glob to match and check asset exclusions.
- [x] D3 verify no split globals and no unassigned B-or-lower source checks.

## Outcome
Pilot packets fall from six to five. All 102 source questions fit once, versus 38 split and six blocked previously. Full plan splits 194 rather than 246 questions and leaves 17 A checks across 15 criteria open. Estimated full input per scorer increases 4.4%. The saved grades do not change. No model validation.

## Debt plan
Size: medium
Risk: strict (scope changes affect grading)
Inventory: docs/health/map.json, docs/health/gates.md, scripts/gates/health-map.test.ts.
Shape: reuse source selection in the audit engine. Keep drift checks beside existing map tests.
Deletes: unrelated input for targeted questions, broad asset exclusion hiding the reference palette.
State: tracked map only. No stored audit output.
Net lines: estimate +365 / -26.
