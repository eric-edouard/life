import { test, expect } from "bun:test";
import { randomUUID } from "node:crypto";

import { readsServerOf } from "../registered-agent-tools/agent-tool-mcp";
import { delegationRefusalOf, readsRefusalOf } from "../runtimes/tool-guard";
import { setup, flush } from "../test-support/test-agent-service";
import { chatPrefix } from "./plugin-chat-record";
import { runChatTurn, chatFailureOf } from "./plugin-chat-turn";

test("a private turn settles without copying its words or the provider's error", async () => {
  const { agentService: s, fake } = setup();
  s.runtimes["plugin-chat"] = fake.runtime;
  const p = runChatTurn(s, {
    access: true,
    threadId: chatPrefix(true) + randomUUID(),
    messageId: randomUUID(),
    stillAllowed: () => true,
    model: "example-large",
    fresh: true,
    prompt: "madeupownerword",
    switches: {
      accessToLife: true,
      knowsSituation: true,
      continueConversation: false,
    },
    signal: new AbortController().signal,
    update: () => undefined,
    dispatched: () => undefined,
  });
  await flush();
  const sent = fake.said[0];
  if (!sent) throw new Error(await p);
  expect(sent.message).toBe("madeupownerword");
  fake.exit(sent.ref, false, { why: "429 madeuperrorword" });
  expect(await p).toContain("busy");
  const agent = s.db
    .query<{ id: string }, []>("select id from agent where role='plugin_chat'")
    .get();
  if (!agent) throw new Error("Missing role");
  const reads = readsServerOf(s, agent.id);
  expect([...reads.pages.keys()]).not.toContain("run_read_only_on_second_mac");
  for (const table of ["agent", "assignment", "turn", "thread_entry"]) {
    const rows = s.db.query(`select * from ${table}`).all();
    expect(JSON.stringify(rows)).not.toMatch(/madeup/);
  }
});
test("private thread guards", () => {
  for (const tool of [
    "Bash",
    "mcp__life_connector__change_todo_item",
    "mcp__life_connector__run_read_only_on_second_mac",
    "WebSearch",
    "mcp__agent_service__finish",
    "mcp__t3_code__delegate_task",
    "tool_search",
  ]) {
    for (const access of [true, false])
      expect(readsRefusalOf(chatPrefix(access), tool)).toBeTruthy();
  }
  expect(
    readsRefusalOf(chatPrefix(false), "mcp__life_connector__search")
  ).toBeTruthy();
  expect(
    readsRefusalOf(chatPrefix(true), "mcp__life_connector__search")
  ).toBeUndefined();
});

test("delegation must name an ordinary Pi instance", () => {
  for (const recipients of [undefined, ["plugin-chat", "pi"]]) {
    for (const target of [
      { driverKind: "pi" },
      { providerInstanceId: "plugin-chat" },
    ]) {
      for (const value of [target, JSON.stringify(target)])
        expect(
          delegationRefusalOf(
            "mcp__t3_code_direct__delegate_task",
            { target: value },
            recipients
          )
        ).toBeTruthy();
    }
  }
});
test("provider refusals show only fixed recovery text", () => {
  for (const [code, expected] of [
    ["402", "credit"],
    ["429", "busy"],
    ["404", "No host"],
    ["cut", "interrupted"],
  ] as const) {
    const line = chatFailureOf(`${code} madeuperrorword`);
    expect(line).toContain(expected);
    expect(line).not.toContain("madeuperrorword");
  }
});
