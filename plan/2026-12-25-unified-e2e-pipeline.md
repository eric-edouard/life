# Unified Cross-Platform E2E Pipeline & Drift Sweeper [IMPLEMENTING]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/e2e-testing-strategy
Thread: 1efe0128-9194-4049-b4db-10bfc892de86
PRs: pending

## Objective

Deliver a fast, non-flaky, zero-AI-cost, cross-platform E2E testing pipeline across Server, macOS, Windows, iOS, and Android, paired with continuous product-map and E2E-coverage drift detection — without hogging the owner's Mac mini or daytime/nighttime CI slots.

## Observable Success

- **Phase 1 (Parallel: Unified Nightly CI + Product Map Refresh & Drift Sweeper):**
  - `.github/workflows/nightly-e2e.yml` runs on nightly `schedule` and `workflow_dispatch` (`permissions: { contents: read }`, `concurrency: { group: nightly-e2e, cancel-in-progress: false }`, pinned action SHAs matching `portable.yml`):
    - `server-e2e` (`ubuntu-24.04`): runs `scripts/e2e/{e2e-key-flows,demo,clean-env,nightly-qa,phone-backup,simulator}.test.ts` + `apps/voice-server/src/onboarding-voice-handoff.test.ts` + `scripts/e2e/drift-sweeper.ts`.
    - `windows-e2e`: reuses `./.github/workflows/windows-codex.yml` via `workflow_call` (no workflow duplication).
    - `android-e2e`: reuses `./.github/workflows/android.yml` via `workflow_call` (after adding `workflow_call` trigger to `android.yml` — covers unit tests, release rehearsal, and KVM emulator smoke; keeps `android-pictures.yml` untouched as visual-only).
    - `apple-e2e` (`macos-26`, **single `strategy.matrix` with `max-parallel: 1`** across `mac-e2e` and `ios-e2e`): even when `windows-codex.yml`'s `windows-t3-stage.yml` uses 1 macOS slot, total macOS usage never exceeds 2 of 5 free slots.
      - `mac-e2e`: runs `swift test life` (incl. macOS `RenderedUITests`) + `packaged-onboarding.ts` (reusing `portable.yml` cache keys & `DEVELOPER_DIR: /Applications/Xcode_26.3.app/Contents/Developer`).
      - `ios-e2e`: installs `xcodegen` (matching `portable.yml`), runs `scripts/e2e/e2e-phone.ts` on `macos-26` simulator.
    - `summary` (`ubuntu-24.04`, `if: always()`): writes a Markdown job summary (`$GITHUB_STEP_SUMMARY`) of all suite outcomes + uploads JSON telemetry artifact.
  - `scripts/e2e/e2e-phone.ts` & `scripts/e2e/simulator.ts` support CI cleanly: skip `inHeavyLane`/`checkSimulatorCapacity` when `process.env.CI === "true"`, and fall back to the newest available iPhone simulator when `iPhone 18 Pro` is absent on the runner image.
  - `scripts/e2e/nightly-qa.ts` extends its existing `derived/check/nightly-qa.jsonl` telemetry with retry/flake tracking and adds an idle-yield guard (`mini` queue check / `--yield` flag) so local/Mac-mini nightly runs yield to active interactive work instead of hogging slots.
  - `floorplan/product/architecture.json`, `floorplan/links.json`, and `floorplan/look.json` are refreshed together for major features landed since `de90645b05`, verified by `node floorplan/build.mjs` and `bun scripts/gates/naming.test.ts`.
  - `scripts/e2e/drift-sweeper.ts` (+ unit tests) is purely mechanical: diffs commits since the last `floorplan/product/architecture.json` commit, lists unassigned source paths in `apps/` and uncovered `SETUP_CATALOG` steps, and emits JSON + Markdown without brittle commit-message keyword heuristics.
- **Phase 2 (Zero-Cost AI Cassette Mocks + Time-Travel Snapshots + Anonymizer):**
  - One shared `resolveMockLlmUrl()` helper (`apps/server/src/models/mock-url.ts`): requires `isMeasuredCopy() && !isOwnLife()`, parses with `new URL(...)`, and allows **only** `http:` to `127.0.0.1`, `localhost`, or `[::1]` (throws on any other non-empty value).
  - `scripts/e2e/fake-models.ts` adds `/v1/chat/completions` + deterministic record/replay cassette store (keyed by prompt/input digest or scenario tag).
  - `askOnce()` (`apps/server/src/models/llm.ts`, including `LocalPhotoCall`) and `runVoiceModelCall()` (`apps/server/src/models/voice-model-call.ts`, mapping loopback JSON to `VoiceModelOutput`) route through `resolveMockLlmUrl()` when active, with unit tests covering allowed (measured copy + loopback), ignored (real owner Life / non-measured), and rejected (non-loopback / non-http URL) input classes.
  - `scripts/e2e/snapshot.ts` (+ tests) creates consistent immutable snapshots (`copyDb` via `VACUUM INTO` + `data/` + `state/` + `machine/` + pre-built derived indexes + `manifest.json`) and restores them via APFS clonefile (`cp -cR` on macOS) / `cp --reflink=auto` (Linux) / copy (Windows) with frozen `LIFE_NOW`.
  - Factor a shared external-directory scanner `scanDirectory(dir, truth)` in `scripts/gates/scrub-check.ts` (using the exact same credential, home-path, and `loadTruth()` patterns, tested on an external temp dir with planted credential, home path, and `truth/` PII).
  - `scripts/e2e/anonymize-dataset.ts` (+ tests) slices a date window, runs `writeMeasuredSettings()`, deterministically replaces `truth/` entities via a bijective map, optionally runs `--helium` *after* deterministic replacement via the owner's configured ZDR/local provider, refuses any output path inside a git repo with a remote, and hard-gates output with `scanDirectory()`.
- **Phase 3 (Unified `argent` Golden Flows + Coverage Map + Soft Auto-Gating):**
  - `.argent/e2e/suite.config.yaml` + deterministic zero-LLM YAML flows cover onboarding + the 4 core flows (`question`, `reply`, `promise`, `delegate`) with `requires:` platform filters (`ios`, `android`, `macos`). Validated in CI via a pure Bun/Zod schema + file-reference test (`scripts/e2e/argent-flows.test.ts`, no unpinned `argent` install in CI); `argent e2e check`/`run` remains local/Mac-mini.
  - `fixtures/e2e/coverage-map.json` maps every `SETUP_CATALOG` step and core flow to covering E2E test paths or explicit status (`unit-only` / `uncovered`).
  - `scripts/gates/e2e-coverage-gate.test.ts` validates `coverage-map.json` schema, referenced test files, and `SETUP_CATALOG` registration — **keeping `floorplan/` decoupled per `floorplan/README.md`** ("no check or test depends on them"), while `drift-sweeper.ts` cross-references `floorplan/product/architecture.json` purely as an informational nightly report.

## Milestones

- [x] Plan review · P0
- [x] Phase 1A: Unified nightly-e2e.yml + CI simulator support + nightly-qa yield/flake · M1A
- [x] Phase 1B: Refresh floorplan (architecture/links/look) + mechanical drift-sweeper · M1B
- [ ] Phase 1 PR review, land on main, and independent intent-verifier check · V1
- [x] Phase 2A: resolveMockLlmUrl + fake-models cassettes + askOnce/voice-model-call seam · M2A
- [x] Phase 2B: snapshot.ts + scrub-check external scanner + anonymize-dataset.ts · M2B
- [ ] Phase 2 PR review, land on main, and independent intent-verifier check · V2
- [ ] Owner approval gate: agree on exact E2E suite flows (using refreshed floorplan + drift-sweeper output) · G3
- [ ] Phase 3A: Unified argent e2e Golden Flows + Bun/Zod schema test · M3A
- [ ] Phase 3B: coverage-map.json + e2e-coverage-gate.test.ts · M3B
- [ ] Phase 3 PR review, land on main, and final independent intent-verifier check · V3

## Consequential Decisions & Risks

- **macOS concurrency budget:** `apple-e2e` uses `max-parallel: 1` inside a single matrix (`mac-e2e`, `ios-e2e`) so even alongside `windows-codex.yml`'s `windows-t3-stage.yml` macOS job, total macOS slots never exceed 2 of 5 free public-repo slots.
- **Strict exposure:** `.github/workflows/nightly-e2e.yml`, `.github/workflows/android.yml`, and `scripts/gates/scrub-check.ts` are in `.work-on-code.json` `strict` paths; each requires independent `review-strict`, pinned action SHAs, `permissions: { contents: read }`, and zero secrets.
- **Script gate invariants:** All new scripts under `scripts/e2e/` use `parseScriptArgs`, avoid `Bun.$` / `Bun.spawnSync`, keep `simctl` inside `scripts/e2e/simulator.ts`, pass `naming.test.ts` and `what-leaves.test.ts`.
- **Sequential phases with blind `intent-verifier`:** Land each phase via PR + `tools/merge-pr.sh`, then run a fresh blind `intent-verifier` child against `origin/main` before starting the next phase.
- **Owner suite-scope gate before Phase 3 (2026-12-25):** Before authoring the actual E2E test suite in Phase 3, present the refreshed feature/onboarding inventory (from M1B's updated floorplan + drift-sweeper) and agree with the owner on the exact flows to include.

## Next Safe Action

Re-run independent `plan-review` on the reshaped plan; once `Plan: passes`, parallelize M1A and M1B in isolated worktrees.
