// Offline experiment runner for the matter observer "tools" arm: offers the observer's exact read-only lookups
// as tools (in-process for OpenRouter, loopback MCP for Claude/Codex) with all built-in tools disabled, then
// returns the same final JSON answer for production `observeMatter` validation. Never ships in product code.
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { cliEnv } from "@life/server/src/core/cli-env";
import { sameSecret } from "@life/server/src/core/hash";
import { real } from "@life/server/src/core/paths";
import {
  APP_FOLDERS,
  isAppState,
  isOwnLife,
  isPathInAppMachineDir,
  isPathInAppState,
} from "@life/server/src/core/platform";
import { readOpenRouterKey } from "@life/server/src/core/secret";
import type { OpenRouterSpeed } from "@life/server/src/core/settings";
import { OpenRouterSpeed as OpenRouterSpeedSchema } from "@life/server/src/core/settings";
import { MAX_READS } from "@life/server/src/memory/observer/matter-observer";
import type { RoundNotes } from "@life/server/src/memory/observer/matter-observer-actions";
import type { ObserverReaders } from "@life/server/src/memory/observer/matter-observer-readers";
import { runRead } from "@life/server/src/memory/observer/matter-observer-readers";
import { lookUpMatters } from "@life/server/src/memory/observer/matter-observer-views";
import type {
  ObserverReadResult,
  ReadRequest,
} from "@life/server/src/memory/observer/matter-reread";
import { ReadRequest as ReadRequestSchema } from "@life/server/src/memory/observer/matter-reread";
import type { Llm, Tokens } from "@life/server/src/models/contract/model-call";
import {
  add,
  extractJson,
  failureOf,
  NONE,
} from "@life/server/src/models/contract/model-call";
import {
  DYNAMIC_OPENROUTER_HOST,
  routesOf,
} from "@life/server/src/models/providers/api-routes";
import {
  claudeEnvOf,
  claudeProgram,
  claudeTokens,
  readClaudeLoginDir,
} from "@life/server/src/models/providers/claude";
import { runModelCli } from "@life/server/src/models/providers/cli-engines";
import { CODEX_HOME } from "@life/server/src/models/providers/codex/codex";
import { withCodexCatalog } from "@life/server/src/models/providers/codex/codex-catalog";
import { resolveManagedCodex } from "@life/server/src/models/providers/codex/codex-component";
import {
  codexMemoryArgsOf,
  codexTokens,
} from "@life/server/src/models/providers/codex/codex-verify";
import {
  openRouterLimits,
  providerOfHosts,
  readOpenRouterRoute,
} from "@life/server/src/models/providers/openrouter-catalog";
import type { MatterNow } from "@life/server/src/records/matter-event";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/** Same total byte ceiling as 12 JSON unit reads (`MAX_READS * UNIT_READ_CHARS`). */
export const MAX_TOTAL_READ_BYTES = MAX_READS * 100_000;
const DEFAULT_CALL_TIMEOUT_MS = 10 * 60_000;
const OPENROUTER_COMPLETIONS_URL =
  "https://openrouter.ai/api/v1/chat/completions";

export const OBSERVER_TOOL_NAMES = [
  "read_unit",
  "read_search",
  "read_payments",
  "read_appointments",
  "read_matter",
  "read_skill",
] as const;
export type ObserverToolName = (typeof OBSERVER_TOOL_NAMES)[number];

/** Fail closed whenever owner data or state resolves to the live Life installation. */
export function assertNotLiveDirs(ownerDataDir: string, stateDir: string) {
  const realData = real(ownerDataDir);
  const realState = real(stateDir);
  const liveData = [APP_FOLDERS.data, join(homedir(), "Life")].map(real);
  if (
    isOwnLife(ownerDataDir) ||
    liveData.includes(realData) ||
    isPathInAppMachineDir(ownerDataDir)
  ) {
    throw new Error(
      `Refusing to run against live OWNER_DATA_DIR (${ownerDataDir}): point LIFE_OWNER_DATA_DIR at a scratch copy.`
    );
  }
  if (
    isAppState(stateDir) ||
    isPathInAppState(stateDir) ||
    isPathInAppMachineDir(stateDir) ||
    realState === real(APP_FOLDERS.state)
  ) {
    throw new Error(
      `Refusing to run against live LIFE_STATE_DIR (${stateDir}): point LIFE_STATE_DIR at a scratch folder.`
    );
  }
}

/**
 * Derives the "tools" arm system prompt from the exact production observer prompt by replacing only the
 * JSON read-request (`need`) instructions with tool-calling instructions.
 */
export function toolsPromptOf(baseSystem: string): string {
  const next = baseSystem
    .replace(
      "Return only JSON — either a bounded read request (`need`) to verify facts across channels, or final `actions` (`open`, `revise`, `closing`, `close`, `reopen`).",
      "Call the provided read-only tools (`read_unit`, `read_search`, `read_payments`, `read_appointments`, `read_matter`, `read_skill`) when you need to verify facts across channels, then return only JSON with your final `actions` (`open`, `revise`, `closing`, `close`, `reopen`)."
    )
    .replace(
      "When an item looks like an unhandled obligation or a closure clue, use `need`, while `roundsRemaining` is above 0, to verify across `search`, `unit`, `payments`, `appointments`, or `matter` before mutating. Never exceed `readsRemaining`.",
      `When an item looks like an unhandled obligation or a closure clue, call the read-only tools (\`read_search\`, \`read_unit\`, \`read_payments\`, \`read_appointments\`, or \`read_matter\`) to verify before mutating. You may make at most ${MAX_READS} reads in total.`
    )
    .replace(
      'While `roundsRemaining` is above 0, you may request `{ "kind": "skill", "id": "lsk_…" }` in `need` when an entry\'s situation clearly applies to this item or matter',
      "You may call `read_skill` with an `id` (`lsk_…`) when an entry's situation clearly applies to this item or matter"
    )
    .replace(
      /Option A — request more reads[\s\S]*?Option B — final actions \(empty array when nothing changes; omit `need`\)\./u,
      [
        "Read-only tools (call before returning final JSON; at most 12 reads total):",
        "- `read_unit`: `{ unitId, from?, to? }` (`from`/`to` optional `YYYY-MM-DD HH:MM` local time for a recording)",
        "- `read_search`: `{ query, from?, to? }` (`from`/`to` optional `YYYY-MM-DD`)",
        "- `read_payments`: `{ query?, from?, to? }`",
        "- `read_appointments`: `{}`",
        "- `read_matter`: `{ query?, person? }` (give `query`, `person`, or both)",
        "- `read_skill`: `{ id }` (only an `id` from `learnedSuggestions.index`)",
        "",
        "Final output — return ONLY a JSON object with `actions` (empty array when nothing changes).",
      ].join("\n")
    )
    .replace(
      "`need` first when the exact words are missing.",
      "call the read tools first when the exact words are missing."
    );
  if (next === baseSystem) {
    throw new Error(
      "toolsPromptOf could not find the observer read-request instructions to replace"
    );
  }
  return next;
}

const TOOL_KIND_MAP = new Map<string, ReadRequest["kind"]>([
  ["read_appointments", "appointments"],
  ["read_matter", "matter"],
  ["read_payments", "payments"],
  ["read_search", "search"],
  ["read_skill", "skill"],
  ["read_unit", "unit"],
]);

const reqKeyOf = (req: ReadRequest) => JSON.stringify(req);

export interface ReadToolExecutor {
  readonly bytesRead: number;
  call: (name: string, args: unknown) => Promise<string>;
  readonly cached: ReadonlyMap<string, ObserverReadResult>;
  readonly readsMade: number;
  readonly requests: readonly ReadRequest[];
  /** Wraps `readers` so `observeMatter`'s replay reuses the exact tool responses without double-reading. */
  replayReaders: () => ObserverReaders;
}

/**
 * Bounded read-only dispatcher shared by the in-process OpenRouter tool loop and the loopback MCP server.
 * Enforces `MAX_READS` and `MAX_TOTAL_READ_BYTES` and refuses any tool outside `OBSERVER_TOOL_NAMES`.
 */
export function createReadToolExecutor(params: {
  byId: Map<string, MatterNow>;
  lookup: readonly MatterNow[];
  maxReads?: number;
  maxTotalBytes?: number;
  readers: ObserverReaders;
  roundNotes?: RoundNotes;
  skill?: (id: string) => unknown;
}): ReadToolExecutor {
  const maxReads = params.maxReads ?? MAX_READS;
  const maxTotalBytes = params.maxTotalBytes ?? MAX_TOTAL_READ_BYTES;
  const requests: ReadRequest[] = [];
  const cached = new Map<string, ObserverReadResult>();
  let bytesRead = 0;

  const call = async (name: string, args: unknown): Promise<string> => {
    const kind = TOOL_KIND_MAP.get(name);
    if (kind === undefined) {
      throw new Error(`refused unknown tool: ${name}`);
    }
    if (requests.length >= maxReads) {
      return JSON.stringify({
        reason: "max_reads_exceeded",
        status: "unavailable",
      });
    }
    const obj =
      args !== null && typeof args === "object" && !Array.isArray(args)
        ? Object.fromEntries(Object.entries(args))
        : {};
    const parsed = ReadRequestSchema.safeParse({ ...obj, kind });
    if (!parsed.success) {
      return JSON.stringify({
        reason: "invalid_arguments",
        status: "unavailable",
      });
    }
    const req = parsed.data;
    const key = reqKeyOf(req);
    const result =
      cached.get(key) ??
      (req.kind === "matter"
        ? await lookUpMatters(
            req,
            params.lookup,
            params.byId,
            params.readers,
            params.roundNotes
          )
        : await runRead(req, params.readers, params.skill));
    requests.push(req);
    cached.set(key, result);

    const remaining = maxTotalBytes - bytesRead;
    if (remaining <= 0) {
      return JSON.stringify({
        reason: "read_byte_budget_exceeded",
        status: "unavailable",
      });
    }
    let text = JSON.stringify({
      payload: result.payload ?? null,
      status: result.status,
    });
    if (Buffer.byteLength(text, "utf8") > remaining) {
      const sliced = Buffer.from(text, "utf8")
        .subarray(0, Math.max(0, remaining - 32))
        .toString("utf8");
      text = JSON.stringify({
        payload: sliced,
        status: result.status,
        truncated: true,
      });
    }
    bytesRead += Buffer.byteLength(text, "utf8");
    return text;
  };

  const replayReaders = (): ObserverReaders => ({
    ...params.readers,
    appointments: () =>
      Promise.resolve(
        cached.get(reqKeyOf({ kind: "appointments" })) ??
          params.readers.appointments()
      ),
    payments: (req) =>
      Promise.resolve(
        cached.get(reqKeyOf(req)) ?? params.readers.payments(req)
      ),
    search: (req) =>
      Promise.resolve(cached.get(reqKeyOf(req)) ?? params.readers.search(req)),
    unit: (req) =>
      Promise.resolve(cached.get(reqKeyOf(req)) ?? params.readers.unit(req)),
  });

  return {
    get bytesRead() {
      return bytesRead;
    },
    call,
    cached,
    get readsMade() {
      return requests.length;
    },
    replayReaders,
    requests,
  };
}

/** OpenAI-compatible tool definitions for the OpenRouter in-process tool-calling loop. */
const fnTool = (
  name: ObserverToolName,
  description: string,
  properties: Record<string, { type: "string" }>,
  required?: readonly string[]
) => ({
  function: {
    description,
    name,
    parameters: {
      additionalProperties: false,
      properties,
      ...(required ? { required } : {}),
      type: "object",
    },
  },
  type: "function" as const,
});

export const OBSERVER_OPENAI_TOOLS = [
  fnTool(
    "read_unit",
    "Read a unit's lines (chat, mail, or voice recording). Optional from/to in local time (YYYY-MM-DD HH:MM).",
    {
      from: { type: "string" },
      to: { type: "string" },
      unitId: { type: "string" },
    },
    ["unitId"]
  ),
  fnTool(
    "read_search",
    "Search across memory channels for matching lines.",
    {
      from: { type: "string" },
      query: { type: "string" },
      to: { type: "string" },
    },
    ["query"]
  ),
  fnTool(
    "read_payments",
    "Read payments, optionally filtered by query or date window.",
    {
      from: { type: "string" },
      query: { type: "string" },
      to: { type: "string" },
    }
  ),
  fnTool("read_appointments", "Read stored appointments.", {}),
  fnTool("read_matter", "Look up existing matters by query and/or person.", {
    person: { type: "string" },
    query: { type: "string" },
  }),
  fnTool(
    "read_skill",
    "Read an optional learned suggestion by id from learnedSuggestions.index.",
    { id: { type: "string" } },
    ["id"]
  ),
] as const;

const READ_ONLY_ANNOTATIONS = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;

function buildObserverMcp(executor: ReadToolExecutor) {
  const mcp = new McpServer(
    { name: "observer-reads", version: "1.0.0" },
    { capabilities: { tools: { listChanged: false } } }
  );
  const run = async (name: ObserverToolName, args: unknown) => ({
    content: [{ text: await executor.call(name, args), type: "text" as const }],
  });
  mcp.registerTool(
    "read_unit",
    {
      annotations: READ_ONLY_ANNOTATIONS,
      description: "Read a unit's lines by unitId (optional from/to).",
      inputSchema: {
        from: z.string().optional(),
        to: z.string().optional(),
        unitId: z.string().min(1),
      },
    },
    (args) => run("read_unit", args)
  );
  mcp.registerTool(
    "read_search",
    {
      annotations: READ_ONLY_ANNOTATIONS,
      description: "Search across channels for matching lines.",
      inputSchema: {
        from: z.string().optional(),
        query: z.string().min(1),
        to: z.string().optional(),
      },
    },
    (args) => run("read_search", args)
  );
  mcp.registerTool(
    "read_payments",
    {
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Read payments, optionally filtered by query or date window.",
      inputSchema: {
        from: z.string().optional(),
        query: z.string().optional(),
        to: z.string().optional(),
      },
    },
    (args) => run("read_payments", args)
  );
  mcp.registerTool(
    "read_appointments",
    {
      annotations: READ_ONLY_ANNOTATIONS,
      description: "Read stored appointments.",
      inputSchema: {},
    },
    (args) => run("read_appointments", args)
  );
  mcp.registerTool(
    "read_matter",
    {
      annotations: READ_ONLY_ANNOTATIONS,
      description: "Look up existing matters by query and/or person.",
      inputSchema: {
        person: z.string().optional(),
        query: z.string().optional(),
      },
    },
    (args) => run("read_matter", args)
  );
  mcp.registerTool(
    "read_skill",
    {
      annotations: READ_ONLY_ANNOTATIONS,
      description: "Read an optional learned suggestion by id.",
      inputSchema: { id: z.string().min(1) },
    },
    (args) => run("read_skill", args)
  );
  return mcp;
}

/** Loopback-only HTTP MCP server exposing ONLY the 6 observer read tools behind a per-run Bearer token. */
export function startObserverMcpServer(executor: ReadToolExecutor) {
  const token = randomBytes(24).toString("hex");
  const handler = createMcpHandler(() => buildObserverMcp(executor));
  const server = Bun.serve({
    development: false,
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname !== "/mcp") {
        return new Response("not found", { status: 404 });
      }
      const auth = req.headers.get("authorization") ?? "";
      const prefix = "Bearer ";
      if (
        !auth.startsWith(prefix) ||
        !sameSecret(auth.slice(prefix.length), token)
      ) {
        return new Response("unauthorized", { status: 401 });
      }
      return handler.fetch(req);
    },
    hostname: "127.0.0.1",
    idleTimeout: 255,
    port: 0,
  });
  return {
    port: server.port ?? 0,
    stop: () => server.stop(true),
    token,
    url: `http://127.0.0.1:${server.port}/mcp`,
  };
}

export interface ToolsModelRun {
  answer: unknown;
  calls: number;
  tokens: Tokens;
}

const OpenRouterToolResponse = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z
            .array(
              z.object({
                function: z.object({
                  arguments: z.string(),
                  name: z.string(),
                }),
                id: z.string(),
                type: z.literal("function"),
              })
            )
            .optional(),
        }),
      })
    )
    .min(1),
  usage: z
    .object({
      completion_tokens: z.number().default(0),
      prompt_tokens: z.number().default(0),
      prompt_tokens_details: z
        .object({ cached_tokens: z.number().default(0) })
        .nullish(),
    })
    .nullish(),
});

async function runOpenRouterTools(opts: {
  executor: ReadToolExecutor;
  input: unknown;
  llm: Llm;
  maxCalls: number;
  system: string;
}): Promise<ToolsModelRun> {
  const key = readOpenRouterKey();
  if (key === undefined || key === "") {
    throw failureOf("no_key", "openrouter needs OPENROUTER_API_KEY");
  }
  const [route] = routesOf(opts.llm.model, opts.llm.engine);
  if (!route) {
    throw new Error(`no openrouter route in ${opts.llm.model}`);
  }
  const dynamic = route.host.startsWith(`${DYNAMIC_OPENROUTER_HOST}:`);
  const parsedSpeed = OpenRouterSpeedSchema.safeParse(
    route.host.slice(DYNAMIC_OPENROUTER_HOST.length + 1)
  );
  const speed: OpenRouterSpeed =
    dynamic && parsedSpeed.success ? parsedSpeed.data : "balanced";
  const decision = await readOpenRouterRoute(route.model, speed, {
    pin: dynamic ? undefined : route.host,
  });
  if (decision.pause !== undefined) {
    throw failureOf("model_paused", "OpenRouter route unavailable or paused");
  }
  const host: string | undefined = decision.hosts[0];
  if (host === undefined) {
    throw failureOf("model_paused", "OpenRouter route has no available host");
  }
  const provider = providerOfHosts([host], decision.provider.zdr === true);
  const effort = route.effort ?? opts.llm.effort;
  const messages: Record<string, unknown>[] = [
    { content: opts.system, role: "system" },
    { content: JSON.stringify(opts.input), role: "user" },
  ];
  let tokens: Tokens = NONE;
  let calls = 0;
  const limit = Math.max(1, opts.maxCalls);
  for (let turn = 0; turn < limit; turn += 1) {
    calls += 1;
    const isLast = turn === limit - 1;
    const res = await fetch(OPENROUTER_COMPLETIONS_URL, {
      body: JSON.stringify({
        max_tokens: openRouterLimits(route.model, 0, host).output,
        messages,
        model: route.model,
        provider,
        ...(effort !== undefined && effort !== ""
          ? { reasoning_effort: effort }
          : {}),
        stream: false,
        ...(isLast
          ? {}
          : { tool_choice: "auto", tools: OBSERVER_OPENAI_TOOLS }),
      }),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(DEFAULT_CALL_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw failureOf(`http_${res.status}`, `openrouter ${res.status}`);
    }
    const parsed = OpenRouterToolResponse.parse(await res.json());
    if (parsed.usage) {
      tokens = add(tokens, {
        cached: parsed.usage.prompt_tokens_details?.cached_tokens ?? 0,
        input: parsed.usage.prompt_tokens,
        output: parsed.usage.completion_tokens,
      });
    }
    const msg = parsed.choices[0]?.message;
    const toolCalls = msg?.tool_calls ?? [];
    if (toolCalls.length === 0 || isLast) {
      return { answer: extractJson(msg?.content ?? ""), calls, tokens };
    }
    messages.push({
      content: msg?.content ?? null,
      role: "assistant",
      tool_calls: toolCalls,
    });
    for (const tc of toolCalls) {
      let args: unknown = {};
      try {
        args = JSON.parse(tc.function.arguments);
      } catch {
        args = {};
      }
      const text = await opts.executor.call(tc.function.name, args);
      messages.push({ content: text, role: "tool", tool_call_id: tc.id });
    }
  }
  throw failureOf("not_json", "tools loop reached turn limit without JSON");
}

const ClaudeResult = z.object({
  is_error: z.boolean(),
  num_turns: z.number().optional(),
  result: z.string().default(""),
  usage: z.record(z.string(), z.unknown()).optional(),
});

async function runClaudeTools(opts: {
  executor: ReadToolExecutor;
  input: unknown;
  llm: Llm;
  maxCalls: number;
  system: string;
}): Promise<ToolsModelRun> {
  const mcp = startObserverMcpServer(opts.executor);
  const cfgDir = await mkdtemp(join(tmpdir(), "life-obs-mcp-"));
  const cfgPath = join(cfgDir, "mcp.json");
  try {
    await writeFile(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          observer: {
            headers: { Authorization: `Bearer ${mcp.token}` },
            type: "http",
            url: mcp.url,
          },
        },
      }),
      { mode: 0o600 }
    );
    const stdout = await runModelCli(
      "claude",
      () => [
        claudeProgram(),
        "-p",
        "--model",
        opts.llm.model,
        ...(opts.llm.effort !== undefined && opts.llm.effort !== ""
          ? ["--effort", opts.llm.effort]
          : []),
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--tools",
        "",
        "--strict-mcp-config",
        "--mcp-config",
        cfgPath,
        "--setting-sources",
        "",
        "--no-session-persistence",
        "--max-turns",
        String(Math.max(1, opts.maxCalls)),
        "--system-prompt",
        opts.system,
      ],
      {
        env: claudeEnvOf(readClaudeLoginDir()),
        stdin: JSON.stringify({
          message: {
            content: [{ text: JSON.stringify(opts.input), type: "text" }],
            role: "user",
          },
          type: "user",
        }),
        timeoutMs: DEFAULT_CALL_TIMEOUT_MS,
      }
    );
    const res = ClaudeResult.parse(
      JSON.parse(stdout.trim().split("\n").at(-1) ?? "")
    );
    if (res.is_error) {
      throw failureOf(
        "cli_error",
        `claude reported an error: ${res.result.slice(-300)}`
      );
    }
    return {
      answer: extractJson(res.result),
      calls: Math.max(1, res.num_turns ?? 1),
      tokens: res.usage ? claudeTokens(res.usage) : NONE,
    };
  } finally {
    await mcp.stop();
    await rm(cfgDir, { force: true, recursive: true });
  }
}

async function runCodexTools(opts: {
  executor: ReadToolExecutor;
  input: unknown;
  llm: Llm;
  maxCalls: number;
  system: string;
}): Promise<ToolsModelRun> {
  const resolved = await resolveManagedCodex();
  if (!resolved.ok) {
    throw failureOf(resolved.kind, resolved.message);
  }
  const mcp = startObserverMcpServer(opts.executor);
  const outDir = await mkdtemp(join(tmpdir(), "life-obs-codex-"));
  const reply = join(outDir, "codex.txt");
  try {
    const events = await withCodexCatalog(
      resolved.binary.stagedPath,
      opts.llm.model,
      DEFAULT_CALL_TIMEOUT_MS,
      (catalog) =>
        runModelCli(
          "codex",
          (cwd) => [
            ...codexMemoryArgsOf({
              binary: resolved.binary.stagedPath,
              catalog,
              cwd,
              effort: opts.llm.effort,
              images: [],
              model: opts.llm.model,
              reply,
              system: opts.system,
            }),
            "-c",
            `mcp_servers.observer.url=${JSON.stringify(mcp.url)}`,
            "-c",
            'mcp_servers.observer.bearer_token_env_var="OBSERVER_MCP_TOKEN"',
          ],
          {
            env: {
              ...cliEnv(),
              CODEX_HOME,
              OBSERVER_MCP_TOKEN: mcp.token,
            },
            stdin: JSON.stringify(opts.input),
            timeoutMs: DEFAULT_CALL_TIMEOUT_MS,
          }
        )
    );
    const turns = events
      .split("\n")
      .filter((line) => line.includes('"turn.completed"')).length;
    return {
      answer: extractJson(await Bun.file(reply).text()),
      calls: Math.max(1, turns),
      tokens: events.includes('"turn.completed"') ? codexTokens(events) : NONE,
    };
  } finally {
    await mcp.stop();
    await rm(outDir, { force: true, recursive: true });
  }
}

/** Runs one observer turn with ONLY the 6 read-only observer tools enabled on the requested engine. */
export async function runToolsModel(opts: {
  executor: ReadToolExecutor;
  input: unknown;
  llm: Llm;
  maxCalls: number;
  system: string;
}): Promise<ToolsModelRun> {
  switch (opts.llm.engine) {
    case "openrouter":
      return await runOpenRouterTools(opts);
    case "claude":
      return await runClaudeTools(opts);
    case "codex":
      return await runCodexTools(opts);
    default:
      throw new Error(
        `unsupported engine for tools arm: ${String(opts.llm.engine)}`
      );
  }
}
