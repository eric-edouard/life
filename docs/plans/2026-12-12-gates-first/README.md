# Gates first, review second (proposal, 12 Dec 2026)

Status: **parked.** The owner is reworking his skills first; fold this in after that rework, so nothing slips through.

## Why

Independent model review on every PR is slow and burns quota. Goal: catch as much as possible with lint and types
(ideally rules shared across all his repos), keep review only where it pays.

## What the data says

- Source: 477 Life PR debt verdicts and 548 debt issues (verdicts exist only from about 1 Dec 2026).
  Groupings: `groups-grok.md`, `groups-sonnet.md`; checked against the gates on main: `residual.md`.
- On the 34 PRs merged 11 Dec (after the big gating push), today's gates would catch about 10% of review findings,
  partly 20%, miss 70%. Two thirds of the misses are judgment. All 11 strict-path findings were missed.
- The codebase-health-audit thread confirmed: the audit does not turn findings into lint rules by itself (builders
  harden the old lint config / `.fallowrc.json` by hand); its own checks are generic; no shared rule pack exists; lint's
  ceiling is about 25 to 35% of findings, the rest is semantic.

## The plan

1. **Shared rule pack** (agent-config or `MAD-repos/standards`): generic Grit rules every repo's the old lint config points at.
   Start from Life's generic rules (silent catch, epoch date, async interval, server console) plus ISO instants
   compared as strings. Life-only rules (send doors, memory writers, connector) stay in Life.
2. **Generic checks in codebase-health-audit** (`src/static/workspace.ts`): docs must name real code (backticked
   identifiers and paths exist); hand-kept parallel lists and two-language rules must match.
3. **Life gate holes:** `ts-no-async-xOf` misses explicit return types (#3070); derive the whole-reads inventory
   instead of a hand list; a regression case id must point to an existing test (no new tests forced: the owner
   rejected "a fix must carry its test" as test bloat).
4. **Beyond syntax, before tests:** types that make the wrong code impossible (a branded instant type, a deleted-content
   type); fallow zones and import rules; a few property or fuzz tests per invariant instead of many example tests.
5. **golden-rule change:** start review only on a head with a green check; review the semantics only (ordering, races,
   edge behavior, error path after persistence, deletion and privacy, widened exemptions, old phone builds).
   Keep review on the strict track and plan review. Default track: 1 PR in 10 sampled, its findings become rules or
   debt issues, once the daily rate below stays flat for about 2 weeks.
6. **Measure:** `review-rate.py` in golden-rule (work-on-code PR #88, open, awaiting the owner's merge call) prints per
   repo, day and track what reviews still catch. Then a daily scheduled email. Read the trend from a fixed review
   process only (the 9 to 10 Dec jump came from reviewers starting to hand back Fix-now items).
