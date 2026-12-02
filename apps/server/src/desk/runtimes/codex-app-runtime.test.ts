import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_HEADING } from "../../core/names";
import { CODEX_HOME } from "../../models/llm";
import { doorOf } from "../door-keys";
import {
  approvalReplyOf,
  codexAppRuntime,
  codexHooksArgOf,
  codexSessionSpecOf,
  SECOND_LIFE_CODEX,
} from "./codex-app-runtime";
import { type Agent, READS_SERVER, type Update } from "./contract";
import { CODEX_GUARD_KEY } from "./host-sessions";

const agent: Agent = {
  door: doorOf("agt_0123456789ab"),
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
  const shell = join(fakeDir, "shell.sh");
  writeFileSync(
    shell,
    `#!/bin/sh\nCODEX_API_KEY=sk-codex OPENAI_API_KEY=sk-openai LIFE_TEST_LOGIN=ok exec sh -c "$2"\n`
  );
  chmodSync(shell, 0o755);
  process.env.SHELL = shell;

  // Fake codex app-server script run by Bun: records every incoming JSON-RPC message + LIFE_DESK_AGENT and replies.
  fakeCodex = join(fakeDir, "fake-codex");
  writeFileSync(
    fakeCodex,
    `#!${process.execPath}
import { appendFileSync } from "node:fs";
const log = ${JSON.stringify(logFile)};
let threadCounter = 0;
let buffer = "";
process.stdin.setEncoding("utf8");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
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
      send({ id: msg.id, result: { thread: { id: "thr_" + threadCounter } } });
    } else if (msg.method === "thread/resume") {
      send({ id: msg.id, result: { thread: { id: msg.params.threadId } } });
    } else if (msg.method === "turn/start") {
      const text = msg.params.input?.[0]?.text ?? "";
      send({ id: msg.id, result: { turn: { id: "turn_1", status: "inProgress" } } });
      if (text.includes("[fail]")) {
        send({ method: "turn/completed", params: { threadId: msg.params.threadId, turn: { error: { message: "provider down" }, id: "turn_1", status: "failed" } } });
        continue;
      }
      send({ method: "item/agentMessage/delta", params: { delta: "codex:" + text, itemId: "i1", threadId: msg.params.threadId, turnId: "turn_1" } });
      send({ method: "thread/tokenUsage/updated", params: { threadId: msg.params.threadId, tokenUsage: { last: { cachedInputTokens: 10, cacheWriteInputTokens: 0, inputTokens: 50, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 65 }, modelContextWindow: 200000, total: { cachedInputTokens: 10, cacheWriteInputTokens: 2, inputTokens: 50, outputTokens: 5, reasoningOutputTokens: 3, totalTokens: 70 } }, turnId: "turn_1" } });
      send({ method: "turn/completed", params: { threadId: msg.params.threadId, turn: { error: null, id: "turn_1", status: "completed" } } });
    } else if (msg.method === "turn/interrupt") {
      send({ id: msg.id, result: {} });
    }
  }
});
`
  );
  chmodSync(fakeCodex, 0o755);
});

afterAll(() => {
  process.env.SHELL = shellWas;
});

test("codexHooksArgOf formats startup -c hooks=... matching CODEX_GUARD_KEY", () => {
  const arg = codexHooksArgOf({
    [CODEX_GUARD_KEY]: { trusted_hash: "sha256:abc" },
  });
  expect(arg).toContain("hooks={PreToolUse=[");
  expect(arg).toContain(JSON.stringify(CODEX_GUARD_KEY));
  expect(arg).toContain('trusted_hash="sha256:abc"');
});

test("codexSessionSpecOf configures own Life vs second Life isolation, hooks, mcp_servers, and developerInstructions", async () => {
  const own = await codexSessionSpecOf(agent, true, {
    readCodexGuardTrust: async () => ({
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
  expect(own.threadParams.approvalPolicy).toBe("never");
  expect(own.threadParams.sandbox).toBe("danger-full-access");
  expect(own.threadParams.developerInstructions).toBe(
    `${RULES_HEADING}\n\n${agent.rules}`
  );
  expect(
    (own.threadParams.config as { mcp_servers: Record<string, unknown> })
      .mcp_servers.desk
  ).toEqual({
    http_headers: { Authorization: `Bearer ${agent.door.key}` },
    url: agent.door.url,
  });

  // Second Life in a frozen copy: CODEX_HOME, SECOND_LIFE_CODEX, workspace-write + on-request, desk + life_connector.
  const wasNow = process.env.LIFE_NOW;
  try {
    process.env.LIFE_NOW = "2026-11-10T09:00:00Z";
    const second = await codexSessionSpecOf(agent, false, {
      readProgram: () => "/usr/local/bin/codex",
    });
    expect(second.command).toEqual(["/usr/local/bin/codex", "app-server"]);
    expect(second.env.CODEX_HOME).toBe(CODEX_HOME);
    expect(second.env.LIFE_SEND_GUARD).toBeUndefined();
    expect(second.threadParams.approvalPolicy).toBe("on-request");
    expect(second.threadParams.sandbox).toBe("workspace-write");
    expect(second.threadParams.config).toMatchObject(SECOND_LIFE_CODEX);
    expect(
      (second.threadParams.config as { mcp_servers: Record<string, unknown> })
        .mcp_servers[READS_SERVER]
    ).toBeDefined();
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
  const rt = codexAppRuntime(false, 5000, 5000, {
    readProgram: () => fakeCodex,
  });

  // Start a new thread.
  const s1 = await rt.start(agent, "hello");
  await s1.begun;
  const e1 = await s1.ended;
  expect(e1).toEqual({
    ok: true,
    usage: {
      contextFirst: 65,
      contextLast: 65,
      tokensCached: 10,
      tokensIn: 52,
      tokensOut: 8,
    },
  });

  // Talk resumes the thread (with mcp_servers + developerInstructions) and streams updates.
  const updates: Update[] = [];
  const t1 = await rt.talk(agent, s1.ref, "follow up", (u) => updates.push(u));
  await t1.ended;
  expect(t1.ref).toBe(s1.ref);
  expect(updates).toContainEqual({ kind: "words", text: "codex:follow up" });
  await rt.stop(t1.ref);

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
  expect(entries.every((e) => e.agent === agent.id)).toBe(true);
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
