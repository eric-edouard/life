# Cache the Mac app window build between production runs [IMPLEMENTING]

Created: 2027-01-02
Branch: t3/cache-mac-window-build

## Goal

Cut `Build the Mac app window, unsigned` in `.github/workflows/release.yml` from ~16–19 minutes to ~2–3 minutes on `Sign production for the Mac` runs, freeing ~15 minutes of wall-clock time and scarce GitHub Mac runner capacity on every promoted version, with zero new spending and the same build verification.

## Measured baseline (2 Jan 2027)

- Four `Sign production for the Mac` runs (`53267897010`, `53272818133`, `53278095526`, `53286512973`) took 36 to 128 minutes end to end.
- With #6917 live (no DMG on `mac_only`), `Build, sign and notarize macOS` dropped to 13.3–18.6 minutes.
- `Build the Mac app window, unsigned` (`xcode-27` / `Xcode 27.2`) still runs completely cold every time: **962 to 1154 s (16.0–19.2 min)**, with `app-window.ts` alone taking 1114 s on `53267897010`.
- On the Mac mini, `~/Library/Caches/app.life.build/catalyst` is 2.3 GB uncompressed (`DerivedData` 1.4 GB, `SourcePackages` 840 MB, `xcodegen-cache` 76 KB) — ~600–800 MB compressed in GitHub Actions cache.

## Design

1. **Restore and save the Catalyst build cache in `release.yml` (`window` job):**
   - Compute the cache key in a `keys` step after checkout:
     - `xcode_build=$(xcodebuild -version | tr -s '[:space:]' '-' | sed 's/-$//')` so an Xcode image update starts clean.
     - `prefix=release-mac-window-${xcode_build}-${{ hashFiles('apps/ios/Kit/Package.resolved', 'apps/ios/Life.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved', 'apps/ios/project.yml', 'scripts/packaging/catalyst.ts') }}`
     - `key=${prefix}-${{ github.sha }}`
   - Restore with `actions/cache/restore` using `key: ${{ steps.keys.outputs.key }}` and `restore-keys: ${{ steps.keys.outputs.prefix }}-` (no cross-deps fallback, so dependency or project changes start fresh and never accumulate bloat).
   - Cached paths (matching `buildCatalystApp` in `scripts/packaging/catalyst.ts` and `portable.yml`'s Swift cache):
     - `~/Library/Caches/app.life.build/catalyst/DerivedData`
     - `~/Library/Caches/app.life.build/catalyst/SourcePackages`
     - `~/Library/Caches/app.life.build/catalyst/xcodegen-cache`
     - `.build/catalyst-cache-mtimes.json`
     - `apps/ios/Life.xcodeproj/project.pbxproj`
     - `apps/ios/Life.xcodeproj/xcshareddata/xcschemes`
   - Before `bun scripts/packaging/app-window.ts`, restore content-verified nanosecond mtimes:
     `bun scripts/gates/swift-cache-mtimes.ts restore --manifest .build/catalyst-cache-mtimes.json`
     (relative manifest path, because `swift-cache-mtimes.ts` joins it with `cwd`).
   - After `bun scripts/packaging/app-window.ts` succeeds, only when `github.ref == 'refs/heads/production' && steps.window-cache.outputs.cache-hit != 'true'`:
     - Clean `~/Library/Caches/app.life.build/catalyst/DerivedData/Logs` and `DerivedData/SourcePackages` (same as `portable.yml`).
     - Run `bun scripts/gates/swift-cache-mtimes.ts save --manifest .build/catalyst-cache-mtimes.json`.
     - Save the cache under `${{ steps.keys.outputs.key }}` with `actions/cache/save` (`continue-on-error: true`? No, default or `continue-on-error: true` so a transient cache upload error never blocks a release — let's use `continue-on-error: true` on restore/save so cache hiccups never break a release!).
     - Expose `saved_window_cache_key` job output only when `steps.save-window-cache.outcome == 'success'`.

2. **Prune older window caches on `production` (`prune-window-cache` job):**
   - Separate Linux job (`runs-on: ubuntu-24.04`, `timeout-minutes: 2`, `permissions: actions: write`, NO checkout / no repo code), matching `portable.yml:prune-swift-cache` and `release-cache.yml:prune`.
   - `needs: window`, `if: always() && github.ref == 'refs/heads/production' && needs.window.outputs.saved_window_cache_key != ''`.
   - Verifies `saved_window_cache_key` exists on `refs/heads/production`, then deletes older `release-mac-window-` entries on `refs/heads/production`, keeping at most 1 entry.
   - `release` does not depend on `prune-window-cache` (`needs: [prepare, window]`), so pruning adds zero time to the release path.

## Trust, correctness and failure boundaries

- **No secrets in `window`:** `window` has `contents: read` and `persist-credentials: false`. Only `refs/heads/production` writes to `refs/heads/production`'s cache scope.
- **No stale code or version:** `swift-cache-mtimes.ts` restores mtimes only when file SHA-256 matches; changed files keep checkout's `now` mtime and recompile. `apps/ios/project.yml`'s `Stamp the build` script has `basedOnDependencyAnalysis: false`, and `checkWindowBuild` rejects any window whose `build-stamp.txt` != `HEAD` or `Info.plist` version != `LIFE_VERSION`.
- **Cache failures never fail a release:** `restore` and `save` use `continue-on-error: true`; a miss or upload failure falls back to a clean build.
- **Tag runs (`v*`) unaffected:** Tag runs cannot read `refs/heads/production` caches, miss cleanly, do not save tag-scoped caches, and build cold as today.
- **Cache budget:** At most 1 entry (~600–800 MB compressed) kept on `refs/heads/production`.

## Verification

- Unit/workflow test in `scripts/packaging/app-window.test.ts` asserting on `.github/workflows/release.yml`:
  - `window` restores and saves `release-mac-window-` with `swift-cache-mtimes.ts` restore/save, relative manifest path, `production`-only save, and `continue-on-error: true` on cache steps.
  - `prune-window-cache` has `actions: write`, no checkout, runs only on `refs/heads/production`, and is not in `release.needs`.
- Hosted `group=static` green on exact PR head.
- Live proof on next two `Sign production for the Mac` runs after promotion (first saves, second restores and logs a much faster `app-window.ts`).
