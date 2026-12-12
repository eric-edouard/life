# Use a local Codex installation in Life [READY]

Created: 2026-12-12
Updated: 2026-12-12
Branch: t3/codex-local-install-investigation
Thread: mcp:launch:f4341370d9c43f4c742b058f90044133c28a5386ed47e5db43c680919d4d59e1
Worktree: t3-e94b8645-875810f03ace0591
PRs: none

## Objective

Remove Codex from the Mac and Windows packages. Let a compatible local CLI update independently of Life. A Codex user can sign in, run memory and agents, read quota and use Mac voice after a restart. Other users need no Codex installation. Recorded content must reach a model with no callable tools or ambient instructions.

## Current state

Investigation and plan only. The bundled 0.162.1 rejected Astra with HTTP 400. The naming evaluation reported 36 passing synthetic cases with local 0.177.3 and the same dedicated login. This establishes a candidate, not a minimum version. Both Mac executables carried OpenAI signatures. Both reported unified_exec enabled despite the disable flag. The memory flags also leave sleep_tool enabled. Neither observation proves a tool was offered.

Next, after implementation is authorized, refresh against main and obtain independent strict plan review before code. Coordinate with [Codex runtime parity](../docs/plans/2026-12-12-codex-parity.md). Leave the provider reserve logic, model defaults and agent permissions alone.

## Decisions

- **D01 · 2026-12-12 · Agent** Use one native executable resolver. Never run a shell, npm launcher or unverified candidate, even for a version probe. Keep discovery separate from each caller's permissions and login.
- **D02 · 2026-12-12 · Agent** Accept compatible upgrades by behavior. Check the signed executable, CLI options and actual model request against synthetic responses. A version string, a flags list and a successful answer are individually insufficient. Reject unknown behavior before private input. No exact version pin.
- **D03 · 2026-12-12 · Agent** Keep existing selections and pending work. Explain missing install, unsupported build, missing login and unavailable model separately. Offer install or update instructions and retry. Never auto-install, downgrade, change provider or borrow another login.
- **D04 · 2026-12-12 · Agent** Ship one coordinated change after both platforms pass. If proof fails, keep the current packaging in the release. Roll back a shipped regression by restoring the prior signed Life release without changing credentials or data.

## Open questions

Resolve with fixtures before removing the bundle. Which Windows distributions have a verifiable OpenAI publisher? Can an isolated local endpoint reproduce the actual tool declarations for both execution modes? If a distribution cannot be authenticated or isolation cannot be established, block its release and report the gap.

## Milestones

- [x] M0 Record implementation plan · D01–D04. Trace callers, packaging and the observed version mismatch.
- [ ] M1 Prove compatibility · D02. Reuse the local mock server pattern in codex-live.test.ts with disposable homes, synthetic input and no external traffic. Exercise the real memory and Swift voice arguments, inspect every outgoing request for tools, search, skills, plugins and injected instructions, and simulate a tool request with a harmless sentinel. Assert no execution or persistent session. Include negative controls that expose a tool or load a seeded instruction. Verify final text, JSON events, usage, images, voice schema and quota parsing. Cover the old catalog rejection and the new catalog success without changing models.
- [ ] M2 Resolve trusted installs · D01, D02. Check fixed native locations and known npm vendor layouts, including nvm with no Node on PATH, Homebrew symlinks and Windows user installs. Resolve real paths, target OS and architecture. Require a valid Apple signature with OpenAI team and executable identity or verified Windows Authenticode publisher and product. Reject impostors, broken links, wrappers, project bins and wrong architectures. Prefer a compatible candidate deterministically. Revalidate replacements before launch, including the long-running voice helper. Run compatibility probes once per verified binary identity per process in isolation. Prove a swapped file cannot inherit a pass.
- [ ] M3 Switch consumers · D01–D03. Use the resolver for setup visibility, login, readiness, quota, memory execution, desk launch and session reads, voice sign-in and helper launch. Keep separate memory and voice homes, the owner's desk login and second Life isolation. Use the existing restricted environment. Remove Swift's unchecked fallback and preserve standalone helper use through the same validated path. Test fresh and existing selections, missing CLI, sign-out, model rejection, update, removal, recovery and restart. Unrelated providers and voice capture must still start. Confirm the chosen account can see the requested model and handle a later server rejection explicitly.
- [ ] M4 Retire bundle and verify releases · D01–D04. Remove the dependency, lock entries unique to it, generated fallow exemption, resource path and both copy branches. Update setup guidance, security documentation and packaging tests. Inspect signed Mac and Windows x64 artifacts for absence of Codex. Smoke test each installed app with and without a trusted CLI under the actual launcher environment. Exercise Mac voice and desk restart. Repeat the 36 synthetic cases under the approved evaluation budget. Require the repository gate, strict debt verdict and independent goal verification.

## Outcome

Plan delivered. No production change, live evaluation, Windows certification or release in this phase.

## Debt plan

Size: medium, one proposed PR.
Risk: strict (executable trust, credentials, private prompts and desk runtime).
Signed: Codex/gpt-6.3-astra (effort: medium), thread: Can Life use locally installed Codex? (mcp:launch:f4341370d9c43f4c742b058f90044133c28a5386ed47e5db43c680919d4d59e1)
Inventory: searched with `rg -n 'codexPath|@openai/codex|CODEX_HOME|VOICE_CODEX|codexBinary|readProgram\("codex"|CODEX_BIN' apps scripts`. Paths relative to apps/server/src unless specified.

- Packaging: apps/server/package.json:14, core/platform.ts:109, scripts/packaging/helper.ts:66, scripts/packaging/app.ts:258, scripts/packaging/windows.ts:164, scripts/gen/fallowrc.ts:730, bun.lock and .fallowrc.json.
- Setup and execution: apps/mac/Sources/LifeApp/Helper.swift:21, host/status/app-answer.ts:70, host/integrations/integrations.ts:643, core/proc.ts:86, models/providers/codex.ts:88,162,199,228, models/llm.test.ts:478.
- Desk: desk/runtimes/codex/codex-app-runtime.ts:745,762, codex-sessions.ts:56 and codex-live.test.ts:15 in that directory.
- Voice: host/processes/voice.ts:77,247,514, host/commands/voice-command.ts:102 and apps/voice-quiet/Sources/QuietCore/{Summaries.swift:44,Codex.swift:18,ModelRunner.swift:46}.

Shape: one platform resolver for trusted candidates, with provider compatibility checks above it. Preserve the one-way imports and separate execution policies.
State: process-local verification results only. No new credentials, persisted paths, settings or migration.
Deletes: bundled paths and copy rules, package pin, duplicate discovery and unchecked fallback.
Behavior: Codex becomes an external prerequisite for memory and Mac voice. A failed check stops only the affected Codex work with a recovery action. Existing agent permissions and account boundaries remain.
Net lines: estimate +320 / −120 including tests, excluding generated files. Recount after the first commit.
Regression case: local-codex-compatibility
