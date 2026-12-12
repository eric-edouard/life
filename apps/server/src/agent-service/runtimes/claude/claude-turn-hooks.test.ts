import { expect, test } from "bun:test";
import type { Agent, Usage } from "../contract";
import { inTurnSpendingStop } from "../spending-in-turn";
import { turnHooksOf } from "./claude-turn-hooks";

const asked: number[] = [];
/** The agent service's answer in memory, not over a socket: a loaded Mac's slow local request read as "no stop" (#2422). */
const askLifeMainSession = (_agentToolConnection: unknown, usd: number) => {
  asked.push(usd);
  return Promise.resolve(usd > 1 ? "Past the spending stop." : undefined);
};

const agent = {
  agentToolConnection: { key: "k", url: "http://127.0.0.1:1/mcp/agt_x" },
  model: "claude-sonnet-5-5",
} as Agent;
const usageOf = (tokensOut: number): Usage => ({
  contextFirst: null,
  contextLast: null,
  tokensCached: 0,
  tokensIn: 0,
  tokensOut,
});
const pre = (tool_name: string, agent_id?: string) => ({
  agent_id,
  hook_event_name: "PreToolUse",
  tool_name,
});
const post = (agent_id?: string) => ({
  agent_id,
  hook_event_name: "PostToolUse",
});

test("Claude: past the spending stop every call but the agent tool server's is refused, the 5th ends the turn; his context comes again every 20 calls of the main thread (R2)", async () => {
  const turn = { calls: 0, spent: new Map<string, Usage>() };
  let ended = 0;
  const hooks = turnHooksOf(
    agent,
    () => turn,
    () => "His rules.",
    inTurnSpendingStop(agent.agentToolConnection, askLifeMainSession),
    () => {
      ended += 1;
    }
  );
  turn.spent.set("msg_1", usageOf(10));
  expect(await hooks.pre(pre("Bash"))).toEqual({});
  // An answer large enough to pass $1 at list price.
  turn.spent.set("msg_2", usageOf(10_000_000));
  const refused = await hooks.pre(pre("Bash"));
  expect(JSON.stringify(refused)).toContain("Past the spending stop.");
  expect(await hooks.pre(pre("mcp__desk__finish_assignment"))).toEqual({});
  await Promise.all([1, 2, 3, 4].map(() => hooks.pre(pre("Read"))));
  expect(ended).toBe(1);
  expect(asked.length).toBe(2);

  const outs = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      hooks.post(post(i % 2 ? "helper" : undefined))
    )
  );
  // 20 calls of the main thread among 40: once.
  expect(
    outs.filter((o) => JSON.stringify(o).includes("His rules.")).length
  ).toBe(1);
});

test("the spending stop is asked once for parallel calls, and an answer landing after the next turn began is dropped (R2)", async () => {
  let answer: (stop: string) => void = () => undefined;
  let asks = 0;
  const stop = inTurnSpendingStop(agent.agentToolConnection, () => {
    asks += 1;
    return new Promise<string | undefined>((done) => {
      answer = done;
    });
  });
  stop.begin();
  const both = Promise.all([stop.heard(2), stop.heard(2)]);
  answer("Past the spending stop.");
  expect(await both).toEqual([
    "Past the spending stop.",
    "Past the spending stop.",
  ]);
  expect(asks).toBe(1);

  stop.begin();
  const late = stop.heard(2);
  stop.begin();
  answer("Past the spending stop.");
  expect(await late).toBeUndefined();
  expect(stop.callOf("Bash").isEnd).toBe(false);
  expect(stop.callOf("Bash").why).toBeUndefined();
});
