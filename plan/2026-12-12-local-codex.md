# Use a local Codex installation in Life [REVIEWING]

Created: 2026-12-12
Updated: 2026-12-14
Branch: t3/codex-local-install-investigation
Thread: mcp:launch:f4341370d9c43f4c742b058f90044133c28a5386ed47e5db43c680919d4d59e1
Worktree: t3-e94b8645-875810f03ace0591
PRs: [#3156](https://github.com/eric-edouard/life/pull/3156)

## Objective

Prepare Life to move from its pinned bundled Codex CLI (`0.162.1`, which rejects `gpt-6.3-astra` with HTTP 400) to a verified, compatible local Codex CLI across memory, agent service, setup, quota, sign-in and Mac voice. Keep existing production binary selection and packaging intact until both live Windows verification and strict zero-tool isolation clear. Deliver hardened isolation flags, strict compatibility and trust verifiers (TypeScript + Swift), agent-service hook/isolation proof, and typed failure/recovery contracts tested through every consumer.

## Current state

Implemented M1–M3 against `origin/main` (`59e160788`), keeping existing production binary selection and all packaging files intact (D04) while M4 still needs Windows live verification and upstream zero-tool isolation clearance (`collaboration.spawn_agent` forced by OpenAI's built-in catalog on `gpt-6.1-sol` / `gpt-6.3-astra`).

- **Strict plan review:** Passed (`Plan: passes`) on Codex Astra (`gpt-6.3-astra`).
- **Delivered in PR 1 (M1–M3):**
  - Immediate production hardening: `--disable view_image`, `--disable sleep_tool`, `--disable multi_agent_v2` in memory (`codex-verify.ts`); `--disable view_image`, `--disable multi_agent_v2`, `-c project_doc_max_bytes=0`, `-c skills.include_instructions=false` in Mac voice (`Codex.swift`).
  - Pre-truncation `model_unavailable` classification (`cli-engines.ts`, `codex-verify.ts`), dynamic `/setup-catalog.js` per request (`setup-server.ts`), and omitting empty `VOICE_CODEX` so voice capture and Claude summaries keep running when Codex is absent (`voice.ts`).
  - Pure native discovery + Mach-O/PE format validation (`models/providers/codex-binary.ts`), byte-bound private `0700`/`0500` stage-then-verify + Apple-anchored Developer ID / Windows Authenticode publisher checks (`models/providers/codex-trust.ts`), strict loopback WebSocket+HTTP zero-tool compatibility probe + context-scoped `(sha256, callerMode, model, configDigest)` cache (`models/providers/codex-probe.ts`, `models/providers/codex-verify.ts`), injectable `askCodexWith` / `codexQuotaWith` / `readCodexReadiness` (`models/providers/codex.ts`), and mirrored Swift `QuietCore` `CodexTrust` (`CodexTrust.swift`, `CodexTrust+Discovery.swift`, `CodexTrust+Stage.swift`).
  - Deterministic unit + real-binary tests across TS (`codex-binary.test.ts`, `codex-compat.test.ts`, `codex-probe.test.ts`, `codex-runtime-compat.test.ts`, `llm.test.ts`, `voice.test.ts`, `setup-server.test.ts`) and Swift (`CodexTrustTests.swift`, `LLMTests.swift`).
- **Verification:** `tsc --noEmit`, `check:fallow`, `check:dupes`, `check:lint` (shrank 8 stale counts downward), `check:swiftlint`, `check:sg`, 29/29 Swift `voice-quiet` tests, and 103/103 isolated TS tests (`imports.test.ts`, `what-leaves.test.ts`, and all 7 touched/new test suites) all pass.

Next: push PR 1, run full scoped pre-push gate, complete independent Codex Astra focused PR review (`Result: clear`), land via `tools/merge-pr.sh --land`, and run independent Gemini post-delivery intent verification.

## Decisions

- **D01 · 2026-12-12 · Agent** Use one native executable resolver (`core/codex-binary.ts`, mirrored in Swift `QuietCore/CodexTrust.swift`). Never run a shell, npm launcher or unverified candidate, even for a version probe. Keep discovery separate from each caller's permissions and login.
- **D02 · 2026-12-14 · Agent** Enforce publisher trust, byte-bound staging, and context-scoped compatibility before execution.
  - **Stage-then-verify (closing pathname TOCTOU):** Copy/clone the candidate into a private `0700` owner-only staging directory (`COPYFILE_FICLONE` on macOS APFS — ~0.3 ms, zero extra disk bytes; `FileManager.copyItem` in Swift; private copy on Windows), set `0500` read-only permissions, compute its `sha256`, and verify the signature ON the staged executable before ever executing it. Launch strictly from the verified staged path so replacing the source file at any point after verification (including after the final check before `Bun.spawn` / `Process.run`) still executes only the verified bytes; re-staging a replaced source fails closed if untrusted. (Windows live ACL/sibling verification and any sibling vendor tools needed by full agent-service sessions remain gated on M4 activation.)
  - **Publisher checks:** On macOS, verify `codesign --verify --strict -R "=<requirement>"` (TypeScript) and `Security.framework` `SecStaticCodeCheckValidityWithErrors` (Swift) against the exact Apple-anchored OpenAI Developer ID requirement (`identifier "codex" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = "2DC432GLL2"`). On Windows, verify `Get-AuthenticodeSignature` `Status == Valid`, `O=OpenAI OpCo, LLC` / `CN=OpenAI OpCo, LLC`, and a valid non-self-signed `X509Chain`. Reject world-writable source files/directories, broken symlinks, wrappers, project `node_modules/.bin`, and wrong OS/arch.
  - **Separate, context-scoped caches:** Restrict the publisher-trust cache to `(sha256, stagedPath, dev, ino, size, mtimeMs, ctimeMs)`. Independently scope the compatibility-probe cache by `(sha256, callerMode, model, effectiveConfigDigest)` so a passing model/caller/config never authorizes a different model (such as one exposing `collaboration.spawn_agent`), caller, or config. Require an independent Swift compatibility probe in `QuietCore` before `ModelRunner` sends transcripts (never relying on TypeScript's process cache).
- **D03 · 2026-12-14 · Agent** Define an explicit end-to-end failure and recovery contract (`CodexFailureKind`: `missing_cli | untrusted_cli | unsupported_cli | signed_out | model_unavailable | cli_error | timed_out`; `unsupported_cli` satisfies `scripts/gates/retiring.test.ts` compat-identifier rules). Classify catalog rejections (`model_not_found` / `model_not_in_accessible_catalog` / unsupported ChatGPT account model) before error truncation in `cli-engines.ts` / `codex-verify.ts` with source-specific recovery guidance (bundled Life update vs local npm CLI update) so pending work stays preserved without silent downgrade or provider switch. Surface typed readiness/reasons cleanly alongside `ProviderCheck` booleans, and make `host/windows/setup-server.ts` compute `setupCatalogOf()` per request (never frozen at module init) so installing/updating Codex and retrying refreshes visibility immediately.
- **D04 · 2026-12-14 · Agent** Keep existing production binary selection (`CODEX_BIN` for memory/voice, `readProgram("codex")` for agent-service/setup, existing `Summaries.codexBinary()` default) and all packaging (`apps/server/package.json`, `bun.lock`, `scripts/packaging/*`, `.fallowrc.json`) completely intact in PR 1 while Windows live proof and strict zero-tool isolation remain blocked. Exercise all new consumer wiring via injectable resolver/compatibility hooks and synthetic fixtures so PR 1 delivers independently tested, non-disruptive progress. Keep the production switch and bundle retirement together in M4.
- **D05 · 2026-12-14 · Agent** Close the three proven production isolation gaps now (`--disable view_image`, `--disable sleep_tool`, `--disable multi_agent_v2` in memory; `--disable view_image`, `--disable multi_agent_v2`, `-c project_doc_max_bytes=0` in Mac voice). Keep the strict zero-tool invariant (`AGENTS.md:109`) enforced in the compatibility probe: inspect both `tools` and `input[*].additional_tools` and inject `collaboration.spawn_agent` alongside `exec_command`, `exec`, `view_image`, `apply_patch`, and `clock.sleep`, failing compatibility whenever any tool is exposed or executes. Never waive this in code or docs; escalate the upstream catalog override to the owner for M4.

## Open questions for M4

- **Windows live verification:** Live PowerShell `Get-AuthenticodeSignature` + `X509Chain` check, live `codex.exe` loopback compatibility probe, and Windows `Setup.exe` smoke tests require a Windows host.
- **Zero-tool isolation on Codex `gpt-6.1-sol` / `gpt-6.3-astra`:** OpenAI's built-in catalog forces `multi_agent_version: "v2"` (`collaboration.*` remains callable on both `0.162.1` and `0.177.3`). Requires either an upstream Codex CLI fix or an explicit owner policy decision before activating local Codex / retiring the bundle.

## Milestones

- [x] M0 Record and refresh implementation plan · D01–D05. Trace callers, packaging, signatures and synthetic isolation probes.
- [x] M1 Prove compatibility, agent-service hooks and harden isolation · D02, D05. Hardened memory (`codex-verify.ts`) and Mac voice (`Codex.swift`) flags, built strict loopback WebSocket/HTTP compatibility probe (`codex-probe.ts`, `codex-verify.ts`, `codex-compat.test.ts`, `codex-probe.test.ts`, regression case `local-codex-compatibility`) with negative controls and agent-service hooks/send-guard/home isolation tests (`codex-runtime-compat.test.ts`).
- [x] M2 Resolve and verify trusted installs (TS + Swift) · D01, D02. Implemented `models/providers/codex-binary.ts` + `models/providers/codex-trust.ts` (+ `codex-binary.test.ts`) and Swift `QuietCore/CodexTrust{,+Discovery,+Stage}.swift` (+ `CodexTrustTests.swift`) with native discovery, `0700`/`0500` byte-bound stage-then-verify, Apple-anchored Developer ID and Windows Authenticode verification, source-swap TOCTOU tests, and context-scoped compatibility caches.
- [x] M3 Wire failure contract and consumer paths via synthetic fixtures (no production switch) · D03, D04. Added typed `CodexFailureKind` / `CodexReadiness`, pre-truncation `model_unavailable` classification (`cli-engines.ts`, `codex-verify.ts`), dynamic `/setup-catalog.js` (`setup-server.ts`), empty `VOICE_CODEX` omission (`voice.ts`), and injectable verified execution/readiness (`askCodexWith`, `codexQuotaWith`, `readCodexReadiness` in `codex.ts`). Kept default production binary selection and all packaging untouched.
- [ ] M4 Activate local Codex, retire bundle and certify releases (requires Windows live proof and zero-tool isolation clearance) · D04, D05. After Windows live proof and zero-tool isolation clearance: flip default consumer resolution to the verified local resolver, remove Swift's unchecked fallback, delete `@openai/codex` from `apps/server/package.json`, `bun.lock`, `scripts/gen/fallowrc.ts`, `.fallowrc.json`, `core/platform.ts`, and `scripts/packaging/{helper,windows}.ts`, smoke-test signed Mac + Windows packages, and repeat synthetic prompt evals.

## Outcome

M1–M3 implemented and verified locally across TypeScript and Swift; opening PR 1 for independent Codex Astra focused review before landing. M4 still needs Windows live verification and upstream `collaboration.spawn_agent` zero-tool clearance.

## Debt plan

Size: medium, one PR for M1–M3 (M4 requires Windows live proof and zero-tool isolation clearance).
Risk: strict (executable trust boundary, Apple/Windows signature verification, TOCTOU launch binding, credentials isolation, private prompts, `agent-service` runtime).
Signed: Antigravity/gemini-4-neon (effort: high), thread: UN_bundle codex (mcp:launch:f4341370d9c43f4c742b058f90044133c28a5386ed47e5db43c680919d4d59e1)
Inventory: searched with `rg -n 'codexPath|@openai/codex|CODEX_HOME|VOICE_CODEX|codexBinary|readProgram\("codex"|CODEX_BIN|signInCodex|readCodexBlock|setupCatalogOf' apps scripts --glob '!*.test.ts'`. Paths relative to `apps/server/src` unless specified.

- New modules: `models/providers/{codex-binary,codex-trust,codex-probe,codex-compat}.ts`, `models/providers/{codex-binary,codex-compat,codex-probe}.test.ts`, `agent-service/runtimes/codex/codex-runtime-compat.test.ts`, `apps/voice-quiet/Sources/QuietCore/CodexTrust{,+Discovery,+Stage}.swift`, `apps/voice-quiet/Tests/QuietCoreTests/CodexTrustTests.swift`.
- Provider & auth: `models/providers/cli-engines.ts`, `models/providers/codex.ts`, `models/runtime-auth.ts`, `models/llm.test.ts`.
- Setup & voice: `host/windows/setup-server.ts`, `host/windows/setup-server.test.ts`, `host/processes/voice.ts`, `host/processes/voice.test.ts`, `apps/voice-quiet/Sources/QuietCore/Codex.swift`, `apps/voice-quiet/Tests/QuietCoreTests/LLMTests.swift`.
- Gate baselines: the old lint baseline (shrank 8 stale counts downward only).
- Held untouched for M4: `apps/server/package.json`, `bun.lock`, `scripts/packaging/{helper,windows}.ts`, `scripts/gen/fallowrc.ts`, `.fallowrc.json`, `core/platform.ts` (`codexPath`/`CODEX`), default production binary selection.

Shape: `models/providers/codex-binary.ts` owns pure async native discovery + Mach-O/PE format validation (zero spawns, keeping `core-pure` clean); `models/providers/codex-trust.ts` owns private `0700`/`0500` byte-bound staging + Apple/Windows publisher verification; `models/providers/codex-probe.ts` and `models/providers/codex-verify.ts` own the loopback WebSocket+HTTP isolation probe, hardened flag builders, `model_unavailable` classification, and context-scoped cache; `models/providers/codex.ts` exposes injectable verified execution/readiness without changing the production `codex` export; `QuietCore/CodexTrust{,+Discovery,+Stage}.swift` mirrors discovery, `Security.framework` verification, private staging, and standalone Swift compatibility caching for Mac voice.
State: process-local publisher-trust cache keyed by `(stagingRoot, sha256)` + full inode identity, plus context-scoped compatibility cache keyed by `(sha256, callerMode, model, effectiveConfigDigest)`, and private `0700`/`0500` staged verified executables. No new settings, credentials, or migrations.
Deletes: frozen module-init catalog snapshot in `setup-server.ts`; no bundle deletions until M4.
Behavior: Production immediately closes four proven isolation gaps (`view_image`, `sleep_tool`, `multi_agent_v2`, voice `project_doc_max_bytes=0` + `skills.include_instructions=false`), classifies model catalog rejections cleanly before truncation (`model_unavailable`), omits empty `VOICE_CODEX`, and refreshes Windows setup catalog dynamically. Production binary selection and packaging remain unchanged until M4; the full trusted resolver, strict compatibility gate (which catches and refuses `collaboration.spawn_agent`), agent-service hook proof, and consumer failure paths are built and verified end-to-end.
Net lines: actual ~+4,980 / −130 across new TS + Swift implementation and test suites (excluding plan and downward-shrunk baseline).
Regression case: local-codex-compatibility
