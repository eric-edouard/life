# Release ASAP (P0): frozen repair candidates, early clean-checkout check, fast stall recovery, TestFlight priority

Based on the Dec 21 `v0.15.0` independent postmortem (30h 44m gap; 49% repair, 17% approval waits, 35m+ TestFlight lock inversion). One strict PR covering four P0 fixes, keeping every existing security/privacy/approval invariant intact.

## Deliverables

### D1 · Freeze the repair candidate (no wider-`main` expansion on pick conflict)
- **Files:** `scripts/doors/promotion-candidate.ts`, `scripts/doors/promotion.ts`, `scripts/doors/promotion-repair.ts`, `scripts/doors/promotion-picked.test.ts`, `docs/releasing.md`
- **Problem:** When `tips.production === state.base` and `pickedCandidateOf` fails (conflict, merge commit, or non-first-parent fix), `promotionRecheckOf` drops `pinned` and falls back to `firstFixedSnapshot`, dragging all newer `main` commits and their failures into the batch.
- **Change:**
  - Change `pickedCandidateOf` to return `{ kind: "picked"; sha: string } | { kind: "conflict"; detail: string; sha: string }` with the exact failing fix SHA and reason (`merge-tree` conflict output, merge commit, or off-first-parent).
  - In `promotionRecheckOf`: when `tips.production === state.base` and picking fails, keep `pinned` frozen and return `{ pickFailure: { detail, sha }, pinned }` instead of falling back to `firstFixedSnapshot`. Keep `recheckWithProduction` fallback ONLY when `tips.production !== state.base` (emergency hotfix moved production).
  - In `startBatch` (`promotion.ts`) + a focused helper in `promotion-repair.ts`: on `pickFailure`:
    - Identify the exact cause ID(s) in `repair.causes` whose `landed` list contains the rejected SHA (normalizing short/full SHAs), increment `failed` on those cause(s), AND set their `status` to `"unfixed"` so `mergeCauses` does not double-charge a successful replacement as a second failure while still preserving `MAX_REPAIR_ATTEMPTS` (2) escalation and the `MAX_ROUNDS` (8) cap.
    - Preserve existing evidence: if `repair.evidence` is already a directory, keep `failure.md` / `failed-jobs.log` untouched and write `pick-conflict.md` inside it; if `repair.evidence` is a file path (as in automatic `heldCasesRecheckOf` repairs, where `evidence` is the local log file), create the standard repair evidence directory (`<evidenceDir>/<batch>-repair`), preserve the original log file untouched (referencing it in `failure.md` if absent), write `pick-conflict.md` inside that directory, and point `repair.evidence` to that directory.
    - `pick-conflict.md` names the pinned snapshot, the rejected SHA, the exact cause ID(s) holding it, the git conflict output, and the supersession rule (report the replacement fix under the exact same cause ID(s) with that cause's complete remaining fix list so `mergeCauses` replaces the rejected SHA while unrelated successful fixes stay intact).
    - Clear `recheck` (preventing a synchronous re-entry loop in `stepPromotion`), keep `pinned`, set a concise `note` naming the rejected SHA and cause ID(s), and advance via `nextRound` (which escalates cleanly on 2 failures or `MAX_ROUNDS`).
  - Update `coordinatorBriefOf` to state that `pinned` stays frozen, pick conflicts fail back into repair with `pick-conflict.md` naming the rejected SHA and cause ID(s), and superseding requires reporting the complete remaining fix list under the same cause ID.
  - Update `docs/releasing.md` (lines 109–131) to reflect the frozen-candidate rule.
- **Tests:** Update `promotion-picked.test.ts` to prove (1) a conflicting fix does NOT expand to `fix`/`main`, keeps `pinned` frozen, preserves original `failure.md`, writes `pick-conflict.md` naming the rejected SHA and cause ID, marks the cause `unfixed`, and launches the next round; (2) superseding under the same cause ID replaces the rejected SHA without double-charging `failed`, while an unrelated successful fix from another cause survives and promotes *only* `pinned + both clean fixes` (later `main` commits stay out); (3) a conflicting automatic `heldCasesRecheckOf` pick (where `repair.evidence` starts as a file path) creates a repair directory without `ENOTDIR`, preserves the original local log, and writes `pick-conflict.md`; (4) emergency hotfix (`tips.production !== state.base`) still folds and falls back via `recheckWithProduction`; (5) repeated pick failures escalate cleanly on `MAX_REPAIR_ATTEMPTS` (2) and respect `MAX_ROUNDS` (8).

### D2 · Catch clean-checkout `release-assets.ts` imports in `bun test`
- **Files:** `scripts/release/release-assets.test.ts`
- **Problem:** `.github/workflows/release.yml` runs `bun --no-install -e "await import('./scripts/release/release-assets.ts')"` in a clean checkout without `node_modules`. Breakage (`#4492`) was only caught post-promotion.
- **Change:** Add a fast test in `scripts/release/release-assets.test.ts` that copies working-tree `scripts/release/*.ts` and `scripts/shared/script-cli.ts` (preserving `scripts/release/` and `scripts/shared/` directory structure) into a fresh temp directory under `os.tmpdir()` (no `node_modules` in any ancestor) and asserts `bun --no-install -e "await import('./scripts/release/release-assets.ts')"` exits 0.

### D3 · Faster deterministic stall recovery & unhobble coordinator brief
- **Files:** `scripts/doors/promotion.ts`, `scripts/doors/promotion-repair.ts`, `scripts/doors/promotion-approval.test.ts`, `scripts/doors/promotion-rehearsal-fixture.ts`, `scripts/doors/promotion-repair.test.ts`, `docs/releasing.md`
- **Problem:** `APPROVAL_WAIT_MINUTES = 30` (`MAX_APPROVAL_LAUNCHES = 2`) and `CLAIM_MINUTES = 20` leave dead reviewers/coordinators stalled for 20–30 min; `coordinatorBriefOf` hardcodes disabled `claude-overflow:claude-opus-5-5`.
- **Change:**
  - Set `APPROVAL_WAIT_MINUTES = 10` and `MAX_APPROVAL_LAUNCHES = 3` in `promotion.ts`.
  - Set `CLAIM_MINUTES = 10` in `promotion-repair.ts`.
  - Unhobble `coordinatorBriefOf`: remove hardcoded disabled `claude-overflow` provider IDs and let the coordinator route workers & independent strict reviewers through `model-router` with live availability, while keeping every real guarantee (strict paths/prompts need an independent strict reviewer, never builder/coordinator, no paid fallback, never weaken gates).
  - Update `docs/releasing.md` (lines 109–131) to reflect the 10-minute stall recovery.
- **Tests:**
  - Update `scripts/doors/promotion-approval.test.ts` to prove: no relaunch at 9 min, relaunch at 10 min, stale-token rejection across both replacements, and escalation after the 3rd timeout.
  - Update `scripts/doors/promotion-rehearsal-fixture.ts` (advance 11 min instead of 21 min for claim timeout) and `scripts/doors/promotion-repair.test.ts` (prove no relaunch at 9 min, relaunch at 10 min).

### D4 · Signing-Mac priority for public TestFlight over dev OTA builds
- **Files:** `tools/heavy.sh`, `scripts/gates/heavy-lane.ts`, `scripts/release/testflight-delivery.ts`, `scripts/gates/heavy-lane-wait.test.ts`
- **Problem:** Both public `testflight-delivery.ts` and personal `install-phone-ota.ts` contend on unordered `HEAVY_LANE=release`, starving TestFlight behind 35-minute dev OTA installs.
- **Change:**
  - Add optional `options?: { priority?: boolean }` to `inHeavyLane` in `scripts/gates/heavy-lane.ts` (sets `HEAVY_PRIORITY=1`).
  - Pass `{ priority: true }` from `testflight-delivery.ts`.
  - In `tools/heavy.sh` (strictly after delegation and `--release-remote`/`--release-local`/`--release-fallback` control branches, preserving owner checks and default-lane priority behavior):
    - When `HEAVY_LANE=release` and `HEAVY_PRIORITY=1`, write `$D/release.priority.$$` before waiting, with an EXIT trap cleaning it up (and remove it once the lock is acquired).
    - When `HEAVY_LANE=release` and `HEAVY_PRIORITY != 1`, wait while any live `release.priority.*` marker exists (reaping dead PIDs). If a priority marker appears between check and `take`, assign `L` before calling `release_lock`, clear `L`, and retry.
- **Tests:** Add a test in `scripts/gates/heavy-lane-wait.test.ts` proving (1) a priority `release` waiter beats a non-priority `release` waiter when the holder finishes, and (2) a stale `release.priority.<dead-pid>` marker is reaped without blocking non-priority callers.

## Out of scope (deferred to a follow-up PR)
- Continuous privacy audit running in parallel with promotion verification (new state machine phase + agent role + `release-cut.ts` handoff; keep separate from these four targeted fixes).

## Verification
- Focused Bun suites: `promotion-picked.test.ts`, `promotion-rehearsal.test.ts`, `promotion-repair.test.ts`, `promotion-approval.test.ts`, `promotion-hotfix.test.ts`, `release-assets.test.ts`, `heavy-lane-wait.test.ts`, `testflight-delivery.test.ts`.
- `bun check --no-script --no-pretty` and `bun run lint:changed`.
- Independent Astra strict PR review before `tools/merge-pr.sh`.
