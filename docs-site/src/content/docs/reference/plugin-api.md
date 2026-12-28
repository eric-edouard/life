---
title: Plugin API
description: How do I build a plugin, and what can it declare and call? Generated from code.
---

A Life plugin is a local folder under `$LIFE_STATE_DIR/plugins/<id>/` with a `plugin.json` manifest and either an in-process ES module (`entry`) or an out-of-process JSON-RPC 2.0 stdio command (`command`). Life loads enabled plugins at startup and never fetches plugins over the network.

## Manifest (`plugin.json`)

Every plugin declares `id` (matching its folder name), `name` (1 to 80 characters), and exactly one of `entry` or `command`.

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | Plugin identifier. Must match the folder name and runtime `plugin.id`. |
| `name` | Yes | Display name (1 to 80 characters). |
| `entry` | One of `entry` or `command` | Relative path to an in-process ES module exporting `default` or `plugin`. |
| `command` | One of `entry` or `command` | Command argv for a stdio JSON-RPC 2.0 subprocess, such as `["bun", "server.ts"]`. |
| `capabilities` | No | Up to 10 declared capabilities. If present, Life checks registrations against it; omitting it does not restrict file or network access. |
| `events` | No | Up to 4 subscribed domain events: `day.closed`, `draft.created`, `exchange.settled`, `message.received`. |
| `permissions` | No | Object with optional `dataDir` (boolean), `memoryRead` (up to 10 scopes), `network` (informational host list, not OS-enforced), and `secrets` (up to 20 uppercase env var names). |
| `settings` | No | Up to 20 declarative fields (`key`, `label`, `type` in `boolean`, `choice`, `number`, `string`, optional `caption`, `choices`, `default`). Choice fields need at least one choice, keys must be unique, and defaults must match their type. |
| `timeoutMs` | No | Subprocess per-call timeout in milliseconds (500 to 60000, default 10000). |

## Capabilities and scopes

| Capability | What it allows |
| --- | --- |
| `actions` | Propose card-gated actions (`actions.propose`) and execute them once on owner approval (`actions.execute`). |
| `annotations` | Attach and remove read-time badges on entities via `host.setAnnotation` and `host.deleteAnnotation`. |
| `events` | Receive domain notifications (`events.notify` or `onEvent`). |
| `payments` | Supply a payments backend (`payments.between`, `payments.readSync`). |
| `source` | Ingest records as a data source (`source.sync`, `source.newest`, `read`). |
| `todoList` | Accepted in the manifest, but does not register a to-do list backend yet. |
| `tools` | Expose read-only MCP tools prefixed `<plugin_id>_` (hyphens become underscores) (`tools.call`). |

- **Memory read scopes (`permissions.memoryRead`):** `chat`, `day`, `matters`, `messages`, `observations`, `people`, `places`.
- **Source kinds (`source.kind`):** `chat`, `mail`, `own_writing`, `photos`.
- **Domain events (`events`):** `day.closed`, `draft.created`, `exchange.settled`, `message.received`.

## What a plugin can call on Life

Subprocess plugins call the host over bidirectional stdio JSON-RPC 2.0 (at most 4 concurrent reverse-RPC calls).

| Method | Required declaration | Limit |
| --- | --- | --- |
| `host.memoryRead` | Scope listed in `permissions.memoryRead` | Response capped at 64 KiB; `chat` and `messages` respect per-plugin `allowedChats`. |
| `host.submitCard` | `actions` capability and a declared action name | Max 5 cards per 10 minutes; params capped at 16 KiB. |
| `host.setAnnotation` | `annotations` capability (`actions` also needed if `action` is set) | Max 1000 stored annotations per plugin. |
| `host.deleteAnnotation` | `annotations` capability | Removes one entity annotation owned by the plugin. |

## What Life calls on a subprocess plugin

Life sends `initialize` at startup with resolved settings, then invokes methods matching declared capabilities: `source.sync`, `source.newest`, `tools.call`, `actions.propose`, `actions.execute`, `payments.between`, `payments.readSync`, and `events.notify`. Subprocesses receive only the base model environment, declared `permissions.secrets`, `LIFE_PLUGIN_ID`, and `LIFE_PLUGIN_DATA_DIR` (omitted when `permissions.dataDir` is `false`).

## Minimal example

A minimal subprocess plugin declaring one read-only tool (`plugin.json`):

```json
{
  "capabilities": [
    "tools"
  ],
  "command": [
    "bun",
    "server.ts"
  ],
  "id": "hello-example",
  "name": "Hello example",
  "permissions": {
    "dataDir": false
  }
}
```

Its stdio JSON-RPC server (`server.ts`):

```ts
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    const result = {
      id: "hello-example",
      name: "Hello example",
      tools: [{ name: "ping", description: "Return an OK status." }],
    };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
    return;
  }
  if (req.method === "tools.call" && req.params?.name === "ping") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } }) + "\n");
  }
});
```

## Privacy and security

- Reads: Only memory scopes declared in `permissions.memoryRead`, plus any files the plugin process reads as your user.
- Stored: Plugin code lives in `$LIFE_STATE_DIR/plugins/<id>/`; plugin data, settings and annotations live in `$LIFE_STATE_DIR/plugin-data/<id>/`.
- Leaves your computer: Whatever the plugin sends over the network. `permissions.network` is informational metadata and is not enforced by the OS.
- Who approves: The install command asks for approval unless you pass `--yes`, though a valid folder placed directly in `$LIFE_STATE_DIR/plugins/` can run at the next startup without a card. You approve each `actions.execute` card once, and a connected assistant can answer these cards in your name.
- Turn it off: Run `bun life plugin disable <id>` or remove it with `bun life plugin remove <id> --purge-data`.
- Limits: Plugins run as your computer user with no OS sandbox, including tools declared as reads. Built-in sources and built-in MCP tools cannot be overwritten.

Next: [Memory files](memory-files.md).
