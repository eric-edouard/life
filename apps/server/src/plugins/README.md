# Plugins

Owner-installed local plugins loaded at startup and refreshed every three seconds from `$LIFE_STATE_DIR/plugins/<id>/`.

On Windows, Life cannot stop descendants through a plugin process that has already exited on its own. A plugin that ignores its closed input can also outlive a Life that is killed, or that quits in the instant a search worker starts it.

## Layout

Each plugin lives in its own immediate subdirectory named after its `PluginId`:

- `plugin.json` — manifest validated by `PluginManifest` (`contract.ts`): `{ id, name, capabilities }` (non-empty list of what the plugin does), optional `description` and `appearance`, and at least one of `command` or `chat`.
  - `chat` supplies the model host for one separate conversation. A chat alone starts no subprocess.
  - `command` — out-of-process stdio JSON-RPC 2.0 command argv (e.g. `["bun", "server.mjs"]`), with optional `permissions` (`dataDir`, informational `network` metadata such as `["api.example.com"]` — not OS-enforced, `secrets`) and `timeoutMs` (500–60,000 ms, default 10,000 ms).

## Status in the open top pill

Declare `"pill"` in the command’s `capabilities`. Send a JSON-RPC request after initialization and whenever the status changes.

```json
{"jsonrpc":"2.0","id":"status","method":"host.setPillBlock","params":{"block":{"headline":"18:24","detail":"Focus timer, second round","accent":"ok","progress":0.5}}}
```

Only `headline` is required (1 to 48 characters). Optional fields are `detail` (1 to 100 characters), `accent` (`default`, `ok`, `ai`, `flag`), `progress` (0 to 1) and `action` (`openChat`, requires the same plugin’s `chat`). Text is literal. Send `{"block":null}` as params to clear it. Each process owns one block, replaced on update and cleared on exit. The owner’s `read_agent_work` includes up to three in `pillBlocks` with host-assigned `pluginId`. No plugin runs on the read path.

## Files

| File | What it does |
| --- | --- |
| `contract.ts` | `PluginManifest` schema, `PluginDomainEvent`, `PluginHostReader`, `PluginSource`, `PluginAction`, `PluginActionProposalSchema` (with 16 KiB `payload` cap), and `LifePlugin` interface. |
| `host-rpc.ts` | Host reader registry (`registerPluginHostReader`) and reverse-RPC dispatcher (`dispatchPluginHostCall`) enforcing `permissions.memoryRead` scopes and 64 KiB cap for `host.memoryRead`, plus `annotations` capability gating and host-stamped `pluginId` for `host.setAnnotation` / `host.deleteAnnotation`. |
| `plugin-actions.ts` | Mints/consumes single-use in-memory `pp_` proposal tokens (30 min TTL, max 100) and manages strictly-once on-disk `pending-actions.json` settlement and plugin-removal purges. |
| `plugin-adapters.ts` | Builds `PluginSource`, `PluginTool`, `PluginAction`, and `PaymentsBackend` adapters over `PluginProcess` JSON-RPC calls with Zod validation of init metadata, sync responses, proposals, and tool answers. |
| `plugin-annotations.ts` | Read-time annotation overlay store (`$LIFE_STATE_DIR/plugin-data/<id>/annotations.json`, max 1000 per plugin, corrupt-file resilient) and batched `annotationsForEntities()` lookup across enabled plugins. |
| `plugin-card-facts.ts` | Turns a plugin's manifest (capabilities, `memoryRead`, `chat` URL host, `network`, `secrets`, `dataDir`, `hasCommand`) into plain-language `PluginFact` rows and builds the `PluginCard` stamped on approval cards. |
| `plugin-rpc-client.ts` | `PluginProcess` out-of-process bidirectional stdio JSON-RPC 2.0 client with scrubbed `env`, serialized stdin writes, bounded reverse-RPC (`host.memoryRead` and `host.setPillBlock`, max 4 concurrent), per-call timeouts, crash backoff, and `SubprocessHandle`. |
| `plugin-sandbox.ts` | Resolves and confines `command[0]` inside the plugin folder, builds the allowlisted plugin environment (`MODEL_ENV` + declared secrets), copies plugin files into a temp `runDir`, and tracks/cleans up grouped child processes and run dirs (including worker exit hooks). |
| `plugin-secrets.ts` | Confined per-plugin secret store (`$LIFE_STATE_DIR/plugin-secrets/<id>.json`, mode `0700`/`0600` via `writePrivate`) providing `pluginSecretsPath`, `readPluginSecrets`, `setPluginSecret`, `unsetPluginSecret`, `listPluginSecretNames`, and `removePluginSecrets`. |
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

## Reference examples

- [examples/plugins/github/README.md](../../../../examples/plugins/github/README.md) — zero-dependency subprocess plugin implementing `source`, `tools`, `actions`, and declarative `settings`.

## Chat manifest

```json
{
  "id": "side-chat",
  "name": "Side chat",
  "capabilities": ["chat"],
  "permissions": { "secrets": ["CHAT_KEY"] },
  "chat": {
    "url": "https://example.com/v1",
    "secret": "CHAT_KEY",
    "model": "example-large",
    "request": { "temperature": 0.6 }
  }
}
```

This example selects Example Large. The HTTPS address must offer a public `/models` list and streaming chat completions. Store the key separately under the declared secret name. Optional fixed request fields cannot replace `messages`, `model`, `tools`, `tool_choice` or `stream`. Only one chat plugin can be enabled.
