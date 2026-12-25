# Plan: Scoped repair recheck before full 4-group promotion proof

Date: 2026-12-25
Owner request: Full send #1 of the promotion speedups — stop re-burning unrelated 18–20 min Windows/macOS suites on intermediate repair rounds while keeping the full 4-group proof mandatory before `production` moves.

## Design (smallest complete change)

### 1. Identify single-group failures (`scripts/doors/promotion-run.ts`)
- Export `ScopedGroup = "static" | "voice" | "application" | "apple" | "windows" | "mac-e2e"`.
- Add `scopedGroupOf(jobs: JobRecord[]): ScopedGroup | undefined`:
  - Maps failed job names to their `portable.yml` group:
    - `"Static checks (Linux)"` → `"static"`
    - `"Voice tests (Linux)"` → `"voice"`
    - `"Server & script tests (Linux)"` / `"Server & script tests (macOS)"` → `"application"`
    - `"iOS & macOS Swift checks (macOS)"` → `"apple"`
    - `"Mac packaged onboarding & Codex proof"` → `"mac-e2e"`
    - `"Windows install & Codex proof / ..."` → `"windows"`
  - Returns the group **only** if `jobs.length > 0` and every job maps to the exact same single group; otherwise returns `undefined` (multi-group or unknown failure → full `group=all` recheck).
- Extend `startRunOn` with optional `group?: ScopedGroup` (defaults to `"all"`), passing `-f group=${run.group ?? "all"}` to `gh workflow run portable.yml`.
- Add `verifyScopedRunOf(run, jobs, expected: { branch, candidate, group, repository })`:
  - Reuses `identityProblemsOf`, runner-fault detection, and `isNeverStarted` / `failedJobsOf`, plus requires at least one job matching `expected.group` with `j.status === "completed" && j.conclusion === "success"` (strictly `"success"`, never `"skipped"`). Never claims `PROMOTION_GROUPS` full proof.

### 2. Persist scoped group on `PromotionState` (`scripts/doors/promotion-state.ts`)
- Add `scopedGroup?: ScopedGroup` on `HostedRun` (set only while a scoped repair precheck run is in flight; explicitly cleared to `undefined` on transition to full proof, in `failCandidate`, and in `repinAfterHotfix`).
- Add `repairGroup?: ScopedGroup` on `Repair` (recorded when a check failure maps to one group; explicitly overwritten on every `failCandidate` call — including `undefined` when multi-group or `runLocal` fails — and cleared once its scoped precheck passes so the full proof runs `group=all`).

### 3. Two-stage repair recheck in `scripts/doors/promotion.ts` & `promotion-repair.ts`
- When `failEarlyOrWait` or `followHostedRun` (when `!verdict.isRunnerFault`) fails for code (`"check"`), compute `scopedGroupOf(failedJobsOf(jobs))` and pass it into `fail(...)` → `failCandidate(...)`, which always overwrites `repair.repairGroup` (never preserving a stale value) and clears `scopedGroup: undefined`.
- Also clear `scopedGroup: undefined` in `repinAfterHotfix`.
- In `dispatchHostedRun`:
  - Pick `const group = state.repair?.repairGroup` (undefined on normal batches, autofix, multi-group failures, or after a scoped precheck already passed).
  - Compute `priorRun = Math.max(latestRun, state.run ?? 0)` and clear `run: undefined` so `findRun` (`id > priorRun`) can never re-attach to the just-finished scoped run under GitHub API eventual consistency.
  - Dispatch `startRunOn` with `group` and persist `scopedGroup: group`.
  - Log `dispatched ${state.branch} (${group ?? "all"}) for ${shortOf(candidate)}`.
- In `followHostedRun`:
  - If `state.scopedGroup !== undefined`: verify with `verifyScopedRunOf` instead of `verifyRunOf` and record `scopedGroup` in the written run evidence verdict.
  - When `verdict.problems.length === 0`: log `scoped recheck (${state.scopedGroup}) passed for ${shortOf(candidate)}; dispatching full proof`, clear `scopedGroup: undefined` and `repair.repairGroup: undefined`, and immediately call `dispatchHostedRun` (which now dispatches `group=all` on the exact same candidate `S`, reusing its approval).
  - Never calls `runLocal` or `publication.py promote` on a scoped run — full `group=all` verification remains strictly mandatory before `production` can ever move.

### 4. Rehearsal fixture & test updates
- Update `scripts/doors/promotion-rehearsal-fixture.ts`:
  - Record `-f group=...` on simulated `Run` in `writeGh`, and return only that group's job(s) (+ `Plan checks`) in `readGh` when `group !== "all"`.
  - Update existing rehearsal tests (`promotion-repair.test.ts`, `promotion-picked.test.ts`, `promotion-rehearsal.test.ts`, `promotion-hotfix.test.ts`) where single-job failures now run scoped precheck → full proof.
- Add dedicated unit & rehearsal tests proving:
  - `scopedGroupOf` maps each single group accurately and returns `undefined` on multi-group or unknown failures.
  - `verifyScopedRunOf` rejects skipped target jobs, failed jobs, and wrong-group jobs.
  - Single-group failure → repair → recheck dispatches `group=<failed>` → scoped pass immediately dispatches `group=all` on the same candidate (with `priorRun >= scopedRun`) → full pass promotes; scoped failure starts the next repair round without ever dispatching `group=all`.
  - Multi-group failure dispatches `group=all` directly and clears any prior `repairGroup`.

## Verification
- `bun test scripts/doors/promotion-repair.test.ts scripts/doors/promotion-picked.test.ts scripts/doors/promotion-rehearsal.test.ts scripts/doors/promotion-hotfix.test.ts` + `bun run lint:changed`.
- Independent strict PR review before landing on `main`.
