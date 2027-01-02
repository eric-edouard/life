import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { actTurnsOf } from "../../../agent-service-reads/agent-reads";
import { SCHEMA } from "../../../agent-service-reads/agent-service-schema";
import { PROJECT_WORK_FOLDERS } from "../../../core/paths";
import { PREFERENCE_DEFAULTS } from "../../../core/preferences";
import type { Update } from "../../contracts/contract";
import { PrePromptCancelled, SessionLive } from "../../contracts/contract";
import { holdTurnSession } from "../../store/agent-session-writes";
import {
  expectOneT3Dispatch as expectOneDispatch,
  fakeT3Runtime as fakeT3,
  t3Dispatched as dispatched,
  t3RuntimeOf,
  t3TestAgent as agent,
} from "../../test-support/t3-runtime-harness";
import type { T3RuntimeDeps } from "./t3-runtime";
import { REAL_T3_RUNTIME_DEPS, t3RuntimesOf } from "./t3-runtime";

test("a new session launches a thread at his model and effort, and maps the run to the contract", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const updates: Update[] = [];
  const r = await rt.talk(agent(), null, "Who is my landlord?", (u) => {
    updates.push(u);
  });
  expect(r.ref).toBe("life-main-id_1");
  expect(r.link).toBe("t3-thread:life-main-id_1");
  const launch = f.calls.find((c) => c.kind === "launch")?.value;
  expect(launch).toMatchObject({
    initialMessage: { messageId: "id_2", text: "Who is my landlord?" },
    modelSelection: {
      instanceId: "codex",
      model: "gpt-test",
      options: [{ id: "reasoningEffort", value: "medium" }],
    },
    runtimeMode: "full-access",
    threadId: "life-main-id_1",
  });
  f.run("life-main-id_1", "id_2", "running");
  f.item("life-main-id_1", {
    id: "i1",
    input: { cmd: "ls" },
    status: "running",
    type: "command_execution",
  });
  f.item("life-main-id_1", {
    id: "i2",
    status: "running",
    toolName: "agent_service.create_matter",
    type: "dynamic_tool",
  });
  f.item("life-main-id_1", {
    id: "i3",
    messageId: "m1",
    text: "Jean Dupont.",
    type: "assistant_message",
  });
  await r.begun;
  f.usage("life-main-id_1", 100, 50);
  f.run("life-main-id_1", "id_2", "completed");
  const end = await r.ended;
  expect(end).toMatchObject({
    ok: true,
    usage: { tokensIn: 150, tokensOut: 10 },
  });
  expect(updates).toEqual([
    {
      args: { cmd: "ls" },
      id: "i1",
      kind: "working",
      state: "in_progress",
      title: "shell",
    },
    {
      id: "i2",
      kind: "working",
      state: "in_progress",
      title: "mcp__agent_service__create_matter",
    },
    { kind: "words", message: "i3", text: "Jean Dupont." },
  ]);
  await rt.stop("life-main-id_1");
  expectOneDispatch(f, "provider-session.detach", {
    providerSessionId: "provider-session:shared",
    threadId: "life-main-id_1",
  });
});

// Regression case: scoped-child-outlives-stop (#3826). T3 stops a turn's tasks after its Stop returns and only logs a
// failed one, so a child may outlive the turn: a marker limit stays held until T3 restarts, even after an unscoped turn
// reuses the same thread, so an unlinked child's delegations stay refused.
test("scoped-child-outlives-stop: a scoped turn leaves a non-null limit even after an unscoped turn on the same thread, and an unrecorded limit starts no turn", async () => {
  const f = fakeT3();
  const live = new Map<string, readonly string[] | null>();
  let failAt: number | undefined;
  let calls = 0;
  f.deps.holdRecipients = (threadId, recipients) => {
    calls += 1;
    if (calls === failAt) {
      return false;
    }
    if (recipients === undefined) {
      live.delete(threadId);
    } else {
      live.set(threadId, recipients);
    }
    return true;
  };
  const rt = t3RuntimeOf(f.deps);
  const scoped = await rt.talk(
    agent({ recipients: ["codex"] }),
    null,
    "go",
    () => undefined
  );
  expect(live.get(scoped.ref)).toEqual(["codex"]);
  f.run(scoped.ref, "id_2", "completed");
  await scoped.ended;
  // A later unscoped turn on the same thread drops its own key, never the marker limit.
  const unscoped = await rt.talk(agent(), scoped.ref, "go", () => undefined);
  expect(live.get(scoped.ref)).toBeNull();
  f.run(scoped.ref, "id_3", "completed");
  await unscoped.ended;
  await Bun.sleep(1);
  expect(live.has(scoped.ref)).toBe(false);
  expect([...live.values()].some((r) => r !== null)).toBe(true);
  // Failing to record either the turn's recipients or the scoped marker refuses the turn.
  failAt = calls + 1;
  await expect(
    rt.talk(agent(), null, "go", () => undefined)
  ).rejects.toBeInstanceOf(PrePromptCancelled);
  failAt = calls + 2;
  await expect(
    rt.talk(agent({ recipients: ["codex"] }), null, "go", () => undefined)
  ).rejects.toBeInstanceOf(PrePromptCancelled);
});

test("a turn whose task still runs at its run's end waits for the result; his Stop ends it at once and stops the task", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const r = await rt.talk(agent(), null, "Delegate it.", () => undefined);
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
  f.run("life-main-id_1", "id_2", "completed");
  let isEnded = false;
  r.ended.then(
    () => {
      isEnded = true;
    },
    () => undefined
  );
  await Bun.sleep(1);
  expect(isEnded).toBe(false);
  expect(dispatched(f, "thread.stop")).toEqual([]);
  await rt.stop("life-main-id_1");
  expect((await r.ended).why).toBe("cancelled");
  expect(
    dispatched(f, "thread.stop").some(
      (row) =>
        row.threadId === "life-main-id_1" &&
        row.stopDelegatedTasks === true &&
        row.reason === "Life stopped the turn"
    )
  ).toBe(true);
});

/** Task `child` of thread `id_1`'s first run, as T3's stream tells it. */
const taskOf = (
  f: ReturnType<typeof fakeT3>,
  status: string,
  over: Record<string, unknown> = {}
) =>
  f.play("life-main-id_1", {
    event: {
      payload: {
        childThreadId: "child",
        driver: "codex",
        origin: "app_owned",
        runId: "run_1",
        status,
        threadId: "life-main-id_1",
        ...over,
      },
      type: "subagent.updated",
    },
    kind: "event",
    sequence: 4,
  });

// Regression case: waiting-turn-stream-end-loops. A lost stream while a task still owed its result made each run
// follower push a new one into the list being heard: the turn never ended and the process span.
test("waiting-turn-stream-end-loops: a lost stream ends a turn whose task still owes its result, once", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const r = await rt.talk(agent(), null, "Delegate it.", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  taskOf(f, "running");
  f.play("life-main-id_1", { kind: "ended", why: "socket closed" } as never);
  const end = await Promise.race([
    r.ended,
    Bun.sleep(1000).then(() => "hung" as const),
  ]);
  expect(end).toMatchObject({
    failure: "stream",
    ok: false,
    why: "the embedded T3 server ended the thread's stream: socket closed",
  });
});

test("a provider's own subagent left idle never holds the turn: only a task T3 runs owes a result", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const r = await rt.talk(agent(), null, "Look around.", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  taskOf(f, "idle", { origin: "provider_native" });
  f.run("life-main-id_1", "id_2", "completed");
  expect((await r.ended).ok).toBe(true);
});

test("his words while the turn waits for a task start a run of the same turn at once; its words come as a new paragraph, and the turn ends after it", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const words: string[] = [];
  const r = await rt.talk(agent(), null, "Delegate it.", (u) => {
    if (u.kind === "words") {
      words.push(u.text);
    }
  });
  f.run("life-main-id_1", "id_2", "running");
  taskOf(f, "running");
  f.item("life-main-id_1", {
    id: "w1",
    text: "Started.",
    type: "assistant_message",
  });
  f.run("life-main-id_1", "id_2", "completed");
  expect(await rt.steer("life-main-id_1", "Also check the dates.")).toBe(true);
  const sent = dispatched(f, "message.dispatch").at(-1);
  expect(sent).toMatchObject({
    dispatchMode: { type: "start_immediately" },
    text: "Also check the dates.",
    threadId: "life-main-id_1",
  });
  let isEnded = false;
  r.ended.then(
    () => {
      isEnded = true;
    },
    () => undefined
  );
  f.run("life-main-id_1", String(sent?.messageId), "running", 2);
  taskOf(f, "completed", { completionDelivery: { state: "delivered" } });
  f.item("life-main-id_1", {
    id: "w2",
    runId: "run_2",
    text: "Dates checked.",
    type: "assistant_message",
  });
  await Bun.sleep(1);
  expect(isEnded).toBe(false);
  f.run("life-main-id_1", String(sent?.messageId), "completed", 2);
  expect((await r.ended).ok).toBe(true);
  expect(words).toEqual(["Started.", "\n\nDates checked."]);
});

// Regression case: waiting-turn-spends-unbounded. A child crossed the spending line while its parent's run had ended:
// with no run to steer, the line never went in and the child's calls never stopped the turn.
test("waiting-turn-spends-unbounded: a child past the line while the turn waits starts a run with the line, and its calls past it stop the turn", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf({
    ...f.deps,
    spendingStop: (conn) =>
      REAL_T3_RUNTIME_DEPS.spendingStop(conn, (_, usd) =>
        Promise.resolve(
          usd > 3 ? "Stop: this turn passed its spending limit." : undefined
        )
      ),
    usdOf: (_runtime, _model, u) => u.tokensIn / 1000,
  });
  const r = await rt.talk(agent(), null, "Delegate it.", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  taskOf(f, "running");
  f.run("life-main-id_1", "id_2", "completed");
  f.run("child", "m_child", "running");
  f.usage("child", 4000);
  await Bun.sleep(1);
  expect(dispatched(f, "message.dispatch").at(-1)).toMatchObject({
    dispatchMode: { type: "start_immediately" },
    text: "Stop: this turn passed its spending limit.",
  });
  for (let i = 0; i <= PREFERENCE_DEFAULTS.callsPastSpendingStop; i += 1) {
    expect(dispatched(f, "thread.stop")).toHaveLength(0);
    f.item("child", {
      id: `tool_${i}`,
      status: "running",
      type: "command_execution",
    });
  }
  await Bun.sleep(1);
  expect(
    dispatched(f, "thread.stop").some(
      (row) =>
        row.threadId === "life-main-id_1" &&
        row.stopDelegatedTasks === true &&
        row.reason === "Life stopped the turn"
    )
  ).toBe(true);
  expect((await r.ended).ok).toBe(false);
});

test("a run his words started while the turn waits holds the turn's end, even when the task settles before T3 lists the run", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const r = await rt.talk(agent(), null, "Delegate it.", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  taskOf(f, "running");
  f.run("life-main-id_1", "id_2", "completed");
  expect(await rt.steer("life-main-id_1", "Also check the dates.")).toBe(true);
  const sent = dispatched(f, "message.dispatch").at(-1);
  let isEnded = false;
  r.ended.then(
    () => {
      isEnded = true;
    },
    () => undefined
  );
  taskOf(f, "completed", { completionDelivery: { state: "delivered" } });
  await Bun.sleep(1);
  expect(isEnded).toBe(false);
  f.run("life-main-id_1", String(sent?.messageId), "running", 2);
  f.run("life-main-id_1", String(sent?.messageId), "completed", 2);
  expect((await r.ended).ok).toBe(true);
});

test("acts-keep-their-turn: a launch whose reply is lost still leaves the turn on its thread, so the acts T3's hooks name by that thread find the turn", async () => {
  const db = new Database(":memory:", { strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into agent (id, name, brief, runtime, folder, status, created_at, session) values ('agt_test', 'Life', '', 'claude', '', 'active', '', 'thread-before')"
  );
  db.run(
    "insert into assignment (id, said, matter_id, agent_id, opened_at, opened_by, wait_until) values ('asg_lost', 'renew the boiler contract', null, 'agt_test', '', 'owner', '')"
  );
  // Claimed on the agent's last session, as every turn is (`claimTurn`).
  db.run(
    "insert into turn (agent_id, assignment_id, session, started_at, cause) values ('agt_test', 'asg_lost', 'thread-before', '2026-12-03T09:00:00.000Z', 'start')"
  );
  const lost = fakeT3({ isLaunchLost: true });
  const deps: T3RuntimeDeps = {
    ...lost.deps,
    holdTurnSession: (agentId, threadId) =>
      holdTurnSession(db, agentId, threadId),
  };
  await expect(
    t3RuntimeOf(deps).talk(agent(), null, "go", () => undefined)
  ).rejects.toThrow("the connection closed");
  // T3 took it and ran it: its hook recorded an act under T3's thread, the one the turn names.
  db.run("update turn set ended_at = '2026-12-03T09:10:00.000Z'");
  const acts = [
    { at: "2026-12-03T09:02:00.000Z", session: "life-main-id_1" },
  ] as const;
  const turns = actTurnsOf(db, [...acts]);
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({
    assignment: "asg_lost",
    said: "renew the boiler contract",
  });
  expect(
    actTurnsOf(db, [{ at: "2026-12-03T09:02:00.000Z", session: "other" }])
  ).toEqual([null]);
  db.close();
});

test("a managed turn with no open turn to name its thread is cancelled before its prompt", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf({ ...f.deps, holdTurnSession: () => false });
  await expect(
    rt.talk(agent(), null, "go", () => undefined)
  ).rejects.toBeInstanceOf(PrePromptCancelled);
  expect(f.calls.filter((c) => c.kind === "launch")).toEqual([]);
});

test("codex-subagent-tokens-count: a native helper's tokens count toward the turn's usage and its spending stop", async () => {
  const f = fakeT3();
  const heard: number[] = [];
  const rt = t3RuntimeOf({
    ...f.deps,
    usdOf: (_, __, u) => {
      heard.push(u.tokensIn);
      return 0;
    },
  });
  const r = await rt.talk(agent(), null, "go", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  f.usage("life-main-id_1", 1000, 4000);
  f.run("life-main-id_1", "id_2", "completed");
  expect((await r.ended).usage?.tokensIn).toBe(5000);
  expect(heard).toEqual([5000]);
});

test("a follow-up on the kept session dispatches into its thread, after the last run's unload, and a run of another message is not this turn's", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const first = await rt.talk(agent(), null, "one", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  f.run("life-main-id_1", "id_2", "completed");
  await first.ended;
  const second = await rt.talk(
    agent({ agentToolConnection: { key: "trn_test_b", url: "u" } }),
    "life-main-id_1",
    "two",
    () => undefined
  );
  const calls = f.calls.map((c) =>
    c.kind === "dispatch" ? String(c.value.type) : c.kind
  );
  expect(calls.indexOf("provider-session.detach")).toBeLessThan(
    calls.indexOf("message.dispatch")
  );
  expect(dispatched(f, "message.dispatch")[0]).toMatchObject({
    messageId: "id_3",
    text: "two",
    threadId: "life-main-id_1",
  });
  // The first run's late update is not the second's end.
  f.run("life-main-id_1", "id_2", "completed");
  let isEnded = false;
  void second.ended.then(() => {
    isEnded = true;
  });
  await Bun.sleep(5);
  expect(isEnded).toBe(false);
  f.run("life-main-id_1", "id_3", "completed", 2);
  expect((await second.ended).ok).toBe(true);
});

test("codex-idle-closes-starting-server: a slow thread start still completes its turn", async () => {
  const f = fakeT3({ launchDelayMs: 300 });
  const rt = t3RuntimeOf(f.deps);
  const r = await rt.talk(agent(), null, "slow", () => undefined);
  await Bun.sleep(200);
  f.run("life-main-id_1", "id_2", "starting");
  f.run("life-main-id_1", "id_2", "running");
  f.item("life-main-id_1", {
    id: "i1",
    messageId: "m1",
    text: "Done.",
    type: "assistant_message",
  });
  await r.begun;
  f.run("life-main-id_1", "id_2", "completed");
  expect((await r.ended).ok).toBe(true);
});

test("Stop and a cancelled signal stop the thread's run; a run Life stopped ends cancelled", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const signal = new AbortController();
  const r = await rt.talk(
    agent(),
    null,
    "long",
    () => undefined,
    signal.signal
  );
  f.run("life-main-id_1", "id_2", "running");
  await rt.cancel("life-main-id_1");
  expectOneDispatch(f, "thread.stop", {
    stopDelegatedTasks: true,
    threadId: "life-main-id_1",
  });
  signal.abort();
  await Bun.sleep(1);
  expect(dispatched(f, "thread.stop")).toHaveLength(2);
  f.run("life-main-id_1", "id_2", "interrupted");
  expect(await r.ended).toEqual({ ok: false, why: "cancelled" });
  await expect(r.begun).rejects.toThrow("cancelled");
});

test("an aborted ask is cancelled before anything is dispatched, and a busy session refuses another prompt", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const signal = new AbortController();
  signal.abort();
  await expect(
    rt.talk(agent(), null, "x", () => undefined, signal.signal)
  ).rejects.toBeInstanceOf(PrePromptCancelled);
  const r = await rt.talk(agent(), null, "x", () => undefined);
  await expect(
    rt.talk(agent(), r.ref, "y", () => undefined)
  ).rejects.toBeInstanceOf(SessionLive);
  expect(await rt.state(r.ref)).toBe("running");
});

test("a steer goes into the running run by its id; none runs, or T3 refuses: false", async () => {
  const f = fakeT3({
    refuseDispatch: (c) =>
      c.type === "message.dispatch" && c.text === "refused",
  });
  const rt = t3RuntimeOf(f.deps);
  expect(await rt.steer("life-main-id_1", "early")).toBe(false);
  await rt.talk(agent(), null, "go", () => undefined);
  expect(await rt.steer("life-main-id_1", "before T3 named the run")).toBe(
    false
  );
  f.run("life-main-id_1", "id_2", "running");
  expect(await rt.steer("life-main-id_1", "also this")).toBe(true);
  expect(dispatched(f, "message.dispatch").at(-1)).toMatchObject({
    dispatchMode: { targetRunId: "run_1", type: "steer_active" },
    text: "also this",
  });
  expect(await rt.steer("life-main-id_1", "refused")).toBe(false);
});

test("when T3 queues a steer as its own run, the turn stays open past the first run and delivers the queued run's answer", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const updates: string[] = [];
  const run = await rt.talk(agent(), null, "go", (u) => {
    if (u.kind === "words") updates.push(u.text);
  });
  f.run("life-main-id_1", "id_2", "running");
  expect(await rt.steer("life-main-id_1", "follow up")).toBe(true);
  const steerCmd = dispatched(f, "message.dispatch").at(-1);
  const steeredMessageId = String(steerCmd?.messageId);

  // T3 queued the steer as a separate run (`run_2`) instead of folding it into `run_1`.
  f.run("life-main-id_1", steeredMessageId, "queued", 2);
  f.item("life-main-id_1", {
    id: "w1",
    text: "First answer.",
    type: "assistant_message",
  });
  f.run("life-main-id_1", "id_2", "completed");

  // Turn must stay open while `run_2` is queued/running instead of unloading the thread.
  expect(await rt.state(run.ref)).toBe("running");

  f.run("life-main-id_1", steeredMessageId, "running", 2);
  f.item("life-main-id_1", {
    id: "w2",
    runId: "run_2",
    text: "Second answer.",
    type: "assistant_message",
  });
  f.run("life-main-id_1", steeredMessageId, "completed", 2);

  const end = await run.ended;
  expect(end.ok).toBe(true);
  expect(updates.join("")).toBe("First answer.\n\nSecond answer.");
});

test("stopping a turn while a queued steer run is pending ends cleanly without hanging", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const run = await rt.talk(agent(), null, "go", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  expect(await rt.steer("life-main-id_1", "follow up")).toBe(true);
  const steeredMessageId = String(
    dispatched(f, "message.dispatch").at(-1)?.messageId
  );
  f.run("life-main-id_1", steeredMessageId, "queued", 2);
  f.run("life-main-id_1", "id_2", "completed");
  await rt.stop(run.ref);
  const end = await run.ended;
  expect(end.ok).toBe(false);
  expect(end.why).toBe("cancelled");
});

test("queued steer already running before first run ends does not drop immediate words", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const updates: string[] = [];
  const run = await rt.talk(agent(), null, "go", (u) => {
    if (u.kind === "words") updates.push(u.text);
  });
  f.run("life-main-id_1", "id_2", "running");
  expect(await rt.steer("life-main-id_1", "follow up")).toBe(true);
  const steeredMessageId = String(
    dispatched(f, "message.dispatch").at(-1)?.messageId
  );

  // `run_2` emits both its answer AND its completion BEFORE `run_1` completes.
  f.run("life-main-id_1", steeredMessageId, "running", 2);
  f.item("life-main-id_1", {
    id: "w1",
    text: "First.",
    type: "assistant_message",
  });
  f.item("life-main-id_1", {
    id: "w2",
    runId: "run_2",
    text: "Early second.",
    type: "assistant_message",
  });
  f.run("life-main-id_1", steeredMessageId, "completed", 2);
  f.run("life-main-id_1", "id_2", "completed");

  const end = await run.ended;
  expect(end.ok).toBe(true);
  expect(updates.join("")).toBe("First.\n\nEarly second.");
});

test("steerInto holds the turn open across the bounded adoption window when the active run ends before the queued follow-up run appears", async () => {
  const f = fakeT3({ steerAdoptionTimeoutMs: 120 });
  const rt = t3RuntimeOf(f.deps);
  const updates: string[] = [];
  const run = await rt.talk(agent(), null, "go", (u) => {
    if (u.kind === "words") updates.push(u.text);
  });
  f.run("life-main-id_1", "id_2", "running");
  expect(await rt.steer("life-main-id_1", "stop printing labels")).toBe(true);
  const steeredMessageId = String(
    dispatched(f, "message.dispatch").at(-1)?.messageId
  );

  // Active run ends BEFORE T3 emits the queued follow-up run.
  let settled = false;
  void run.ended.then(() => {
    settled = true;
  });
  f.run("life-main-id_1", "id_2", "completed");
  await Bun.sleep(20);
  expect(settled).toBe(false);
  expect(await rt.state(run.ref)).toBe("running");

  // Follow-up run now appears within the adoption window and is adopted.
  f.run("life-main-id_1", steeredMessageId, "running", 2);
  f.item("life-main-id_1", {
    id: "w2",
    runId: "run_2",
    text: "Adjusted.",
    type: "assistant_message",
  });
  f.run("life-main-id_1", steeredMessageId, "completed", 2);

  const end = await run.ended;
  expect(end.ok).toBe(true);
  expect(updates.join("")).toBe("Adjusted.");
});

test("a follow-up run T3 creates after the adoption window, while the first run still works, is followed", async () => {
  const f = fakeT3({ steerAdoptionTimeoutMs: 10 });
  const rt = t3RuntimeOf(f.deps);
  const updates: string[] = [];
  const run = await rt.talk(agent(), null, "go", (u) => {
    if (u.kind === "words") updates.push(u.text);
  });
  f.run("life-main-id_1", "id_2", "running");
  expect(await rt.steer("life-main-id_1", "stop printing labels")).toBe(true);
  const steeredMessageId = String(
    dispatched(f, "message.dispatch").at(-1)?.messageId
  );
  await Bun.sleep(40);

  f.run("life-main-id_1", steeredMessageId, "queued", 2);
  f.run("life-main-id_1", "id_2", "completed");
  f.run("life-main-id_1", steeredMessageId, "running", 2);
  f.item("life-main-id_1", {
    id: "w2",
    runId: "run_2",
    text: "Adjusted.",
    type: "assistant_message",
  });
  f.run("life-main-id_1", steeredMessageId, "completed", 2);

  expect((await run.ended).ok).toBe(true);
  expect(updates.join("")).toBe("Adjusted.");
});

test("steerInto settles once the bounded adoption window expires when no follow-up run appears", async () => {
  const f = fakeT3({ steerAdoptionTimeoutMs: 40 });
  const rt = t3RuntimeOf(f.deps);
  const run = await rt.talk(agent(), null, "go", () => undefined);
  f.run("life-main-id_1", "id_2", "running");
  expect(await rt.steer("life-main-id_1", "folded into active run")).toBe(true);
  let settled = false;
  void run.ended.then(() => {
    settled = true;
  });
  f.run("life-main-id_1", "id_2", "completed");
  await Bun.sleep(10);
  expect(settled).toBe(false);
  const end = await run.ended;
  expect(end.ok).toBe(true);
});

test("cancelled queued steer reports cancelled instead of first run success, and reconnect snapshot replays both completed runs", async () => {
  // 1. Cancelled queued steer before first run completes.
  const f1 = fakeT3();
  const rt1 = t3RuntimeOf(f1.deps);
  const run1 = await rt1.talk(agent(), null, "go", () => undefined);
  f1.run("life-main-id_1", "id_2", "running");
  expect(await rt1.steer("life-main-id_1", "follow up")).toBe(true);
  const steeredId1 = String(
    dispatched(f1, "message.dispatch").at(-1)?.messageId
  );
  f1.run("life-main-id_1", steeredId1, "queued", 2);
  f1.run("life-main-id_1", steeredId1, "cancelled", 2);
  f1.run("life-main-id_1", "id_2", "completed");
  const end1 = await run1.ended;
  expect(end1.ok).toBe(false);
  expect(end1.why).toBe("cancelled");

  // 2. Single reconnect snapshot carrying both completed runs preserves the follow-up answer.
  const f2 = fakeT3();
  const rt2 = t3RuntimeOf(f2.deps);
  const words2: string[] = [];
  const run2 = await rt2.talk(agent(), null, "go", (u) => {
    if (u.kind === "words") words2.push(u.text);
  });
  f2.run("life-main-id_1", "id_2", "running");
  expect(await rt2.steer("life-main-id_1", "follow up")).toBe(true);
  const steeredId2 = String(
    dispatched(f2, "message.dispatch").at(-1)?.messageId
  );
  f2.play("life-main-id_1", {
    kind: "snapshot",
    projection: {
      messages: [],
      providerThreads: [],
      providerTurns: [],
      runs: [
        {
          activeAttemptId: "att_1",
          id: "run_1",
          ordinal: 1,
          startedAt: "2026-01-01T00:00:00.000Z",
          status: "completed",
          threadId: "life-main-id_1",
          userMessageId: "id_2",
        },
        {
          activeAttemptId: "att_2",
          id: "run_2",
          ordinal: 2,
          startedAt: "2026-01-01T00:00:05.000Z",
          status: "completed",
          threadId: "life-main-id_1",
          userMessageId: steeredId2,
        },
      ],
      subagents: [],
      turnItems: [
        {
          id: "w1",
          providerTurnId: "pt_1",
          runId: "run_1",
          status: "completed",
          text: "First.",
          type: "assistant_message",
        },
        {
          id: "w2",
          providerTurnId: "pt_2",
          runId: "run_2",
          status: "completed",
          text: "Recovered second.",
          type: "assistant_message",
        },
      ],
    },
    sequence: 4,
  });
  const end2 = await run2.ended;
  expect(end2.ok).toBe(true);
  expect(words2.join("")).toBe("First.\n\nRecovered second.");
});

test("launching in a restored managed project folder without .git runs git init, while custom folders stay untouched", async () => {
  const managed = join(PROJECT_WORK_FOLDERS, "restored-bakery");
  const custom = mkdtempSync(join(tmpdir(), "life-custom-folder-"));
  mkdirSync(managed, { recursive: true });
  try {
    expect(existsSync(join(managed, ".git"))).toBe(false);
    const f1 = fakeT3();
    const rt1 = t3RuntimeOf(f1.deps);
    const run1 = await rt1.talk(
      agent({ folder: managed, isMainSession: false }),
      null,
      "Continue the project",
      () => undefined
    );
    expect(existsSync(join(managed, ".git"))).toBe(true);
    f1.run("id_1", "id_2", "completed");
    await run1.ended;

    const f2 = fakeT3();
    const rt2 = t3RuntimeOf(f2.deps);
    const run2 = await rt2.talk(
      agent({ folder: custom, isMainSession: false }),
      null,
      "Inspect custom folder",
      () => undefined
    );
    expect(existsSync(join(custom, ".git"))).toBe(false);
    f2.run("id_1", "id_2", "completed");
    await run2.ended;

    // Missing git binary on PATH must never block or abort launching a restored managed folder.
    const managedNoGit = join(PROJECT_WORK_FOLDERS, "restored-no-git");
    mkdirSync(managedNoGit, { recursive: true });
    const prevPath = process.env.PATH;
    try {
      process.env.PATH = "";
      const f3 = fakeT3();
      const rt3 = t3RuntimeOf(f3.deps);
      const run3 = await rt3.talk(
        agent({ folder: managedNoGit, isMainSession: false }),
        null,
        "Continue without git",
        () => undefined
      );
      f3.run("id_1", "id_2", "completed");
      const end3 = await run3.ended;
      expect(end3.ok).toBe(true);
    } finally {
      process.env.PATH = prevPath;
      rmSync(managedNoGit, { force: true, recursive: true });
    }
  } finally {
    rmSync(managed, { force: true, recursive: true });
    rmSync(custom, { force: true, recursive: true });
  }
});

test("stops the embedded T3 server and clears admissionSecret if registerTurnAdmission fails", async () => {
  const f = fakeT3();
  let stopped = 0;
  let closed = 0;
  const origClose = f.client.close.bind(f.client);
  f.client.close = () => {
    closed += 1;
    origClose();
  };
  f.client.registerTurnAdmission = () =>
    Promise.reject(new Error("admission registration refused"));
  const rts = t3RuntimesOf({
    ...f.deps,
    start: async (settings) => {
      const started = await f.deps.start(settings);
      return {
        ...started,
        stop: async () => {
          stopped += 1;
          await started.stop();
        },
      };
    },
  });

  await expect(
    rts.runtime("codex").talk(agent(), null, "hi", () => undefined)
  ).rejects.toThrow("admission registration refused");
  expect(closed).toBe(1);
  expect(stopped).toBe(1);
  expect(rts.admissionSecret()).toBeUndefined();
});
