# Bun 1.5 AOT Compilation for Life (Mac + Windows) [IMPLEMENTING]

Created: 2026-12-26
Updated: 2026-12-26
Branch: t3/bun-aot-polish
PRs: #6055 (merged), #6056 (merged)
Work-Outcome: Cut steady RAM and idle CPU across Life's compiled helper processes on both macOS and Windows using Bun 1.5 `--aot` with zero latency regression.

## Goal

Ship Bun 1.5 ahead-of-time (`--aot`) compilation for Life's compiled helper (`Helpers/life` on macOS, `life.exe` on Windows) without breaking any Bun-CLI consumer (`send-guard-hook`, `voice-server`, `LIFE_BUN` / Stagehand browser), with full macOS + Windows parity and zero latency regression.

Prior evidence ([docs/research/2026-12-19-bun-compile/report.md](../docs/research/2026-12-19-bun-compile/report.md)): on Life's gateway, Bun 1.5 AOT cut steady RSS by 59% (138 -> 56 MiB), peak RSS by 31% (202 -> 141 MiB), idle CPU by 61%, startup by 4x (4.63 -> 1.09 s), and helper binary size by 33% (157 -> 105 MB). On the live Mac mini, Life's `life` processes (`agent-service`, `watch`, `gateway`, `memory nightly`, `chat-sync`, `archive`, `call-sound`) hold ~3.4 GB footprint.

## Reshaped after Astra plan review (2026-12-26)

Astra caught four concrete blockers in the initial 3-milestone draft:
1. `assets/default-skills/web-automation/SKILL.md:109` uses `LIFE_BUN` to install Stagehand browser on clean hosts; `.github/workflows/windows-codex.yml:314` invokes `send-guard-hook.js` directly; T3 patch 0004 retains script-shaped hook fixtures.
2. Folding `send-guard-hook` into `life-entry.ts` risked eager CLI boot on every tool call.
3. Compiling `voice-server` separately duplicated the Bun runtime (~131.5 MB) while adding 4 worker-path, Drizzle migration, Silero VAD ONNX/WASM, and signing risks.
4. Bun 1.5.0 cannot cross-compile `--aot` (`error: --aot can't cross-compile.` when targeting `bun-windows-x64` from macOS/Linux).

**Design pivot (`ponytail` ultra):** Ship **one** dedicated `bun` runtime (`Helpers/bun` on macOS, `bun.exe` on Windows) alongside AOT `life` (`Helpers/life`, `life.exe`).
- **Disk tradeoff:** `life` shrinks 157 -> 105 MB (−52 MB); `bun` adds ~132 MB → net ~+80 MB on disk (smaller than a separate compiled `voice-server`, and zero worker/migration/ONNX/guard/Stagehand browser rewrites).
- **Capabilities preserved 100%:** `send-guard-hook.js` stays isolated and fast, `voice-server` keeps its exact bundle/workers/migrations/VAD assets, `LIFE_BUN` keeps working for Stagehand browser on clean macOS and Windows hosts, and `windows-codex.yml` keeps testing the packaged guard script directly.
- **Native-only AOT:** Apply `--aot` on native builds (`Helpers/life` built on macOS; `life.exe` built on native Windows CI), keeping non-AOT `--compile` for off-Windows cross-builds.

## Affected callers

1. **Packaging & signing:**
   - `scripts/packaging/helper.ts` (`COMPILE_FLAGS` split into base flags + native-only `AOT_FLAGS = ["--aot"]`)
   - `scripts/packaging/app.ts` (copy `process.execPath` -> `Contents/Helpers/bun`, sign with `entitlements`)
   - `scripts/packaging/windows.ts` (on native Windows `process.platform === "win32"`, copy `process.execPath` -> `APP/bun.exe` and enable `--aot` on `life.exe`; off-Windows cross-builds stay non-AOT and keep `life.exe` as the fallback runtime)
   - `scripts/packaging/helper.test.ts`, `scripts/packaging/check-windows-wake.ts`
2. **Runtime consumers of the bundled Bun binary:**
   - `apps/server/src/host/platform/host-platform-contract.ts` + `host-platform-mac.ts` + `host-platform-windows.ts` (name `bunExecutable`: `"bun"` / `"bun.exe"`; resolve helper `bun` beside `life`, falling back to `process.execPath` in dev checkouts or off-Windows cross-builds)
   - `apps/server/src/agent-service/runtimes/send-guard-env.ts` (`guardToolHooksOf` and `agentEnvOf`'s `LIFE_BUN` point to the bundled `bun` executable when present beside `process.execPath`, else `process.execPath`; `BUN_BE_BUN: "1"` stays harmlessly for dev/fallback)
   - `apps/server/src/host/processes/voice.ts` (`voiceServerLaunchOf` launches `Helpers/bun` / `bun.exe` when present beside `life`, else falls back to `life` with `BUN_BE_BUN=1`)
   - `apps/server/src/host/watcher/resource-sample.ts` (attribute `Helpers/bun ...voice-server/index.js` and `bun.exe ...voice-server\index.js` to `voice.server`, alongside existing `life` rules)
   - `.github/workflows/windows-codex.yml` (point `$env:HOOK_PROGRAM` at `bun.exe` when present, else `life.exe`)

## Approach (2 reversible milestones)

### M1 — Ship dedicated `bun` runtime alongside `life` & wire consumers (Mac + Windows)
- Add `bunExecutable` (`bun` / `bun.exe`) to host platform contract and a small shared resolver (`bundledBunPath()`) that checks for `bun` / `bun.exe` beside `process.execPath` (packaged) and falls back to `process.execPath` (dev checkout / cross-build).
- Package and sign `Contents/Helpers/bun` in `scripts/packaging/app.ts` and copy `bun.exe` on native Windows in `scripts/packaging/windows.ts`.
- **Guard isolation (critical security boundary):** Stock `bun` does not bake in `--no-compile-autoload-dotenv` / `--no-compile-autoload-bunfig`. Check in an isolated `send-guard-bunfig.toml` (`preload = []`) beside `apps/server/src/agent-service/runtimes/send-guard-hook.ts`, copy it alongside `send-guard-hook.js` in `buildResources()` (`scripts/packaging/helper.ts`), and have `guardToolHooksOf()` pass `["--config=<send-guard-bunfig.toml>", "--no-env-file", "--no-install", script]` (matching `voiceServerLaunchOf()`). Fail closed if either the guard script or its isolated config is missing — works identically in dev/test checkouts and packaged builds.
- Point `send-guard-env.ts` (`guardToolHooksOf`, `LIFE_BUN`), `voice.ts` (`voiceServerLaunchOf`), `resource-sample.ts`, `check-windows-wake.ts`, and `windows-codex.yml` (including the isolation flags on `$env:HOOK_PROGRAM`) to use `bun` / `bun.exe` when present.
- **Checks (M1):**
  - `send-guard-env` + `t3-tool-hooks-harness` tests proving malformed input, missing guard, missing isolated `bunfig.toml`, refusal, post-call recording, and **hostile working directory** (containing `.env` + `bunfig.toml` with `preload`) cannot inject code or alter env when run via `bun`.
  - `voice.test.ts` + `resource-sample.test.ts` proving `voice.server` attribution for both `Helpers/bun` and `bun.exe`.
  - `LIFE_BUN --version` / Stagehand browser install command contract check (`web-automation/SKILL.md:109`).
  - Hosted CI `group=static` and `group=windows` (`windows-codex.yml` guard test + `check-windows-wake.ts`).

### M2 — Enable Bun 1.5 `--aot` on native `life` builds (Mac + Windows) + paired proof
- Enable `--aot` for native builds in `scripts/packaging/helper.ts` (`buildHelper`) and `scripts/packaging/windows.ts` (`compileLifeExe` when `process.platform === "win32"`), while keeping non-AOT `--compile` for off-Windows cross-builds.
- **Checks & paired measurements (M2 — Mac + Windows):**
  - **Size check:** compare total installed `Life.app` and Windows `APP` folder size before vs after.
  - **Paired RAM + idle CPU + latency benchmarks (Mac AND native Windows):** compare bundle vs AOT on `gateway`, `watch`, and `agent-service` aggregate RSS/footprint, idle CPU, gateway HTTP p50/p95, and `send-guard-hook` p95 latency on **both** macOS (Mac mini / local) and native Windows CI (proving zero latency regression on either host).
  - **Runtime & security verification (Mac):** `scripts/packaging/helper.test.ts`, `search-worker` thread, `iroh` native addon load, deliberate error stack legibility, hardened runtime code-signing & notarization check on `Life.app` with AOT `Helpers/life` + signed `Helpers/bun`.
  - **Native Windows verification:** hosted Windows CI (`group=windows`, `windows-codex.yml`) verifying `life.exe --aot` metadata/icon/version, execution, `search-worker`, `iroh` addon, `bun.exe` isolated send-guard & voice-server launch, and restart/update path.
- **Rollback:** One-line removal of `--aot` from native build flags (`Helpers/bun` stays harmlessly or reverts in one commit).

## Milestones

- [x] Ship dedicated bun runtime and wire consumers (Mac + Windows) · M1
- [x] Enable Bun 1.5 AOT on native life builds with paired RAM/latency/signing proof · M2
