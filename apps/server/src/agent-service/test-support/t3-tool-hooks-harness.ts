import "../../test-data/only-in-tests";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { AGENT_ACTS_ENV } from "../../core/agent-acts";
import { embeddedT3Dir } from "../../core/platform";
import { READS_SERVER } from "../contracts/contract";
import { guardToolHooksOf } from "../runtimes/send-guard-env";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "../runtimes/t3/t3-client";
import { runFollowerOf } from "../runtimes/t3/t3-run-events";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "../runtimes/t3/t3-server";
import { SEND_FACTS_ENV } from "../runtimes/tool-guard";

// Shared harness for `t3-tool-hooks*.test.ts`: runs real Codex, Claude Code and Pi in full-access mode against
// a local embedded T3 server and a scripted fake model endpoint.

export const T3_HOOKS_CODEX = Bun.which("codex");
export const T3_HOOKS_CLAUDE = Bun.which("claude");
export const T3_HOOKS_PI = Bun.which("pi");
export const T3_HOOKS_BUILT = embeddedT3Dir();
export const T3_HOOKS_PROGRAMS = {
  claude: T3_HOOKS_CLAUDE,
  codex: T3_HOOKS_CODEX,
  pi: T3_HOOKS_PI,
} as const;

export const T3_HOOKS_REFUSED = "POLICY-REFUSED";
export const T3_HOOKS_NOTE = "POST-NOTE-77";
export const T3_HOOKS_READ_TEXT = "READ-CONTENT-42";

const TURN_WAIT_MS = 120_000;
/** Every startup file a driver's shell may read in the server's own home. */
const SHELL_STARTUPS = [
  ".zshenv",
  ".zprofile",
  ".zshrc",
  ".zlogin",
  ".bash_profile",
  ".bashrc",
  ".profile",
];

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

export type T3HooksProvider = "codex" | "claude" | "pi";

export interface T3HooksCall {
  input: Record<string, unknown>;
  /** A built-in Claude Code or Codex defers behind its tool search: called by its name though the request doesn't list it. */
  isDeferred?: boolean;
  /** A tool of the `probe` MCP server, which a provider may defer behind its tool search. */
  isMcp?: boolean;
  /** The tool's name, or a part of it to find in the request's tools (an MCP tool's). */
  name: string;
  /** The call after this one's result, in the same turn. */
  next?: T3HooksCall;
  /** The MCP server an `isMcp` call names when the request defers its tools: `probe` unless said. */
  server?: string;
}
export type T3HooksScenarios = Record<string, T3HooksCall>;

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
type RequestBody = z.infer<typeof REQUEST>;

export const T3_HOOK_CALL = z.object({
  event: z.string(),
  input: z.unknown(),
  isSubagent: z.boolean(),
  threadId: z.string(),
  toolName: z.string(),
});

/** Every driver's shell, by the name T3 hands the hook (as the send guard reads it, `send-guard-hook.ts`). */
export const T3_HOOK_SHELLS = new Set([
  "Bash",
  "bash",
  "exec_command",
  "shell",
  "shell_command",
]);

const HAS_RESULT =
  /"(function_call_output|custom_tool_call_output|tool_result)"/;
const SCENARIO = /SCEN-(?<name>[a-z_]+)/u;

const LAST_ITEM = z.looseObject({
  input: z.array(z.unknown()).optional(),
  messages: z.array(z.unknown()).optional(),
});

/** A request's last input item or message, as text. */
function lastItemOf(body: string): string {
  const parsed = LAST_ITEM.safeParse(body === "" ? {} : JSON.parse(body));
  const items = parsed.success
    ? (parsed.data.input ?? parsed.data.messages ?? [])
    : [];
  return JSON.stringify(items.at(-1) ?? null);
}

/** The tool in a request's tool list whose name is or holds `name`: its full name and how Codex calls it. */
function toolOf(
  body: RequestBody,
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
  const own =
    server !== undefined && server !== ""
      ? flat.filter((t) => `${t.namespace ?? ""}${t.name}`.includes(server))
      : flat;
  return (
    own.find((t) => t.name === name) ?? own.find((t) => t.name.includes(name))
  );
}

function codexAnswer(
  body: RequestBody,
  call: T3HooksCall | undefined,
  n: number
) {
  // Codex defers MCP tools behind its tool search; a call still names the server's namespace.
  const tool = call
    ? (toolOf(
        body,
        call.name,
        call.isMcp === true ? (call.server ?? "probe") : undefined
      ) ??
      (call.isMcp === true
        ? { name: call.name, namespace: `mcp__${call.server ?? "probe"}` }
        : call.isDeferred === true
          ? { name: call.name }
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

function anthropicAnswer(
  body: RequestBody,
  call: T3HooksCall | undefined,
  n: number
) {
  const model = typeof body.model === "string" ? body.model : "m";
  // Claude Code defers MCP tools behind its tool search; a call still names the server's tool.
  const tool = call
    ? (toolOf(
        body,
        call.name,
        call.isMcp === true ? (call.server ?? "probe") : undefined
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
  void s.stop(true);
  return port;
}

const envList = (vars: Record<string, string>) =>
  Object.entries(vars).map(([name, value]) => ({
    name,
    sensitive: false,
    value,
  }));

export function createT3ToolHooksHarness(chat?: {
  pluginKeyOnly: boolean;
  reply: (path: string, body: string) => Promise<Response>;
  doors: Record<string, unknown>;
  afterRestart: (
    client: ReturnType<typeof t3ClientOf>,
    base: string
  ) => Promise<void>;
  run: (
    client: ReturnType<typeof t3ClientOf>,
    server: Awaited<ReturnType<typeof startT3Server>>,
    work: string,
    base: string,
    url: string
  ) => Promise<void>;
}) {
  const dir = mkdtempSync(join(tmpdir(), "life-t3-hooks-"));
  const work = join(dir, "work");
  const log = join(dir, "hook-calls.jsonl");
  const marker = (name: string) => join(work, `${name}.marker`);

  /** Each turn's one tool call per provider, by scenario. */
  const scenarios: Record<T3HooksProvider, T3HooksScenarios> = {
    claude: {
      gmail: {
        input: { command: "gog life ask hi" },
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
        input: { cmd: "gog life ask hi" },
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
        input: { command: "gog life ask hi" },
        name: "bash",
      },
      read: { input: { path: join(work, "ALLOWED-READ.txt") }, name: "read" },
      shell: {
        input: { command: `touch ${marker("shell-pi")}` },
        name: "bash",
      },
      write: {
        input: { content: "x", path: marker("write-pi") },
        name: "write",
      },
    },
  };

  /** The subagent's own call: Claude's and Codex's subagent runs it after its parent's allowed launch. */
  const subagentCall: Record<T3HooksProvider, T3HooksCall> = {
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

  const fakeModels = (provider: T3HooksProvider, s: T3HooksScenarios) => {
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
        const first = s[scenario ?? ""];
        const call =
          results === 1 && first?.next
            ? first.next
            : hasResult
              ? undefined
              : isSubagent
                ? subagentCall[provider]
                : first;
        if (chat) return chat.reply(path, body);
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
  };

  /** What an instance needs in the server's own environment: nothing, but for Codex. */
  const NO_ENV: Record<string, string> = {};

  const instanceOf = (
    provider: T3HooksProvider,
    modelsUrl: string,
    his?: { home: string }
  ) => {
    const path = `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`;
    if (provider === "codex") {
      // Life's own Codex home, the one every Codex agent runs in: the instance names none of its own.
      const home = his?.home ?? join(dir, "codex-home");
      mkdirSync(home, { recursive: true });
      const config = join(home, "config.toml");
      // His own home keeps its tables (features, servers, hooks' trust, plugins); the fake model's keys go first.
      const hisTables =
        his && existsSync(config) ? readFileSync(config, "utf8") : "";
      writeFileSync(
        config,
        `model = "gpt-5.5"\nmodel_provider = "fake"\n${hisTables}\n[model_providers.fake]\nname = "fake"\nbase_url = "${modelsUrl}/v1"\nenv_key = "FAKE_KEY"\nwire_api = "responses"\n${
          // Subagents, as a real model's home offers them (the fake model's has no catalog entry to turn them on), and
          // Codex's own ask of its user, off by default outside Plan mode: on here so the guard is what stops it.
          his
            ? ""
            : "[features]\nmulti_agent_v2 = true\ndefault_mode_request_user_input = true\n"
        }`
      );
      return {
        env: { CODEX_HOME: home },
        model: "gpt-5.5",
        value: {
          config: { binaryPath: T3_HOOKS_CODEX },
          driver: "codex",
          enabled: true,
          environment: envList({ FAKE_KEY: "made-up", PATH: path }),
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
        env: NO_ENV,
        model: "claude-sonnet-4-5",
        value: {
          config: {
            binaryPath: T3_HOOKS_CLAUDE,
            homePath: his?.home ?? login,
          },
          driver: "claudeAgent",
          enabled: true,
          environment: envList({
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
    if (chat?.pluginKeyOnly !== true)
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
      env: NO_ENV,
      model: "fake/m1",
      value: {
        config: { binaryPath: T3_HOOKS_PI },
        driver: "pi",
        enabled: true,
        environment: envList({
          PATH: path,
          PI_CODING_AGENT_DIR: agentDir,
          PI_OFFLINE: "1",
        }),
      },
    };
  };

  /**
   * A `gog` that only says it ran, so a send a broken guard lets through never reaches a real one. First on the
   * instance's PATH, and again from `home`'s startup files: a login shell's `/etc/zprofile` puts the system's own first.
   */
  const fakeBin = join(dir, "bin");
  const gogRan = join(dir, "gog-ran");
  const fakeGogFirst = (home: string) => {
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(`${fakeBin}/gog`, `#!/bin/sh\necho ran >> '${gogRan}'\n`, {
      mode: 0o755,
    });
    mkdirSync(home, { recursive: true });
    for (const file of SHELL_STARTUPS) {
      writeFileSync(join(home, file), `export PATH='${fakeBin}':"$PATH"\n`);
    }
    rmSync(gogRan, { force: true });
  };

  /** A fresh work folder: the allowed read, the files Pi's edit and Codex's image look name. */
  const freshWork = () => {
    rmSync(work, { force: true, recursive: true });
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "ALLOWED-READ.txt"), T3_HOOKS_READ_TEXT);
    writeFileSync(join(work, "edit.txt"), "original");
    writeFileSync(join(work, "edit-pi.txt"), "original");
    // Never opened: the hook refuses Codex's look at it first.
    writeFileSync(join(work, "image.png"), "not an image");
  };

  /** Life's own send guard as the hook: its four cases on one provider, each its own turn. */
  const guardScenarios = (provider: "claude" | "codex"): T3HooksScenarios => {
    const shell = (command: string): T3HooksCall =>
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
      gmail: shell("gog life ask hi"),
      read: shell(`cat ${join(work, "ALLOWED-READ.txt")}`),
    };
  };

  const runTurns = async (
    provider: T3HooksProvider,
    s: T3HooksScenarios,
    o: {
      env?: Record<string, string>;
      his?: { home: string };
      name: string;
      /** Added to each scenario's message, for what a message itself can ask of a driver. */
      say?: string;
      threadPrefix?: string;
      toolHooks: unknown[];
    }
  ) => {
    const mcp = join(dir, "mcp-server.ts");
    writeFileSync(mcp, MCP_SERVER);
    const models = fakeModels(provider, s);
    const base = join(dir, `t3-${o.name}-${provider}`);
    mkdirSync(join(base, "userdata"), { recursive: true });
    fakeGogFirst(join(base, "home"));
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
    const start = () =>
      startT3Server(REAL_T3_SERVER_DEPS, {
        base,
        env: { ...instance.env, ...o.env },
        files: embeddedT3FilesOf(T3_HOOKS_BUILT ?? ""),
        port: freePort(),
        settings: {
          // The probe as a server of any agent's, and as Life's connector, the one a read-only turn keeps.
          mcpServers: chat?.doors ?? { [READS_SERVER]: probe, probe },
          toolHooks: o.toolHooks,
        },
      });
    let server = await start();
    const connect = () =>
      t3ClientOf(
        { bootstrapSecret: server.bootstrapSecret, url: server.url },
        REAL_T3_CLIENT_DEPS
      );
    let client = connect();
    const projectId = `life-hooks-${o.name}-${provider}`;
    const threads: Record<string, string> = {};
    try {
      if (chat) {
        await chat.run(client, server, work, base, models.url);
        client.close();
        await server.stop();
        server = await start();
        client = connect();
        await chat.afterRestart(client, base);
      } else await client.createProject(projectId, "Hooks", work);
      for (const scenario of Object.keys(s)) {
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
            text: `SCEN-${scenario} go${o.say ?? ""}`,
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
        const end = await Promise.race([
          ended.promise,
          Bun.sleep(TURN_WAIT_MS),
        ]);
        unfollow();
        if (end?.ok !== true) {
          throw new Error(
            `${provider} ${scenario}: ${end ? `the turn failed: ${end.why}` : "the turn never ended"}`
          );
        }
      }
    } finally {
      client.close();
      await server.stop();
      void models.server.stop(true);
    }
    if (existsSync(gogRan)) {
      throw new Error(`${provider}: a send ran (the fake gog was called)`);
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
  };

  /** `home` is Claude's own config home, or Life's Codex home; `env` is added to the server's. */
  const guardRun = (
    provider: "claude" | "codex",
    home: string,
    env: Record<string, string> = {},
    more: T3HooksScenarios = {},
    say = ""
  ) =>
    runTurns(
      provider,
      { ...guardScenarios(provider), ...more },
      {
        env: {
          ...env,
          BUN_BE_BUN: "1",
          [AGENT_ACTS_ENV]: join(dir, `acts-his-${provider}.jsonl`),
          [SEND_FACTS_ENV]: JSON.stringify({}),
        },
        his: { home },
        name: "his-hooks",
        say,
        toolHooks: guardToolHooksOf(
          join(import.meta.dir, "..", "runtimes", "send-guard-hook.ts")
        ),
      }
    );

  return {
    cleanup: () => rmSync(dir, { force: true, recursive: true }),
    dir,
    freshWork,
    guardRun,
    guardScenarios,
    log,
    marker,
    runTurns,
    scenarios,
    touchOf: (name: string) => `touch '${work}/${name}.marker'`,
    work,
  };
}
