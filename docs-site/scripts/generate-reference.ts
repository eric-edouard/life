#!/usr/bin/env bun
// Generates Life's reference docs from live server definitions and floorplan/how/*.json.
// Usage: bun scripts/generate-reference.ts [--check]
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

process.env.NODE_ENV = "test";

const SCRIPT_DIR = import.meta.dirname;
const SITE_DIR = resolve(SCRIPT_DIR, "..");
const REPO_DIR = resolve(SITE_DIR, "..");
const REF_DIR = join(SITE_DIR, "src", "content", "docs", "reference");
const HOW_SRC = join(REPO_DIR, "floorplan", "how");
const HOW_OUT = join(REF_DIR, "how-it-works");
const MAPS_BASE = "https://eric-edouard.github.io/life";

const { CONNECTOR_TOOLS } =
  await import("../../apps/server/src/host/http/mcp.ts");
const { PLUGIN_ID_PATTERN, PLUGIN_SECRET_KEY_PATTERN } =
  await import("../../apps/server/src/core/plugin-id.ts");
const {
  HoldingSchema,
  PluginCapability,
  PluginDomainEventType,
  PluginMemoryScope,
  PluginSourceKindSchema,
} = await import("../../apps/server/src/plugins/contract.ts");
const { EntityRefKindSchema, PluginAnnotationToneSchema } =
  await import("../../apps/server/src/wire/plugin-annotation.ts");

const TOOL_GROUPS = [
  "Search and read",
  "Matters and to-dos",
  "Messages",
  "Settings and devices",
  "Agents",
  "Life apps only",
] as const;

const ToolDescriptionsSchema = z.record(
  z.string(),
  z.object({ group: z.enum(TOOL_GROUPS), summary: z.string() })
);
const HowGroupSchema = z.object({
  id: z.string(),
  label: z.string(),
  pages: z.array(z.string()),
});
const HowStepSchema = z.object({
  details: z.string(),
  id: z.string(),
  label: z.string(),
  runs: z.string(),
  see: z.string().optional(),
  summary: z.string(),
});
const HowPageSchema = z.object({
  aside: z.array(z.string()).optional(),
  details: z.string(),
  id: z.string(),
  label: z.string(),
  numbers: z.boolean().optional(),
  steps: z.array(HowStepSchema),
  summary: z.string(),
  walk: z.array(z.object({ note: z.string(), step: z.string() })),
});

type HowGroup = z.infer<typeof HowGroupSchema>;
type HowStep = z.infer<typeof HowStepSchema>;
type HowPage = z.infer<typeof HowPageSchema>;

const PLACE_LABEL: Record<string, string> = {
  computer: "Computer",
  github: "GitHub",
  outside: "Outside service",
  owner: "You",
  pendant: "Pendant",
  phone: "Phone",
  stored: "Stored on your computer",
  voice: "Voice server",
};

const escCell = (text: string) =>
  text.replaceAll("|", "\\|").replaceAll(/\s+/g, " ").trim();
const yamlStr = (text: string) => JSON.stringify(text);

// Explicit wording rule: omit allmodels.io from ai-models.json (public docs only mention it on what-leaves-your-computer.md).
function cleanFloorplanText(id: string, text: string): string {
  if (id !== "ai-models") return text.trim();
  return text
    .replaceAll(", or OpenRouter or allmodels.io", ", or OpenRouter")
    .replaceAll(", OpenRouter or allmodels.io", " or OpenRouter")
    .replaceAll("OpenRouter and allmodels.io", "OpenRouter")
    .replaceAll(/[^.\n]*allmodels\.io[^.\n]*\.\s*/g, "")
    .replaceAll(
      "OpenRouter run no model themselves.",
      "OpenRouter runs no model itself."
    )
    .replaceAll(
      "OpenRouter have no such window.",
      "OpenRouter has no such window."
    )
    .replaceAll(/[ \t]+\n/g, "\n")
    .replaceAll(/  +/g, " ")
    .trim();
}

function accessLabel(access: string): string {
  return access === "read" ? "Reads" : "Writes";
}

function callersLabel(tool: {
  isHisOnly?: boolean;
  name: string;
  ownerAppOnly?: string;
}): string {
  if (tool.ownerAppOnly === "phone") return "Life phone app only";
  if (tool.ownerAppOnly === "phoneOrMac" || tool.name === "revoke_paired_app")
    return "Life apps only";
  if (tool.isHisOnly === true) return "Owner's assistant, Life apps";
  return "Owner's assistant, registered agent, Life apps";
}

function generateMcpTools(): string {
  const descriptions = new Map(
    Object.entries(
      ToolDescriptionsSchema.parse(
        JSON.parse(
          readFileSync(join(SCRIPT_DIR, "mcp-tool-descriptions.json"), "utf8")
        )
      )
    )
  );
  const liveNames = new Set(CONNECTOR_TOOLS.map((t) => t.name));
  const missing = CONNECTOR_TOOLS.filter((t) => !descriptions.has(t.name)).map(
    (t) => t.name
  );
  const extra = [...descriptions.keys()].filter((name) => !liveNames.has(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `mcp-tool-descriptions.json mismatch. Missing: [${missing.join(", ")}]. Extra: [${extra.join(", ")}].`
    );
  }

  const byGroup = new Map<string, string[]>(TOOL_GROUPS.map((g) => [g, []]));
  for (const t of CONNECTOR_TOOLS) {
    const doc = descriptions.get(t.name);
    if (doc === undefined) continue;
    const rows = byGroup.get(doc.group);
    if (rows === undefined)
      throw new Error(`Unknown tool group "${doc.group}" for ${t.name}`);
    rows.push(
      `| \`${t.name}\` | ${escCell(doc.summary)} | ${accessLabel(t.access)} | ${callersLabel(t)} |`
    );
  }

  const sections: string[] = [];
  for (const group of TOOL_GROUPS) {
    const rows = byGroup.get(group) ?? [];
    if (rows.length === 0) continue;
    sections.push(
      `## ${group}`,
      "",
      "| Tool | What it does | Access | Who may call it |",
      "| --- | --- | --- | --- |",
      ...rows,
      ""
    );
  }

  return [
    "---",
    "title: MCP tools",
    "description: Life’s MCP tools and their read or write access. Generated from code.",
    "---",
    "",
    "An assistant connected with owner access, such as ChatGPT or Claude, counts as you: it can read your memory, change settings, answer cards, and use `ask_life` to start agents or send a message in your name. It cannot call the tools under Life apps only, or approve unlocking, administrator commands or website sign-ins. See [Agent limits and approvals](../privacy-and-security/agent-limits-and-approvals.md).",
    "",
    `Life defines ${CONNECTOR_TOOLS.length} built-in connector tools on \`/mcp\`; your pairing and enabled sources determine which are available, and "registered agent" here means an app paired as an agent (Life's own workers have separate role limits).`,
    "",
    ...sections,
    "## Events and plugin tools",
    "",
    "- The connector also registers the MCP Events extension (`events/list`, `events/poll`, `events/stream`) for clients that support it. Clients that do not can call `read_events_since_cursor`.",
    "- Enabled plugins can add read-only tools and card-gated action proposals prefixed `<plugin_id>_` (hyphens in the plugin ID become underscores). They cannot shadow built-in tools, and tools declared as reads still run with your computer user's permissions.",
    "",
    "Next: [Plugin API](plugin-api.md).",
    "",
  ].join("\n");
}

function generatePluginApi(): string {
  const capabilities = PluginCapability.options;
  const scopes = PluginMemoryScope.options;
  const events = PluginDomainEventType.options;
  const sourceKinds = PluginSourceKindSchema.options;
  const holdingNouns = HoldingSchema.shape.noun.options;
  const entityKinds = EntityRefKindSchema.options;
  const annotationTones = PluginAnnotationToneSchema.options;

  const capDesc: Record<(typeof capabilities)[number], string> = {
    actions:
      "Propose card-gated actions (`actions.propose`), submit proactive cards (`host.submitCard`), and execute once on owner approval (`actions.execute`).",
    annotations:
      "Attach and remove read-time entity annotations via `host.setAnnotation` and `host.deleteAnnotation`.",
    events: "Receive domain notifications (`events.notify` or `onEvent`).",
    payments:
      "Supply a payments backend (`payments.between`, `payments.readSync`).",
    source:
      "Ingest records as a data source (`source.sync`, `source.newest`, or in-process `read`).",
    todoList:
      "Accepted in the manifest, but does not register a to-do list backend yet.",
    tools:
      "Expose read-only MCP tools prefixed `<plugin_id>_` (hyphens become underscores) (`tools.call`).",
  };
  const backticks = (items: readonly string[]) =>
    items.map((item) => `\`${item}\``).join(", ");

  return [
    "---",
    "title: Plugin API",
    "description: Plugin manifest, JSON-RPC methods, host calls, error codes and minimal examples. Generated from code.",
    "---",
    "",
    "A Life plugin is a local folder under `$LIFE_STATE_DIR/plugins/<id>/` with a `plugin.json` manifest and either an in-process ES module (`entry`) or a stdio JSON-RPC 2.0 subprocess (`command`). Life loads enabled plugins once at startup and never fetches plugins over the network.",
    "",
    "## Manifest (`plugin.json`)",
    "",
    "Every plugin declares `id` (matching its folder name and runtime `id`), `name`, and exactly one of `entry` or `command`.",
    "",
    "| Field | Required | Format and limits |",
    "| --- | --- | --- |",
    `| \`id\` | Yes | Matches \`${PLUGIN_ID_PATTERN.source}\` (1 to 40 chars). Cannot match a built-in source name on install. |`,
    "| `name` | Yes | Display name, 1 to 80 characters. |",
    "| `entry` | One of `entry` or `command` | Relative path to an in-process ES module exporting `default` or `plugin` (confined inside the plugin folder). |",
    '| `command` | One of `entry` or `command` | Non-empty argv array for a stdio JSON-RPC 2.0 subprocess, such as `["bun", "server.ts"]`. Path-qualified `command[0]` must stay inside the plugin folder; bare names resolve via `PATH`. |',
    "| `capabilities` | No | Up to 10 values. When present, Life refuses registrations outside this list; `host.submitCard`, `host.setAnnotation` and `host.deleteAnnotation` always require their capability to be listed. |",
    `| \`events\` | No | Up to 4 subscribed domain events: ${backticks(events)}. |`,
    `| \`permissions\` | No | Optional \`dataDir\` (boolean, default \`true\`), \`memoryRead\` (up to 10 scopes), \`network\` (up to 20 strings, 1 to 120 chars each, informational only), and \`secrets\` (up to 20 keys matching \`${PLUGIN_SECRET_KEY_PATTERN.source}\`). |`,
    "| `settings` | No | Up to 20 unique fields: `key` matching `/^[a-z][a-zA-Z0-9_]{0,39}$/` (excluding `__proto__`, `constructor`, `prototype`), `label` (1 to 80 chars), `type` (`boolean`, `choice`, `number`, `string`), optional `caption` (1 to 200 chars), `choices` (1 to 20 strings, 1 to 80 chars, required for `choice`), optional `default` matching `type` and `choices`. |",
    "| `timeoutMs` | No | Integer subprocess per-call timeout in milliseconds (500 to 60000, default 10000). |",
    "",
    "## Capabilities and enums",
    "",
    "| Capability | What it allows |",
    "| --- | --- |",
    ...capabilities.map((c) => `| \`${c}\` | ${capDesc[c]} |`),
    "",
    `- Memory read scopes (\`permissions.memoryRead\`): ${backticks(scopes)}.`,
    `- Source kinds (\`source.kind\`): ${backticks(sourceKinds)}.`,
    `- Holding nouns (\`source.holding.noun\`): ${backticks(holdingNouns)}.`,
    `- Domain events (\`events\`): ${backticks(events)}.`,
    `- Annotation entity kinds (\`entity.kind\`): ${backticks(entityKinds)} (\`day\` is accepted on write but not projected on any read surface yet).`,
    `- Annotation tones (\`tone\`): ${backticks(annotationTones)} (default \`neutral\`).`,
    "",
    "## Subprocess protocol (Life to plugin)",
    "",
    "Subprocess plugins read newline-delimited JSON-RPC 2.0 requests from `stdin` and write newline-delimited JSON-RPC 2.0 responses to `stdout` (`stderr` is ignored, `cwd` is the plugin folder, stdout buffer cap is 16 MiB). The environment contains only `MODEL_ENV`, `LIFE_PLUGIN_ID`, `LIFE_PLUGIN_DATA_DIR` (omitted when `permissions.dataDir` is `false`), and keys listed in `permissions.secrets` (filled from stored plugin secrets when unset in the host environment).",
    "",
    "### `initialize`",
    "",
    "- Params: `{ id: string, dataDir: string | null, settings: Record<string, boolean | number | string> }` (`dataDir` is `null` when `permissions.dataDir` is `false`).",
    "- Result: `{ id, name, source?, tools?, actions?, payments? }`, where `id` matches `manifest.id` and `name` is a non-empty string.",
    "",
    "Field shapes inside the `initialize` result:",
    "",
    "| Field | Shape and limits |",
    "| --- | --- |",
    '| `tools` | Array of `{ name, description, input? }`. `name` matches `/^[a-z][a-z0-9_]{0,39}$/`, `description` is 1 to 600 chars, `input` maps param names (`/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/`, excluding reserved JS keys) to `{ type: "boolean" \\| "number" \\| "string", description? (1 to 200 chars), optional? }`. |',
    "| `actions` | Array of up to 20 items using the same metadata shape as `tools`. |",
    '| `source` | `{ label (1 to 80 chars), kind, integration, appearance?, events?, holding?, newest? }`. `integration` is `{ privacy: string, requirements: Requirement[], value: { ask: string, answer: string } }`. `appearance` is `{ accent?: "#RRGGBB" \\| { light, dark }, symbol? (1 to 64 chars) }`. `newest` may be `true` or an initial `Newest` object to enable `source.newest`. |',
    "| `payments` | `{ integration }` using the same `IntegrationTerms` object as `source.integration`. |",
    "",
    "### Capability methods",
    "",
    "| Method | Params | Result |",
    "| --- | --- | --- |",
    "| `tools.call` | `{ name: string, args: Record<string, unknown> }` | `string \\| object \\| array \\| null` (`PluginToolAnswer`). |",
    "| `actions.propose` | `{ name: string, args: Record<string, unknown> }` | `{ title (1 to 120 chars), summary (1 to 600 chars), details? (1 to 2000 chars), confirmLabel? (1 to 60 chars), payload? (JSON object <= 16 KiB) }`. |",
    "| `actions.execute` | `{ name: string, payload: Record<string, unknown> }` | `string \\| object \\| array \\| null`. Called strictly once after the owner approves the bound card over `/mcp`. |",
    "| `source.sync` | Omitted | `SourceEvent[]` or `{ events?: SourceEvent[], holding?: { count, earliest, noun } \\| null }`. |",
    "| `source.newest` | Omitted | `{ at: string \\| null, parts?: { at: string, label: string }[] }` (ISO 8601 datetimes with offset). |",
    '| `payments.between` | `{ from: "YYYY-MM-DD", to: "YYYY-MM-DD" }` (inclusive) | `Payment[]` (fields below). |',
    "| `payments.readSync` | Omitted | `{ okAt: string \\| null, error: string \\| null }` (`okAt` is ISO 8601 with offset or `null`). |",
    "| `events.notify` | `{ type, at, entityId, summary?, meta? }` | Any JSON value (Life awaits the JSON-RPC reply and ignores its value). |",
    "",
    "Record shapes validated at the boundary:",
    "",
    "- `SourceEvent` (strict object): required `id` (string), `source` (must equal `plugin.id`), `chat` (string), `sender` (string), `fromMe` (boolean), `at` (ISO 8601 datetime with offset), `text` (string); optional `chatName`, `deleted`, `files`, `until`, `recipients`, `account`, `bulk`, `marked`, `transaction`, `isReaction`, `reaction`, `phoneCall`, `photo`, `sendId`.",
    "- `Payment`: required `id` (string), `date` (`YYYY-MM-DD`), `paidAt` (ISO 8601 datetime with offset or `null`), `amount` (signed number, negative is money out), `currency` (string), `eur` (number), `merchant` (string), `category` (string or `null`), `note` (string or `null`), `spending` (boolean); optional `account` (string or `null`, redacted and clipped to 40 chars).",
    "- `events.notify` metadata: `message.received` passes `meta: { chat, source }`; `exchange.settled` passes `meta: { option, via }` and `summary`.",
    "",
    "## Host reverse-RPC calls (plugin to Life)",
    "",
    "Subprocess plugins can send JSON-RPC 2.0 requests back to Life over stdout and read replies from stdin (at most 4 concurrent in-flight calls per plugin). In-process (`entry`) modules do not have a reverse-RPC channel.",
    "",
    "| Method | Required declaration | Params | Result |",
    "| --- | --- | --- | --- |",
    "| `host.memoryRead` | Scope in `permissions.memoryRead` | `{ scope, query? }` | Scope-specific JSON or `null` (serialized response <= 64 KiB). |",
    "| `host.submitCard` | `actions` capability and declared action name | `{ action, title (1 to 80), body? (1 to 1200), params? (object <= 16 KiB), approveLabel? (1 to 40), dismissLabel? (1 to 40) }` | `{ id: string, ok: true }`. Rate limit: 5 cards per 10 minutes. Does not call `actions.propose`. |",
    "| `host.setAnnotation` | `annotations` capability (`actions` also needed if `action` is set) | `{ entity: { kind, id (1 to 200) }, label (1 to 48), tone?, symbol? (1 to 64), detail? (1 to 4000), action?: { action (1 to 80), label (1 to 32), params? (object <= 16 KiB) } }` | `{ annotation, ok: true }` (host stamps `pluginId`; max 1000 per plugin, LRU evicted). |",
    "| `host.deleteAnnotation` | `annotations` capability | `{ entity: { kind, id (1 to 200) } }` | `{ deleted: boolean, ok: true }`. |",
    "",
    "`host.memoryRead` query options by scope:",
    "",
    "| Scope | Query fields | Result |",
    "| --- | --- | --- |",
    "| `chat` | Required `chat` (chat ref), optional `limit` (default 30, max 100) | `{ chat, name, source, isGroup, messages }` or `null`. Enforces hidden rules and `_chats`. |",
    "| `messages` | Optional `chat`, `source`, `limit` (default 20, max 50) | Array of `{ id, chat, source, sender, fromMe, at, text, deleted? }`. Enforces hidden rules and `_chats`. |",
    '| `day` | Optional `date` (`YYYY-MM-DD`, default today), `view` (`"summary"` or `"full"`, default `"summary"`) | Day read object. |',
    "| `matters` | Optional `limit` (default 20, max 50) | Open matters array (`{ id, goal, lifecycle, lastEventAt, title?, openedAt?, nextStep? }`). |",
    "| `observations` | `id` (single lookup) or optional `date` (`YYYY-MM-DD`, default today) and `limit` (default 20, max 50) | Single observation or array of `{ id, date, type, text, when? }`. |",
    "| `people` | Optional `name` (case-insensitive substring), `limit` (default 50, max 200) | Array of `{ id, name, relation? }`. |",
    "| `places` | Optional `at`, `from`, `to`, `place`, `latitude`, `longitude`, `radiusM` (defaults `at` to today if no `at`, `place`, or coordinates are given) | Formatted places string. |",
    "",
    "### Host error codes",
    "",
    "| Code | Meaning |",
    "| --- | --- |",
    "| `-32000` | Too many concurrent host requests (more than 4 in flight). |",
    "| `-32002` | Host reader or card submitter is unavailable in this process (for example in the search worker). |",
    "| `-32003` | Permission denied: undeclared `memoryRead` scope, chat outside `_chats`, or undeclared `actions` / `annotations` capability. |",
    "| `-32004` | Limit exceeded: `host.memoryRead` response over 64 KiB, `host.submitCard` over 5 cards per 10 minutes, or annotation storage failure. |",
    "| `-32601` | Unknown `host.*` method name. |",
    "| `-32602` | Invalid params: schema validation failed, `query.chat` missing for `chat`, or unknown action name. |",
    "| `-32603` | Unexpected internal host error. |",
    "",
    "## In-process (`entry`) module contract and example",
    "",
    "An in-process plugin exports a `LifePlugin` object as `default` or named `plugin`: `{ id, name, source?, tools?, actions?, payments?, onEvent? }`. It may also export `configure({ dataDir, settings })`, which Life calls after validation and before registering capabilities. In-process plugins run directly inside Life's process without environment scrubbing, `permissions.secrets` injection, or `host.*` reverse-RPC calls.",
    "",
    "Manifest (`plugin.json`):",
    "",
    "```json",
    JSON.stringify(
      {
        capabilities: ["tools"],
        entry: "./index.ts",
        id: "hello-esm",
        name: "Hello ESM",
        permissions: { dataDir: false },
      },
      null,
      2
    ),
    "```",
    "",
    "Module (`index.ts`):",
    "",
    "```ts",
    'let greeting = "hello";',
    "",
    "export function configure({",
    "  settings,",
    "}: {",
    "  dataDir: string;",
    "  settings: Record<string, unknown>;",
    "}) {",
    '  if (typeof settings.greeting === "string" && settings.greeting.length > 0) {',
    "    greeting = settings.greeting;",
    "  }",
    "}",
    "",
    "export default {",
    '  id: "hello-esm",',
    '  name: "Hello ESM",',
    "  tools: [",
    "    {",
    '      description: "Return a greeting.",',
    '      name: "greet",',
    "      async run() {",
    "        return { greeting };",
    "      },",
    "    },",
    "  ],",
    "};",
    "```",
    "",
    "## Subprocess (`command`) minimal example",
    "",
    "Manifest (`plugin.json`):",
    "",
    "```json",
    JSON.stringify(
      {
        capabilities: ["tools"],
        command: ["bun", "server.ts"],
        id: "hello-example",
        name: "Hello example",
        permissions: { dataDir: false },
      },
      null,
      2
    ),
    "```",
    "",
    "Stdio JSON-RPC server (`server.ts`):",
    "",
    "```ts",
    'import { createInterface } from "node:readline";',
    "",
    "const rl = createInterface({ input: process.stdin });",
    'rl.on("line", (line) => {',
    "  if (!line.trim()) return;",
    "  const req = JSON.parse(line);",
    '  if (req.method === "initialize") {',
    "    const result = {",
    '      id: "hello-example",',
    '      name: "Hello example",',
    '      tools: [{ name: "ping", description: "Return an OK status." }],',
    "    };",
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");',
    "    return;",
    "  }",
    '  if (req.method === "tools.call" && req.params?.name === "ping") {',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } }) + "\\n");',
    "    return;",
    "  }",
    "  process.stdout.write(",
    '    JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "method not found" } }) + "\\n"',
    "  );",
    "});",
    "```",
    "",
    "## Install and test an example",
    "",
    "Test a plugin folder against an isolated temporary state folder before installing it into a live instance:",
    "",
    "```bash",
    'STATE_DIR="$(mktemp -d)"',
    'LIFE_STATE_DIR="$STATE_DIR" bun life plugin install ./hello-example --yes',
    'LIFE_STATE_DIR="$STATE_DIR" bun life plugin status',
    'LIFE_STATE_DIR="$STATE_DIR" bun life plugin remove hello-example --purge-data',
    "```",
    "",
    "When installing into a running Life instance, restart Life after installing, approving, disabling, or changing manifest settings or secrets so running services load the new state. For a complete multi-capability example (`source`, `tools`, `actions`, `settings`, `secrets`), see [`examples/plugins/github`](https://github.com/eric-edouard/life/tree/main/examples/plugins/github).",
    "",
    "## Privacy and security",
    "",
    "- Reads: Only memory scopes declared in `permissions.memoryRead` over `host.memoryRead`, plus any files the plugin reads as the owner's OS user.",
    "- Stored: Plugin code lives in `$LIFE_STATE_DIR/plugins/<id>/`; plugin data, settings and annotations live in `$LIFE_STATE_DIR/plugin-data/<id>/`; secrets live in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` (mode 0700/0600, excluded from exports and backups).",
    "- Leaves the computer: Whatever the plugin sends over the network. `permissions.network` is informational metadata and is not enforced by the OS.",
    "- Who approves: `bun life plugin install` and `enable` send an approval card unless `--yes` is passed, though a valid folder placed directly in `$LIFE_STATE_DIR/plugins/` can run at the next startup without a card. The owner approves each action card once over `/mcp`, and a connected assistant with owner access can answer these cards in the owner's name.",
    "- Turn it off: Run `bun life plugin disable <id>` or `bun life plugin remove <id> --purge-data`, then restart Life.",
    "- Limits: Plugins run as the owner's OS user with no OS sandbox, including tools declared as reads. Built-in sources, built-in MCP tools and duplicate payments backend ids cannot be overwritten.",
    "",
    "How it works: [Plugin system](../how-its-built/agents/plugins.md). Owner guide: [Install a plugin](../devices-and-connections/install-a-plugin.md).",
    "",
    "Next: [Memory files](memory-files.md).",
    "",
  ].join("\n");
}

// The page whose privacy card covers each mechanism. A mechanism without one fails the build.
const PRIVACY_PAGE: Record<string, string> = {
  "agent-limits": "privacy-and-security/agent-limits-and-approvals",
  "agent-work": "agents-and-ai/agents",
  "ai-models": "agents-and-ai/ai-models-and-spending",
  answer: "ask-life/ask-a-question",
  "approved-send": "messaging/approve-and-send-a-message",
  "assistant-access": "devices-and-connections/connect-chatgpt-or-claude",
  attention: "matters-and-plans/matters",
  backups: "maintenance/back-up-and-restore",
  "calendar-plans": "matters-and-plans/to-dos-reminders-and-calendar",
  "chat-files": "messaging/read-and-reply",
  deletion: "memory/correct-hide-or-delete",
  dictation: "ask-life/hey-life-and-dictation",
  facts: "how-its-built/memory/a-day-becomes-memory",
  "hey-life": "ask-life/hey-life-and-dictation",
  history: "sources/history-and-imports",
  identity: "memory/people-and-organizations",
  "keep-running": "get-started/install-on-mac",
  matters: "matters-and-plans/matters",
  "messages-in": "messaging/connect-a-network",
  "notification-privacy": "matters-and-plans/notifications",
  "notification-timing": "matters-and-plans/notifications",
  pages: "how-its-built/memory/a-day-becomes-memory",
  "pendant-link": "voice-and-recordings/set-up-a-pendant",
  "private-connection": "devices-and-connections/pair-or-remove-a-device",
  "published-pages": "agents-and-ai/publish-a-web-page",
  releases: "maintenance/updates",
  "screen-control": "control-your-computer/screen-and-clipboard",
  "screen-words": "sources/screen-time-and-screen-words",
  security: "privacy-and-security/overview",
  speakers: "voice-and-recordings/transcription-and-speakers",
  "to-do-list": "matters-and-plans/to-dos-reminders-and-calendar",
  transcription: "voice-and-recordings/transcription-and-speakers",
  updates: "maintenance/updates",
  "website-sign-in": "agents-and-ai/website-sign-in",
  "writing-style": "messaging/writing-style-and-translation",
};

function privacyLinkFor(id: string): string {
  const path = PRIVACY_PAGE[id];
  if (path === undefined)
    throw new Error(`${id} needs a privacy page in PRIVACY_PAGE`);
  const text = readFileSync(join(REF_DIR, "..", `${path}.md`), "utf8");
  const title = /^title: (.+)$/m.exec(text)?.[1];
  const hasCard = text.includes("\n## Privacy and security\n");
  if (
    title === undefined ||
    !(hasCard || path.startsWith("privacy-and-security/"))
  )
    throw new Error(`${path} has no privacy card for ${id}`);
  return `Privacy and security: [${title}](../../${path}.md${hasCard ? "#privacy-and-security" : ""}).`;
}

function mapUrlFor(id: string): string {
  return `${MAPS_BASE}/how.html#tour=0&v=${encodeURIComponent(`n:${id}`)}`;
}

function generateMechanismPage(
  page: HowPage,
  labels: Map<string, string>
): string {
  const aside = new Set(page.aside);
  const stepsById = new Map(
    page.steps
      .filter((s) => !(page.id === "ai-models" && s.id === "allmodels"))
      .map((s) => [s.id, s])
  );
  const mainIds =
    page.numbers === false
      ? [...stepsById.keys()]
      : [
          ...new Set(
            page.walk
              .map((w) => w.step)
              .filter((id) => !aside.has(id) && stepsById.has(id))
          ),
        ];
  const mainSet = new Set(mainIds);
  const extraIds = [...stepsById.keys()].filter((id) => !mainSet.has(id));

  const renderStep = (step: HowStep, index?: number) => {
    const place = PLACE_LABEL[step.runs] ?? step.runs;
    const prefix =
      index === undefined
        ? `- **${step.label}**`
        : `${index}. **${step.label}**`;
    const body = cleanFloorplanText(page.id, step.details);
    const seeLabel = step.see === undefined ? undefined : labels.get(step.see);
    const see =
      step.see !== undefined && seeLabel !== undefined
        ? ` See [${seeLabel}](${step.see}.md).`
        : "";
    return `${prefix} (${place}): ${cleanFloorplanText(page.id, step.summary)}\n\n   ${body.replaceAll("\n\n", "\n\n   ")}${see}`;
  };

  const mainSteps = mainIds
    .map((id) => stepsById.get(id))
    .filter((step): step is HowStep => step !== undefined);
  const extraSteps = extraIds
    .map((id) => stepsById.get(id))
    .filter((step): step is HowStep => step !== undefined);

  const lines = [
    "---",
    `title: ${yamlStr(page.label)}`,
    `description: ${yamlStr(cleanFloorplanText(page.id, page.summary))}`,
    "---",
    "",
    cleanFloorplanText(page.id, page.summary),
    "",
    cleanFloorplanText(page.id, page.details),
    "",
    `[Open this mechanism on the interactive map](${mapUrlFor(page.id)}).`,
    "",
    "## Steps",
    "",
    ...mainSteps.flatMap((step, i) => [renderStep(step, i + 1), ""]),
  ];

  if (extraSteps.length > 0) {
    lines.push("## Other paths", "");
    for (const step of extraSteps) {
      lines.push(renderStep(step), "");
    }
  }

  lines.push(
    privacyLinkFor(page.id),
    "",
    "Next: [How it works and maps](../how-it-works-and-maps.md).",
    ""
  );
  return lines.join("\n");
}

function generateHowIndex(
  groups: HowGroup[],
  pages: Map<string, HowPage>
): string {
  const lines = [
    "---",
    "title: How it works and maps",
    "description: Links to the interactive maps and the 35 mechanism pages.",
    "---",
    "",
    `Life publishes three interactive maps and ${pages.size} step-by-step mechanism pages generated from the same data.`,
    "",
    "## Interactive maps",
    "",
    `- [Product map](${MAPS_BASE}/product.html): what Life can do.`,
    `- [Technical map](${MAPS_BASE}/technical.html): the parts of the code and how they connect.`,
    `- [How it works map](${MAPS_BASE}/how.html): all ${pages.size} mechanisms as interactive diagrams.`,
    "",
    "## Mechanisms",
    "",
  ];

  for (const group of groups) {
    lines.push(
      `### ${group.label}`,
      "",
      "| Mechanism | What it explains | Map |",
      "| --- | --- | --- |"
    );
    for (const id of group.pages) {
      const page = pages.get(id);
      if (!page) continue;
      const summary = escCell(cleanFloorplanText(id, page.summary));
      lines.push(
        `| [${page.label}](how-it-works/${id}.md) | ${summary} | [Interactive map](${mapUrlFor(id)}) |`
      );
    }
    lines.push("");
  }

  lines.push("Next: [MCP tools](mcp-tools.md).", "");
  return lines.join("\n");
}

const groups = z
  .array(HowGroupSchema)
  .parse(JSON.parse(readFileSync(join(HOW_SRC, "groups.json"), "utf8")));
const pages = new Map<string, HowPage>();
const labels = new Map<string, string>();
for (const group of groups) {
  for (const id of group.pages) {
    const page = HowPageSchema.parse(
      JSON.parse(readFileSync(join(HOW_SRC, `${id}.json`), "utf8"))
    );
    pages.set(id, page);
    labels.set(id, page.label);
  }
}

const outputs = new Map<string, string>([
  [join(REF_DIR, "mcp-tools.md"), generateMcpTools()],
  [join(REF_DIR, "plugin-api.md"), generatePluginApi()],
  [join(REF_DIR, "how-it-works-and-maps.md"), generateHowIndex(groups, pages)],
]);
for (const [id, page] of pages) {
  outputs.set(join(HOW_OUT, `${id}.md`), generateMechanismPage(page, labels));
}

const checkMode = process.argv.includes("--check");
if (checkMode) {
  const diffs: string[] = [];
  for (const [file, expected] of outputs) {
    const actual = existsSync(file) ? readFileSync(file, "utf8") : null;
    if (actual !== expected) diffs.push(file);
  }
  if (existsSync(HOW_OUT)) {
    for (const entry of readdirSync(HOW_OUT)) {
      const full = join(HOW_OUT, entry);
      if (entry.endsWith(".md") && !outputs.has(full))
        diffs.push(`extra:${full}`);
    }
  }
  if (diffs.length > 0) {
    process.stderr.write(
      `Generated reference docs are out of date:\n${diffs.join("\n")}\n`
    );
    process.exit(1);
  }
  process.stdout.write(
    `OK: ${outputs.size} generated reference pages are up to date.\n`
  );
} else {
  for (const [file, content] of outputs) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  process.stdout.write(`Generated ${outputs.size} reference pages.\n`);
}
