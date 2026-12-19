# Plan: Pi warm Ask Life parity & unhobbling (Revision 2)

Date: 2026-12-16
Branch: `t3/pi-warm-unhobble`

## Goal

Bring the `pi` runtime to full Mac Ask Life warm-session parity with `codex` (#3252) and `claude` (#3259), and remove `pi`-only context hobbling so Pi Ask Life and multi-turn Pi agents are fast, cache-friendly, and zero-authority when idle.

## Baseline evidence (isolated real-Pi E2E on `origin/main` `b6af9bfa4`)

- 4 Ask Life turns + 1 presence `keep` on real `pi-coding-agent` + OpenRouter ZDR (`fast` route):
  - **5 cold Pi subprocess spawns** (`spawnsSoFar: 1..5`).
  - Follow-up `prepareMs`: **790–1,926 ms** (cold Bun + Pi + jiti transpile on every turn).
  - Presence `keep`: **802 ms**, hit MCP server twice with the static `keyOf(id)` fallback (`staticKeyHits: 2`), then the very next `talk` killed and respawned Pi anyway.
- Live Pi SDK micro-probe confirmed:
  - `pi.registerMcpServer()` + `pi.unregisterMcpServer()` work live inside a single running RPC process (`tAttach1: 34 ms`, `tClear: 0 ms`, `tAttach2: 5 ms`).
  - `--tools bash,read,web_fetch,web_search,mcp__agent_service__*,mcp__life__*` automatically activates dynamically registered MCP tools.
  - `agent-session.js` catches exceptions thrown inside extension command handlers and still returns `{ success: true, data: { disposition: "handled" } }` — so control ops MUST verify an authenticated ack rather than trusting `disposition: "handled"` alone.

## Design (Revision 2 — addressing Astra R1 findings)

### 1. Authenticated, diskless in-band control channel (`pi-main-tools.ts`, `pi-extension.ts`, `pi-connection.ts`, `pi-runtime.ts`)

Managed own-Life Ask sessions (`isOwn && a.isMainSession === true && isAsk === true && !isCompact`):

- **Zero-authority spawn & login-env scrubbing:**
  - `piRowOf` sets `canRotateMainGrant: isOwn` and accepts `isCompact` through `piOpenOf(row, launchWithin, pause)` (`open(a, resume, opening, isAsk, isCompact)`).
  - `piRowOf.spawn` strips `[KEY, AGENT_TOOL_KEY_ENV, PI_EXTENSION_ENV.agentToolUrl, PI_EXTENSION_ENV.reads, PI_EXTENSION_ENV.controlKey, PI_EXTENSION_ENV.controlCmd]` from `loginEnvLess(...)` so poisoned inherited shell variables can never leak into a dynamic or static Pi process.
  - In dynamic mode (`isOwn && a.isMainSession === true && isAsk === true && !isCompact`), `piRowOf.spawn` omits `AGENT_TOOL_KEY_ENV`, `LIFE_AGENT_SERVICE_URL`, and `LIFE_CONNECTOR_READS`, and generates per-process:
    - `controlKey`: 32 random bytes (hex) in `PI_EXTENSION_ENV.controlKey`.
    - `controlCmd`: `life-ctl-<16-hex>` in `PI_EXTENSION_ENV.controlCmd`.
  - `pi-extension.ts` reads both via `taken()` (immediately deleted from `process.env`) and includes both in `SECRET_ENV_KEYS` so `isolatedBashEnv` strips them from Bash children.
  - `writeSessionConfig` removes any `mcp.json` inside the per-session `PI_CODING_AGENT_DIR` (`session-config/<ref>`) so no user/config `mcp.json` can shadow extension-registered `agent_service` or `READS_SERVER`.
  - In dynamic mode, `pi-extension.ts` starts with **zero** MCP servers registered, `isAttached = false`, `currentAgentToolConnection = undefined`, `currentFacts = undefined`, and `currentSpending = undefined`.
- **Encrypted request + HMAC-authenticated stdout ack (zero disk files, zero slash-command collisions):**
  - During `piOpenOf` startup, `get_commands` verifies BOTH `PI_EXTENSION_COMMAND` AND (in dynamic mode) `controlCmd` are registered before any control payload is ever sent.
  - Because `controlCmd` is a random per-process name (`life-ctl-<16-hex>`), owner chat messages cannot collide with it.
  - To run `attach` or `clear`:
    - `pi-main-tools.ts` generates a fresh 12-byte `iv` (`nonce`), encrypts `{ nonce, op, agentToolConnection?, reads?, facts? }` with **AES-256-GCM** using `controlKey` (with `controlCmd` as AAD), and sends `{ type: "prompt", message: `/${controlCmd} ${iv}.${ciphertext}.${tag}` }` over the private stdin pipe, bounded by `timeoutMs` (`launchWithin` for attach, `EXIT_WITHIN_MS` for clear).
    - `pi-extension.ts` decrypts & authenticates the payload with `controlKey`; any invalid tag/format fails closed and writes an HMAC-signed error ack (never mutating state).
    - On completion, `pi-extension.ts` writes a single JSON line to `process.stdout`:
      `{ type: "life_control_ack", nonce, ok, servers, error?, hmac }` where `hmac` is `HMAC-SHA256(controlKey, canonicalPayload)`.
    - `pi-connection.ts` intercepts `type === "life_control_ack"` on stdout and forwards it to the pending control waiter.
    - `pi-main-tools.ts` requires: valid HMAC, `ack.nonce === nonce`, `ack.ok === true`, RPC response `success === true && data?.disposition === "handled"`, and `ack.servers` equal to the **exact expected server set** (`["agent_service", ...(reads ? [READS_SERVER] : [])]` for attach; `[]` for clear). Any mismatch, error, or timeout closes Pi immediately.
- **Explicit idle authority & dynamic guards inside `pi-extension.ts`:**
  - `attach`:
    - Sets `currentFacts = payload.facts`, `currentAgentToolConnection = payload.agentToolConnection`, rebinds `currentSpending = inTurnSpendingStop(payload.agentToolConnection)`.
    - Calls `pi.registerMcpServer("agent_service", ...)` and (if `payload.reads`) `pi.registerMcpServer(READS_SERVER, ...)`.
    - Waits (bounded) until `pi.getMcpServers()` matches the exact expected server names AND each expected server has at least one non-hidden `mcp__<server>__*` tool in `pi.getAllTools()` and `pi.getActiveTools()`. Only then sets `isAttached = true` and emits `ok: true`. On timeout or failure, unregisters all servers, clears state (`isAttached = false`, `currentFacts = undefined`, `currentAgentToolConnection = undefined`, `currentSpending = undefined`), and emits `ok: false`.
  - `clear`:
    - Immediately sets `isAttached = false`, `currentFacts = undefined`, `currentAgentToolConnection = undefined`, `currentSpending = undefined`.
    - Calls `pi.unregisterMcpServer("agent_service")` and `pi.unregisterMcpServer(READS_SERVER)`.
    - Verifies `pi.getMcpServers().length === 0` and zero non-hidden `mcp__agent_service__*` / `mcp__life__*` tools remain in `pi.getAllTools()`.
  - `tool_call` guard:
    - In dynamic mode, if `!isAttached || currentFacts === undefined`, blocks ALL tool calls with a clear fail-closed refusal (zero idle authority even if a stray call occurred while detached).
    - Otherwise runs `sendRefusalOf(call, currentFacts)` (live refreshed facts on every rotated turn!).
  - `keepRecordOnCompaction` & `stopAtSpendingStop`:
    - Read `() => currentAgentToolConnection` / `() => currentSpending` dynamically; no-op when detached (`undefined`).

### 2. Grant lifecycle, cancellation, and Terminal takeover (`pi-main-tools.ts`, `pi-connection.ts`, `pi-runtime.ts`, `session-runtime.ts`)

- **Presence `keep` & `warmMain`:**
  - `attachInitial(a)`: only attaches when `a.hasTurnGrant !== undefined`; requires `a.hasTurnGrant() === true` before and after attach, else closes and throws. When `a.hasTurnGrant === undefined` (presence `keep`), leaves zero MCP servers attached and `canStayWarm() === true`.
  - `piRuntime` exposes lightweight `prewarm: async () => undefined` so `warmMain(ref)` renews clean idle Ask sessions with zero spawns.
- **Cancellation during initial attach, rotation, or cleanup:**
  - `pi-main-tools.ts` tracks `isCancelled`, `pendingOp` (attach/rotate), and `pendingCleanup` (post-turn clear).
  - `stop()` marks `isCancelled = true` immediately (disqualifying warm reuse), aborts any active turn (`turns.current`), awaits bounded `pendingOp` / `pendingCleanup`, and closes the Pi subprocess if cancelled during attach, rotation, or cleanup.
  - `rotateGrant(next)` checks `isClean`, `!isCancelled`, `!hasActiveTurn()`, prior grant revoked (`previous.hasTurnGrant?.() !== true`), and `next.hasTurnGrant?.() === true`, awaits `pendingCleanup`, runs `attach` with fresh `readSendFacts()`, and re-verifies `next.hasTurnGrant?.() === true` and `!isCancelled` after the await.
- **External Terminal takeover (`pi-runtime.ts` + `session-runtime.ts`):**
  - Fix [pi-runtime.ts:531](file:///Users/ericedouard/.t3/worktrees/life/t3-665af8b6-7019ae5afec0bc87/apps/server/src/agent-service/runtimes/pi/pi-runtime.ts#L531) process matcher from `--session(-id)?[= ][^ ]*${ref}` to `--session(-id)?[= ].*${ref}` so resumed session paths containing spaces (like `Application Support`) are detected.
  - In `session-runtime.ts`, when resuming (`ref !== null`), recheck `row.readSessionState(ref)` after cold `open()` inside `try/catch` — closing the newly opened connection both when `readSessionState` returns `"running"` AND when it throws (Astra R2 finding).

## Verification results

- **Static & repo gates:** `bun run check:lint` (48 below ceiling), `bunx tsc --noEmit`, `bun run check:fallow`, `real-time-in-tests.test.ts`, `imports.test.ts`, `what-leaves.test.ts` all passed.
- **Targeted unit & integration suite:** 56/56 passed across 9 test files including new `pi-warm-asks.test.ts` (real Pi subprocess + synthetic HTTP MCP server + takeover + cancellation + crypto).
- **Isolated real-Pi E2E benchmark (4 asks + 1 `keep` on `deepseek/deepseek-v4.1-flash-1214` via OpenRouter ZDR):**
  - Total Pi subprocess spawns: **5 → 1**
  - Follow-up `prepareMs`: **790–1,926 ms → 110–122 ms**
  - `turn2_tool` `firstWordsMs`: **3,431 ms → 1,420 ms** (`tokensCached` **1,024 → 2,048**)
  - `keep_presence`: **802 ms (2 static-key hits) → 0 ms (0 hits)**
  - `staticKeyHits`: **2 → 0**, `unauthHits`: **0**

### 3. Unhobble Pi (`pi-extension.ts`, `docs/helpers.md`, `scripts/gen/product-view/discovery/cost.json`)

- **Remove `contextOf` old-turn tool-result stripping** ([pi-extension.ts:190-220](file:///Users/ericedouard/.t3/worktrees/life/t3-665af8b6-7019ae5afec0bc87/apps/server/src/agent-service/runtimes/pi/pi-extension.ts#L190-L220)):
  - Preserves KV prompt cache prefix across follow-up turns and stops forcing redundant tool calls for data read in the previous turn.
  - Preserves `recentImagesOf` (step-wise image pruning), `resultTextOf` (spilling oversized results), `stopAtSpendingStop`, `keepRecordOnCompaction`, and intentional main-session tool restrictions (`isolationFlagsOf`).
  - Update [docs/helpers.md:134](file:///Users/ericedouard/.t3/worktrees/life/t3-665af8b6-7019ae5afec0bc87/docs/helpers.md#L134) and [cost.json:156](file:///Users/ericedouard/.t3/worktrees/life/t3-665af8b6-7019ae5afec0bc87/scripts/gen/product-view/discovery/cost.json#L156).

## Verification plan

1. **Deterministic unit, security, and race tests (`apps/server/src/agent-service/runtimes/pi/pi-warm-asks.test.ts` + `pi-extension.test.ts`):**
   - Real synthetic HTTP MCP server verifying actual rotating `Bearer trn_1` → `clear` → `Bearer trn_2` credentials on 1 Pi subprocess with zero stale/static-key hits.
   - `keep` with poisoned inherited env vars (`LIFE_AGENT_SERVICE_KEY`, `LIFE_AGENT_SERVICE_URL`, `LIFE_CONNECTOR_READS`) attaches zero MCP servers; `talk → keep → talk` and concurrent `keep` + `talk` stay on 1 subprocess; `warmMain` renews with zero spawns.
   - Delayed MCP disconnect, failed MCP reconnect (401/unreachable), and conflicting `mcp.json` in `agentDir` (removed by `writeSessionConfig`).
   - Fresh `readSendFacts()` on rotated turn (removed address refused), fresh `inTurnSpendingStop` on rotated turn, and compaction after rotation (`keepRecordOnCompaction` uses the rotated grant).
   - Revoked prior grant check; unauthorized slash command in user chat does not collide with `controlCmd`.
   - Cancellation during initial attach, `rotateGrant`, and `clearAfterTurn` awaits bounded teardown and closes Pi.
   - Terminal takeover (`readSessionState === "running"`) during cold open and during `rotateGrant` closes and throws `SessionLive`; process matcher matches `Application Support` paths with spaces.
   - Prior-turn tool results > 1,000 chars remain intact in `context` (unhobbled), while `recentImagesOf` and `withInForceOf` remain intact.
2. **Real-Pi isolated E2E benchmark (post-fix):**
   - Re-run the exact same 4-ask + 1-`keep` isolated OpenRouter Pi script and verify `totalSpawns === 1`, `staticKeyHits === 0`, reduced `prepareMs`/`firstWordsMs`/`keepMs`, and `tokensCached` across follow-up turns.
3. **Gates & CI:**
   - `bun run check:lint`, `bun run check:fallow`, `tsc --noEmit`, targeted `bun test`, and full GitHub PR checks before landing via `tools/merge-pr.sh --land`.
