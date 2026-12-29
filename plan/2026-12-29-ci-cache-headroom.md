# CI cache headroom and release-cache Mac gate [REVIEWING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/ci-cache-headroom
PRs: pending

Stop GitHub Actions' 10 GB repo cache ceiling from evicting `release-*` caches within hours of creation, and stop `release-cache.yml`'s `warm-mac` job from competing with an active or completed `release.yml` run for hosted macOS runners.

## Milestones

- [x] Independent plan review passes · M01
- [x] Workflow changes (`release-cache.yml`, `portable.yml`, `windows-codex.yml`) + unit/contract tests · M02
- [ ] Local tests + static checks green, PR opened, independent strict PR review passes · M03
- [ ] Landed on `origin/main` via `tools/merge-pr.sh` + `intent-verifier` PASS · M04

## Root cause observed live (29 Dec 2026)

1. Live repo cache usage hit **10.47 GB / 10 GB** (45 caches), evicting 100% of `release-mac-build-*` (36m Mac warm-up) and `release-windows-pkg-*` (16m Windows warm-up) in <3 hours.
   - `refs/heads/main` held `4.33 GB` in two `swift-build-v2-*` copies (`portable.yml` `.[2:]`), leaving ~0.6 GB headroom once `gradle` (`1.18 GB`), `release-mac-build` (`~1.5 GB`), `release-windows-pkg` (`0.68 GB`), `dotnet-vpk` (`0.52 GB`), and `bun-cache-*` (`0.82 GB`) coexist.
   - Non-`main` branches (`t3/*`, `promote/*`, `fix/*`) held **3.81 GB** across 31 branch-scoped caches (`dotnet-vpk-1.2.161-Windows` 1.55 GB across 3 branches, `bun-cache-macOS` 0.72 GB across 3 branches, `bun-cache-Windows` 0.59 GB across 2 branches, `swift-deps-xcode-27.2` 0.37 GB across 2 branches).
2. On `v1.6.0` (28 Dec), `release.yml` started 1m53s after `production` advanced while `release-cache.yml` simultaneously ran `warm-mac` on `macos-26` (36m), competing for hosted macOS runners for a cache `release.yml` started too early to use. (`#6381` already moved Windows T3 staging to `ubuntu-24.04` on `main`.)

## Affected files and callers

- `.github/workflows/release-cache.yml` — add read-only zero-checkout `plan-mac` Linux gate job before `warm-mac`.
- `.github/workflows/portable.yml` — prune `swift-build-v2-*` to newest verified 1 (`.[1:]`); switch `bun-cache-*` and `swift-deps-xcode-27.2-*` from `actions/cache@` to `actions/cache/restore@` + `refs/heads/main`-only `actions/cache/save@`.
- `.github/workflows/windows-codex.yml` — switch all `bun-cache-*` and `dotnet-vpk-1.2.161-*` steps from `actions/cache@` to `actions/cache/restore@`, saving only on `refs/heads/main` in `installer` (avoiding parallel save races and branch duplicates; `windows-speech-weekly.yml` also refreshes both keys on `main` twice a week).
- `scripts/gates/hosted-check.test.ts` — update `prune` test for `.[1:]` retention and add assertions verifying main-only cache saves in `portable.yml` and `windows-codex.yml`.
- `scripts/gates/script-helpers.test.ts` — preserve `release-cache-boundary` invariants (`contents: read` top-level, no `secrets.`, `warm-*` checkouts `ref: production`, `prune` unchanged) and execute the literal `plan-mac` script against a stubbed `gh` across all input classes.
- Callers checked: `scripts/gates/hosted-check-workflows.test.ts` (`boundedMacJobs` still contains `release-cache.yml:warm-mac` with `mac-slot-main`), `scripts/doors/promotion-run.ts` (unchanged), `.github/workflows/release.yml` (unchanged; continues to restore `release-*` caches only).

## Proposed design and input classes

### 1. `release-cache.yml` — `plan-mac` gate before `warm-mac`

- Workflow-level `permissions` remains `{ contents: read }` (zero secrets, no write access on warm jobs).
- New `plan-mac` job:
  - `if: github.ref == 'refs/heads/main'`
  - `runs-on: ubuntu-24.04`, `timeout-minutes: 5`, no checkout.
  - `permissions: { contents: read, actions: read }` (read-only).
  - `outputs: { run_mac: ${{ steps.decide.outputs.run_mac }} }`.
  - Step `decide` (`env: { GH_TOKEN: ${{ github.token }}, EVENT_NAME: ${{ github.event_name }} }`):
    1. If `EVENT_NAME == "workflow_dispatch"`, emit `run_mac=true` (explicit manual warm escape hatch).
    2. Read `production` commit SHA via `gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/production" --jq '.object.sha'`. On command failure or non-40-hex SHA, warn and emit `run_mac=true` (fail-open).
    3. Query `gh api "repos/$GITHUB_REPOSITORY/actions/workflows/release.yml/runs?head_sha=$sha&per_page=20"`. On command failure or invalid JSON, warn and emit `run_mac=true` (fail-open).
    4. Check with `jq` whether any run has `.event == "push"` AND (`.status != "completed"` OR `.conclusion == "success"`). If so, log the matching run id/status/conclusion and emit `run_mac=false`; otherwise emit `run_mac=true`.
- `warm-mac` adds `needs: [plan-mac]` and `if: github.ref == 'refs/heads/main' && needs.plan-mac.outputs.run_mac == 'true'`. `warm-windows-t3`, `warm-windows-pkg`, and `prune` (`if: always() && github.ref == 'refs/heads/main'`) stay unchanged.
- Input classes for `plan-mac` (all tested by executing the literal step script with stubbed `gh`):
  - `EVENT_NAME=workflow_dispatch` -> `run_mac=true` (even if a tag run succeeded on `production`).
  - Active `push` tag run (`queued` / `in_progress`) on `production` SHA -> `run_mac=false`.
  - Completed `success` `push` tag run (`v1.6.0` or Option B `v1.6.0-rc.1`) on `production` SHA -> `run_mac=false`.
  - Completed `failure` or `cancelled` `push` tag run on `production` SHA -> `run_mac=true`.
  - Active or succeeded `workflow_dispatch` run of `release.yml` on `production` SHA -> `run_mac=true` (manual dry-runs or single-platform dispatches never suppress warming).
  - No `release.yml` runs on `production` SHA -> `run_mac=true`.
  - `gh api` failure on ref lookup or runs lookup, or malformed SHA/JSON -> exits 0 with `run_mac=true` (fail-open).

### 2. `portable.yml` — Keep 1 verified `swift-build-v2` cache + main-only `bun-cache` & `swift-deps`

- In `prune`: change `reverse | .[2:] | .[].id` to `reverse | .[1:] | .[].id`. Preserves `#3445`'s safety guard: `jq` still requires `any(.[]; .key == $saved_key)` on `refs/heads/main` before deleting anything, and keeps `$saved_key` as index 0.
- `bun-cache-${{ runner.os }}-${{ hashFiles('bun.lock') }}`:
  - `plan` (Linux): `actions/cache/restore@` (`id: bun-cache`) + `actions/cache/save@` after `bun install` when `github.ref == 'refs/heads/main' && steps.bun-cache.outputs.cache-hit != 'true'`.
  - `&checks` (`static`/`check`/`baseline`): `actions/cache/restore@` (`id: bun-cache`) + `actions/cache/save@` after `bun install` when `github.ref == 'refs/heads/main' && github.job == 'check' && runner.os == 'macOS' && steps.bun-cache.outputs.cache-hit != 'true'` (Linux is already saved once by `plan`, preventing parallel save races across Linux matrix legs).
  - `mac-packaged` (macOS): `actions/cache/restore@` (`id: bun-cache`) + `actions/cache/save@` after `bun install` when `github.ref == 'refs/heads/main' && steps.bun-cache.outputs.cache-hit != 'true'`.
- `swift-deps-xcode-27.2-*` in `&checks`:
  - `actions/cache/restore@` (`id: swift-deps-cache`) + `actions/cache/save@` after `Run synthetic checks` when `success() && github.job == 'check' && matrix.group == 'apple' && inputs.filter == '' && github.ref == 'refs/heads/main' && steps.swift-deps-cache.outputs.cache-hit != 'true'`.

### 3. `windows-codex.yml` — Main-only `bun-cache` & `dotnet-vpk` saves

- Switch all 7 `bun-cache-*` steps and all 3 `dotnet-vpk-1.2.161-*` steps from `actions/cache@` to `actions/cache/restore@`.
- In `installer` only (runs once per non-`inputs.release` run, avoiding parallel save races across `update`/`windows`/`installed`/`messaging`/`ask-life`/`paired`):
  - Save `bun-cache-${{ runner.os }}-${{ hashFiles('bun.lock') }}` right after `bun install` when `github.ref == 'refs/heads/main' && steps.bun-cache.outputs.cache-hit != 'true'`.
  - Save `dotnet-vpk-1.2.161-${{ runner.os }}` right after `Package Life as a release builds it` (which runs `command -v vpk >/dev/null || dotnet tool install -g vpk --version 1.2.161`) when `github.ref == 'refs/heads/main' && steps.vpk-cache.outputs.cache-hit != 'true'`.
- All jobs already handle cache misses (`bun install` / `command -v vpk || dotnet tool install`), and `windows-speech-weekly.yml` also refreshes both keys on `refs/heads/main` twice weekly.

## Verification plan

- Run `bun test scripts/gates/hosted-check.test.ts scripts/gates/hosted-check-workflows.test.ts scripts/gates/script-helpers.test.ts` locally.
- Run `actionlint` (if installed) and `git diff --check`.
- Open PR to `main`, get independent strict PR review (`--task review-strict`), let `tools/merge-pr.sh` verify green `Static checks (Linux)` and merge, then run `intent-verifier`.
