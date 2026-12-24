import { expect, test } from "bun:test";

import { readMainSessionStatus } from "../../../agent-service-reads/main-session-status";
import {
  fakeT3Runtime,
  t3Dispatched,
  t3RuntimeOf,
  t3TestAgent,
} from "../../test-support/t3-runtime-harness";
import type { T3Projection } from "./t3-wire";

// warm-session-left-quiet: a main session's Claude process is kept after a turn only when T3's projection, read after
// the stop, shows nothing that could act on its own. Through the runtime, on a scripted T3.

const THREAD = {
  appThreadId: "x",
  id: "pt_1",
  providerSessionId: "s_1",
  status: "idle",
};
const item = (over: Record<string, unknown>) => ({
  id: "item_1",
  runId: "run_1",
  status: "completed",
  type: "dynamic_tool",
  ...over,
});
const RUN = {
  activeAttemptId: null,
  id: "run_1",
  ordinal: 1,
  startedAt: null,
  status: "completed",
  threadId: "x",
  userMessageId: "id_2",
};

/** How often the session was unloaded between a first main session turn that left `left` (or a read that failed or never answered) and the next; `isSteered`: his steer of that turn became its second run. */
async function unloadsAfter(
  left: Partial<T3Projection> | Error | "never answered",
  over: Parameters<typeof t3TestAgent>[0] = {},
  isSteered = false
) {
  const f = fakeT3Runtime({
    quietReadLimitMs: left === "never answered" ? 0 : undefined,
  });
  const { clientOf } = f.deps;
  let unloads = 0;
  // The end-of-turn read is the first; the next turn's own starts clean.
  let reads = 0;
  f.deps.clientOf = (endpoint) => {
    const client = clientOf(endpoint);
    return {
      ...client,
      armMcpDoors: () => Promise.resolve(),
      disarmMcpDoors: () =>
        Promise.resolve({ hadStrayWhileDisarmed: false, inFlightAtDisarm: 0 }),
      projection: async (threadId) => {
        reads += 1;
        if (left instanceof Error && reads === 1) {
          throw left;
        }
        if (left === "never answered" && reads === 1) {
          return await Promise.withResolvers<never>().promise;
        }
        return {
          ...(await client.projection(threadId)),
          ...(typeof left === "string" || left instanceof Error || reads > 1
            ? {}
            : left),
        };
      },
      unloadThread: () => {
        unloads += 1;
        return Promise.resolve();
      },
    };
  };
  const rt = t3RuntimeOf(f.deps);
  const first = await rt.talk(t3TestAgent(over), null, "Hi", () => undefined);
  f.run(first.ref, "id_2", "running");
  if (isSteered) {
    await rt.steer(first.ref, "Also this");
    const steer = String(t3Dispatched(f, "message.dispatch").at(-1)?.messageId);
    f.run(first.ref, steer, "queued", 2);
    f.run(first.ref, "id_2", "completed");
    f.run(first.ref, steer, "running", 2);
    f.run(first.ref, steer, "completed", 2);
  } else {
    f.run(first.ref, "id_2", "completed");
  }
  await first.ended;
  // The next turn waits for the first one's end (`unloading`) before it starts.
  await rt.talk(t3TestAgent(over), first.ref, "Next", () => undefined);
  if (over.isMainSession !== false) {
    // A previous successful projection can arrive after first.ended. Even if
    // the next turn never succeeds, it must not display that projection.
    expect(readMainSessionStatus()).toBeNull();
  }
  return unloads;
}

test("a turn that left nothing keeps its session, whatever it ran before", async () => {
  expect(await unloadsAfter({})).toBe(0);
  expect(
    await unloadsAfter({
      providerThreads: [{ ...THREAD, pendingBackgroundTasks: [] }],
      subagents: [{ childThreadId: "c", runId: "run_1", status: "completed" }],
      turnItems: [
        item({ toolName: "Read" }),
        // Text still marked running is no work.
        item({ id: "item_2", status: "running", type: "assistant_message" }),
        // An older turn's wake call: that turn was unloaded.
        item({ id: "item_3", runId: "run_0", toolName: "ScheduleWakeup" }),
      ],
    })
  ).toBe(0);
});

test("a turn whose steer T3 ran as a run of its own keeps its session: both are the turn's", async () => {
  expect(await unloadsAfter({}, {}, true)).toBe(0);
});

test("a run under way, or a newer one than the turn's, ends the session", async () => {
  // T3 lists no background work while a run is active: a result's own run, or his message from T3's app.
  for (const status of ["queued", "preparing", "running", "waiting"]) {
    const next = { ...RUN, id: "run_2", ordinal: 2, status };
    expect(await unloadsAfter({ runs: [RUN, next] })).toBe(1);
  }
  const over = { ...RUN, id: "run_2", ordinal: 2 };
  expect(await unloadsAfter({ runs: [over, RUN] })).toBe(1);
  expect(await unloadsAfter({ runs: [] })).toBe(1);
});

test("background work still under way ends the session", async () => {
  const task = { id: "t", kind: "monitor" };
  expect(
    await unloadsAfter({
      providerThreads: [{ ...THREAD, pendingBackgroundTasks: [task] }],
    })
  ).toBe(1);
  for (const type of ["command_execution", "dynamic_tool", "subagent"]) {
    for (const status of ["pending", "running", "waiting", "idle", "new"]) {
      expect(await unloadsAfter({ turnItems: [item({ status, type })] })).toBe(
        1
      );
    }
  }
  // A background agent of the first turn: gone with its process, it calls nothing in the second.
  expect(
    await unloadsAfter({
      subagents: [{ childThreadId: "c", runId: "run_1", status: "running" }],
    })
  ).toBe(1);
});

test("a read that failed or took too long, a missing list and a row Life can't read end the session", async () => {
  expect(await unloadsAfter(new Error("projection failed"))).toBe(1);
  expect(await unloadsAfter("never answered")).toBe(1);
  expect(await unloadsAfter({ providerThreads: [] })).toBe(1);
  expect(await unloadsAfter({ subagents: undefined })).toBe(1);
  expect(await unloadsAfter({ turnItems: [] })).toBe(1);
  expect(await unloadsAfter({ runs: [{ id: "run_1" }] })).toBe(1);
  expect(await unloadsAfter({ providerThreads: [{ id: "pt_1" }] })).toBe(1);
  expect(await unloadsAfter({ turnItems: [{ id: "item_1" }] })).toBe(1);
  expect(await unloadsAfter({ subagents: [{ status: "completed" }] })).toBe(1);
});

test("a main session turn leaves no scheduled job behind: one that planned its own wake is unloaded", async () => {
  for (const toolName of ["CronCreate", "ScheduleWakeup"]) {
    expect(await unloadsAfter({ turnItems: [item({ toolName })] })).toBe(1);
  }
});

test("a worker's session is never kept, however quiet", async () => {
  expect(await unloadsAfter({}, { isMainSession: false })).toBe(1);
});
