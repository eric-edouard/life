---
title: Plugin system
description: How Life loads local plugins, connects their capabilities, asks before actions, and limits memory reads and failures.
code:
  - apps/server/src/plugins/**
  - apps/server/src/agent-service/main-session/plugin-chat*.ts
  - apps/server/src/agent-service/runtimes/t3/t3-plugin-chat.ts
---

Local plugins run on the owner's computer, separately from the Life plugin for Claude. Life reads enabled plugin folders from `$LIFE_STATE_DIR/plugins/`, starts a stdio JSON-RPC subprocess when the manifest includes a command, and registers the plugin's sources, tools, actions, payments backend, or event listener. Life never downloads or updates plugins over the network.

## Storage and layout

Each plugin is stored in its own immediate folder at `$LIFE_STATE_DIR/plugins/<id>/` with a `plugin.json` manifest. The folder name, `manifest.id`, and the runtime `id` returned by the plugin must match. Life skips symlinked plugin folders, and a path-qualified `command[0]` must resolve to a file inside the plugin folder.

| Path | Contents |
| --- | --- |
| `$LIFE_STATE_DIR/plugins/<id>/` | Plugin manifest and code |
| `$LIFE_STATE_DIR/plugins/state.json` | Installation ids, disabled plugin ids, and pending phone approval requests |
| `$LIFE_STATE_DIR/plugins/pending-actions.json` | Card-bound plugin actions waiting on the owner's answer |
| `$LIFE_STATE_DIR/plugin-data/<id>/` | Plugin working data, `settings.json`, and `annotations.json` |
| `$LIFE_STATE_DIR/plugin-secrets/<id>.json` | Per-plugin secrets (mode 0700/0600, excluded from exports and backups) |

## A separate chat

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

This manifest configures Example Large as a separate chat plugin. The HTTPS endpoint must expose a public `/models` list and streaming chat completions. Store the API key separately under the declared secret name. Optional fixed request fields cannot override `messages`, `model`, `tools`, `tool_choice`, or `stream`. Only one chat plugin can be enabled at a time.

The approval card names the target host. Once enabled, that host receives:

- **Credit checks**: the plugin key when Life checks remaining credit (`/credits`, only while the side chat is open, at most once a minute and after each reply).
- **Message content and attachments**: the owner's messages, attached pictures (on models that accept them), the text and names of attached text and PDF files, the local path T3 adds for each attachment (which includes the computer's user folder), and any recent conversation, situation, or lookup results the owner chooses to share.

Each message accepts up to 10 files (10 MB each, 40 MB together) and 120,000 characters in total, including context and extracted file text. Disabling the plugin stops all requests while keeping the chat readable or deletable. Deleting the chat removes the thread rows, provider session errors, Pi sessions, pending uploads, and every attachment file stored for that thread on the computer.

## Plugin process

A `command` plugin runs as a child process speaking newline-delimited JSON-RPC 2.0 over stdin and stdout, with stderr ignored and the plugin folder as its working directory. Its environment contains only:

- A fixed list of base variables (`MODEL_ENV`)
- `LIFE_PLUGIN_ID`
- `LIFE_PLUGIN_DATA_DIR` (omitted when `permissions.dataDir` is `false`)
- Keys declared in `permissions.secrets` (stored plugin secrets are injected when those keys are not already set in the host environment)

## Load and approval state

The host and each search worker check for changes every 3 seconds, restarting only plugins whose installation, settings, or secrets changed. Each install receives a random `installId`. Life checks that id, the enabled switch, and pending approval before each call, launch, queued write, reply, host request, and cached source read. Unreadable state closes the child process, and replacing a plugin invalidates earlier cards. Work already performed outside Life cannot be undone.

- **Phone approval flow**: running `bun life plugin install <folder>` or `bun life plugin enable <id>` without `--yes` records the plugin in both `disabled` and `pendingApproval` in `state.json` and sends a 24-hour approval card to the owner's phone. Life populates the card's rows from the manifest (`pluginFactsOf`) and stamps them as `plugin`. An agent or connected app cannot set that field. Permissions are declarations: a plugin with a `command` runs unsandboxed, and its card says so. `loadPlugins()` skips any plugin in `disabled` or `pendingApproval`. Tapping the first button (**Add plugin**, or **Turn on** for `enable`) enables the plugin automatically; the other button leaves it disabled.
- **Direct CLI approval**: passing `--yes` enables the plugin in `state.json` without sending a card.
- **Manually placed folders**: a folder placed directly in `$LIFE_STATE_DIR/plugins/` with no `installId` in `state.json` never runs (neither at startup nor live) until the owner reviews and turns it on in **Settings → Security → Plugins** or runs `bun life plugin enable <id>`.
- **Invalid folders or manifests**: symlinked plugin folders are skipped and refused by `setPluginEnabled`. If `state.json` or a plugin manifest is malformed, Life logs the error and skips loading rather than crashing.

## Capabilities

Every `plugin.json` must declare a non-empty `capabilities` array; Life skips any plugin without one and asks to update it. Life rejects a plugin that registers a capability it did not declare. The host callbacks `host.submitCard`, `host.setAnnotation`, `host.deleteAnnotation`, and `host.setPillBlock` always require their matching capability in `plugin.json`.

| Capability | What it connects to |
| --- | --- |
| `source` | Adds a data source under the plugin's id. It cannot replace a built-in source. When the source is on in the `sources` setting, Life syncs it every 5 minutes. |
| `tools` | Mounts read-only MCP tools on `/mcp` and `/reads` named `<plugin_id>_<tool_name>` (hyphens become underscores). Built-in tool names cannot be shadowed. Answers and errors (up to 2,000 characters) are wrapped as data. |
| `actions` | Mounts read-only proposal tools on `/mcp` and `/reads` named `<plugin_id>_<action_name>`, enables `host.submitCard`, and enables 1-tap annotation actions (`POST /plugins/propose-action`). Up to 20 actions per plugin. |
| `events` | Subscribes to `day.closed`, `draft.created`, `exchange.settled`, or `message.received`. Life sends each event to all subscribed plugins in parallel. One plugin's error is logged and does not affect the others. |
| `annotations` | Allows `host.setAnnotation` and `host.deleteAnnotation`. Life stores up to 1,000 annotations per plugin, removes the least recently used first, and shows them on chats, drafts, matters, messages, and people. |
| `payments` | Life reads transactions from the sole registered provider. With multiple providers it reads none and explains why in Integrations. |
| `pill` | Allows `host.setPillBlock` to publish one small declarative status card (headline, optional detail, accent, progress, and optional `openChat` action when `chat` is also declared) kept in memory and shown in the open top pill. |

## Action approval and single execution

Plugin actions never write or send directly from a tool call. Three paths create an approval card bound to a pending action in `$LIFE_STATE_DIR/plugins/pending-actions.json`:

1. **Agent tool proposal**: an agent calls the `<plugin_id>_<action_name>` MCP tool. Life runs `actions.propose`, validates the draft (optional `payload` up to 16 KiB), and, when both `payload` and `execute` exist, creates a single-use token that expires after 30 minutes. The agent passes that token to `submit_request_for_owner` as `pluginActionProposalId`. Life then creates a plain approval card (which cannot carry a message draft) and writes the pending entry.
2. **Subprocess card submission**: a subprocess plugin calls `host.submitCard` for a declared action (at most 5 cards per 10 minutes, `params` up to 16 KiB). Life creates a plain approval card with a 24-hour deadline and writes the pending entry directly without calling `actions.propose`.
3. **Annotation action tap**: the owner taps an annotation action button in the Life phone or Mac app. The app calls `POST /plugins/propose-action` (owner phone or Mac app only). Life checks that the plugin is installed, enabled, and declares `actions`, calls `actions.propose` with a 15-second timeout, and submits a plain approval card.

An answer counts only when it comes from the owner's Life app. Answers from a connected assistant or through Ask Life are refused, and no answer runs nothing. Life removes the pending entry first, then calls `actions.execute` if the answer was **Allow**. A failed action is not retried. Removing a plugin purges its pending entries immediately.

## Memory reads and chat allowlist

Subprocess plugins can call `host.memoryRead` over the same stdio channel, with at most 4 calls in progress per plugin. Each call must name a scope listed in `permissions.memoryRead` (`chat`, `day`, `matters`, `messages`, `observations`, `people`, or `places`). Serialized responses larger than 64 KiB are rejected.

The `chat` and `messages` scopes enforce hidden sources, hidden people and chats, owner deletions, hidden-in-Life message marks, redaction, and the plugin's optional `plugin.<id>._chats` allowlist. When `_chats` is set, `message.received` events are also restricted to those chats. Life reads `_chats` from disk on each read and event, so changes to allowed chats apply without restarting.

> **Note:** In the search worker, no host reader or card submitter is registered, so `host.memoryRead` and `host.submitCard` calls return `-32002`.

## Failure handling

Life stops a subprocess when a call exceeds `timeoutMs` (10 seconds by default, 60 seconds at most) or when its buffered output exceeds 16 MiB. After a stop or an unexpected exit, subsequent calls fail until a backoff delay passes. The delay starts at 500 ms, doubles on each failure up to 30 seconds, and resets once a call succeeds.

## Trust limits

> **Warning:** Plugins are not sandboxed. Plugin processes run as the owner's OS user and can read local files or contact any network host regardless of `permissions.network`, including inside tools declared as read-only.

Life enforces the following boundaries around plugin management and approvals:

- **CLI mutations**: `install`, `enable`, `disable`, `remove`, and `secret` are refused when a registered agent runs them.
- **Settings**: plugin settings (`_enabled`, `_chats`, and manifest fields) cannot be changed by voice or by an agent.
- **`change_setting` restrictions**: turning a plugin on via `change_setting` requires confirmation in the Life app or `--yes` on the CLI, and `change_setting` refuses a connected assistant that tries to turn a plugin on or widen `_chats`.
- **Approval answers**: plugin approval cards and action cards are answered only in the owner's Life app on a phone or Mac. `answer_request_for_owner` refuses answers from a connected assistant or from Ask Life.

## In the code

- `apps/server/src/plugins/contract.ts`: manifest, capability, tool, action, and source schemas
- `apps/server/src/plugins/loader.ts`: startup loading, capability checks, event fan-out, and shutdown
- `apps/server/src/plugins/plugin-process.ts`: stdio JSON-RPC 2.0 host, environment, timeouts, and restart delay
- `apps/server/src/plugins/host-rpc.ts`: `host.*` calls, permissions, and rate limits
- `apps/server/src/plugins/plugin-actions.ts`: `pp_` proposal tokens and single-execution settlement
- `apps/server/src/plugins/plugin-annotations.ts`: annotation store and lookup
- `apps/server/src/plugins/plugin-settings.ts` and `plugin-secrets.ts`: settings rows, `_chats`, and private secrets
- `apps/server/src/plugins/plugin-state.ts`: `state.json`, confined install copy, approval settlement, and removal
- `apps/server/src/host/commands/plugin-command.ts`: `bun life plugin` commands and phone approval cards
- `apps/server/src/host/http/plugin-action-route.ts`: `POST /plugins/propose-action`
- `apps/server/src/host/messaging/plugin-messaging-read.ts`: privacy-filtered `chat` and `messages` reads

## Next steps

- [Install a plugin](../../devices-and-connections/install-a-plugin.md): install, enable, and manage local plugins, including [privacy and security](../../devices-and-connections/install-a-plugin.md#privacy-and-security)
- [Plugin API](../../reference/plugin-api.md): full manifest schema, JSON-RPC methods, and host callbacks
