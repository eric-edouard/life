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

# Manage per-plugin secrets (stored in SECRET_DIRS.pluginSecrets, mode 0700/0600, excluded from backups)
bun life plugin secret set github-example GH_TOKEN --stdin
bun life plugin secret list github-example
bun life plugin secret unset github-example GH_TOKEN
```

- **Phone approval:** Installing or enabling without `--yes` keeps the plugin disabled in `pendingApproval` and sends an approval card to your phone listing its capabilities and declared permissions. Life will not execute the plugin until you tap **Allow**.
- **Owner-only mutations:** `install`, `enable`, `disable`, `remove`, and `secret` are gated by `OWNER_WRITES` — agents cannot install, enable, or manage secrets for you.
- **Per-plugin data & secrets:** Each plugin gets its own isolated data directory at `$LIFE_STATE_DIR/plugin-data/<id>/`. Secrets set via `bun life plugin secret set` live in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` (`SECRET_DIRS.pluginSecrets`, auto-excluded from backups and exports), are injected into the subprocess environment only when listed in `permissions.secrets`, and are deleted automatically when you run `bun life plugin remove <id>`. `remove --purge-data` also deletes its data directory cleanly.

## What a plugin can provide

Every plugin has a `plugin.json` manifest at its root declaring `id`, `name`, either `command` (subprocess argv, recommended) or `entry` (local ESM file), optional `capabilities`, `permissions`, `settings`, and `timeoutMs` (`500`–`60000`, default `10000`).

| Capability | What it adds | How Life guards it |
| --- | --- | --- |
| `payments` | A payments backend (`payments.between`, `payments.readSync`) | Zod `Payment` validation + account/IBAN redaction; cannot overwrite built-in `money` |
| `source` | A data source (`source.sync`, `source.read`, `source.newest`) synced by `watch.plugin-sources` | Strict `SourceEvent` validation + source-name anti-spoofing; cannot overwrite built-in sources |
| `tools` | Read-only MCP tools mounted on `connector` and `reads` as `<plugin_id>_<tool_name>` | Strict load-time Zod input schemas, built-in shadowing blocked, `<life-data>` framing on answers and errors |
| `actions` | Card-gated write proposals (`actions.propose`, `host.submitCard`, 1-tap `action` annotations) with optional `actions.execute` | `propose` executes nothing directly; when it returns a `payload` (<= 16 KiB), Life mints a single-use `pp_` proposal token bound to an owner approval card (`onSilence: null`, `allow`/`dismiss` options, no chat draft/impersonation) and runs `actions.execute` strictly once on owner `allow` tap |
| `events` | Domain event subscriptions (`events` array in `plugin.json`: `day.closed`, `draft.created`, `exchange.settled`, `message.received`) delivered via `events.notify` | Delivered only for declared event types; `message.received` respects the per-chat `_chats` allowlist when set; per-plugin failures are isolated and logged without throwing to host callers |
| `annotations` | Read-time entity annotations (`host.setAnnotation`, `host.deleteAnnotation`) projected onto `message`, `chat`, `draft`, `person`, and `matter` surfaces as quiet tappable pills (with Markdown detail and optional 1-tap `action` button) | Capability-gated (`-32003` when undeclared), host-stamped `pluginId` (no spoofing), LRU-evicted at 1000 entries per plugin in `$LIFE_STATE_DIR/plugin-data/<id>/annotations.json`; 1-tap `action` requires `"actions"` capability and triggers `POST /plugins/propose-action` (phone-only, opens an approval card) |

If `capabilities` is declared in `plugin.json`, Life refuses any plugin that attempts to register an undeclared capability.

## Settings → Plugins

Every valid installed plugin (enabled or disabled) appears automatically under **Settings → Plugins** on iOS, Android, and Mac with zero client changes:

- **`plugin.<id>._enabled`** — enable/disable toggle showing declared capabilities and `disabled` / `pending approval` status. Refuses enabling while `pendingApproval` is true (approve via the phone approval card or `bun life plugin enable <id> --yes` first).
- **`plugin.<id>._chats`** — optional comma-separated list of chat refs (blank for all chats). When set, restricts both `messages`/`chat` memory reads and `message.received` events to those chats.
- **Manifest `settings`** — any `boolean`, `number`, `string`, or `choice` fields declared in `plugin.json`:

```bash
bun life settings set plugin.github-example.repo octocat/hello-world --said "set default GitHub repo"
bun life settings set plugin.github-example._chats "wa:12345@s.whatsapp.net" --said "limit plugin to one chat"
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
7. `events.notify` — host-to-plugin notification for subscribed domain events (`{ type, at, entityId, summary?, meta? }`), including `day.closed`, `draft.created`, `exchange.settled`, and `message.received`.
8. `host.memoryRead` — plugin-to-host reverse-RPC request (`{ scope, query? }`, max 4 concurrent per plugin, 64 KiB serialized response cap). Life enforces that `scope` (`chat`, `day`, `matters`, `messages`, `observations`, `people`, or `places`) is listed in `permissions.memoryRead` (`-32003` if undeclared, `-32002` if host reader unavailable, `-32004` if >64 KiB). `messages` (default limit 20, max 50) and `chat` (default limit 30, max 100) enforce all owner privacy filters (hidden sources, hidden people/chats, deleted messages, hidden-in-Life messages) plus the per-chat `_chats` allowlist when set.
9. `host.submitCard` — plugin-to-host reverse-RPC request to proactively submit an approval card from the background (`{ action, params, title, body?, approveLabel?, dismissLabel? }`). Requires `"actions"` in `capabilities`, is rate-limited to 5 cards per 10 minutes per plugin, validates the action via `actions.propose`, and submits a fixed safe card (`allow`/`dismiss`, `onSilence: null`, no chat draft or send impersonation) that executes `actions.execute` strictly once on owner tap.
10. `host.setAnnotation` / `host.deleteAnnotation` — plugin-to-host reverse-RPC requests to attach (`{ entity, label, tone?, symbol?, detail?, action? }`) or remove (`{ entity }`) quiet annotations on Life entities (`chat`, `day`, `draft`, `matter`, `message`, `person`). Requires `"annotations"` in `capabilities` (`-32003` if undeclared); optional `action` (`{ action, label, params? }`) also requires `"actions"` in `capabilities` and exposes a 1-tap button on your phone that calls `POST /plugins/propose-action` to open an approval card. Life stamps `pluginId` from the authenticated manifest and uses deterministic LRU eviction at 1000 stored annotations per plugin.

## Isolation and resilience

- **Scrubbed environment & secrets:** Subprocesses only receive a small allowlist (`MODEL_ENV` + `LIFE_PLUGIN_ID` + `LIFE_PLUGIN_DATA_DIR`) plus env vars explicitly listed in `permissions.secrets` (merged from `SECRET_DIRS.pluginSecrets/<id>.json` and the host environment; undeclared keys are never injected or logged).
- **Path confinement:** Relative `entry` and `command[0]` paths and symlinks cannot escape the plugin directory.
- **Timeouts & crash backoff:** Calls enforce `timeoutMs`, stdout is capped at 16 MiB, unexpected exits or timeouts trigger exponential backoff (`500ms` up to `30s`), and `loadPlugins()` fails closed without crashing Life if a plugin or `state.json` is malformed.

See [`apps/server/src/plugins/README.md`](../../apps/server/src/plugins/README.md) for the server implementation map and [`SECURITY.md`](../../SECURITY.md) for the security invariants.
