import { afterAll, expect, test } from "bun:test";
import { watchTurnOf } from "./codex-app-runtime";
import type { Agent } from "./contract";
import { inTurnSpendingStop } from "./spending-in-turn";

const door = Bun.serve({
  fetch: async (r) => {
    const { usd } = (await r.json()) as { usd: number };
    return Response.json({ stop: usd > 1 ? "Past the spending stop." : null });
  },
  port: 0,
});
afterAll(() => door.stop());

const agent = {
  door: { key: "k", url: `http://127.0.0.1:${door.port}/mcp/agt_x` },
  model: "gpt-6.1-sol",
} as Agent;

test("Codex: the spending stop's line is steered in once, the 5th tool past it (the door's never) interrupts; his context is steered in every 20 tools of its own thread (R2)", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const turn = {
    calls: 0,
    first: null,
    isCancelled: false,
    last: null,
    onBegun: () => undefined,
    resolve: () => undefined,
    turnId: "turn_1",
  } as Parameters<ReturnType<typeof watchTurnOf>>[2];
  const watch = watchTurnOf(
    agent,
    () => "thr_1",
    () => "His rules.",
    inTurnSpendingStop(agent.door),
    (method, params) => {
      sent.push([method, params]);
      return Promise.resolve({});
    }
  );
  const tool = (threadId: string, server = "files") =>
    watch(
      "item/started",
      {
        item: { id: "i", server, tool: "read", type: "mcpToolCall" },
        threadId,
      },
      turn
    );
  for (let i = 0; i < 40; i += 1) {
    tool(i % 2 ? "thr_helper" : "thr_1");
  }
  expect(sent.map(([m]) => m)).toEqual(["turn/steer"]);
  expect(JSON.stringify(sent[0])).toContain("His rules.");

  turn.total = { inputTokens: 0, outputTokens: 10_000_000 } as never;
  watch("thread/tokenUsage/updated", { threadId: "thr_1" }, turn);
  watch("thread/tokenUsage/updated", { threadId: "thr_1" }, turn);
  await Bun.sleep(50);
  expect(
    sent.filter(([, p]) =>
      JSON.stringify(p).includes("Past the spending stop.")
    ).length
  ).toBe(1);
  tool("thr_1", "desk");
  for (let i = 0; i < 4; i += 1) {
    tool("thr_1");
  }
  expect(sent.at(-1)?.[0]).not.toBe("turn/interrupt");
  tool("thr_1");
  expect(sent.at(-1)?.[0]).toBe("turn/interrupt");
});
