import { expect, test } from "bun:test";

import { spendOfTurn } from "../../../memory/runs/spends";
import type { RunEnd } from "../contract";
import { providerTurnUsageOf, runFollowerOf } from "./t3-run-events";

// Regression case: t3-cached-input-counted-twice. T3's `inputTokens` holds its cache reads (`cachedInputTokens`); Life's
// usage keeps them apart, and spending adds them back. Counted in both, a one-line ask's 162K prompt (139K of it cached)
// was priced as 301K, over five times its equivalent.
test("t3-cached-input-counted-twice: a provider turn's cache reads leave its fresh input, and spending counts each token once", () => {
  const usage = providerTurnUsageOf({
    id: "pturn_test",
    providerThreadId: "pt_test",
    runAttemptId: "att_test",
    status: "completed",
    turnTokenUsage: {
      cachedInputTokens: 138_844,
      inputTokens: 162_028,
      otherUsage: { inputTokens: 1000, outputTokens: 5 },
      outputTokens: 271,
    },
  });
  expect(usage).toMatchObject({
    tokensCached: 138_844,
    tokensIn: 162_028 - 138_844 + 1000,
    tokensOut: 276,
  });
  const spend = spendOfTurn({
    agent_id: "agt_test",
    assignment_id: "asg_test",
    cost_usd: null,
    ended_at: "2026-12-18T15:17:43.767Z",
    model: "codex:gpt-6.3-astra",
    runtime: null,
    tokens_cached: usage?.tokensCached ?? null,
    tokens_in: usage?.tokensIn ?? null,
    tokens_out: usage?.tokensOut ?? null,
  });
  expect(spend.tokens?.input).toBe(162_028 + 1000);
  // A cache read is priced as one, never also as a fresh read.
  expect(spend.tokens?.cached).toBe(138_844);
  expect(spend.equivalentUsd).toBeCloseTo(
    ((162_028 - 138_844 + 1000) * 8 + 138_844 * 0.4 + 276 * 40) / 1e6,
    6
  );
});

test("cache reads never exceed the input they are part of", () => {
  expect(
    providerTurnUsageOf({
      id: "pturn_test",
      providerThreadId: "pt_test",
      runAttemptId: null,
      status: "completed",
      turnTokenUsage: {
        cachedInputTokens: 50,
        inputTokens: 10,
        outputTokens: 1,
      },
    })
  ).toMatchObject({ tokensCached: 10, tokensIn: 0 });
});

// Regression case: completed-snapshot-usage. On a reconnect T3 replaces an oversized replay with the thread's snapshot;
// a run that ended meanwhile was settled from its run row before the same snapshot's provider turns were read, so it
// ended with no usage and its 80,000 tokens came after, uncounted.
test("completed-snapshot-usage: a run that ended while away settles with the usage its snapshot carries", () => {
  const ends: RunEnd[] = [];
  const used: number[] = [];
  const follower = runFollowerOf("msg_test", {
    begun: () => undefined,
    ended: (end) => {
      ends.push(end);
    },
    toolStarted: () => undefined,
    update: () => undefined,
    used: (u) => {
      used.push(u.tokensIn);
    },
  });
  follower.hear({
    kind: "snapshot",
    projection: {
      messages: [],
      providerThreads: [],
      providerTurns: [
        {
          id: "pturn_test",
          providerThreadId: "pt_test",
          runAttemptId: "att_test",
          status: "completed",
          turnTokenUsage: {
            cachedInputTokens: 20_000,
            inputTokens: 80_000,
            outputTokens: 300,
          },
        },
      ],
      runs: [
        {
          activeAttemptId: "att_test",
          id: "run_test",
          ordinal: 1,
          startedAt: null,
          status: "completed",
          threadId: "thr_test",
          userMessageId: "msg_test",
        },
      ],
      turnItems: [],
    },
    sequence: 9,
  });
  expect(ends).toEqual([
    {
      ok: true,
      usage: {
        contextFirst: null,
        contextLast: null,
        tokensCached: 20_000,
        tokensIn: 60_000,
        tokensOut: 300,
      },
    },
  ]);
  expect(used).toEqual([60_000]);
});

test.each([true, false])(
  "a failed run names the provider only with a provider error item (%s)",
  (provider) => {
    const ends: RunEnd[] = [];
    runFollowerOf("msg_test", {
      begun: () => undefined,
      ended: (end) => {
        ends.push(end);
      },
      toolStarted: () => undefined,
      update: () => undefined,
      used: () => undefined,
    }).hear({
      kind: "snapshot",
      projection: {
        messages: [],
        providerThreads: [],
        providerTurns: [],
        runs: [
          {
            activeAttemptId: "att_test",
            id: "run_test",
            ordinal: 1,
            startedAt: null,
            status: "failed",
            threadId: "thr_test",
            userMessageId: "msg_test",
          },
        ],
        turnItems: [
          {
            ...(provider ? { providerTurnId: "provider_test" } : {}),
            failure: { message: "Failed to open codex provider session." },
            id: "item_test",
            runId: "run_test",
            status: "failed",
            type: "error",
          },
        ],
      },
      sequence: 9,
    });
    expect(ends[0]?.failure).toBe(provider ? "provider" : undefined);
    expect(ends.map((e) => e.why)).toEqual([
      "Failed to open codex provider session.",
    ]);
  }
);

// The phone's overview of agents' work: a run's task list (T3's `todo_list` item: Claude's TodoWrite or task tools,
// Codex's plan) reaches Life as a `plan` update; one another run of the same thread wrote is never this run's.
test("a run's todo_list item is its plan; another run's is ignored", () => {
  const plans: unknown[] = [];
  const follower = runFollowerOf("msg_test", {
    begun: () => undefined,
    ended: () => undefined,
    toolStarted: () => undefined,
    update: (u) => {
      if (u.kind === "plan") {
        plans.push(u.steps);
      }
    },
    used: () => undefined,
  });
  const todo = (runId: string, text: string) => ({
    id: `item_${runId}`,
    planId: "plan_test",
    providerTurnId: "pturn_test",
    runId,
    status: "completed",
    steps: [
      { id: "s1", status: "completed", text: "Read the folder" },
      { id: "s2", status: "running", text },
    ],
    type: "todo_list",
  });
  follower.hear({
    kind: "snapshot",
    projection: {
      messages: [],
      providerThreads: [],
      providerTurns: [],
      runs: [
        {
          activeAttemptId: "att_test",
          id: "run_test",
          ordinal: 2,
          startedAt: null,
          status: "running",
          threadId: "thr_test",
          userMessageId: "msg_test",
        },
      ],
      turnItems: [todo("run_earlier", "An earlier run's step")],
    },
    sequence: 1,
  });
  follower.hear({
    event: {
      payload: todo("run_earlier", "An earlier run's step"),
      type: "turn-item.updated",
    },
    kind: "event",
    sequence: 2,
  });
  expect(plans).toEqual([]);
  follower.hear({
    event: {
      payload: todo("run_test", "Sort the 2023 recipes"),
      type: "turn-item.updated",
    },
    kind: "event",
    sequence: 3,
  });
  expect(plans).toEqual([
    [
      { status: "completed", text: "Read the folder" },
      { status: "running", text: "Sort the 2023 recipes" },
    ],
  ]);
});
