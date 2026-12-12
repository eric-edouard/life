import { describe, expect, it, jest, onTestFinished, test } from "bun:test";
import { flush } from "../../test-support/test-agent-service";
import type { Agent } from "../contract";
import { invalidCallsOf } from "../invalid-calls";
import { EXIT_WITHIN_MS } from "../session-runtime";
import { inTurnSpendingStop } from "../spending-in-turn";
import { turnUsageOf, watchTurnOf } from "./codex-turn-watch";

/** The agent service's answer in memory, not over a socket (#2422). */
const askLifeMainSession = (_agentToolConnection: unknown, usd: number) =>
  Promise.resolve(usd > 1 ? "Past the spending stop." : undefined);

const agent = {
  agentToolConnection: { key: "k", url: "http://127.0.0.1:1/mcp/agt_x" },
  model: "gpt-6.1-sol",
} as Agent;

type Turn = Parameters<ReturnType<typeof watchTurnOf>>[2];

/** A running turn of thread `thr_1`, its end kept in `ends`. */
const turnOf = (ends: unknown[] = []) =>
  ({
    calls: 0,
    first: null,
    helpers: new Map(),
    invalidCalls: invalidCallsOf(),
    isCancelled: false,
    last: null,
    onBegun: () => undefined,
    openItems: new Set(),
    resolve: (r: unknown) => ends.push(r),
    turnId: "turn_1",
  }) as Turn;

/** A watch on thread `thr_1` whose requests land in `sent`. */
const watchOf = (sent: string[], silentWithin?: number) =>
  watchTurnOf(
    agent,
    () => "thr_1",
    () => "",
    inTurnSpendingStop(agent.agentToolConnection, askLifeMainSession),
    (method) => {
      sent.push(method);
      return Promise.resolve({});
    },
    silentWithin
  );

test("Codex: five wrong calls of one MCP tool stop the turn, failed with why; a success between resets the count; another server's tool of the same name counts apart", () => {
  const sent: string[] = [];
  const turn = turnOf();
  const hear = watchOf(sent);
  const call = (server: string, isWrong: boolean) =>
    hear(
      "item/completed",
      {
        item: {
          id: "i",
          result: {
            content: [
              {
                text: isWrong
                  ? "Input validation error: Invalid arguments for tool read_note: id: Invalid input"
                  : "a note",
              },
            ],
          },
          server,
          status: isWrong ? "failed" : "completed",
          tool: "read_note",
          type: "mcpToolCall",
        },
        threadId: "thr_1",
      },
      turn
    );
  for (let i = 0; i < 4; i += 1) {
    call("notes", true);
  }
  call("notes", false);
  for (let i = 0; i < 4; i += 1) {
    call("notes", true);
    call("other", true);
  }
  expect(sent).not.toContain("turn/interrupt");
  call("notes", true);
  expect(sent).toEqual(["turn/interrupt"]);
  expect(turn.stopped).toEqual({
    isProviderError: false,
    why: "mcp__notes__read_note was called wrong 5 times",
  });
  clearTimeout(turn.silence);
});

test("Codex: a turn that hears nothing with no item open is stopped as its provider's failure; an open item (a tool, long thinking) holds the timer", async () => {
  jest.useFakeTimers();
  onTestFinished(() => jest.useRealTimers());
  const sent: string[] = [];
  const ends: unknown[] = [];
  const turn = turnOf(ends);
  const hear = watchOf(sent, 30);
  const item = (method: string) =>
    hear(
      method,
      { item: { id: "r", type: "reasoning" }, threadId: "thr_1" },
      turn
    );
  hear("turn/started", { threadId: "thr_1" }, turn);
  item("item/started");
  jest.advanceTimersByTime(80);
  expect(sent).toEqual([]);
  item("item/completed");
  jest.advanceTimersByTime(80);
  expect(sent).toEqual(["turn/interrupt"]);
  expect(turn.stopped).toEqual({
    isProviderError: true,
    why: "the model said nothing for 0.03 s",
  });
  // Codex never confirmed the interrupt: the turn ends anyway, with why.
  jest.advanceTimersByTime(EXIT_WITHIN_MS + 50);
  await flush();
  expect(ends).toEqual([
    {
      end: { ok: false, why: "the model said nothing for 0.03 s" },
      isProviderError: true,
      logged: { error: "the model said nothing for 0.03 s" },
    },
  ]);
}, 10_000);

test("Codex: the spending stop's line is steered in once, the 5th tool past it (the agent tool server's never) interrupts; his context is steered in every 20 tools of its own thread (R2)", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const turn = turnOf();
  const hear = watchTurnOf(
    agent,
    () => "thr_1",
    () => "His rules.",
    inTurnSpendingStop(agent.agentToolConnection, askLifeMainSession),
    (method, params) => {
      sent.push([method, params]);
      return Promise.resolve({});
    }
  );
  const tool = (threadId: string, server = "files") =>
    hear(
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
  hear("thread/tokenUsage/updated", { threadId: "thr_1" }, turn);
  hear("thread/tokenUsage/updated", { threadId: "thr_1" }, turn);
  await flush(); // the in-memory answer lands within the tick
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

/** A helper's thread total at the turn's start, and what it spent in the turn: past the stop on its own. */
const HELPER_BEFORE = 5;
const HELPER_SPENT = 10_000_000;

describe("codex-subagent-tokens-count", () => {
  it("a helper thread's tokens count toward the turn's spending stop and its usage, from its total at the turn's start", async () => {
    const sent: string[] = [];
    const turn = turnOf();
    turn.helpers.set("thr_helper", {
      outputTokens: HELPER_BEFORE + HELPER_SPENT,
    });
    turn.helpersBefore = new Map([
      ["thr_helper", { outputTokens: HELPER_BEFORE }],
    ]);
    watchOf(sent)(
      "thread/tokenUsage/updated",
      { threadId: "thr_helper" },
      turn
    );
    await flush();
    expect(sent).toStrictEqual(["turn/steer"]);
    expect(turnUsageOf(turn)?.tokensOut).toBe(HELPER_SPENT);
    expect(turn.calls).toBe(0);
  });
});
