# Plugins

Extend Life with local plugins that run out-of-process over stdio JSON-RPC 2.0 (in any language — TypeScript/Bun, Python, Go, Rust, Swift) or as local ESM modules. Life never fetches or updates plugins over the network; you install from a local folder you control.

Start with the runnable reference plugin in [`examples/plugins/github/`](../../examples/plugins/github/README.md).

## Install and manage plugins

```bash
# Install from a local folder (sends an approval card to your phone before enabling)
bun life plugin install examples/plugins/github

# Or install and enable immediately from your own terminal
bun life plugin install examples/plugins/github --yes

# Inspect installed plugins, declared capabilities, permissions, and approval state
bun life plugin status

# Enable, disable, or remove a plugin
bun life plugin enable github-example        # sends phone approval card (add --yes to approve directly)
bun life plugin disable github-example
bun life plugin remove github-example --purge-data
```

- **Phone approval:** Installing or enabling without `--yes` keeps the plugin disabled in `pendingApproval` and sends an approval card to your phone listing its capabilities and declared permissions. Life will not execute the plugin until you tap **Allow**.
- **Owner-only mutations:** `install`, `enable`, `disable`, and `remove` are gated by `OWNER_WRITES` — agents cannot install or enable plugins for you.
- **Per-plugin data:** Each plugin gets its own isolated directory at `$LIFE_STATE_DIR/plugin-data/<id>/`. `remove --purge-data` deletes it cleanly.

## What a plugin can provide

Every plugin has a `plugin.json` manifest at its root declaring `id`, `name`, either `command` (subprocess argv, recommended) or `entry` (local ESM file), optional `capabilities`, `permissions`, `settings`, and `timeoutMs` (`500`–`60000`, default `10000`).

| Capability | What it adds | How Life guards it |
| --- | --- | --- |
| `payments` | A payments backend (`payments.between`, `payments.readSync`) | Zod `Payment` validation + account/IBAN redaction; cannot overwrite built-in `money` |
| `source` | A data source (`source.sync`, `source.read`, `source.newest`) synced by `watch.plugin-sources` | Strict `SourceEvent` validation + source-name anti-spoofing; cannot overwrite built-in sources |
| `tools` | Read-only MCP tools mounted on `connector` and `reads` as `<plugin_id>_<tool_name>` | Strict load-time Zod input schemas, built-in shadowing blocked, `<life-data>` framing on answers and errors |
| `actions` | Card-gated write proposals (`actions.propose`) mounted as read-only MCP tools, with optional `actions.execute` | `propose` executes nothing directly; when it returns a `payload` (<= 16 KiB), Life mints a single-use `pp_` proposal token bound via `submit_request_for_owner` and runs `actions.execute` strictly once on owner `allow` tap |
| `events` | Domain event subscriptions (`events` array in `plugin.json`: `day.closed`, `draft.created`, `exchange.settled`, `message.received`) delivered via `events.notify` | Delivered only for declared event types; per-plugin failures are isolated and logged without throwing to host callers |
| `annotations` | Read-time entity annotations (`host.setAnnotation`, `host.deleteAnnotation`) projected onto messaging chat pages as quiet tappable pills | Capability-gated (`-32003` when undeclared), host-stamped `pluginId` (no spoofing), max 1000 entries per plugin in `$LIFE_STATE_DIR/plugin-data/<id>/annotations.json` |

If `capabilities` is declared in `plugin.json`, Life refuses any plugin that attempts to register an undeclared capability.

## Declarative settings

Declare `settings` in `plugin.json` (`boolean`, `number`, `string`, or `choice` fields) and Life surfaces them automatically under **Settings → Developer** on iOS, Android, and Mac with zero client changes:

```bash
bun life settings set plugin.github-example.repo octocat/hello-world --said "set default GitHub repo"
```

Plugin settings are stored atomically in `$LIFE_STATE_DIR/plugin-data/<id>/settings.json`, require typed input or a tap (never spoken/agent changes), and are passed to the plugin on startup in `initialize` (`{ dataDir, id, settings }`).

## Subprocess protocol (stdio JSON-RPC 2.0)

Subprocess plugins read newline-delimited JSON-RPC 2.0 requests from `stdin` and write newline-delimited JSON-RPC 2.0 responses to `stdout`:

1. `initialize` — receives `{ dataDir, id, settings }`, returns `{ id, name, payments?, source?, tools?, actions? }`.
2. `payments.between` / `payments.readSync` — returns payment rows for a date range.
3. `source.sync` / `source.newest` — refreshes cached `SourceEvent[]` items.
4. `tools.call` — receives `{ name, args }`, returns a JSON string, object, array, or `null`.
5. `actions.propose` — receives `{ name, args }`, returns `{ title, summary, details?, confirmLabel?, payload? }`. When `payload` is present, Life mints an opaque single-use `proposalId` (`pp_…`) to pass as `pluginActionProposalId` on `submit_request_for_owner`.
6. `actions.execute` — receives `{ name, payload }` strictly once after the owner taps `allow` on the bound approval card (never on `deny`, silence, or `sendNow`), and returns a JSON string, object, array, or `null`.
7. `events.notify` — host-to-plugin notification for subscribed domain events (`{ type, at, entityId, summary?, meta? }`).
8. `host.memoryRead` — plugin-to-host reverse-RPC request (`{ scope, query? }`, max 4 concurrent per plugin, 64 KiB serialized response cap). Life enforces that `scope` (`day`, `matters`, `observations`, `people`, or `places`) is listed in `permissions.memoryRead` (`-32003` if undeclared, `-32002` if host reader unavailable, `-32004` if >64 KiB).
9. `host.setAnnotation` / `host.deleteAnnotation` — plugin-to-host reverse-RPC requests to attach (`{ entity, label, tone?, symbol?, detail? }`) or remove (`{ entity }`) quiet annotations on Life entities (`chat`, `day`, `draft`, `matter`, `message`, `person`). Requires `"annotations"` in `capabilities` (`-32003` if undeclared); Life always stamps `pluginId` from the authenticated manifest and caps each plugin at 1000 stored annotations.

## Isolation and resilience

- **Scrubbed environment:** Subprocesses only receive a small allowlist (`MODEL_ENV` + `LIFE_PLUGIN_ID` + `LIFE_PLUGIN_DATA_DIR`) plus env vars explicitly listed in `permissions.secrets`.
- **Path confinement:** Relative `entry` and `command[0]` paths and symlinks cannot escape the plugin directory.
- **Timeouts & crash backoff:** Calls enforce `timeoutMs`, stdout is capped at 16 MiB, unexpected exits or timeouts trigger exponential backoff (`500ms` up to `30s`), and `loadPlugins()` fails closed without crashing Life if a plugin or `state.json` is malformed.

See [`apps/server/src/plugins/README.md`](../../apps/server/src/plugins/README.md) for the server implementation map and [`SECURITY.md`](../../SECURITY.md) for the security invariants.
