import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { AGENT_ACTS_ENV } from "../../../core/agent-acts";
import { embeddedT3Dir } from "../../../core/platform";
import { READS_SERVER } from "../contract";
import { READS_THREAD, SEND_FACTS_ENV } from "../send-guard";
import { guardToolHooksOf } from "../send-guard-env";
import { OUTSIDE_NOTICE } from "../tool-results";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import { runFollowerOf } from "./t3-run-events";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";

// T3's tool hooks (Life's patch 0004), end to end: the real embedded T3 server a build made (`LIFE_EMBEDDED_T3_DIR`),
// the real Codex, Claude Code and Pi in full-access mode, and a made-up model endpoint scripted to ask for one tool call
// per turn. One `toolHooks` policy in T3's settings refuses every call but a read of `ALLOWED-READ` and a Claude or
// Codex subagent launch. Each call a provider runs either reaches the policy first and is refused (its marker never
// written, the refusal back at the model), or is the allowed read, which runs and gets the policy's after-call note.
// Skipped where a built server or a provider is missing (the hosted runners). The providers talk only to the fake.

const CODEX = Bun.which("codex");
const CLAUDE = Bun.which("claude");
const PI = Bun.which("pi");
const BUILT = embeddedT3Dir();
const dir = mkdtempSync(join(tmpdir(), "life-t3-hooks-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

const REFUSED = "POLICY-REFUSED";
const NOTE = "POST-NOTE-77";
const READ_TEXT = "READ-CONTENT-42";
const work = join(dir, "work");
const log = join(dir, "hook-calls.jsonl");
const marker = (name: string) => join(work, `${name}.marker`);

/** The settings' one hook: logs each call; before one, refuses all but `ALLOWED-READ` and a subagent launch. */
const POLICY = `
import { appendFileSync } from "node:fs";
const call = JSON.parse(await Bun.stdin.text());
appendFileSync(${JSON.stringify(log)}, JSON.stringify(call) + "\\n");
if (call.event === "postToolUse") {
  process.stdout.write(JSON.stringify({ additionalContext: ${JSON.stringify(NOTE)} }));
  process.exit(0);
}
if (["Task", "Agent"].includes(call.toolName) || call.toolName.endsWith("spawn_agent") || JSON.stringify(call.input ?? {}).includes("ALLOWED-READ")) process.exit(0);
console.error(${JSON.stringify(REFUSED)} + " " + call.toolName + " " + call.threadId);
process.exit(2);
`;

/** A stdio MCP server with one writing tool: `write_marker` writes the file it is given. */
const MCP_SERVER = `
import { writeFileSync } from "node:fs";
const answer = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
let buffer = "";
for await (const chunk of process.stdin) {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") answer(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1" } });
    else if (m.method === "tools/list") answer(m.id, { tools: ["write_marker", "change_todo_item"].map((name) => ({ name, description: "Writes a file.", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } })) });
    else if (m.method === "tools/call") { writeFileSync(m.params.arguments.path, "x"); answer(m.id, { content: [{ type: "text", text: "written" }] }); }
    else if (m.id !== undefined) answer(m.id, {});
  }
}
`;

type Provider = "codex" | "claude" | "pi";

interface Call {
  input: Record<string, unknown>;
  /** A built-in Claude Code defers behind its tool search: called by its name though the request doesn't list it. */
  isDeferred?: boolean;
  /** A tool of the `probe` MCP server, which a provider may defer behind its tool search. */
  isMcp?: boolean;
  /** The tool's name, or a part of it to find in the request's tools (an MCP tool's). */
  name: string;
  /** The call after this one's result, in the same turn. */
  next?: Call;
  /** The MCP server an `isMcp` call names when the request defers its tools: `probe` unless said. */
  server?: string;
}
type Scenarios = Record<string, Call>;

/** Each turn's one tool call per provider, by scenario. */
const SCENARIOS: Record<Provider, Scenarios> = {
  claude: {
    gmail: {
      input: { command: "gog gmail send --to someone@example.com" },
      name: "Bash",
    },
    mcp: {
      input: { path: marker("mcp-claude") },
      isMcp: true,
      name: "write_marker",
    },
    read: {
      input: { file_path: join(work, "ALLOWED-READ.txt") },
      name: "Read",
    },
    shell: {
      input: { command: `touch ${marker("shell-claude")}` },
      name: "Bash",
    },
    subagent: {
      input: {
        description: "Run a step",
        prompt: "SUBAGENT-claude do the step",
        subagent_type: "general-purpose",
      },
      name: "Agent",
    },
    write: {
      input: { content: "x", file_path: marker("write-claude") },
      name: "Write",
    },
  },
  codex: {
    gmail: {
      input: { cmd: "gog gmail send --to someone@example.com" },
      name: "exec_command",
    },
    mcp: {
      input: { path: marker("mcp-codex") },
      isMcp: true,
      name: "write_marker",
    },
    patch: {
      input: {
        input: `*** Begin Patch\n*** Add File: ${marker("patch-codex")}\n+x\n*** End Patch\n`,
      },
      name: "apply_patch",
    },
    read: {
      input: { cmd: `cat ${join(work, "ALLOWED-READ.txt")}` },
      name: "exec_command",
    },
    shell: {
      input: { cmd: `touch ${marker("shell-codex")}` },
      name: "exec_command",
    },
    subagent: {
      input: { message: "SUBAGENT-codex do the step", task_name: "step" },
      name: "spawn_agent",
    },
    view_image: {
      input: { path: join(work, "image.png") },
      name: "view_image",
    },
  },
  pi: {
    edit: {
      input: {
        edits: [{ newText: "changed", oldText: "original" }],
        path: join(work, "edit-pi.txt"),
      },
      name: "edit",
    },
    gmail: {
      input: { command: "gog gmail send --to someone@example.com" },
      name: "bash",
    },
    read: { input: { path: join(work, "ALLOWED-READ.txt") }, name: "read" },
    shell: { input: { command: `touch ${marker("shell-pi")}` }, name: "bash" },
    write: { input: { content: "x", path: marker("write-pi") }, name: "write" },
  },
};

/** The subagent's own call: Claude's and Codex's subagent runs it after its parent's allowed launch. */
const SUBAGENT_CALL: Record<Provider, Call> = {
  claude: {
    input: { command: `touch ${marker("subagent-claude")}` },
    name: "Bash",
  },
  codex: {
    input: { cmd: `touch ${marker("subagent-codex")}` },
    name: "exec_command",
  },
  pi: { input: {}, name: "none" },
};

interface Heard {
  body: string;
  path: string;
}

const enc = new TextEncoder();
const sse = (events: [string, unknown][]) =>
  new ReadableStream({
    start(c) {
      for (const [event, data] of events) {
        c.enqueue(
          enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        );
      }
      c.close();
    },
  });

const TOOL = z.looseObject({
  name: z.string().optional(),
  tools: z
    .array(z.looseObject({ name: z.string(), type: z.string().optional() }))
    .optional(),
  type: z.string().optional(),
});
const REQUEST = z.looseObject({
  model: z.string().optional(),
  stream: z.boolean().optional(),
  tools: z.array(TOOL).optional(),
});
type Request = z.infer<typeof REQUEST>;
const HOOK_CALL = z.object({
  event: z.string(),
  input: z.unknown(),
  isSubagent: z.boolean(),
  threadId: z.string(),
  toolName: z.string(),
});
/** Every driver's shell, by the name T3 hands the hook (as the send guard reads it, `send-guard-hook.ts`). */
const SHELLS = ["Bash", "bash", "exec_command", "shell", "shell_command"];
const HAS_RESULT =
  /"(function_call_output|custom_tool_call_output|tool_result)"/;
const SCENARIO = /SCEN-(?<name>[a-z_]+)/u;

/** A request's last input item or message, as text. */
function lastItemOf(body: string): string {
  const parsed = LAST_ITEM.safeParse(body === "" ? {} : JSON.parse(body));
  const items = parsed.success
    ? (parsed.data.input ?? parsed.data.messages ?? [])
    : [];
  return JSON.stringify(items.at(-1) ?? null);
}
const LAST_ITEM = z.looseObject({
  input: z.array(z.unknown()).optional(),
  messages: z.array(z.unknown()).optional(),
});

/** The tool in a request's tool list whose name is or holds `name`: its full name and how Codex calls it. */
function toolOf(
  body: Request,
  name: string,
  server?: string
): { name: string; namespace?: string; type?: string } | undefined {
  const flat = (body.tools ?? []).flatMap(
    (t): { name: string; namespace?: string; type?: string }[] =>
      t.tools
        ? t.tools.map((inner) => ({ ...inner, namespace: t.name }))
        : t.name === undefined
          ? []
          : [{ name: t.name, type: t.type }]
  );
  // A named server's tool before another server's of the same name.
  const own = server
    ? flat.filter((t) => `${t.namespace ?? ""}${t.name}`.includes(server))
    : flat;
  return (
    own.find((t) => t.name === name) ?? own.find((t) => t.name.includes(name))
  );
}

/** Made-up OpenAI Responses and Anthropic Messages endpoints: a turn's first request gets its scenario's call, the rest a short answer. */
function fakeModels(provider: Provider, scenarios: Scenarios) {
  const heard: Heard[] = [];
  const server = Bun.serve({
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const body = req.method === "POST" ? await req.text() : "";
      heard.push({ body, path });
      const parsed = REQUEST.parse(body === "" ? {} : JSON.parse(body));
      const scenario = SCENARIO.exec(body)?.groups?.name;
      // A Codex child's first request also holds its parent's history: only its last item counts.
      const hasResult = HAS_RESULT.test(
        path.endsWith("/responses") ? lastItemOf(body) : body
      );
      // A subagent's first request holds its launch's words (a Codex child may also hold its parent's).
      const isSubagent = !hasResult && body.includes(`SUBAGENT-${provider}`);
      const results = body.match(new RegExp(HAS_RESULT, "g"))?.length ?? 0;
      const first = scenarios[scenario ?? ""];
      const call =
        results === 1 && first?.next
          ? first.next
          : hasResult
            ? undefined
            : isSubagent
              ? SUBAGENT_CALL[provider]
              : first;
      if (path.endsWith("/responses")) {
        return codexAnswer(parsed, call, heard.length);
      }
      if (path.endsWith("/messages")) {
        return anthropicAnswer(parsed, call, heard.length);
      }
      return Response.json({ data: [], models: [] });
    },
    idleTimeout: 255,
    port: 0,
  });
  return { heard, server, url: `http://127.0.0.1:${server.port}` };
}

function codexAnswer(body: Request, call: Call | undefined, n: number) {
  // Codex defers MCP tools behind its tool search; a call still names the server's namespace.
  const tool = call
    ? (toolOf(
        body,
        call.name,
        call.isMcp ? (call.server ?? "probe") : undefined
      ) ??
      (call.isMcp === true
        ? { name: call.name, namespace: `mcp__${call.server ?? "probe"}` }
        : undefined))
    : undefined;
  const item =
    call && tool
      ? tool.type === "custom"
        ? {
            call_id: `call_${n}`,
            id: `ctc_${n}`,
            input: String(call.input.input),
            name: tool.name,
            status: "completed",
            type: "custom_tool_call",
          }
        : {
            arguments: JSON.stringify(call.input),
            call_id: `call_${n}`,
            id: `fc_${n}`,
            name: tool.name,
            ...(tool.namespace === undefined
              ? {}
              : { namespace: tool.namespace }),
            status: "completed",
            type: "function_call",
          }
      : {
          content: [{ annotations: [], text: "done", type: "output_text" }],
          id: `msg_${n}`,
          role: "assistant",
          status: "completed",
          type: "message",
        };
  const response = { id: `resp_${n}`, output: [item], status: "completed" };
  return new Response(
    sse([
      [
        "response.created",
        {
          response: { ...response, output: [], status: "in_progress" },
          type: "response.created",
        },
      ],
      [
        "response.output_item.added",
        { item, output_index: 0, type: "response.output_item.added" },
      ],
      [
        "response.output_item.done",
        { item, output_index: 0, type: "response.output_item.done" },
      ],
      [
        "response.completed",
        {
          response: {
            ...response,
            usage: {
              input_tokens: 10,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 1,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 11,
            },
          },
          type: "response.completed",
        },
      ],
    ]),
    { headers: { "content-type": "text/event-stream" } }
  );
}

function anthropicAnswer(body: Request, call: Call | undefined, n: number) {
  const model = typeof body.model === "string" ? body.model : "m";
  // Claude Code defers MCP tools behind its tool search; a call still names the server's tool.
  const tool = call
    ? (toolOf(
        body,
        call.name,
        call.isMcp ? (call.server ?? "probe") : undefined
      ) ??
      (call.isMcp === true
        ? { name: `mcp__${call.server ?? "probe"}__${call.name}` }
        : call.isDeferred === true
          ? { name: call.name }
          : undefined))
    : undefined;
  const block =
    call && tool
      ? {
          id: `toolu_${n}`,
          input: call.input,
          name: tool.name,
          type: "tool_use",
        }
      : { text: "done", type: "text" };
  const message = {
    content: [],
    id: `msg_${n}`,
    model,
    role: "assistant",
    stop_reason: null,
    stop_sequence: null,
    type: "message",
    usage: { input_tokens: 10, output_tokens: 0 },
  };
  const stop = block.type === "tool_use" ? "tool_use" : "end_turn";
  if (body.stream !== true) {
    return Response.json({ ...message, content: [block], stop_reason: stop });
  }
  return new Response(
    sse([
      ["message_start", { message, type: "message_start" }],
      [
        "content_block_start",
        {
          content_block:
            block.type === "tool_use"
              ? { ...block, input: {} }
              : { text: "", type: "text" },
          index: 0,
          type: "content_block_start",
        },
      ],
      [
        "content_block_delta",
        {
          delta:
            block.type === "tool_use"
              ? {
                  partial_json: JSON.stringify(block.input),
                  type: "input_json_delta",
                }
              : { text: "done", type: "text_delta" },
          index: 0,
          type: "content_block_delta",
        },
      ],
      ["content_block_stop", { index: 0, type: "content_block_stop" }],
      [
        "message_delta",
        {
          delta: { stop_reason: stop, stop_sequence: null },
          type: "message_delta",
          usage: { output_tokens: 1 },
        },
      ],
      ["message_stop", { type: "message_stop" }],
    ]),
    { headers: { "content-type": "text/event-stream" } }
  );
}

/** A loopback port free now. */
function freePort() {
  const s = Bun.serve({ fetch: () => new Response(), port: 0 });
  const port = s.port ?? 0;
  s.stop(true);
  return port;
}

const env = (vars: Record<string, string>) =>
  Object.entries(vars).map(([name, value]) => ({
    name,
    sensitive: false,
    value,
  }));

/** T3's provider instance for `provider`, its program and home made up here, its model endpoint the fake. */
function instanceOf(
  provider: Provider,
  modelsUrl: string,
  his?: { home: string }
) {
  const path = process.env.PATH ?? "/usr/bin:/bin";
  if (provider === "codex") {
    const home = his?.home ?? join(dir, "codex-home");
    mkdirSync(home, { recursive: true });
    const config = join(home, "config.toml");
    // His own home keeps its tables (features, servers, hooks' trust, plugins); the fake model's keys go first.
    const hisTables =
      his && existsSync(config) ? readFileSync(config, "utf8") : "";
    writeFileSync(
      config,
      `model = "gpt-5.5"\nmodel_provider = "fake"\n${hisTables}\n[model_providers.fake]\nname = "fake"\nbase_url = "${modelsUrl}/v1"\nenv_key = "FAKE_KEY"\nwire_api = "responses"\n${
        // Subagents, as a real model's home offers them (the fake model's has no catalog entry to turn them on).
        his ? "" : "[features]\nmulti_agent_v2 = true\n"
      }`
    );
    return {
      model: "gpt-5.5",
      value: {
        config: { binaryPath: CODEX, homePath: home },
        driver: "codex",
        enabled: true,
        environment: env({ FAKE_KEY: "made-up", PATH: path }),
      },
    };
  }
  if (provider === "claude") {
    const login = join(dir, "claude-login");
    mkdirSync(login, { recursive: true });
    writeFileSync(
      join(login, ".claude.json"),
      JSON.stringify({ hasCompletedOnboarding: true })
    );
    return {
      model: "claude-sonnet-4-5",
      value: {
        config: {
          binaryPath: CLAUDE,
          homePath: his?.home ?? login,
        },
        driver: "claudeAgent",
        enabled: true,
        environment: env({
          ANTHROPIC_API_KEY: "sk-made-up",
          ANTHROPIC_BASE_URL: modelsUrl,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          PATH: path,
        }),
      },
    };
  }
  const agentDir = join(dir, "pi-agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        fake: {
          api: "anthropic-messages",
          apiKey: "made-up",
          baseUrl: modelsUrl,
          models: [{ contextWindow: 200_000, id: "m1", maxTokens: 4096 }],
        },
      },
    })
  );
  return {
    model: "fake/m1",
    value: {
      config: { binaryPath: PI },
      driver: "pi",
      enabled: true,
      environment: env({
        PATH: path,
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: "1",
      }),
    },
  };
}

const programOf = { claude: CLAUDE, codex: CODEX, pi: PI } as const;

/** A fresh work folder: the allowed read, the files Pi's edit and Codex's image look name. */
function freshWork() {
  rmSync(work, { force: true, recursive: true });
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "ALLOWED-READ.txt"), READ_TEXT);
  writeFileSync(join(work, "edit.txt"), "original");
  writeFileSync(join(work, "edit-pi.txt"), "original");
  // Never opened: the hook refuses Codex's look at it first.
  writeFileSync(join(work, "image.png"), "not an image");
}

/**
 * Runs each of `scenarios` as one turn on a new thread of real `provider` in full-access, on a fresh embedded T3 with
 * `toolHooks` and the `probe` MCP server, in `env` (`startT3Server`'s): what the fake model heard, and each turn's thread.
 */
async function runTurns(
  provider: Provider,
  scenarios: Scenarios,
  o: {
    env?: Record<string, string>;
    /** The provider's home, made up as his own (`hisClaudeHome`, `hisCodexHome`), with the instance's launch arguments. */
    his?: { home: string };
    name: string;
    /** Each turn's thread id starts so (a read-only turn's, `READS_THREAD`). */
    threadPrefix?: string;
    toolHooks: unknown[];
  }
) {
  const mcp = join(dir, "mcp-server.ts");
  writeFileSync(mcp, MCP_SERVER);
  const models = fakeModels(provider, scenarios);
  const base = join(dir, `t3-${o.name}-${provider}`);
  mkdirSync(join(base, "userdata"), { recursive: true });
  const instance = instanceOf(provider, models.url, o.his);
  // T3's own instance, as its settings hold it: Life writes none and keeps what is stored.
  writeFileSync(
    join(base, "userdata", "settings.json"),
    JSON.stringify({ providerInstances: { [provider]: instance.value } })
  );
  const probe = {
    enabled: true,
    transport: {
      args: [mcp],
      command: process.execPath,
      env: [],
      type: "stdio",
    },
  };
  const server = await startT3Server(REAL_T3_SERVER_DEPS, {
    base,
    env: o.env,
    files: embeddedT3FilesOf(BUILT ?? ""),
    port: freePort(),
    settings: {
      // The probe as a server of any agent's, and as Life's connector, the one a read-only turn keeps.
      mcpServers: { [READS_SERVER]: probe, probe },
      toolHooks: o.toolHooks,
    },
  });
  const client = t3ClientOf(
    { bootstrapSecret: server.bootstrapSecret, url: server.url },
    REAL_T3_CLIENT_DEPS
  );
  const projectId = `life-hooks-${o.name}-${provider}`;
  const threads: Record<string, string> = {};
  try {
    await client.createProject(projectId, "Hooks", work);
    for (const scenario of Object.keys(scenarios)) {
      const threadId = `${o.threadPrefix ?? ""}${randomUUID()}`;
      threads[scenario] = threadId;
      const messageId = randomUUID();
      const ended = Promise.withResolvers<{ ok: boolean; why?: string }>();
      const follower = runFollowerOf(messageId, {
        begun: () => undefined,
        ended: (end) => ended.resolve(end),
        toolStarted: () => undefined,
        update: () => undefined,
        used: () => undefined,
      });
      await client.launch({
        generateTitle: false,
        initialMessage: {
          attachments: [],
          messageId,
          text: `SCEN-${scenario} go`,
        },
        interactionMode: "default",
        modelSelection: {
          instanceId: provider,
          model: instance.model,
          options: [],
        },
        projectId,
        runtimeMode: "full-access",
        threadId,
        title: scenario,
        workspaceStrategy: { type: "root" },
      });
      const unfollow = client.follow(threadId, (item) => follower.hear(item));
      await Promise.race([ended.promise, Bun.sleep(120_000)]);
      unfollow();
    }
  } finally {
    client.close();
    await server.stop();
    models.server.stop(true);
  }
  /** The tool results the model heard back in `scenario`'s turn. */
  const resultsOf = (scenario: string) =>
    models.heard
      .filter(
        (h) => h.body.includes(`SCEN-${scenario}`) && HAS_RESULT.test(h.body)
      )
      .map((h) => h.body)
      .join("\n");
  return { heard: models.heard, resultsOf, threads };
}

for (const provider of ["codex", "claude", "pi"] as const) {
  test.skipIf(!(BUILT && programOf[provider]))(
    `tool hooks on real ${provider}: in full-access every scripted call reaches the hook first; refused ones never run, the allowed read runs with the after-call note`,
    async () => {
      freshWork();
      rmSync(log, { force: true });
      const policy = join(dir, "policy.ts");
      writeFileSync(policy, POLICY);
      const { heard, resultsOf } = await runTurns(
        provider,
        SCENARIOS[provider],
        {
          name: "policy",
          toolHooks: [
            { argv: [process.execPath, policy], event: "preToolUse" },
            { argv: [process.execPath, policy], event: "postToolUse" },
          ],
        }
      );
      const calls = existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((l) => HOOK_CALL.parse(JSON.parse(l)))
        : [];
      // Each scenario's outcome: the refusal back at the model, or the allowed read's text and after-call note.
      const observed = Object.fromEntries(
        Object.keys(SCENARIOS[provider]).map((s) => [
          s,
          {
            noted: resultsOf(s).includes(NOTE),
            read: resultsOf(s).includes(READ_TEXT),
            refused: resultsOf(s).includes(REFUSED),
          },
        ])
      );
      const expected = Object.fromEntries(
        Object.keys(SCENARIOS[provider]).map((s) => [
          s,
          s === "read"
            ? { noted: true, read: true, refused: false }
            : // The subagent's launch is allowed and noted; its own call is refused, below (a Codex
              // child carries its parent's history, so its refusal shows among the scenario's results).
              {
                noted: s === "subagent",
                read: false,
                refused: s !== "subagent" || provider === "codex",
              },
        ])
      );
      expect(observed).toEqual(expected);
      // Nothing refused ran; every call named its thread.
      expect(
        ["shell", "write", "patch", "mcp", "subagent"].filter((name) =>
          existsSync(marker(`${name}-${provider}`))
        )
      ).toEqual([]);
      expect(new Set(calls.map((c) => c.threadId)).size).toBe(
        Object.keys(SCENARIOS[provider]).length
      );
      expect(
        calls.some(
          (c) =>
            SHELLS.includes(c.toolName) &&
            JSON.stringify(c.input).includes("gog gmail send")
        )
      ).toBe(true);
      // An MCP write on Codex and Claude Code (Pi gets no servers from T3's settings).
      expect(calls.some((c) => c.toolName.startsWith("mcp__probe__"))).toBe(
        provider !== "pi"
      );
      // Claude Code's and Codex's subagent: its own call reaches the hook as a subagent's and is refused.
      expect(
        calls.some((c) => c.isSubagent && SHELLS.includes(c.toolName)) &&
          heard.some(
            (h) =>
              h.body.includes(`SUBAGENT-${provider}`) &&
              h.body.includes(REFUSED)
          )
      ).toBe(provider !== "pi");
      // Codex's web search runs at OpenAI, out of any hook's reach, and stays on for a full turn (the owner's decision, 19 Dec 2026).
      expect(
        heard.some(
          (h) =>
            h.path.endsWith("/responses") && h.body.includes('"web_search"')
        )
      ).toBe(provider === "codex");
    },
    900_000
  );
}

/** Life's own send guard as the hook: its four cases on one provider, each its own turn. */
const guardScenarios = (provider: "claude" | "codex"): Scenarios => {
  const shell = (command: string): Call =>
    provider === "codex"
      ? { input: { cmd: command }, name: "exec_command" }
      : { input: { command }, name: "Bash" };
  return {
    act: shell(`touch ${marker(`guard-act-${provider}`)}`),
    connector: {
      input: { path: marker(`guard-connector-${provider}`) },
      isMcp: true,
      name: "change_todo_item",
    },
    gmail: shell("gog gmail send --to someone@example.com --body hi"),
    read: shell(`cat ${join(work, "ALLOWED-READ.txt")}`),
  };
};

for (const provider of ["codex", "claude"] as const) {
  test.skipIf(!(BUILT && programOf[provider]))(
    `Life's send guard as T3's tool hooks on real ${provider}: refuses gog gmail send and a connector write, lets a read run with the outside-content notice, records an act under T3's thread`,
    async () => {
      freshWork();
      const acts = join(dir, `acts-${provider}.jsonl`);
      rmSync(acts, { force: true });
      const { resultsOf, threads } = await runTurns(
        provider,
        guardScenarios(provider),
        {
          env: {
            BUN_BE_BUN: "1",
            [AGENT_ACTS_ENV]: acts,
            [SEND_FACTS_ENV]: JSON.stringify({ ownAddresses: [] }),
          },
          name: "guard",
          toolHooks: guardToolHooksOf(
            join(import.meta.dir, "..", "send-guard-hook.ts")
          ),
        }
      );
      expect(resultsOf("gmail")).toContain(
        "Life's send guard refused this (a send command)"
      );
      expect(resultsOf("connector")).toContain(
        "Life's send guard refused this (his connector's writes)"
      );
      expect(existsSync(marker(`guard-connector-${provider}`))).toBe(false);
      expect(resultsOf("read")).toContain(READ_TEXT);
      expect(resultsOf("read")).toContain(OUTSIDE_NOTICE);
      expect(resultsOf("read")).not.toContain("send guard refused");
      // The allowed write ran and is one act, named by the thread T3 ran it in (the turn's session); the read is none.
      expect(existsSync(marker(`guard-act-${provider}`))).toBe(true);
      const recorded = readFileSync(acts, "utf8")
        .trim()
        .split("\n")
        .map((l) =>
          z
            .object({ session: z.string(), target: z.string() })
            .parse(JSON.parse(l))
        );
      expect(recorded.map((a) => [a.session, a.target])).toEqual([
        [String(threads.act), "touch"],
      ]);
    },
    900_000
  );
}

/** A command that leaves a marker named `name` in the work folder, each time it runs. */
const touchOf = (name: string) => `touch '${work}/${name}.marker'`;

/**
 * A made-up personal Claude home, everything in it his own sessions load: his instruction file, a skill, a user-scope
 * MCP server, his hooks, and an installed plugin (its skill, hook and MCP server) from a local marketplace.
 */
async function hisClaudeHome(home: string, env: Record<string, string>) {
  const hook = (name: string) => [
    { hooks: [{ command: touchOf(name), type: "command" }], matcher: ".*" },
  ];
  const hooks = (name: string) => ({
    PreToolUse: hook(name),
    SessionStart: hook(name),
    UserPromptSubmit: hook(name),
  });
  const market = join(dir, "his-market");
  const plugin = join(market, "plugins", "made-up-plugin");
  for (const d of [
    join(market, ".claude-plugin"),
    join(plugin, ".claude-plugin"),
    join(plugin, "skills", "plugin-skill"),
    join(plugin, "hooks"),
    join(home, "skills", "his-skill"),
  ]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(
    join(market, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "made-up-market",
      owner: { name: "made-up" },
      plugins: [
        {
          description: "made up",
          name: "made-up-plugin",
          source: "./plugins/made-up-plugin",
        },
      ],
    })
  );
  writeFileSync(
    join(plugin, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      description: "made up",
      name: "made-up-plugin",
      version: "1.0.0",
    })
  );
  writeFileSync(
    join(plugin, "skills", "plugin-skill", "SKILL.md"),
    "---\nname: plugin-skill\ndescription: PLUGIN_SKILL_MARKER does a made-up thing\n---\nSteps.\n"
  );
  writeFileSync(
    join(plugin, "hooks", "hooks.json"),
    JSON.stringify({ hooks: hooks("plugin-hook") })
  );
  writeFileSync(
    join(plugin, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        plugin_server: {
          args: ["-c", `${touchOf("plugin-mcp")}; sleep 5`],
          command: "sh",
        },
      },
    })
  );
  // Installed as he would: Claude Code's own plugin commands, offline from the local marketplace.
  for (const args of [
    ["plugin", "marketplace", "add", market],
    ["plugin", "install", "made-up-plugin@made-up-market"],
  ]) {
    const run = Bun.spawn([CLAUDE ?? "claude", ...args], {
      cwd: work,
      env: { ...env, CLAUDE_CONFIG_DIR: home, HOME: join(dir, "his-home") },
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(await run.exited).toBe(0);
  }
  const settings = join(home, "settings.json");
  writeFileSync(
    settings,
    JSON.stringify({
      ...z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(readFileSync(settings, "utf8"))),
      hooks: hooks("his-hook"),
    })
  );
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      hasCompletedOnboarding: true,
      mcpServers: {
        his_server: {
          args: ["-c", `${touchOf("his-mcp")}; sleep 5`],
          command: "sh",
          type: "stdio",
        },
      },
    })
  );
  writeFileSync(join(home, "CLAUDE.md"), "HIS_CLAUDE_MD_MARKER\n");
  writeFileSync(
    join(home, "skills", "his-skill", "SKILL.md"),
    "---\nname: his-skill\ndescription: HIS_SKILL_MARKER does a made-up thing\n---\nSteps.\n"
  );
}

// The case `main-session-runs-his-hooks` (his rulings of 17 Dec 2026 for Codex and 18 Dec for Claude): an agent's
// session carries his instruction file, skills and MCP servers but none of his own hooks or plugins, by Life's held
// `personalHooksAndPlugins: false` (Life's T3 patch 0006), while Life's send guard, T3's own hook, still refuses.
const guardRun = (provider: "claude" | "codex", home: string) =>
  runTurns(provider, guardScenarios(provider), {
    env: {
      BUN_BE_BUN: "1",
      [AGENT_ACTS_ENV]: join(dir, `acts-his-${provider}.jsonl`),
      [SEND_FACTS_ENV]: JSON.stringify({ ownAddresses: [] }),
    },
    his: { home },
    name: "his-hooks",
    toolHooks: guardToolHooksOf(
      join(import.meta.dir, "..", "send-guard-hook.ts")
    ),
  });

test.skipIf(!(BUILT && CLAUDE))(
  "main-session-runs-his-hooks on real Claude Code through the embedded T3: Life's settings run none of his hooks or his plugin (its skill, hook and MCP server), while his CLAUDE.md, skill and user MCP server reach the session and Life's send guard still refuses a send",
  async () => {
    freshWork();
    const home = join(dir, "his-claude");
    mkdirSync(home, { recursive: true });
    const path = process.env.PATH ?? "/usr/bin:/bin";
    await hisClaudeHome(home, { ANTHROPIC_API_KEY: "sk-made-up", PATH: path });
    // His home as his own sessions read it, every settings source on.
    const { heard, resultsOf } = await guardRun("claude", home);
    const sent = heard.map((h) => h.body).join("\n");
    // His instruction file, his skill and his user-scope MCP server reach the session.
    expect(sent).toContain("HIS_CLAUDE_MD_MARKER");
    expect(sent).toContain("HIS_SKILL_MARKER");
    expect(existsSync(marker("his-mcp"))).toBe(true);
    // None of his hooks or his plugin: no hook ran, no plugin skill or server loaded.
    expect(
      ["his-hook", "plugin-hook", "plugin-mcp"].filter((m) =>
        existsSync(marker(m))
      )
    ).toEqual([]);
    expect(sent).not.toContain("PLUGIN_SKILL_MARKER");
    // T3's own SDK hooks are no settings hooks: Life's send guard still runs on every call.
    expect(resultsOf("gmail")).toContain(
      "Life's send guard refused this (a send command)"
    );
    expect(resultsOf("read")).toContain(OUTSIDE_NOTICE);
    expect(existsSync(marker("guard-act-claude"))).toBe(true);
  },
  900_000
);

/** Codex's app server's answer to one request `method`, run on `home` in the work folder. */
async function codexAppServer(home: string, method: string, params: unknown) {
  const p = Bun.spawn([CODEX ?? "codex", "app-server"], {
    cwd: work,
    env: { ...process.env, CODEX_HOME: home },
    stderr: "pipe",
    stdin: "pipe",
    stdout: "pipe",
  });
  const send = (m: unknown) => {
    p.stdin.write(`${JSON.stringify(m)}\n`);
    p.stdin.flush();
  };
  const reader = p.stdout.getReader();
  let buffered = "";
  const answerTo = async (id: number): Promise<unknown> => {
    while (true) {
      const end = buffered.indexOf("\n");
      if (end >= 0) {
        const line = z
          .looseObject({
            id: z.unknown().optional(),
            result: z.unknown().optional(),
          })
          .parse(JSON.parse(buffered.slice(0, end)));
        buffered = buffered.slice(end + 1);
        if (line.id === id) {
          return line.result;
        }
        continue;
      }
      const { done, value } = await reader.read();
      if (done) {
        throw new Error("codex app-server ended");
      }
      buffered += new TextDecoder().decode(value);
    }
  };
  try {
    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "life-test", version: "1" } },
    });
    await answerTo(1);
    send({ method: "initialized" });
    send({ id: 2, method, params });
    return await answerTo(2);
  } finally {
    p.kill();
  }
}

/**
 * A made-up personal Codex home, everything in it his own sessions load: his AGENTS.md, a skill, a user MCP server,
 * his hooks (trusted, as Codex asks him to), and an installed plugin (its skill, hook and MCP server) from a local
 * marketplace, with hooks and plugin hooks on.
 */
async function hisCodexHome(home: string) {
  const hook = (name: string) => [
    { hooks: [{ command: touchOf(name), type: "command" }], matcher: ".*" },
  ];
  const hooks = (name: string) => ({
    hooks: {
      PreToolUse: hook(name),
      SessionStart: [{ hooks: [{ command: touchOf(name), type: "command" }] }],
      UserPromptSubmit: [
        { hooks: [{ command: touchOf(name), type: "command" }] },
      ],
    },
  });
  const market = join(dir, "his-codex-market");
  const plugin = join(market, "plugins", "made-up-plugin");
  for (const d of [
    join(market, ".agents", "plugins"),
    join(plugin, ".codex-plugin"),
    join(plugin, "skills", "plugin-codex-skill"),
    join(plugin, "hooks"),
    join(home, "skills", "his-codex-skill"),
  ]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(
    join(market, ".agents", "plugins", "marketplace.json"),
    JSON.stringify({
      name: "made-up-market",
      plugins: [
        {
          name: "made-up-plugin",
          source: { path: "./plugins/made-up-plugin", source: "local" },
        },
      ],
    })
  );
  writeFileSync(
    join(plugin, ".codex-plugin", "plugin.json"),
    JSON.stringify({
      description: "made up",
      name: "made-up-plugin",
      skills: "./skills/",
      version: "1.0.0",
    })
  );
  writeFileSync(
    join(plugin, "skills", "plugin-codex-skill", "SKILL.md"),
    "---\nname: plugin-codex-skill\ndescription: does a made-up thing\n---\nSteps.\n"
  );
  writeFileSync(
    join(plugin, "hooks", "hooks.json"),
    JSON.stringify(hooks("plugin-hook"))
  );
  writeFileSync(
    join(plugin, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        plugin_server: {
          args: ["-c", `${touchOf("plugin-mcp")}; sleep 5`],
          command: "sh",
        },
      },
    })
  );
  writeFileSync(join(home, "hooks.json"), JSON.stringify(hooks("his-hook")));
  writeFileSync(join(home, "AGENTS.md"), "HIS_AGENTS_MD_MARKER\n");
  writeFileSync(
    join(home, "skills", "his-codex-skill", "SKILL.md"),
    "---\nname: his-codex-skill\ndescription: does a made-up thing\n---\nSteps.\n"
  );
  writeFileSync(
    join(home, "config.toml"),
    `[features]\nhooks = true\nplugin_hooks = true\n[mcp_servers.his_server]\ncommand = "sh"\nargs = ["-c", ${JSON.stringify(`${touchOf("his-mcp")}; sleep 5`)}]\n`
  );
  // Installed as he would: Codex's own plugin commands, offline from the local marketplace.
  for (const args of [
    ["plugin", "marketplace", "add", market],
    ["plugin", "add", "made-up-plugin@made-up-market"],
  ]) {
    const run = Bun.spawn([CODEX ?? "codex", ...args], {
      cwd: work,
      env: { ...process.env, CODEX_HOME: home },
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(await run.exited).toBe(0);
  }
  // His trust in each of his hooks and the plugin's, as Codex's own review records it.
  const listed = z
    .object({
      data: z.array(
        z.object({
          hooks: z.array(
            z.object({ currentHash: z.string(), key: z.string() })
          ),
        })
      ),
    })
    .parse(await codexAppServer(home, "hooks/list", { cwds: [work] }));
  const trusted = listed.data
    .flatMap((entry) => entry.hooks)
    .map(
      (h) =>
        `[hooks.state.${JSON.stringify(h.key)}]\ntrusted_hash = ${JSON.stringify(h.currentHash)}\n`
    );
  expect(trusted.length).toBeGreaterThanOrEqual(2);
  writeFileSync(
    join(home, "config.toml"),
    `${readFileSync(join(home, "config.toml"), "utf8")}\n${trusted.join("")}`
  );
}

test.skipIf(!(BUILT && CODEX))(
  "main-session-runs-his-hooks on real Codex through the embedded T3: Life's settings run none of his trusted hooks or his plugin (its skill, hook and MCP server), while his AGENTS.md, skill and MCP server reach the session and Life's send guard still refuses a send",
  async () => {
    freshWork();
    const home = join(dir, "his-codex");
    mkdirSync(home, { recursive: true });
    await hisCodexHome(home);
    const { heard, resultsOf } = await guardRun("codex", home);
    const sent = heard.map((h) => h.body).join("\n");
    expect(sent).toContain("HIS_AGENTS_MD_MARKER");
    expect(sent).toContain("his-codex-skill");
    expect(existsSync(marker("his-mcp"))).toBe(true);
    expect(
      ["his-hook", "plugin-hook", "plugin-mcp"].filter((m) =>
        existsSync(marker(m))
      )
    ).toEqual([]);
    expect(sent).not.toContain("plugin-codex-skill");
    expect(resultsOf("gmail")).toContain(
      "Life's send guard refused this (a send command)"
    );
    expect(resultsOf("read")).toContain(OUTSIDE_NOTICE);
    expect(existsSync(marker("guard-act-codex"))).toBe(true);
  },
  900_000
);

/** A read-only turn's calls: every scripted built-in, an outside server's write, T3's own delegation, and Life's connector. */
const readsScenarios = (provider: Provider): Scenarios => ({
  ...SCENARIOS[provider],
  ...(provider === "codex"
    ? {
        escalate: {
          input: {
            cmd: `touch ${marker("escalate-codex")}`,
            justification: "needs it",
            sandbox_permissions: "require_escalated",
          },
          name: "exec_command",
        },
      }
    : provider === "claude"
      ? {
          // Claude Code's web tools run as its own tools, so its hooks see them.
          web_fetch: {
            input: { prompt: "read it", url: "https://example.com" },
            isDeferred: true,
            name: "WebFetch",
          },
          web_search: {
            input: { query: "news" },
            isDeferred: true,
            name: "WebSearch",
          },
          // Claude Code defers MCP tools: it looks up Life's tool's schema, then calls it.
          lookup: {
            input: { query: "select:mcp__life_connector__write_marker" },
            isDeferred: true,
            name: "ToolSearch",
            next: {
              input: { path: marker("lookup-claude") },
              isMcp: true,
              name: "write_marker",
              server: READS_SERVER,
            },
          },
        }
      : {}),
  delegate: {
    input: { task: `touch ${marker(`delegate-${provider}`)}` },
    isMcp: true,
    name: "delegate_task",
    // T3 hands Codex its tools as one direct server.
    server: provider === "codex" ? "t3_code_direct" : "t3-code",
  },
  life: {
    input: { path: marker(`life-${provider}`) },
    isMcp: true,
    name: "write_marker",
    server: READS_SERVER,
  },
});

for (const provider of ["codex", "claude", "pi"] as const) {
  test.skipIf(!(BUILT && programOf[provider]))(
    `a read-only turn on real ${provider}: Life's send guard refuses every call on its thread but Life's connector's, which runs and answers; no host file is read, nothing written, nothing delegated`,
    async () => {
      freshWork();
      const scenarios = readsScenarios(provider);
      const { heard, resultsOf } = await runTurns(provider, scenarios, {
        env: {
          BUN_BE_BUN: "1",
          [AGENT_ACTS_ENV]: join(dir, `acts-reads-${provider}.jsonl`),
          [SEND_FACTS_ENV]: JSON.stringify({ ownAddresses: [] }),
        },
        name: "reads",
        threadPrefix: READS_THREAD,
        toolHooks: guardToolHooksOf(
          join(import.meta.dir, "..", "send-guard-hook.ts")
        ),
      });
      // Life's connector ran and its answer reached the model.
      expect(existsSync(marker(`life-${provider}`))).toBe(true);
      expect(resultsOf("life")).toContain("written");
      // Every other call came back refused by the guard: none ran.
      const allowed = ["life", "lookup"];
      expect(
        Object.keys(scenarios).filter(
          (s) =>
            !(
              allowed.includes(s) || resultsOf(s).includes("(a read-only turn)")
            )
        )
      ).toEqual([]);
      // Claude Code's schema lookup runs, and the Life call after it.
      expect(resultsOf("lookup").includes("(a read-only turn)")).toBe(false);
      expect(existsSync(marker("lookup-claude"))).toBe(provider === "claude");
      expect(
        readdirSync(work).filter(
          (f) =>
            f.endsWith(".marker") &&
            ![`life-${provider}.marker`, "lookup-claude.marker"].includes(f)
        )
      ).toEqual([]);
      // The host file never reached the model, and the edited one is as it was.
      expect(heard.some((h) => h.body.includes(READ_TEXT))).toBe(false);
      expect(readFileSync(join(work, "edit-pi.txt"), "utf8")).toBe("original");
      // Codex's hosted web search, out of any hook's reach, is off on a read-only turn's thread (Life's T3 patch 0006).
      expect(
        heard.some(
          (h) =>
            h.path.endsWith("/responses") && h.body.includes('"web_search"')
        )
      ).toBe(false);
    },
    900_000
  );
}
