# Release ASAP (P0): frozen repair candidates, early clean-checkout check, fast stall recovery, TestFlight priority

Based on the Dec 21 `v0.15.0` independent postmortem (30h 44m gap; 49% repair, 17% approval waits, 35m+ TestFlight lock inversion). One strict PR covering four P0 fixes, keeping every existing security/privacy/approval invariant intact.

## Deliverables

### D1 · Freeze the repair candidate (no wider-`main` expansion on pick conflict)
- **Files:** `scripts/doors/promotion-candidate.ts`, `scripts/doors/promotion.ts`, `scripts/doors/promotion-repair.ts`, `scripts/doors/promotion-picked.test.ts`
- **Problem:** When `tips.production === state.base` and `pickedCandidateOf` fails (conflict, merge commit, or non-first-parent fix), `promotionRecheckOf` drops `pinned` and falls back to `firstFixedSnapshot`, dragging all newer `main` commits and their failures into the batch.
- **Change:**
  - Change `pickedCandidateOf` to return `{ kind: "picked"; sha: string } | { kind: "conflict"; detail: string }` with the exact failing fix SHA and reason (`merge-tree` error, merge commit, or off-first-parent).
  - In `promotionRecheckOf`: when `tips.production === state.base` and picking fails, keep `pinned` frozen and return `{ pickFailure: detail, pinned }` instead of falling back to `firstFixedSnapshot`. Keep `recheckWithProduction` fallback ONLY when `tips.production !== state.base` (emergency hotfix moved production).
  - In `startBatch` (`promotion.ts`): on `pickFailure`, clear `recheck` (preventing a synchronous re-entry loop in `stepPromotion`), keep `pinned`, write the conflict detail to repair evidence, and advance via `nextRound` so the next coordinator round adapts the fix to `pinned` (bounded by `MAX_ROUNDS`, escalating cleanly when exhausted).
  - Update `coordinatorBriefOf` to state that `pinned` stays frozen and a conflicting fix fails the pick with its conflict detail rather than expanding to newer `main`.
- **Tests:** Update `promotion-picked.test.ts` to prove (1) a conflicting fix does NOT expand to `fix`/`main`, keeps `pinned` frozen, and launches the next round with conflict detail in evidence; (2) a clean adapted fix then promotes only `pinned + fix` while later `main` commits stay out; (3) emergency hotfix (`tips.production !== state.base`) still folds and falls back via `recheckWithProduction`; (4) repeated pick failures respect `MAX_ROUNDS` and escalate cleanly.

### D2 · Catch clean-checkout `release-assets.ts` imports in `bun test`
- **Files:** `scripts/release/release-assets.test.ts`
- **Problem:** `.github/workflows/release.yml` runs `bun --no-install -e "await import('./scripts/release/release-assets.ts')"` in a clean checkout without `node_modules`. Breakage (`#4492`) was only caught post-promotion.
- **Change:** Add a fast test in `scripts/release/release-assets.test.ts` that copies the working-tree `scripts/release/` TypeScript files into a fresh temp directory under `os.tmpdir()` (no `node_modules` in any ancestor) and asserts `bun --no-install -e "await import('./scripts/release/release-assets.ts')"` exits 0.

### D3 · Faster deterministic stall recovery & unhobble coordinator brief
- **Files:** `scripts/doors/promotion.ts`, `scripts/doors/promotion-repair.ts`, `scripts/doors/promotion-rehearsal.test.ts`, `scripts/doors/promotion-repair.test.ts`
- **Problem:** `APPROVAL_WAIT_MINUTES = 30` (`MAX_APPROVAL_LAUNCHES = 2`) and `CLAIM_MINUTES = 20` leave dead reviewers/coordinators stalled for 20–30 min; `coordinatorBriefOf` hardcodes disabled `claude-overflow:claude-opus-5-5`.
- **Change:**
  - Set `APPROVAL_WAIT_MINUTES = 10` and `MAX_APPROVAL_LAUNCHES = 3` in `promotion.ts`.
  - Set `CLAIM_MINUTES = 10` in `promotion-repair.ts`.
  - Unhobble `coordinatorBriefOf`: remove hardcoded disabled `claude-overflow` provider IDs and let the coordinator route workers & independent strict reviewers through `model-router` with live availability, while keeping every real guarantee (strict paths/prompts need an independent strict reviewer, never builder/coordinator, no paid fallback, never weaken gates).
- **Tests:** Update timeout/launch-count assertions in `promotion-rehearsal.test.ts` and `promotion-repair.test.ts`.

### D4 · Signing-Mac priority for public TestFlight over dev OTA builds
- **Files:** `tools/heavy.sh`, `scripts/gates/heavy-lane.ts`, `scripts/release/testflight-delivery.ts`, `scripts/gates/heavy-lane-wait.test.ts`
- **Problem:** Both public `testflight-delivery.ts` and personal `install-phone-ota.ts` contend on unordered `HEAVY_LANE=release`, starving TestFlight behind 35-minute dev OTA installs.
- **Change:**
  - Add optional `options?: { priority?: boolean }` to `inHeavyLane` in `scripts/gates/heavy-lane.ts` (sets `HEAVY_PRIORITY=1`).
  - Pass `{ priority: true }` from `testflight-delivery.ts`.
  - In `tools/heavy.sh`: for `HEAVY_LANE=release`, when `HEAVY_PRIORITY=1`, maintain a `$D/release.priority.$$` marker (removed on lock acquire and EXIT trap). Non-priority `release` callers wait while any live `release.priority.*` marker exists (reaping dead PIDs) and double-check after `take` (releasing and retrying if a priority waiter arrived in the race window).
- **Tests:** Add a test in `scripts/gates/heavy-lane-wait.test.ts` proving (1) a priority `release` waiter beats a non-priority `release` waiter when the holder finishes, and (2) a stale `release.priority.<dead-pid>` marker is reaped without blocking non-priority callers.

## Out of scope (deferred to a follow-up PR)
- Continuous privacy audit running in parallel with promotion verification (new state machine phase + agent role + `release-cut.ts` handoff; keep separate from these four targeted fixes).

## Verification
- Focused Bun suites: `promotion-picked.test.ts`, `promotion-rehearsal.test.ts`, `promotion-repair.test.ts`, `promotion-approval.test.ts`, `promotion-hotfix.test.ts`, `release-assets.test.ts`, `heavy-lane-wait.test.ts`, `testflight-delivery.test.ts`.
- `bun check --no-script --no-pretty` and `bun run lint:changed`.
- Independent Astra strict PR review before `tools/merge-pr.sh`.
