import { expect, test } from "bun:test";

import { PREFERENCE_DEFAULTS } from "../../../core/preferences";
import { listUsdOf } from "../../../core/prices";
import { readSettings, SETTINGS, writeSettings } from "../../../core/settings";
import { dayNow } from "../../../memory/time/zone-store";
import type { RunEnd } from "../../contracts/contract";
import { SessionLive } from "../../contracts/contract";
import {
  expectOneT3Dispatch as expectOneDispatch,
  fakeT3Runtime as fakeT3,
  t3Dispatched as dispatched,
  t3RuntimeOf,
  t3TestAgent as agent,
  t3TestAgentOn as on,
} from "../../test-support/t3-runtime-harness";
import { runningUsdOf } from "../spending-in-turn";
import { REAL_T3_RUNTIME_DEPS, t3RuntimesOf } from "./t3-runtime";
import type { T3Run } from "./t3-wire";

test("the spending stop tells the agent its line once, then stops a turn that keeps calling tools past his callsPastSpendingStop", async () => {
  const before = readSettings();
  const callsPast = 2;
  writeSettings(SETTINGS, {
    ...before,
    preferences: { callsPastSpendingStop: callsPast },
  });
  const f = fakeT3();
  const asked: number[] = [];
  const rt = t3RuntimeOf({
    ...f.deps,
    spendingStop: (conn) =>
      REAL_T3_RUNTIME_DEPS.spendingStop(conn, (_, usd) => {
        asked.push(usd);
        return Promise.resolve(
          usd > 1 ? "Stop: this turn passed its spending limit." : undefined
        );
      }),
  });
  const r = await rt.talk(agent(), null, "go", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  f.usage("life-main-id_1", 500);
  await Bun.sleep(1);
  expect(dispatched(f, "message.dispatch")).toHaveLength(0);
  f.usage("life-main-id_1", 2000);
  await Bun.sleep(1);
  expectOneDispatch(f, "message.dispatch", {
    dispatchMode: { targetRunId: "run_1", type: "steer_active" },
    text: "Stop: this turn passed its spending limit.",
  });
  try {
    for (let i = 0; i <= callsPast; i += 1) {
      expect(dispatched(f, "thread.stop")).toHaveLength(0);
      f.item("life-main-id_1", {
        id: `tool_${i}`,
        status: "running",
        type: "command_execution",
      });
    }
  } finally {
    writeSettings(SETTINGS, before);
  }
  await Bun.sleep(1);
  expect(dispatched(f, "thread.stop")).toHaveLength(1);
  f.run("life-main-id_1", "id_2", "cancelled");
  expect((await r.ended).ok).toBe(false);
});

test("delegated-task-spend-counts: a task's child usage, at its own provider's prices (an unknown driver's never free), adds to the turn's spending stop, and its tool calls past the line stop the turn", async () => {
  const f = fakeT3();
  const asked: number[] = [];
  const priced: string[] = [];
  const rt = t3RuntimeOf({
    ...f.deps,
    spendingStop: (conn) =>
      REAL_T3_RUNTIME_DEPS.spendingStop(conn, (_, usd) => {
        asked.push(usd);
        return Promise.resolve(
          usd > 3 ? "Stop: this turn passed its spending limit." : undefined
        );
      }),
    usdOf: (runtime, model, u) => {
      priced.push(`${runtime}:${model}`);
      return u.tokensIn / 1000;
    },
  });
  const r = await rt.talk(agent(), null, "go", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  f.usage("life-main-id_1", 1000);
  const task = (childThreadId: string, driver: string, runId = "run_1") =>
    f.play("life-main-id_1", {
      event: {
        payload: {
          childThreadId,
          driver,
          model: "child-model",
          runId,
          status: "running",
          threadId: "life-main-id_1",
        },
        type: "subagent.updated",
      },
      kind: "event",
      sequence: 4,
    });
  task("child", "codex");
  task("other", "made-up-driver");
  // A task an earlier run made is not this turn's.
  task("stale", "codex", "run_0");
  f.run("child", "m_child", "running");
  f.usage("child", 1500);
  f.run("other", "m_other", "running");
  f.usage("other", 100);
  f.run("stale", "m_stale", "running");
  f.usage("stale", 9000);
  await Bun.sleep(1);
  expect(priced).toContain("codex:child-model");
  // An unknown driver is priced under its own name: the real `usdOf` prices it at the dearest row (never free).
  expect(priced).toContain("made-up-driver:child-model");
  expect(Math.max(...asked)).toBeCloseTo(2.6);
  expect(dispatched(f, "message.dispatch")).toHaveLength(0);
  f.usage("child", 2500);
  await Bun.sleep(1);
  expectOneDispatch(f, "message.dispatch", {
    dispatchMode: { targetRunId: "run_1", type: "steer_active" },
    text: "Stop: this turn passed its spending limit.",
  });
  // The root waits on its task; the child's own calls past the line stop the turn (and its tasks with it).
  for (let i = 0; i <= PREFERENCE_DEFAULTS.callsPastSpendingStop; i += 1) {
    expect(dispatched(f, "thread.stop")).toHaveLength(0);
    f.item("child", {
      id: `tool_${i}`,
      status: "running",
      type: "command_execution",
    });
  }
  await Bun.sleep(1);
  expectOneDispatch(f, "thread.stop", {
    stopDelegatedTasks: true,
    threadId: "life-main-id_1",
  });
  f.run("life-main-id_1", "id_2", "cancelled");
  const end = await r.ended;
  expect(end.ok).toBe(false);
  // What its tasks cost goes with the turn's usage, to be recorded once at settlement (the stale task's excluded).
  expect(end.usage?.delegatedUsd).toBeCloseTo(2.6);
});

// Regression case: delegated-task-later-runs-free. A child woken again (a grandchild's result) runs anew; Life followed
// only its first run, so every later run of the child cost nothing.
// Regression case: delegated-child-unlinked-before-stop. The run's end unlinked its tasks before Life's Stop of them
// settled, so an act a child finished during the Stop, or after a failed one, fell out of the action log.
test("delegated-task-later-runs-free: every run of a delegated child counts, summed; its acts count under the root until its Stop settled", async () => {
  const f = fakeT3();
  /** Each link change, with how many Stops Life had sent then. */
  const links: [string, string | undefined, number][] = [];
  const rt = t3RuntimeOf({
    ...f.deps,
    linkRootSession: (child, root) => {
      links.push([child, root, dispatched(f, "thread.stop").length]);
    },
  });
  const r = await rt.talk(agent(), null, "go", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  f.play("life-main-id_1", {
    event: {
      payload: {
        childThreadId: "child",
        origin: "app_owned",
        driver: "codex",
        runId: "run_1",
        status: "running",
        threadId: "life-main-id_1",
      },
      type: "subagent.updated",
    },
    kind: "event",
    sequence: 4,
  });
  const childRunIs = (n: number, status: T3Run["status"]) =>
    f.play("child", {
      event: {
        payload: {
          activeAttemptId: `catt_${n}`,
          id: `crun_${n}`,
          ordinal: n,
          startedAt: null,
          status,
          threadId: "child",
          userMessageId: `cmsg_${n}`,
        },
        type: "run.updated",
      },
      kind: "event",
      sequence: 5,
    });
  const childRun = (n: number, inputTokens: number) => {
    childRunIs(n, "running");
    f.play("child", {
      event: {
        payload: {
          id: `cturn_${n}`,
          providerThreadId: "pt_child",
          runAttemptId: `catt_${n}`,
          status: "completed",
          turnTokenUsage: {
            cachedInputTokens: 0,
            inputTokens,
            outputTokens: 0,
          },
        },
        type: "provider-turn.updated",
      },
      kind: "event",
      sequence: 6,
    });
    childRunIs(n, "completed");
  };
  childRun(1, 100);
  childRun(2, 900);
  f.run("life-main-id_1", "id_2", "completed");
  // The task still owes its result: T3 delivers it in a run of the turn, and the turn ends after that run.
  const taskIs = (status: string, delivery: string) =>
    f.play("life-main-id_1", {
      event: {
        payload: {
          childThreadId: "child",
          origin: "app_owned",
          completionDelivery: { state: delivery },
          driver: "codex",
          runId: "run_1",
          status,
          threadId: "life-main-id_1",
        },
        type: "subagent.updated",
      },
      kind: "event",
      sequence: 7,
    });
  let isEnded = false;
  void r.ended
    .then(() => {
      isEnded = true;
    })
    .catch(() => undefined);
  taskIs("completed", "pending");
  await Bun.sleep(1);
  expect(isEnded).toBe(false);
  f.run("life-main-id_1", "msg_result", "running", 2);
  taskIs("completed", "delivered");
  await Bun.sleep(1);
  expect(isEnded).toBe(false);
  f.run("life-main-id_1", "msg_result", "completed", 2);
  // The fake prices a run at its input tokens / 1000.
  expect((await r.ended).usage?.delegatedUsd).toBeCloseTo(1);
  await Bun.sleep(1);
  expect(links).toEqual([
    ["child", "life-main-id_1", 0],
    ["child", undefined, 1],
  ]);
});

test("t3-cached-input-counted-twice: a cache-heavy turn is priced at its list price and crosses its spending stop", async () => {
  const f = fakeT3();
  const asked: number[] = [];
  const rt = t3RuntimeOf({
    ...f.deps,
    spendingStop: (conn) =>
      REAL_T3_RUNTIME_DEPS.spendingStop(conn, (_, usd) => {
        asked.push(usd);
        return Promise.resolve(
          usd > 0.5 ? "Stop: this turn passed its spending limit." : undefined
        );
      }),
    usdOf: REAL_T3_RUNTIME_DEPS.usdOf,
  });
  await rt.talk(on("gpt-6.3-astra"), null, "go", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  // A million input, 95% read from cache, as T3 reports it (its input holds its cache reads).
  f.usage("life-main-id_1", 1_000_000, undefined, 950_000);
  await Bun.sleep(1);
  const listed = listUsdOf("codex:gpt-6.3-astra", dayNow(), {
    cached: 950_000,
    input: 1_000_000,
    output: 10,
  });
  expect(listed).toBeGreaterThan(0.5);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toBeCloseTo(listed ?? 0, 9);
  expectOneDispatch(f, "message.dispatch", {
    text: "Stop: this turn passed its spending limit.",
  });
});

// Regression case: t3-live-usage-per-response. T3 reports a running turn's tokens one model response at a time (Codex's
// `tokenUsage.last`, a response's report as it streams); taken as the turn's whole, each response was priced alone and two
// of $0.32 never crossed a $0.50 stop.
test(`t3-live-usage-per-response: a turn's responses add up to its spending stop; a replay, and a report with the same input and no less output (the same response grown), counted once`, async () => {
  const f = fakeT3();
  const usd: number[] = [];
  let stopAt = 0;
  const runtimes = t3RuntimesOf({
    ...f.deps,
    spendingStop: (conn) =>
      REAL_T3_RUNTIME_DEPS.spendingStop(conn, (_, at) => {
        usd.push(at);
        return Promise.resolve(
          at > stopAt ? "Stop: this turn passed its spending limit." : undefined
        );
      }),
    usdOf: REAL_T3_RUNTIME_DEPS.usdOf,
  });
  const [runtime, model] = ["codex", "gpt-6.3-astra"] as const;
  const priced = (t: { cached: number; input: number; output: number }) =>
    runningUsdOf(runtime, model, {
      contextFirst: null,
      contextLast: null,
      tokensCached: t.cached,
      tokensIn: t.input - t.cached,
      tokensOut: t.output,
    });
  const first = { cached: 0, input: 40_000, output: 1000 };
  const second = { cached: 30_000, input: 41_000, output: 200 };
  // Each response alone stays under the stop; the two together pass it.
  stopAt = Math.max(priced(first), priced(second)) * 1.2;
  expect(priced(first) + priced(second)).toBeGreaterThan(stopAt);
  const rt = runtimes.runtime("codex");
  const r = await rt.talk(on("gpt-6.3-astra"), null, "go", () => undefined);
  f.run(r.ref, "id_2", "running");
  // The first response as it streams, then its final report, then that report replayed.
  // The stop asks one at a time: each report lands before the next.
  for (const report of [
    { ...first, at: "t1", output: 400 },
    { ...first, at: "t2" },
    { ...first, at: "t2" },
  ]) {
    f.live(r.ref, report);
    await Bun.sleep(1);
  }
  expect(usd.at(-1)).toBeCloseTo(priced(first), 9);
  expect(dispatched(f, "message.dispatch")).toHaveLength(0);
  f.live(r.ref, { ...second, at: "t3" });
  await Bun.sleep(1);
  expect(usd.at(-1)).toBeCloseTo(priced(first) + priced(second), 9);
  expectOneDispatch(f, "message.dispatch", {
    text: "Stop: this turn passed its spending limit.",
  });
  // The settled count is the turn's own: it replaces the live sum.
  f.usage(r.ref, 90_000, undefined, 30_000);
  f.run(r.ref, "id_2", "completed");
  expect((await r.ended).usage).toMatchObject({
    tokensCached: 30_000,
    tokensIn: 60_000,
    tokensOut: 10,
  });
});

test("spending-reports-heard-together: two responses' reports in one frame cross the stop once, its line sent once", async () => {
  const f = fakeT3();
  const asked: number[] = [];
  const rt = t3RuntimeOf({
    ...f.deps,
    spendingStop: (conn) =>
      REAL_T3_RUNTIME_DEPS.spendingStop(conn, (_, usd) => {
        asked.push(usd);
        return Promise.resolve(
          usd > 0.5 ? "Stop: this turn passed its spending limit." : undefined
        );
      }),
    usdOf: REAL_T3_RUNTIME_DEPS.usdOf,
  });
  const r = await rt.talk(on("gpt-6.3-astra"), null, "go", () => undefined);
  f.run(r.ref, "id_2", "running");
  // No await between: T3 delivered both in one frame.
  f.live(r.ref, { at: "t1", input: 40_000, output: 0 });
  f.live(r.ref, { at: "t2", input: 41_000, output: 0 });
  await Bun.sleep(5);
  expect(asked).toHaveLength(2);
  expect(asked.at(-1)).toBeGreaterThan(0.5);
  expectOneDispatch(f, "message.dispatch", {
    text: "Stop: this turn passed its spending limit.",
  });
});

test("Send can launch while the presence check still waits for T3", async () => {
  const f = fakeT3();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const rt = t3RuntimeOf({
    ...f.deps,
    clientOf: (endpoint) => {
      const client = f.deps.clientOf(endpoint);
      const { config } = client;
      client.config = async () => {
        client.config = config;
        started.resolve();
        await release.promise;
        return await config();
      };
      return client;
    },
  });
  const warming = rt.block("interactive");
  await started.promise;
  expect(await rt.block("interactive")).toBeUndefined();
  const run = await rt.talk(agent(), null, "go", () => undefined);
  release.resolve();
  await warming;
  expect(f.calls.filter((c) => c.kind === "launch")).toHaveLength(1);
  expect(run.ref).toBe("life-main-id_1");
});

test("a cold interactive check asks T3 to refresh once and reads readiness again", async () => {
  const unlisted = ["codex"];
  const f = fakeT3({ unlisted });
  const rt = t3RuntimeOf({
    ...f.deps,
    clientOf: (endpoint) => {
      const client = f.deps.clientOf(endpoint);
      const refresh = client.refreshProvider;
      client.refreshProvider = (id) => {
        unlisted.pop();
        return refresh(id);
      };
      return client;
    },
  });
  expect(await rt.block()).toContain("codex");
  expect(await rt.block("interactive")).toBeUndefined();
  expect(f.calls).toEqual([
    { kind: "refresh", value: { instanceId: "codex" } },
  ]);
});

test("presence checks only the selected provider and never authorizes the next turn", async () => {
  const unlisted: string[] = [];
  const f = fakeT3({ unlisted });
  const rt = t3RuntimeOf(f.deps);
  await rt.block("interactive");
  expect(f.calls).toEqual([]);
  expect(f.instructionsSet).toEqual([]);
  unlisted.push("codex");
  await expect(rt.talk(agent(), null, "go", () => undefined)).rejects.toThrow(
    "codex"
  );
  expect(await rt.block("interactive")).toContain("codex");
  expect(f.calls).toEqual([
    { kind: "refresh", value: { instanceId: "codex" } },
    { kind: "refresh", value: { instanceId: "codex" } },
  ]);
  expect(f.instructionsSet).toEqual([]);
});

test("a lost T3 server cuts the turn it ran, and the next talk starts it again", async () => {
  const f = fakeT3();
  let starts = 0;
  const rt = t3RuntimeOf({
    ...f.deps,
    start: (s) => {
      starts += 1;
      return f.deps.start(s);
    },
  });
  const r = await rt.talk(agent(), null, "go", () => undefined);
  f.exited.resolve(1);
  const end: RunEnd = await r.ended;
  expect(end).toMatchObject({
    failure: "host",
    ok: false,
    why: "the embedded T3 server ended (1)",
  });
  await rt.block("interactive");
  expect(starts).toBe(2);
});

test("a split opening subject labels a worker once, without another dispatch", async () => {
  const f = fakeT3();
  const updates: unknown[] = [];
  const rt = t3RuntimeOf({
    ...f.deps,
    keepTurnPlan: (_, value) => {
      updates.push(value);
    },
  });
  const worker = agent({ id: "agt_worker", isMainSession: false });
  const first = await rt.start(worker, "Brief");
  f.run("id_1", "id_2", "running");
  for (const text of [
    "<subj",
    "<subject>Bike repair</subject>",
    "<subject>Bike repair</subject> extra",
  ]) {
    f.item("id_1", {
      id: "i1",
      messageId: "m1",
      text,
      type: "assistant_message",
    });
  }
  expect(updates).toEqual(["Bike repair"]);
  expect(dispatched(f, "message.dispatch")).toHaveLength(0);
  f.run("id_1", "id_2", "completed");
  await first.ended;
  const next = await rt.send(worker, first.ref, "Next");
  f.run("id_1", "id_3", "running", 2);
  f.item("id_1", {
    id: "i2",
    messageId: "m2",
    runId: "run_2",
    text: "Quoted <subject>Ignored</subject>",
    type: "assistant_message",
  });
  f.run("id_1", "id_3", "completed", 2);
  await next.ended;
  expect(updates).toEqual(["Bike repair"]);
});

test("a worker's first turn launches its own thread in its folder; its next turn dispatches on that thread; neither is the main session's", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const worker = agent({
    folder: "/tmp/life-test-worktree",
    id: "agt_worker",
    isMainSession: false,
  });
  const first = await rt.start(worker, "Test brief.");
  expect(first.ref).toBe("id_1");
  expect(f.calls.find((c) => c.kind === "project")?.value).toMatchObject({
    workspaceRoot: "/tmp/life-test-worktree",
  });
  expect(f.calls.find((c) => c.kind === "launch")?.value).toMatchObject({
    initialMessage: { text: "Test brief." },
    runtimeMode: "full-access",
    threadId: "id_1",
  });
  f.run("id_1", "id_2", "running");
  f.item("id_1", {
    id: "i1",
    messageId: "m1",
    text: "On it.",
    type: "assistant_message",
  });
  await first.begun;
  f.run("id_1", "id_2", "completed");
  expect(await first.ended).toMatchObject({ ok: true });
  const next = await rt.send(worker, first.ref, "Test wake.");
  expectOneDispatch(f, "message.dispatch", {
    dispatchMode: { type: "start_immediately" },
    text: "Test wake.",
    threadId: "id_1",
  });
  // A busy worker's thread refuses another prompt; the runtime's steer is the way in.
  await expect(rt.send(worker, first.ref, "again")).rejects.toBeInstanceOf(
    SessionLive
  );
  f.run("id_1", "id_3", "running", 2);
  f.run("id_1", "id_3", "completed", 2);
  expect(await next.ended).toMatchObject({ ok: true });
});

test("a worker's thread takes its turn's title: launched with it, renamed through T3's own rename only when it changes", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const worker = (title: string) =>
    agent({ id: "agt_worker", isMainSession: false, title });
  const first = await rt.start(worker("Worker · Fix the test sink"), "Brief.");
  expect(f.calls.find((c) => c.kind === "launch")?.value).toMatchObject({
    title: "Life · Worker · Fix the test sink",
  });
  f.run("id_1", "id_2", "completed");
  await first.ended;
  const same = await rt.send(worker("Worker · Fix the test sink"), "id_1", "a");
  f.run("id_1", "id_3", "completed", 2);
  await same.ended;
  expect(dispatched(f, "thread.metadata.update")).toEqual([]);
  const other = await rt.send(
    worker("Worker · Book a test table"),
    "id_1",
    "b"
  );
  f.run("id_1", "id_4", "completed", 3);
  await other.ended;
  expect(dispatched(f, "thread.metadata.update")).toEqual([
    {
      threadId: "id_1",
      title: "Life · Worker · Book a test table",
      type: "thread.metadata.update",
    },
  ]);
});

test("a refused rename never fails the turn, and is tried again on the next", async () => {
  const f = fakeT3({
    refuseDispatch: (c) => c.type === "thread.metadata.update",
  });
  const rt = t3RuntimeOf(f.deps);
  const worker = agent({
    id: "agt_worker",
    isMainSession: false,
    title: "Worker · Fix the test sink",
  });
  for (const [n, message] of [
    [1, "a"],
    [2, "b"],
  ] as const) {
    const run = await rt.send(worker, "thread_old", message);
    f.run("thread_old", `id_${n}`, "completed", n);
    expect(await run.ended).toMatchObject({ ok: true });
    await Bun.sleep(1);
  }
  expect(dispatched(f, "thread.metadata.update")).toHaveLength(2);
  expect(dispatched(f, "message.dispatch")).toHaveLength(2);
});
