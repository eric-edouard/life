# Speed up hosted Mac `apple` CI job [IMPLEMENTING]

Created: 2026-12-17
Updated: 2026-12-17
Branch: t3/speed-up-hosted-mac-job

Cut the wall time of the hosted Mac `apple` job in `.github/workflows/portable.yml` (baseline warm run `50091816953`: 6m45s; live profile run `50103413899`: 5m52s) by fixing four measured bottlenecks in order, keeping `mapPool(builds, 1, ...)` (#3264) and serial phase execution on the 3-core runner untouched, and shipping only changes that measurably help.

## Milestones

- [x] Plan reviewed and cleared (Items 1–4) · M01
- [x] Item 5 plan reviewed and cleared (Promotion-first Mac runner slot partition) · M01b
- [x] Item 1: Safe diff scoping on non-promotion branch dispatches + full input-class tests · M02
- [x] Item 2: Warm-cache `xcodebuild` invalidation fixes + isolated branch-local cache benchmark & rebuild checks · M03
- [x] Item 3: Slow Swift tests (`UploadTests`, `QuietCoreTests`) and `CaptureTests` determinism + live measurement · M04
- [x] Item 5: Promotion-first Mac runner slot partition (native bounded `concurrency` groups with `queue: max` across `portable.yml`, `phone-build.yml`, `release.yml` + aggregate capacity test) · M04b
- [ ] PR #1 (Items 1–5 measured winners) cleared by fresh Claude Opus strict review and landed via `tools/merge-pr.sh` · M05
- [ ] Post-landing live proof on fresh throwaway branches off new `main` (warm full, Mac-only, iOS-only) · M06

## Measured baseline (run `50091816953` & live profile `50103413899`)

- Setup & cache restore: ~1m50 (`bun-cache` 33s / 432 MB, `swift-build-v2` 46s / 1.19 GB).
- Pre-check version commands (`xcodebuild -version && swift format --version`): 13.3s before linters start.
- Lints (`swift format`, `swiftlint`, `swift ast`, `swift ast fixtures` in parallel): 9.4s.
- `swift test` (LifeWire + Kit): 1m53 (`50091816953`) / 1m41 (`50103413899`). `UploadTests` (93 tests in 2 suites) took 22.5s / 21.0s because ~50 parallel tests open `LibraryStore`, `TimelineScanner`, `Uploader`, and `SourceStore` with `SQLite.migrate()` running `PRAGMA synchronous = FULL; fullfsync = ON; checkpoint_fullfsync = ON` (~3,000 serialized `F_FULLFSYNC` barriers on the VM disk — even a 1-line synchronous `JSONDecoder` test stalled 10.8s), plus `syntheticOpusCycle()` has a mutex thundering herd.
- `swift test mac` (`QuietCoreTests`, 48 tests): 24s / 21s; 11.6s in tests — 8.3s in `verifiesPinnedSignedCodexFixtureEndToEnd` + 2.7s in `bundledVoiceRefusesTools` (both copy, SHA-256 hash 7× total = 1.65 GB, Apple-signature-verify, and launch the same 235 MB `codex` binary; all other 46 tests take 0.6s combined).
- `swift test life`: 21s (11s build, ~3s tests).
- `xcodebuild build-for-testing`: 89.3s (`50091816953`) / 75.5s (`50103413899`). Live `-showBuildTimingSummary` showed `xcodegen` hit cache in 0.16s and **0 `SwiftCompile`/`CompileC` tasks ran**, yet `Resolve Package Graph` took 14.2s, `Ld` re-ran 57 tasks (31.4s CPU), `ExtractAppIntentsMetadata` re-ran 41 tasks (38.2s CPU), `CompileAssetCatalogVariant` re-ran 2 tasks (18.4s CPU), and `ValidateEmbeddedBinary` re-ran 5 tasks (12.4s CPU). Root cause: fresh macOS VMs have new APFS `st_dev`/`st_ino` (`SWBUtil.framework` reads `IgnoreFileSystemDeviceInodeChanges` in `com.apple.dt.XCBuild` and `org.swift.swift-build`), `swift-cache-mtimes.ts` truncates mtimes to milliseconds and skips asset catalog directories (`AppIcon.icon`, `*.xcassets`), and `Stamp the build` unconditionally rewrites `build-stamp.txt`.
- `periphery --reuse-indexes`: 7.6s.

## Affected files and callers

- `.github/workflows/portable.yml`, `.github/workflows/phone-build.yml`, `.github/workflows/release.yml` — `run-name`, `plan` (`base`, `digests`, `proof-*` + full-proof fallback lookups, `plan` outputs), `check` and `baseline` `Run synthetic checks` scoping args with pre-PR base compatibility, macOS `IgnoreFileSystemDeviceInodeChanges` defaults, job-level `concurrency` with `queue: max` across all macOS jobs (`mac-slot-branch-{0,1}`, `mac-slot-main`, `mac-slot-release`, `mac-slot-promote`), optional setup/cache trimming.
- `scripts/gates/hosted-plan.ts` & `hosted-plan.test.ts` — pure `isScopedBranchDispatch` and `scopeBaseOf` helpers; strictly namespaced scoped proof keys (`-scoped-...`) + read-only full-proof fallback key output so unchanged groups hit `main`'s full proof while no scoped run can ever save a full proof key.
- `scripts/gates/hosted-check.ts` & `hosted-check.test.ts` — accept `--head <sha>` alongside `--base <sha>` so `baseline` (checked out at `base`) computes the exact same `base...head` diff and passes `--changed=<head>` to Bun tests; emit a normalized `scope <group> <signature>` line covering both step names and effective command/test-root selection.
- `scripts/gates/hosted-failures.ts` & `hosted-failures.test.ts` — parse and require identical `scope <group> <signature>` lines between `head` and `base` whenever either is scoped; fail closed (`new:`) on any mismatch or missing scope line on an older pre-PR base.
- `scripts/gates/hosted-proof.ts` & `hosted-proof.test.ts` — reject `[scoped-branch]` (any `[scoped` tag without a matching exact hex base SHA) so local `bun run check` / `--full` never credits a scoped branch dispatch as full proof.
- `scripts/gates/swift-cache-mtimes.ts` & `swift-cache-mtimes.test.ts` — preserve nanosecond mtimes (v2 manifest, backward-compatible read of v1) and restore `.xcassets`/`.icon` directory mtimes bottom-up.
- `scripts/gates/swift-check-steps.ts` & `apps/ios/project.yml` — pass `-skipPackageUpdates -onlyUsePackageVersionsFromResolvedFile` to `xcodebuild`; make `Stamp the build` write `build-stamp.txt` only when content changes.
- `apps/ios/Kit/Sources/{SourceStore,Library,Upload}/...` & `apps/ios/Kit/Tests/{UploadTests,CaptureTests}/...` — `flushes: Bool = true` test seam on `SQLite.migrate`, `LibraryStore`, `TimelineStore`/`TimelineScanner`, `Uploader` (production defaults stay `true`; `CrashDurabilityTests` stays `true`); single-init `syntheticOpusCycle()`; event-driven `RebuildServer` hold; deterministic `TestClock` sleeper queue and `FakeOmiTransport.holdAdvances()`/`releaseAdvances()` for `OmiDrainTests` and `DrainBackpressureTests`.
- `apps/voice-quiet/Tests/QuietCoreTests/CodexTrust{Managed,Probe}Tests.swift` — share the single staged & probed 235 MB bundled `codex` verification across the two tests without removing any real Apple signature or loopback isolation assertion.
- Callers checked: `scripts/doors/promotion-run.ts` (uses `PROMOTION_TITLE`, unaffected; promotion runs stay full), `scripts/gates/check.ts` (calls `readHostedProof`), `scripts/gates/swift-periphery.ts` (keeps `--reuse-indexes` working across scoped runs).

## Proposed design and input classes

### 1. Diff scoping on branch dispatches

- Single pure predicates in `hosted-plan.ts`:
  - `isScopedBranchDispatch({ ref, title, filter })`: `true` iff `(filter ?? "") === ""`, `(title ?? "") === ""`, `ref` starts with `refs/heads/`, and `ref` is not `refs/heads/main`, not `refs/heads/production`, and not `refs/heads/promote/*`.
  - `scopeBaseOf({ eventName, ref, title, filter, base })`: returns `base` for `pull_request` (when non-empty) or `workflow_dispatch` when `isScopedBranchDispatch` is `true` and `base` is non-empty; otherwise `""` (fail-closed for unknown events).
- Proof key isolation (hard invariant: a scoped run NEVER saves under a full proof key):
  - Full proof keys (saved only by full runs; read-only fallback lookup on scoped runs):
    - `apple`: `hosted-proof-v2-apple-${digests.apple}-${fullAppleScope}`
    - `application`: `hosted-proof-v1-application-${digests.application}-full`
    - `voice`: `hosted-proof-v1-voice-${digests.voice}-full`
  - Scoped proof keys (used when `scopeBase !== ""` and `changedFiles.length > 0`):
    - `apple`: omitted (along with `apple_full_key`) if any changed file matches `APPLE_BASELINE`; else `hosted-proof-v2-apple-${digests.apple}-scoped-${appleScope}`. Even when all 9 Apple steps are selected (e.g. `LifeWire` or `package.json`), the `-scoped-` namespace guarantees it is NEVER equal to the full proof key.
    - `application`: `hosted-proof-v1-application-${digests.application}-scoped-${base.slice(0, 8)}` (PR retains `pr-${base.slice(0, 8)}`).
    - `voice`: `hosted-proof-v1-voice-${digests.voice}-scoped-${base.slice(0, 8)}` (PR retains `pr-${base.slice(0, 8)}`).
  - When `scopeBase !== ""` and `changedFiles.length === 0` (`head === base`): both `hosted-plan.ts` and `hosted-check.ts` fall back to FULL steps and FULL proof keys.
  - In `portable.yml` `plan` job:
    - `id: base`: guarded with `github.event_name == 'workflow_dispatch' && github.ref_type == 'branch' && github.ref_name != 'main' && github.ref_name != 'production' && !startsWith(github.ref_name, 'promote/') && inputs.title == '' && inputs.filter == ''`.
    - `id: digests`: receives `--event`, `--ref`, `--title`, `--filter`, `--base`, `--head` (all `inputs.*` via `env:`), outputs `scope_base`, `<group>_key`, and `<group>_full_key` (emitted only when scoped and distinct from `<group>_key`, and omitted for `apple` on `APPLE_BASELINE` edits).
    - `proof-*` steps: check `<group>_full_key` first (if non-empty, hitting `main`'s full proof for unchanged groups), and if missed check `<group>_key` (hitting a branch's prior scoped proof). `SKIP` includes `<group>` if either cache lookup hit.
    - `matrix.proofKey` is always `<group>_key` (so a scoped run only ever saves its `-scoped-...` key, never a full key).
- `run-name` and `hosted-proof.ts`:
  - Tag unfiltered, untitled, non-main/non-production/non-promote branch dispatches as `'Life CI [scoped-branch]'`.
  - `hosted-proof.ts` `isCompatibleScope`: reject any title containing `[scoped` unless it matches `[scoped:<hex>]` with a matching `baseRef` and `!options?.isFull`. Thus `Life CI [scoped-branch]` is never credited by local `bun run check` or `--full`.
- `check`, `baseline`, and `hosted-failures.ts` (like-with-like comparison + transition safety):
  - `check` (`github.job == 'check'`): passes `--base "$SCOPE_BASE" --head "$SCOPE_HEAD"` when `TEST_FILTER` is empty and `SCOPE_BASE` is non-empty.
  - `baseline` (`github.job == 'baseline'`): checks out `needs.plan.outputs.base`. Because a pre-PR merge base's `scripts/gates/hosted-check.ts` lacks `--head` and scope logging, `portable.yml` probes the checked-out script behaviorally (`if bun scripts/gates/hosted-check.ts --help 2>&1 | grep -q -- '--head'; then EXTRA_ARGS+=(--base "$SCOPE_BASE" --head "$SCOPE_HEAD"); fi`), where `parseScriptArgs` handles `--help` cleanly on both old (exits 0 with no `--head`) and new (prints `usage` including `--head`). Tested against both pre-PR and lint-formatted new `hosted-check.ts`.
    - On post-PR bases: `baseline` passes `--base` + `--head`, computes the exact same `changed = readChangedPaths(".", "${base}...${head}")`, selects identical steps, and passes `--changed=${head}` (instead of `--changed=${base}`) to Bun tests because `HEAD === base` (verified symmetric in Bun 1.4.2).
    - On pre-PR bases: `baseline` does not crash on unknown `--head`; it runs its unscoped baseline and emits no `scope` line, causing `hosted-failures.ts` to fail closed (`new: ... scope mismatch`) rather than falsely marking a scoped failure `inherited:`.
  - Effective scope signature in `hosted-check.ts` and `hosted-failures.ts`:
    - When `COMPARE_BASE` is non-empty (or always in `hosted-check.ts` CLI before running steps), `hosted-check.ts` prints `scope <group> <json-signature>` where each selected step contributes `[step.name, normalizedCommand]` (replacing `--changed=${compareRef}` with `--changed=<diff>` so `check`'s `--changed=${base}` and `baseline`'s `--changed=${head}` match identically, while a full `test` without `--changed=` or a different set of `testRoots` produces a different signature!).
    - `hosted-failures.ts` extracts `scope <group> ...` from both `head` and `base` logs: if `head` emits a `scope` line (or `base` does), BOTH must emit the exact same `scope` line; otherwise `labelsOf` fails closed with `["new: ${group}: scope mismatch between head and base"]`.

- Input classes (every class has an explicit unit test):
  1. Branch dispatch (`refs/heads/t3/feat`, `title=""`, `filter=""`, `base=<sha>`) + Mac-only (`apps/mac/...`) -> scoped (`swift test life`, linters, `periphery`; skips `swift test`, `swift test mac`, `xcodebuild`); proof key namespaced `-scoped-`; `baseline` runs identical Mac-only steps.
  2. Same + iOS-only (`apps/ios/Life/...`) -> scoped (`swift test`, `xcodebuild`, linters, `periphery`; skips `swift test mac`, `swift test life`).
  3. Same + `voice-quiet`-only (`apps/voice-quiet/...`) -> scoped (`swift test mac`, linters, `periphery`; skips `swift test`, `swift test life`, `xcodebuild`).
  4. Same + mixed Swift targets (`apps/mac/...` + `apps/ios/Life/...`) -> scoped (`swift test`, `swift test life`, `xcodebuild`, linters, `periphery`; skips `swift test mac`).
  5. Same + `LifeWire` or global (`package.json`) -> all 9 Apple steps run, proof key STILL namespaced `-scoped-` (never equals full key!).
  6. Same + non-Swift change (`apps/server/src/foo.ts`) on `group=apple` -> selects linters + `periphery` (0 serial builds), proof key namespaced `-scoped-`.
  7. Same + `APPLE_BASELINE` edit (`scripts/gates/swiftlint-baseline.json`) -> both `apple_key` and `apple_full_key` omitted (never looked up or saved).
  8. Same + empty diff (`head == base`, `changedFiles = []`) -> full steps + full proof key.
  9. Same + missing/empty `base` -> full.
  10. Branch dispatch on `refs/heads/main` or `refs/heads/production` -> full (never scoped).
  11. Promotion dispatch on `refs/heads/promote/*` or `promote/*` (empty or non-empty `title`) -> full, no proof reuse.
  12. Titled dispatch (`title="Promote ..."` or `title=" "`) on any branch -> full, no proof reuse.
  13. Filtered dispatch (`filter != ""`) -> `--filter` only, never `--base`, no proof save/reuse.
  14. Tag ref (`refs/tags/v0.10.2`), empty ref (`""`), or missing ref (`undefined`) -> fail-closed full.
  15. `push` to `refs/heads/main` -> full `apple` only, refreshes full build cache.
  16. Retained `pull_request` event (with valid `base`, missing `base`, empty `changedFiles`, `APPLE_BASELINE`, `pr-<base>` key isolation) -> preserved.
  17. Unknown event (`schedule`, `repository_dispatch`) -> fail-closed full.
  18. Proof lookup matrix outcomes on scoped branch dispatch: (a) scoped hit -> skipped; (b) scoped miss + full hit -> skipped; (c) both miss -> runs with `matrix.proofKey = scopedKey` (never `fullKey`).
  19. `hosted-proof.ts`: `Life CI [scoped-branch]` rejected for both `isFull: true` and `isFull: false`; `Life CI [scoped:<sha>]` accepted only for matching `baseRef` and `!isFull`.
  20. `hosted-failures.ts`: matching scoped head/base (including Bun `--changed=<base>` vs `--changed=<head>` normalized to `--changed=<diff>`) inherits identical failures; mismatched scopes (`scoped` vs `full`, different `testRoots`, or pre-PR base lacking `scope` line vs scoped head) fail closed to `new:`.

### 2. Warm-cache `xcodebuild` invalidation (measured live on `t3/bench-xcodebuild` Runs 2A–2E)

- Pin `TOOLCHAINS=com.apple.dt.toolchain.XcodeDefault` in `phoneBuildCommand()`: Xcode 27 prepends a per-VM randomized MetalToolchain cryptex mount path (`/var/run/com.apple.security.cryptexd/mnt/com.apple.MobileAsset.MetalToolchain-...<RANDOM>/Metal.xctoolchain`) ahead of `XcodeDefault`, changing `TOOLCHAIN_DIR`/`PATH` on every fresh VM and invalidating `Ld` (57 tasks, 28.7s), `ExtractAppIntentsMetadata` (41 tasks, 24.4s), and `ValidateEmbeddedBinary` (5 tasks, 22.2s). `apps/ios/` has no `.metal` shaders; pinning `XcodeDefault` reduced all three to **0 tasks** and actual `xcodebuild` build execution to **1.6s** (total `xcodebuild`: **89.3s -> 51.9s** in Run 2D `50145558183`).
- Upgrade `swift-cache-mtimes.ts` to store exact nanosecond mtimes (`mtimeNs`, manifest v2, backward-compatible read of v1 manifests) and restore `.icon`/`.xcassets` directory mtimes bottom-up (eliminated `CompileAssetCatalogVariant` 18.4s -> **0 tasks** in Run 2B/2D; Run 2E `50148215595` confirmed both `SwiftCompile` and `CompileAssetCatalogVariant` still re-run when a `.swift` or `.xcassets` file changes).
- Make `apps/ios/project.yml` `Stamp the build` skip overwriting `build-stamp.txt` when content is unchanged.
- Pass `-skipPackageUpdates -onlyUsePackageVersionsFromResolvedFile` to `xcodebuild` in `phoneBuildCommand()`.
- Dropped after live evidence: `org.swift.swift-build IgnoreFileSystemDeviceInodeChanges` (broke incremental `swift-build` in Run `50111635007`), `com.apple.dt.XCBuild IgnoreFileSystemDeviceInodeChanges` (redundant; `SWBUtil/UserDefaults.swift` already defaults to `.deviceAgnostic`), and `SDK_STAT_CACHE_ENABLE=NO` (invalidated compiler flags and slowed compilation in Run 2E).

### 3. Slow Swift tests & `CaptureTests` determinism

- `SQLite.migrate(..., flushes: Bool = true)` (default `true`): skip `FULL`/`fullfsync`/`checkpoint_fullfsync` only when explicitly passed `flushes: false` in unit tests; fix `SourceStore` to pass `flushes` into `migrate` and skip `syncDirectory` / pack `fullSync` when `!flushes`; add `package`/`internal` `flushes: Bool` seam to `LibraryStore`, `TimelineStore`/`TimelineScanner`, `Uploader`; use `flushes: false` in `UploadTests` and `CaptureTests` (leaving `CrashDurabilityTests` and all production callers on `flushes: true`).
- `Uploader` (`rendersAudio: Bool = true` on `package init`, matching `DerivedAudioWorker.encodesAudio`): keep `public init` strictly `rendersAudio: true`; in `UploadTests`, keep real `PreparedAudio.render` on `speechGoesUpOnceAsAFragmentAroundTheDictation...` and `BackupTests`, while skipping redundant 45+ minutes of synthetic Opus decode/re-encode on the remaining scheduler/retry/withdrawal/cursor tests (measured live in Run `50131223184`: `UploadTests` 22.5s -> **6.1s**).
- `ScannerTests.swift`: initialize `syntheticOpusCycle()` once under lock (eliminate 30-way parallel thundering herd).
- `UploadTests.swift` / `UploadDriverTests.swift`: replace `RebuildServer`'s `Thread.sleep(0.01)` polling and `while ... Task.sleep(10ms)` with explicit continuation waiters (`hold` / `waitForRequest` / `release`).
- `CaptureTests`: convert `TestClock` into a true frozen virtual clock (fixed origin + `elapsed`, zero ambient wall-clock drift) with a continuation sleeper queue (`withTaskCancellationHandler`); replace `FakeOmiTransport.delayAdvances(byYields:)` in `OmiDrainTests` and `DrainBackpressureTests` with deterministic `holdAdvances()` / `releaseAdvances()`; add `FakePendantTransport.holdRecordingChanges()` / `releaseRecordingChanges()` and use `holdStream` in `DrainTests.progressCountsOnlyUnsavedPages`; fixes `paused-drain-idle-timeout Limitless` and `everyAckIsAPrefixTheSinkHolds` flakes (measured live in Run `50131223184`: `CaptureTests` 6.4s–9.4s flaky -> **2.5s**).
- `QuietCoreTests` + `CodexTrust+Stage.swift`: share one real staged + Apple-signature-verified + loopback-probed pinned `codex` fixture across `verifiesPinnedSignedCodexFixtureEndToEnd` and `bundledVoiceRefusesTools` without dropping any assertion, and use `.mappedIfSafe` in `sha256Hex(at:)` (measured live in Run `50131223184`: `QuietCoreTests` 12.9s -> **4.3s**).

### 4. Setup & cache trimming

- Replaced the 10.6–13.3s `xcodebuild -version && swift format --version` pre-check command in `.github/workflows/portable.yml` with an instant (`0.01s`) `plutil` read of `$DEVELOPER_DIR/../version.plist`.
- Kept `.build/DerivedData` explicit modules and index stores intact (required for zero-compile warm `xcodebuild` and `periphery --reuse-indexes`).

### 5. Promotion-first Mac runner slot gate (Overseer addition)

- **Root cause (verified via GitHub API on runs `50111744443`, `50121256638`, `50109002557`, `50122308561`):**
  - **GitHub Actions itself** cancels queued `xcode-27` jobs after ~15–20 minutes (`runner_name: ""`, `steps: []`, `conclusion: cancelled`, annotation: `"The job was not acquired by Runner of type hosted even after multiple attempts"`).
  - Neither `portable.yml`'s per-ref concurrency group (`synthetic-${{ github.ref }}`) nor `timeout-minutes: 30` (which starts only after runner acquisition) causes these cancellations.
  - The account shares **5 concurrent hosted macOS runner slots** across `portable.yml` (`apple` -> `xcode-27`), `phone-build.yml` (`archive` -> `xcode-27`), and `release.yml` (`macos-15`/`macos-26`). When branch dispatches from 4+ threads + `main` refresh / `Phone build` fill all 5 slots, `promote/*` sits in GitHub's acquisition queue until GitHub cancels it at ~15m.
- **Smallest fix — native job-level `concurrency` with `queue: max` (zero polling scripts, zero API calls, zero extra permissions, zero race windows, zero loosened gates):**
  - Partition all hosted macOS runner consumers across every workflow in `.github/workflows/` into **5 repository-scoped job-level concurrency groups**, all with `queue: max` (FIFO queue up to 100 pending jobs; GitHub enforces admission atomically before requesting a runner, so waiting jobs never hit the 15m runner-acquisition timeout):
    1. `mac-slot-branch-0` (`queue: max`) — non-promotion branch `portable.yml` `check` & `baseline` `apple` jobs (bucket 0) -> **1 slot**
    2. `mac-slot-branch-1` (`queue: max`) — non-promotion branch `portable.yml` `check` & `baseline` `apple` jobs (bucket 1) -> **1 slot**
    3. `mac-slot-main` (`queue: max`) — `portable.yml` `refs/heads/main` & `refs/heads/production` `apple` jobs + `phone-build.yml` (`archive`) -> **1 slot** (neither has a manual environment approval gate, so neither can stall on a human)
    4. `mac-slot-release` (`queue: max`) — `release.yml` (`release`) -> **1 slot** (isolated from `phone-build.yml` and `main` so a pending `release-tags` manual approval only serializes against other releases and never blocks `phone-build.yml`, `main`, or branches)
    5. `mac-slot-promote` (`queue: max`) — `portable.yml` `refs/heads/promote/*` `apple` jobs -> **1 dedicated slot (slot 5 of 5)**
  - **Aggregate capacity invariant:** Non-promotion macOS jobs across the entire repository can occupy at most **4 of 5** slots (`branch-0` + `branch-1` + `main/phone` + `release` = 4). **Slot 5 (`mac-slot-promote`) is permanently reserved for `promote/*`**, enforced atomically by GitHub Actions.
  - **Preserving Linux parallelism and per-ref cancellation:**
    - `hosted-plan.ts` adds `concurrencyGroup: string` to each matrix row via pure `macConcurrencyGroupOf({ ref, runner, runId })`:
      - Non-macOS runners (`!isMacRunner(runner)`): `""` (empty)
      - `refs/heads/promote/*` on macOS: `"mac-slot-promote"`
      - `refs/heads/main` or `refs/heads/production` on macOS: `"mac-slot-main"`
      - Any other ref (feature branches, tags, empty/unknown — fail-closed) on macOS: `mac-slot-branch-${bucket}` where `bucket = Number(BigInt(runId) % 2n)` (default `0` if missing/non-numeric).
    - In `.github/workflows/portable.yml`, both `check` and `baseline` add job-level:

      ```yaml
      concurrency:
        group: ${{ matrix.concurrencyGroup || format('unbounded-{0}-{1}-{2}', github.run_id, github.job, matrix.group) }}
        queue: max
      ```

      - Every Linux matrix job gets a unique `unbounded-...` group -> **zero Linux serialization**.
      - `failed` (`jq` filter) preserves `matrix.concurrencyGroup`, so `baseline` on a failed non-promotion `apple` job stays inside the exact same `mac-slot-branch-{0,1}` bucket (after `check` has already completed).
      - Workflow-level `concurrency: { group: synthetic-${{ github.ref }}, cancel-in-progress: ${{ github.ref != 'refs/heads/main' }} }` stays untouched -> per-branch cancellation on re-dispatch and `main` refresh coalescing both stay intact.
    - In `.github/workflows/phone-build.yml`: keep workflow-level `phone-build-${{ inputs.commit }}` and add job-level `concurrency: { group: mac-slot-main, queue: max }` on `archive`.
    - In `.github/workflows/release.yml`: add job-level `concurrency: { group: mac-slot-release, queue: max }` on `release`.
    - `plan` and `failed` keep their exact existing permissions and steps; `result` stays unchanged.
  - **Live syntax verification:** Because local `actionlint 1.7.12` predates GitHub's `concurrency.queue` key, verify `queue: max` acceptance live on GitHub Actions via a branch dispatch before merging PR #1.
  - **Input classes & unit tests (`scripts/gates/hosted-plan.test.ts` + `scripts/gates/hosted-check.test.ts`):**
    1. `macConcurrencyGroupOf` on `promote/*` + `xcode-27` -> `"mac-slot-promote"`.
    2. `macConcurrencyGroupOf` on `refs/heads/main` and `refs/heads/production` + `xcode-27` -> `"mac-slot-main"`.
    3. `macConcurrencyGroupOf` on non-promotion branch (`refs/heads/t3/feat`) + `xcode-27` with even/odd `runId` -> `"mac-slot-branch-0"` / `"mac-slot-branch-1"`.
    4. `macConcurrencyGroupOf` on unknown/empty/tag ref or non-numeric `runId` + `xcode-27` -> fail-closed into `"mac-slot-branch-0"` (never escapes the 4-slot non-promotion cap).
    5. `macConcurrencyGroupOf` on Linux (`ubuntu-24.04`) for any ref -> `""` (unbounded Linux parallelism).
    6. `planMatrix` propagates `concurrencyGroup` on every row and `failed`'s `jq` selector preserves it for `baseline`.
    7. **Repository-wide aggregate capacity invariant test (`hosted-check.test.ts`):** parses EVERY `.github/workflows/*.yml` file, identifies every job targeting a macOS runner (`xcode-*`, `macos-*`, or matrix including macOS), asserts every one has job-level `concurrency` with `queue: "max"` and no `cancel-in-progress: true`, asserts the union of all non-promotion macOS concurrency groups has cardinality **<= 4** (leaving >= 1 of 5 slots permanently free for `mac-slot-promote`), asserts `mac-slot-promote` is disjoint from every non-promotion group, and asserts workflow-level per-ref cancellation in `portable.yml` and `phone-build.yml` is preserved.

## Live measurement & verification plan

1. **Local checks:** `actionlint .github/workflows/portable.yml`, all `scripts/gates/{hosted-*,swift-cache-mtimes,swift-gates,script-helpers}.test.ts`, `bun run check:lint`, `tsc --noEmit`, plus focused Swift tests via `/Users/ericedouard/Work/life/tools/heavy.sh` (or hosted run).
2. **Isolated Item 2 branch-local cache benchmark (on throwaway branch `t3/bench-xcodebuild`, isolated cache key prefix `swift-build-bench-v2-` so `main` caches are never touched):**
   - Run 2A (warm): build and save branch-local cache with v2 nanosecond + dir mtimes.
   - Run 2B (no-op warm restore): restore branch-local cache, run `xcodebuild -showBuildTimingSummary` -> verify no-op `xcodebuild` < 30s and measure exact phase delta vs 75.5s/89.3s baseline.
   - Run 2C (soundness check — changed Swift source + changed asset): edit 1 `.swift` file in `apps/ios/Life/` and 1 file in `apps/ios/Life/Marks.xcassets/` -> verify BOTH `SwiftCompile` and `CompileAssetCatalogVariant` re-run and pass (proving invalidation stays sound!).
   - Delete `t3/bench-xcodebuild` and its branch-local cache entries afterward. Retain only Item 2 changes that measurably help.
3. **Isolated Item 3 measurement (on throwaway branch dispatch):**
   - Measure `swift test` (`UploadTests` + `CaptureTests`) and `swift test mac` (`QuietCoreTests`) before vs after on `xcode-27`. Retain only changes that measurably help.
4. **PR #1 (Items 1–3 measured winners):**
   - Pass fresh strict review from Claude Opus on primary account (`claudeAgent:claude-opus-5-5`) and land via `tools/merge-pr.sh`.
5. **Genuine post-landing single-target & warm-full proof (on clean throwaway branches off the newly merged `main`, after `main`'s push refreshes `swift-build-v2` with v2 mtimes):**
   - Warm full run (all phases, via titled dispatch on a clean branch off `main`).
   - Genuine Mac-only throwaway branch (1 comment edit in `apps/mac/...` -> proves `swift test`, `swift test mac`, and `xcodebuild` are skipped, and scoped proof key differs from full).
   - Genuine iOS-only throwaway branch (1 comment edit in `apps/ios/Life/...` -> proves `swift test mac` and `swift test life` are skipped, and scoped proof key differs from full).
   - Delete all throwaway branches afterward.
6. **Item 4 (if still worthwhile after step 5):** measure on throwaway branch, ship PR #2 with fresh Claude Opus strict review + `tools/merge-pr.sh` only if it measurably helps.

## Plan review notes

- Round 1 (`codex/gpt-6.3-astra`, `Plan: reshape`) raised 4 concrete blockers, all folded above:
  1. Pre-PR `baseline` checkout transition (detect `--head` support before passing it; fail closed on missing/mismatched `scope` line) and normalize effective Bun command/test-root selection (not just step names) in `scope`.
  2. Strict proof key isolation: namespace EVERY scoped save with `-scoped-` (even when all 9 Apple steps run), never equal to a full proof key; keep read-only full-proof fallback lookup.
  3. Complete input-class matrix covering retained `pull_request`, unknown events, mixed Swift targets, `voice-quiet`-only, non-Swift `apple` dispatch, and scoped/full cache hit/miss matrix outcomes.
- Round 2 (`codex/gpt-6.3-astra`) confirmed blockers 2–4 resolved and caught the old linter stripping quotes from `"head":` in blocker 1's grep; switched to behavioral `bun scripts/gates/hosted-check.ts --help 2>&1 | grep -q -- '--head'` (supported by `parseScriptArgs` on both old and new scripts) with explicit tests against both.
- Section 5 Round 1 (`codex/gpt-6.3-astra`, `Plan: reshape`) flagged non-atomic polling races, unenforced `phone-build`/`release` reservation + 15m fail-open, API rate-limit amplification, and `hosted-check.test.ts` friction, and proposed native job-level `concurrency` with `queue: max`. Replaced the polling design with 5 repository-scoped `queue: max` concurrency groups (`branch-0`, `branch-1`, `main`+`phone-build`, `release`, `promote`) guaranteeing 4/5 max non-promotion slots and slot 5 permanently free for `promote/*`, with a repo-wide aggregate capacity test.
