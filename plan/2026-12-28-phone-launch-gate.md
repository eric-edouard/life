# Phone 1 MB Stack Launch Gate

Close the gate gap from the 28 Dec 2026 crash (`908f847038`, fixed in `#6315` / `1308f26bd4`): no iPhone build is offered over the air or to TestFlight unless the optimised (`Release`) app of that commit opens paired on made-up data and stays open under a 1 MB main-thread stack.

## One choke point covering all four routes

All four offered iPhone build routes go through `archivePhone` in `scripts/release/phone-archive.ts`:

1. **GitHub Actions (`.github/workflows/phone-build.yml`)** — runs `bun scripts/release/phone-archive.ts --out ...`.
2. **Private compile command (`LIFE_PHONE_COMPILE`)** — runs `phone-archive.ts` and packs `Life.xcarchive`.
3. **Local OTA fallback (`scripts/release/install-phone-ota.ts`)** — `archiveLocalPhone` calls `archivePhone`.
4. **TestFlight (`scripts/release/testflight.ts` / `testflight-delivery.ts`)** — `testflight-ipa.ts archive` calls `archivePhone`.

No other route produces an offered iPhone `.xcarchive` or `.ipa` (`install-phone-usb.ts` is USB dev install only).

Inside `archivePhone`:
- Fail fast before archiving if no available iOS Simulator runtime with an iPhone device type exists (`LaunchCheckUnavailable`, prefers `iPhone-Duo` and falls back to the newest available iPhone when Duo is absent on a runner).
- Run `xcodegen` and `xcodebuild archive` as today.
- Run `verifyPhoneLaunch` (`scripts/release/phone-launch-check.ts`): builds `Release` for `generic/platform=iOS Simulator` (`ARCHS=arm64`, `ONLY_ACTIVE_ARCH=YES`, `DEBUG_INFORMATION_FORMAT=dwarf`, sharing `archive.packages` with `SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) DEBUG`), patches `LC_MAIN`'s stack size in pure TypeScript to `1024 * 1024`, ad-hoc re-signs a scratch copy, sweeps stale `life-launch-gate-<pid>-<ts>` simulators (dead PID or older than 2 hours), creates an ephemeral simulator, boots via `bootStatus` (900 s CI, 300 s local), installs and launches paired (`OP1.json` + `fixtures/`), waits up to 60 s for the first call to fake Life (failing at once on death; relaunching once if alive for 60 s with 0 calls), and requires 9 more seconds alive after the first call.
- Every subprocess/wait is bounded (`group: true` on the simulator build, every `TimedOut` mapped to `LaunchCheckUnavailable`); `finally` and `SIGTERM`/`SIGINT`/`SIGHUP` handlers always shut down and delete the ephemeral simulator; any failure removes the unverified `.xcarchive`.

## Two distinct outcomes

1. **Launch died or never called fake Life (`LaunchCheckFailed`, exit `65`) — failure of the commit:**
   - `phone-archive.ts` and `testflight-ipa.ts` exit `65`.
   - In `.github/workflows/phone-build.yml`, `Archive` fails (conclusion `failure`) -> `phone-ci-archive.ts` throws `ArchiveStepFailed`.
   - `runCompileCommand` maps exit `65` to `LaunchCheckFailed`; `archiveByCommandThenGitHub` and `archiveWithFallback` never fall back to another compiler on `LaunchCheckFailed` or `ArchiveStepFailed`.
   - `install-phone-ota.ts` exits non-zero (non-75) -> `tools/release-main.sh` records `phone.failed` and never retries the commit.
   - TestFlight aborts before export/upload.

2. **Missing simulator, runtime, machine, or timeout (`LaunchCheckUnavailable`, exit `75`) — could not check:**
   - `phone-archive.ts` and `testflight-ipa.ts` exit `75`.
   - In `.github/workflows/phone-build.yml`, `Archive` records `rc=75` and exits `0`, then a conditional `Simulator unavailable` step exits `75` so `Archive` is not the failed step and `Pack`/`upload-artifact` never run -> `phone-ci-archive.ts` treats it as `NoPhoneArchive` (not `ArchiveStepFailed`).
   - `archiveByCommandThenGitHub` tries GitHub on exit `75`; if neither can check, `install-phone-ota.ts` prints `PHONE_NO_MAC <reason>` and exits `75` -> `tools/release-main.sh` waits and retries later, never shipping unchecked.
   - Local fallback `LaunchCheckUnavailable` also prints `PHONE_NO_MAC <reason>` and exits `75`.
   - TestFlight automated delivery (`deliverQueuedAttempt`) keeps the attempt `queued`, waits 15 minutes between retries, and mails once.

## Proof

- Unit tests for Mach-O `LC_MAIN` patching, alive+calls checks, runtime lookup, compile-command exit `65` vs `75`, `archiveWithFallback` non-fallback on commit failure, GitHub `Archive` vs `Simulator unavailable` failed-step reading, and `release-main.sh` wait vs fail.
- Live proof on the build Mac through `scripts/release/phone-launch-check.ts`: **FAILS** (exit `65`) on `908f847038`'s app code and **PASSES** (exit `0`) on `origin/main` (`1308f26bd4`), with elapsed seconds measured.
- `bun run lint:changed` and GitHub `portable.yml` `static` group green on the PR head.
