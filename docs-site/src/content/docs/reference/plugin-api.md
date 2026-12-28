---
title: Plugin API
description: Plugin manifest, JSON-RPC methods, host calls, error codes and minimal examples. Generated from code.
---

A Life plugin is a local folder under `$LIFE_STATE_DIR/plugins/<id>/` with a `plugin.json` manifest and either an in-process ES module (`entry`) or a stdio JSON-RPC 2.0 subprocess (`command`). Life loads enabled plugins once at startup and never fetches plugins over the network.

## Manifest (`plugin.json`)

Every plugin declares `id` (matching its folder name and runtime `id`), `name`, and exactly one of `entry` or `command`.

| Field | Required | Format and limits |
| --- | --- | --- |
| `id` | Yes | Matches `^[a-z0-9][a-z0-9-]{0,39}$` (1 to 40 chars). Cannot match a built-in source name on install. |
| `name` | Yes | Display name, 1 to 80 characters. |
| `entry` | One of `entry` or `command` | Relative path to an in-process ES module exporting `default` or `plugin` (confined inside the plugin folder). |
| `command` | One of `entry` or `command` | Non-empty argv array for a stdio JSON-RPC 2.0 subprocess, such as `["bun", "server.ts"]`. Path-qualified `command[0]` must stay inside the plugin folder; bare names resolve via `PATH`. |
| `capabilities` | No | Up to 10 values. When present, Life refuses registrations outside this list; `host.submitCard`, `host.setAnnotation` and `host.deleteAnnotation` always require their capability to be listed. |
| `events` | No | Up to 4 subscribed domain events: `day.closed`, `draft.created`, `exchange.settled`, `message.received`. |
| `permissions` | No | Optional `dataDir` (boolean, default `true`), `memoryRead` (up to 10 scopes), `network` (up to 20 strings, 1 to 120 chars each, informational only), and `secrets` (up to 20 keys matching `^[A-Z][A-Z0-9_]{0,63}$`). |
| `settings` | No | Up to 20 unique fields: `key` matching `/^[a-z][a-zA-Z0-9_]{0,39}$/` (excluding `__proto__`, `constructor`, `prototype`), `label` (1 to 80 chars), `type` (`boolean`, `choice`, `number`, `string`), optional `caption` (1 to 200 chars), `choices` (1 to 20 strings, 1 to 80 chars, required for `choice`), optional `default` matching `type` and `choices`. |
| `timeoutMs` | No | Integer subprocess per-call timeout in milliseconds (500 to 60000, default 10000). |

## Capabilities and enums

| Capability | What it allows |
| --- | --- |
| `actions` | Propose card-gated actions (`actions.propose`), submit proactive cards (`host.submitCard`), and execute once on owner approval (`actions.execute`). |
| `annotations` | Attach and remove read-time entity annotations via `host.setAnnotation` and `host.deleteAnnotation`. |
| `events` | Receive domain notifications (`events.notify` or `onEvent`). |
| `payments` | Supply a payments backend (`payments.between`, `payments.readSync`). |
| `source` | Ingest records as a data source (`source.sync`, `source.newest`, or in-process `read`). |
| `todoList` | Accepted in the manifest, but does not register a to-do list backend yet. |
| `tools` | Expose read-only MCP tools prefixed `<plugin_id>_` (hyphens become underscores) (`tools.call`). |

- Memory read scopes (`permissions.memoryRead`): `chat`, `day`, `matters`, `messages`, `observations`, `people`, `places`.
- Source kinds (`source.kind`): `chat`, `mail`, `own_writing`, `photos`.
- Holding nouns (`source.holding.noun`): `calls`, `commits`, `conversations`, `events`, `items`, `messages`, `notes`, `photos`, `readings`, `tasks`.
- Domain events (`events`): `day.closed`, `draft.created`, `exchange.settled`, `message.received`.
- Annotation entity kinds (`entity.kind`): `chat`, `day`, `draft`, `matter`, `message`, `person` (`day` is accepted on write but not projected on any read surface yet).
- Annotation tones (`tone`): `caution`, `info`, `neutral`, `warning` (default `neutral`).

## Subprocess protocol (Life to plugin)

Subprocess plugins read newline-delimited JSON-RPC 2.0 requests from `stdin` and write newline-delimited JSON-RPC 2.0 responses to `stdout` (`stderr` is ignored, `cwd` is the plugin folder, stdout buffer cap is 16 MiB). The environment contains only `MODEL_ENV`, `LIFE_PLUGIN_ID`, `LIFE_PLUGIN_DATA_DIR` (omitted when `permissions.dataDir` is `false`), and keys listed in `permissions.secrets` (filled from stored plugin secrets when unset in the host environment).

### `initialize`

- Params: `{ id: string, dataDir: string | null, settings: Record<string, boolean | number | string> }` (`dataDir` is `null` when `permissions.dataDir` is `false`).
- Result: `{ id, name, source?, tools?, actions?, payments? }`, where `id` matches `manifest.id` and `name` is a non-empty string.

Field shapes inside the `initialize` result:

| Field | Shape and limits |
| --- | --- |
| `tools` | Array of `{ name, description, input? }`. `name` matches `/^[a-z][a-z0-9_]{0,39}$/`, `description` is 1 to 600 chars, `input` maps param names (`/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/`, excluding reserved JS keys) to `{ type: "boolean" \| "number" \| "string", description? (1 to 200 chars), optional? }`. |
| `actions` | Array of up to 20 items using the same metadata shape as `tools`. |
| `source` | `{ label (1 to 80 chars), kind, integration, appearance?, events?, holding?, newest? }`. `integration` is `{ privacy: string, requirements: Requirement[], value: { ask: string, answer: string } }`. `appearance` is `{ accent?: "#RRGGBB" \| { light, dark }, symbol? (1 to 64 chars) }`. `newest` may be `true` or an initial `Newest` object to enable `source.newest`. |
| `payments` | `{ integration }` using the same `IntegrationTerms` object as `source.integration`. |

### Capability methods

| Method | Params | Result |
| --- | --- | --- |
| `tools.call` | `{ name: string, args: Record<string, unknown> }` | `string \| object \| array \| null` (`PluginToolAnswer`). |
| `actions.propose` | `{ name: string, args: Record<string, unknown> }` | `{ title (1 to 120 chars), summary (1 to 600 chars), details? (1 to 2000 chars), confirmLabel? (1 to 60 chars), payload? (JSON object <= 16 KiB) }`. |
| `actions.execute` | `{ name: string, payload: Record<string, unknown> }` | `string \| object \| array \| null`. Called strictly once after the owner approves the bound card over `/mcp`. |
| `source.sync` | Omitted | `SourceEvent[]` or `{ events?: SourceEvent[], holding?: { count, earliest, noun } \| null }`. |
| `source.newest` | Omitted | `{ at: string \| null, parts?: { at: string, label: string }[] }` (ISO 8601 datetimes with offset). |
| `payments.between` | `{ from: "YYYY-MM-DD", to: "YYYY-MM-DD" }` (inclusive) | `Payment[]` (fields below). |
| `payments.readSync` | Omitted | `{ okAt: string \| null, error: string \| null }` (`okAt` is ISO 8601 with offset or `null`). |
| `events.notify` | `{ type, at, entityId, summary?, meta? }` | Any JSON value (Life awaits the JSON-RPC reply and ignores its value). |

Record shapes validated at the boundary:

- `SourceEvent` (strict object): required `id` (string), `source` (must equal `plugin.id`), `chat` (string), `sender` (string), `fromMe` (boolean), `at` (ISO 8601 datetime with offset), `text` (string); optional `chatName`, `deleted`, `files`, `until`, `recipients`, `account`, `bulk`, `marked`, `transaction`, `isReaction`, `reaction`, `phoneCall`, `photo`, `sendId`.
- `Payment`: required `id` (string), `date` (`YYYY-MM-DD`), `paidAt` (ISO 8601 datetime with offset or `null`), `amount` (signed number, negative is money out), `currency` (string), `eur` (number), `merchant` (string), `category` (string or `null`), `note` (string or `null`), `spending` (boolean); optional `account` (string or `null`, redacted and clipped to 40 chars).
- `events.notify` metadata: `message.received` passes `meta: { chat, source }`; `exchange.settled` passes `meta: { option, via }` and `summary`.

## Host reverse-RPC calls (plugin to Life)

Subprocess plugins can send JSON-RPC 2.0 requests back to Life over stdout and read replies from stdin (at most 4 concurrent in-flight calls per plugin). In-process (`entry`) modules do not have a reverse-RPC channel.

| Method | Required declaration | Params | Result |
| --- | --- | --- | --- |
| `host.memoryRead` | Scope in `permissions.memoryRead` | `{ scope, query? }` | Scope-specific JSON or `null` (serialized response <= 64 KiB). |
| `host.submitCard` | `actions` capability and declared action name | `{ action, title (1 to 80), body? (1 to 1200), params? (object <= 16 KiB), approveLabel? (1 to 40), dismissLabel? (1 to 40) }` | `{ id: string, ok: true }`. Rate limit: 5 cards per 10 minutes. Does not call `actions.propose`. |
| `host.setAnnotation` | `annotations` capability (`actions` also needed if `action` is set) | `{ entity: { kind, id (1 to 200) }, label (1 to 48), tone?, symbol? (1 to 64), detail? (1 to 4000), action?: { action (1 to 80), label (1 to 32), params? (object <= 16 KiB) } }` | `{ annotation, ok: true }` (host stamps `pluginId`; max 1000 per plugin, LRU evicted). |
| `host.deleteAnnotation` | `annotations` capability | `{ entity: { kind, id (1 to 200) } }` | `{ deleted: boolean, ok: true }`. |

`host.memoryRead` query options by scope:

| Scope | Query fields | Result |
| --- | --- | --- |
| `chat` | Required `chat` (chat ref), optional `limit` (default 30, max 100) | `{ chat, name, source, isGroup, messages }` or `null`. Enforces hidden rules and `_chats`. |
| `messages` | Optional `chat`, `source`, `limit` (default 20, max 50) | Array of `{ id, chat, source, sender, fromMe, at, text, deleted? }`. Enforces hidden rules and `_chats`. |
| `day` | Optional `date` (`YYYY-MM-DD`, default today), `view` (`"summary"` or `"full"`, default `"summary"`) | Day read object. |
| `matters` | Optional `limit` (default 20, max 50) | Open matters array (`{ id, goal, lifecycle, lastEventAt, title?, openedAt?, nextStep? }`). |
| `observations` | `id` (single lookup) or optional `date` (`YYYY-MM-DD`, default today) and `limit` (default 20, max 50) | Single observation or array of `{ id, date, type, text, when? }`. |
| `people` | Optional `name` (case-insensitive substring), `limit` (default 50, max 200) | Array of `{ id, name, relation? }`. |
| `places` | Optional `at`, `from`, `to`, `place`, `latitude`, `longitude`, `radiusM` (defaults `at` to today if no `at`, `place`, or coordinates are given) | Formatted places string. |

### Host error codes

| Code | Meaning |
| --- | --- |
| `-32000` | Too many concurrent host requests (more than 4 in flight). |
| `-32002` | Host reader or card submitter is unavailable in this process (for example in the search worker). |
| `-32003` | Permission denied: undeclared `memoryRead` scope, chat outside `_chats`, or undeclared `actions` / `annotations` capability. |
| `-32004` | Limit exceeded: `host.memoryRead` response over 64 KiB, `host.submitCard` over 5 cards per 10 minutes, or annotation storage failure. |
| `-32601` | Unknown `host.*` method name. |
| `-32602` | Invalid params: schema validation failed, `query.chat` missing for `chat`, or unknown action name. |
| `-32603` | Unexpected internal host error. |

## In-process (`entry`) module contract and example

An in-process plugin exports a `LifePlugin` object as `default` or named `plugin`: `{ id, name, source?, tools?, actions?, payments?, onEvent? }`. It may also export `configure({ dataDir, settings })`, which Life calls after validation and before registering capabilities. In-process plugins run directly inside Life's process without environment scrubbing, `permissions.secrets` injection, or `host.*` reverse-RPC calls.

Manifest (`plugin.json`):

```json
{
  "capabilities": [
    "tools"
  ],
  "entry": "./index.ts",
  "id": "hello-esm",
  "name": "Hello ESM",
  "permissions": {
    "dataDir": false
  }
}
```

Module (`index.ts`):

```ts
let greeting = "hello";

export function configure({
  settings,
}: {
  dataDir: string;
  settings: Record<string, unknown>;
}) {
  if (typeof settings.greeting === "string" && settings.greeting.length > 0) {
    greeting = settings.greeting;
  }
}

export default {
  id: "hello-esm",
  name: "Hello ESM",
  tools: [
    {
      description: "Return a greeting.",
      name: "greet",
      async run() {
        return { greeting };
      },
    },
  ],
};
```

## Subprocess (`command`) minimal example

Manifest (`plugin.json`):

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

Stdio JSON-RPC server (`server.ts`):

```ts
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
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
    return;
  }
  process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "method not found" } }) + "\n"
  );
});
```

## Install and test an example

Test a plugin folder against an isolated temporary state folder before installing it into a live instance:

```bash
STATE_DIR="$(mktemp -d)"
LIFE_STATE_DIR="$STATE_DIR" bun life plugin install ./hello-example --yes
LIFE_STATE_DIR="$STATE_DIR" bun life plugin status
LIFE_STATE_DIR="$STATE_DIR" bun life plugin remove hello-example --purge-data
```

When installing into a running Life instance, restart Life after installing, approving, disabling, or changing manifest settings or secrets so running services load the new state. For a complete multi-capability example (`source`, `tools`, `actions`, `settings`, `secrets`), see [`examples/plugins/github`](https://github.com/eric-edouard/life/tree/main/examples/plugins/github).

## Privacy and security

- Reads: Only memory scopes declared in `permissions.memoryRead` over `host.memoryRead`, plus any files the plugin reads as the owner's OS user.
- Stored: Plugin code lives in `$LIFE_STATE_DIR/plugins/<id>/`; plugin data, settings and annotations live in `$LIFE_STATE_DIR/plugin-data/<id>/`; secrets live in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` (mode 0700/0600, excluded from exports and backups).
- Leaves the computer: Whatever the plugin sends over the network. `permissions.network` is informational metadata and is not enforced by the OS.
- Who approves: `bun life plugin install` and `enable` send an approval card unless `--yes` is passed, though a valid folder placed directly in `$LIFE_STATE_DIR/plugins/` can run at the next startup without a card. The owner approves each action card once over `/mcp`, and a connected assistant with owner access can answer these cards in the owner's name.
- Turn it off: Run `bun life plugin disable <id>` or `bun life plugin remove <id> --purge-data`, then restart Life.
- Limits: Plugins run as the owner's OS user with no OS sandbox, including tools declared as reads. Built-in sources, built-in MCP tools and duplicate payments backend ids cannot be overwritten.

How it works: [Plugin system](../how-its-built/agents/plugins.md). Owner guide: [Install a plugin](../devices-and-connections/install-a-plugin.md).

Next: [Memory files](memory-files.md).
