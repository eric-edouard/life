import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { readAgentChoices } from "../../../agent-service-reads/agent-choices";
import { actTurnsOf } from "../../../agent-service-reads/agent-reads";
import { SCHEMA } from "../../../agent-service-reads/agent-service-schema";
import { AGENT_CHOICES } from "../../../core/paths";
import { PREFERENCE_DEFAULTS } from "../../../core/preferences";
import { listUsdOf } from "../../../core/prices";
import { readSettings, SETTINGS, writeSettings } from "../../../core/settings";
import { dayNow } from "../../../memory/time/zone-store";
import { holdTurnSession } from "../../store/agent-session-writes";
import type { Agent, RunEnd, Update } from "../contract";
import { PrePromptCancelled, SessionLive } from "../contract";
import { READS_THREAD, readsRefusalOf } from "../send-guard";
import { runningUsdOf } from "../spending-in-turn";
import type { T3Client, T3Instructions } from "./t3-client";
import { T3CallFailed } from "./t3-client";
import type { T3RuntimeDeps } from "./t3-runtime";
import {
  instructionsOf,
  lifeTitleOf,
  REAL_T3_RUNTIME_DEPS,
  readsLimitOf,
  t3RuntimesOf,
  toolBridgesOf,
} from "./t3-runtime";
import { claimT3Tools, disarmT3Tools, t3BridgeSecret } from "./t3-tool-claims";
import type { T3Projection, T3Run, T3StreamItem } from "./t3-wire";
import { T3TurnItem } from "./t3-wire";

// The `codex` and `claude` runtimes over a scripted T3 (no server, no Codex): what it dispatches, what it hears, and what it does at
// a run's end, a stop, a steer, a spending stop and a lost server. Made-up agents and threads.

/** One runtime of a fresh set over `deps`. */
const t3RuntimeOf = (deps: T3RuntimeDeps, instanceId = "codex") =>
  t3RuntimesOf(deps).runtime(instanceId);

type Heard = T3StreamItem | { kind: "ended"; why: string };

/** A scripted T3: every call recorded, each followed thread's listener kept to play its stream. */
function fakeT3(
  o: {
    /** The instance ids T3's catalog leaves out (missing, signed out, or without both host hooks). */
    unlisted?: string[];
    launchDelayMs?: number;
    /** The launch reaches T3 but its reply is lost (a crash or a disconnect). */
    isLaunchLost?: boolean;
    /** Why T3 fails a thread's projection, if it does. */
    projectionFailure?: (threadId: string) => Error | undefined;
    refuseDispatch?: (c: Record<string, unknown>) => boolean;
    /** T3 refuses the turn's instructions (a later revision held, or no host channel). */
    refuseInstructions?: boolean;
    /** What a thread's projection adds (its lineage, the tasks it delegated). */
    threads?: Record<string, Pick<T3Projection, "subagents" | "thread">>;
    /** Override the post-turn prompt-suggestion wait timeout in ms. */
    promptSuggestionWaitMs?: number;
    /** Override the idle settings sync interval in ms. */
    settingsSyncIntervalMs?: number;
  } = {}
) {
  const calls: { kind: string; value: Record<string, unknown> }[] = [];
  const instructionsSet: T3Instructions[] = [];
  const listeners = new Map<string, (item: Heard) => void>();
  const promptWatchers = new Map<
    string,
    (
      item:
        | { kind: "ended"; why: string }
        | {
            kind: "suggestion";
            suggestion: { runId: string; text: string } | null;
          }
    ) => void
  >();
  const exited = Promise.withResolvers<number | null>();
  const listed = (id: string) => ({
    auth: { status: "authenticated" },
    displayName: id,
    driver: id,
    hostHooks: {
      hostInstructions: true,
      personalConfigOff: true,
      toolHooks: true,
    },
    instanceId: id,
    models: ["gpt-test", "gpt-6.3-astra", "sonnet"].map((slug) => ({
      capabilities: {
        optionDescriptors: ["effort", "reasoningEffort"].map((option) => ({
          id: option,
          label: option,
          options: ["low", "medium", "high"].map((v) => ({ id: v, label: v })),
          type: "select",
        })),
      },
      isDefault: slug === "sonnet",
      name: slug,
      slug,
    })),
    status: "ready",
  });
  const client: T3Client = {
    close: () => undefined,
    config: () =>
      Promise.resolve({
        providers: ["claudeAgent", "codex"]
          .filter((id) => !o.unlisted?.includes(id))
          .map(listed),
        settings: {
          hostedWebSearchOffThreads: ["life-reads-"],
          personalHooksAndPlugins: false,
          toolHooks: [{ argv: ["guard"], event: "preToolUse" }],
        },
      }),
    refreshProvider: (instanceId) => {
      calls.push({ kind: "refresh", value: { instanceId } });
      return Promise.resolve({});
    },
    rpc: (tag, payload) => {
      calls.push({ kind: "rpc", value: { payload, tag } });
      if (tag === "server.updateSettings") {
        return Promise.resolve({});
      }
      return Promise.reject(new Error("no provider setup in this test"));
    },
    firstOf: () => Promise.reject(new Error("no provider setup in this test")),
    createProject: (projectId, title, workspaceRoot) => {
      calls.push({
        kind: "project",
        value: { projectId, title, workspaceRoot },
      });
      return Promise.resolve();
    },
    dispatch: (command) => {
      calls.push({ kind: "dispatch", value: command });
      if (o.refuseDispatch?.(command) === true) {
        return Promise.reject(new T3CallFailed("refused", "refused"));
      }
      return Promise.resolve({});
    },
    follow: (threadId, hear) => {
      listeners.set(threadId, hear);
      return () => listeners.delete(threadId);
    },
    launch: async (input) => {
      calls.push({ kind: "launch", value: input });
      await Bun.sleep(o.launchDelayMs ?? 0);
      if (o.isLaunchLost === true) {
        throw new T3CallFailed("the connection closed");
      }
      return { threadId: String(input.threadId) };
    },
    pairingCredential: (scopes, label) => {
      calls.push({ kind: "pairingCredential", value: { label, scopes } });
      return Promise.resolve({ credential: "c", expiresAt: "e" });
    },
    setInstructions: (instructions) => {
      calls.push({ kind: "instructions", value: { ...instructions } });
      if (o.refuseInstructions === true) {
        return Promise.reject(
          new T3CallFailed("HostThreadInstructionsError", "refused")
        );
      }
      instructionsSet.push(instructions);
      return Promise.resolve();
    },
    projection: (threadId) => {
      const failure = o.projectionFailure?.(threadId);
      return failure
        ? Promise.reject(failure)
        : Promise.resolve({
            messages: [],
            providerThreads: [
              {
                appThreadId: "x",
                id: "pt_1",
                nativeThreadRef: {
                  driver: "claudeAgent",
                  nativeId: "native-session-1",
                  strength: "strong",
                },
                providerSessionId: "provider-session:shared",
                status: "idle",
              },
            ],
            providerTurns: [],
            runs: [],
            turnItems: [],
            ...o.threads?.[threadId],
          });
    },
    watchPromptSuggestion: (threadId, hear) => {
      calls.push({ kind: "watchPromptSuggestion", value: { threadId } });
      promptWatchers.set(threadId, hear);
      return () => {
        promptWatchers.delete(threadId);
      };
    },
  };
  let n = 0;
  const deps: T3RuntimeDeps = {
    clientOf: () => client,
    holdRecipients: () => undefined,
    holdTurnSession: () => true,
    clearSessionFiles: () => undefined,
    linkRootSession: () => undefined,
    newId: () => `id_${++n}`,
    prepare: () => Promise.resolve({ mcpServers: {}, toolHooks: [] }),
    promptSuggestionWaitMs: o.promptSuggestionWaitMs,
    settingsSyncIntervalMs: o.settingsSyncIntervalMs,
    spendingStop: REAL_T3_RUNTIME_DEPS.spendingStop,
    start: () =>
      Promise.resolve({
        bootstrapSecret: "s",
        exited: exited.promise,
        stop: () => Promise.resolve(),
        url: "http://t3.test",
      }),
    usdOf: (_, __, u) => u.tokensIn / 1000,
  };
  const play = (threadId: string, item: Heard) =>
    listeners.get(threadId)?.(item);
  const run = (
    threadId: string,
    messageId: string,
    status: T3Run["status"],
    ordinal = 1
  ) =>
    play(threadId, {
      event: {
        payload: {
          activeAttemptId: "att_1",
          id: `run_${ordinal}`,
          ordinal,
          startedAt: null,
          status,
          threadId,
          userMessageId: messageId,
        },
        type: "run.updated",
      },
      kind: "event",
      sequence: 1,
    });
  const item = (threadId: string, value: Record<string, unknown>) =>
    play(threadId, {
      event: {
        payload: T3TurnItem.parse({
          providerTurnId: "pturn_1",
          runId: "run_1",
          status: "completed",
          ...value,
        }),
        type: "turn-item.updated",
      },
      kind: "event",
      sequence: 2,
    });
  const usage = (
    threadId: string,
    inputTokens: number,
    other?: number,
    cachedInputTokens = 0
  ) =>
    play(threadId, {
      event: {
        payload: {
          id: "pturn_1",
          providerThreadId: "pt_1",
          runAttemptId: "att_1",
          status: "completed",
          turnTokenUsage: {
            cachedInputTokens,
            inputTokens,
            outputTokens: 10,
            ...(other === undefined
              ? {}
              : { otherUsage: { inputTokens: other, outputTokens: 0 } }),
          },
        },
        type: "provider-turn.updated",
      },
      kind: "event",
      sequence: 3,
    });
  /** One model response's running report (Codex's `last`, Pi's current message), heard at `at`. */
  const live = (
    threadId: string,
    r: { at: string; cached?: number; input: number; output: number }
  ) =>
    play(threadId, {
      event: {
        payload: {
          id: "pturn_1",
          providerThreadId: "pt_1",
          runAttemptId: "att_1",
          status: "running",
          tokenUsage: {
            cachedInputTokens: r.cached ?? 0,
            inputTokens: r.input,
            outputTokens: r.output,
            updatedAt: r.at,
            usedTokens: r.input + r.output,
          },
        },
        type: "provider-turn.updated",
      },
      kind: "event",
      sequence: 3,
    });
  return {
    calls,
    deps,
    exited,
    item,
    live,
    play,
    promptWatchers,
    instructionsSet,
    run,
    usage,
  };
}

const agent = (over: Partial<Agent> = {}): Agent => ({
  agentToolConnection: {
    key: "trn_test_a",
    url: "http://127.0.0.1:1/mcp/agt_test",
  },
  folder: "/tmp/life-test-folder",
  id: "agt_test",
  isMainSession: true,
  power: "full",
  rules: "Test rules.",
  selection: {
    instanceId: "codex",
    model: "gpt-test",
    options: [{ id: "reasoningEffort", value: "medium" }],
  },
  title: "Life",
  ...over,
});

/** The test agent on model `model` of the Codex-like instance, at medium. */
const on = (model: string) =>
  agent({
    selection: {
      instanceId: "codex",
      model,
      options: [{ id: "reasoningEffort", value: "medium" }],
    },
  });

const dispatched = (
  f: ReturnType<typeof fakeT3>,
  type: string
): Record<string, unknown>[] =>
  f.calls
    .filter((c) => c.kind === "dispatch" && c.value.type === type)
    .map((c) => c.value);

const expectOneDispatch = (
  f: ReturnType<typeof fakeT3>,
  type: string,
  match: Record<string, unknown>
) => {
  const rows = dispatched(f, type);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject(match);
};

test("a new session launches a thread at his model and effort, arms the turn's credential, and maps the run to the contract", async () => {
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
  expect(
    (await claimT3Tools("life-main-id_1", "mcp", t3BridgeSecret()))?.key
  ).toBe("trn_test_a");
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
    { kind: "words", text: "Jean Dupont." },
  ]);
  // The run's end disarms the thread and unloads its Codex, so the next turn's load starts a fresh bridge.
  expect(
    await claimT3Tools("life-main-id_1", "reads", t3BridgeSecret())
  ).toBeUndefined();
  await rt.stop("life-main-id_1");
  expectOneDispatch(f, "provider-session.detach", {
    providerSessionId: "provider-session:shared",
    threadId: "life-main-id_1",
  });
});

test("a thread the turn delegated claims its own key of the turn through T3's lineage, and none once the turn is over", async () => {
  const task = { childThreadId: "child", runId: "run_1", status: "running" };
  const f = fakeT3({
    threads: {
      child: {
        thread: {
          lineage: {
            parentThreadId: "life-main-id_1",
            relationshipToParent: "subagent",
          },
        },
      },
      "life-main-id_1": {
        subagents: [task],
        thread: {
          lineage: { parentThreadId: null, relationshipToParent: null },
        },
      },
    },
  });
  const rt = t3RuntimeOf(f.deps);
  const r = await rt.talk(agent(), null, "Split the work.", () => undefined);
  // Before T3 names the turn's run, nothing binds the child to it.
  expect(
    await claimT3Tools("child", "mcp", t3BridgeSecret(), () => "trn_child")
  ).toBeUndefined();
  f.run("life-main-id_1", "id_2", "running");
  expect(
    await claimT3Tools("child", "mcp", t3BridgeSecret(), (k) =>
      k === "trn_test_a" ? "trn_child" : undefined
    )
  ).toEqual({ agentId: "agt_test", door: "mcp", key: "trn_child" });
  f.run("life-main-id_1", "id_2", "completed");
  await r.ended;
  await rt.stop("life-main-id_1");
  expectOneDispatch(f, "thread.stop", {
    stopDelegatedTasks: true,
    threadId: "life-main-id_1",
  });
  // Its turn over, the child claims nothing more.
  expect(
    await claimT3Tools("child", "reads", t3BridgeSecret(), () => "trn_child")
  ).toBeUndefined();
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
  expect(
    (await claimT3Tools("life-main-id_1", "mcp", t3BridgeSecret()))?.key
  ).toBe("trn_test_b");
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

test("a key no turn granted arms nothing: its bridge claims no turn", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  await rt.talk(
    agent({ agentToolConnection: { key: "ungranted-key", url: "u" } }),
    null,
    "hi",
    () => undefined
  );
  expect(
    await claimT3Tools("life-main-id_1", "mcp", t3BridgeSecret())
  ).toBeUndefined();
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
    linkRootSession: (child, root) =>
      links.push([child, root, dispatched(f, "thread.stop").length]),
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
  r.ended.then(
    () => {
      isEnded = true;
    },
    () => undefined
  );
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
        return config();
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

test("every session gets the agent tool server's bridge, by the names its tools take", () => {
  const bridges = toolBridgesOf(
    "/bridge.js",
    "http://127.0.0.1:9/t3-tools/claim"
  );
  expect(bridges.agent_service).toMatchObject({
    enabled: true,
    transport: {
      args: ["/bridge.js"],
      env: expect.arrayContaining([
        { name: "LIFE_T3_TOOLS_DOOR", value: "mcp" },
        // Sensitive, so T3 blanks it for every client, the owner's own T3 app included.
        {
          name: "LIFE_T3_TOOLS_SECRET",
          sensitive: true,
          value: t3BridgeSecret(),
        },
      ]),
      type: "stdio",
    },
  });
});

test("a read-only turn runs on a thread the send guard holds to Life's tools: a full thread is never resumed by it, its own is (its reminder), and a full turn never resumes it", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const reader = agent({ isMainSession: false, power: "reads" });
  const r = await rt.talk(reader, "id_1", "x", () => undefined);
  expect(r.ref.startsWith(READS_THREAD)).toBe(true);
  expect(f.calls.find((c) => c.kind === "launch")?.value).toMatchObject({
    threadId: r.ref,
  });
  expect(f.instructionsSet.at(-1)).toMatchObject({
    text: `Test rules.\n\n${readsLimitOf(["agent_service"])}`,
    threadId: r.ref,
  });
  expect(readsRefusalOf(r.ref, "Bash")).toContain("a read-only turn");
  expect(readsRefusalOf(r.ref, "mcp__life_connector__search")).toBeUndefined();
  // A read-only turn never delegates: T3's task tools are refused on its thread like every other tool.
  for (const tool of [
    "mcp__t3-code__delegate_task",
    "mcp__t3_code__task_status",
    "mcp__t3-code__orchestrator_capabilities",
  ]) {
    expect(readsRefusalOf(r.ref, tool)).toContain("a read-only turn");
  }
  f.run(r.ref, "id_2", "completed");
  await r.ended;
  const again = await rt.talk(reader, r.ref, "remind", () => undefined);
  expect(again.ref).toBe(r.ref);
  f.run(r.ref, "id_3", "completed");
  await again.ended;
  const full = await rt.talk(
    agent({ isMainSession: false }),
    r.ref,
    "y",
    () => undefined
  );
  expect(full.ref).not.toBe(r.ref);
  expect(full.ref.startsWith(READS_THREAD)).toBe(false);
  expect(f.instructionsSet.at(-1)?.text).toMatch(
    /^Test rules\.\n\nTasks you delegate/
  );
  expect(readsRefusalOf(full.ref, "Bash")).toBeUndefined();
});

test("a Claude ask runs on T3's Claude instance at its effort, with its rules given to its thread alone and the turn's credential armed", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps, "claudeAgent");
  const r = await rt.talk(
    agent({
      selection: {
        instanceId: "claudeAgent",
        model: "sonnet",
        options: [{ id: "effort", value: "high" }],
      },
    }),
    null,
    "Who is my landlord?",
    () => undefined
  );
  expect(f.calls.find((c) => c.kind === "launch")?.value).toMatchObject({
    modelSelection: {
      instanceId: "claudeAgent",
      model: "sonnet",
      options: [{ id: "effort", value: "high" }],
    },
    runtimeMode: "full-access",
  });
  expect(f.instructionsSet).toMatchObject([
    {
      subject: "agt_test",
      text: expect.stringMatching(/^Test rules\.\n\nTasks you delegate/),
      threadId: r.ref,
    },
  ]);
  expect((await claimT3Tools(r.ref, "mcp", t3BridgeSecret()))?.key).toBe(
    "trn_test_a"
  );
  f.run(r.ref, "id_2", "completed");
  await r.ended;
});

test("Claude and Codex share one embedded T3 server; an instance T3 doesn't list blocks its runtime alone, before its prompt", async () => {
  const f = fakeT3({ unlisted: ["claudeAgent"] });
  let starts = 0;
  const set = t3RuntimesOf({
    ...f.deps,
    start: (settings) => {
      starts += 1;
      return f.deps.start(settings);
    },
  });
  expect(await set.runtime("codex").block()).toBeUndefined();
  expect(await set.runtime("claudeAgent").block()).toBe(
    "claudeAgent isn't ready on the embedded T3: T3 lists no instance claudeAgent"
  );
  // An instance without host instructions is refused like any unlisted one.
  expect(await set.runtime("pi").block()).toContain("pi isn't ready");
  expect(starts).toBe(1);
  // A turn on an unlisted selection is refused before its prompt in T3's words, nothing launched or armed, nothing in its place.
  const refused = set
    .runtime("claudeAgent")
    .talk(
      agent({ selection: { instanceId: "claudeAgent", model: "sonnet" } }),
      null,
      "go",
      () => undefined
    );
  await expect(refused).rejects.toBeInstanceOf(PrePromptCancelled);
  await expect(refused).rejects.toThrow(
    "claudeAgent can't run agents on T3 now (T3 lists no instance claudeAgent)"
  );
  expect(f.calls.filter((c) => c.kind === "launch")).toEqual([]);
  // A poll's read never asks T3 to check again; a turn asks once before it refuses.
  expect(
    f.calls.filter((c) => c.kind === "refresh").map((c) => c.value)
  ).toEqual([{ instanceId: "claudeAgent" }]);
});

test("a model or option T3 no longer offers is refused before the prompt, never replaced; no model runs on the instance's default", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  for (const selection of [
    { instanceId: "codex", model: "gone-model" },
    {
      instanceId: "codex",
      model: "gpt-test",
      options: [{ id: "reasoningEffort", value: "abyssal" }],
    },
  ]) {
    await expect(
      rt.talk(agent({ selection }), null, "go", () => undefined)
    ).rejects.toBeInstanceOf(PrePromptCancelled);
  }
  expect(f.calls.filter((c) => c.kind === "launch")).toEqual([]);
  expect(f.calls.filter((c) => c.kind === "refresh")).toEqual([]);
  await rt.talk(
    agent({ selection: { instanceId: "codex", model: null } }),
    null,
    "go",
    () => undefined
  );
  expect(
    f.calls.find((c) => c.kind === "launch")?.value.modelSelection
  ).toEqual({ instanceId: "codex", model: "sonnet" });
});

test("any instance id has its one runtime, whatever its driver, refused from the live catalog; the owner's choices are written from it", async () => {
  const f = fakeT3({ unlisted: ["claudeAgent"] });
  const set = t3RuntimesOf(f.deps);
  expect(set.runtime("made_up")).toBe(set.runtime("made_up"));
  expect(await set.runtime("made_up").block()).toContain("made_up isn't ready");
  try {
    await set.refreshChoices();
    expect(readAgentChoices()?.instances.map((i) => i.instanceId)).toEqual([
      "codex",
    ]);
  } finally {
    rmSync(AGENT_CHOICES, { force: true });
  }
});

test("Life's threads and projects show in the owner's T3 app tagged as Life's", () => {
  expect(lifeTitleOf("Book the dentist")).toBe("Life · Book the dentist");
  expect(lifeTitleOf("Life")).toBe("Life");
  expect(lifeTitleOf("Life · Book the dentist")).toBe(
    "Life · Book the dentist"
  );
  expect(lifeTitleOf("Lifestyle notes")).toBe("Life · Lifestyle notes");
  expect(lifeTitleOf("Life's taxes")).toBe("Life · Life's taxes");
  expect(lifeTitleOf("Life-coach call")).toBe("Life · Life-coach call");
});

test("the owner's T3 app is paired at T3's full-access level, never terminal, files or access", async () => {
  const f = fakeT3();
  const c = await t3RuntimesOf(f.deps).ownerPairingCredential();
  expect(c.credential).toBe("c");
  expect(f.calls.filter((call) => call.kind === "pairingCredential")).toEqual([
    {
      kind: "pairingCredential",
      value: {
        label: "Life (owner)",
        scopes: [
          "orchestration:read",
          "orchestration:operate",
          "settings:write",
          "source-control:write",
        ],
      },
    },
  ]);
});

test("instructions-per-thread: two overlapping agents each give their own thread their own instructions, never a shared file, both start orders", async () => {
  for (const order of [
    ["a", "b"],
    ["b", "a"],
  ] as const) {
    const f = fakeT3();
    const set = t3RuntimesOf(f.deps);
    const agents = {
      a: agent({
        agentToolConnection: {
          key: "trn_a",
          url: "http://127.0.0.1:1/mcp/agt_a",
        },
        id: "agt_a",
        inForce: "SENTINEL-A in force",
        isMainSession: false,
        rules: "You are SENTINEL-A.",
      }),
      b: agent({
        agentToolConnection: {
          key: "trn_b",
          url: "http://127.0.0.1:1/mcp/agt_b",
        },
        id: "agt_b",
        inForce: "SENTINEL-B in force",
        isMainSession: false,
        rules: "You are SENTINEL-B.",
      }),
    };
    const runs = await Promise.all(
      order.map((k) => set.runtime("codex").start(agents[k], `brief ${k}`))
    );
    const byThread = new Map(
      f.instructionsSet.map((i) => [i.threadId, i] as const)
    );
    expect(byThread.size).toBe(2);
    for (const [i, k] of order.entries()) {
      const given = byThread.get(runs[i]?.ref ?? "");
      const other = k === "a" ? "B" : "A";
      expect(given?.subject).toBe(`agt_${k}`);
      expect(given?.text).toContain(`SENTINEL-${k.toUpperCase()}`);
      expect(given?.text).not.toContain(`SENTINEL-${other}`);
      // What holds on every request goes with the instructions, never into the message as quoted text.
      expect(given?.text).toContain("in force");
      expect(
        f.calls.find(
          (c) => c.kind === "launch" && c.value.threadId === runs[i]?.ref
        )?.value
      ).toMatchObject({ initialMessage: { text: `brief ${k}` } });
    }
    // Each set lands before its own thread's prompt.
    for (const r of runs) {
      const at = (kind: string) =>
        f.calls.findIndex(
          (c) => c.kind === kind && c.value.threadId === r?.ref
        );
      expect(at("instructions")).toBeLessThan(at("launch"));
      f.run(r?.ref ?? "", "x", "completed");
    }
  }
});

test("instructions-per-thread: each turn's revision is later than the one before, so a later turn's instructions supersede the earlier", async () => {
  const f = fakeT3();
  const rt = t3RuntimeOf(f.deps);
  const first = await rt.talk(agent(), null, "one", () => undefined);
  f.run(first.ref, "id_2", "completed");
  await first.ended;
  const second = await rt.talk(
    agent({ inForce: "Changed priority: the flight first." }),
    first.ref,
    "two",
    () => undefined
  );
  const [r1, r2] = f.instructionsSet;
  expect(r1?.threadId).toBe(first.ref);
  expect(r2?.threadId).toBe(first.ref);
  expect(r2?.revision ?? 0).toBeGreaterThan(r1?.revision ?? 0);
  expect(r2?.text).toContain("Changed priority: the flight first.");
  f.run(second.ref, "id_3", "completed");
  await second.ended;
});

test("instructions-per-thread: a turn whose instructions T3 refuses never starts, and its credential is never armed", async () => {
  const f = fakeT3({ refuseInstructions: true });
  const rt = t3RuntimeOf(f.deps);
  disarmT3Tools("id_1");
  await expect(
    rt.talk(agent(), null, "go", () => undefined)
  ).rejects.toBeInstanceOf(PrePromptCancelled);
  expect(
    f.calls.some((c) => c.kind === "launch" || c.kind === "dispatch")
  ).toBe(false);
  expect(await claimT3Tools("id_1", "mcp", t3BridgeSecret())).toBeUndefined();
});

test.each(["Windows", "macOS"])(
  "instructionsOf identifies %s without promising tools",
  (host) => {
    const words = instructionsOf({ power: "full" }, [], host);
    expect(words).toContain(`Current host: ${host}.`);
    expect(words).toContain("verify availability and account access");
    const second = instructionsOf(
      { power: "full", rules: "You have your registered agent tools only." },
      ["agent_service"],
      host
    );
    expect(second).toContain("registered agent tools only");
    expect(second).not.toContain("1Password");
    expect(
      instructionsOf({ power: "reads" }, ["agent_service"], host)
    ).toContain("only the tools of");
  }
);

test("instructionsOf puts the rules first, then what holds on every request, then a full turn's delegated tasks' facts; nothing blank", () => {
  const tasks = instructionsOf({ power: "full" }, []).split("\n\n");
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toContain("delegate_task");
  expect(
    instructionsOf(
      { inForce: " Voice. ", power: "full", rules: " Rules. " },
      []
    )
  ).toBe(`Rules.\n\nVoice.\n\n${tasks[0]}`);
  expect(
    instructionsOf({ inForce: "  ", power: "full", rules: "Rules." }, [])
  ).toBe(`Rules.\n\n${tasks[0]}`);
  // A read-only turn can't delegate: it is told its own limit, never the tasks' facts.
  expect(
    instructionsOf({ power: "reads", rules: "Rules." }, ["agent_service"])
  ).not.toContain("delegate_task"); // A scope that limits its recipients says which programs a delegated task may name.
  expect(
    instructionsOf({ power: "full", recipients: ["codex"] }, [])
      .split("\n\n")
      .at(-1)
  ).toContain("only these agent programs see it: codex");
});

test("an unpriced instance's turns are priced at the dearest row, never free", () => {
  const usage = {
    contextFirst: null,
    contextLast: null,
    tokensCached: 0,
    tokensIn: 1_000_000,
    tokensOut: 0,
  };
  expect(REAL_T3_RUNTIME_DEPS.usdOf("pi", "default", usage)).toBeGreaterThan(0);
});

test("prompt suggestions: completed main-session turn ignores stale replay, captures matching suggestion with tools disarmed, then detaches", async () => {
  const f = fakeT3({ promptSuggestionWaitMs: 500 });
  const rt = t3RuntimeOf(f.deps);
  const suggestions: string[] = [];
  const r = await rt.talk(
    agent(),
    null,
    "Check my flights.",
    () => undefined,
    undefined,
    undefined,
    (text) => {
      suggestions.push(text);
    }
  );
  f.run(r.ref, "id_2", "running");
  f.run(r.ref, "id_2", "completed");
  await r.ended;
  // Tool credentials are already disarmed before the suggestion wait even finishes.
  expect(await claimT3Tools(r.ref, "mcp", t3BridgeSecret())).toBeUndefined();
  // Still attached while waiting for T3's suggestion.
  await Bun.sleep(10);
  expect(dispatched(f, "provider-session.detach")).toHaveLength(0);
  const watcher = f.promptWatchers.get(r.ref);
  expect(watcher).toBeDefined();
  // Stale suggestion from a prior run is ignored.
  watcher?.({
    kind: "suggestion",
    suggestion: { runId: "run_0", text: "Stale suggestion" },
  });
  expect(suggestions).toEqual([]);
  // Matching suggestion arrives, invokes callback, and triggers detach.
  watcher?.({
    kind: "suggestion",
    suggestion: { runId: "run_1", text: "  Send me the confirmation PDF  " },
  });
  await rt.stop(r.ref);
  expect(suggestions).toEqual(["Send me the confirmation PDF"]);
  expectOneDispatch(f, "provider-session.detach", { threadId: r.ref });
});

test("prompt suggestions: timeout, stop, unexpected new run, and socket loss all detach cleanly; non-main turns never subscribe", async () => {
  // Timeout detaches cleanly.
  const fTimeout = fakeT3({ promptSuggestionWaitMs: 25 });
  const rtTimeout = t3RuntimeOf(fTimeout.deps);
  const r1 = await rtTimeout.talk(
    agent(),
    null,
    "Ping",
    () => undefined,
    undefined,
    undefined,
    () => undefined
  );
  fTimeout.run(r1.ref, "id_2", "running");
  fTimeout.run(r1.ref, "id_2", "completed");
  await r1.ended;
  await Bun.sleep(50);
  expectOneDispatch(fTimeout, "provider-session.detach", { threadId: r1.ref });

  // Unexpected new run aborts wait immediately and detaches.
  const fNewRun = fakeT3({ promptSuggestionWaitMs: 5000 });
  const rtNewRun = t3RuntimeOf(fNewRun.deps);
  const r2 = await rtNewRun.talk(
    agent(),
    null,
    "Ping",
    () => undefined,
    undefined,
    undefined,
    () => undefined
  );
  fNewRun.run(r2.ref, "id_2", "running");
  fNewRun.run(r2.ref, "id_2", "completed");
  await r2.ended;
  await Bun.sleep(10);
  fNewRun.run(r2.ref, "other_msg", "running", 99);
  await Bun.sleep(20);
  expectOneDispatch(fNewRun, "provider-session.detach", { threadId: r2.ref });

  // Non-main-session turn launches without life-main- prefix and never subscribes.
  const fWorker = fakeT3({ promptSuggestionWaitMs: 5000 });
  const rtWorker = t3RuntimeOf(fWorker.deps);
  const rw = await rtWorker.start(
    agent({ id: "agt_w", isMainSession: false }),
    "Do background work"
  );
  expect(rw.ref.startsWith("life-main-")).toBe(false);
  fWorker.run(rw.ref, "id_2", "running");
  fWorker.run(rw.ref, "id_2", "completed");
  await rw.ended;
  await Bun.sleep(10);
  expect(
    fWorker.calls.filter((c) => c.kind === "watchPromptSuggestion")
  ).toHaveLength(0);
  expectOneDispatch(fWorker, "provider-session.detach", { threadId: rw.ref });
});

test("prompt suggestions: live setting toggle propagates to T3 server.updateSettings in both directions, and stop() during stopLeftTasks aborts immediately", async () => {
  const beforeSettings = readSettings(SETTINGS);
  try {
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: { promptSuggestions: true },
    });
    const f = fakeT3({ promptSuggestionWaitMs: 5000 });
    const rt = t3RuntimeOf(f.deps);
    const r1 = await rt.talk(agent(), null, "First", () => undefined);
    f.run(r1.ref, "id_2", "running");
    f.run(r1.ref, "id_2", "completed");
    await r1.ended;

    // Toggle off -> propagates false to T3 without restart.
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: {
        autoUpdateProviders: true,
        backgroundCompaction: false,
        promptSuggestions: false,
      },
    });
    const r2 = await rt.talk(agent(), r1.ref, "Second", () => undefined);
    f.run(r2.ref, "id_3", "running");
    f.run(r2.ref, "id_3", "completed");
    await r2.ended;
    expect(
      f.calls.filter(
        (c) => c.kind === "rpc" && c.value.tag === "server.updateSettings"
      )
    ).toEqual([
      {
        kind: "rpc",
        value: {
          payload: {
            patch: {
              autoUpdateProviders: true,
              backgroundCompactionEnabled: false,
              keepAwakeWhileAgentsWork: true,
              promptSuggestionsEnabled: false,
            },
          },
          tag: "server.updateSettings",
        },
      },
    ]);

    // Toggle back on -> propagates true to T3.
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: {
        autoUpdateProviders: false,
        backgroundCompaction: true,
        promptSuggestions: true,
      },
    });
    const r3 = await rt.talk(
      agent(),
      r2.ref,
      "Third",
      () => undefined,
      undefined,
      undefined,
      () => undefined
    );
    f.run(r3.ref, "id_4", "running");
    f.run(r3.ref, "id_4", "completed");
    await r3.ended;
    // Call stop() immediately (even before stopLeftTasks settles): must not wait 5s.
    const t0 = Date.now();
    await rt.stop(r3.ref);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(
      f.calls
        .filter(
          (c) => c.kind === "rpc" && c.value.tag === "server.updateSettings"
        )
        .at(-1)
    ).toEqual({
      kind: "rpc",
      value: {
        payload: {
          patch: {
            autoUpdateProviders: false,
            backgroundCompactionEnabled: true,
            keepAwakeWhileAgentsWork: true,
            promptSuggestionsEnabled: true,
          },
        },
        tag: "server.updateSettings",
      },
    });
  } finally {
    writeSettings(SETTINGS, beforeSettings);
  }
});

test("idle-settings-sync: disabling autoUpdateProviders while T3 is idle pushes server.updateSettings without starting another turn", async () => {
  const beforeSettings = readSettings(SETTINGS);
  try {
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: { autoUpdateProviders: true },
    });
    const f = fakeT3({ settingsSyncIntervalMs: 10 });
    f.deps.prepare = () =>
      Promise.resolve({
        autoUpdateProviders: true,
        mcpServers: {},
        toolHooks: [],
      });
    const rt = t3RuntimeOf(f.deps);
    const r = await rt.talk(agent(), null, "Hello", () => undefined);
    f.run(r.ref, "id_2", "running");
    f.run(r.ref, "id_2", "completed");
    await r.ended;
    // Now T3 is completely idle: disable autoUpdateProviders without starting any new turn.
    writeSettings(SETTINGS, {
      ...beforeSettings,
      agentService: { autoUpdateProviders: false },
    });
    await Bun.sleep(40);
    expect(
      f.calls.filter(
        (c) => c.kind === "rpc" && c.value.tag === "server.updateSettings"
      )
    ).toContainEqual({
      kind: "rpc",
      value: {
        payload: {
          patch: {
            autoUpdateProviders: false,
            backgroundCompactionEnabled: true,
            keepAwakeWhileAgentsWork: true,
            promptSuggestionsEnabled: true,
          },
        },
        tag: "server.updateSettings",
      },
    });
    f.exited.resolve(0);
  } finally {
    writeSettings(SETTINGS, beforeSettings);
  }
});
