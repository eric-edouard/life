---
title: Plugin API
description: Plugin manifest, JSON-RPC methods, host calls, error codes and minimal examples. Generated from code.
---

A Life plugin is a local folder under `$LIFE_STATE_DIR/plugins/<id>/` with a `plugin.json` manifest and an optional stdio JSON-RPC 2.0 subprocess (`command`). Life checks for changes every three seconds and never fetches plugins over the network.

## Manifest (`plugin.json`)

Every plugin declares `id` (matching its folder name and runtime `id`), `name`, a non-empty `capabilities` list, and at least one of `command` or `chat`.

| Field | Required | Format and limits |
| --- | --- | --- |
| `id` | Yes | Matches `^[a-z0-9][a-z0-9-]{0,39}$` (1 to 40 chars). Cannot match a built-in source name on install. |
| `name` | Yes | Display name, 1 to 80 characters. |
| `description` | No | Plain one-line description shown in Settings, 1 to 300 characters. |
| `appearance` | No | Optional visual icon and colour (`{ symbol? (1 to 64 chars), accent?: "#RRGGBB" \| { light, dark } }`) used in Settings and the live voice key. |
| `chat` | Without a command | HTTPS `url`, `secret` from `permissions.secrets`, initial `model` and optional fixed `request` fields. See [Side chat](../how-its-built/agents/plugins.md#a-separate-chat). |
| `command` | Without chat | Non-empty argv array for a stdio JSON-RPC 2.0 subprocess, such as `["bun", "server.ts"]`. Path-qualified `command[0]` must stay inside the plugin folder; bare names resolve via `PATH`. |
| `capabilities` | Yes | 1 to 10 values. Life refuses plugins without it and refuses registrations outside this list; `host.submitCard`, `host.setAnnotation`, `host.deleteAnnotation` and `host.setPillBlock` always require their capability to be listed. `live_voice` must be the sole capability and cannot declare `events` or `permissions.memoryRead`. |
| `events` | No | Up to 4 subscribed domain events: `day.closed`, `draft.created`, `exchange.settled`, `message.received`. |
| `permissions` | No | Optional `dataDir` (boolean, default `true`), `memoryRead` (up to 10 scopes), `network` (up to 20 strings, 1 to 120 chars each, informational only), and `secrets` (up to 20 keys matching `^[A-Z][A-Z0-9_]{0,63}$`). |
| `settings` | No | Up to 20 unique fields: `key` matching `/^[a-z][a-zA-Z0-9_]{0,39}$/` (excluding `__proto__`, `constructor`, `prototype`), `label` (1 to 80 chars), `type` (`boolean`, `choice`, `number`, `string`, or `voice` on `live_voice` plugins only), optional `caption` (1 to 200 chars), `choices` (1 to 20 strings, 1 to 80 chars, required for `choice`), optional `default` matching `type` and `choices`. |
| `timeoutMs` | No | Integer subprocess per-call timeout in milliseconds (500 to 60000, default 10000). |

## Capabilities and enums

| Capability | What it allows |
| --- | --- |
| `actions` | Propose card-gated actions (`actions.propose`), submit proactive cards (`host.submitCard`), and execute once on owner approval (`actions.execute`). |
| `annotations` | Attach and remove read-time entity annotations via `host.setAnnotation` and `host.deleteAnnotation`. |
| `chat` | Offer a separate chat using the model host in the manifest. |
| `events` | Receive domain notifications (`events.notify`). |
| `live_voice` | Provide a two-way spoken conversation with Life (`liveVoice.start`, `liveVoice.hear`, `liveVoice.read`, `liveVoice.context`, `liveVoice.end`, `liveVoice.voices`, `liveVoice.sample`). Cannot be combined with other capabilities, `events`, or `permissions.memoryRead`. |
| `payments` | Supply payments when exactly one provider is registered (`payments.between`, `payments.readSync`). |
| `pill` | Publish one small declarative status block in the open top pill (`host.setPillBlock`). |
| `source` | Ingest records as a data source (`source.sync`, `source.newest`). |
| `tools` | Expose read-only MCP tools prefixed `<plugin_id>_` (hyphens become underscores) (`tools.call`). |

- Memory read scopes (`permissions.memoryRead`): `chat`, `day`, `matters`, `messages`, `observations`, `people`, `places`.
- Source kinds (`source.kind`): `chat`, `mail`, `own_writing`, `photos`.
- Holding nouns (`source.holding.noun`): `calls`, `commits`, `conversations`, `events`, `items`, `messages`, `notes`, `photos`, `readings`, `tasks`.
- Domain events (`events`): `day.closed`, `draft.created`, `exchange.settled`, `message.received`.
- Annotation entity kinds (`entity.kind`): `chat`, `draft`, `matter`, `message`, `person`.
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

### Live voice protocol (`live_voice`)

The plugin loader never starts a `live_voice` plugin. Instead, Life's HTTP gateway spawns one subprocess per conversation when a paired phone or Mac app opens `GET /live-voice/conversation` over the Mac link, and stops it when the conversation ends. Only one `live_voice` plugin may be enabled at a time, and only one conversation may run at a time (a new conversation ends the previous one with reason `replaced`). `liveVoice.voices` and `liveVoice.sample` each run in their own short-lived subprocess that closes immediately after the reply. Audio (`pcm`) is base64-encoded signed 16-bit little-endian mono PCM: 16 kHz from Life to the plugin (`liveVoice.hear`), 24 kHz from the plugin to Life (`liveVoice.sound`), at most 64 KiB decoded per message.

| Direction | Message | Meaning and limits |
| --- | --- | --- |
| Life asks | `liveVoice.start` `{ conversation, instructions, greets }` | Starts the provider session. Returns `{ speed }` (`0.7` to `1.5`, applied by the phone or Mac during playback) once ready to listen. Timeout: 14 s. |
| Life tells | `liveVoice.hear` `{ conversation, pcm }` | Notification (no `id`). 16 kHz mono PCM from the owner's microphone. Stdin write bounded at 2 s; stalling ends the conversation (`failed`). |
| Life tells | `liveVoice.read` `{ conversation, text }` | Notification (no `id`). Words typed by the owner while the conversation is active. Stdin write bounded at 2 s. |
| Life tells | `liveVoice.context` `{ conversation, text }` | Notification (no `id`). Plain text of what was asked, answered or posted in the Life chat since the conversation began. Give it to the model as background; it must not make the voice speak. |
| Life tells | `liveVoice.end` `{ conversation }` | Notification (no `id`). Close the provider connection immediately. |
| Plugin tells | `liveVoice.sound` `{ conversation, pcm }` | Notification (no `id`). 24 kHz mono PCM to play, at most 64 KiB decoded. |
| Plugin tells | `liveVoice.heard` `{ conversation, text }` | Notification (no `id`). Whole transcript of the owner's words so far this turn (max 8,000 chars). |
| Plugin tells | `liveVoice.said` `{ conversation, text }` | Notification (no `id`). Whole transcript of the voice's words so far this turn (max 8,000 chars). |
| Plugin tells | `liveVoice.exchanged` `{ conversation, heard, said }` | Notification (no `id`). At the end of a turn the voice answered without `host.askLife`: the owner's words and what was spoken (each 1 to 8,000 chars, at most 200 a conversation). Life shows it in the Life chat as answered by the voice. Leave out questions sent to Life, the telling of its answers, and the goodbye. |
| Plugin tells | `liveVoice.interrupted` `{ conversation }` | Notification (no `id`). The owner spoke over the voice; clients drop unplayed audio. |
| Plugin tells | `liveVoice.ended` `{ conversation, reason?, message? }` | Notification (no `id`). Ends the conversation (`reason`: `"goodbye"`, `"provider"`, or `"failed"`, default `"provider"`; optional user-facing `message` up to 1,000 chars). After 10 s of work, any reason but `"goodbye"`, and a crash, make Life start the plugin again for the same call, with the latest exchanges in `instructions`. |
| Plugin asks | `host.askLife` `{ conversation?, words, reading? }` | Sends `words`, the transcript of what the owner said, to Life's main session (`input: "live"`), with `reading`, what the voice understood, as data (up to 8,000 chars each), and returns `{ text }` or `{ error }`. Allowed only inside an open conversation (max 3 concurrent, separate from the 4-call host limit; refused after end and from all other plugins with `-32003`). |
| Plugin asks | `host.lookUpName` `{ conversation?, name }` | Returns `{ names }`: up to 5 known people, organizations and projects that sound like `name` (1 to 100 chars), nearest first, or none. Answered in code, without the main session. Life gives no other names: never hint a transcriber with a list, which it can return as the owner's words. Allowed only inside an open conversation (`-32003` otherwise). |
| Life asks | `liveVoice.voices` `{}` | Returns `{ voices: [{ id, name, detail?, language?, gender?, pitch?, place?, age? }] }` (up to 5,000 items). `name` titles the row: the voice's own name, or how it sounds. `language` is BCP 47 (`fr-CA`); leave it out for a voice that speaks any language. `gender` is `female`, `male` or `neutral`, `pitch` is `low`, `medium` or `high`. The app filters on these. Timeout: 15 s. |
| Life asks | `liveVoice.sample` `{ voice }` | Returns `{ pcm, sampleRate? }` (24 kHz mono PCM by default) or `{ wav }` (base64 RIFF/WAVE, max 4 MiB). Life serves it as `audio/wav`. Timeout: 15 s. |

Route-visible behavior and ending reasons:

- Gateway routes (paired phone or Mac app over the Mac link only): `GET /live-voice` (`204` or `{ id, name, appearance? }`), `GET /live-voice/conversation?greets=&resume=` (`resume`: the conversation a client lost its connection to; the same client gets it back within 60 seconds, else a new one, and never another client's; NDJSON stream: `ready`, `alive` every 5 s, `heard`, `said`, `sound`, `interrupted`, `asked`, `step`, `answered`, `ended`), `POST /live-voice/input` (`{ conversation, n, pcm?, text? }` returning `200 { taken: "taken" | "repeated" }` or `409` once ended; muted clients post an empty heartbeat every 3 s), `POST /live-voice/screen` (`{ conversation, screen }`, `204` or `409`; the app's open screen as refs, added to the next asks and never given to the plugin), `POST /live-voice/end` (`204`), `GET /live-voice/voices`, and `GET /live-voice/voices/:id/sample` (`audio/wav`).
- Ending reasons on `ended`: `owner` (client ended, disconnected, or signed out), `goodbye` (plugin ended after goodbye), `quiet` (10 s with no input post, or 5 minutes with no spoken/typed words and no ask in flight), `replaced` (another conversation opened), `off` (plugin disabled, removed, or replaced during the conversation; checked every 1 s), `provider` (upstream closed), `failed` (plugin crashed, hung, or stalled stdin).
- A setting changed during an open conversation leaves it running and takes effect on the next conversation. An ask already sent to Life continues and lands in the Life chat even if the voice conversation ends.
- Words sent through `host.askLife` run with `input: "live"`: outgoing message cards always wait for the owner's Send, and typed-only guards stay closed.
- See [`examples/plugins/gemini-live`](https://github.com/eric-edouard/life/tree/main/examples/plugins/gemini-live) for a complete zero-dependency Bun implementation.

Minimal `live_voice` manifest (`plugin.json`):

```json
{
  "appearance": {
    "accent": "#8AB4F8",
    "symbol": "wave"
  },
  "capabilities": [
    "live_voice"
  ],
  "command": [
    "bun",
    "server.ts"
  ],
  "description": "Talk with Life out loud.",
  "id": "voice-example",
  "name": "Voice example",
  "permissions": {
    "dataDir": false,
    "secrets": [
      "VOICE_API_KEY"
    ]
  },
  "settings": [
    {
      "default": "default",
      "key": "voice",
      "label": "Voice",
      "type": "voice"
    }
  ]
}
```

Record shapes validated at the boundary:

- `SourceEvent` (strict object): required `id` (string), `source` (must equal `plugin.id`), `chat` (string), `sender` (string), `fromMe` (boolean), `at` (ISO 8601 datetime with offset), `text` (string); optional `chatName`, `deleted`, `files`, `until`, `recipients`, `account`, `bulk`, `marked`, `transaction`, `isReaction`, `reaction`, `phoneCall`, `photo`, `sendId`.
- `Payment`: required `id` (string), `date` (`YYYY-MM-DD`), `paidAt` (ISO 8601 datetime with offset or `null`), `amount` (signed number, negative is money out), `currency` (string), `eur` (number), `merchant` (string), `category` (string or `null`), `note` (string or `null`), `spending` (boolean); optional `account` (string or `null`, redacted and clipped to 40 chars).
- `events.notify` metadata: `message.received` passes `meta: { chat, source }`; `exchange.settled` passes `meta: { option, via }` and `summary`.

## Host reverse-RPC calls (plugin to Life)

Subprocess plugins can send JSON-RPC 2.0 requests back to Life over stdout and read replies from stdin (at most 4 concurrent in-flight calls per plugin).

| Method | Required declaration | Params | Result |
| --- | --- | --- | --- |
| `host.memoryRead` | Scope in `permissions.memoryRead` | `{ scope, query? }` | Scope-specific JSON or `null` (serialized response <= 64 KiB). |
| `host.submitCard` | `actions` capability and declared action name | `{ action, title (1 to 80), body? (1 to 1200), params? (object <= 16 KiB), approveLabel? (1 to 40), dismissLabel? (1 to 40) }` | `{ id: string, ok: true }`. Rate limit: 5 cards per 10 minutes. Does not call `actions.propose`. |
| `host.setAnnotation` | `annotations` capability (`actions` also needed if `action` is set) | `{ entity: { kind, id (1 to 200) }, label (1 to 48), tone?, symbol? (1 to 64), detail? (1 to 4000), action?: { action (1 to 80), label (1 to 32), params? (object <= 16 KiB) } }` | `{ annotation, ok: true }` (host stamps `pluginId`; max 1000 per plugin, LRU evicted). |
| `host.deleteAnnotation` | `annotations` capability | `{ entity: { kind, id (1 to 200) } }` | `{ deleted: boolean, ok: true }`. |
| `host.setPillBlock` | `pill` capability (`chat` also needed if `action: "openChat"`) | `{ block: { headline (1 to 48, single line), detail? (1 to 100, single line), accent?, progress? (0 to 1), action?: "openChat" } \| null }` | `{ ok: true }` (kept in memory; up to 3 active plugin blocks returned in `read_agent_work`). |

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

Life reloads approved installs, settings and secrets automatically. Disabling or replacing a plugin blocks its next call. For a complete multi-capability example (`source`, `tools`, `actions`, `settings`, `secrets`), see [`examples/plugins/github`](https://github.com/eric-edouard/life/tree/main/examples/plugins/github).

## Privacy and security

- Reads: Only memory scopes declared in `permissions.memoryRead` over `host.memoryRead`, plus any files the plugin reads as the owner's OS user.
- Stored: Plugin code lives in `$LIFE_STATE_DIR/plugins/<id>/`; plugin data, settings and annotations live in `$LIFE_STATE_DIR/plugin-data/<id>/`; secrets live in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` (mode 0700/0600, excluded from exports and backups).
- Leaves the computer: Whatever the plugin sends over the network. `permissions.network` is informational metadata and is not enforced by the OS.
- Who approves: `bun life plugin install` and `enable` send an approval card unless `--yes` is passed, though a valid folder placed directly in `$LIFE_STATE_DIR/plugins/` can run at the next startup without a card. The owner answers approval cards and action cards in the Life app on a phone or Mac. A connected assistant cannot answer them.
- Turn it off: Run `bun life plugin disable <id>` or `bun life plugin remove <id> --purge-data`, and Life blocks the next call.
- Limits: Plugins run as the owner's OS user with no OS sandbox, including tools declared as reads. Built-in sources, built-in MCP tools and duplicate payments backend ids cannot be overwritten.

How it works: [Plugin system](../how-its-built/agents/plugins.md). Owner guide: [Install a plugin](../devices-and-connections/install-a-plugin.md).

Next: [Memory files](memory-files.md).
