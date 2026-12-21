# Unstick promotion repair loop [IMPLEMENTING]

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
  PRs landed and added more cases. At 13:37Z, cherry-picking `#4345` onto `9db7ca48b377` conflicted, forcing the batch
  to fall back to `d8db4af1ad567` on `main`.
- Rounds 3–6 each triggered a fresh approval of 79–80 verifier files back to `production` because `pickOnto` in
  `promotion-candidate.ts` called `git commit-tree` with current wall-clock timestamps, minting new commit SHAs for
  previously picked commits on every round so `approved.candidate` was never in `git rev-list --first-parent
  base..candidate`.
- Round 4's approval thread stalled and `APPROVAL_WAIT_HOURS = 4` froze promotion for 4 hours (07:54–11:54 UTC) when
  healthy approvals finish in 2–3 minutes.

## Plan review (Astra, reshape, `305a3373a9`) and resolutions

- **Blocker 1 (D1 could excuse deleted coverage):** Restricted deferral strictly to promotion runs
  (`Bun.env.LIFE_PROMOTION_GROUPS` non-empty), replaced `gitText` with a checked helper `{ ok, stdout }` that fails
  closed on any Git error or shallow repository (`git rev-parse --is-shallow-repository !== "false"`), and check
  `git log -1 -S<id> HEAD -- apps/server/src apps/ios/Kit/Tests apps/ios/LifeWire/Tests apps/mac/Tests
  apps/voice-quiet/Tests` across all eligible test roots (catching moved server tests and renamed Swift tests).
- **Blocker 2 (D1 input matrix & audit validation):** Kept audit validation completely independent (a missing audit file
  always fails, even when the test is deferred). Validated `origin/main` using the exact same path-eligibility,
  moved-server-test, renamed-Swift-test, and legacy-path-normalization rules as `HEAD`. Expanded the explicit input
  matrix and test plan to cover all 10 classes.
- **Blocker 3 (current batch `9db7ca48b377`):** At 13:37Z the live batch fell back to `d8db4af1ad567` on `main` (which
  already includes `b5e7c3d565`). If Round 8 promotes, the next batch picks up D1–D3; if Round 8 escalates (at the
  8-round cap), M3 verifies `tools/promote.sh status` after landing on `main` and resumes promotion so the next fresh
  batch immediately includes D1 (and once promoted, `production` activates D2 and D3).
- **D2 & D3 test notes:** Forward `env` in `promotion-rehearsal-fixture.ts` (which currently drops it), force distinct
  timestamps across rounds so the deterministic-pick test cannot pass accidentally in the same second, test reordered
  picks falling back to full approval, and test D3's exact timeout/relaunch/stale-token/escalation/failed-launch paths.

## Decisions

### D1: Defer post-snapshot regression-case test checks during promotion (`scripts/gates/cases-check.ts`)

Only when `Boolean(Bun.env.LIFE_PROMOTION_GROUPS?.trim())` is true (promotion's local candidate check):
- Audit validation (`textOf(join(OWNER_DATA_DIR, c.audit)) === null`) stays completely independent and always fails if
  missing.
- For a `status: "test"` case that is not held in `HEAD` (`!isHeld`), defer **only** the missing-test failure (print a
  one-line `cases: deferred <file> (added on main after this snapshot)` note to stdout) if and only if ALL hold:
  1. Git history is complete (`git rev-parse --is-shallow-repository` succeeds with `"false"`).
  2. Normalized `check` is a valid eligible test path (non-null, no `".."` path segment, under `apps/server/src/`,
     `apps/ios/Kit/Tests/`, `apps/ios/LifeWire/Tests/`, `apps/mac/Tests/`, or `apps/voice-quiet/Tests/`).
  3. `origin/main` holds `id` under the exact same eligibility rules as `HEAD`:
     - For `apps/server/src/`: `git show origin/main:<check>` contains `id`, OR `git grep -F --name-only <id>
       origin/main -- 'apps/server/src/*.test.ts' 'apps/server/src/**/*.test.ts'` succeeds with a match.
     - For Swift test roots: `git show origin/main:<check>` contains `id`, OR (when `origin/main:<check>` is absent)
       listing `*Tests.swift` in `dirname(check)` on `origin/main` via `git ls-tree --name-only origin/main
       <dirname>/` finds a file whose `git show origin/main:<dir>/<name>` satisfies `hasSwiftCaseMarker(text, id)`.
  4. `id` NEVER appeared in `HEAD`'s history under any eligible test root:
     `git log -1 -S<id> HEAD -- apps/server/src apps/ios/Kit/Tests apps/ios/LifeWire/Tests apps/mac/Tests
     apps/voice-quiet/Tests` exits 0 AND returns empty stdout.
- Any Git command failure, non-zero exit (where 0 is required), or timeout fails closed (never defers).
- Full input matrix (every class tested in `scripts/gates/cases-check.test.ts`):
  1. Ordinary non-promotion run (`LIFE_PROMOTION_GROUPS` unset), even when `HEAD !== origin/main` → **never defers** (fails).
  2. Promotion run, case held in `HEAD` → passes.
  3. Promotion run, old case deleted from `HEAD` (same path, moved server test, or renamed Swift test) → `git log -S`
     finds it in `HEAD` → **fails**.
  4. Promotion run, case added on `origin/main` after `HEAD` (direct path, moved server test, renamed Swift test,
     normalized legacy `apps/voice/apps/` or `apps/mac-quiet/` path) → **defers** (exits 0, logs note).
  5. Promotion run, unsupported test path containing `id` on `origin/main` (e.g. `docs/note.md` or `../escape`) → **fails**.
  6. Promotion run, `status: "pending"` with `check: null` → checked normally (passes if valid, fails if non-null).
  7. Promotion run, `status: "facts"` or `status: "scenario"` → never deferred; checked normally.
  8. Promotion run, malformed JSON or invalid schema → fails.
  9. Promotion run, post-snapshot case with missing audit file → **fails** (audit stays independent).
  10. Promotion run, shallow repository or Git failure → **fails closed**.

### D2: Make `pickOnto` deterministic (`scripts/doors/promotion-candidate.ts` + `promotion-io.ts`)

- Add an optional 4th `env?: Env` parameter to `Io.git` / `gitIn` (and forward it in `promotion-rehearsal-fixture.ts`).
- In `pickOnto(io, onto, fix)`, read `fix`'s author & committer identity and ISO timestamps via
  `git log -1 --format=%an%x1f%ae%x1f%aI%x1f%cn%x1f%ce%x1f%cI <fix>` and pass `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`,
  `GIT_AUTHOR_DATE`, `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL`, `GIT_COMMITTER_DATE` to `git commit-tree`.
- Result: picking `[fix1, fix2]` onto `pin` produces the exact same commit SHA for `fix1` as picking `[fix1]` onto
  `pin`, so the previous round's `approved.candidate` remains in `git rev-list --first-parent base..candidate`.
- `approvalScopeOf` in `promotion-approval.ts` keeps all existing receipt, same-base, and `--first-parent` checks
  untouched:
  - Appended non-verifier fix → 0 verifier files, no approver launch.
  - Appended verifier fix → narrows to only the newly touched verifier file(s).
  - Reordered pick (earlier fix inserted before a previously picked fix) → `prior` is not an ancestor → safely falls
    back to full review.

### D3: Shorten `APPROVAL_WAIT_HOURS` to `APPROVAL_WAIT_MINUTES = 30` (`scripts/doors/promotion.ts`)

- Replace `APPROVAL_WAIT_HOURS = 4` with `APPROVAL_WAIT_MINUTES = 30` (`APPROVAL_WAIT_MS = APPROVAL_WAIT_MINUTES *
  MINUTE`), keeping `MAX_APPROVAL_LAUNCHES = 2` (nominally ~1h total with the 5-minute scheduler, instead of 8h).

### D4: Land on `main` and follow the active batch through M3

- Land D1, D2, and D3 as one focused Strict PR to `main` (with independent Astra review).
- After landing, check `tools/promote.sh status` and keep M3 open until the active batch (`d8db4af1ad567`, currently on
  Round 8) reaches a terminal outcome (promoted or escalated):
  - **Still active** (`approval`, `hosted`, `local`, `repairing`, `publishing`): leave M3 open and schedule a follow-up
    check to re-verify once it finishes (do not close M3 on an active batch).
  - **Promoted**: verify `origin/production` advanced; the next batch from `main` will include D1, and once that batch
    promotes, `production` activates D2 and D3.
  - **Escalated**: inspect the escalation reason in `life-promotion.json` / `life-promotion.log`, confirm its cause is
    resolved on `main` (e.g., the D1 `cases-check` failure or 8-round cap), then run `tools/promote.sh resume promotion`
    followed by `tools/promote.sh now` and verify the newly pinned candidate contains D1's landed commit
    (`git merge-base --is-ancestor <d1-sha> <candidate>`). Only then mark M3 done.

## Affected callers & files

- `scripts/gates/cases-check.ts` + `scripts/gates/cases-check.test.ts` (all 10 input classes)
- `scripts/doors/promotion-io.ts` (optional `env` parameter on `Io.git` / `gitIn`)
- `scripts/doors/promotion-candidate.ts` (deterministic `pickOnto`)
- `scripts/doors/promotion.ts` (`APPROVAL_WAIT_MINUTES = 30`)
- `scripts/doors/promotion-rehearsal-fixture.ts` (forward `env` in fake `git`)
- `scripts/doors/promotion-picked.test.ts` (multi-round picked recheck with forced distinct timestamps: 0 extra
  approvals for non-verifier fix, narrowed approval for verifier fix, full approval fallback for reordered pick)
- `scripts/doors/promotion-approval.test.ts` (wait before 30 min, relaunch at 30 min, stale-token rejection after
  relaunch, escalation after 2nd 30-min timeout, immediate retry on failed launch)

## Verification

- `bun test scripts/gates/cases-check.test.ts scripts/doors/promotion-picked.test.ts scripts/doors/promotion-approval.test.ts scripts/doors/promotion-rehearsal.test.ts scripts/doors/promotion-repair.test.ts scripts/doors/promotion-local.test.ts scripts/doors/promotion-hotfix.test.ts`
- `bun scripts/gates/ts-static.ts lint` and typecheck on touched files
- Independent Strict PR review (Astra `codex:gpt-6.3-astra`) before `tools/merge-pr.sh`

## Milestones

- [x] Plan review by Astra · M0 (passes at `d31e990ad0`)
- [x] Implement D1, D2, D3 + focused tests · M1
- [ ] Independent PR review and merge to main · M2
- [ ] Verify promotion state after landing · M3

## Next safe action

Commit the reshaped plan and send a scoped recheck to Astra (`codex:gpt-6.3-astra`).
