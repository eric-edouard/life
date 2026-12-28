# Phone release fallback worktree timeout [REVIEWING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/fix-phone-release-worktree-index

## Goal

Fix local phone-release fallback builds failing in `inTreeAt` (`scripts/release/phone-archive.ts`) with `error: git worktree: fatal: Could not write new index file.` when GitHub gives no macOS runner within 15 minutes and the host compiles the pinned commit locally.

## Root cause

`inTreeAt` calls `execOk(["git", "worktree", "add", "--detach", "--quiet", tree, commit], { cwd: repo })` without `timeout` or `group: true`. `execOk` defaults to `MIN` (60s) without a process group. On a busy release host, checking out all ~8,784 tracked files into a fresh scratch worktree exceeds 60s (reproduced at >79s live; `rm -rf` + `git worktree prune` alone took 30s). A 60s timeout mismatch kills `git worktree add` mid-checkout (likely leaving its child `git reset --hard` failing to write `index.lock`). `git worktree prune` and `git worktree remove` share the same 60s default without `group: true`.

Additionally, `inTreeAt` currently runs `git worktree add` outside `try/finally` and uses a single `--force` on `remove`. With `group: true`, a timeout sends `SIGKILL`, which can leave a locked partial worktree registration that `withScratchDir` + ordinary `git worktree prune` would not remove.

## Affected callers

- `scripts/release/phone-archive.ts`: `inTreeAt`
- `scripts/release/install-phone-ota.ts`: `archivePinnedLocally` (only production caller)
- `scripts/release/phone-ci-archive.test.ts`: unit tests for `inTreeAt`

## Proposed approach

1. In `scripts/release/phone-archive.ts`, define `WORKTREE_LIMIT = 10 * MIN` (import `MIN` from `@life/server/src/core/clock`) and pass `{ cwd: repo, group: true, timeout: WORKTREE_LIMIT }` to all three `git worktree` calls in `inTreeAt` (`prune`, `add`, `remove`).
2. Move `git worktree add` inside `try/finally` and use `git worktree remove --force --force <tree>` in `finally` (with `.catch(() => undefined)`), so:
   - a failed or timed-out `add` still cleans up even a locked partial registration for this scratch worktree alone,
   - `fn` never runs if `add` fails, and
   - the original error from `add` (or `fn`) is preserved.
3. Add an optional `run: typeof execOk = execOk` parameter to `inTreeAt` (defaulting to `execOk`, preserving existing callers) for deterministic testing of timeout/group options and interrupted-`add` recovery.
4. Keep the existing real-Git pinning test in `scripts/release/phone-ci-archive.test.ts` and add regression tests covering `105f4beb0`:
   - `inTreeAt` passes `{ cwd: repo, group: true, timeout: WORKTREE_LIMIT }` (`> MIN`) to `prune`, `add`, and `remove --force --force`.
   - When `add` fails/times out after creating a locked partial worktree registration (exercised against a real git repo + injected failing `add`), `fn` does not run, the original error is rethrown, and `finally` removes the locked scratch registration without touching any other worktree.
   - Rely on the existing `proc.test.ts` process-group test for descendant termination.

## Verification

- `bun test --isolate ./scripts/release/phone-ci-archive.test.ts`
- `bun run lint:changed`
- Hosted `Static checks (Linux)` on PR
- Independent strict PR review (`scripts/release/**` is strict)

## Milestones

- [x] Plan review · D01
- [x] Implement worktree timeout, group & failed-add recovery + regression tests · D02
- [ ] Strict PR review, static checks, and merge to main · D03
