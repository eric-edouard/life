import { afterAll, expect, test } from "bun:test";
import { turnHooksOf } from "./claude-turn-hooks";
import type { Agent, Usage } from "./contract";
import { spendingStopOf } from "./spending-in-turn";

const asked: number[] = [];
const door = Bun.serve({
  fetch: async (r) => {
    const { usd } = (await r.json()) as { usd: number };
    asked.push(usd);
    return Response.json({ stop: usd > 1 ? "Past the spending stop." : null });
  },
  port: 0,
});
afterAll(() => door.stop());

const agent = {
  door: { key: "k", url: `http://127.0.0.1:${door.port}/mcp/agt_x` },
  model: "claude-sonnet-5-5",
} as Agent;
const usageOf = (tokensOut: number): Usage => ({
  contextFirst: null,
  contextLast: null,
  tokensCached: 0,
  tokensIn: 0,
  tokensOut,
});
const pre = (tool_name: string, agent_id?: string) =>
  ({ agent_id, hook_event_name: "PreToolUse", tool_name }) as never;
const post = (agent_id?: string) =>
  ({ agent_id, hook_event_name: "PostToolUse" }) as never;
const opts = { signal: new AbortController().signal };

test("Claude: past the spending stop every call but the door's is refused, the 5th ends the turn; his context comes again every 20 calls of the main thread (R2)", async () => {
  const turn = { calls: 0, spent: new Map<string, Usage>() };
  let ended = 0;
  const hooks = turnHooksOf(
    agent,
    () => turn,
    () => "His rules.",
    spendingStopOf(agent.door),
    () => {
      ended += 1;
    }
  );
  turn.spent.set("msg_1", usageOf(10));
  expect(await hooks.pre(pre("Bash"), undefined, opts)).toEqual({});
  // An answer large enough to pass $1 at list price.
  turn.spent.set("msg_2", usageOf(10_000_000));
  const refused = await hooks.pre(pre("Bash"), undefined, opts);
  expect(JSON.stringify(refused)).toContain("Past the spending stop.");
  expect(await hooks.pre(pre("mcp__desk__finish"), undefined, opts)).toEqual(
    {}
  );
  await Promise.all(
    [1, 2, 3, 4].map(() => hooks.pre(pre("Read"), undefined, opts))
  );
  expect(ended).toBe(1);
  expect(asked.length).toBe(2);

  const outs = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      hooks.post(post(i % 2 ? "helper" : undefined), undefined, opts)
    )
  );
  // 20 calls of the main thread among 40: once.
  expect(
    outs.filter((o) => JSON.stringify(o).includes("His rules.")).length
  ).toBe(1);
});
