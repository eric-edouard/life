# Plugins

Owner-installed local plugins loaded at startup and refreshed every three seconds from `$LIFE_STATE_DIR/plugins/<id>/`.

On Windows, Life cannot stop descendants through a plugin process that has already exited on its own. A plugin that ignores its closed input can also outlive a Life that is killed, or that quits in the instant a search worker starts it.

## Layout

Each plugin lives in its own immediate subdirectory named after its `PluginId`:

- `plugin.json` — manifest validated by `PluginManifest` (`contract.ts`): `{ id, name }` and a required command:
  - `command` — out-of-process stdio JSON-RPC 2.0 command argv (e.g. `["bun", "server.mjs"]`), with optional `permissions` (`dataDir`, informational `network` metadata such as `["api.example.com"]` — not OS-enforced, `secrets`) and `timeoutMs` (500–60,000 ms, default 10,000 ms).

## Files

| File | What it does |
| --- | --- |
| `contract.ts` | `PluginManifest` schema, `PluginDomainEvent`, `PluginHostReader`, `PluginSource`, `PluginAction`, `PluginActionProposalSchema` (with 16 KiB `payload` cap), and `LifePlugin` interface. |
| `host-rpc.ts` | Host reader registry (`registerPluginHostReader`) and reverse-RPC dispatcher (`dispatchPluginHostCall`) enforcing `permissions.memoryRead` scopes and 64 KiB cap for `host.memoryRead`, plus `annotations` capability gating and host-stamped `pluginId` for `host.setAnnotation` / `host.deleteAnnotation`. |
| `plugin-actions.ts` | Mints/consumes single-use in-memory `pp_` proposal tokens (30 min TTL, max 100) and manages strictly-once on-disk `pending-actions.json` settlement and plugin-removal purges. |
| `plugin-annotations.ts` | Read-time annotation overlay store (`$LIFE_STATE_DIR/plugin-data/<id>/annotations.json`, max 1000 per plugin, corrupt-file resilient) and batched `annotationsForEntities()` lookup across enabled plugins. |
| `plugin-state.ts` | Persists `<pluginsDir>/state.json` (`installs` ids, `disabled` list and `pendingApproval` map), inspects installed plugins without executing them, settles phone approval answers, and handles local install/enable/disable/remove. |
| `plugin-settings.ts` | Persists declarative per-plugin settings (`$LIFE_STATE_DIR/plugin-data/<id>/settings.json`) and adapts them to Settings wire rows and writes. |
| `plugin-process.ts` | Out-of-process bidirectional stdio JSON-RPC 2.0 host with scrubbed `env`, `command[0]` confinement, serialized stdin writes, bounded reverse-RPC (`host.memoryRead`, max 4 concurrent), per-call timeouts, crash backoff, sync-safe `source` cache, `tools.call`, `actions.propose`, `actions.execute`, and `events.notify`. |
| `plugin-authority.ts` | Checks the installation id, switch and approval before calls, launches, writes, replies, host requests and cached reads. Replacement invalidates prior approvals and actions. |
| `loader.ts` | Scans `$LIFE_STATE_DIR/plugins`, skips disabled and pending-approval plugins, enforces path containment and declared capabilities, passes resolved settings, reconciles command processes, registers capabilities and event listeners, fans out `notifyPluginEvent()`, executes approved plugin actions, and exports `closePlugins()`. |

## CLI

Owner-only lifecycle commands (`plugin` write verbs are in `OWNER_WRITES`, refused under registered agents):

- `bun life plugin list` / `bun life plugin status` — lists installed plugins (id, enabled/disabled/pending-approval, declared permissions).
- `bun life plugin install <path> [--force] [--yes]` — validates and copies a local plugin directory into `$LIFE_STATE_DIR/plugins/<id>`. Without `--yes`, leaves the plugin disabled in `pendingApproval` and sends a phone approval card; with `--yes`, enables immediately.
- `bun life plugin enable <id> [--yes]` / `bun life plugin disable <id>` — toggles a plugin in `state.json` (`enable` without `--yes` sends a phone approval card and records `pendingApproval`).
- `bun life plugin remove <id> [--purge-data]` — removes the plugin folder and optionally deletes `$LIFE_STATE_DIR/plugin-data/<id>`.

## Security boundary

- `manifest.id` must match the folder name and initialized `plugin.id`.
- `realpathSync` + `pathInside` block `../` traversal, absolute/drive-relative escapes, and symlink escapes for path-qualified `command[0]` (bare executable names resolve via `PATH`).
- Plugins awaiting phone approval (`pendingApproval` in `state.json`) stay fail-closed and are skipped by `loadPlugins()` until the owner taps `Allow` on the approval card (settled via `settlePluginApproval`) or approves via `--yes`.
- Out-of-process plugins receive only `MODEL_ENV` + declared `permissions.secrets` (never undeclared host env vars), plus `LIFE_PLUGIN_ID` and `LIFE_PLUGIN_DATA_DIR` (`$LIFE_STATE_DIR/plugin-data/<id>`, omitted when `permissions.dataDir === false`).
- Built-in sources and built-in MCP tools cannot be overwritten; payments require exactly one registered provider. Plugin payment payloads are parsed through `Payment`/`PaymentsSync`, plugin source events are parsed through `SourceEvent` with `event.source === plugin.id` enforced at the boundary, and both plugin MCP `tools` and card-gated `actions` (`actions.propose`, validated by `PluginActionProposalSchema`) are strictly read-only, namespaced `<plugin_id>_<name>`, and data-wrapped (`asDataOf`). Executable proposals mint a single-use server token (`pp_…`) bound via `submit_request_for_owner` (`onSilence: null`, no draft/sendNow/privileged marks) into `<pluginsDir>/pending-actions.json` and run `actions.execute` strictly once (deleted before execution, never retried) only when the owner taps `allow` over the connector.
- Life never fetches plugins over the network. Plugins run with the user's permissions without an OS sandbox.

## Reference example

See [examples/plugins/github/README.md](../../../../examples/plugins/github/README.md) for a runnable, zero-dependency subprocess plugin implementing `source`, `tools`, `actions`, and declarative `settings`.

## Answer speech

`voice-backend.ts` selects exactly one enabled voice. It must declare only `voice`, no events or memory reads, and return `voice: true` at initialization. The connector reads the agent service’s thread read-only. Only the answer’s words go to the plugin’s provider, never the recording. Disable the plugin to stop sharing.

- `voice.speak` has `{ callId, words }`. The numeric call ID is the JSON-RPC request ID. Each `voice.audio` notification has `{ callId, pcm }` with base64 signed little-endian 16-bit mono PCM at 24 kHz, at most 256 KiB encoded. Each chunk resets the silence limit. One reply ends the call. The `voice.stop` notification has `{ callId }`. Later chunks are ignored.
- `GET /life-answer-speech?wakeStart=<ISO instant>&afterEntry=<id>` requires the paired phone over the Mac link. Omit `afterEntry` for the first answer. With zero or multiple voices the response is 204. A 200 streams NDJSON, one JSON object per line. Each `{"kind":"sound","entry":42,"pcm":"AAA="}` belongs to the newest matching entry. `{"kind":"end","entry":42}` finishes normally. Use that entry for the next request. A shared reply is skipped. `{"kind":"stop"}` (also with `entry` when known) means discard buffered audio. Close the request to cancel. The queue holds at most 512 KiB of audio frames.
