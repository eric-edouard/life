import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_HEADING } from "../../../core/life-names";
import { untilAnswers } from "../../../core/proc";
import { CODEX_HOME, readCodexBlock } from "../../../models/runtime-auth";
import {
  runtimeFakeCommand,
  runtimeFakeProgram,
  runtimeFakeShell,
} from "../../test-support/runtime-fakes";
import {
  TEST_LAUNCH_WITHIN_MS,
  TEST_RUNTIME_TIMEOUT_MS,
} from "../../test-support/test-launch";
import { connectorReadsOf } from "../connector-reads";
import type { Agent, Update } from "../contract";
import { READS_SERVER, SessionLive } from "../contract";
import { agentToolConnectionOf } from "../session-tool-credentials";
import {
  approvalReplyOf,
  codexAppRuntime,
  codexHooksArgOf,
  codexServerSpecOf,
  codexThreadParamsOf,
  MAIN_SESSION_CODEX,
  SECOND_LIFE_CODEX,
} from "./codex-app-runtime";
import { codexServerOf } from "./codex-server";
import { CODEX_GUARD_KEY } from "./codex-sessions";

setDefaultTimeout(TEST_RUNTIME_TIMEOUT_MS);

const agent: Agent = {
  agentToolConnection: agentToolConnectionOf("agt_0123456789ab"),
  effort: "low",
  folder: tmpdir(),
  id: "agt_0123456789ab",
  model: "gpt-5.4",
  rules: "Follow the brief.",
  title: "Agent: Test",
};

let fakeDir = "";
let fakeCodex = "";
let logFile = "";
const shellWas = process.env.SHELL;

beforeAll(() => {
  fakeDir = mkdtempSync(join(tmpdir(), "life-codex-app-"));
  logFile = join(fakeDir, "rpc.jsonl");
  writeFileSync(logFile, "");
  process.env.SHELL = runtimeFakeShell(
    'CODEX_API_KEY=sk-codex OPENAI_API_KEY=sk-openai LIFE_TEST_LOGIN=ok exec sh -c "$2"'
  );

  // Fake codex app-server script run by Bun: records every incoming JSON-RPC message + LIFE_DESK_AGENT and replies.
  fakeCodex = runtimeFakeProgram(
    `
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.LIFE_RUNTIME_FAKE_DIR;
if (process.argv[2] === "login") {
  const isOut = existsSync(join(dir, "signed-out"));
  console.log(isOut ? "Not logged in" : "Logged in using ChatGPT");
  process.exit(isOut ? 1 : 0);
}
const log = join(dir, "rpc.jsonl");
let threadCounter = 0;
let turnCounter = 0;
let cumInput = 0;
let cumCached = 0;
let cumOutput = 0;
let cumReasoning = 0;
let activeTurn = null;
let buffer = "";
process.stdin.setEncoding("utf8");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
// Its input's end is Life closing it: a test waits on this line, never on a clock.
process.stdin.on("end", () => existsSync(log) && appendFileSync(log, JSON.stringify({ agent: process.env.LIFE_DESK_AGENT, msg: { method: "<end>" } }) + "\\n"));
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    appendFileSync(log, JSON.stringify({ agent: process.env.LIFE_DESK_AGENT, argv: process.argv.slice(2), msg }) + "\\n");
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { userAgent: "fake-codex/1" } });
    } else if (msg.method === "thread/start") {
      threadCounter += 1;
      const started = { id: msg.id, result: { thread: { id: "thr_" + threadCounter } } };
      if (msg.params?.slow) {
        setTimeout(() => send(started), 60);
        continue;
      }
      send(started);
    } else if (msg.method === "thread/resume") {
      if (msg.params.threadId === "busy") {
        send({ id: msg.id, error: { message: "thread busy already has an active writer" } });
        continue;
      }
      if (existsSync(join(dir, "resume-replays-none"))) {
        send({ id: msg.id, result: { thread: { id: msg.params.threadId } } });
        continue;
      }
      // Simulate lifetime cumulative thread totals replayed from rollout during thread/resume.
      cumInput = 1000;
      cumCached = 200;
      cumOutput = 100;
      cumReasoning = 20;
      send({ method: "thread/tokenUsage/updated", params: { threadId: msg.params.threadId, tokenUsage: { last: { cachedInputTokens: 200, cacheWriteInputTokens: 0, inputTokens: 1000, outputTokens: 100, reasoningOutputTokens: 20, totalTokens: 1100 }, modelContextWindow: 200000, total: { cachedInputTokens: cumCached, cacheWriteInputTokens: 0, inputTokens: cumInput, outputTokens: cumOutput, reasoningOutputTokens: cumReasoning, totalTokens: cumInput + cumOutput } }, turnId: "prev_turn" } });
      send({ id: msg.id, result: { thread: { id: msg.params.threadId } } });
    } else if (msg.method === "turn/start") {
      turnCounter += 1;
      const turnId = "turn_" + turnCounter;
      const text = msg.params.input?.[0]?.text ?? "";
      if (text.includes("[early-invalid]")) {
        const threadId = msg.params.threadId;
        activeTurn = { threadId, turnId };
        for (let n = 0; n < 5; n++) {
          const item = { id: "bad"+n, type: "mcpToolCall", server: "desk", tool: "read_note", status: "failed", result: { content: [{type:"text", text:"Input validation error: Invalid arguments for tool read_note: id: Invalid input"}] } };
          send({ method: "item/completed", params: {item, threadId, turnId} });
        }
        send({ id: msg.id, result: { turn: { id: turnId } } });
        continue;
      }
      if (text.includes("[stale]")) {
        const threadId = msg.params.threadId;
        send({ method: "turn/completed", params: { threadId, turn: { id: "old", status: "completed" } } });
        send({ id: msg.id, result: { turn: { id: turnId } } });
        send({ method: "item/agentMessage/delta", params: { delta: "old", threadId, turnId: "old" } });
        send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "failed", error: { message: "current" } } } });
        continue;
      }
      if (text.includes("[slow-start]")) {
        activeTurn = { threadId: msg.params.threadId, turnId };
        setTimeout(() => {
          send({ id: msg.id, result: { turn: { id: turnId, status: "inProgress" } } });
        }, 40);
        continue;
      }
      send({ id: msg.id, result: { turn: { id: turnId, status: "inProgress" } } });
      if (text.includes("[hang]")) {
        activeTurn = { noReply: text.includes("[no-reply]"), threadId: msg.params.threadId, turnId };
        send({ method: "item/agentMessage/delta", params: { delta: "working...", itemId: "i1", threadId: msg.params.threadId, turnId } });
        continue;
      }
      if (text.includes("[fail]")) {
        send({ method: "turn/completed", params: { threadId: msg.params.threadId, turn: { error: { message: "provider down" }, id: turnId, status: "failed" } } });
        continue;
      }
      // OpenAI/Codex token semantics: inputTokens (60) includes cachedInputTokens (10); outputTokens (8) includes reasoningOutputTokens (3).
      cumInput += 60;
      cumCached += 10;
      cumOutput += 8;
      cumReasoning += 3;
      send({ method: "item/started", params: { item: { arguments: { query: "coffee" }, id: "mcp_1", server: "life_connector", tool: "search", type: "mcpToolCall" }, threadId: msg.params.threadId, turnId } });
      send({ method: "item/completed", params: { item: { arguments: { query: "coffee" }, id: "mcp_1", server: "life_connector", status: "completed", tool: "search", type: "mcpToolCall" }, threadId: msg.params.threadId, turnId } });
      send({ method: "item/agentMessage/delta", params: { delta: "codex:" + text, itemId: "i1", threadId: msg.params.threadId, turnId } });
      send({ method: "thread/tokenUsage/updated", params: { threadId: msg.params.threadId, tokenUsage: { last: { cachedInputTokens: 10, cacheWriteInputTokens: 0, inputTokens: 60, outputTokens: 8, reasoningOutputTokens: 3, totalTokens: 68 }, modelContextWindow: 200000, total: { cachedInputTokens: cumCached, cacheWriteInputTokens: 0, inputTokens: cumInput, outputTokens: cumOutput, reasoningOutputTokens: cumReasoning, totalTokens: cumInput + cumOutput } }, turnId } });
      send({ method: "turn/completed", params: { threadId: msg.params.threadId, turn: { error: null, id: turnId, status: "completed" } } });
    } else if (msg.method === "thread/compact/start") {
      send({ id: msg.id, result: {} });
      const t = { threadId: msg.params.threadId, turnId: "compact_" + msg.params.threadId };
      if (existsSync(join(dir, "compact-hangs"))) continue;
      if (existsSync(join(dir, "compact-fails"))) {
        send({ method: "turn/completed", params: { threadId: t.threadId, turn: { error: { message: "Test: compaction failed" }, id: t.turnId, status: "failed" } } });
        continue;
      }
      send({ method: "turn/started", params: { threadId: t.threadId, turn: { id: t.turnId, status: "inProgress" } } });
      send({ method: "item/completed", params: { item: { id: "c1", type: "contextCompaction" }, ...t } });
      // Its summary's tokens, on the thread's running total as any turn's.
      if (!existsSync(join(dir, "compact-spends-none"))) {
        cumInput += 500;
        cumOutput += 40;
      }
      send({ method: "thread/tokenUsage/updated", params: { threadId: t.threadId, tokenUsage: { total: { cachedInputTokens: cumCached, cacheWriteInputTokens: 0, inputTokens: cumInput, outputTokens: cumOutput, reasoningOutputTokens: cumReasoning, totalTokens: cumInput + cumOutput } }, turnId: t.turnId } });
      send({ method: "turn/completed", params: { threadId: t.threadId, turn: { error: null, id: t.turnId, status: "completed" } } });
    } else if (msg.method === "turn/steer") {
      send({ id: msg.id, result: {} });
    } else if (msg.method === "thread/unsubscribe") {
      send({ id: msg.id, result: { status: "unsubscribed" } });
    } else if (msg.method === "turn/interrupt") {
      if (!activeTurn?.noReply) send({ id: msg.id, result: {} });
      if (activeTurn && activeTurn.turnId === msg.params.turnId) {
        const t = activeTurn;
        activeTurn = null;
        send({ method: "turn/completed", params: { threadId: t.threadId, turn: { error: null, id: t.turnId, status: "interrupted" } } });
      }
    }
  }
});
`,
    { LIFE_RUNTIME_FAKE_DIR: fakeDir }
  );
});

afterAll(() => {
  process.env.SHELL = shellWas;
  if (fakeDir) {
    rmSync(fakeDir, { force: true, recursive: true });
  }
});

test("codexHooksArgOf formats startup -c hooks=... matching CODEX_GUARD_KEY", () => {
  const arg = codexHooksArgOf({
    [CODEX_GUARD_KEY]: { trusted_hash: "sha256:abc" },
  });
  expect(arg).toContain("hooks={PreToolUse=[");
  expect(arg).toContain(JSON.stringify(CODEX_GUARD_KEY));
  expect(arg).toContain('trusted_hash="sha256:abc"');
});

test("the server's spec and a thread's params configure own Life vs second Life isolation, hooks, mcp_servers, developerInstructions and the thread's agent", async () => {
  const own = await codexServerSpecOf(true, {
    readCodexHooksTrust: async () => ({
      [CODEX_GUARD_KEY]: { trusted_hash: "sha256:abc" },
    }),
    readProgram: () => "/usr/local/bin/codex",
  });
  expect(own.command[0]).toBe("/usr/local/bin/codex");
  expect(own.command[1]).toBe("app-server");
  expect(own.command[2]).toBe("-c");
  expect(own.command[3]).toContain("hooks={PreToolUse=[");
  expect(own.env.NO_BROWSER).toBe("1");
  expect(own.env.CODEX_API_KEY).toBeUndefined();
  expect(own.env.OPENAI_API_KEY).toBeUndefined();
  expect(own.env.LIFE_SEND_GUARD).toBeTruthy();
  expect(own.env.LIFE_DESK_AGENT).toBeUndefined();
  const ownThread = codexThreadParamsOf(agent, true);
  expect(
    (ownThread.config as { shell_environment_policy: object })
      .shell_environment_policy
  ).toEqual({
    ignore_default_excludes: true,
    inherit: "all",
    set: { LIFE_DESK_AGENT: agent.id },
  });
  // An agent's thread compacts past 300k (`AGENT_CONTEXT_TOKENS`).
  expect(
    (ownThread.config as { model_auto_compact_token_limit: number })
      .model_auto_compact_token_limit
  ).toBe(300_000);
  expect(ownThread.approvalPolicy).toBe("never");
  expect(ownThread.sandbox).toBe("danger-full-access");
  expect(ownThread.developerInstructions).toBe(
    `${RULES_HEADING}\n\n${agent.rules}`
  );
  expect(
    (ownThread.config as { mcp_servers: Record<string, unknown> }).mcp_servers
      .desk
  ).toEqual({
    http_headers: { Authorization: `Bearer ${agent.agentToolConnection.key}` },
    url: agent.agentToolConnection.url,
  });

  // Second Life in a frozen copy: CODEX_HOME, SECOND_LIFE_CODEX, workspace-write + on-request, agent service + life_connector.
  const wasNow = process.env.LIFE_NOW;
  try {
    process.env.LIFE_NOW = "2026-11-10T09:00:00Z";
    const second = await codexServerSpecOf(false, {
      readProgram: () => "/usr/local/bin/codex",
    });
    const secondThread = codexThreadParamsOf(agent, false);
    expect(
      (secondThread.config as { shell_environment_policy: object })
        .shell_environment_policy
    ).toEqual({ set: { LIFE_DESK_AGENT: agent.id } });
    expect(second.command).toEqual(["/usr/local/bin/codex", "app-server"]);
    expect(second.env.CODEX_HOME).toBe(CODEX_HOME);
    expect(second.env.LIFE_SEND_GUARD).toBeUndefined();
    expect(secondThread.approvalPolicy).toBe("on-request");
    expect(secondThread.sandbox).toBe("workspace-write");
    expect(secondThread.config).toMatchObject(SECOND_LIFE_CODEX);
    expect(
      (secondThread.config as { mcp_servers: Record<string, unknown> })
        .mcp_servers[READS_SERVER]
    ).toEqual({
      http_headers: {
        Authorization: `Bearer ${agent.agentToolConnection.key}`,
      },
      url: connectorReadsOf(agent).url,
    });
  } finally {
    if (wasNow === undefined) {
      delete process.env.LIFE_NOW;
    } else {
      process.env.LIFE_NOW = wasNow;
    }
  }
});

test("approvalReplyOf accepts for own Life and declines all approvals for second Life", () => {
  expect(
    approvalReplyOf("item/commandExecution/requestApproval", {}, true)
  ).toEqual({ result: { decision: "accept" } });
  expect(
    approvalReplyOf("item/commandExecution/requestApproval", {}, false)
  ).toEqual({ result: { decision: "decline" } });
  expect(approvalReplyOf("item/fileChange/requestApproval", {}, false)).toEqual(
    { result: { decision: "decline" } }
  );
  expect(
    approvalReplyOf(
      "item/permissions/requestApproval",
      { permissions: { fs: true } },
      false
    )
  ).toEqual({ result: { permissions: {}, scope: "turn" } });
});

test("codexAppRuntime runs start, thread/resume with mcp_servers, talk, usage, and LIFE_DESK_AGENT against fake app-server", async () => {
  const rt = codexAppRuntime(false, TEST_LAUNCH_WITHIN_MS, 5000, {
    readProgram: () => fakeCodex,
  });

  // Start a new thread (tokensIn = inputTokens - cachedInputTokens = 50; tokensOut = outputTokens = 8, not double-counting reasoning).
  const s1 = await rt.start(agent, "hello");
  await s1.begun;
  const e1 = await s1.ended;
  expect(e1).toEqual({
    ok: true,
    usage: {
      contextFirst: 68,
      contextLast: 68,
      tokensCached: 10,
      tokensIn: 50,
      tokensOut: 8,
    },
  });

  // Talk resumes the thread (with mcp_servers + developerInstructions), subtracts cumulative thread totals per turn, and supports cancel().
  const updates: Update[] = [];
  const t1 = await rt.talk(agent, s1.ref, "follow up", (u) => updates.push(u));
  expect(await t1.ended).toEqual({
    ok: true,
    usage: {
      contextFirst: 68,
      contextLast: 68,
      tokensCached: 10,
      tokensIn: 50,
      tokensOut: 8,
    },
  });
  const t2 = await rt.talk(agent, s1.ref, "second turn", (u) =>
    updates.push(u)
  );
  // Cumulative thread total is now 2x, so per-turn delta must still be 1x (50 in, 10 cached, 8 out).
  expect(await t2.ended).toEqual({
    ok: true,
    usage: {
      contextFirst: 68,
      contextLast: 68,
      tokensCached: 10,
      tokensIn: 50,
      tokensOut: 8,
    },
  });
  const tHang = await rt.talk(agent, s1.ref, "[hang]", (u) => updates.push(u));
  await tHang.begun;
  await rt.cancel(s1.ref);
  expect(await tHang.ended).toEqual({ ok: false, why: "cancelled" });
  expect(t1.ref).toBe(s1.ref);
  expect(updates).toContainEqual({
    args: { query: "coffee" },
    id: "mcp_1",
    kind: "working",
    state: "in_progress",
    title: "mcp__life_connector__search",
  });
  expect(updates).toContainEqual({ kind: "words", text: "codex:follow up" });
  await rt.stop(t1.ref);

  // Stop racing an in-flight delayed `turn/start` (before `begun`) sends `turn/interrupt` once `turn.id` arrives and returns cancelled promptly.
  const slow = await rt.start(agent, "[slow-start]");
  await rt.stop(slow.ref);
  expect(await slow.ended).toEqual({ ok: false, why: "cancelled" });
  expect(rt.paused?.(agent.model)).toBeUndefined();

  // Stop on an active background turn returns cancelled and does not arm providerPause.
  const bg = await rt.start(agent, "[hang]");
  await bg.begun;
  await rt.stop(bg.ref);
  expect(await bg.ended).toEqual({ ok: false, why: "cancelled" });
  expect(rt.paused?.(agent.model)).toBeUndefined();

  // Verify RPC log: initialize had experimentalApi: true, thread/resume carried mcp_servers.desk + developerInstructions, and LIFE_DESK_AGENT was set.
  const entries = readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .map(
      (l) =>
        JSON.parse(l) as {
          agent?: string;
          msg: { method?: string; params?: Record<string, unknown> };
        }
    );
  // One server for every thread: spawned once, of no one agent; each thread names its agent for its tools.
  expect(entries.filter((e) => e.msg.method === "initialize")).toHaveLength(1);
  expect(entries.every((e) => e.agent === undefined)).toBe(true);
  expect(
    entries.some(
      (e) =>
        e.msg.method === "initialize" &&
        (
          e.msg.params?.capabilities as
            | { experimentalApi?: boolean }
            | undefined
        )?.experimentalApi === true
    )
  ).toBe(true);
  const resumed = entries.find((e) => e.msg.method === "thread/resume");
  expect(resumed?.msg.params?.threadId).toBe(s1.ref);
  expect(resumed?.msg.params?.developerInstructions).toBe(
    `${RULES_HEADING}\n\n${agent.rules}`
  );
  expect(
    (
      resumed?.msg.params?.config as
        | { mcp_servers?: Record<string, unknown> }
        | undefined
    )?.mcp_servers?.desk
  ).toBeDefined();
});

test("two agents' threads share one server, each hears only its own, and a closed one is unsubscribed while the other runs on", async () => {
  writeFileSync(logFile, "");
  const rt = codexAppRuntime(false, TEST_LAUNCH_WITHIN_MS, 5000, {
    readProgram: () => fakeCodex,
  });
  const other: Agent = {
    ...agent,
    agentToolConnection: agentToolConnectionOf("agt_ba9876543210"),
    id: "agt_ba9876543210",
  };
  const heardA: Update[] = [];
  const heardB: Update[] = [];
  const [a, b] = await Promise.all([
    rt.start(agent, "for A"),
    rt.start(other, "for B"),
  ]);
  await Promise.all([a.ended, b.ended]);
  expect(a.ref).not.toBe(b.ref);
  const ta = await rt.talk(agent, a.ref, "again A", (u) => heardA.push(u));
  const tb = await rt.talk(other, b.ref, "again B", (u) => heardB.push(u));
  await Promise.all([ta.ended, tb.ended]);
  expect(heardA).toContainEqual({ kind: "words", text: "codex:again A" });
  expect(heardA).not.toContainEqual({ kind: "words", text: "codex:again B" });
  expect(heardB).toContainEqual({ kind: "words", text: "codex:again B" });
  await rt.stop(a.ref);
  const tb2 = await rt.talk(other, b.ref, "still B", () => undefined);
  expect((await tb2.ended).ok).toBe(true);
  const methods = readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .map(
      (l) =>
        (
          JSON.parse(l) as {
            msg: { method?: string; params?: { threadId?: string } };
          }
        ).msg
    );
  expect(methods.filter((m) => m.method === "initialize")).toHaveLength(1);
  // An earlier test's warm thread (each fake server counts its ids from 1) may let go into the same log; B running on
  // is its talk above.
  const unsubscribed = methods
    .filter((m) => m.method === "thread/unsubscribe")
    .map((m) => m.params?.threadId);
  expect(unsubscribed).toContain(a.ref);
  await rt.stop(b.ref);
});

/** Waits for the fake server tagged `tag` to log its input's end: Life has closed it, so its requests reject. */
const untilClosed = (tag: string) =>
  untilAnswers(
    async () =>
      readFileSync(logFile, "utf8").includes(
        JSON.stringify({ agent: tag, msg: { method: "<end>" } })
      ) || undefined,
    `${tag}'s close`,
    TEST_LAUNCH_WITHIN_MS,
    10
  );

test("a server let go once idle is never handed out again, and a request to it rejects at once", async () => {
  const serverOf = codexServerOf(
    () =>
      Promise.resolve({
        command: [fakeCodex, "app-server"],
        env: { LIFE_DESK_AGENT: "idle-let-go" },
      }),
    () => ({ result: {} }),
    10,
    TEST_LAUNCH_WITHIN_MS
  );
  const one = await serverOf();
  await untilClosed("idle-let-go");
  await expect(one.request("thread/start", {})).rejects.toThrow("exited");
  expect(await serverOf()).not.toBe(one);
});

test("a server that dies as it starts says its exit code", async () => {
  const dies = runtimeFakeCommand("process.exit(3);");
  const serverOf = codexServerOf(
    () => Promise.resolve({ command: [...dies, "app-server"], env: {} }),
    () => ({ result: {} }),
    10,
    TEST_LAUNCH_WITHIN_MS
  );
  await expect(serverOf()).rejects.toThrow("code 3, signal null");
});

// Regression case codex-idle-closes-starting-server (5 Dec 2026): the idle timer armed at launch closed the server under a
// slow `thread/start` ("codex app-server exited" on a loaded Mac).
test("a request in flight keeps the server warm: a thread slower to start than its idle wait still starts (#2203)", async () => {
  const serverOf = codexServerOf(
    () =>
      Promise.resolve({
        command: [fakeCodex, "app-server"],
        env: { LIFE_DESK_AGENT: "warm-in-flight" },
      }),
    () => ({ result: {} }),
    10,
    TEST_LAUNCH_WITHIN_MS
  );
  const s = await serverOf();
  expect(await s.request("thread/start", { slow: true })).toMatchObject({
    thread: { id: "thr_1" },
  });
  expect(await serverOf()).toBe(s);
  await untilClosed("warm-in-flight");
  await expect(s.request("thread/start", {})).rejects.toThrow("exited");
});

const TURN_ID = /^turn_/;
test("codex-steer-independent-fixture: a steer goes into the running turn by `turn/steer`, even right after launch, before `turn/start` names it; never a new turn", async () => {
  const rt = codexAppRuntime(false, TEST_LAUNCH_WITHIN_MS, 5000, {
    readProgram: () => fakeCodex,
  });
  // Thread ids repeat across this file's servers: only what this test sent.
  const from = readFileSync(logFile, "utf8").length;
  const steersOf = (thread: string) =>
    readFileSync(logFile, "utf8")
      .slice(from)
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).msg)
      .filter((m) => m.params?.threadId === thread)
      .filter((m) => m.method === "turn/steer" || m.method === "turn/start");
  // `start`, then `talk`: each steered while `turn/start` is still on its way.
  const s = await rt.start(agent, "[slow-start] first");
  expect(await rt.steer(s.ref, "news one")).toBe(true);
  await rt.cancel(s.ref);
  await s.ended;
  const t = await rt.talk(agent, s.ref, "[slow-start] second", () => undefined);
  expect(await rt.steer(s.ref, "news two")).toBe(true);
  await rt.cancel(s.ref);
  await t.ended;
  expect(
    steersOf(s.ref).map((m) => [
      m.method,
      m.params.expectedTurnId ?? null,
      m.params.input[0].text,
    ])
  ).toEqual([
    ["turn/start", null, expect.stringContaining("first")],
    ["turn/steer", expect.stringMatching(TURN_ID), "news one"],
    ["turn/start", null, expect.stringContaining("second")],
    ["turn/steer", expect.stringMatching(TURN_ID), "news two"],
  ]);
  await rt.stop(s.ref);
});

test("Codex is blocked while its home is signed out (`codex login status`), and compacts a thread by `thread/compact/start` once its compaction item came, with what it spent (codex-compaction-tokens-uncounted)", async () => {
  const rt = codexAppRuntime(false, TEST_LAUNCH_WITHIN_MS, 5000, {
    probeWithin: TEST_LAUNCH_WITHIN_MS,
    readProgram: () => fakeCodex,
  });
  expect(await rt.block()).toBeUndefined();
  const signedOut = join(fakeDir, "signed-out");
  writeFileSync(signedOut, "");
  try {
    expect(await rt.block()).toContain("Not logged in");
  } finally {
    rmSync(signedOut);
  }
  writeFileSync(logFile, "");
  const s = await rt.start(agent, "hello");
  await s.ended;
  // codex-compaction-tokens-uncounted (#2436): what it spent is its total's move past the one the resume replayed.
  expect(await rt.compact?.(agent, s.ref)).toMatchObject({
    tokensCached: 0,
    tokensIn: 500,
    tokensOut: 40,
  });
  // With no total replayed, the first one is the thread's whole life: none rather than counted twice.
  const replaysNone = join(fakeDir, "resume-replays-none");
  writeFileSync(replaysNone, "");
  try {
    expect(await rt.compact?.(agent, s.ref)).toBeUndefined();
  } finally {
    rmSync(replaysNone);
  }
  // A replayed or no-op total, the same as before: none, never a compaction of zero tokens.
  const spendsNone = join(fakeDir, "compact-spends-none");
  writeFileSync(spendsNone, "");
  try {
    expect(await rt.compact?.(agent, s.ref)).toBeUndefined();
  } finally {
    rmSync(spendsNone);
  }
  const methods = readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .map((l) => (JSON.parse(l) as { msg: { method?: string } }).msg.method);
  expect(methods).toContain("thread/compact/start");
  await rt.stop(s.ref);
});

test("a Codex compaction that fails says why, and one stopped while it runs ends at once", async () => {
  const rt = codexAppRuntime(false, TEST_LAUNCH_WITHIN_MS, 5000, {
    readProgram: () => fakeCodex,
  });
  const s = await rt.start(agent, "hello");
  await s.ended;
  const fails = join(fakeDir, "compact-fails");
  writeFileSync(fails, "");
  try {
    await expect(rt.compact?.(agent, s.ref)).rejects.toThrow(
      "Test: compaction failed"
    );
  } finally {
    rmSync(fails);
  }
  const hangs = join(fakeDir, "compact-hangs");
  writeFileSync(hangs, "");
  try {
    // The failing half already logged one `thread/compact/start`: wait for this one, so the stop hits the compaction.
    const from = readFileSync(logFile, "utf8").length;
    const compacting = rt.compact?.(agent, s.ref);
    await untilAnswers(
      async () =>
        readFileSync(logFile, "utf8")
          .slice(from)
          .includes('"thread/compact/start"') || undefined,
      "the compaction's start",
      TEST_LAUNCH_WITHIN_MS,
      10
    );
    await rt.stop(s.ref);
    await expect(compacting).rejects.toThrow("cancelled");
  } finally {
    rmSync(hangs);
  }
});

test("Codex's sign-in check runs in the home its sessions run on: his, or Life's own for a second Life", async () => {
  const probe = runtimeFakeShell('echo "home=$CODEX_HOME"\nexit 1');
  expect(await readCodexBlock(probe, false)).toContain(`home=${CODEX_HOME}`);
  expect(await readCodexBlock(probe, true)).toBe("codex login status: home=");
});

// Regression case desk-codex-block-ignores-timeout (#2726): under load a signed-in Codex's `login status` outlasted the
// probe's 5 s and read as blocked.
test("a Codex sign-in check that times out is no block", async () => {
  const slow = runtimeFakeShell("exec sleep 1");
  expect(await readCodexBlock(slow, true, 100)).toBeUndefined();
});

test("the main session's Codex on his own Life is slim: his MCP servers off (never Life's agent tools or reads), no plugins, apps, project docs or skills; hooks, shell and the web stay; a worker's and a second Life's threads are untouched", () => {
  expect(MAIN_SESSION_CODEX.features).not.toHaveProperty("hooks");
  expect(MAIN_SESSION_CODEX.features).toMatchObject({ plugins: false });
  const mainAgent = { ...agent, isMainSession: true };
  const main = codexThreadParamsOf(mainAgent, true).config as {
    mcp_servers: Record<string, unknown>;
  } & Record<string, unknown>;
  expect(main).toMatchObject(MAIN_SESSION_CODEX);
  expect(main).not.toHaveProperty("web_search");
  expect(main.mcp_servers.made_up).toBeUndefined();
  // Life's own agent tool server wins over a server of his named the same.
  expect(main.mcp_servers.desk).toEqual({
    http_headers: { Authorization: `Bearer ${agent.agentToolConnection.key}` },
    url: agent.agentToolConnection.url,
  });
  expect(main.mcp_servers[READS_SERVER]).toMatchObject({
    url: expect.any(String),
  });
  const worker = codexThreadParamsOf(agent, true).config as Record<
    string,
    unknown
  >;
  expect(worker).not.toHaveProperty("skills");
  expect(worker).not.toHaveProperty("project_doc_max_bytes");
  const second = codexThreadParamsOf(mainAgent, false).config as Record<
    string,
    unknown
  >;
  expect(second).toMatchObject(SECOND_LIFE_CODEX);
  expect(second).toMatchObject({ features: { hooks: false } });
});

const warm = 100;
const fixture: () => ReturnType<typeof codexAppRuntime> = (): ReturnType<
  typeof codexAppRuntime
> =>
  codexAppRuntime(false, TEST_LAUNCH_WITHIN_MS, warm, {
    readProgram: () => fakeCodex,
  });
const deadline = 1000;
describe("codex recovery", () => {
  it("codex-interrupt-no-reply: a completed cancellation releases the caller even without an RPC reply", async () => {
    const rt = fixture();
    const first = await rt.start(agent, "[hang] [no-reply]");
    await first.begun;
    const cancelled = rt.cancel(first.ref);
    expect(await first.ended).toMatchObject({ why: "cancelled" });
    await cancelled;
    await rt.stop(first.ref);
  });

  it("codex-stale-completion: only the current turn can emit words or settle it, even before start replies", async () => {
    const rt = fixture();
    const updates: Update[] = [];
    const run = await rt.talk(agent, "prior", "[stale]", (u) => {
      updates.push(u);
    });
    expect(await run.ended).toMatchObject({ ok: false, why: "current" });
    expect(updates.filter((u) => u.kind === "words")).toStrictEqual([]);
    await rt.stop(run.ref);
  });

  it("codex-early-stop: invalid tools before the start reply interrupt the named turn", async () => {
    const rt = fixture();
    const run = await rt.start(agent, "[early-invalid]");
    expect(await run.ended).toMatchObject({
      ok: false,
      why: "mcp__desk__read_note was called wrong 5 times",
    });
    await rt.stop(run.ref);
  });

  it("codex-writer-busy: the agent service retains a wake while the previous writer releases the thread", async () => {
    const rt = fixture();
    await expect(rt.send(agent, "busy", "wake")).rejects.toBeInstanceOf(
      SessionLive
    );
  });
});

describe("codex isolation", () => {
  it("codex-rpc-deadline: a lost reply retires the server without disconnecting peers", async () => {
    const get = codexServerOf(
      () => Promise.resolve({ command: [fakeCodex, "app-server"], env: {} }),
      () => ({}),
      warm,
      TEST_LAUNCH_WITHIN_MS
    );
    const server = await get();
    server.subscribe("peer", {
      onExit: () => undefined,
      onNotice: () => undefined,
    });
    await expect(server.request("lost", {}, deadline)).rejects.toThrow(
      "did not answer"
    );
    expect(await server.request("thread/start")).toMatchObject({
      thread: { id: "thr_1" },
    });
    server.release("peer");
    const replacement = await get();
    expect(replacement).not.toBe(server);
    await replacement.request("thread/start");
  });
});
