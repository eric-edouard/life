import { afterEach, expect, setSystemTime, test } from "bun:test";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { HOUR } from "../../core/clock";
import { setWait } from "../assignments/assignment-writes";
import {
  advance,
  ahead,
  flush,
  on,
  setup,
  started,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";

afterEach(() => {
  setSystemTime();
});

test("a turn's context is kept as its run reports it, the session's first call once", async () => {
  const { agentService, fake } = setup();
  const id = await started(agentService, "obs_00000000b015");
  const ref = agentOf(agentService.db, id)?.session ?? "";
  const usage = (n: number) => ({
    contextFirst: n,
    contextLast: n + 500,
    tokensCached: 1,
    tokensIn: 2,
    tokensOut: 3,
  });
  const wait = () =>
    setWait(agentService, on(agentService, id), {
      events: [],
      reason: "r",
      until: ahead(HOUR),
    });
  await wait();
  fake.exit(ref, true, { usage: usage(30_000) });
  await flush();
  advance(HOUR);
  await wakeDue(agentService);
  await wait();
  fake.exit(ref, true, { usage: usage(60_000) });
  await flush();
  expect(
    agentService.db
      .query("select context_used from turn where agent_id = ? order by id")
      .all(id)
  ).toEqual([{ context_used: 30_500 }, { context_used: 60_500 }]);
  expect(
    agentService.db
      .query("select context_at_first_call from session where ref = ?")
      .get(ref)
  ).toEqual({ context_at_first_call: 30_000 });
});

test("a first turn that is reminded still sets the session's first call, from its own run", async () => {
  const { agentService, fake } = setup();
  const id = await started(agentService, "obs_00000000b016");
  const ref = agentOf(agentService.db, id)?.session ?? "";
  const usage = (n: number) => ({
    contextFirst: n,
    contextLast: n + 500,
    tokensCached: 0,
    tokensIn: 0,
    tokensOut: 0,
  });
  // Ends with no set_assignment_wake_conditions: reminded, its run starts later in the conversation.
  fake.exit(ref, true, { usage: usage(30_000) });
  await flush();
  await setWait(agentService, on(agentService, id), {
    events: [],
    reason: "r",
    until: ahead(HOUR),
  });
  fake.exit(ref, true, { usage: usage(60_000) });
  await flush();
  expect(
    agentService.db
      .query("select context_at_first_call from session where ref = ?")
      .get(ref)
  ).toEqual({ context_at_first_call: 30_000 });
});

test("a reminded turn's billed cost and search cost each add up over its runs, and stay none once a run came without it", async () => {
  const billedOver = async (obs: string, runs: (number | null)[]) => {
    const { agentService, fake } = setup();
    const id = await started(agentService, obs);
    const ref = agentOf(agentService.db, id)?.session ?? "";
    for (const [i, billedUsd] of runs.entries()) {
      if (i === runs.length - 1) {
        // biome-ignore lint/performance/noAwaitInLoops: the last run sets its wait, the earlier are reminded
        await setWait(agentService, on(agentService, id), {
          events: [],
          reason: "r",
          until: ahead(HOUR),
        });
      }
      fake.exit(ref, true, {
        usage: {
          billedUsd,
          contextFirst: 1,
          contextLast: 1,
          searchUsd: billedUsd === null ? null : billedUsd / 10,
          tokensCached: 0,
          tokensIn: 1,
          tokensOut: 1,
        },
      });
      await flush();
    }
    return agentService.db
      .query("select cost_usd, search_usd from turn where agent_id = ?")
      .get(id);
  };
  expect(await billedOver("obs_00000000b017", [0.1, 0.2])).toEqual({
    cost_usd: expect.closeTo(0.3),
    search_usd: expect.closeTo(0.03),
  });
  expect(await billedOver("obs_00000000b018", [null, 0.2])).toEqual({
    cost_usd: null,
    search_usd: null,
  });
  expect(await billedOver("obs_00000000b019", [0.1, null])).toEqual({
    cost_usd: null,
    search_usd: null,
  });
});
