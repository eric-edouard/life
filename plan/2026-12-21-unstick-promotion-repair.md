# Unstick promotion repair loop [REVIEWING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/unstick-promotion-repair
Thread: dbf4dfc1-cb56-4c54-83ad-c437b55ef84d
PRs: none yet

## Objective

Stop the promotion repair loop from livelocking on post-snapshot regression cases, re-reviewing all verifier files on
every synthetic cherry-pick recheck, and stalling for 4 hours on a hung approval thread — without weakening any
invariant (regression-case protection or independent verifier approval).

## Observed failure (20–21 Dec 2026)

Production has been stuck at `392c79706e` for 21+ hours while batch `9db7ca48b377` ran 7 repair rounds:
- Rounds 3, 5, and 6 passed all 4 hosted CI groups and failed local private checks *only* because `cases-check.ts`
  validated the frozen snapshot against the owner's live `OWNER_DATA_DIR/docs/evals/cases/`, where newer PRs on `main`
  had added regression cases whose tests only exist after `9db7ca48b377`. Cherry-picking those post-snapshot commits
  dragged unrelated new code into the pinned batch (breaking Round 4) and took ~25–30 min per round, during which more
  PRs landed and added more cases.
- Rounds 3–6 each triggered a fresh approval of 79–80 verifier files back to `production` because `pickOnto` in
  `promotion-candidate.ts` called `git commit-tree` with current wall-clock timestamps, minting new commit SHAs for
  previously picked commits on every round so `approved.candidate` was never in `git rev-list --first-parent
  base..candidate`.
- Round 4's approval thread stalled and `APPROVAL_WAIT_HOURS = 4` froze promotion for 4 hours (07:54–11:54 UTC) when
  healthy approvals finish in 2–3 minutes.

## Decisions

### D1: Defer post-snapshot regression cases in `scripts/gates/cases-check.ts`

When `cases-check.ts` runs against a checkout behind `origin/main` (such as a pinned promotion candidate):
- A `status: "test"` case is **deferred** (skipped with a single stdout note, not failed) if and only if ALL four hold:
  1. The case is not held in `HEAD` (`!isHeld`).
  2. `HEAD` is not `origin/main` (checked via `git rev-parse HEAD` !== `git rev-parse origin/main`).
  3. `origin/main` already holds `id` in `check` (`git show origin/main:<check>` contains `id`).
  4. `id` never existed in `HEAD`'s history for `check` (`git log -1 -S<id> HEAD -- <check>` is empty).
- When deferred, both the missing-test check and the missing-audit check for that post-snapshot case are skipped (a
  post-snapshot case's audit/test belong to a later batch).
- Input classes reaching the filter:
  1. **Old case held in `HEAD`** → checked normally (including audit file & schema).
  2. **Old case whose test was deleted in `HEAD`** → `git log -1 -S<id> HEAD -- <check>` is non-empty → **FAILS** (invariant preserved).
  3. **New case added in a PR not yet on `origin/main`** → `origin/main:<check>` does not contain `id` → **FAILS** if test or audit is missing (invariant preserved).
  4. **New case added on `origin/main` after a pinned snapshot `HEAD`** → not in `HEAD`, never in `HEAD`'s history, already held on `origin/main` → **DEFERRED** (does not fail pinned snapshot).
  5. **Malformed JSON / invalid schema / `pending` or `facts` case** → checked normally; never deferred.
  6. **Git command failure or timeout** → fails closed (not deferred, reports the problem as before).

### D2: Make `pickOnto` deterministic in `scripts/doors/promotion-candidate.ts`

- In `pickOnto(io, onto, fix)`, read `fix`'s author & committer identity and ISO timestamps via
  `git log -1 --format=%an%x1f%ae%x1f%aI%x1f%cn%x1f%ce%x1f%cI <fix>` and pass them as `GIT_AUTHOR_*` / `GIT_COMMITTER_*`
  environment variables to `git commit-tree` (adding an optional 4th `env?: Env` parameter to `Io.git` in
  `promotion-io.ts`).
- Result: picking `[fix1, fix2]` onto `pin` produces the exact same commit SHA for `fix1` as picking `[fix1]` onto
  `pin`, so the previous round's `approved.candidate` stays in `git rev-list --first-parent base..candidate`.
- `approvalScopeOf` in `promotion-approval.ts` needs **zero** weakening of its `--first-parent` security boundary:
  - Appended non-verifier fixes → `verifierDiff(io, prior, candidate)` is empty → 0 verifier files, no approver launch.
  - Appended verifier fix → only the newly touched verifier file(s) are reviewed.
  - Out-of-order earlier fix inserted before a previous fix → `prior` is not an ancestor → safely falls back to full
    review.

### D3: Shorten `APPROVAL_WAIT_HOURS` to `APPROVAL_WAIT_MINUTES = 30` in `scripts/doors/promotion.ts`

- Replace `APPROVAL_WAIT_HOURS = 4` with `APPROVAL_WAIT_MINUTES = 30` (still 2 launches max before escalation, so 1 hour
  total wait instead of 8 hours). Healthy approvals take 2–3 minutes; 30 minutes is 10× headroom without burning half a
  day on a stalled thread.

### D4: Land on `main` (normal path)

- Land as one focused Strict PR to `main` (with independent review). `cases-check.ts` runs from the candidate checkout,
  so any fresh batch from `main` gets D1 immediately; once promoted, `production` picks up D2 and D3 too. Avoid an
  emergency PR to `production` unless `main` is still blocked after landing.

## Affected callers & files

- `scripts/gates/cases-check.ts` (+ new focused unit test `scripts/gates/cases-check.test.ts` testing all 6 input classes
  in a temp git repo + temp `OWNER_DATA_DIR`)
- `scripts/doors/promotion-io.ts` (optional `env` parameter on `Io.git` / `gitIn`)
- `scripts/doors/promotion-candidate.ts` (deterministic `pickOnto`)
- `scripts/doors/promotion.ts` (`APPROVAL_WAIT_MINUTES = 30`)
- `scripts/doors/promotion-picked.test.ts` (regression test: multi-round picked recheck reuses prior approval with 0
  extra approver launches for a non-verifier fix, and narrows to only the new verifier file for a verifier fix)
- `scripts/doors/promotion-approval.test.ts` (regression test: stalled approval relaunches at 30 min, not 4 hours)

## Verification

- `bun test scripts/gates/cases-check.test.ts scripts/doors/promotion-picked.test.ts scripts/doors/promotion-approval.test.ts scripts/doors/promotion-rehearsal.test.ts scripts/doors/promotion-repair.test.ts scripts/doors/promotion-local.test.ts scripts/doors/promotion-hotfix.test.ts`
- `bun scripts/gates/ts-static.ts lint` and typecheck on touched files
- Independent Strict PR review (Astra `codex:gpt-6.3-astra`) before `tools/merge-pr.sh`

## Milestones

- [ ] Plan review by Astra · M0
- [ ] Implement D1, D2, D3 + focused tests · M1
- [ ] Independent PR review and merge to main · M2
- [ ] Verify promotion state after landing · M3

## Next safe action

Commit this plan and delegate independent plan review to Astra (`codex:gpt-6.3-astra`).
