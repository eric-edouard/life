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
const {
  PluginCapability,
  PluginDomainEventType,
  PluginMemoryScope,
  PluginSourceKindSchema,
} = await import("../../apps/server/src/plugins/contract.ts");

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
    "description: Which tools exist, and which ones can write? Generated from code.",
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

  const capDesc: Record<(typeof capabilities)[number], string> = {
    actions:
      "Propose card-gated actions (`actions.propose`) and execute them once on owner approval (`actions.execute`).",
    annotations:
      "Attach and remove read-time badges on entities via `host.setAnnotation` and `host.deleteAnnotation`.",
    events: "Receive domain notifications (`events.notify` or `onEvent`).",
    payments:
      "Supply a payments backend (`payments.between`, `payments.readSync`).",
    source:
      "Ingest records as a data source (`source.sync`, `source.newest`, `read`).",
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
    "description: How do I build a plugin, and what can it declare and call? Generated from code.",
    "---",
    "",
    "A Life plugin is a local folder under `$LIFE_STATE_DIR/plugins/<id>/` with a `plugin.json` manifest and either an in-process ES module (`entry`) or an out-of-process JSON-RPC 2.0 stdio command (`command`). Life loads enabled plugins at startup and never fetches plugins over the network.",
    "",
    "## Manifest (`plugin.json`)",
    "",
    "Every plugin declares `id` (matching its folder name), `name` (1 to 80 characters), and exactly one of `entry` or `command`.",
    "",
    "| Field | Required | Meaning |",
    "| --- | --- | --- |",
    "| `id` | Yes | Plugin identifier. Must match the folder name and runtime `plugin.id`. |",
    "| `name` | Yes | Display name (1 to 80 characters). |",
    "| `entry` | One of `entry` or `command` | Relative path to an in-process ES module exporting `default` or `plugin`. |",
    '| `command` | One of `entry` or `command` | Command argv for a stdio JSON-RPC 2.0 subprocess, such as `["bun", "server.ts"]`. |',
    "| `capabilities` | No | Up to 10 declared capabilities. If present, Life checks registrations against it; omitting it does not restrict file or network access. |",
    `| \`events\` | No | Up to 4 subscribed domain events: ${backticks(events)}. |`,
    "| `permissions` | No | Object with optional `dataDir` (boolean), `memoryRead` (up to 10 scopes), `network` (informational host list, not OS-enforced), and `secrets` (up to 20 uppercase env var names). |",
    "| `settings` | No | Up to 20 declarative fields (`key`, `label`, `type` in `boolean`, `choice`, `number`, `string`, optional `caption`, `choices`, `default`). Choice fields need at least one choice, keys must be unique, and defaults must match their type. |",
    "| `timeoutMs` | No | Subprocess per-call timeout in milliseconds (500 to 60000, default 10000). |",
    "",
    "## Capabilities and scopes",
    "",
    "| Capability | What it allows |",
    "| --- | --- |",
    ...capabilities.map((c) => `| \`${c}\` | ${capDesc[c]} |`),
    "",
    `- **Memory read scopes (\`permissions.memoryRead\`):** ${backticks(scopes)}.`,
    `- **Source kinds (\`source.kind\`):** ${backticks(sourceKinds)}.`,
    `- **Domain events (\`events\`):** ${backticks(events)}.`,
    "",
    "## What a plugin can call on Life",
    "",
    "Subprocess plugins call the host over bidirectional stdio JSON-RPC 2.0 (at most 4 concurrent reverse-RPC calls).",
    "",
    "| Method | Required declaration | Limit |",
    "| --- | --- | --- |",
    "| `host.memoryRead` | Scope listed in `permissions.memoryRead` | Response capped at 64 KiB; `chat` and `messages` respect per-plugin `allowedChats`. |",
    "| `host.submitCard` | `actions` capability and a declared action name | Max 5 cards per 10 minutes; params capped at 16 KiB. |",
    "| `host.setAnnotation` | `annotations` capability (`actions` also needed if `action` is set) | Max 1000 stored annotations per plugin. |",
    "| `host.deleteAnnotation` | `annotations` capability | Removes one entity annotation owned by the plugin. |",
    "",
    "## What Life calls on a subprocess plugin",
    "",
    "Life sends `initialize` at startup with resolved settings, then invokes methods matching declared capabilities: `source.sync`, `source.newest`, `tools.call`, `actions.propose`, `actions.execute`, `payments.between`, `payments.readSync`, and `events.notify`. Subprocesses receive only the base model environment, declared `permissions.secrets`, `LIFE_PLUGIN_ID`, and `LIFE_PLUGIN_DATA_DIR` (omitted when `permissions.dataDir` is `false`).",
    "",
    "## Minimal example",
    "",
    "A minimal subprocess plugin declaring one read-only tool (`plugin.json`):",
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
    "Its stdio JSON-RPC server (`server.ts`):",
    "",
    "```ts",
    'import { createInterface } from "node:readline";',
    "",
    "const rl = createInterface({ input: process.stdin });",
    'rl.on("line", (line) => {',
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
    "  }",
    "});",
    "```",
    "",
    "## Privacy and security",
    "",
    "- Reads: Only memory scopes declared in `permissions.memoryRead`, plus any files the plugin process reads as your user.",
    "- Stored: Plugin code lives in `$LIFE_STATE_DIR/plugins/<id>/`; plugin data, settings and annotations live in `$LIFE_STATE_DIR/plugin-data/<id>/`.",
    "- Leaves your computer: Whatever the plugin sends over the network. `permissions.network` is informational metadata and is not enforced by the OS.",
    "- Who approves: The install command asks for approval unless you pass `--yes`, though a valid folder placed directly in `$LIFE_STATE_DIR/plugins/` can run at the next startup without a card. You approve each `actions.execute` card once, and a connected assistant can answer these cards in your name.",
    "- Turn it off: Run `bun life plugin disable <id>` or remove it with `bun life plugin remove <id> --purge-data`.",
    "- Limits: Plugins run as your computer user with no OS sandbox, including tools declared as reads. Built-in sources and built-in MCP tools cannot be overwritten.",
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
    "description: Where are the interactive maps and the 35 step-by-step mechanism pages?",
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
