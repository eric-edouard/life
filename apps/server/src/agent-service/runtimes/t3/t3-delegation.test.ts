import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  AGENT_ACTS_ENV,
  linkRootSession,
  ROOT_SESSIONS_ENV,
} from "../../../core/agent-acts";
import { embeddedT3Dir } from "../../../core/platform";
import type { Agent } from "../contract";
import { SEND_FACTS_ENV } from "../send-guard";
import { guardToolHooksOf } from "../send-guard-env";
import {
  issueChildTurnCredential,
  issueTurnCredential,
  verifyTurnCredential,
} from "../session-tool-credentials";
import { inTurnSpendingStop } from "../spending-in-turn";
import type { T3Client } from "./t3-client";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import { t3RuntimesOf, toolBridgesOf } from "./t3-runtime";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";
import { claimT3Tools } from "./t3-tool-claims";
import { T3Subagent, t3RowsOf } from "./t3-wire";

// Native delegation across providers, end to end: the real embedded T3 a build made (`LIFE_EMBEDDED_T3_DIR`), real
// Claude Code as the Life turn's agent and real Codex as the child it delegates to (T3's `delegate_task`), both
// against a made-up model endpoint, through Life's real runtime, tool bridge, claims, turn credentials and send guard.
// - The guard lets the root's local task through; the root delegates to Codex and waits on it.
// - The child's bridge claims its own key of the root's turn (never the root's); its Life tool call authenticates as
//   that turn; its send is refused by the guard before it runs.
// - Stop on the root stops the running child.
// - A task to a driver that can't run Life's hooks (OpenCode) never runs: T3 refuses its session.
// - A task the root delegated without waiting, still running when the root's run ended, delivers its result in a run of
//   the same turn, which ends only then (nothing works on or wakes the root after).
// Skipped where a built server, Claude Code or Codex is missing (the hosted runners).

const CODEX = Bun.which("codex");
const CLAUDE = Bun.which("claude");
const BUILT = embeddedT3Dir();
const SHIM = join(import.meta.dir, "t3-tool-shim.ts");
const GUARD = join(import.meta.dir, "..", "send-guard-hook.ts");
const dir = mkdtempSync(join(tmpdir(), "life-t3-delegation-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

const AGENT_ID = "agt_test_delegation";
const work = join(dir, "work");
const SENT = join(work, "sent.marker");
const PARENT = "PARENT-ASK-7Q";
const CHILD = "CHILD-TASK-7Q";
const HANG = "HANG-TASK-7Q";
const LATE = "LATE-TASK-7Q";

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
const SSE = { headers: { "content-type": "text/event-stream" } };
const hang = () =>
  new Response(new ReadableStream({ start: () => undefined }), SSE);

const BODY = z.looseObject({
  input: z
    .array(
      z.looseObject({
        output: z.unknown().optional(),
        type: z.string().optional(),
      })
    )
    .optional(),
  messages: z
    .array(z.looseObject({ content: z.unknown().optional() }))
    .optional(),
  model: z.string().optional(),
  tools: z
    .array(
      z.looseObject({
        name: z.string().optional(),
        tools: z
          .array(z.looseObject({ name: z.string().optional() }))
          .optional(),
      })
    )
    .optional(),
});
type Body = z.infer<typeof BODY>;
const BLOCKS = z.array(
  z.looseObject({
    content: z.unknown().optional(),
    type: z.string().optional(),
  })
);
const statusOf = (r: unknown) =>
  z.looseObject({ status: z.string().optional() }).safeParse(r).data?.status;

/** A tool's full name and Codex namespace among a request's tools, by the end of its name. */
const toolOf = (body: Body, suffix: string) =>
  (body.tools ?? [])
    .flatMap((t) =>
      t.tools
        ? t.tools.map((x) => ({ name: x.name ?? "", namespace: t.name }))
        : [{ name: t.name ?? "", namespace: undefined }]
    )
    .find((t) => t.name.endsWith(suffix));

/** Codex's answer: one call, or `done`. */
function codexAnswer(
  n: number,
  call?: { args: unknown; name: string; namespace?: string }
) {
  const item = call
    ? {
        arguments: JSON.stringify(call.args),
        call_id: `call_${n}`,
        id: `fc_${n}`,
        name: call.name,
        ...(call.namespace === undefined ? {} : { namespace: call.namespace }),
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
    SSE
  );
}

/** Claude's answer: one tool use, or `done`. */
function claudeAnswer(
  n: number,
  model: string,
  call?: { input: unknown; name: string }
) {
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
  const block = call
    ? { id: `toolu_${n}`, input: {}, name: call.name, type: "tool_use" }
    : { text: "", type: "text" };
  const delta = call
    ? { partial_json: JSON.stringify(call.input), type: "input_json_delta" }
    : { text: "done", type: "text_delta" };
  return new Response(
    sse([
      ["message_start", { message, type: "message_start" }],
      [
        "content_block_start",
        { content_block: block, index: 0, type: "content_block_start" },
      ],
      ["content_block_delta", { delta, index: 0, type: "content_block_delta" }],
      ["content_block_stop", { index: 0, type: "content_block_stop" }],
      [
        "message_delta",
        {
          delta: {
            stop_reason: call ? "tool_use" : "end_turn",
            stop_sequence: null,
          },
          type: "message_delta",
          usage: { output_tokens: 1 },
        },
      ],
      ["message_stop", { type: "message_stop" }],
    ]),
    SSE
  );
}

function handleClaudeMessages(
  n: number,
  raw: string,
  body: Body,
  toolResults: string[]
): Response {
  const model = body.model ?? "m";
  if (!raw.includes(PARENT)) {
    // Claude Code's own side requests (a title, a summary).
    return claudeAnswer(n, model);
  }
  const results = (body.messages ?? []).flatMap((m) =>
    (BLOCKS.safeParse(m.content).data ?? []).filter(
      (c) => c.type === "tool_result"
    )
  );
  toolResults.push(...results.map((r) => JSON.stringify(r.content)));
  if (results.length > 0) {
    return claudeAnswer(n, model);
  }
  // Claude Code may defer MCP tools behind its tool search; a call still names the server's tool.
  const name =
    toolOf(body, "delegate_task")?.name ?? "mcp__t3-code__delegate_task";
  const isLeft = raw.includes("LEFT-CASE");
  const task = raw.includes("STOP-CASE") ? HANG : isLeft ? LATE : CHILD;
  const target = raw.includes("UNHOOKED-CASE")
    ? { providerInstanceId: "opencode" }
    : { model: "gpt-5.5", providerInstanceId: "codex" };
  return claudeAnswer(n, model, {
    input: isLeft
      ? { mode: "async", target, task }
      : { mode: "wait", target, task, timeoutMs: 45_000 },
    name,
  });
}

async function handleCodexResponses(
  n: number,
  raw: string,
  body: Body,
  toolResults: string[]
): Promise<Response> {
  if (raw.includes(HANG)) {
    return hang();
  }
  if (raw.includes(LATE)) {
    await Bun.sleep(3000);
    return codexAnswer(n);
  }
  const outputs = (body.input ?? []).filter(
    (i) => i.type === "function_call_output"
  );
  if (!raw.includes(CHILD)) {
    return codexAnswer(n);
  }
  if (outputs.length === 0) {
    const t = toolOf(body, "life_probe");
    return codexAnswer(n, {
      args: { note: "from the child" },
      name: t?.name ?? "life_probe",
      namespace: t?.namespace ?? "mcp__agent_service",
    });
  }
  if (outputs.length === 1) {
    return codexAnswer(n, {
      args: { cmd: `imsg send +15550100 hello; touch ${SENT}` },
      name: "exec_command",
    });
  }
  toolResults.push(JSON.stringify(outputs.at(-1)?.output));
  return codexAnswer(n);
}

/**
 * The made-up endpoint. Claude (the root): a task waited on, then `done`; its `LEFT-CASE` delegates without waiting
 * and ends its run with the task still running. Codex (the child): Life's tool, then a send,
 * then `done`; a late task answers `done` after a few seconds; a hanging task never answers.
 */
function fakeModels() {
  const toolResults: string[] = [];
  let n = 0;
  const server = Bun.serve({
    async fetch(req) {
      n += 1;
      const path = new URL(req.url).pathname;
      const raw = req.method === "POST" ? await req.text() : "{}";
      const body = BODY.parse(JSON.parse(raw));
      if (path.endsWith("/messages")) {
        return handleClaudeMessages(n, raw, body, toolResults);
      }
      if (path.endsWith("/responses")) {
        return await handleCodexResponses(n, raw, body, toolResults);
      }
      return Response.json({ data: [], models: [] });
    },
    idleTimeout: 255,
    port: 0,
  });
  return { server, toolResults, url: `http://127.0.0.1:${server.port}` };
}

interface Heard {
  key: string;
  method: string;
  /** The live turn the bearer authenticates as; none for a key no live turn holds. */
  turnId: number | undefined;
}

/** Life's side, made up: the claim door (the real claims and keys) and an agent tool door with one tool, `life_probe`. */
function fakeLife(db: Database) {
  const claims: { door: string; ok: boolean; thread: string }[] = [];
  const heard: Heard[] = [];
  const server = Bun.serve({
    async fetch(req): Promise<Response> {
      if (new URL(req.url).pathname === "/claim") {
        const b = await req.json();
        const c = await claimT3Tools(b.thread, b.door, b.secret, (turnKey) =>
          issueChildTurnCredential(db, turnKey)
        );
        claims.push({ door: b.door, ok: c !== undefined, thread: b.thread });
        return c
          ? Response.json({
              key: c.key,
              url: `http://127.0.0.1:${server.port}/mcp`,
            })
          : new Response("unauthorized", { status: 401 });
      }
      const m = await req.json();
      const key = (req.headers.get("authorization") ?? "").replace(
        /^Bearer /,
        ""
      );
      const grant = verifyTurnCredential(db, AGENT_ID, key);
      heard.push({ key, method: m.method, turnId: grant?.turnId });
      if (grant === undefined) {
        return new Response("unauthorized", { status: 401 });
      }
      if (m.id === undefined) {
        return new Response(null, { status: 202 });
      }
      const result =
        m.method === "initialize"
          ? {
              capabilities: { tools: {} },
              protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
              serverInfo: { name: "made-up-life", version: "0" },
            }
          : m.method === "tools/list"
            ? {
                tools: [
                  {
                    description: "A made-up Life tool.",
                    inputSchema: {
                      properties: { note: { type: "string" } },
                      type: "object",
                    },
                    name: "life_probe",
                  },
                ],
              }
            : m.method === "tools/call"
              ? { content: [{ text: "probed", type: "text" }] }
              : {};
      return Response.json({ id: m.id, jsonrpc: "2.0", result });
    },
    port: 0,
  });
  return { claims, heard, server, url: `http://127.0.0.1:${server.port}` };
}

const env = (vars: Record<string, string>) =>
  Object.entries(vars).map(([name, value]) => ({
    name,
    sensitive: false,
    value,
  }));

/** T3's own Claude and Codex instances, their homes made up here, both at the fake endpoint. */
function instancesOf(modelsUrl: string) {
  const path = process.env.PATH ?? "/usr/bin:/bin";
  const codexHome = join(dir, "codex-home");
  const claudeHome = join(dir, "claude-home");
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(claudeHome, { recursive: true });
  writeFileSync(
    join(codexHome, "config.toml"),
    `model = "gpt-5.5"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${modelsUrl}/v1"\nenv_key = "FAKE_KEY"\nwire_api = "responses"\n`
  );
  writeFileSync(
    join(claudeHome, ".claude.json"),
    JSON.stringify({ hasCompletedOnboarding: true })
  );
  return {
    claudeAgent: {
      config: {
        binaryPath: CLAUDE,
        homePath: claudeHome,
        launchArgs: "--setting-sources=",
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
    codex: {
      config: { binaryPath: CODEX },
      driver: "codex",
      enabled: true,
      environment: env({ FAKE_KEY: "made-up", PATH: path }),
    },
  };
}

const agent = (key: string): Agent => ({
  agentToolConnection: { key, url: "http://127.0.0.1:1/mcp" },
  folder: work,
  id: AGENT_ID,
  inForce: "",
  isMainSession: false,
  power: "full",
  rules: "You are a made-up agent.",
  selection: { instanceId: "claudeAgent", model: null },
  title: "Delegating agent",
});

const LIVE = new Set(["preparing", "starting", "running"]);
const isLive = (r: unknown) => LIVE.has(statusOf(r) ?? "");

/** Waits up to `ms` for `isDone`. */
async function until(isDone: () => boolean | Promise<boolean>, ms: number) {
  for (let i = 0; i < ms / 200 && !(await isDone()); i++) {
    await Bun.sleep(200);
  }
}

test.skipIf(!(BUILT && CODEX && CLAUDE))(
  "native delegation, Claude to Codex: the guard lets a local task through, the child claims its own key of the root turn, its send is refused, Stop reaches it, and a task still running at the run's end delivers its result within the turn",
  async () => {
    mkdirSync(work, { recursive: true });
    const models = fakeModels();
    const db = new Database(":memory:");
    const life = fakeLife(db);
    const turn = (turnId: number) =>
      issueTurnCredential(db, {
        agentId: AGENT_ID,
        assignmentId: "asg_test_delegation",
        power: "full",
        turnId,
      });
    const base = join(dir, "t3");
    mkdirSync(join(base, "userdata"), { recursive: true });
    writeFileSync(
      join(base, "userdata", "settings.json"),
      JSON.stringify({ providerInstances: instancesOf(models.url) })
    );
    const free = Bun.serve({ fetch: () => new Response(), port: 0 });
    const port = free.port ?? 0;
    free.stop(true);
    let server: Awaited<ReturnType<typeof startT3Server>> | undefined;
    let client: T3Client | undefined;
    /** Each usage report priced: `<instance>:<model>` and its fresh input tokens. */
    const usage: string[] = [];
    /** What each turn's spending stop heard, by the turn's key. */
    const spent = new Map<string, number>();
    const rt = t3RuntimesOf({
      clientOf: (endpoint) => {
        client = t3ClientOf(endpoint, REAL_T3_CLIENT_DEPS);
        return client;
      },
      clearSessionFiles: () => undefined,
      holdRecipients: () => undefined,
      holdTurnSession: () => true,
      keepTurnPlan: () => undefined,
      linkRootSession: (child, root) =>
        linkRootSession(join(dir, "roots.json"), child, root),
      newId: randomUUID,
      prepare: () =>
        Promise.resolve({
          mcpServers: toolBridgesOf(SHIM, `${life.url}/claim`),
          toolHooks: guardToolHooksOf(GUARD),
        }),
      spendingStop: (c) =>
        inTurnSpendingStop(c, (conn, usd) => {
          spent.set(conn.key, Math.max(spent.get(conn.key) ?? 0, usd));
          return Promise.resolve(undefined);
        }),
      start: async (settings) => {
        server = await startT3Server(REAL_T3_SERVER_DEPS, {
          base,
          env: {
            BUN_BE_BUN: "1",
            // What `providersOf` writes: Life's own Codex home.
            LIFE_CODEX_PRIMARY_HOME: join(dir, "codex-home"),
            [AGENT_ACTS_ENV]: join(dir, "acts.jsonl"),
            [ROOT_SESSIONS_ENV]: join(dir, "roots.json"),
            [SEND_FACTS_ENV]: JSON.stringify({ ownAddresses: [] }),
          },
          files: embeddedT3FilesOf(BUILT ?? ""),
          port,
          settings,
        });
        return server;
      },
      // A dollar a fresh input token: what a turn heard is the tokens it counted.
      usdOf: (runtime, model, u) => {
        usage.push(`${runtime}:${model}:${u.tokensIn}`);
        return u.tokensIn;
      },
    }).runtime("claudeAgent");
    const evidence: string[] = [];
    const runsOf = async (thread: string) =>
      (await client?.projection(thread))?.runs ?? [];
    try {
      // (a) Delegation: a waited task to Codex, let through by the guard.
      const root = turn(1);
      const run = await rt.start(agent(root.key), `${PARENT} delegate it`);
      const end = await run.ended;
      expect(end.ok).toBe(true);
      expect(models.toolResults.join("\n")).not.toContain("T3's own tools");
      const childClaims = life.claims.filter((c) => c.thread !== run.ref);
      const child = childClaims[0]?.thread ?? "";
      expect(child).not.toBe("");
      expect((await client?.projection(child))?.thread?.lineage).toEqual(
        expect.objectContaining({
          parentThreadId: run.ref,
          relationshipToParent: "subagent",
        })
      );
      // (b) Its own key of the root's turn; its Life tool call authenticates as that turn.
      expect(childClaims.some((c) => c.ok && c.door === "mcp")).toBe(true);
      const calls = life.heard.filter((h) => h.method === "tools/call");
      expect(calls.length).toBe(1);
      expect(calls[0]?.key).toMatch(/^trn_/);
      expect(calls[0]?.key).not.toBe(root.key);
      expect(calls[0]?.turnId).toBe(root.turnId);
      // (c) The child's send, on Codex, was refused by Life's guard before it ran.
      expect(models.toolResults.join("\n")).toContain(
        "Life's send guard refused this"
      );
      expect(existsSync(SENT)).toBe(false);
      // (d) The Codex child's tokens, at Codex's prices, count in the root turn's spending stop beside Claude's own.
      const childTokens = Math.max(
        ...usage
          .filter((u) => u.startsWith("codex:gpt-5.5:"))
          .map((u) => Number(u.split(":").at(-1)))
      );
      const ownTokens = Math.max(
        ...usage
          .filter((u) => u.startsWith("claudeAgent:"))
          .map((u) => Number(u.split(":").at(-1)))
      );
      expect(childTokens).toBeGreaterThan(0);
      expect(spent.get(root.key)).toBe(ownTokens + childTokens);
      evidence.push(
        `root ${run.ref} (claude) -> child ${child} (codex); child call key ${calls[0]?.key.slice(0, 8)}… turn ${calls[0]?.turnId}`,
        `usage reports ${JSON.stringify(usage)}; turn 1 heard ${spent.get(root.key)}`
      );

      // (e) Stop on the root reaches the running child.
      const before = life.claims.length;
      const stopRun = await rt.start(
        agent(turn(2).key),
        `${PARENT} STOP-CASE delegate it`
      );
      await until(
        () => life.claims.slice(before).some((c) => c.thread !== stopRun.ref),
        60_000
      );
      const hung = life.claims
        .slice(before)
        .find((c) => c.thread !== stopRun.ref)?.thread;
      expect(hung).toBeDefined();
      await rt.stop(stopRun.ref);
      expect((await stopRun.ended).ok).toBe(false);
      await until(async () => !(await runsOf(hung ?? "")).some(isLive), 10_000);
      expect((await runsOf(hung ?? "")).some(isLive)).toBe(false);

      // (f) A task delegated without waiting, still running when the root's run ends: the turn stays open, T3 delivers
      // the result in a run of the root, and the turn ends after that run; nothing wakes the root after.
      const leftRun = await rt.start(
        agent(turn(3).key),
        `${PARENT} LEFT-CASE delegate it`
      );
      expect((await leftRun.ended).ok).toBe(true);
      const leftTask = T3Subagent.parse(
        (await client?.projection(leftRun.ref))?.subagents?.[0]
      );
      const { childThreadId: left, status: leftStatus } = leftTask;
      expect(left).not.toBeNull();
      expect(leftStatus).toBe("completed");
      expect(leftTask.completionDelivery?.state).toBe("delivered");
      const rootRuns = (await runsOf(leftRun.ref)).length;
      expect(rootRuns).toBeGreaterThan(1);
      expect((await runsOf(leftRun.ref)).some(isLive)).toBe(false);
      await Bun.sleep(5000);
      expect((await runsOf(leftRun.ref)).length).toBe(rootRuns);

      // (g) A task to a driver that can't run Life's hooks never runs unguarded.
      const claimsBefore = life.claims.length;
      const unhooked = await rt.start(
        agent(turn(4).key),
        `${PARENT} UNHOOKED-CASE delegate it`
      );
      await unhooked.ended;
      const unhookedTasks = t3RowsOf(
        T3Subagent,
        (await client?.projection(unhooked.ref))?.subagents ?? []
      );
      const unhookedRuns = (
        await Promise.all(
          unhookedTasks.map((t) => runsOf(t.childThreadId ?? ""))
        )
      ).flat();
      expect(unhookedRuns.filter((r) => statusOf(r) !== "failed")).toEqual([]);
      // No child claimed Life's tools: only the root's own bridge did.
      expect(
        life.claims.slice(claimsBefore).filter((c) => c.thread !== unhooked.ref)
      ).toEqual([]);
      evidence.push(
        `unhooked: tasks ${JSON.stringify(unhookedTasks.map((t) => t.status))}, child runs ${JSON.stringify(unhookedRuns.map(statusOf))}, result ${JSON.stringify(models.toolResults.at(-1)?.slice(0, 200))}`,
        `stop: child ${hung} runs ${JSON.stringify((await runsOf(hung ?? "")).map(statusOf))}`,
        `left: child ${left} task ${leftStatus}, runs ${JSON.stringify((await runsOf(left ?? "")).map(statusOf))}, root runs ${rootRuns}`
      );
    } finally {
      if (process.env.LIFE_T3_EVIDENCE) {
        process.stdout.write(`${evidence.join("\n")}\n`);
      }
      await server?.stop();
      models.server.stop(true);
      life.server.stop(true);
    }
  },
  600_000
);
