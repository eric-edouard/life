# Make the owner's Mac mini primary for promotion Swift checks (GitHub fallback)

Date: 2026-12-30
Owner approval: "go" (30 Dec 2026)

## Problem

On GitHub's Mac runners, `iOS & macOS Swift checks (macOS)` takes ~30 minutes (e.g. `v1.7.6` ran `23:10:40Z`–`23:41:00Z`) and contends with `Mac packaged onboarding & Codex proof` for GitHub Mac slots. On the owner's M6 Mac mini under the isolated `lifebuild` account (`LIFE_PROMOTION_SWIFT`), the exact same `bun scripts/gates/hosted-check.ts apple` suite runs in ~6 minutes warm (e.g. `v1.7.5` ran `21:48:38Z`–`21:54:52Z`).

## Change

1. **Workflow & planner (`.github/workflows/portable.yml`, `scripts/gates/hosted-plan.ts`):**
   - Add `all-without-apple` to `workflow_dispatch.inputs.group.options` in `.github/workflows/portable.yml`.
   - Update `android-compile`'s `if` condition in `.github/workflows/portable.yml` to include `inputs.group == 'all-without-apple'`.
   - In `scripts/gates/hosted-plan.ts`:
     - Treat `all-without-apple` like `all` in `isWindowsCheckPlanned` and `isMacPackagedPlanned`.
     - In `planHostedMatrix`, `all-without-apple` selects `ALL_HOSTED_MATRIX.filter((e) => e.group !== "apple")` (`static`, `voice`, `application`).

2. **Dispatch (`scripts/doors/promotion-run.ts`, `scripts/doors/promotion.ts`):**
   - `startRunOn` accepts optional `group?: "all" | "all-without-apple"` (default `"all"`).
   - `dispatchHostedRun(io, state)` derives `group` directly from `(io.hasSwiftMac, state.swift, receipt)` (no ephemeral flag): dispatches `all-without-apple` iff `io.hasSwiftMac` and the mini has not already written `outcome: "unproven"` or timed out (`state.swift?.candidate === candidate && receipt === undefined && io.now() - state.swift.requestedAt >= SWIFT_WAIT_MS`) for `candidate`; otherwise dispatches `all`. This handles initial dispatch, fallback, infra retries, and flake retries uniformly (and reuses an already-`passed` mini receipt across retries).

3. **Immediate own-Mac Swift start (`scripts/doors/promotion-run.ts`, `scripts/doors/promotion.ts`):**
   - Add `hasSwiftJob(jobs)` and `isSwiftPrimaryPending(jobs)` (true iff `Static checks (Linux)` is `completed`/`success` and `!hasSwiftJob(jobs)`).
   - In `askOwnMacForSwift`, start the own Mac once per candidate when `isSwiftStarved(jobs)` **or** `isSwiftPrimaryPending(jobs)` **or** `isSwiftQueuedFor(jobs, io.now(), SWIFT_QUEUE_GRACE_MS)`.

4. **Verification & settlement (`scripts/doors/promotion-run.ts`):**
   - Extend `settleStarved` / `settledByOutsideProof`:
     - In `settledByOutsideProof`, compute `isSwiftOmitted = isFullRun && !hasSwiftJob(jobs)` and `isSwiftProven = receipt?.outcome === "passed" && (isSwiftStarved(jobs) || isSwiftOmitted)` *before* the early return so `past` attempts are always fetched and checked.
     - In `settleStarved`, allow omitted-Swift settlement only when `own.isFullRun` is true, `own.proven.includes(SWIFT_JOB_LABEL)`, `!hasSwiftJob(jobs)`, and no earlier attempt in `own.past` had a Swift job with `!isNeverStarted(j)`.
     - Gate `run.conclusion` strictly by whether any job in `jobs` was starved: `names.length > 0 ? ["cancelled", "failure"].includes(run.conclusion ?? "") : run.conclusion === "success"`.
     - Require `run.status === "completed"`, `!rest.some(isUnpassed)`, and `isRestProven(rest, names)` (every `PACKAGED_JOBS` entry passed or settled by an accepted spare).
     - Append a synthetic passing `SWIFT_JOB_LABEL` job record so `verifyRunOf` verifies all 4 `PROMOTION_GROUPS` (`static`, `voice`, `application`, `apple`).
     - `verifyFromGitHub` (called by `publication.py` and `.githooks/pre-push`) calls `settledByOutsideProof` + `verifyRunOf`, so the publisher and pre-push hook independently verify the exact same mini receipt.

5. **Waiting & automatic GitHub fallback (`scripts/doors/promotion.ts`):**
   - Add a pure helper `isNonSwiftProvenFor(run, jobs, spare)` in `promotion-run.ts` that is true iff:
     - `!hasSwiftJob(jobs)` and `run.status === "completed"`,
     - `provenGroupsOf(run, jobs)` includes `static`, `voice`, and `application`,
     - any unpassed job in `jobs` is `MAC_PACKAGED_LABEL` with `isNeverStarted(j)` and `spare !== "none"`,
     - `isRestProven(rest, answeredStarved)` holds, and
     - `run.conclusion` is `"success"` when no job is starved, or `"cancelled"`/`"failure"` when only `Mac packaged` is starved and `spare !== "none"`.
   - In `followHostedRun` after `runData.status === "completed"`, if `verdict.problems.length > 0` and `isNonSwiftProvenFor(runData, jobs, spare)`:
     - Call `askOwnMacForSwift(io, state, jobs)`.
     - If `(asked.isWaiting || spare === "waiting") && (asked.isWaiting || settled.receipt?.outcome === "passed")`: return `asked.state` and keep waiting.
     - Otherwise (mini wrote `outcome: "unproven"` or `SWIFT_WAIT_MS` expired): call `await withdrawSpare(io, state.candidate)` so no spare `mac-e2e` leaks `mac-slot-promote-packaged`, log, and fall back to GitHub via `dispatchHostedRun(io, asked.state)` (which derives `group=all` because the mini is unproven/expired, so it cannot loop).
     - Any real non-Swift job failure or broken/cancelled run fails into repair or infra handling as before.

## Trust boundary & invariants

- `promotion-swift.ts` is untouched: still runs under the isolated `lifebuild` account on a clean detached checkout of the exact candidate SHA, requires every step of `hostedGroups.apple` to pass, requires Xcode version in output, and writes the receipt atomically before deadline.
- If GitHub ran Swift (on `group=all` fallback or without `hasSwiftMac`), GitHub's own result always wins; the mini receipt never overrides a GitHub Swift run.
- `all-without-apple` still runs every Linux, Android, Windows, and Mac packaged job on GitHub; `isRestProven` still refuses promotion if any of them is missing, skipped, or unpassed.

## Verification

1. `scripts/gates/hosted-plan.test.ts`: `all-without-apple` plans `static`, `voice`, `application`, `windows: true`, `mac_packaged: true`, and omits `apple`.
2. `scripts/doors/promotion-swift.test.ts`:
   - With `hasSwiftMac = true`, promotion dispatches `all-without-apple`, asks the mini as soon as Static passes, waits if GitHub finishes before the mini, and promotes through `verifyFromGitHub` once the mini passes.
   - If the mini writes `unproven` or times out after `SWIFT_WAIT_MS`, promotion falls back to a full `group=all` GitHub run without looping.
   - If `Mac packaged` is also starved on an `all-without-apple` run, mini Swift + accepted Mac packaged spare settle together.
   - `settleStarved` still refuses an omitted-Swift run if any `PACKAGED_JOBS` job is missing/failed or if an earlier attempt ran Swift.
   - Without `hasSwiftMac`, promotion still dispatches `group=all` unchanged.
