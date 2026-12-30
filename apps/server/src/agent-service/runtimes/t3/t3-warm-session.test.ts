import { expect, test } from "bun:test";

import { readMainSessionStatus } from "../../../agent-service-reads/main-session-status";
import {
  fakeT3Runtime,
  t3Dispatched,
  t3RuntimeOf,
  t3TestAgent,
} from "../../test-support/t3-runtime-harness";
import type { T3Projection } from "./t3-wire";

// warm-session-left-quiet: a main session's Claude process is kept after a turn only when T3's projection, read once the
// turn is over, shows nothing that could act on its own; only another is stopped. Through the runtime, on a scripted T3.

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
  // What the turn left shows on the first read; the next turn's own starts clean.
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
  // A previous successful projection can arrive after first.ended. Even if
  // the next turn never succeeds, it must not display that projection.
  expect(
    over.isMainSession === false ? null : readMainSessionStatus()
  ).toBeNull();
  // Stopped once before it is unloaded, never when kept: T3 rewrites a run stopped right after its end as interrupted
  // and drops the compacted copy it is making (28 Dec 2026).
  expect(t3Dispatched(f, "thread.stop")).toHaveLength(unloads);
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

test("a healthy quiescent full-power worker stays warm; reads and non-quiescent workers unload", async () => {
  expect(await unloadsAfter({}, { isMainSession: false })).toBe(0);
  expect(await unloadsAfter({}, { isMainSession: false, power: "reads" })).toBe(
    1
  );
  expect(
    await unloadsAfter(
      { providerThreads: [{ ...THREAD, pendingBackgroundTasks: ["bg_1"] }] },
      { isMainSession: false }
    )
  ).toBe(1);
});

test("main-session status settles immediately on turn end, survives post-turn stop interrupt, preserves same-session context on next send, and clears on fresh session", async () => {
  const f = fakeT3Runtime();
  const { clientOf } = f.deps;
  const completedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 600_000).toISOString();
  const providerThread = {
    ...THREAD,
    contextUsage: { maxTokens: 200_000, usedTokens: 48_000 },
    driver: "codex",
    pendingBackgroundTasks: [],
    providerInstanceId: "codex",
  };
  const providerTurn = {
    completedAt,
    id: "pturn_1",
    model: "gpt-test",
    providerThreadId: "pt_1",
    runAttemptId: "att_1",
    status: "completed",
    tokenUsage: {
      promptCacheExpiresAt: expiresAt,
      promptCacheTtlMs: 600_000,
      updatedAt: completedAt,
      usedTokens: 52_000,
    },
    turnTokenUsage: {
      cachedInputTokens: 45_000,
      inputTokens: 50_000,
      outputTokens: 500,
      usageStatus: "complete" as const,
    },
  };
  const completedRun = {
    ...RUN,
    activeAttemptId: "att_1",
    completedAt,
    modelSelection: { model: "gpt-test", provider: "codex" },
    providerInstanceId: "codex",
    providerThreadId: "pt_1",
    status: "completed" as const,
  };
  let projectionRelease = Promise.withResolvers<void>();
  f.deps.clientOf = (endpoint) => {
    const client = clientOf(endpoint);
    return {
      ...client,
      armMcpDoors: () => Promise.resolve(),
      disarmMcpDoors: () =>
        Promise.resolve({ hadStrayWhileDisarmed: false, inFlightAtDisarm: 0 }),
      projection: async () => {
        await projectionRelease.promise;
        // Simulate post-turn `thread.stop` flipping the just-completed run to `interrupted` in T3's projection.
        return {
          messages: [],
          providerThreads: [providerThread],
          providerTurns: [providerTurn],
          runs: [{ ...completedRun, status: "interrupted" }],
          subagents: [],
          turnItems: [item({ toolName: "Read" })],
        };
      },
      unloadThread: () => Promise.resolve(),
    };
  };

  const rt = t3RuntimeOf(f.deps);
  const first = await rt.talk(t3TestAgent(), null, "Hi", () => undefined);
  f.play(first.ref, {
    event: { payload: providerThread, type: "provider-thread.updated" },
    kind: "event",
    sequence: 1,
  });
  f.play(first.ref, {
    event: { payload: providerTurn, type: "provider-turn.updated" },
    kind: "event",
    sequence: 2,
  });
  f.play(first.ref, {
    event: {
      payload: { ...completedRun, threadId: first.ref },
      type: "run.updated",
    },
    kind: "event",
    sequence: 3,
  });
  await first.ended;

  // Immediately after first.ended — before isLeftQuiet's delayed projection even resolves — status is already settled.
  const immediate = readMainSessionStatus();
  expect(immediate?.threadId).toBe(first.ref);
  expect(immediate?.context).toEqual({
    maxTokens: 200_000,
    usedTokens: 52_000,
  });
  expect(immediate?.cache?.state).toBe("warm");
  expect(immediate?.cache?.cachedPercent).toBe(90);

  // Release delayed projection (where thread.stop flipped run.status to "interrupted"): warmth stays intact.
  projectionRelease.resolve();
  const second = await rt.talk(
    t3TestAgent(),
    first.ref,
    "Next",
    () => undefined
  );
  const duringSecond = readMainSessionStatus();
  expect(duringSecond?.threadId).toBe(first.ref);
  expect(duringSecond?.context).toEqual({
    maxTokens: 200_000,
    usedTokens: 52_000,
  });
  expect(duringSecond?.cache?.state).toBe("unknown");

  // Starting a fresh session clears stale context immediately.
  projectionRelease = Promise.withResolvers<void>();
  projectionRelease.resolve();
  const secondMsgId = String(
    t3Dispatched(f, "message.dispatch").at(-1)?.messageId
  );
  f.run(second.ref, secondMsgId, "completed", 2);
  await second.ended;
  await rt.talk(
    t3TestAgent(),
    first.ref,
    "Fresh",
    () => undefined,
    undefined,
    true
  );
  expect(readMainSessionStatus()).toBeNull();
});

test("failed follow-up turn before a new projection preserves context without re-crediting prior warm cache, and stale post-turn refresh cannot overwrite a newer turn", async () => {
  const f = fakeT3Runtime();
  const { clientOf } = f.deps;
  const completedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 600_000).toISOString();
  const providerThread = {
    ...THREAD,
    contextUsage: { maxTokens: 200_000, usedTokens: 48_000 },
    driver: "codex",
    pendingBackgroundTasks: [],
    providerInstanceId: "codex",
  };
  const providerTurn = {
    completedAt,
    id: "pturn_1",
    model: "gpt-test",
    providerThreadId: "pt_1",
    runAttemptId: "att_1",
    status: "completed",
    tokenUsage: {
      promptCacheExpiresAt: expiresAt,
      promptCacheTtlMs: 600_000,
      updatedAt: completedAt,
      usedTokens: 52_000,
    },
    turnTokenUsage: {
      cachedInputTokens: 45_000,
      inputTokens: 50_000,
      outputTokens: 500,
      usageStatus: "complete" as const,
    },
  };
  const completedRun = {
    ...RUN,
    activeAttemptId: "att_1",
    completedAt,
    modelSelection: { model: "gpt-test", provider: "codex" },
    providerInstanceId: "codex",
    providerThreadId: "pt_1",
    status: "completed" as const,
  };
  let projectionRelease = Promise.withResolvers<void>();
  let projectionRuns = [completedRun];
  f.deps.clientOf = (endpoint) => {
    const client = clientOf(endpoint);
    return {
      ...client,
      armMcpDoors: () => Promise.resolve(),
      disarmMcpDoors: () =>
        Promise.resolve({ hadStrayWhileDisarmed: false, inFlightAtDisarm: 0 }),
      projection: async () => {
        await projectionRelease.promise;
        return {
          messages: [],
          providerThreads: [providerThread],
          providerTurns: [providerTurn],
          runs: projectionRuns,
          subagents: [],
          turnItems: [item({ toolName: "Read" })],
        };
      },
      unloadThread: () => Promise.resolve(),
    };
  };

  const rt = t3RuntimeOf(f.deps);
  const first = await rt.talk(t3TestAgent(), null, "Hi", () => undefined);
  const firstSnapshot = {
    messages: [],
    providerThreads: [providerThread],
    providerTurns: [providerTurn],
    runs: [{ ...completedRun, threadId: first.ref }],
    subagents: [],
    turnItems: [item({ toolName: "Read" })],
  };
  f.play(first.ref, {
    kind: "snapshot",
    projection: firstSnapshot,
    sequence: 1,
  });
  await first.ended;
  expect(readMainSessionStatus()?.cache?.state).toBe("warm");

  // Release Turn 1's quiet projection so Turn 2 starts cleanly on the same warm thread.
  projectionRelease.resolve();
  const second = await rt.talk(
    t3TestAgent(),
    first.ref,
    "Follow-up",
    () => undefined
  );
  // T3 replays Turn 1's completed snapshot before Turn 2 has a run, then the stream drops (Turn 2 fails).
  f.play(first.ref, {
    kind: "snapshot",
    projection: firstSnapshot,
    sequence: 2,
  });
  f.play(first.ref, { kind: "ended", why: "stream closed" });
  const secondEnd = await second.ended;
  expect(secondEnd.ok).toBe(false);

  // Context stays preserved, but Turn 1's warm cache is never re-credited on Turn 2's failure.
  const afterFailure = readMainSessionStatus();
  expect(afterFailure?.threadId).toBe(first.ref);
  expect(afterFailure?.context).toEqual({
    maxTokens: 200_000,
    usedTokens: 52_000,
  });
  expect(afterFailure?.cache?.state).toBe("unknown");

  // Delayed post-turn refresh from a completed turn must never overwrite a newer fresh session started while it awaited.
  projectionRelease = Promise.withResolvers<void>();
  const third = await rt.talk(t3TestAgent(), null, "Restart", () => undefined);
  const thirdLaunch = f.calls.findLast((c) => c.kind === "launch")?.value;
  const thirdInitial = thirdLaunch?.initialMessage;
  const thirdMsgId =
    typeof thirdInitial === "object" &&
    thirdInitial !== null &&
    "messageId" in thirdInitial
      ? String(thirdInitial.messageId)
      : "";
  const thirdRun = {
    ...completedRun,
    id: "run_3",
    threadId: third.ref,
    userMessageId: thirdMsgId,
  };
  projectionRuns = [thirdRun];
  f.play(third.ref, {
    kind: "snapshot",
    projection: {
      ...firstSnapshot,
      runs: [thirdRun],
    },
    sequence: 1,
  });
  await third.ended;
  expect(readMainSessionStatus()?.cache?.state).toBe("warm");

  // Start a brand-new session (`ref = null`, so it doesn't await third's unload) before third's projection resolves.
  const fourth = await rt.talk(
    t3TestAgent(),
    null,
    "Brand new",
    () => undefined
  );
  expect(readMainSessionStatus()).toBeNull();
  projectionRelease.resolve();
  await Bun.sleep(10);
  expect(readMainSessionStatus()).toBeNull();
  f.play(fourth.ref, { kind: "ended", why: "aborted" });
  await fourth.ended;
  expect(readMainSessionStatus()).toBeNull();
});

test("what a turn left is stopped before the wait for its suggestion, and what appears during that wait too", async () => {
  const running = [item({ status: "running", type: "command_execution" })];
  for (const [turnItemsOf, stopsDuringWait, isStopRefused] of [
    [() => running, 1, false],
    [(reads: number) => (reads === 1 ? undefined : running), 0, false],
    // T3 refuses the stop: unloaded at once instead.
    [() => running, 1, true],
  ] as const) {
    const f = fakeT3Runtime({ promptSuggestionWaitMs: 60_000 });
    const { clientOf } = f.deps;
    let reads = 0;
    f.deps.clientOf = (endpoint) => {
      const client = clientOf(endpoint);
      return {
        ...client,
        dispatch: async (command) => {
          const sent = await client.dispatch(command);
          if (isStopRefused && command.type === "thread.stop") {
            throw new Error("refused");
          }
          return sent;
        },
        projection: async (threadId) => {
          reads += 1;
          const projection = await client.projection(threadId);
          return {
            ...projection,
            turnItems: turnItemsOf(reads) ?? projection.turnItems,
          };
        },
      };
    };
    const turn = await t3RuntimeOf(f.deps).talk(
      t3TestAgent(),
      null,
      "Hi",
      () => undefined,
      undefined,
      undefined,
      () => undefined
    );
    f.run(turn.ref, "id_2", "running");
    f.run(turn.ref, "id_2", "completed");
    await turn.ended;
    await Bun.sleep(20);
    // Still waiting for the suggestion, unless the stop was refused.
    const watcher = f.promptWatchers.get(turn.ref);
    expect(watcher === undefined).toBe(isStopRefused);
    expect(t3Dispatched(f, "thread.stop")).toHaveLength(stopsDuringWait);
    expect(t3Dispatched(f, "provider-session.detach")).toHaveLength(
      isStopRefused ? 1 : 0
    );
    watcher?.({ kind: "ended", why: "test" });
    await Bun.sleep(20);
    expect(t3Dispatched(f, "thread.stop")).toHaveLength(1);
    expect(t3Dispatched(f, "provider-session.detach")).toHaveLength(1);
  }
});
