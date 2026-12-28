---
title: Plugin system
description: How Life loads local plugins, checks declarations, gates actions behind approval cards, and enforces memory and failure limits.
---

At startup, Life reads enabled plugin folders from `$LIFE_STATE_DIR/plugins/`, starts either an in-process module or a stdio JSON-RPC subprocess, and registers the plugin's sources, tools, actions, payments backend, or event listener. Life never downloads or updates plugins over the network.

## Storage and layout

Each plugin lives in its own immediate folder at `$LIFE_STATE_DIR/plugins/<id>/` with a `plugin.json` manifest. The folder name, `manifest.id`, and the runtime `id` returned by the plugin must match. Symlinked plugin folders are skipped, and `entry` paths or path-qualified `command[0]` executables are verified with `realpathSync` so neither relative paths nor symlinks can escape the plugin folder.

| Path | Contents |
| --- | --- |
| `$LIFE_STATE_DIR/plugins/<id>/` | Plugin manifest and code |
| `$LIFE_STATE_DIR/plugins/state.json` | Disabled plugin ids and pending phone approval requests |
| `$LIFE_STATE_DIR/plugins/pending-actions.json` | Card-bound plugin actions waiting on the owner's answer |
| `$LIFE_STATE_DIR/plugin-data/<id>/` | Plugin working data, `settings.json`, and `annotations.json` |
| `$LIFE_STATE_DIR/plugin-secrets/<id>.json` | Per-plugin secrets (mode 0700/0600, excluded from exports and backups) |

## In-process modules and subprocesses

Each manifest specifies either `entry` or `command`, never both.

An `entry` plugin is an ES module imported directly into Life's process. It exports a `LifePlugin` object as `default` or `plugin`, and may export a `configure({ dataDir, settings })` function called at load time before registration. It runs inside Life's process with no separate environment scrubbing and no `host.*` reverse-RPC channel.

A `command` plugin is a child process speaking newline-delimited JSON-RPC 2.0 over stdin and stdout, with stderr ignored and the plugin folder as working directory. Life passes a scrubbed environment containing only the base CLI variables (`MODEL_ENV`), `LIFE_PLUGIN_ID`, `LIFE_PLUGIN_DATA_DIR` (omitted when `permissions.dataDir` is `false`), and any keys declared in `permissions.secrets`. Stored plugin secrets are injected when those keys are not already set in the host environment.

## Load and approval state

`loadPlugins()` runs once at process startup in the main CLI and host process (`host/cli.ts`) and in the search worker (`host/search/search-worker.ts`). Life does not hot-reload plugins. Installing, approving, enabling, disabling, or removing a plugin, or changing its manifest settings or secrets, takes effect for running Life services after Life restarts.

When the owner runs `bun life plugin install <folder>` or `bun life plugin enable <id>` without `--yes`, Life records the plugin in both `disabled` and `pendingApproval` in `state.json` and sends a 24-hour approval card to the owner's phone listing its mode, capabilities, and declared permissions. `loadPlugins()` skips any plugin in `disabled` or `pendingApproval`. Answering `Allow` settles `state.json` so the plugin loads on the next start; answering `Deny` leaves it disabled.

Passing `--yes` enables the plugin in `state.json` without a card. A valid folder placed directly in `$LIFE_STATE_DIR/plugins/` with no entry in `state.json` is treated as enabled on the next start without a card. If `state.json` or a plugin manifest is malformed, Life logs the error and skips loading rather than crashing.

## Capabilities

If `capabilities` is present in `plugin.json`, Life rejects a plugin that registers a capability it did not list. Reverse-RPC calls `host.submitCard`, `host.setAnnotation`, and `host.deleteAnnotation` always require their matching capability in `plugin.json`.

| Capability | What it connects to |
| --- | --- |
| `source` | Registers a descriptor in `SOURCES` under `plugin.id` (cannot overwrite built-in sources). When enabled in the `sources` setting, `watch.plugin-sources` calls `sync()` every 5 minutes and Life reads cached events as a source. |
| `tools` | Mounts read-only MCP tools on `/mcp` and `/reads` named `<plugin_id>_<tool_name>` (hyphens become underscores). Built-in tool names cannot be shadowed. Answers and errors (up to 2,000 characters) are wrapped as data. |
| `actions` | Mounts read-only proposal tools on `/mcp` and `/reads` named `<plugin_id>_<action_name>`, enables `host.submitCard`, and enables 1-tap annotation actions (`POST /plugins/propose-action`). Up to 20 actions per plugin. |
| `events` | Subscribes to `day.closed`, `draft.created`, `exchange.settled`, or `message.received`. Life fans out events in parallel with `Promise.allSettled` and logs errors as `plugins.event-error`. |
| `annotations` | Allows `host.setAnnotation` and `host.deleteAnnotation`. Up to 1,000 annotations per plugin are stored with LRU eviction and projected at read time onto `chat`, `draft`, `matter`, `message`, and `person` views. The `day` entity kind is accepted on write but not projected on any read surface yet. |
| `payments` | Registers a payments backend under `plugin.id` (`payments.between`, `payments.readSync`; duplicate ids are refused, and no built-in `money` backend remains). Life activates the backend whose id matches `payments.backend` in settings; the Settings switch currently toggles `"money"`. |
| `todoList` | Accepted in `plugin.json` validation, but does not register a to-do list backend yet. |

## Action approval and single execution

Plugin actions never write or send directly from a tool call. Three paths create an approval card bound to a pending action in `$LIFE_STATE_DIR/plugins/pending-actions.json`:

1. An agent calls the `<plugin_id>_<action_name>` MCP tool. Life runs `actions.propose`, validates the draft (optional `payload` up to 16 KiB), and when both `payload` and `execute` exist, mints a single-use in-memory token (`pp_<24 hex>`, 30-minute TTL, max 100 tokens, cleared on shutdown). Calling `submit_request_for_owner` with `pluginActionProposalId` requires a plain approval card (`onSilence: null`, an `allow` option, no `draft`, `keep`, `withdraw`, `typed`, or privileged option marks), consumes the token, and writes the pending entry.
2. A subprocess plugin calls `host.submitCard` for a declared action (at most 5 cards per 10 minutes, `params` up to 16 KiB). Life submits a 24-hour plain approval card (`allow` / `dismiss`, `onSilence: null`, `push: "good_moment"`) and writes the pending entry directly without calling `actions.propose`.
3. The owner taps an annotation action button in the Life phone or Mac app. The app calls `POST /plugins/propose-action` (owner phone or Mac app only). Life checks that the plugin is installed, enabled, and declares `actions`, calls `actions.propose` with a 15-second timeout, and submits a plain approval card.

When the owner answers the card over the connector (`via === "connector"`, never `via === "ask"`, `sendNow`, or silence), `settlePluginAction` atomically removes the entry from `pending-actions.json` before invoking `actions.execute`. If the owner chose `allow`, `actions.execute` runs once and is never retried on failure. Any other choice skips execution. Removing a plugin purges its pending entries immediately.

## Memory reads and chat allowlist

Subprocess plugins can call `host.memoryRead` over bidirectional stdio JSON-RPC (at most 4 concurrent reverse-RPC calls per plugin). Each call must name a scope listed in `permissions.memoryRead` (`chat`, `day`, `matters`, `messages`, `observations`, `people`, or `places`). Serialized responses larger than 64 KiB are rejected.

The `chat` and `messages` scopes apply hidden sources, hidden people and chats, owner deletions, hidden-in-Life message marks, redaction, and the plugin's optional `plugin.<id>._chats` allowlist. When `_chats` is set, `message.received` events are also restricted to those chats. Life reads `_chats` from disk on each read and event, so changes to allowed chats apply without restarting. In the search worker, no host reader or card submitter is registered, so reverse-RPC calls return `-32002`.

## Failure handling

Subprocess calls enforce `timeoutMs` (500 to 60,000 ms, default 10,000 ms) and kill the child on timeout. Stdout buffering is capped at 16 MiB; exceeding it kills the child. Unexpected exits or kills trigger exponential backoff starting at 500 ms and doubling up to 30,000 ms until a call succeeds.

## Trust limits

Plugins are not sandboxed. Both in-process modules and subprocesses run as the owner's OS user and can read local files or contact any network host regardless of `permissions.network`, including inside tools declared as read-only.

Plugin CLI mutations (`install`, `enable`, `disable`, `remove`, `secret`) are listed in `OWNER_WRITES` and refused under registered agents. Plugin settings (`_enabled`, `_chats`, and manifest fields) carry the `typed` rule and cannot be changed by voice or by an agent. A connected assistant with owner access calling `answer_request_for_owner` can approve a plugin install card or action card in the owner's name.

## In the code

- `apps/server/src/plugins/contract.ts`: manifest, capability, tool, action, and source schemas
- `apps/server/src/plugins/loader.ts`: startup loading, capability checks, event fan-out, and shutdown
- `apps/server/src/plugins/plugin-process.ts`: stdio JSON-RPC 2.0 host, env scrubbing, timeouts, and backoff
- `apps/server/src/plugins/host-rpc.ts`: `host.*` reverse-RPC dispatch, permissions, and rate limits
- `apps/server/src/plugins/plugin-actions.ts`: `pp_` proposal tokens and single-execution settlement
- `apps/server/src/plugins/plugin-annotations.ts`: annotation store, LRU eviction, and entity lookup
- `apps/server/src/plugins/plugin-settings.ts` and `plugin-secrets.ts`: settings rows, `_chats`, and private secrets
- `apps/server/src/plugins/plugin-state.ts`: `state.json`, confined install copy, approval settlement, and removal
- `apps/server/src/host/commands/plugin-command.ts`: `bun life plugin` commands and phone approval cards
- `apps/server/src/host/http/plugin-action-route.ts`: `POST /plugins/propose-action`
- `apps/server/src/host/messaging/plugin-messaging-read.ts`: privacy-filtered `chat` and `messages` reads

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Install a plugin](../../devices-and-connections/install-a-plugin.md#privacy-and-security).

More detail: [Plugin API](../../reference/plugin-api.md). To install one: [Install a plugin](../../devices-and-connections/install-a-plugin.md).
