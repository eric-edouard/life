# Unhobble linked T3 environments [REVIEWING]

Created: 2026-12-27
Updated: 2026-12-27
Branch: t3/mac-connection-failure
Work-Outcome: Full-power Life agents can discover and use owner-linked T3 peer environments on unscoped turns while Life's own embedded T3 internal threads, settings, pairing cards, matter scopes and read-only turns remain strictly protected.

## Objective

Allow full-power Life agents running in Life's embedded T3 server to use peer environments that the owner has explicitly linked in T3 (e.g., another Mac or personal T3 instance), instead of blocking them in `tool-guard.ts`. Keep all existing protections for Life's own embedded T3, read-only turns, main-session turn helpers, and matter scopes intact.

## Root cause & affected callers

1. `apps/server/src/agent-service/runtimes/tool-guard.ts`:
   - `T3_TASK_TOOL` only allows `delegate_task`, `task_status`, `task_cancel`, and `orchestrator_capabilities`, so read-only discovery (`t3_environment_links`, `t3_environment_read`) and verified peer-forwarded thread/project/worktree tools are refused with `send-guard-t3-refusal.v2` ("don't touch Life's internal threads").
   - `isElsewhere()` and `t3RefusalOf()` explicitly refuse `environmentId` on `delegate_task` and `orchestrator_capabilities` ("runs on this Mac only"), a Dec 19 assumption from when Life ran on a single Mac.
2. **Self-targeting bypass risk in T3:** Embedded T3's `remoteTarget(caller, environmentId)` returns `undefined` (local embedded T3) when `environmentId === selfEnvironmentId`. Allowing peer-forwarded tools without comparing against Life's own embedded T3 `environmentId` would let an agent touch Life's own internal threads by passing its own `environmentId`.
3. **Only verified peer-forwarding tools may pass:** Embedded T3 forwards only tools whose schema binds `environmentId` to `OrchestratorMcpEnvironmentTarget` (`takesLinkedEnvironment`). Local-only tools (including `create_threads`, `preview_*`, `device_*`, `html_*`, `schedule_task`, `t3_mcp_server_update`, `t3_environment_link`, `t3_environment_unlink`, `t3_thread_handoff`, `t3_background_wait`, `t3_widget_*`, `t3_theme_*`, `request_secret`, and any unknown tool) must remain refused regardless of arguments.
4. **Matter scopes (`agentService.scopes`):** `delegationRefusalOf` checks `target.providerInstanceId` against `recipients`. On a remote peer, an identically named `providerInstanceId` can point to different credentials, and peer `t3_thread_launch` / `t3_thread_send` would bypass `delegationRefusalOf`. When a turn is scoped (`recipients !== undefined`), refuse cross-environment `delegate_task` and peer-forwarded work tools (`T3_PEER_WORK_TOOL`) so scoped authority cannot escape to an unverified remote instance.
5. **Launch-base self-ID wiring (`t3-server.ts` + `send-guard-hook.ts`):** `t3-server.ts` (`t3LaunchOf`) accepts a custom `base` and selects `win32` vs `posix` paths. Exporting `LIFE_T3_ENVIRONMENT_ID_FILE` directly from `t3LaunchOf` as `path.join(base, "userdata", "environment-id")` follows the actual launch base on both macOS and Windows (and in tests), and lazy-reading it in `send-guard-hook.ts` handles first-boot creation (failing closed if absent or empty).
6. **Remote delegated task lifecycle (`t3-delegated-tasks.ts` + `t3-wire.ts`):** For a remote `delegate_task`, embedded T3 emits `subagent.updated` with `childThreadId: null` and `remoteChild` set, and `t3-delegated-tasks.ts` currently skips `childThreadId === null`. Without tracking remote `app_owned` tasks by `task.id`, `tasks.isOwed()` returns `false` and `t3-turn.ts` ends the worker turn before the remote result is delivered.
7. **Docs & rules:** `SECURITY.md` and `.claude/rules/agent-service.md` (with dated owner ruling of 27 Dec 2026).

## Review resolutions (from independent plan-review round 1)

1. **Peer routing allowlist:** Replaced open-ended "any tool with `environmentId`" with an explicit allowlist of verified forwarding tools (`T3_PEER_WORK_TOOL`, checked against pinned embedded T3 schemas). All local-only, config, scheduling, preview, device, pairing, handoff and unknown `T3_OWN_TOOL` calls stay refused even if `environmentId` is supplied, including from helpers (`isHelper`).
2. **Matter scopes:** Extended `delegationRefusalOf` (invoked in `send-guard-hook.ts` for all `T3_OWN_TOOL` calls when `recipients !== undefined`) so any scoped turn (`recipients !== undefined`, including `UNLINKED`) refuses EVERY peer-targeted call — cross-environment `delegate_task`, all `T3_PEER_WORK_TOOL` calls, AND peer-targeted `t3_environment_read` / `orchestrator_capabilities` (because T3's `PeerForwarding.forward` attaches the caller's thread title — which carries Life's matter title — in the sender header). On scoped and `UNLINKED` turns, `task_status` and `task_cancel` are also refused unless `taskId` is verified as a local delegated task of the current root turn (via the existing `ROOT_SESSIONS` map under `task:<taskId> -> rootSession`, written only when `t3-delegated-tasks.ts` observes a local `childThreadId !== null` and cleared on `unlink()`), preventing a reused thread from contacting an earlier unscoped turn's remote task. Local discovery (`t3_environment_links`, and `t3_environment_read` / `orchestrator_capabilities` without a remote `environmentId`) makes no outbound peer call and remains allowed.
3. **Launch-base self-ID path:** Derived `LIFE_T3_ENVIRONMENT_ID_FILE` in `t3LaunchOf` using `path.join(base, "userdata", "environment-id")` (`win32` on Windows, `posix` on macOS/Linux) instead of hardcoding `EMBEDDED_T3_BASE`.
4. **Remote task accounting & cancellation boundary:** Verified embedded T3's `RemoteDelegation` behavior: T3 does not stream remote child token usage or tool calls to the parent's local `delegatedUsd` counter; temporary disconnections do NOT immediately settle a remote task (T3 retries with backoff until recovery or terminal failure); and `thread.stop({ stopDelegatedTasks: true })` delegates cancellation to T3's `RemoteDelegation` retry loop (cannot guarantee immediate remote termination while the peer is disconnected). We track remote `app_owned` rows in `delegatedTasksOf` for `isOwed()`, clean up on transition from `null` to a local `childThreadId`, never call `follow`/`linked` on remote keys, and explicitly document all of these guarantees and limits in `SECURITY.md` and `.claude/rules/agent-service.md`.

## Proposed approach

### 1. Explicit allowlist of `T3_OWN_TOOL` input classes (`tool-guard.ts`)

Upstream guards stay unchanged:
- `readsRefusalOf` refuses every `mcp__t3-code*` tool on `life-reads-*` turns.
- `mainHelperRefusalOf` refuses `delegate_task` (and other `TURN_HELPERS`) on `life-main-*` turns.

Scope guard (`delegationRefusalOf`, invoked in `send-guard-hook.ts` for all `T3_OWN_TOOL` calls):
- When `recipients === undefined` (unscoped turn — main session or unscoped worker): no scope refusal.
- When `recipients === UNLINKED`: refuse `delegate_task`, `task_status`, `task_cancel`, `T3_PEER_WORK_TOOL`, and peer-targeted `t3_environment_read` / `orchestrator_capabilities` (same fail-closed message).
- When `recipients` is a list (scoped matter):
  - `delegate_task`: refuse if `target` names another environment (`environmentId` non-empty and `!== facts.t3EnvironmentId`, or `target` unreadable/malformed, or `environmentId` set while `facts.t3EnvironmentId` is unknown), OR if `target.providerInstanceId` is not in `recipients`.
  - `task_status` / `task_cancel`: refuse unless `input.taskId` is a non-empty string verified as a local delegated task of this turn's root session (`isLocalTaskOf(taskId, rootSession)` via the existing `ROOT_SESSIONS` file, where `t3-delegated-tasks.ts` records `task:<taskId> -> rootSession` only for local tasks with `childThreadId !== null` and removes it on `unlink()`). A remote task from an earlier unscoped turn on a reused thread is never recorded there and is refused.
  - `T3_PEER_WORK_TOOL`: refuse (cannot verify remote peer's provider credentials against matter scope, and `PeerForwarding` forwards the caller's thread/matter title).
  - `t3_environment_read` / `orchestrator_capabilities`: refuse when `environmentId` is set (and `!== facts.t3EnvironmentId`, or `facts.t3EnvironmentId` is unknown) because `PeerForwarding.forward` attaches the caller's thread title (matter title) in the sender header; allow local calls (no `environmentId`, or `environmentId === facts.t3EnvironmentId`).
  - `t3_environment_links`: allowed (reads local `peer_environment_links` store only; sends no peer request or thread title).

Inside `t3RefusalOf(call, facts)` for `T3_OWN_TOOL` (applies equally to root agents and helpers `isHelper`):
- **Explicit refusal (unchanged):**
  - `t3_background_wait`: unchanged refusal (background commands die with the turn).
- **Read-only discovery (always allowed on full-power turns):**
  - `T3_DISCOVERY_TOOL`: `t3_environment_links`, `t3_environment_read`, `orchestrator_capabilities` (with or without `environmentId`).
- **Task tools:**
  - `T3_TASK_TOOL`: `delegate_task`, `task_status`, `task_cancel`.
  - On `delegate_task`: allow local or peer `target.environmentId` (object or valid JSON string); refuse unreadable/non-object `target` (e.g. malformed JSON string `"{not json"`).
- **Verified peer-forwarded work tools (`T3_PEER_WORK_TOOL`):**
  - Exact allowlist of verified T3 `PeerForwarding` tools:
    `t3_project_list`, `t3_thread_list`, `t3_thread_read`, `t3_thread_search`, `t3_thread_launch`, `t3_thread_send`, `t3_thread_wait`, `t3_thread_interrupt`, `t3_thread_update`, `t3_worktree_list`, `t3_worktree_status`.
  - Allowed **only** when:
    - `facts.t3EnvironmentId` is a non-empty trimmed string (fail closed if missing/empty), AND
    - `input.environmentId` is a non-empty trimmed string strictly different from `facts.t3EnvironmentId`.
  - Otherwise refused with `send-guard-t3-refusal.v2`.
- **Every other `T3_OWN_TOOL` (default deny):**
  - `create_threads`, `schedule_task`, `list_scheduled_tasks`, `delete_scheduled_task`, `run_scheduled_task_now`, `t3_mcp_server_update`, `t3_mcp_servers_read`, `t3_environment_preferences_update`, `t3_environment_link`, `t3_environment_unlink`, `t3_thread_handoff`, `preview_*`, `device_*`, `html_*`, `t3_widget_*`, `t3_theme_*`, `request_secret`, and any unknown/future `mcp__t3-code*` tool: **always refused** with `send-guard-t3-refusal.v2`, even when `environmentId` is passed.

### 2. Launch-base self-ID file (`t3-server.ts` + `send-guard-hook.ts`)

- Export `T3_ENVIRONMENT_ID_FILE_ENV = "LIFE_T3_ENVIRONMENT_ID_FILE"` from `tool-guard.ts`.
- Add optional `t3EnvironmentId?: string` to `SendFacts`.
- In `t3LaunchOf` (`apps/server/src/agent-service/runtimes/t3/t3-server.ts`), set:
  `[T3_ENVIRONMENT_ID_FILE_ENV]: path.join(base, "userdata", "environment-id")`
  (using `t3LaunchOf`'s platform `path` — `win32` on Windows, `posix` on macOS/Linux — and the actual resolved `base`, overriding any stale value).
- In `send-guard-hook.ts`, if `facts.t3EnvironmentId` is unset and `process.env[T3_ENVIRONMENT_ID_FILE_ENV]` is non-empty, read and trim the file (swallowing ENOENT/read errors as `undefined`, which fails closed).

### 3. Remote `app_owned` delegated task tracking (`t3-wire.ts` + `t3-delegated-tasks.ts`)

- In `t3-wire.ts`, extend `T3Subagent` with optional `remoteChild` (read-only metadata, passthrough/nullish).
- In `t3-delegated-tasks.ts`:
  - Keep local child tracking keyed by `childThreadId` (following streams, linking root sessions, pricing runs). When a local child has a non-empty `task.id`, also link `task:<task.id>` to the root session via `o.linked` (and unlink it in `unlink()`).
  - Track `app_owned` rows with `childThreadId === null` and a non-empty `id` in a separate `pendingOrRemote` map keyed by `task.id` (no `client.follow`, no `o.linked`).
  - When a row updates with `childThreadId === null`, update its row in `pendingOrRemote` and call `o.changed()`.
  - If a previously null-child `task.id` later arrives with a non-null `childThreadId`, delete its `pendingOrRemote` entry before registering the local child entry (which then links `childThreadId` and `task:<task.id>`) so no stale duplicate can pin `isOwed()`.
  - `isOwed()` checks both local `tasks` and `pendingOrRemote` via `isOwing(row)`.
  - `unlink()` only unlinks local `tasks` entries (and their `task:<task.id>` keys).

### 4. Security & rules documentation

- Update `SECURITY.md` ("Agents") and `.claude/rules/agent-service.md` with the owner's ruling of 27 Dec 2026:
  - Full-power unscoped turns may discover owner-linked peer environments (`t3_environment_links`, `t3_environment_read`, `orchestrator_capabilities`), use verified peer-forwarded thread/project/worktree tools against a non-self peer `environmentId`, and delegate tasks to a linked peer (`delegate_task` with `target.environmentId`).
  - Explicitly state the boundary: remote peer calls run under the owner's peer-link grant outside Life's local send guard, local turn spending counter, and local armed MCP gateway; Stop forwards via `thread.stop({ stopDelegatedTasks: true })` (settled by T3's `RemoteDelegation`, which retries on temporary disconnects and cannot guarantee immediate remote termination while the peer is disconnected); scoped matters refuse all outbound peer calls (including peer-targeted discovery, which forwards the caller's thread/matter title); Life's own embedded T3 internal threads, self-`environmentId`, local-only/config/preview/device/pairing/handoff tools, and `reads` turns stay strictly refused.

## Verification checks

1. `apps/server/src/agent-service/runtimes/tool-guard.test.ts`:
   - Full input-class matrix: discovery tools allowed on unscoped turns; `delegate_task` local & peer `environmentId` (object + JSON string) allowed on unscoped turns; malformed JSON `target` refused; every `T3_PEER_WORK_TOOL` allowed ONLY with valid non-self `environmentId` when `t3EnvironmentId` is set, and refused when `environmentId` is missing, empty, equals `t3EnvironmentId`, or when `t3EnvironmentId` is missing; local-only/config/preview/device/pairing/handoff/unknown tools (`create_threads`, `schedule_task`, `t3_mcp_server_update`, `t3_environment_preferences_update`, `t3_environment_link`, `t3_environment_unlink`, `t3_thread_handoff`, `t3_background_wait`, `preview_open`, `device_list`, `t3_worktree_handoff`, unknown tool) refused even WITH a peer `environmentId` and from helpers (`isHelper: true`); scoped `delegationRefusalOf` refuses remote `delegate_task` (even when peer `providerInstanceId` has the same name as an allowed local instance!), refuses `T3_PEER_WORK_TOOL`, refuses peer-targeted `t3_environment_read` / `orchestrator_capabilities`, and refuses `task_status` / `task_cancel` on scoped & `UNLINKED` turns unless `isLocalTask` verifies the `taskId` (covering a previously created remote task on a reused thread), while keeping local discovery (`t3_environment_links`, local `t3_environment_read`, local `orchestrator_capabilities`) and verified local `task_status` / `task_cancel` allowed; `readsRefusalOf` and `mainHelperRefusalOf` unchanged.
2. `apps/server/src/agent-service/runtimes/send-guard-hook.test.ts`:
   - Hook reads `LIFE_T3_ENVIRONMENT_ID_FILE` from disk, allows peer `t3_thread_list`, refuses self `environmentId`, fails closed when file is missing/empty, enforces scope refusal on peer `t3_thread_launch`, remote `delegate_task`, peer-targeted `t3_environment_read` / `orchestrator_capabilities`, and unverified/earlier-remote `task_status` / `task_cancel` on a reused scoped thread, while allowing `task_status` / `task_cancel` for a local task registered in `ROOT_SESSIONS` for that root turn.
3. `apps/server/src/agent-service/runtimes/t3/t3-server.test.ts`:
   - `t3LaunchOf` derives `LIFE_T3_ENVIRONMENT_ID_FILE` from custom `base` on both POSIX and Windows (`win32`).
4. `apps/server/src/agent-service/runtimes/t3/t3-runtime-spending.test.ts` (or dedicated test in `runtimes/t3/`):
   - Remote `app_owned` task (`childThreadId: null`, `remoteChild` set) keeps `isOwed() === true` while running, through temporary disconnection (while still unsettled), and while pending delivery without calling `client.follow` or `linked`; flips to `false` only after recovery + settled + delivered or terminal failure/cancellation; and cleanly migrates without duplicate `isOwed()` if a `childThreadId: null` row later acquires a local `childThreadId`.
5. Local `bun test` on touched suites + PR `Static checks (Linux)`.

## Milestones

- [x] Plan approved by independent review · M01
- [x] Unhobble tool guard, launch-base env-id wiring, and remote task tracking · M02
- [x] Update docs, tests, and pass local checks · M03
- [ ] Independent strict PR review and merge · M04
