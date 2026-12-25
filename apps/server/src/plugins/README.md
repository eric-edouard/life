# Plugins

Owner-installed local plugins loaded at boot from `$LIFE_STATE_DIR/plugins/<id>/`.

## Layout

Each plugin lives in its own immediate subdirectory named after its `PluginId`:

- `plugin.json` — manifest validated by `PluginManifest` (`contract.ts`): `{ id, name }` plus **exactly one** of:
  - `entry` — in-process ES module exporting a `LifePlugin` (`payments`, `source`, `tools`) as `default` or `plugin`.
  - `command` — out-of-process stdio JSON-RPC 2.0 command argv (e.g. `["bun", "server.mjs"]`), with optional `permissions` (`dataDir`, informational `network` metadata such as `["api.example.com"]` — not OS-enforced, `secrets`) and `timeoutMs` (500–60,000 ms, default 10,000 ms).

## Files

| File | What it does |
| --- | --- |
| `contract.ts` | `PluginManifest` schema, `PluginSource`, and `LifePlugin` interface. |
| `plugin-state.ts` | Persists `<pluginsDir>/state.json` (`disabled` list), inspects installed plugins without executing them, and handles local install/enable/disable/remove. |
| `plugin-settings.ts` | Persists declarative per-plugin settings (`$LIFE_STATE_DIR/plugin-data/<id>/settings.json`) and adapts them to Settings wire rows and writes. |
| `plugin-process.ts` | Out-of-process stdio JSON-RPC 2.0 host with scrubbed `env`, `command[0]` confinement, per-call timeouts, crash backoff, and sync-safe `source` cache. |
| `loader.ts` | Scans `$LIFE_STATE_DIR/plugins`, skips disabled plugins, enforces path containment and declared capabilities, passes resolved settings, dispatches ESM vs subprocess plugins, registers capabilities, and exports `closePlugins()`. |

## CLI

Owner-only lifecycle commands (`plugin` write verbs are in `OWNER_WRITES`, refused under registered agents):

- `bun life plugin list` / `bun life plugin status` — lists installed plugins (id, mode, enabled/disabled, declared permissions).
- `bun life plugin install <path> [--force]` — validates and copies a local plugin directory into `$LIFE_STATE_DIR/plugins/<id>`.
- `bun life plugin enable <id>` / `bun life plugin disable <id>` — toggles a plugin in `state.json`.
- `bun life plugin remove <id> [--purge-data]` — removes the plugin folder and optionally deletes `$LIFE_STATE_DIR/plugin-data/<id>`.

## Security boundary

- `manifest.id` must match the folder name and exported/initialized `plugin.id`.
- `realpathSync` + `pathInside` block `../` traversal, absolute/drive-relative escapes, and symlink escapes for both `entry` and path-qualified `command[0]` (bare executable names resolve via `PATH`).
- Out-of-process plugins receive only `MODEL_ENV` + declared `permissions.secrets` (never undeclared host env vars), plus `LIFE_PLUGIN_ID` and `LIFE_PLUGIN_DATA_DIR` (`$LIFE_STATE_DIR/plugin-data/<id>`, omitted when `permissions.dataDir === false`).
- Built-in backends (`money`), built-in sources, and built-in MCP tools cannot be overwritten; plugin payment payloads are parsed through `Payment`/`PaymentsSync`, plugin source events are parsed through `SourceEvent` with `event.source === plugin.id` enforced at the boundary, and plugin MCP tools (`tools`) are strictly read-only, namespaced `<plugin_id>_<tool_name>`, and data-wrapped (`asDataOf`).
- Life never fetches plugins over the network.
