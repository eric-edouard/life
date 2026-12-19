# Hosted Mac cache save, proof reuse, and pruning [REVIEWING]

Created: 2026-12-17
Updated: 2026-12-17
Branch: t3/hosted-cache-reuse-prune
PRs: https://github.com/eric-edouard/life/pull/3445

Fix three hosted CI caching defects in `.github/workflows/portable.yml`, `scripts/gates/hosted-check.ts`, and `scripts/gates/hosted-plan.ts`:

1. Save `main`'s Swift build cache whenever every build step in `runApplePhases` succeeds, even if lint or index-scan steps fail.
2. Re-enable proof-cache reuse for unfiltered, non-promotion branch dispatches while keeping promotion runs full.
3. Prune older `swift-build-v2-*` caches on `refs/heads/main` after a successful save, keeping the newest 2, in a zero-checkout job with `actions: write` only on that job.

Keep `mapPool(builds, 1, ...)` build parallelism untouched (#3264), add no build-only main mode, and keep proof saving strictly on `if: success() && inputs.filter == ''`.

## Milestones

- [x] Plan reviewed and cleared · M01
- [x] Build-cache save on `builds_ok`, dispatch proof reuse, and cache prune implemented · M02
- [x] Unit tests, workflow script tests, and `actionlint` green · M03
- [x] Live proof on a throwaway branch (second dispatch skips `apple`; red-lint save logic verified) · M04
- [ ] PR opened, independent Claude Opus strict review cleared, landed via `tools/merge-pr.sh` · M05

## Affected files and callers

- `.github/workflows/portable.yml` — proof lookup steps, `plan` step args, `check` job outputs and build-cache save steps, new `prune` job, and `result` job `STATE` when all requested groups are skipped.
- `scripts/gates/hosted-check.ts` — emit `builds_ok=true|false` right after `mapPool(builds, 1, ...)` in `runApplePhases` via `--github-output`.
- `scripts/gates/hosted-plan.ts` — accept `--ref`, `--title`, `--filter`; apply `skipGroups` for eligible branch `workflow_dispatch` runs while keeping promotion runs, filtered runs, non-branch refs, and `push` full.
- `scripts/gates/hosted-check.test.ts`, `scripts/gates/hosted-plan.test.ts` — behavior tests covering all input classes and executing the literal `prune` step script with a stubbed `gh`.
- Callers checked: `scripts/doors/promotion-run.ts` (`PASSED` accepts `"skipped"` for `prune` on `promote/*`; promotion runs stay full), `scripts/gates/hosted-proof.ts` (reads actual completed jobs per run, never assumes skipped jobs passed), `scripts/gates/script-helpers.test.ts` (`portable.yml` concurrency invariant unchanged).

## Proposed design and input classes

### 1. Build-cache save on `builds_ok == 'true'`

- `hosted-check.ts` adds `--github-output` and writes `builds_ok=true` right after `mapPool(builds, 1, ...)` when `builds.length > 0 && buildFailed.length === 0`, else `builds_ok=false` (before `indexScans` / `periphery` and before exiting non-zero on lint or index failures).
- In `portable.yml`:
  - `Run synthetic checks` (`id: run-checks`) passes `--github-output "$GITHUB_OUTPUT"`.
  - `Prepare Swift build cache` (`id: prepare-swift-cache`) runs `if: "!cancelled() && matrix.group == 'apple' && inputs.filter == '' && github.ref == 'refs/heads/main' && steps.swift-build-cache.outputs.cache-hit != 'true' && steps.run-checks.outputs.builds_ok == 'true'"`.
  - `Save Swift build cache` (`id: save-swift-cache`) uses the same guard plus `&& steps.prepare-swift-cache.outcome == 'success'`.
  - `Write group proof marker` and `Save group proof cache` remain `if: success() && inputs.filter == '' && matrix.group != 'static' && matrix.proofKey != ''`.
- Input classes:
  - `main`, `apple`, unfiltered, cache miss, builds pass, lints/periphery pass -> saves build cache and proof cache.
  - `main`, `apple`, unfiltered, cache miss, builds pass, lints or periphery fail -> `builds_ok=true`, saves build cache, job fails, does NOT save proof cache.
  - `main`, `apple`, unfiltered, cache miss, any build fails -> `builds_ok=false`, does NOT save.
  - `main`, `apple`, unfiltered, cache miss, earlier setup fails or `run-checks` crashes before emitting -> `builds_ok=''`, does NOT save.
  - `main`, `apple`, unfiltered, cache miss, `prepare-swift-cache` fails -> `outcome != 'success'`, does NOT save.
  - `main`, `apple`, exact cache hit (`cache-hit == 'true'`) -> does NOT re-save.
  - `inputs.filter != ''`, non-`apple` group, non-`main` ref, or cancelled run -> does NOT save.

### 2. Proof reuse on branch `workflow_dispatch`

- `hosted-plan.ts` adds pure helpers `isPromotionRun(ref, title)` and `canReuseProofForEvent({ eventName, filter, ref, title })`:
  - Promotion run: `(title ?? "") !== ""` OR normalized `ref` starts with `refs/heads/promote/` or `promote/`.
  - `workflow_dispatch` may apply `skipGroups` only when `filter` is empty, not a promotion run, and `ref` starts with `refs/heads/` (fail-closed if `ref` is missing, empty, or `refs/tags/*`).
  - `static` is never skipped. `push` never skips.
- In `portable.yml`:
  - Pass `DISPATCH_FILTER`, `DISPATCH_GROUP`, `DISPATCH_TITLE` through `env:` (no `${{ inputs.* }}` interpolated into shell strings) and pass `--ref="$GITHUB_REF" --title="$DISPATCH_TITLE" --filter="$DISPATCH_FILTER"` to `hosted-plan.ts`.
  - Guard `proof-voice`, `proof-application`, and `proof-apple` lookups with:
    `(github.event_name == 'pull_request' || (github.event_name == 'workflow_dispatch' && github.ref_type == 'branch' && inputs.title == '' && inputs.filter == '' && !startsWith(github.ref, 'refs/heads/promote/'))) && steps.digests.outputs.<group>_key != '' && (github.event_name != 'workflow_dispatch' || inputs.group == '' || inputs.group == 'all' || inputs.group == '<group>')`.
  - Update `result` job `STATE` so a branch dispatch where every requested group was skipped by proof reuse (`needs.plan.result == 'success' && needs.check.result == 'skipped' && needs.plan.outputs.has_jobs == 'false'`) reports `success` instead of `failure`.
- Input classes:
  - Branch dispatch (`refs/heads/t3/feat`, `title=""`, `filter=""`), `group=all`, proven `apple` -> skips `apple`, runs remaining groups.
  - Branch dispatch (`refs/heads/t3/feat`, `title=""`, `filter=""`), `group=apple`, proven `apple` -> `matrix=[]`, `has_jobs=false`, `check` skipped, `result` reports `success`.
  - Branch dispatch with `skipGroups: ["static"]` -> keeps `static`.
  - Promotion dispatch with non-empty `title` (including whitespace) on any ref -> runs full, ignores `skipGroups`.
  - Promotion dispatch on `refs/heads/promote/*` (or `promote/*`) with empty `title` -> runs full, ignores `skipGroups`.
  - Filtered dispatch (`filter != ""`) -> runs full requested group, ignores `skipGroups`.
  - Tag or missing/empty ref dispatch (`refs/tags/*`, `""`, `undefined`) -> fail-closed, runs full.
  - `push` to `refs/heads/main` -> runs `apple`, ignores `skipGroups`.
  - Branch dispatch on `refs/heads/main` with empty `title` and `filter` -> treated as branch dispatch (reuses exact digest proven on `main`); `push` to `main` still always runs `apple`.

### 3. Prune older `swift-build-v2-*` caches on `refs/heads/main`

- Keep `plan` and `check` read-only (no `permissions:` override; top-level `contents: read`).
- In `prepare-swift-cache`, write `cache_key` (the exact `swift-build-v2-xcode-27.2-<hash>-<sha>` key passed to `save-swift-cache`) to `$GITHUB_OUTPUT`.
- Expose `check.outputs.saved_swift_build_key: ${{ steps.save-swift-cache.outcome == 'success' && steps.prepare-swift-cache.outputs.cache_key || '' }}`. Because the GitHub Actions runner skips empty job outputs (`Runner.Worker/JobExtension.cs`), non-Apple matrix legs (which emit `''`) never overwrite Apple's saved key regardless of leg completion order.
- Add a dedicated zero-checkout `prune` job (`needs: check`, `runs-on: ubuntu-24.04`, `timeout-minutes: 2`) with `permissions: { actions: write }` only on `prune`:
  - `if: "!cancelled() && github.ref == 'refs/heads/main' && needs.check.outputs.saved_swift_build_key != ''"`
  - Explicit `GH_TOKEN: ${{ github.token }}` and `SAVED_KEY: ${{ needs.check.outputs.saved_swift_build_key }}` in step `env:`.
  - Lists caches with `gh cache list --repo "$GITHUB_REPOSITORY" --ref refs/heads/main --key swift-build-v2- --sort created_at --order desc --limit 100 --json id,key,ref,createdAt`.
  - Because `actions/cache/save` can warn and exit 0 after an upload failure, `jq` requires `any(.[]; .key == $saved_key)` among entries matching `.ref == "refs/heads/main" and (.key | startswith("swift-build-v2-"))` before outputting any ID to delete. If `$saved_key` is absent, deletes 0 entries.
  - Otherwise sorts by `[.key == $saved_key, .createdAt, .id] | reverse`, keeps the newest 2 (guaranteeing `$saved_key` + newest prior entry), and deletes `.[2:] | .[].id` via `gh cache delete "$id" --repo "$GITHUB_REPOSITORY"`.
  - Tolerates 404 / not-found (concurrent LRU eviction) with a warning and continues; fails visibly on non-404 errors (e.g. 403).
- Input classes:
  - `main` save succeeded and `$saved_key` is present in listing (green or red-lint `check`) -> `prune` runs, keeps `$saved_key` + newest other (2 total), deletes older entries.
  - `save-swift-cache` exited 0 after a silent upload failure (`$saved_key` absent from listing) -> deletes 0 entries, exits 0.
  - Multi-leg `check` matrix on `main` (Apple finishes first or Linux finishes first) -> non-Apple legs emit `''` so `saved_swift_build_key` stays Apple's key.
  - 0, 1, or 2 entries -> deletes none, exits 0.
  - 3+ entries (unsorted timestamps, tied timestamps with distinct IDs) -> keeps newest 2, deletes the rest.
  - Non-matching keys (`swift-deps-*`, `swift-tools-*`, `hosted-proof-*`) or non-`main` refs in response -> untouched.
  - 404 on one delete -> warns and continues deleting remaining old IDs; non-404 error fails the step.
  - Non-`main` ref (feature branch, `promote/*`), cache hit, `builds_ok != 'true'`, failed save, or cancelled run -> `prune` skipped.

## Plan review notes

- Independent plan review (`codex/gpt-6.3-astra`, `Plan: reshape`) caught two pruning blockers, both folded above:
  1. Require the exact attempted `SAVED_KEY` in `main`'s cache listing before deleting anything (`actions/cache/save` can exit 0 after a failed upload).
  2. Emit the exact key only from the successful Apple save and `''` elsewhere (never explicit `'false'`), so later Linux matrix legs cannot overwrite Apple's output.

## Verification plan

- Unit tests:
  - `scripts/gates/hosted-check.test.ts`: `runApplePhases` emits `builds_ok=true` when linters or periphery fail and all builds pass, `builds_ok=false` when any build fails or builds list is empty; workflow schema checks `check`/`plan` have no elevated permissions, `prune` has `actions: write` only with no `uses:`, `result` handles `check == 'skipped' && has_jobs == 'false'`; execute `prune` step `run:` with a stubbed `gh` covering 0/1/2/7 entries, unsorted/tied timestamps, mixed keys/refs, and 404 vs 403.
  - `scripts/gates/hosted-plan.test.ts`: branch dispatch skips proven groups (`all` and single-group -> empty matrix), keeps `static`, never skips for promotion (`title`, `promote/*`), filtered dispatch, tag/missing ref, or `push`.
- Static checks: `actionlint .github/workflows/portable.yml`, `bun test --isolate scripts/gates/hosted-plan.test.ts scripts/gates/hosted-check.test.ts scripts/gates/hosted-digest.test.ts scripts/gates/script-helpers.test.ts`, `bun run check:lint`.
- Live proof on a throwaway branch:
  - Push throwaway branch, dispatch `portable.yml` `-f group=apple` twice on unchanged digest -> verify first run runs & saves proof, second run skips `apple` (`check` skipped, `result` posts `success`).
  - Red-lint save logic verified via `runApplePhases` test + `actionlint` + workflow condition assertions (since `refs/heads/main` guard prevents saving build cache from a throwaway branch).

## Outcome

- Local checks: `actionlint .github/workflows/portable.yml` (0 warnings), 49/49 unit tests in `hosted-plan.test.ts`, `hosted-check.test.ts`, `hosted-digest.test.ts`, and `script-helpers.test.ts`, `tsc --noEmit` (clean), and `bun run check:lint` (within ceiling, 0 blocking).
- Live throwaway branch (`t3/hosted-cache-proof-rehearsal`, deleted after verification):
  - Run #1 (`50091816953`, `group=apple`): `Plan checks` 25s -> `iOS & macOS Swift checks (macOS)` 6m45s (success, saved `hosted-proof-v2-apple-*`), `Prune Swift build caches` skipped, `Report dispatch result` 5s (success).
  - Run #2 (`50095493251`, `group=apple`, unchanged digest): `Plan checks` logged `Planned hosted groups (workflow_dispatch): none (reused: apple)`, `check` skipped in 0s, `Prune Swift build caches` skipped in 0s, `Report dispatch result` posted `Life CI / apple: success` in 5s (55s wall time, 0s Mac time).
- Pre-change Mac job times on `xcode-27` (stale 12:45 cache): 7m07s–11m06s (median 8m41s; 17 Dec audit ~8m45s). Live Run #1 ran in 6m45s; Run #2 skipped Mac completely (0s).
