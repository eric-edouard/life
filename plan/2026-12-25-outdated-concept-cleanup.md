# Outdated concept cleanup & MCP/tool unhobble (2026-12-25)

Behavior-preserving cleanup after a week of rapid changes (pendant-optional #5807, Peer Link #5740/#5802, retired blocks #5706, screen words recall #5791, Move Life #5767, hey-life v2 #5815, worker unhobbling #5765). Zero user-facing functionality changes; every security, privacy, send, and continuous-upgrade invariant stays intact.

## Batch A — Life MCP bugs, surface hygiene & tool unhobble (Strict, zero prompt-file bumps)

1. **Fix live MCP bugs & contradictions:**
   - `apps/server/src/host/http/tools/owner-request-tools.ts`: make `submit_request_for_owner`'s help page lazy (`() => ...`) using `readRequestRules()` so the 10 literal `{{owner}}` template leaks disappear.
   - `apps/server/src/host/http/tools/agent-tools.ts`: align `ask_life`'s help page with its short description on `sendNow` (21 Dec 2026 ruling); drop `"reads"` from `read_agent_work.surfaces` (it is `isHisOnly: true`, and agents already have `read_registered_agents`).
   - `apps/server/src/host/http/tools/event-tools.ts`: drop `"reads"` from `read_events_since_cursor.surfaces` (registered agents don't poll).
   - `apps/server/src/host/http/mcp.ts`: pass `instructions: mode === "connector" ? instructions() : undefined` in `buildServer` so `/reads` stops receiving connector write/send instructions (no inline instruction string literal, keeping `prompt-source-contracts.test.ts` green).
   - Strip internal leaks from tool pages/schemas: `#2443` (`matter-tools.ts`), `records/answer-icon.ts` (`owner-request-tools.ts`), `bun life memory correct` (`memory-correction-tools.ts`), `before 2 Nov 2026` (`life-status-tools.ts`), stale `"pendant transcripts"` (`memory-read-tools.ts`), and `"his Mac"` -> `"his computer"` where cross-platform.
2. **Gate phone-only connector RPCs on `phoneIn(auth)` & trim narrow `/reads` roles:**
   - Tag phone-only connector tools (`phoneOnly: true` on `ToolDef`) and build two `createMcpHandler` instances in `mcp.ts` (`isPhone: true` vs `isPhone: false`), selected using the exact `phoneIn(auth)` check (`extra?.phone === true && extra.agent === undefined`, matching `mcp-tool.ts:435` and `sign-in-routes.ts:62`).
   - Update `mcp-compat-gate.test.ts` Direction B (iPhone Kit -> Host) to list tools with `{ phone: true }`, update `mcp-descriptions.test.ts` to verify both non-phone (well under 16k) and phone tool listings + `ask/<name>` pages, and update non-phone rejection assertions in `host-tools.test.ts`, `pairing-tools.test.ts`, `ai-account-tools.test.ts` where unregistering phone-only tools returns a JSON-RPC error instead of `result.isError`.
   - Keep `ask_owner_to_unlock_host` unconditionally offered (matches pinned `agent-tool-server-roles.test.ts` & Linux CI).
   - Trim `/reads` for `reminders` and `peers` roles so they don't receive unrelated system/design tools (`read_design_catalog`, `read_processing_runs`, `read_memory_changes`, `read_system_resource_samples`).
3. **Unhobble tool descriptions & pendant wording (no prompt-file bumps):**
   - Relax forced sequences in `artifact-tools.ts` (`read_web_pages`, `create_web_page_draft`), `owner-request-tools.ts` (`read_pending_owner_requests`), and trim `forward_owner_ask_to_agent` (`main-session-tools.ts`) under 450 chars; update `TOOL_DESCRIPTIONS_IN_CODE` counts in `scripts/gates/prompt-source-contracts.test.ts` if any file's count drops.
   - Add a `{{owner}}`-leak and description-budget gate test for `registeredAgentToolServer` alongside `mcp-descriptions.test.ts`.
4. **Verification (Batch A):** `bun test` on `mcp-descriptions.test.ts`, `mcp-compat-gate.test.ts`, `mcp-reader.test.ts`, `host-tools.test.ts`, `pairing-tools.test.ts`, `ai-account-tools.test.ts`, `agent-tool-server*.test.ts`, `main-session-prompt.test.ts`, `scripts/gates/prompt-source-contracts.test.ts`, plus hosted CI dispatch.

## Batch B — Nuke outdated concepts & legacy shims

1. Remove Peer Link legacy prose-parsing fallback in `ConnectedLives.swift` and `ConnectedLives.kt` (#5740). **Keep** `and (ask_key is null or ask_key not like 'peer_%')` in `thread-reads.ts:486` to preserve untrusted-data isolation on pre-#5740 upgraded DBs.
2. Remove ephemeral cache legacy `{changes, words}` fallback in `MemoryReceipt.swift` and `MemoryReceipt.kt` (#5041).
3. Remove `hey-life-request-end` v1 `{ last }` reply fallback in `hey-life-request-end.ts` (#5815).
4. Move `connector` (`false -> { off: true }`) and `voice.transcriber` (`"scribe" | "speech" -> undefined`) `z.preprocess` runtime shims from `settings-schema.ts` into one-time `convertSettings` in `settings.ts` (zero runtime shims; add `data-migration-gate.test.ts` cases for both legacy inputs + backup copy, and update any unit test calling `Settings.parse` directly on legacy values).
5. Clean up pre-T3 runtime remnants & retired-block test fixtures: inline `RETIRED_RUNTIMES` into `store-step.ts` (remove from `contract.ts`), fix stale comments in `t3-runtime.ts` and `arrival-route.ts`, and update retired `which_person` / `settings.offer` test fixtures (`ThreadPolishT2cTest.kt`, `AnswerPartTest.kt`, `LifeThreadTests.swift`). Check `runtime-for.ts` `"claude"` shim callers before removing.
6. Check `thread_entry_settings_offer` partial index in `agent-service-schema.ts:292` against `rollback-shape.ts`; drop via `store-step.ts` + schema removal only if clean with rollback-shape gate, otherwise skip.
7. **Verification (Batch B):** focused `bun test` on settings, data-migration-gate, hey-life-request-end, runtime-for, peer-inbox, thread-reads + hosted CI (`static`, `application`, `apple`).

## Batch C — Unify split behaviors

1. Unify the 4 divergent `isPendantPaired` implementations (`read-overview.ts`, `tray.ts`, `setup-state.js`, `Integration.swift`) onto one canonical helper / wire boolean.
2. Deduplicate 10-minute stint grouping, ref formatting, and FTS5 + CJK/Thai fallback scan in `apps/server/src/memory/search/screen-words-read.ts`.
3. Deduplicate `resolveResticBinary` + backup/complete-tag/snapshot-lookup across `apps/server/src/host/backups/backup.ts` and `move.ts`.
4. **Verification (Batch C):** focused `bun test` on `screen-words-read`, `backup`, `move`, `read-overview`, `tray` + hosted CI.

## Explicitly deferred (separate scoped PRs)

- **Prompt file bumps & `STAGE_RECEIPT_CODE` edits** (`main-session.v42`, `agent-service-brief.v27`, `worker-brief.v2`, `connector-instructions.v5`, `agent-packet.ts`, `main-session-prompt.ts`, `spending-stop.ts`): require live LLM eval calls and receipt updates (`prompt-versions.test.ts`). Keep isolated from pure code cleanups.
- **`phone.noPendant` UI removal**: deferred until `phone.noPendant` is retired from `setting-rows.json` and onboarding/setup.
- **T3 boundary cleanup** (`"codex" | "claudeAgent" | "pi"` branches, provider tool blocklists, `agent-moves.ts`, `<subject>` XML parsing): touches T3's contract.
