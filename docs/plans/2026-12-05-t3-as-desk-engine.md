# T3 Code as the desk's engine? (research, 5 Dec 2026)

The question: should Life's agent layer run on T3 Code's server, bundled headless inside Life.app for every user, with
Life staying the brain (matters, wakes, cards, sends, privacy) and each desk wake running as a T3 thread?

The owner's constraints (5 Dec 2026):

1. Users never see T3 anywhere (phone, Mac, mail, error messages). It is always Life.
2. One test: it must make Life **more reliable and simpler**. If not, no.
3. Separate T3's core (provider drivers, threads, steering, resume) from its extras (MCP tools, relay, UI, a ~2 s
   chunked stream). Can Life take the core alone?
4. "Borrow its ideas or code, don't run it" is a valid answer.

Sources: Life at `e37d8c182`; T3 at `pingdotgg/t3code@5a0ef1a8` (5 Dec 2026, shallow clone in a scratch dir).

## Answer first

**Don't run it. Borrow from it.** T3's core is not a library: it is the whole server. Running it would not make Life
simpler (Life swaps ~3.4k lines it owns for ~100k+ it doesn't), and not clearly more reliable (a 0.1.x beta shipping
several builds a day, under Life's send guard, which T3 has no slot for). Keep Life's three runtimes; copy specific
fixes from T3's adapters when Life hits the same bug. Size: 0 PRs to adopt; ~1 small PR to write this down.

## 1. What Life could delete

Life's runtimes (`apps/server/src/desk/runtimes/`): 5,714 non-test lines, 749 lines of fakes, 3,657 test lines.
Not all of it is engine. What a T3 thread would really replace:

| Piece | Files | Lines |
|---|---|---|
| Claude engine | `claude-sdk-runtime.ts` 524, `claude-turn-hooks.ts` 59, `claude-result-hook.ts` 155 | 738 |
| Codex engine | `codex-app-runtime.ts` 571, `codex-server.ts` 235, `codex-turn-watch.ts` 269 | 1,075 |
| pi engine | `pi-runtime.ts` 556, `pi-connection.ts` 443, `pi-session-repair.ts` 100, `pi-terminal.ts` 86 | 1,185 |
| Shared session loop | `session-runtime.ts` | 579 |
| **Total engine** | | **~3,580 non-test** (+ ~2,000 of their tests, most fakes) |

What only shrinks, not goes: `steer-running-turns.ts` (262; who gets steered stays Life's rule, only the delivery
moves), `runtime-fallback.ts` (202; T3 has no automatic cross-provider fallback that I found, only a context handoff
when the user switches), `host-sessions.ts` (396; "never resume a session a live process holds" is Life's rule).

What Life would have to **add**: a client for T3's WebSocket RPC (its contracts are Effect `Schema`, 36k lines in
`packages/contracts/src`), a launchd job and health check for the bundled server, mapping of T3's errors into Life's
words (constraint 1), per-agent T3 provider instances (custom homes) to carry the guard and the door, and a fake T3
for tests. Net saving after that: maybe 2k lines, against a dependency of ~118k non-test lines of provider code
(`apps/server/src/provider` + `packages/provider-*`), with `ClaudeAdapterV2.ts` alone at 16,641 lines and
`CodexAdapterV2.ts` at 10,283.

## 2. What Life keeps no matter what

- **Send guard** (`send-guard.ts` 327, `send-guard-hook.ts` 114, `runtimes/claude-hooks.ts` 102): Life's rules, run
  before every tool call. Stays.
- **The door** (`door-mcp.ts` 720, `door-keys.ts` 38, `desk-door.ts` 210): each agent's own MCP server and key. Stays.
- **pi extension** (`pi-extension.ts` 519): it is where the guard and the door live on pi. Stays even under T3's pi
  driver.
- **Session-open rule, takeBackIfLeft, Continue on your Mac**: Life's own rules about his sessions. Stay.
- **Spending stops** (`spending-stop.ts` 190, `runtimes/spending-in-turn.ts` 72, `plan-spending.ts` 74,
  `main-turn-limit.ts` 47): Life's money rule. Stays; T3 only offers token counts and `interrupt`.
- **Second-Life isolation** (`isOwnLife`): Life's rule. Stays, and gets harder (see 7).
- Everything in `agent-turns/`, the wake rules, the hand-out, cards. Untouched either way.

So about 2,400 lines of the most security-critical desk code stay Life's in any design.

## 3. How stable T3's server API is

- Version `0.1.13` (`apps/server/package.json`, `packages/contracts/package.json`, same number). Beta by its own name.
- Release cadence: stable `v0.1.9` 11 Nov, `v0.1.10` 17 Nov, `v0.1.11` 20 Nov, `v0.1.12` 25 Nov, `v0.1.13` 26 Nov;
  between them 3 to 4 nightlies **a day** (`v0.1.14-nightly.20261205.5748` today). The last 50 commits on `main`
  span about 13 hours.
- Orchestration is on its second version (`apps/server/src/orchestration-v2/`); the adapters are `*AdapterV2`.
- The contracts package is internal (`workspace:*`), versioned with the app, with no semver promise. The only
  **documented** outside surface is MCP over OAuth (`docs/user/outside-agents.md`), meant for agents, not for a host
  embedding T3. There is no documented headless embedding API.
- Life would pin one build and own every upgrade: a weekly re-check of a 36k-line contract against Life's client.

## 4. Licensing, bundling, forking

- MIT (`LICENSE`, "Copyright (c) 2026 T3 Tools Inc."): bundling and a pinned fork are allowed; ship the notice in
  Resources like `voice-NOTICE`.
- `TRADEMARK.md`: a distributed fork must drop T3's name and marks and say it is unofficial. That suits constraint 1
  (users never see T3), but means renaming everything user-facing in the server too: its error strings, state dir,
  launchd label (`com.t3tools.t3code.service`), log names.
- A fork is feasible legally; practically it means rebasing on a repo that moves several times a day.

## 5. Privacy against SECURITY.md "What leaves the Mac"

What the server does on its own, found in `apps/server/src/`:

- **Product analytics, on by default**: PostHog-style batches to `https://ingest.t3.codes/batch/` with a built-in
  key (`telemetry/AnalyticsService.ts` lines 71-77, 275). Off by `T3CODE_TELEMETRY_ENABLED=false`, `DO_NOT_TRACK`, or
  a managed policy (`policy/ManagedPolicy.ts`; "can switch analytics off, never on"). Payloads are metadata only by
  their rule (`docs/internals/08_product-analytics.md`: no prompts, paths, ids), with an install id.
- **Relay / T3 Connect** (`cloud/`, `relay/AgentAwarenessRelay.ts`): only after the user links a T3 account. Off
  unless linked. `AgentAwarenessRelay` publishes thread activity when on.
- **Update checks**: `cloud/npmRelease.ts` reads `https://registry.npmjs.org/t3/…`; `cloud/selfUpdate.ts`.
- **Other fetches**: model catalogs (openrouter.ai, opencode.ai), git auto-pull of projects
  (`serverRuntimeStartup.ts` `autoPullProjects`), opt-in feedback (`feedback/`), OTLP export if configured.

Each would need a privacy line in `SECURITY.md` and in `scripts/what-leaves.test.ts`, or be switched off by env and
policy file and then proven off at every pinned upgrade. Doable, but it is new surface for the audit test ("will any
of my data leak?"), not less.

## 6. Packaging into Life.app

- Life's helper is one Bun binary (`scripts/app.ts` line 127: "The helper is Bun"); helpers sit in
  `Contents/Helpers` (voice server, restic, uv, codex, git, gog, bridges).
- T3's server needs **Node** (`engines.node` `^22.16 || ^23.11 || >=24.10`; root pins `26.13.1`), not Bun. Its SEA
  build "still resolves native packages from a node_modules tree beside it" (`apps/server/scripts/cli.ts` line 185).
- Native deps: `node-pty`, `ffi-rs`, `transcribe-cpp`, `@ff-labs/fff-node`, `Stagehand browser driver`, plus
  `@anthropic-ai/claude-agent-sdk`, `@cursor/sdk`, `@muse-code/sdk`.
- Size: the installed T3 app's `Resources` hold a 255 MB `app.asar` (web UI included), 22 MB unpacked natives,
  10 MB `node_modules`, 11 MB compile cache. Headless and stripped, expect well over 100 MB more for Life.app
  (a Node runtime plus the server), each native signed under the hardened runtime.

## 7. Can T3's drivers enforce what the desk relies on?

| Need | Life today | T3 | Verdict |
|---|---|---|---|
| Fail-closed guard before every tool call, in no-ask mode | Claude: in-process `hooks.PreToolUse` callback (a throw refuses); Codex: `-c hooks=…` trusted by hash; pi: extension | Claude adapter installs only `SubagentStart` and `Stop` hooks (`ClaudeAdapterV2.ts` ~2803) and a `canUseTool` that `bypassPermissions` skips. No API to add a hook. | **Gap.** Only route: a Life-owned Claude home whose `settings.json` holds a *command* hook (T3 reads `settingSources` `project, local` for a custom home, line 4169). A command hook that fails to start lets the call through: fail-open, weaker than today. |
| Door MCP with no key in args or env | Claude: `mcpServersDelivery: "initialize"` over stdin; Codex: `mcp_servers` over the app-server's stdin | Claude: `setMcpServers` after query start (in-process, fine). Codex: per-thread `config` over JSON-RPC (lines 1790-1860), fine. But servers come from T3's settings per instance or project, not per wake. | Workable, with one T3 provider instance or project per agent, and his door key stored in T3's settings store. |
| Steer a running turn | All three (`steer-running-turns.ts`) | Yes: Claude steer segments, Codex `turn/steer` (`steerTurn`, line 9124). A steer left pending is "sent next" by the orchestrator (line 2728): that is a queue, which his ruling of 4 Dec forbids. The POC logs the same case as `queued`. | Mostly. |
| Resume sessions | Yes | Yes, with careful handling of lost stores and terminal `claude --resume` (lines 1543-1817). | Yes; worth reading. |
| Per-turn spending stop | `spending-in-turn.ts` | Token usage events + `interrupt` | Life keeps the rule; works over either. |
| Second-Life isolation (no settings, tools or env of his) | Per runtime, per start | One server serves all threads; instance env merged (`ClaudeHome.ts`, `mergeProviderInstanceEnvironment`). | Needs a second T3 server or careful per-instance homes. Harder than today. |
| His login env and settings for his own agents | `readLoginEnv`, user settings | Default reads `~/.claude` (`user` source) only without a custom home; the custom home the guard needs drops them. | Conflict between the guard and "one of his sessions in full". |

## Core versus extras (constraint 3)

- **Can Life take the core alone? No.** The Claude and Codex adapters live in `apps/server`, not in a package, and
  import server internals: `ClaudeAdapterV2.ts` has 93 imports, 25 into the server (`serverSettings.ts`, `config.ts`,
  `preview/PortScanner.ts`, `resourceTelemetry/NativeTelemetryClient.ts`, `mcpApps/`, `attachmentStore.ts`, process
  spawners); `CodexAdapterV2.ts` 78 and 19. They run inside Effect layers that also bring persistence, settings,
  managed policy and telemetry. Only some smaller providers (`packages/provider-pi`, `provider-opencode`, ACP) are
  packages, and they lean on `provider-core`. Using the core means running the server.
- **The ~2 s chunking.** Two layers stack:
  1. **T3**: `apps/server/src/orchestration-v2/assistantStreaming.ts`. Default `responseStreamingMode` is
     `"paragraph"` (`packages/contracts/src/settings.ts` 1189, 1454): text is released only at Markdown boundaries,
     at most every 400 ms, and a held part only after 800 ms idle (`ASSISTANT_IDLE_FLUSH_MS`). The only other mode
     is `"turn"` (nothing until the end). No token-level mode. A paragraph-long sentence therefore arrives in ~1-2 s
     lumps.
  2. **The trial** (`tools/t3-life-poc/asks.ts`, run by LaunchAgent `com.t3-life-poc.watcher`): his asks polled every
     1 s (`ASKS_MS`), T3's store read every 300 ms (`READ_MS`) because the CLI streams nothing, the watcher's events
     every 5 s (`poc.ts` `TICK_MS`). So up to ~1 s before an ask starts, then paragraph lumps plus 300 ms.
  - Life's own runtimes stream deltas as they come, with no poll. Running T3 underneath would add latency to Ask
    Life unless Life forks `assistantStreaming.ts` to a token mode. That is the opposite of simpler.

## Does it pass the owner's test?

- **Simpler?** No. Life deletes ~3.6k engine lines and gains a Node process, a pinned 0.1.x server, an RPC client,
  per-agent T3 instances, error mapping, a telemetry/update shutdown list and a fork rename. The guard, door,
  spending and isolation code all stay.
- **More reliable?** Not clearly. T3 has solved real edge cases (resume after a lost store, steer timing, MCP
  readiness on resume) that are worth reading. But it adds a second long-running server that can crash, a beta API
  moving several times a day, and a weaker (fail-open) guard path on Claude.
- **Users never see T3?** Possible only with a fork that renames its strings and state, which is the expensive kind
  of fork to keep.

## Recommendation

**Don't build on T3. Borrow its ideas and code, don't run it.**

- Size: 0 PRs for adoption. Optional: 1 small PR that turns three T3 lessons into Life regression cases when Life
  meets them: Claude resume when the session store is gone (`ClaudeAdapterV2.ts` ~424, ~916), a steer arriving as
  the turn ends (`CodexAdapterV2.ts` ~2728), MCP servers not ready on a resumed session's first request (~2465).
  Copying MIT code is fine with its notice.
- Keep the T3 seat (`desk.t3Seat`, `code_in_t3`) as it is: the owner's own T3, opt-in, never a client's.
- Keep the trial (`tools/t3-life-poc`) for what it is meant to teach (where he steps in), not as a runtime plan.

Top risks if Life went the other way anyway:

1. **The send guard gets weaker**: no fail-closed pre-tool hook on Claude through T3; a command hook fails open.
2. **Churn**: a 0.1.x server with 3-4 builds a day and an internal, unversioned contract; every upgrade is Life's
   problem, and a fork must also strip T3's name to meet "users never see T3".
3. **Privacy surface**: analytics on by default, update checks, relay code, catalog fetches; each needs a proof it
   stays off, at every upgrade, to keep the audit test "safe".
4. **Latency**: paragraph-only streaming makes Ask Life slower and lumpier than today.
5. **Size**: a Node runtime and native modules (>100 MB) next to Life's Bun helper.

What would change this answer: T3 publishing its provider layer as a versioned package with a pre-tool hook slot and
token streaming, usable without the server. Worth a look again at T3 1.0.
