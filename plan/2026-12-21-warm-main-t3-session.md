# Fast, Warm Ask Life Across All T3 Providers [IMPLEMENTING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/haylife-fast-orchestrator
Work-Outcome: Cut Ask Life / Hey Life latency on Codex from ~11.5 s to ~3.4 s (at 1× Standard pricing), preserve warm prompt caches to save tokens across consecutive turns, and keep heavy investigations off the main thread via the Agents bar — all through T3's shared interface layer with zero per-provider plumbing.

## Owner Approvals (21 Dec 2026)

- Track 1 (`disabledAgentMcpServers: ["life"]`): approved.
- Track 2 risk acceptance: approved **quiescence-verified warm reuse** on full-power `main` turns (workers and `reads` turns remain cold-detached).
- Track 3 prompt bump (`prompts/main-session.v20.md` → `v21`): approved.
- Fast mode (`serviceTier: "priority"`): omitted (stays user-configurable; no 2× quota default).

## Objective

Deliver all three speed + token-savings tracks cleanly at T3's shared interface layer (no Fast-mode 2× quota default — stays user-configurable):
1. **Track 1 (Bounded — implemented):** Disable the duplicate personal `life` MCP server inside embedded T3 via T3's existing `disabledAgentMcpServers` setting (`t3-settings.ts`), eliminating the **4.76 s** remote internet MCP stall on every cold Codex resume.
2. **Track 2 (Strict — T3 + Life):** Keep healthy full-power main-session threads warm across turns (eliminating the remaining ~3.3 s Codex respawn/prep tax AND preserving warm provider prompt caches to save tokens) by routing Life's two MCP doors through T3's existing shared `McpGateway` + `McpSessionRegistry` layer with T3-owned `(credentialId, activeRunId)` verification and synchronous detach error propagation — resolving all 3 Round 2 blockers across every provider (including HTTP-only drivers like Muse) with zero per-provider plumbing.
3. **Track 3 (Prompt / UX — after Tracks 1–2, pending owner prompt-bump approval):** Unhobble `prompts/main-session.v20.md` → `v21` so `main` handles 0-tool & 1–2 tool lookups inline and delegates >15–20 s investigations to stronger background workers visible in the Agents bar.

### Verified Baseline (Dec 19–21 live traces)

- 114 completed main-session turns; only **3 / 114 (2.6%)** delegated to workers.
- `"Test"` on `codex:gpt-6.3-astra` (`reasoningEffort: medium`, `serviceTier: default`): **11.6 s total**, **0 reasoning tokens**:
  - `0.04 s` Life server `claim` + `settle`
  - `1.9 s` T3 spawning Codex `app-server` + plugin sync + `GET /models`
  - `4.8 s` Codex `thread/resume` blocking on personal `~/.codex` MCP servers — `[mcp_servers.life]` hitting `https://…/mcp` over the internet, duplicating Life's built-in `life_connector` (`0.10 s` loopback)
  - `1.4 s` post-MCP turn prep
  - `3.37 s` OpenAI API call (`service_tier: "default"`, 79.8k cached tokens)

---

## Track 1: Suppress Duplicate Personal `life` MCP Server [DONE locally]

- `apps/server/src/agent-service/runtimes/t3/t3-settings.ts`: merge `"life"` into `disabledAgentMcpServers` in `t3SettingsOf`, preserving any other user-disabled MCP servers.
- Embedded T3's `CodexAdapter.ts:1906` and `ClaudeAdapter.ts:3085` already honor `disabledAgentMcpServers` and safely ignore names absent from the user's config. Life's own loopback bridges (`life_connector`, `agent_service`) are unaffected.
- Verified with `bun test apps/server/src/agent-service/runtimes/t3/t3-server.test.ts` (27/27 pass) and `t3-runtime.test.ts` (18/18 pass).

---

## Track 2: Warm Main T3 Sessions via T3's `McpGateway` Authority Boundary (Strict)

### Why T3's `McpGateway` + `McpSessionRegistry` solves all 3 Round 2 blockers cleanly

Inspected upstream T3 (`apps/server/src/mcp/McpGateway.ts`, `McpGatewayHttp.ts`, `McpSessionRegistry.ts`, and `ProviderSessionManager.ts`):
- `McpSessionRegistry.issue()` ALREADY mints a **cryptographically random `uuidV4` `credentialId`** + 32-byte Bearer token per thread load (`McpSessionRegistry.ts:127`) — distinct from the instance-scoped `providerSessionId` on multi-thread providers!
- `McpGateway.route()` ALREADY routes HTTP MCP servers through T3's `/mcp/up/<name>` for **all** providers (Codex, Claude, Pi, Cursor, ACP, and HTTP-only Muse!) and immediately aborts open relays (`Deferred.succeed(binding.revoked)`) when a binding is replaced or revoked (`McpGateway.ts:204`, `ProviderSessionManager.ts:979,4132`).
- `McpGatewayHttp.ts` intercepts every single MCP HTTP request in-process inside T3 before forwarding to the upstream.

### Concrete Design (T3 patch + Life runtime)

1. **Host-armed loopback upstreams in T3 `McpGateway` (closes Blockers 1 & 2 across all providers):**
   - Add a host-only RPC (parallel to patch `0003`'s `thread.setInstructions`):
     - `thread.armHostMcp(threadId, { doors: { agent_service: { url, bearer }, life_connector: { url, bearer } }, expectedRunId?: string })`
     - `thread.disarmHostMcp(threadId)` — immediately completes the turn's `Deferred` (`revoked`) so any in-flight HTTP relay to Life is aborted at once and all subsequent calls return `401`.
   - Extend `McpGateway.route()` so configured host-managed loopback upstreams (`agent_service`, `life_connector`, marked as host-armed rather than OAuth) are ALWAYS pointed at T3's `/mcp/up/<name>` using T3's per-load Bearer token (no `t3-tool-shim.ts` stdio process needed at all, works for Muse too!).
   - In `McpGatewayHttp.ts`, before relaying a host-armed door to Life's `127.0.0.1` `agent-tool-server`:
     1. Authenticate T3's per-load Bearer token via `registry.resolve(bearer)` and verify `binding.credentialId === scope.thread.providerSessionId`. **Always mint a fresh `McpSessionRegistry` credential on every host-managed load replacement** (do not reuse matching credentials in `ProviderSessionManager.ts:875–925`) and pass `revokeMcpCredential: true` on detach so obsolete loads fail closed immediately.
     2. Distinguish **MCP discovery** (`initialize`, `notifications/initialized`, `tools/list`) from **tool execution** (`tools/call`): allow authenticated discovery during authorized startup (`starting` or `running` run, so cold Codex `thread/resume` succeeds), while keeping `tools/call` strictly gated on a live host-armed grant + active running turn (`running`). For `subagent: true` child threads, preserve `t3-tool-claims.ts`'s `armedRuns` task-to-run validation (including continuation runs within the same Life turn).
     3. Enforce **quiescence-verified warm reuse** (owner-approved 21 Dec 2026 for full-power `main` turns only): track `inFlightRequests` per thread in `McpGatewayHttp`; at `disarmHostMcp`, abort any open relay (`Deferred.succeed(revoked)`) and report whether `inFlightRequests > 0` (non-quiescent → mark thread dirty and force detach). Any stray `tools/call` arriving while disarmed returns `401` AND marks the thread dirty (forcing detach before the next turn). Zero `401` replay; strip cross-turn `mcp-session-id` for Life's stateless `servedOnce`.
     4. Inject Life's revocable `Authorization: Bearer trn_...` (or child key for subagents) on the last hop to `127.0.0.1`.
2. **Synchronous detach verification in T3 + fail-closed `dirtyThreads` in Life (closes Blocker 3):**
   - Add an `awaitUnload?: boolean` option to `provider-session.detach` in T3 (or a dedicated host RPC `thread.unloadProvider`) that awaits `unloadUnattachedProviderThreads` / `releaseEntry` and **propagates errors** instead of swallowing them at `ProviderSessionManager.ts:2590`, and revokes `mcpCredentialId` unconditionally (`revokeMcpCredential: true`).
   - In Life (`t3-turn.ts`, `t3-runtime.ts`):
     - Keep a thread warm across turns **only** when `agent.isMainSession === true && agent.power === "full" && end.ok === true && !isStopping` AND no unexpected post-turn run occurred AND `stopLeftTasks` succeeded.
     - Always call `thread.disarmHostMcp(threadId)` on every turn end (whether warm or detached).
     - Workers and `reads` threads still call verified `unload()` on every turn end.
     - Track `dirtyThreads: Set<string>`: mark dirty on failed `unload`, failed `stopLeftTasks`, uncertain `dispatchT3TurnMessage` failure, unexpected post-turn run (inside or outside the suggestion window via persistent thread-level stream watch or pre-dispatch projection check comparing latest runId), explicit `stop(ref)`, or T3 server exit. Before arming the next turn on a dirty thread, verified `unload` MUST succeed or fail closed with `PrePromptCancelled`.
   - Delete `t3-tool-shim.ts` once all T3 doors route through `McpGateway` (or keep only if non-gateway tests need it — prefer deletion per `AGENTS.md`: *"Remove superseded implementations"*).
   - Update `.claude/rules/agent-service.md`.

### Track 2 Verification & Checks
- Stale load credential calling `/mcp/up/agent_service` **first** after T2 arms → `401`; live load credential succeeds under T2's grant.
- Delayed T1 `tools/call` arriving after `disarmHostMcp` or during T2 → aborted/refused, never executed under T2's grant; concurrent calls spanning revocation fail closed.
- Failed unload, `stopLeftTasks` error, uncertain dispatch error, unexpected post-turn run (even after suggestion wait closes) → thread stays dirty and refuses next turn until unload succeeds.
- Delegated child threads (`subagent: true`) receive child-scoped credentials, fail closed when root disarms, and cannot outlive parent turn.
- Workers and `reads` threads always detach; changed host instructions (patch `0003`) apply on warm turns.
- Live proof: two back-to-back `"Test"` asks on Codex show 0 `thread/resume` on turn 2, warm prompt cache hit, and ~3.4 s total latency (Standard tier).

---

## Track 3: Unhobbled Main → Strong-Worker Delegation (Agents Bar)

- Pending owner confirmation to bump `prompts/main-session.v20.md` → `v21`.
- Keep `main` fast & capable (Tracks 1–2). Update brief so `main` keeps 0-tool / 1–2 tool lookups inline and delegates >15–20 s multi-step investigations to a worker visible in the Agents bar.

---

## Milestones

- [x] Track 1: Suppress duplicate remote `life` MCP via T3 `disabledAgentMcpServers` · D01
- [ ] Track 2 review: Pass Astra independent plan review on `McpGateway` warm-session design · D02
- [ ] Track 2 build: Implement T3 `McpGateway` host-armed doors + verified detach + Life warm main lifecycle · D03
- [ ] Track 3: Unhobble main-session prompt for Agents-bar delegation (`v20` → `v21`) · D04
- [ ] End-to-end live measurement: latency, warm cache token savings, and delegation rate · D05
