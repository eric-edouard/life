# Ask me first agent access [IMPLEMENTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/ask-me-first
PRs: pending (PR 1: T3 patch + server settings + T3 approval bridge; PR 2: setup + Settings UI across Mac, Windows, iPhone, Android)

## Objective

Give new users an explicit setup choice between **Full Access** and **Ask me first** across all three AI providers (Claude, ChatGPT, OpenRouter), while keeping **Full Access** unchanged for existing users and anyone who picks it.

## Settled decisions (owner, 2 Jan 2027)

- **Keep Full Access untouched:** absent `agentAccess` continues to mean `"full"`. Existing installs keep `"full"` without migration.
- **Setup offers Full Access vs Ask me first:** nothing preselected, button names the choice, works identically for Claude, ChatGPT, and OpenRouter. **Isolated** stays available in Settings.
- **Card actions:** `Allow`, `For this task` (3 words; Life expires session-wide allowances at turn end), `Not now`.
- **Extras included:** `Continue task` after an approval card expires, computer fallback when no phone is paired, and a plain reason line on each card when provided.

## Approach

### PR 1: Embedded T3 host-MCP exemption + Server settings + T3 `approval-required` bridge

1. **Embedded T3 patch `0023-host-mcp-approval-exempt.patch` (`scripts/packaging/embedded-t3-patches/` + `embedded-t3-pin.json`):**
   - Exempt Life's host-authenticated `settings.hostArmedMcpServers` (`["agent_service", "life_connector"]`, established in patch 0015) from approval prompts inside T3 where `toolName` and `serverName` are authenticated:
     - **Claude (`ClaudeAdapter` `canUseTool`):** allow when `toolName` matches `mcp__<hostArmedServer>__*` (never `Bash` or any other built-in/external tool).
     - **Pi (`mcpInjection` `tool_call`):** skip `ctx.ui.confirm` when `toolName` is a tool registered by T3's MCP extension for a server in `hostArmedMcpServers` (never built-in `bash`/`edit`/`write` or external MCPs).
     - **Codex (`CodexAdapter`):** do not prompt on host-armed MCP servers; `commandExecution`, `fileChange`, and `permissions` approvals are never exempted.
   - **Enforce `"approval-required"` ceiling in embedded T3:** when host settings sync `hostMaxRuntimeMode: "approval-required"` (`agentAccess === "ask"`), **clamp** effective `runtimeMode` to `"approval-required"` at turn execution and `thread.launch` AND reject non-host `thread.runtime-mode.set` upgrades above `"approval-required"` — covering pre-existing `"full-access"` threads on native turns, new launches, and delegated children in one fail-closed place.
   - **Invariant (fail closed):** Life's approval bridge NEVER string-matches `prompt` to auto-accept. Every `approval_request` that reaches Life's bridge is an external/host action and always requires owner approval.

2. **Settings (`agentAccess: "full" | "ask" | "isolated"`):**
   - `apps/server/src/core/settings-schema.ts`: extend `AgentAccess` enum to `z.enum(["full", "ask", "isolated"])`. Absent remains `"full"`.
   - `apps/server/src/wire/settings/setting-rows.json`, `setting-definitions.ts`, `apps/server/src/host/setup/settings-view.ts`, `docs/glossary.md`: expose `"ask"` alongside `"full"` and `"isolated"`. Only `"isolated"` requires OpenRouter preflight.
   - `apps/server/src/host/settings/settings-gate.ts` (`changeSettingOf`):
     - Keep direct paired owner tap (`isPairedOwnerTap && from === "tap" && changes.length === 1`) for Settings changes (including `"isolated"`).
     - Also allow `agentAccess` with value `"full"` or `"ask"` (never `"isolated"`) when `from === "setup"` (Mac/Windows initial onboarding via `init.ts`), bundled with initial setup changes, before any phone is paired.
     - Continue refusing `from === "agent"`, cards, connected assistants, and all other doors.
   - `apps/server/src/host/setup/init.ts` (`initialChangesOf`), `apps/server/src/host/cli.ts` (`init` Commander `.option`), and `apps/server/src/host/windows/setup-server.ts` (`INIT_FLAGS`): accept optional `--agent-access <full|ask>` (omitted leaves `agentAccess` absent -> `"full"`).

3. **T3 wire & turn lifecycle (`apps/server/src/agent-service/runtimes/t3/`):**
   - `t3-wire.ts`:
     - Parse `runtime-request.updated` matching bundled T3 schema: `{ id, nodeId, providerTurnId, nativeRequestRef, kind, status, responseCapability, createdAt, resolvedAt, decision, feedback, answers }`.
     - Parse `turn-item.updated` (`type: "approval_request"`): `{ id, type: "approval_request", requestId, requestKind: "command" | "file-read" | "file-change" | "mcp-elicitation" | "permission", prompt, reason, appName, options, status, runId, providerTurnId }`.
     - Add `runtimeRequests: z.array(z.unknown()).default([])` to `T3Projection`.
   - `t3-client.ts`:
     - Add `setRuntimeMode(threadId, runtimeMode)` dispatching `thread.runtime-mode.set`.
     - Add `respondRuntimeRequest(threadId, requestId, decision)` dispatching `runtime-request.respond` with exact T3 enum `"accept" | "acceptForSession" | "decline" | "cancel"`.
   - `t3-turn-lifecycle.ts` & `t3-settings.ts`:
     - Sync `hostMaxRuntimeMode: agentAccess === "ask" ? "approval-required" : undefined` in T3 settings so embedded T3 enforces the floor on non-host `thread.runtime-mode.set`.
     - Pass `runtimeMode: agentAccess === "ask" ? "approval-required" : "full-access"` on `launch()`, and dispatch `thread.runtime-mode.set` before `message.dispatch` on existing threads so switching between `"full"` and `"ask"` applies immediately on the next turn.
   - `apps/server/src/agent-service/t3-turn-admission.ts`:
     - Keep `"isolated"` refusal unchanged. Under `"ask"`, native T3 turns run under the enforced `"approval-required"` ceiling (clamped in patch 0023 even for pre-existing `"full-access"` threads); T3 desktop's own UI handles prompts on native turns.

4. **Owner approval card bridge (`t3-approval-bridge.ts`) + delegated child threads (`t3-delegated-tasks.ts`):**
   - Attach the bridge in `t3-turn.ts` (`startT3TurnCore`) **only when `native === false`** (skip owner-card posting on `native === true` to avoid dual-UI races with T3 desktop, while still tracking `acceptForSession` decisions on native turns under `"ask"` for post-turn unload).
   - Attach the same bridge to every local delegated child thread followed by `t3-delegated-tasks.ts` (so `delegate_task` children cannot hang or bypass `"ask"`).
   - Correlate each pending `runtime-request.updated` (`kind: "approval"`, `status: "pending"`) with its `approval_request` turn item (`requestId === runtimeRequest.id`) to extract `requestKind`, `prompt`, `reason`, and `appName`.
   - Post an owner card via `submitOwnerRequest` with:
     - Exact action detail (`prompt`, `requestKind`, `appName`) and plain `reason` line when present.
     - Options: `Allow`, `For this task`, `Not now`.
     - Optional durable metadata `runtimeApproval?: { threadId, requestId, turnId, source: "ask_life" | "worker", assignmentId?, matterId? }` on `SubmittedRequestDetails` (kept `.optional()`, Category A under `data-migration-gate.test.ts`).
     - Deadline (15 min default constant) so unanswered cards expire cleanly.
   - **Answer observation & `answer-poll.ts` exclusion:**
     - Exclude `runtimeApproval` cards from `pollAnswers` (`apps/server/src/agent-service/owner-requests/answer-poll.ts`) so answering `Allow`/`Not now` mid-turn never queues a redundant `OWNER_REQUEST_ANSWERED` wake.
     - `t3-approval-bridge.ts` observes answers via short read-only checks against the owner-request store (woken on request-answer notifications / 500 ms bounded poll), never holding any DB or memory lock across the wait.
     - In `answerWithResult` (`apps/server/src/host/owner-requests/answer-result.ts`), refuse late `Allow`/`For this task`/`Not now` answers once a `runtimeApproval` card is past deadline (`lapsed`) or `withdrawn`.
   - **Answer dispatch & session-allowance expiry:**
     - `Allow` -> `respondRuntimeRequest(targetThreadId, requestId, "accept")`.
     - `For this task` -> `respondRuntimeRequest(targetThreadId, requestId, "acceptForSession")` AND record `usedSessionApproval.add(targetThreadId)`.
     - In `t3-turn.ts`, require `usedSessionApproval.size === 0` inside `isClean()` **before** the warm-keep branch, and explicitly `ctx.unload(r.client, tid)` for every `tid` in `usedSessionApproval` (both root and delegated child threads). `ctx.unload` adds to `dirtyThreads` on failure, preventing any subsequent turn from inheriting a warm session with stale `acceptForSession` grants.
     - `Not now` -> `respondRuntimeRequest(targetThreadId, requestId, "decline")`.
     - Expiry (deadline reached) or turn stop -> send `respondRuntimeRequest(targetThreadId, requestId, "cancel")` if T3 is reachable and withdraw the open card (if turn stopped) or let deadline lapse (if timed out).
     - Any bridge error fails closed (`decline`) and logs.
   - **Durable server-restart reconciliation (`reconcileAgentService` / `endTurnsCutByRestart`):**
     - On startup/recovery, query open `runtimeApproval` cards whose `turnId` ended on restart and withdraw them deterministically (never relying on in-memory bridge state).

5. **Computer fallback (no phone paired) & `Continue task` on expired/cut cards:**
   - **macOS (no phone paired):** Life's Mac app (`Life.app`) already connects as a paired client and renders `Ask` cards (`CardFullScreenView`) + macOS notifications. `submitOwnerRequest` delivers to the Mac app automatically when no phone is paired.
   - **Windows (no phone paired):** Add a pending-approvals section + `POST /approvals/:id/answer` endpoint on `apps/server/src/host/windows/setup-server.ts` (loopback `127.0.0.1` behind `localKey`, calling `answerWithResult`) and a Windows tray notification (`tray.ps1`) linking to it when `!hasPhoneLink()`.
   - **`Continue task` on expired or restart-cut `runtimeApproval` cards (`one-way.md` compliant):**
     - Add `POST /requests/:id/continue` on the connector (`host/http/`, documented in `.claude/rules/acts-and-sends.md`), which validates that card `:id` is a `runtimeApproval` card in `lapsed` or `withdrawn` state and not yet continued (recording an idempotent `continued` marker so double-tap never dispatches twice).
     - To respect `.claude/rules/one-way.md` (`host/http/` never imports `agent-service/`), `POST /requests/:id/continue` hops over loopback to `AGENT_TOOL_PORT` with `localKey()` (matching `askLifeMainSession` in `host/http/tools/agent-tools.ts`), where `agent-service` either dispatches a fresh Ask Life resume turn (`source: "ask_life"`) or wakes the open assignment (`source: "worker"`).
     - Rendered as a single **Continue task** button on expired/cut `runtimeApproval` cards in iPhone, Mac, Android, and Windows fallback UI.

### PR 2: Setup & Settings UI (Mac, Windows, iPhone, Android)

- **Mac setup** (`apps/mac/Sources/LifeApp/SetupSteps/AIStep.swift`, `AIMemoryControls.swift`): replace passive Full Access text with explicit **Full Access** vs **Ask me first** choice (nothing preselected, button names the pick, passes `--agent-access` to `life init`).
- **Windows setup** (`apps/server/src/host/windows/setup/setup-steps.js` + `setup-server.ts`): matching **Full Access** vs **Ask me first** choice passing `--agent-access` to `life init`.
- **iPhone & Mac Settings** (`apps/ios/Life/Settings/Areas/AgentAIPage.swift`, `AISheets.swift`): 3-way Agent Access picker (**Full Access**, **Ask me first**, **Isolated**) with the approved flow diagram and explicit apply button.
- **Android Settings** (`apps/android/app/src/main/kotlin/com/ericedouard/life/settings/`): matching 3-way Agent Access picker.
- **Cards (iPhone, Mac, Android):** render `runtimeApproval` card details (command/file/app + optional plain reason) and **Continue task** on lapsed/cut `runtimeApproval` cards.

## Verification plan

- **PR 1:**
  - `agent-access-setting.test.ts`: `"full"` and `"ask"` allowed on `from === "setup"` (bundled with init settings, no paired phone) and `from === "tap"`; `"isolated"` still refused on `from === "setup"`; agent/assistant writes still refused; absent still resolves to `"full"`.
  - `t3-approval-bridge.test.ts`: uses real bundled T3 wire shapes (`runtime-request.updated` + `approval_request` turn item, `acceptForSession`, `file-change`), tests `Allow`, `For this task` + `isClean() === false` + forced `ctx.unload` on root & delegated child threads + `dirtyThreads` fallback, `Not now`, late-answer refusal after lapse/withdrawal, `answer-poll.ts` exclusion (no redundant wake), `Continue task` loopback hop + idempotency, `native: true` skipping owner-card posting, restart reconciliation via `reconcileAgentService`, and bridge error failing closed.
  - Real embedded-T3 contract test: verifies patch 0023 exempts `mcp__agent_service__*` / `mcp__life_connector__*`, clamps effective `runtimeMode` to `"approval-required"` on pre-existing `"full-access"` threads (native turns and launches) and blocks non-host `thread.runtime-mode.set` upgrades under `hostMaxRuntimeMode: "approval-required"`, and STILL prompts on a spoofed `Bash` command starting with `mcp__agent_service__`.
  - Windows `setup-server.test.ts`: verifies `--agent-access` in `INIT_FLAGS` and loopback + `localKey` pending-approval list/answer routes when no phone is paired.
  - `data-migration-gate.test.ts` + `imports.test.ts` + hosted Linux static checks green on exact head + independent Strict PR review.
- **PR 2:**
  - Mac `AIAccountsRenderedUITests`, Windows setup tests, iOS `AIUsageTests`, Android `SettingsMapTest`, plus visual check of changed screens.
  - Hosted Linux static checks green + independent PR review.

## Milestones

- [x] Plan review · M1
- [ ] PR 1: T3 patch, server settings and T3 approval bridge · M2
- [ ] PR 2: Setup and Settings UI across Mac, Windows, iPhone, Android · M3
- [ ] Verification and merge · M4
