# Plan: Gate `main` merges on fast `Static checks (Linux)` (~90s)

Date: 2026-12-26
Owner decision (26 Dec 2026): Gate `main` on the fast ~90-second `Static checks (Linux)` (`lint`, `types`, `design types`, `fallow`, `dupes`, `identity test`, `naming retirement`, `openapi`, `py compile`, `what leaves`) — NOT the slow 20-min Mac/Windows suites — so `main` stays green and promotion stops burning 4–6 repair rounds per batch.

## Design (smallest complete change)

### 1. Enforce `Static checks (Linux)` in `main`'s merge door (`scripts/doors/static-gate.ts` + `merge-pr.ts`)
- Add focused pure helper + GitHub reader `scripts/doors/static-gate.ts`, and register `"scripts/doors/static-gate.ts"` in:
  - `RELEASE_FILES` in `scripts/gates/check-scope.ts`
  - `production` and `strict` in `.work-on-code.json` (required by `scripts/gates/check-scope.test.ts`).
- `needsStaticGate(files: string[])`:
  - Returns `true` when `files.length === 0` or any file is not a direct path (`isDirectPath(file)` = matches `policy.directToMain` AND `!isStrictPath(file)` AND `!isReleasePath(file)`), so `prompts/**/*.md` and other strict/release files are never exempted.
- `staticRunVerdictOf(runs, readJobs, headRefOid)` (direct `portable.yml` filter, NOT `selectTrustedHostedRun` which rejects `Life CI [scoped-branch]`):
  - Accepts runs with `path.split("@")[0] === ".github/workflows/portable.yml"`, `head_sha === headRefOid`, `event ∈ {"pull_request", "push", "workflow_dispatch"}`, and `!display_title.includes("[filtered")`.
  - Returns `{ isGreen, isBaseRed }`:
    - `isGreen`: any matching run has job `"Static checks (Linux)"` with `status === "completed" && conclusion === "success"`.
    - `isBaseRed`: any matching run has job `"Base / Static checks (Linux)"` with `conclusion === "failure"` OR a step `"Run synthetic checks"` with `conclusion === "failure"` (accounting for `continue-on-error: true` on the `baseline` job in `portable.yml`).
- `checkStaticCheckForMerge({ files, headRefOid, baseOid, body, readVerdictForHead, isBaseShaStaticRed })`:
  - If `!needsStaticGate(files)` → clear (docs/direct-only PRs need no CI wait).
  - If `verdict.isGreen` → clear.
  - **Deadlock-free red-`main` repair escape hatch:** if `body` contains `Static-check-inherited: <non-empty reason>` AND (`verdict.isBaseRed` OR `isBaseShaStaticRed(baseOid)` is true — checking a trusted unfiltered `portable.yml` run for `head_sha === baseOid` where `"Static checks (Linux)"` concluded `"failure"`), allow it; refuse `Static-check-inherited:` when `main` is not proven red.
  - Otherwise return one crisp blocker telling the builder to dispatch `gh workflow run portable.yml --ref <branch> -f group=static` (~90s) and wait for `Static checks (Linux)` to pass.
- Wire `checkStaticCheckForMerge` into `scripts/doors/merge-pr.ts` (for `baseRefName === "main" && !ignoreBase`), bounded (`GH_TIMEOUT_MS = 15_000`), fail-closed on unreadable GitHub responses.

### 2. Update workflow docs & rules (owner decision of 26 Dec 2026)
- `AGENTS.md`: update "Landing on main" — `Static checks (Linux)` (~90s) now gates `main` for non-direct PRs; slow suites (Voice, Server, Swift, Windows) still never hold a landing.
- `docs/workflow.md`: update Priorities, Builder sequence, and Decisions table with the 26 Dec 2026 owner decision (revising 19 Dec).
- `CONTRIBUTING.md`: update Owner publication to match.

## Verification
- Unit tests in `scripts/doors/static-gate.test.ts`:
  - Direct-only PRs pass without a static run; empty file list and `prompts/**/*.md` require the static gate.
  - Production PR with green `Static checks (Linux)` on `Life CI [scoped-branch]` / `Life CI` / `Promote ...` passes; `[filtered:` is rejected.
  - Production PR with missing, pending, or failed `Static checks (Linux)` is refused.
  - `Static-check-inherited:` is allowed ONLY when `Base / Static checks (Linux)` failed on the PR run (both job failure and `continue-on-error` step failure) OR `Static checks (Linux)` failed on `baseOid`, and refused otherwise.
- `bun test scripts/doors/static-gate.test.ts scripts/gates/check-scope.test.ts scripts/gates/instructions-paths.test.ts`.
- Independent strict PR review before landing on `main`.
