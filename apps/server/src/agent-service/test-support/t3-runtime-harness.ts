import "../../test-data/only-in-tests";
import { expect } from "bun:test";

import type { Agent } from "../contracts/contract";
import type { T3Client, T3Instructions } from "../runtimes/t3/t3-client";
import { T3CallFailed } from "../runtimes/t3/t3-client";
import type { T3RuntimeDeps } from "../runtimes/t3/t3-runtime";
import { REAL_T3_RUNTIME_DEPS, t3RuntimesOf } from "../runtimes/t3/t3-runtime";
import type { T3Run, T3StreamItem } from "../runtimes/t3/t3-wire";
import { T3TurnItem } from "../runtimes/t3/t3-wire";

// Shared scripted T3 runtime test harness for `t3-runtime*.test.ts`.

/** One runtime of a fresh set over `deps`. */
export const t3RuntimeOf = (deps: T3RuntimeDeps, instanceId = "codex") =>
  t3RuntimesOf(deps).runtime(instanceId);

export type T3Heard = T3StreamItem | { kind: "ended"; why: string };

/** A scripted T3: every call recorded, each followed thread's listener kept to play its stream. */
export function fakeT3Runtime(
  o: {
    /** The instance ids T3's catalog leaves out (missing, signed out, or without both host hooks). */
    unlisted?: string[];
    piModel?: string;
    resolveSelection?: (input: unknown) => unknown;
    subscription?: Record<string, string>;
    launchDelayMs?: number;
    /** The launch reaches T3 but its reply is lost (a crash or a disconnect). */
    isLaunchLost?: boolean;
    /** Why T3 fails a thread's projection, if it does. */
    projectionFailure?: (threadId: string) => Error | undefined;
    refuseDispatch?: (c: Record<string, unknown>) => boolean;
    /** T3 refuses the turn's instructions (a later revision held, or no host channel). */
    refuseInstructions?: boolean;
    /** Override the post-turn prompt-suggestion wait timeout in ms. */
    promptSuggestionWaitMs?: number;
    /** Override how long the read that keeps a session warm may take. */
    quietReadLimitMs?: number;
    /** Override the idle settings sync interval in ms. */
    settingsSyncIntervalMs?: number;
    /** Override the bounded adoption window after `steerInto` in ms. */
    steerAdoptionTimeoutMs?: number;
  } = {}
) {
  const calls: { kind: string; value: Record<string, unknown> }[] = [];
  const instructionsSet: T3Instructions[] = [];
  const listeners = new Map<string, (item: T3Heard) => void>();
  /** Each thread's runs as last played, which its projection shows. */
  const runsOf = new Map<string, Map<string, T3Run>>();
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
    auth: { status: "authenticated", type: o.subscription?.[id] },
    displayName: id,
    driver: id,
    hostHooks: {
      hostInstructions: true,
      personalConfigOff: true,
      toolHooks: true,
    },
    instanceId: id,
    models: (id === "pi" && o.piModel !== undefined
      ? [o.piModel]
      : ["gpt-test", "gpt-6.3-astra", "sonnet"]
    ).map((slug) => ({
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
        providers: [
          "claudeAgent",
          "codex",
          ...(o.piModel !== undefined ? ["pi"] : []),
        ]
          .filter((id) => o.unlisted?.includes(id) !== true)
          .map(listed),
        settings: {
          hostedWebSearchOffThreads: ["life-reads-"],
          personalConfig: false,
          toolHooks: [{ argv: ["guard"], event: "preToolUse" }],
        },
      }),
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
    firstOf: () => Promise.reject(new Error("no provider setup in this test")),
    follow: (threadId, hear) => {
      listeners.set(threadId, hear);
      return () => {
        listeners.delete(threadId);
      };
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
            runs: [...(runsOf.get(threadId)?.values() ?? [])],
            subagents: [],
            turnItems: [
              {
                id: "item_0",
                runId: "run_1",
                status: "completed",
                type: "user_message",
              },
            ],
          });
    },
    refreshProvider: (instanceId) => {
      calls.push({ kind: "refresh", value: { instanceId } });
      return Promise.resolve({});
    },
    rpc: (tag, payload) => {
      calls.push({ kind: "rpc", value: { payload, tag } });
      if (tag === "server.resolveModelSelection" && o.resolveSelection) {
        return Promise.resolve(o.resolveSelection(payload));
      }
      if (tag === "server.updateSettings") {
        return Promise.resolve({});
      }
      return Promise.reject(new Error("no provider setup in this test"));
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
    clearSessionFiles: () => undefined,
    clientOf: () => client,
    holdRecipients: () => undefined,
    holdTurnSession: () => true,
    keepTurnPlan: () => undefined,
    linkRootSession: () => undefined,
    newId: () => `id_${++n}`,
    prepare: () => Promise.resolve({ mcpServers: {}, toolHooks: [] }),
    promptSuggestionWaitMs: o.promptSuggestionWaitMs,
    quietReadLimitMs: o.quietReadLimitMs,
    settingsSyncIntervalMs: o.settingsSyncIntervalMs,
    steerAdoptionTimeoutMs: o.steerAdoptionTimeoutMs ?? 50,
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
  const play = (threadId: string, item: T3Heard) =>
    listeners.get(threadId)?.(item);
  const run = (
    threadId: string,
    messageId: string,
    status: T3Run["status"],
    ordinal = 1
  ) => {
    const payload: T3Run = {
      activeAttemptId: "att_1",
      id: `run_${ordinal}`,
      ordinal,
      startedAt: null,
      status,
      threadId,
      userMessageId: messageId,
    };
    const runs = runsOf.get(threadId) ?? new Map<string, T3Run>();
    runsOf.set(threadId, runs.set(payload.id, payload));
    play(threadId, {
      event: { payload, type: "run.updated" },
      kind: "event",
      sequence: 1,
    });
  };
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
    client,
    deps,
    exited,
    instructionsSet,
    item,
    live,
    play,
    promptWatchers,
    run,
    usage,
  };
}

export const t3TestAgent = (over: Partial<Agent> = {}): Agent => ({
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
export const t3TestAgentOn = (model: string) =>
  t3TestAgent({
    selection: {
      instanceId: "codex",
      model,
      options: [{ id: "reasoningEffort", value: "medium" }],
    },
  });

export const t3Dispatched = (
  f: ReturnType<typeof fakeT3Runtime>,
  type: string
): Record<string, unknown>[] =>
  f.calls
    .filter((c) => c.kind === "dispatch" && c.value.type === type)
    .map((c) => c.value);

export const expectOneT3Dispatch = (
  f: ReturnType<typeof fakeT3Runtime>,
  type: string,
  match: Record<string, unknown>
) => {
  const rows = t3Dispatched(f, type);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject(match);
};
