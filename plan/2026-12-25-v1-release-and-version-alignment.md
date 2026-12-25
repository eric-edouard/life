# Plan: v1.0.0 full-platform release, version alignment & simple promotion flow

Date: 2026-12-25
Owner request:
- Full promote & public release of **v1.0.0** across all 4 platforms (macOS, Windows, Android, iOS) — out of beta.
- Review and simplify the promotion/release flow so one dead-simple command launches everything cleanly.
- Align versions deterministically across **iOS, Android, macOS, and Windows** (at least `major.minor`, independent of patch/build number) and **gate** it.

## Current state & gaps

1. **Flow today** (`tools/promote.sh`):
   - `tools/promote.sh now` promotes `main` → `production` (patch tag `vX.Y.Z`).
   - `tools/promote.sh release [vX.Y.0]` cuts a public release from `production`: launches privacy audit + changelog agent → tags `vX.Y.0` → auto-approves GitHub `.github/workflows/release.yml` (macOS + Windows + Android, all enabled via `LIFE_WINDOWS_RELEASE=enabled` and `LIFE_ANDROID_RELEASE=enabled`) → signing Mac's LaunchAgent picks up iOS TestFlight (`testflight-delivery.ts`) on its next 5-min tick.
   - **Gaps**:
     - `tools/promote.sh release` waits up to 5 minutes for the LaunchAgent to enqueue/start iOS TestFlight instead of kicking `$ST/promote.sh step` detached as soon as `prepare` succeeds (and again on completion).
     - No concise one-line summary of what `tools/promote.sh release` is launching across all 4 platforms.
2. **Version stamping today**:
   - **macOS** (`scripts/packaging/app.ts`, `release.yml`): `CFBundleShortVersionString` & `CFBundleVersion` = `LIFE_VERSION` (`X.Y.0`). Aligned.
   - **Windows** (`scripts/packaging/windows.ts`, `release.yml`): Velopack & `LIFE_VERSION` = `X.Y.0`. Aligned.
   - **Android** (`apps/android/app/build.gradle.kts`, `wear/build.gradle.kts`, `android-release.yml`, `apps/android/release/check.sh`): `versionName` = `LIFE_VERSION` (`X.Y.0`), `versionCode` = `major*10M + minor*10k + patch`, verified by `check.sh`. Aligned.
   - **iOS (GAP)**: `apps/ios/project.yml` sets `MARKETING_VERSION: "1.0"` in `settings.base`, and none of the 7 targets (`LifeApp`, `LifeWidgets`, `LifeNotificationService`, `LifeNotificationContent`, `LifeShare`, `LifeWatch`, `LifeWatchWidgets`) bind `CFBundleShortVersionString: $(MARKETING_VERSION)` in `info.properties` — so all 7 `Info.plist` files have literal `<string>1.0</string>` baked in. In addition, `scripts/release/testflight.ts` and `testflight-delivery.ts` pass `CURRENT_PROJECT_VERSION` to `asc xcode archive`, never `MARKETING_VERSION`.
   - **Gate (GAP)**: No gate checks that all 4 platforms deterministically stamp their version (`major.minor` aligned) from the single release tag/version.

## Design (smallest complete change)

### 1. Deterministic cross-platform version alignment
- Add a tiny shared helper `scripts/release/release-version.ts` with only production-consumed exports (`releaseVersionOf`, `latestMergedVersionTagOf`):
  - `releaseVersionOf(tagOrVersion)` → validates `v?X.Y.Z`, returns `{ full: "X.Y.Z", majorMinor: "X.Y", major, minor, patch }`.
  - `latestMergedVersionTagOf(cwd)` → reads newest merged `vX.Y.Z` tag on `HEAD` (same deterministic rule as `android-release.yml`), falling back to `"0.0.0"` when untagged.
- **iOS (`apps/ios/project.yml` + generated `Info.plist`s + `scripts/release/testflight.ts` + `scripts/release/testflight-delivery.ts`)**:
  - Bind `CFBundleShortVersionString: $(MARKETING_VERSION)` in `info.properties` of `LifeApp` and all 6 extension/Watch targets in `apps/ios/project.yml`, and regenerate the plists via `bun run ios:project`.
  - Pass `marketingVersion: releaseVersionOf(verified.version).full` (e.g. `"1.0.0"`) from `testflight-delivery.ts` into `archiveExportAndPublish` (and `latestMergedVersionTagOf(ROOT)` in manual `testflight.ts`).
  - Pass `--xcodebuild-flag=MARKETING_VERSION=${options.marketingVersion}` to `asc xcode archive`.
  - After archiving and before export/upload, verify `CFBundleShortVersionString` in `Products/Applications/Life.app/Info.plist` and every embedded `.appex` and `Watch/*.app` (and its `.appex`) matches `options.marketingVersion` (failing before export/upload on mismatch).
  - Update `scripts/release/testflight.test.ts` `fakeAscScript` to parse `--xcodebuild-flag=MARKETING_VERSION=...` and emit minimal `Products/Applications/Life.app/Info.plist`, plus add a test proving mismatched `CFBundleShortVersionString` aborts before export/upload.
- **macOS & Windows**: already derive from `LIFE_VERSION` (from the tag in `release.yml`).

### 2. Repo-wide deterministic gate
- Add `scripts/gates/platform-versions.test.ts` and register `"./scripts/gates/platform-versions.test.ts"` in `scripts/gates/static-tests.json` (so `Static checks (Linux)` and `bun run check` run it):
  - Tests `releaseVersionOf` (valid `v1.0.0`, `1.2.3`, rejects malformed/prerelease).
  - Verifies statically against the actual repo files that:
    1. `release.yml` passes `LIFE_VERSION` from the verified tag to both `release` (macOS) and `windows` jobs.
    2. `scripts/packaging/app.ts` stamps `CFBundleShortVersionString` from `LIFE_VERSION` and `scripts/packaging/windows.ts` stamps Velopack from `LIFE_VERSION`.
    3. `android-release.yml` reads `LIFE_VERSION` from the tag, `apps/android/app/build.gradle.kts` & `wear/build.gradle.kts` read `LIFE_VERSION`, and `apps/android/release/check.sh` enforces `versionName` + `versionCode`.
    4. `apps/ios/project.yml` binds `CFBundleShortVersionString: $(MARKETING_VERSION)` in `LifeApp` and all 6 extension/Watch targets (and all 7 `Info.plist` files contain `$(MARKETING_VERSION)`, not a hardcoded literal).
    5. `scripts/release/testflight-delivery.ts` passes `releaseVersionOf(verified.version).full` into `testflight.ts`, which passes `MARKETING_VERSION=` to `xcodebuild` and verifies `CFBundleShortVersionString` across the archived app/extensions before upload.

### 3. Clear, one-command full-platform release flow
- Keep `tools/promote.sh release [vX.Y.0]` as the single command (no redundant wrapper):
  - Print a concise single-line 4-platform launch banner (`Releasing <version> across macOS, Windows, Android and iOS TestFlight`) when starting.
  - In `scripts/release/release-run.ts`, add `readRunJobs` (reusing `readRunJobsIn` + `isPrepareSucceeded`) and optional `onReady` to `ApprovalIo`: fire `onReady` once when `isPrepareSucceeded` flips true, and once more after `run.status === "completed"`.
  - Wire `--on-ready-step` (in both `tools/promote.sh release` and `tools/promote.sh release-approve`) to spawn `$ST/promote.sh step` detached (stdio redirected, non-fatal, safe because `release_lock` already ran before `release-run.ts`), so `resume-if-published` enqueues `testflight.json` and kicks `testflight` immediately without waiting 5 min for launchd.

## Verification & Rollout
1. Focused tests: `bun test scripts/release/release-version.test.ts scripts/gates/platform-versions.test.ts scripts/release/testflight.test.ts scripts/release/testflight-delivery.test.ts scripts/release/release-run.test.ts`.
2. Strict paths touched (`scripts/release/**`, `tools/promote.sh`, `scripts/gates/**`) → independent PR review before landing on `main`.
3. Once landed on `main`, promote `main` → `production` via `tools/promote.sh now` (after the in-flight `Promote v0.21.3` batch finishes).
4. Cut & launch **`tools/promote.sh release v1.0.0`** (all 4 platforms already changed since `v0.21.0`).
