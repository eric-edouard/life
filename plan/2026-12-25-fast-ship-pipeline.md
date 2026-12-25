# Plan: Faster public release pipeline & single-command `promote.sh ship`

Date: 2026-12-25
Owner request: Full send the fastest-path release improvements with clean separation of concerns (zero yo-yo against past week's decisions, zero weakened invariants).

## Scope (smallest complete change)

### 1. Build & sign Android in parallel with macOS/Windows (saves ~8 min + eliminates 404 window)
- In `.github/workflows/android-release.yml`:
  - Add optional `workflow_call` input `publish` (`type: boolean`, `default: true`).
  - Gate its `publish` job with `if: github.ref_type == 'tag' && (github.event_name != 'workflow_call' || inputs.publish)` so standalone `workflow_dispatch` runs on a tag still publish (avoiding GitHub Actions' `null == false` coercion).
- In `.github/workflows/release.yml`:
  - Add `android-build` (`needs: prepare`, `if: "!cancelled() && github.event_name == 'push' && vars.LIFE_ANDROID_RELEASE == 'enabled'"`, `permissions: { contents: write, id-token: write, attestations: write }`, `uses: ./.github/workflows/android-release.yml`, `with: { publish: false }`, `secrets: inherit`) so Gradle builds and signs `Life.apk` in parallel with macOS, Windows, and iOS TestFlight.
  - Keep `publish` depending only on `[prepare, release, t3-lookup, stage, windows]` so an Android failure still never blocks desktop publication.
  - Replace the post-publish `android` job with `android-publish` (`needs: [prepare, publish, android-build]`, `if: "!cancelled() && needs.publish.result == 'success' && needs.android-build.result == 'success' && vars.LIFE_ANDROID_RELEASE == 'enabled'"`, `permissions: { contents: write, id-token: write, attestations: write }`, `env: { LIFE_VERSION: ${{ needs.prepare.outputs.version }} }`) which checks out the repo, downloads `Life-android-${{ needs.prepare.outputs.version }}`, runs `apps/android/release/check.sh Life.apk "$LIFE_VERSION"`, runs `actions/attest-build-provenance`, and uploads `Life.apk` via `gh release upload`.

### 2. Move `release-cache.yml` off starved `macos-15` to `macos-26`
- `.github/workflows/release-cache.yml` line 32: `runs-on: macos-15` → `runs-on: macos-26` (consistent with `release.yml`'s `stage` job; both carry Xcode 26.3).

### 3. Single-command `tools/promote.sh ship [vX.Y.0]` (clean separation of concerns)
- Keep `tools/promote.sh` as a thin 5-line dispatcher (`ship` validates args via `scripts/release/release-ship.ts wait`, then immediately runs `tools/promote.sh release [vX.Y.0]`).
- Add `scripts/release/release-ship.ts` (`waitForPromotionToInclude` + CLI):
  - Validates optional version matches `^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$` and rejects extra args upfront.
  - Pins `TARGET` from `origin/main` (after a fresh fetch).
  - Polls every 30s (bounded to 4 hours):
    1. Non-fatal `git fetch origin production` (retries next tick on transient lock races).
    2. If `origin/production` already contains `TARGET` (`git merge-base --is-ancestor`), returns ready.
    3. Reads promotion state (`life-promotion.json` + `life-promotion-paused`): fails loudly if `phase === "escalated"` or promotion is paused.
    4. Whenever `phase === "idle"` (including after an earlier in-flight or repaired batch finishes), kicks `$ST/promote.sh now` (non-fatal if lock is busy) so we never wait 30 min for `LIFE_PROMOTION_INTERVAL_MIN`.
- Zero new state files, zero lock changes; keeps `release-tags` approval strictly in the caller the owner authorized.

## Verification
- `bun test scripts/release/release-ship.test.ts scripts/gates/android-release-workflow.test.ts scripts/gates/platform-versions.test.ts` (including workflow structure assertions on `release.yml` and `android-release.yml` + `release-ship.ts` unit tests for immediate ready, idle kick, escalation/pause refusal, fetch retry, timeout, and version validation).
- `zsh -n tools/promote.sh` + `bun run lint:changed`.
- Independent strict PR review before landing on `main`.
