# A case main already holds is picked without a coordinator [REVIEWING]

Created: 2026-12-21
Branch: promoter-held-cases
Work-Outcome: held-cases-recheck | reliability | developer_tooling

## Why

A regression case goes live in the owner's data repo when its main commit lands. Every older pinned batch then fails the
cases gate, although main already holds the test. Batch 9db7ca48 spent three of six coordinator rounds on exactly
that: each "repair" only named a commit main already had. Since #4285 the cases gate prints that commit itself
(`; main already names it there since <sha>: this checkout lacks that commit`).

## Goal

When a candidate's local private checks fail on the cases gate alone, and every problem line carries that hint, the
promoter records those commits as the batch's fixes and rechecks, with no model. Anything else goes to a coordinator
as today.

## Decisions

- **D1 · Agent.** Same mechanism as the 19 Dec pinned-batch repair (D1-D8): the recheck is the pinned snapshot plus
  fixes picked from main in main's order, a pick that conflicts falls back to main's first snapshot holding them. The
  new part is only who names the fix: the gate's own output instead of a coordinator.
- **D2 · Agent.** No gate is weakened: the case is still held by its real test on the rechecked tree, and the recheck
  is the full hosted and local run.
- **D3 · Agent.** The log is the candidate's own output, so it is a claim: a named commit counts only when it is a
  full sha and an ancestor of `origin/main` (the rule `checkLandedFixes` applies to a coordinator's report). A pick
  can add only reviewed main work and is verified in full.
- **D4 · Agent.** Bounded: a commit is taken this way once per batch. If any named commit is already among the batch's
  fixes (it was picked and the case still fails), or nothing is left to recheck, the failure goes to a coordinator.
  It never counts as a coordinator round or an attempt on a cause.
- **D5 · Agent.** Strict match, coordinator otherwise: exactly one failed step (`✗ cases`), and every line after it a
  `.json:` problem with the hint. A mixed failure, a hosted failure or a snapshot older than #4285 (no hint) changes
  nothing.

## Change

- `scripts/doors/promotion-candidate.ts`: pure `heldCaseFixesOf(log): string[]` (the commits, or none unless D5 holds).
- `scripts/doors/promotion-repair.ts`: `recheckHeldCases(io, state, fixes)`: D3 and D4, then one cause per commit
  (`case-held-on-main-<short sha>`, fixed, landed), `recheck` from `firstFixedSnapshot`, phase idle; undefined when it
  does not apply.
- `scripts/doors/promotion.ts` `runLocal`: try it before `fail` on a check failure.
- `docs/workflow.md`: one sentence in the repair section and a decisions row.

## Plan review folded in

- "Already a fix" compares by prefix: a coordinator may report a short sha, and a miss would recheck forever.
- The new path resets `infra`, and a fresh repair keeps the local log as its evidence.
- D2, precisely: the gate's bar is unchanged (a test in the tree names the case). `git log -S` names the newest commit
  that changed the mentions, #4285's choice.
- D4, precisely: per commit, not per batch. New cases landing during each recheck repeat it without counting a round.
- Built as `heldCaseFixesOf` and `heldCasesRecheckOf` in `promotion-candidate.ts`, called from `failCandidate`.

## Check

Rehearsal tests (`promotion-picked.test.ts`): a local failure with the hint rechecks the pin plus the commit and
promotes with no agent; the same hint again after the pick starts one coordinator; a mixed log, a commit off main
and a hint-less line start a coordinator. Parser cases beside them.

## Rollout

The promoter runs production's code, so this acts from the first batch promoted after it lands.

## Milestones

- [x] Plan review · M1 (passes, revision 868a7c01, fresh Fable reviewer)
- [x] Build and tests · M2
- [ ] Strict PR review and landing · M3
