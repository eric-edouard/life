# Open-Source Verification, Codebase Graph, and Local Merge Infrastructure Research

**Date:** 2026-12-13  
**Scope:** Evaluate current open-source projects and built-in capabilities of Life's existing toolchain that can replace, simplify, or strengthen Life's bespoke verification and merge plumbing without violating single-Mac, multi-worktree, no-PR-CI, no-external-upload constraints.  
**Repo baseline:** `origin/main` at `4b0b145d1` (319 TS/TSX test files, 420 Swift files, 5 Python files, 7 OpenSpec domains / 60 journeys / 167 scenarios).

---

## 1. Executive Summary & Grounding Constraints

**Hard constraints on this repo:**
- **Single Apple Silicon Mac with simultaneous T3 worktrees** sharing CPU/RAM/disk with live `Life.app` (dictation/audio latency sensitive).
- **Polyglot stack:** Bun `1.4.2` + TypeScript `7.0.2` + Biome `2.6.10` + Fallow `3.56.0`, Swift `6.4.2` / Xcode `27.2` (SwiftBuild default) + SwiftLint `0.65.1` + Periphery `3.8.0` + `ast-grep` `0.51.3`, Python `3.11.6`, Git `2.54.0`, OpenSpec `2.4.0`.
- **No PR GitHub Actions CI** (owner ruling; only release tags use `.github/workflows/release.yml`), **no external code/telemetry uploads** (`SECURITY.md` audit invariant), **no map enforcement**, and **no separate custom dashboard**.

**Bottom line:** No monolithic open-source platform (Bazel, Buck2, Pants, Nx, Turborepo, Tuist, Mergify, GitHub Merge Queue) fits Life without either breaking a hard constraint (PR CI / cloud uploads / Bun incompatibility) or introducing more plumbing than it removes. **The highest-leverage wins come from underused features already installed on this Mac** (Bun `--no-orphans` & `--update-timings`, Fallow `--impact-closure` / `--symbol-impact` / `audit` / `--test-only-exports`, Git 2.54 `git replay` + `git merge-tree --write-tree` + `git notes`, Xcode `xcresulttool` + `COMPILATION_CACHE_ENABLE_CACHING`, macOS `taskpolicy`, OpenSpec `evidence.md` reverse-indexing) **plus 3 lightweight open formats** (CTRF JSON, Chrome Trace Event Format, in-toto `test-result` schema).

---

## 2. Underused Capabilities in Tools Already Installed

Before adding any dependency, Life's pinned toolchain already ships capabilities that overlap with bespoke scripts:

| Installed tool (local version) | Capability already available | Current Life implementation | Recommendation |
| --- | --- | --- | --- |
| **Bun `1.4.2`** | `bun test --no-orphans` (macOS `kqueue` descendant cleanup on exit/parent death) | Not passed in `scripts/gates/check.ts` or `flaky-tests.ts`; `run-step.ts` relies on `ps` + `SIGKILL` polling | **Adopt now** alongside `run-step.ts` (see §4.1 offline experiment: kills leaked children, still cannot kill sync spin loops). |
| **Bun `1.4.2`** | `bun test --timings=<file> --update-timings` | `check.ts` passes `--timings=`; `slow-tests.ts` manually parses JUnit XML to rewrite `test-times.json` | **Adopt** `--update-timings` for duration cache maintenance; keep JUnit parse only for the 5 s slow-test gate. |
| **Fallow `3.56.0`** (MIT) | `fallow dead-code --impact-closure <path>`, `--type-aware --symbol-impact <file>:<export>`, `fallow trace --path` | Not used for impact/journey mapping | **Adopt** for TS blast-radius and `changed code → journey` tracing (§5). |
| **Fallow `3.56.0`** (MIT) | `fallow audit --base <ref>` + `fallow audit-cache`, `fallow baselines prune --check`, `fallow dead-code --test-only-exports`, `fallow ci post-check-run` | `ts-static.ts` runs full-repo `fallow` + custom `findings-baseline.ts`; `test-only-exports.test.ts` runs `--production --unused-exports` | **Adapt:** evaluate `--test-only-exports` to replace `test-only-exports.test.ts` wrapper; evaluate `fallow audit --base` for fast branch-push scoping while keeping exact-baseline enforcement at landing. |
| **Biome `2.6.10`** (MIT/Apache-2.0) | `--changed --since=<ref>`, `--reporter=sarif` | `ts-static.ts` exports a full `git archive` base tarball into `.build/biome-base` to count base findings per changed file | **Keep base-diff math** for shrinking baselines (Biome `--changed` checks all diagnostics in changed files, including legacy ones), optionally emit SARIF for unified tooling. |
| **Xcode `27.2` / Swift `6.4.2`** | `COMPILATION_CACHE_ENABLE_CACHING=YES` (in `tools/compile-cache.xcconfig`), `xcrun xcresulttool get test-results {summary,tests,metrics}`, Swift Testing `@Test(.tags(...))`, `xcodebuild -only-testing:` / `-testPlan` | CAS enabled for `xcodebuild` (not SwiftPM due to `SDKStatCaches` bug in `swift-check-steps.ts`); `xcresulttool` not wired into structured test evidence | **Adopt** `xcresulttool get test-results summary` + targeted `-only-testing:` for mobile E2E (§5). Re-test SwiftPM SwiftBuild CAS on future Xcode point releases. |
| **Git `2.54.0`** | `git merge-tree --write-tree` (in `retiring.ts`), `git replay --onto=<base> --ref-action=print`, `git notes`, `git push --atomic` | `merge-pr.ts` merges one PR at a time after manual rebase; passed trees stored in flat `<git-common-dir>/life-check-passed` | **Adopt** `git replay` + `git merge-tree` for speculative local merge batching (§4.7) and `git notes` for commit-attached evidence (§4.9). |
| **macOS `taskpolicy`** (built-in) | `taskpolicy -c utility` / `-b` (Apple Silicon QoS & E-core clamping, I/O throttle) | `tools/heavy.sh` uses `nice -n 10` only | **Adopt** `taskpolicy -c utility` for default-lane background checks to better shield live `Life.app` dictation/audio. |

---

## 3. Integrated Platforms vs. Composable Tools vs. Improving Current Stack

| Option | License | Core fit for Life (Mac + worktrees + Bun/TS + Swift/Xcode + Python + local-only) | Hard incompatibilities / failure modes | Adoption & maintenance cost | Verdict |
| --- | --- | --- | --- | --- | --- |
| **Bazel** (`rules_swift`, `rules_apple`, `aspect_rules_js`, `bazel-remote`) | Apache-2.0 | Hermetic action graph, `rdeps` affected selection, local CAS, Build Event Protocol | Heavy `BUILD` duplication vs `package.json`/`Package.swift`/`xcodegen`; `rules_xcodeproj` drift; Bun hoisted `node_modules` & `bun test` lack first-class rules; Swift macro & path-prefix cache invalidation | Very high (dedicated build-engineer maintenance) | **Reject** |
| **Buck2** (`facebook/buck2`) | MIT / Apache-2.0 | Fast Rust build engine, BXL queries, local CAS | Thin community rules for Swift/Xcode & Bun/TS; requires writing/maintaining Starlark rules; same Xcode IDE sync tax | Very high | **Reject** |
| **Pants v2** (`pantsbuild/pants`) | Apache-2.0 | Strong Python & decent JS dependency inference (`--changed-since --changed-dependents=transitive`) | No first-class Swift/Xcode support (Life has 420 Swift files vs 5 Python files) | High | **Reject** |
| **Turborepo** (`vercel/turborepo`) | MIT | Fast JS/TS task graph & local cache, worktree-aware cache redirection | JS-package-graph centric (blind to Swift/Xcode/Python without manual `inputs`); documented **absolute-path poisoning** across Git worktrees; coarse package-level (not file-level) invalidation | Medium | **Reject** |
| **Nx** (`nrwl/nx`) | MIT (core) | `nx affected`, local cache, plugin graph | Same JS-centric bias + heavy daemon/config surface; Swift requires custom plugins/manual `inputs`; cloud features push external uploads | Medium-High | **Reject** |
| **Moon v2** (`moonrepo/moon`) | MIT | Rust polyglot task runner, WASM toolchains, content-hashed local task cache, `--affected`, explicit `inputs` globs | Does not natively parse Swift or Bun file-level graphs (needs explicit `inputs`); adds another config layer alongside `check.ts` | Medium (incremental adoption possible) | **Defer / Watch** |
| **Mise** (`jdx/mise`) | MIT | Polyglot runtime pinning + lightweight `sources`/`outputs` task freshness checks | Freshness is `mtime`/hash per task, not cross-worktree CAS; macOS task sandboxing is limited; does not replace `check.ts` process watchdogs or flaky logic | Low | **Defer** (useful only if tool version pinning across Macs becomes painful) |
| **Tuist** (`tuist/tuist`) | MIT (CLI) / MPL-2.0 & paid (server) | Xcode selective testing (`tuist test`), module binary caching, Xcode compilation cache integration | Replaces `xcodegen` (`project.yml` → `Project.swift`); server/remote features are MPL-2.0/commercial; adds a whole iOS meta-layer for 1 app + 4 SPM packages | Medium-High | **Reject** for full project gen; **borrow** selective-testing pattern |
| **Current `check.ts` + `heavy.sh` + `merge-pr.ts` + targeted OSS upgrades** | Repo-owned + MIT/Apache-2.0 tools | Exact fit for single-Mac multi-worktree, no-CI, privacy invariants, non-import edges, and OpenSpec journeys | Bespoke maintenance surface if left unpruned | **Lowest** when delegating commodity plumbing to built-in tool features | **Adopt (Recommended)** |

---

## 4. Deep Dive by Domain (Evidence, Limitations & Negative Results)

### 4.1 Test Process Reliability, Hang Diagnostics, Grouping & Targeted Recovery
- **Offline Experiment 1 (this Mac, Bun `1.4.2`, synthetic temp suite):**
  - *Orphan cleanup:* A test spawning `sleep 30` **leaked the child** under plain `bun test`, but was **cleanly killed** under both `bun test --no-orphans` (normal exit) and `bun test --no-orphans --parallel=2 --timeout=1000` (async hang timeout), confirming Bun's macOS `kqueue` orphan reaper works as documented (`oven-sh/bun`).
  - *Synchronous spin loop:* Under `bun test --no-orphans --timeout=500` running `while (true) {}`, Bun **did not terminate** within 4 s (killed by external `SIGALRM`, exit `142`). Because Bun's `--timeout` timer lives on the JS event loop, **`scripts/gates/run-step.ts` external process-group watchdog and descendant-CPU stall detector remain strictly required.**
- **Borrow from `cargo-nextest`** (`nextest-rs/nextest`, MIT/Apache-2.0 — Rust-only, cannot run Bun/Swift directly):
  1. **FD-based leak detection:** `nextest` flags tests that leave inherited stdout/stderr pipes open after exit (`leak-timeout`). Life's `run-step.ts` already guards pipe EOF under wall-clock timeout; adding `--no-orphans` closes the normal-exit leak gap.
  2. **Pre-kill hang snapshot:** Before `run-step.ts` sends `SIGKILL` on stall, capture a 1-second macOS `sample <pid> 1 -mayDie` (built-in macOS tool, scrubbed of args) or `SIGUSR2`/`SIGABRT` dump to `derived/check/running/<step>.hang.txt` so stuck workers yield stack traces, not only executable names.
  3. **Concurrency test groups:** `nextest` caps heavy test groups independently of overall worker count. Life already approximates this by isolating git-heavy `STATIC_TESTS` (`check-scope.ts:355`); formalizing a small `test-groups` manifest (fast parallel vs. process/git-heavy bounded) avoids repeating `#1650`-class worker spins.
- **Negative results:** **Vitest** and **Jest** are hard-incompatible with Life's extensive `bun:test` / `bun:sqlite` / `Bun.spawn` / `Bun.Glob` usage without a costly runtime rewrite.

### 4.2 Affected-Test Selection (TIA)
- **TypeScript / Bun:** `bun test --changed=<base>` (already in `check-scope.ts`) provides fast, zero-state import-graph selection. **Fallow `3.56.0`** adds `--impact-closure <path>` (reverse dependency & re-export closure) and `--type-aware --symbol-impact <file>:<export>` (precise symbol consumers + targeted tests) without an external DB.
- **Swift / Xcode:** `scripts/gates/check-swift-targets.ts` already maps 4 SPM packages + `xcodebuild` + string-path reads in Swift tests. For finer iOS filtering (especially slow E2E), OSS options are:
  - **Swift Testing** (`swiftlang/swift-testing`, Apache-2.0, bundled in Swift 6.4): `@Test(.tags(...))` + `swift test --filter` + Xcode Test Plans (`selectedTags` / `skippedTags`).
  - **`mikeger/XcodeSelectiveTesting`** (MIT) & **`atakankarsli/xctestplanner`** (MIT): CLI diff-to-test-target selection and programmatic `.xctestplan` editing for `xcodebuild`. Useful if `apps/ios` grows beyond a handful of test targets; today `xcodebuild -only-testing:LifeE2E/Flows/<test>` is simpler and needs no extra binary.
- **Python (5 files in `apps/voice-identity`):** Keep `python3 -m unittest discover` + `py_compile` (runs in <1 s).
- **Negative results:**
  - **`pytest-testmon`** (BSD-3-Clause, coverage-based dynamic TIA): Overkill for 5 Python files, suffers from `.testmondata` cross-worktree/rebase invalidation, Python `sysmon` first-hit-only false negatives, and blindness to unexecuted defaults/env changes.
  - **Launchable / Datadog TIA / Trunk Flaky Tests:** SaaS/cloud upload dependencies — hard incompatibility with `SECURITY.md`.

### 4.3 Reproducible Incremental Verification & Shared Local Caches
- **Exact-tree memoization (`check-trees.ts`):** Keying passes by `git rev-parse HEAD^{tree}` + `{full, platform, swift}` in `<git-common-dir>/life-check-passed` is already a sound, path-independent local cache across all worktrees. Main gap: it only caches the *whole* check pass/fail, not individual expensive steps (e.g., `swiftlint`, `fallow`, `dupes`, `types`) when one unrelated step fails.
- **Xcode / Swift compilation cache:**
  - `tools/compile-cache.xcconfig` already enables `COMPILATION_CACHE_ENABLE_CACHING = YES`, `SWIFT_ENABLE_PREFIX_MAPPING = YES`, `CLANG_ENABLE_PREFIX_MAPPING = YES`, and a shared 10 GB CAS at `~/Library/Developer/Xcode/life-cas`. This is the exact state of the art for sharing compiled Swift/Clang objects safely across worktrees without `#filePath` poisoning.
  - **SwiftPM SwiftBuild CAS caveat:** Verified on this Mac (`swift 6.4.2`, default `--build-system swiftbuild`): `swift build --help` and `swift package --help` do **not** expose `--enable-build-caching` or `swift package build-cache` yet, and `swift-check-steps.ts:53` documents the `SDKStatCaches.noindex` failure when forcing raw `-Xswiftc -cache-compile-job`. **Wait for upstream SwiftPM SwiftBuild CAS support** rather than fighting it with wrappers.
  - **`bazel-remote`** (MIT) / **`NativeLink`** (Apache-2.0): Production-grade local/remote REAPI v2 CAS servers that can back `COMPILATION_CACHE_REMOTE_SERVICE_PATH` via a Unix-socket proxy. **Unnecessary on a single Mac** where Xcode's built-in local on-disk CAS (`COMPILATION_CACHE_CAS_PATH`) already shares across worktrees with zero daemon.
- **TypeScript `7.0.2`:** Already uses `--incremental --tsBuildInfoFile .build/tsc.tsbuildinfo` per worktree; keep per-worktree `.tsbuildinfo` to avoid cross-worktree path poisoning.

### 4.4 Codebase Graphs (Graphify and Alternatives) & Cross-Language / Non-Import Dependencies
- **Graphify `0.9.129`** (`graphify-labs/graphify`, Apache-2.0, installed locally at `~/.local/bin/graphify`):
  - *Primary-source code audit (`site-packages/graphify/`):*
    1. `affected.py` (`DEFAULT_AFFECTED_RELATIONS`) walks **only syntactic code relations** (`calls`, `imports`, `imports_from`, `dynamic_import`, `re_exports`, `inherits`, `extends`, `implements`, `defines`, `requires`, etc.). It has **no extractor** for runtime file reads (`readFile`, `Data(contentsOf:)`, `#filePath`), fixture paths, prompt-file hashes, OpenAPI schemas, or shell-hook invocations.
    2. `swift_dispatch.py` documents a known Swift AST gap: `class C: P` where protocol `P` is declared in another file is classified as `inherits` and skipped by protocol dispatch.
    3. `scip_ingest.py` is explicitly a non-CLI skeleton ("NOT a full SCIP protobuf implementation... Not wired to the CLI in this phase").
    4. Cross-artifact edges (Markdown/specs/diagrams) require LLM extraction, which adds token cost, latency, and non-determinism.
  - *Empirical confirmation:* Matches the coordinating thread's local Graphify `0.9.129` AST sample, which resolved **9/9 spending TS imports** but **missed 2 Swift file reads and 1 prompt hash relationship**.
  - *Verdict:* **Do not adopt Graphify as a verification/test-selection dependency.** It duplicates Bun/Fallow on TS imports while missing the exact cross-language/file/prompt edges that cause regressions in Life.
- **Alternatives evaluated:**
  - **Fallow `3.56.0` (already installed, MIT):** Rust module + TS type-aware symbol graph (`--impact-closure`, `--symbol-impact`, `trace`, `boundaries`, `health --coverage-gaps`). Strictly better than Graphify, `dependency-cruiser` (MIT), or `madge` (MIT) for Life's TS/Bun codebase because it is already pinned, deterministic, fast, and type-aware.
  - **Understand Anything `v2.9.8`** (`Egonex-AI/Understand-Anything`, MIT, already wired in `tools/product-map.command`): Multi-agent + Tree-sitter interactive architecture/domain explorer. Useful as an **optional human/agent onboarding viewer**, but unsuitable for verification gating (explicitly noted in `openspec/README.md`: categories/counts drift between runs, consumes substantial time/quota, requires `UNDERSTAND_NO_WORKTREE_REDIRECT=1` in linked worktrees).
  - **SCIP** (`sourcegraph/scip-typescript`, Apache-2.0) + **Swift `IndexStoreDB`** (`apple/indexstore-db`, Apache-2.0, already consumed by Periphery): High symbol precision, but separate per-language indexers still **do not bridge** TS ↔ JSON fixtures ↔ Swift string-path reads ↔ prompt Markdown ↔ shell hooks.
  - **`tree-sitter-stack-graphs`** (MIT/Apache-2.0) & **`colbymchenry/codegraph`** (MIT): Same static-AST-only limitation as Graphify; weaker Swift/TS resolution than Fallow + Swift IndexStoreDB.
- **Cross-language / file / fixture / prompt dependencies:**
  - *Dynamic tracing negative result:* `fsatrace` / macOS `opensnoop` / DTrace are blocked or crippled by macOS System Integrity Protection (SIP) on Apple Silicon without disabling security or building signed EndpointSecurity system extensions — hard incompatibility.
  - *Best-in-class pattern:* Keep Life's explicit, tiny, versioned non-import edge declarations (`NON_IMPORT_EDGES` + `isSwiftWire` + `FULL_SUITE` in `scripts/gates/check-scope.ts`, `readSwiftTestReads` in `scripts/gates/check-swift-targets.ts`, and static contract tests like `wire-fixtures.test.ts` / `prompt-source-contracts.test.ts`) and reuse `openspec/specs/*/evidence.md` for journey-level links (§5).

### 4.5 Machine Resource Scheduling (Single Mac, Simultaneous Worktrees)
- **`tools/heavy.sh` (current):** Atomic `mkdir` locks, 6 lanes (`default`=3 slots, `land`=1, `release`=1, `sim`=1, `light`=1, `push`=1), FIFO + `HEAVY_PRIORITY=1`, `land` drains `default` before starting, `memory_pressure` (<10% free) + swap (>20 GB) crash guard, `xcodebuild` simulator-destination rewrite (prevents duplicate 300-process Simulators), `nice -n 10`, JSONL history.
- **Open-source alternatives:**
  - **`Nukesor/pueue` v4** (Apache-2.0, Rust daemon): Excellent named groups with per-group concurrency, task dependencies, persistent logs, and clean CLI. **Hard gaps vs `heavy.sh`:** (1) requires a long-running background daemon (`pueued`) violating "no new services" unless explicitly wanted; (2) no native macOS `memory_pressure`/swap admission guard; (3) no cross-group preemption/draining (`land` pausing `default` and waiting for active `default` slots to drain); (4) no `xcodebuild` argument sanitization.
  - **`task-spooler` (`tsp`)** (GPL-2.0): Simpler single-queue Unix spooler; lacks multi-lane preemption and memory guards.
- **Verdict:** **Keep `tools/heavy.sh`** (zero daemon, battle-tested against real Mac crashes), and **adapt one macOS-native primitive:** wrap non-release/default builds in `taskpolicy -c utility` (built into macOS) alongside `nice -n 10` so Apple Silicon schedules background checks onto Efficiency cores / lower I/O QoS when live `Life.app` needs Performance cores.

### 4.6 Local Merge Queue, Rebases, Safe Speculative & Batched Exact-Tree Publication
- **Negative results (why off-the-shelf merge queues do not fit):**
  - **GitHub Merge Queue:** Hard incompatibility — requires GitHub Actions / GitHub-hosted CI triggers on `merge_group` events.
  - **Mergify, Trunk Merge Queue, Graphite, Aviator:** Proprietary SaaS control planes + external metadata/CI coupling.
  - **`bors-ng`** (MIT): Official repository **archived April 4, 2024**; also requires a hosted Elixir/Postgres webhook app. (Its **algorithm** — speculative batching + binary-search bisection on failure — remains the gold standard to adapt.)
  - **`arxanas/git-branchless`** (MIT/Apache-2.0): Official repository **archived December 5, 2025**.
  - **Jujutsu (`jj`, Apache-2.0) + `jjq`:** Clean modern VCS with conflict-tolerant auto-rebase and a lightweight local merge queue (`jjq`), **but high adoption friction** for Life's multi-agent T3 worktrees, `.githooks/*`, and existing Git-based `merge-pr.ts`/`baselines.ts` tooling.
  - **`git-spice`** (GPL-3.0): Great stacked-PR CLI, but copyleft license and stack-authoring focus rather than automated multi-PR exact-tree merge queuing.
- **Offline Experiment 2 (this Mac, Git `2.54.0`, synthetic temp repo):**
  - `git merge-tree --write-tree main pr1` and chaining onto `pr2` computed exact speculative merged trees (`1759cfa...`, `c452aa3...`) in milliseconds purely in the object store, exited `1` cleanly on conflicting `pr3`, and `git replay --onto=<C1> --ref-action=print base..pr2` produced exact atomic `update refs/heads/pr2 <new> <old>` instructions with **zero working-tree mutation** (`git status --porcelain` empty).
- **Recommended design (Adapt Bors algorithm + Native Git 2.54):**
  - Keep `scripts/doors/merge-pr.ts` as the single publication door.
  - Add an optional **local batch train script** (`scripts/doors/merge-train.ts`, ~200 LOC, run on `HEAVY_LANE=land`):
    1. Take N verdict-ready PR heads in FIFO order.
    2. Compute speculative merged trees in memory via `git merge-tree --write-tree` (drop/flag any conflicting PR immediately without touching any worktree).
    3. Check out the top speculative tree in one dedicated clean verification worktree and run `bun run check --full` **once for the batch**.
    4. If green: record each prefix/batch exact tree, fast-forward/publish sequentially via `merge-pr.ts` (or `git replay` + squash with `sha=` guard and `Merged-through-door:` trailer, verifying `currentBase` hasn't moved).
    5. If red and `N > 1`: bisect `N/2` (Bors algorithm) to isolate the culprit PR without re-running healthy PRs from scratch.
  - **Payoff:** Eliminates the N-squared rebase-and-recheck thrash when multiple agent worktrees finish concurrently, while preserving exact-tree proof and zero PR CI.

### 4.7 Automated Shrinking Baselines (Ratcheting)
- **Evaluated OSS tools:**
  - **Tool-native baselines already installed:** `fallow baselines prune --check`, `swiftlint --baseline` / `--write-baseline`, `periphery --baseline` / `--write-baseline`. *Limitation:* None of them handle git-move preservation across file renames, cross-file `CODE_TABLES` literals in gate tests, expiry dates (`exemptions.json`), or Swift size ceilings (`swift-ceilings.json`), and each uses a different schema.
  - **`imbue-ai/ratchets`** (Rust, OSS) & **`stewartjarod/baseline`** (Rust, OSS): Purpose-built shrinking-budget ratchets with JSONL output, but younger ecosystems and cannot replace Life's custom `CODE_TABLES` AST/literal inspection or `retiring.json` git-grep checks without wrapping.
  - **`phenomnomnominal/betterer`** (MIT): Mature TS ratcheting runner, but adds a Node/TS harness and custom `.betterer.results` format that duplicates `findings-baseline.ts` without supporting Swift or git-move accounting.
  - **ESLint v9.24+ bulk suppressions** (MIT): Wrong linter (Life uses Biome).
  - **`sarif-tools`** (MIT): Useful if Life standardizes scanner outputs to SARIF 2.1.0 for diffing/reporting, but does not enforce exact-count downward ratchets by itself.
- **Verdict:** **Keep `scripts/gates/baselines.ts` + `findings-baseline.ts` + `shrink-baselines.ts`** (already concise, unified across 6 scanners + 21 in-code tables, git-move-aware). **Small improvement:** test replacing `scripts/gates/test-only-exports.test.ts` with `fallow dead-code --test-only-exports` (built into Fallow 3.56), and test `fallow audit --base <ref>` + `fallow audit-cache` for fast branch-push feedback (keeping full `fallow` baseline check at landing).

### 4.8 Machine-Readable Review Evidence & Provenance
- **Current state:** `scripts/doors/merge-pr.ts` regex-parses Markdown `## Debt verdict` from the PR body; passed trees live in `<git-common-dir>/life-check-passed`; main commits carry `Merged-through-door: <head> <tree>`.
- **OSS standards to adopt (zero external servers):**
  - **CTRF** (Common Test Report Format, MIT, `ctrf.io`): Clean JSON schema for test passes/failures/flakiness/durations across Bun, Swift (`xcresulttool`), and Python.
  - **in-toto Statement v1 + `test-result/v0.1` predicate** (`in-toto/attestation`, Apache-2.0): Standard JSON envelope binding `{subject: gitTreeSha, predicate: {passed, failed, skipped, suite, journeys, reviewVerdict}}` — readable by any tool without inventing another ad-hoc format.
  - **Git Notes (`refs/notes/life-verify`)**: Built-in Git storage attached to commit SHAs without rewriting history; survives worktree deletion and replaces ad-hoc text files (`life-check-passed`) or sits beside them as structured JSON.
  - **GitHub Check Runs API** (REST via `gh api` or `fallow ci post-check-run`): Lets the local Mac runner publish structured pass/fail summaries directly onto PRs **without enabling GitHub Actions**. (Optional; requires a small GitHub App token if check runs are desired, or Commit Status API with existing `gh` PAT.)

### 4.9 Telemetry & Build Health
- **Current state:** `derived/check/{timings,test-times,flaky}.jsonl` + `/private/tmp/life-tools/history.jsonl` + `tools/sweep.sh`.
- **Low-cost local OSS upgrades (no custom dashboard, no cloud uploads):**
  - **Chrome Trace Event Format (JSON)** + **Perfetto** (`google/perfetto`, Apache-2.0): Emit a 30-line `derived/check/last-trace.json` (`ph: "X"`, `ts`, `dur`, `pid`, `tid`, `name`) from `check.ts`. Opening it in `ui.perfetto.dev` (runs locally in browser WASM, zero server upload) or Perfetto's local `trace_processor` instantly reveals critical-path concurrency bottlenecks without building or maintaining any dashboard.
  - **`MobileNativeFoundation/XCLogParser`** (Apache-2.0): Parses Xcode `.xcactivitylog` directly into Chrome Trace JSON (`--reporter chromeTracer`) to diagnose slow Swift files/targets when Swift checks regress.
  - **`xcrun xcresulttool get test-results {summary,metrics}`** (built-in): Extracts per-test timings and failure summaries from `.xcresult` bundles.
  - **DuckDB** (MIT, optional CLI): Ad-hoc SQL directly over `derived/check/*.jsonl` and `/private/tmp/life-tools/history.jsonl` (`SELECT name, quantile_cont(seconds, 0.95) ...`) whenever investigating trends — zero schema migration, zero daemon, zero dashboard.
- **Negative results:** BuildPulse, Develocity, Nx Cloud, Datadog CI Visibility (external uploads / SaaS).

---

## 5. Connecting `changed code → journey → focused tests → actual result` (Mobile E2E Sparingly)

This compares Life's existing layers and identifies exactly where open-source tools add value—without map enforcement or a custom dashboard.

### 5.1 Adoption Comparison of Existing Layers + OSS Additions

| Layer | What it already owns in Life | Strengths | Blind spots / limits | Role in the chain |
| --- | --- | --- | --- | --- |
| **OpenSpec** (`openspec/README.md`, `specs/*/{spec,evidence}.md`, `paths.md`) | 7 domains, **60 journeys (`LIFE-J001`–`J060`)**, **167 scenarios**; **60/60** have `Evidence:` source files & `Related tests:`; **18/60** have `iOS examples:` (`Flows.swift` test names). | Human-curated product boundary; stable permanent IDs; already links cross-language files (Swift + TS + Kotlin + E2E tests) in plain Markdown. | Manual refresh; `Historical run:` lines in `evidence.md` are static snapshots (cannot be auto-rewritten per push without churn). | **Source of truth for `file → journey → related tests & iOS examples`.** |
| **Understand Anything** (`tools/product-map.command`, `v2.9.8`) | Local `.ua/knowledge-graph.json` + official viewer + optional `--guide` HTML reader (`scripts/gen/product-map.mjs`). | Interactive architectural exploration & onboarding tours. | LLM-derived categories/counts drift between runs; high refresh cost; worktree redirect hazard (`UNDERSTAND_NO_WORKTREE_REDIRECT=1`). | **Exploratory viewer only.** Never a gate or test selector. |
| **Bun `--changed=<base>`** | TS/JS import-graph test selection in `check-scope.ts`. | Fast, zero-config, built into Bun `1.4.2`, covers 319 TS/TSX tests. | TS/JS imports only; misses Swift, Python, fixtures, prompts, shell hooks, and reverse mapping to journeys. | **Step 1a:** fast TS affected test selection. |
| **Fallow `3.56.0`** | Dead code, complexity, dupes, boundary rules; unused `--impact-closure`, `--symbol-impact`, `trace`. | Deterministic Rust module graph + optional TS type-aware symbol impact; finds *non-test* TS dependents (e.g., reaching an OpenSpec `Evidence:` entry file from a deep helper edit). | TS/JS only; misses Swift/Python/runtime file reads/prompts. | **Step 1b:** bridges deep TS edits → OpenSpec `Evidence:` files (`changed file → transitive TS callers → journey`). |
| **Swift file-read & scope rules** (`check-swift-targets.ts`, `check-scope.ts`) | 4 Swift packages + `xcodebuild` + string-path reads in Swift tests + `NON_IMPORT_EDGES` + `FULL_SUITE`. | Deterministic cross-language/file/wire/prompt coverage that AST graphs miss. | Target-level granularity (not per-journey or per-E2E-case). | **Step 1c:** bridges Swift, `fixtures/`, `openapi.json`, `prompts/`, and tools/hooks → affected targets & journeys. |
| **Graphify `0.9.129`** | Tree-sitter AST graph + LLM semantic graph. | Good multi-language AST explorer (9/9 TS spending imports in local sample). | Missed 2 Swift file reads & 1 prompt hash relationship; Swift cross-file protocol dispatch gap; SCIP stub unwired; LLM drift. | **Do not adopt** for verification (redundant with Fallow on TS; incomplete on Swift/wire/prompts). |
| **OSS standards to add:** **CTRF** + **in-toto `test-result`** + **Git Notes** + **`xcresulttool`** + **Swift Testing tags / `-only-testing:`** | Not yet wired. | Standardized machine-readable results bound to exact `HEAD^{tree}` / commit SHA; enables running 1–3 targeted mobile E2E tests instead of a full Simulator suite. | Small glue script (~120 LOC) to reverse-index `evidence.md` and emit CTRF/note records. | **Steps 2–4:** focused selection + revision-bound execution evidence. |

### 5.2 Smallest Composable Flow (No Map Enforcement, No Custom Dashboard)

```text
git diff <base>..HEAD
  ├─ TS/JS:   bun test --changed=<base>  +  fallow dead-code --impact-closure <changed>
  ├─ Swift:   check-swift-targets.ts (wire/fixtures/apps/{ios,mac,voice-quiet})
  └─ Non-imp: check-scope.ts (NON_IMPORT_EDGES, prompts, openapi.json)
        │
        ▼  (reverse-index openspec/specs/*/evidence.md — read-only, advisory, zero enforcement)
Affected Journeys (subset of LIFE-J001..J060)
  ├─ Always:  Related Bun + SwiftPM + Python unit/contract tests
  └─ Sparingly (ONLY when diff touches apps/ios/, fixtures/, or openapi.json AND journey lists iOS examples):
              xcodebuild test-without-building -only-testing:LifeE2E/Flows/<testName>
              (or Swift Testing @Test(.tags(.j008)) / .xctestplan as E2E tests migrate)
        │
        ▼  (parse Bun JUnit + swift test xunit + xcresulttool get test-results summary)
Actual Result on Tested Revision
  └─ Write compact CTRF / in-toto test-result JSON keyed by HEAD^{tree} + commit SHA + journey IDs
     into local Git Notes (`refs/notes/life-verify`) or `derived/check/results/<tree>.ctrf.json`
     (optionally publish summary via GitHub Commit Status / Check Run API — no PR Actions, no dashboard)
```

**Why this works:**
- **Mobile E2E runs sparingly:** Only 18 of 60 journeys even have `iOS examples:`. A server-only or Mac-only diff runs **0** iOS Simulator E2E tests; an iOS onboarding diff (`OnboardingStore.swift`) matches `LIFE-J008` and targets only `testPairByLink`, `testBadPairingKeepsTheOld`, `testNoTabBarUntilPaired` instead of booting the full E2E suite.
- **No map enforcement:** Missing or stale `evidence.md` links never block a push (`check.ts` still enforces `bun --changed` + full landing check); the journey resolver is a focused-test accelerator and evidence tagger.
- **No custom dashboard:** Results are queryable via CLI (`git notes --ref=life-verify show HEAD | jq` or DuckDB over JSONL) and readable directly in PR descriptions / GitHub check summaries.

---

## 6. Ranked Decisions: Buy / Adopt / Adapt / Build

| Rank | Decision | Target | Category | Why |
| ---: | --- | --- | --- | --- |
| **1** | **Adopt** | `bun test --no-orphans` + `--update-timings` | Test reliability | Zero new deps; empirically kills leaked descendants on macOS; simplifies `test-times.json` updates. Keep `run-step.ts` for sync spins. |
| **2** | **Adopt** | `taskpolicy -c utility` in `tools/heavy.sh` (default lane) | Resource scheduling | Built-in macOS QoS/E-core clamping shields live `Life.app` dictation/audio better than `nice -n 10` alone. |
| **3** | **Adopt** | `fallow dead-code --impact-closure` / `--symbol-impact` + `--test-only-exports` | Graph & static gates | Already installed (`3.56.0`); unlocks deep-edit → OpenSpec journey resolution and can simplify `test-only-exports.test.ts`. |
| **4** | **Adopt** | **CTRF JSON** + **in-toto `test-result` schema** in **Git Notes** (`refs/notes/life-verify`) + **`xcresulttool`** | Provenance & journey evidence | Zero daemon/dashboard; binds actual Bun/Swift/E2E test outcomes to exact `HEAD^{tree}` + journey IDs. |
| **5** | **Adapt** | **Bors batch/bisect algorithm** on native **Git `2.54` `git merge-tree --write-tree` + `git replay`** | Local merge queue | Empirically verified zero-worktree-mutation speculative batching; replaces serial rebase thrash without GitHub Actions or SaaS. |
| **6** | **Adopt** | **Chrome Trace Event JSON** (viewed in local Perfetto WASM) + **`XCLogParser`** (on-demand) + **DuckDB** (ad-hoc) | Telemetry & build health | Zero custom dashboard, zero cloud upload; instant critical-path visibility across `check.ts` and `xcodebuild`. |
| **7** | **Adopt** | `xcodebuild -only-testing:` / **Swift Testing `@Test(.tags(...))`** driven by reverse-indexed `openspec/specs/*/evidence.md` | Focused mobile E2E | Uses mobile E2E sparingly (only on iOS/wire diffs touching the 18 journeys with `iOS examples:`). |
| **8** | **Adapt** | `cargo-nextest`-style pre-kill hang snapshot (`sample <pid> 1`) + explicit heavy test-group concurrency cap in `run-step.ts` / `check.ts` | Hang diagnostics | Captures real stacks on sync spins before `SIGKILL` without replacing `bun test`. |
| **9** | **Keep (Build/Maintain)** | `check-scope.ts`, `check-swift-targets.ts`, `baselines.ts`, `findings-baseline.ts`, `heavy.sh`, `merge-pr.ts` | Repo-specific core | No OSS tool covers Life's cross-language file reads, git-move-aware multi-scanner ratchets, macOS memory/swap guards, and no-CI exact-tree merge door. |
| **10** | **Reject** | Bazel, Buck2, Pants, Turborepo, Nx, Tuist (project-gen), Graphify (for gating), Pueue, Vitest, `pytest-testmon`, GitHub Merge Queue, `bors-ng` (archived), `git-branchless` (archived), Mergify/Trunk/Graphite, Betterer, BuildPulse/Datadog | Negative results | Hard incompatibilities (PR CI, cloud uploads, Bun/Swift gaps, archived upstream, or net-negative complexity). |

---

## 7. Smallest Sensible Stack & Phased Rollout

**Smallest sensible stack (zero new daemons, zero new build systems, zero external uploads):**
- **Execution & Caching:** `bun test` (`--no-orphans`, `--changed`, `--timings`, `--update-timings`) + `run-step.ts` + `check-trees.ts` + Xcode local CAS (`compile-cache.xcconfig`) + `heavy.sh` (`taskpolicy -c utility`).
- **Static & Graph Analysis:** `biome` + `fallow` (`dead-code`, `health`, `dupes`, `--impact-closure`, `--symbol-impact`, `audit`) + `tsc` (`7.0.2`) + `swiftlint` + `periphery` + `ast-grep` + `check-scope.ts` / `check-swift-targets.ts`.
- **Journey → Focused Test → Evidence:** `openspec/specs/*/evidence.md` reverse index + `xcodebuild -only-testing:` / Swift Testing tags + `xcresulttool` + CTRF / in-toto JSON in `refs/notes/life-verify`.
- **Merging & Telemetry:** `merge-pr.ts` + optional `git merge-tree`/`git replay` local batch train + Chrome Trace JSON (Perfetto) + existing JSONL logs.

### Phased Rollout (Validation & Rollback)

| Phase | Change | Validation gate | Rollback |
| --- | --- | --- | --- |
| **Phase 1 (Zero-risk quick wins)** | Add `--no-orphans` to `bun test` in `check.ts` & `flaky-tests.ts`; add `taskpolicy -c utility` in `heavy.sh` default lane; capture `sample <pid> 1` before `SIGKILL` in `run-step.ts`; emit `derived/check/last-trace.json` (Chrome Trace JSON). | Run existing `scripts/gates/{run-step,heavy-lane,flaky-tests}.test.ts` + confirm no timing regression across 10 consecutive pushes in `timings.jsonl`. | Single-commit revert of flags; zero schema or stored-state impact. |
| **Phase 2 (Journey-to-focused-test + revision evidence)** | Add read-only CLI (`scripts/gates/affected-journeys.ts`) inverting `openspec/specs/*/evidence.md` + `fallow --impact-closure` + `check-swift-targets.ts` to print impacted `LIFE-J###` journeys and targeted `-only-testing:` iOS E2E args; emit CTRF + `in-toto` JSON summary into `refs/notes/life-verify` on `check.ts` / `e2e` completion. | Replay against last 20 merged PRs (including spending & onboarding diffs) and verify precision/recall vs actual files touched; confirm `evidence.md` stays untouched and zero map enforcement blocks pushes. | Delete advisory script and `git update-ref -d refs/notes/life-verify`; existing `life-check-passed` continues unchanged. |
| **Phase 3 (Fallow gate tightening)** | Prototype `fallow dead-code --test-only-exports` vs `test-only-exports.test.ts` and `fallow audit --base` + `audit-cache` for scoped branch pushes (keeping full baseline check at landing). | Compare findings diff on 10 PRs; verify zero false negatives vs full-repo `ts-static.ts fallow` at landing. | Revert to existing `ts-static.ts` invocation. |
| **Phase 4 (Speculative local merge train — only if land-lane queueing hurts velocity)** | Add `scripts/doors/merge-train.ts` using `git merge-tree --write-tree` + `git replay --ref-action=print` + 1 dedicated verification worktree + Bors bisection, publishing through `merge-pr.ts`. | Exercise on synthetic bare remote + 5-PR conflict/flake test matrix (`door-hardening` style); shadow-run `--dry-run` against real open PRs before enabling live publication. | Stop invoking `merge-train.ts`; continue calling `tools/merge-pr.sh <pr>` directly. |

---

## 8. Remaining Uncertainties

1. **SwiftPM SwiftBuild compilation cache (CAS):** Xcode `27.2` / Swift `6.4.2` defaults to `--build-system swiftbuild`, yet `swift build` still lacks a stable CLI flag for shared cross-worktree CAS without hitting `SDKStatCaches.noindex` errors. Worth re-testing on each Xcode minor update (high potential speedup for the 4 SPM packages).
2. **`fallow audit --base` + `audit-cache` wall-clock vs. full `fallow` on this repo:** Needs a timed benchmark in a worktree with `node_modules` installed to confirm whether `audit-cache` actually beats Life's current `check:fallow` duration across concurrent worktrees.
3. **Bun `--no-orphans` interaction with intentionally detached test helpers:** Any test in `apps/server` or `scripts/gates` that intentionally spawns a detached daemon and inspects it after a child `bun test` exits should be checked during Phase 1 rollout (synthetic test passed cleanly; full suite not run here per no-heavy-build constraint).
4. **GitHub Check Runs vs. local Git Notes visibility:** Publishing local verification results as GitHub Check Runs (without GitHub Actions) requires a GitHub App installation token (`gh` user PATs can only post legacy Commit Statuses, not Check Runs). Decide whether local `refs/notes/life-verify` + PR body summary is sufficient or if a lightweight personal GitHub App is worth registering.
5. **`git replay` experimental status:** Git `2.54.0`'s manpage still marks `git replay` as `EXPERIMENTAL` (flags may evolve across Apple Git updates); Phase 4 can rely purely on stable `git merge-tree --write-tree` + `git commit-tree` + `merge-pr.ts` squash merge if avoiding experimental flags is preferred.

---

## 9. Primary Sources

- **Repo ground truth:** `scripts/gates/check.ts`, `check-scope.ts`, `check-trees.ts`, `run-step.ts`, `flaky-tests.ts`, `slow-tests.ts`, `baselines.ts`, `findings-baseline.ts`, `ts-static.ts`, `swift-check-steps.ts`, `check-swift-targets.ts`, `test-only-exports.test.ts`, `scripts/doors/merge-pr.ts`, `merge-trace.ts`, `tools/heavy.sh`, `tools/compile-cache.xcconfig`, `tools/product-map.command`, `openspec/README.md`, `openspec/paths.md`, `openspec/specs/*/evidence.md`.
- **Bun test CLI & `--no-orphans` / `--timings` / `--changed`:** Local `bun test --help` (v1.4.2), [oven-sh/bun](https://github.com/oven-sh/bun), [Bun test docs](https://bun.com/docs/cli/test).
- **Fallow:** Local `fallow --help` (v3.56.0), [fallow-rs/fallow](https://github.com/fallow-rs/fallow) (MIT).
- **Biome:** Local `biome check --help` (v2.6.10), [biomejs.dev](https://biomejs.dev) (MIT/Apache-2.0).
- **Xcode / Swift / Selective Testing / Telemetry:** Local `swift build/test/package --help` (Swift 6.4.2), `xcrun xcresulttool --help` (Xcode 27.2), [swiftlang/swift-testing](https://github.com/swiftlang/swift-testing) (Apache-2.0), [MobileNativeFoundation/XCLogParser](https://github.com/MobileNativeFoundation/XCLogParser) (Apache-2.0), [mikeger/XcodeSelectiveTesting](https://github.com/mikeger/XcodeSelectiveTesting) (MIT), [atakankarsli/xctestplanner](https://github.com/atakankarsli/xctestplanner) (MIT), [tuist/tuist](https://github.com/tuist/tuist) (MIT CLI / MPL-2.0 server).
- **Codebase Graphs & Specs:** Local `graphify 0.9.129` source (`affected.py`, `swift_dispatch.py`, `scip_ingest.py`), [graphify-labs/graphify](https://github.com/graphify-labs/graphify) (Apache-2.0), [Egonex-AI/Understand-Anything](https://github.com/Egonex-AI/Understand-Anything) (MIT), [Fission-AI/OpenSpec](https://github.com/Fission-AI/OpenSpec) (MIT), [sourcegraph/scip-typescript](https://github.com/sourcegraph/scip-typescript) (Apache-2.0), [github/stack-graphs](https://github.com/github/stack-graphs) (MIT/Apache-2.0).
- **Build Systems & Caches:** [moonrepo/moon](https://github.com/moonrepo/moon) (MIT), [jdx/mise](https://github.com/jdx/mise) (MIT), [vercel/turborepo](https://github.com/vercel/turborepo) (MIT), [nrwl/nx](https://github.com/nrwl/nx) (MIT), [bazelbuild/bazel](https://github.com/bazelbuild/bazel) (Apache-2.0), [facebook/buck2](https://github.com/facebook/buck2) (MIT/Apache-2.0), [pantsbuild/pants](https://github.com/pantsbuild/pants) (Apache-2.0), [TraceMachina/nativelink](https://github.com/TraceMachina/nativelink) (Apache-2.0), [buchgr/bazel-remote](https://github.com/buchgr/bazel-remote) (MIT).
- **Test Reliability, Scheduling, Baselines, Provenance & Merge Queues:** [nextest-rs/nextest](https://github.com/nextest-rs/nextest) (MIT/Apache-2.0), [Nukesor/pueue](https://github.com/Nukesor/pueue) (Apache-2.0), [bors-ng/bors-ng](https://github.com/bors-ng/bors-ng) (MIT, archived 2024-04-04), [arxanas/git-branchless](https://github.com/arxanas/git-branchless) (MIT/Apache-2.0, archived 2025-12-05), [jj-vcs/jj](https://github.com/jj-vcs/jj) (Apache-2.0), [abhinav/git-spice](https://github.com/abhinav/git-spice) (GPL-3.0), [phenomnomnominal/betterer](https://github.com/phenomnomnominal/betterer) (MIT), [imbue-ai/ratchets](https://github.com/imbue-ai/ratchets), [ctrf-io/ctrf](https://github.com/ctrf-io/ctrf) (MIT), [in-toto/attestation](https://github.com/in-toto/attestation) (Apache-2.0), [google/perfetto](https://github.com/google/perfetto) (Apache-2.0), local `git merge-tree --help` & `git replay --help` (Git 2.54.0).
