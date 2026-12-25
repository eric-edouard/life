import { expect, test } from "bun:test";

import { spendOfTurn } from "../../../memory/runs/spends";
import type { RunEnd } from "../../contracts/contract";
import { providerTurnUsageOf, runFollowerOf } from "./t3-run-events";
import { T3TurnItem } from "./t3-wire";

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

function failedWith(
  ...items: {
    provider: boolean;
    kind?: string;
    resetAt?: unknown;
    status?: string;
  }[]
) {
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
      turnItems: items.map((item, n) =>
        T3TurnItem.parse({
          id: `error_${n}`,
          runId: "run_test",
          type: "error",
          status: "failed",
          failure: {
            class: item.kind,
            message: "Private content saying usage limit exceeded",
            ...(item.resetAt === undefined ? {} : { resetAt: item.resetAt }),
          },
          ...(item.provider ? { providerTurnId: "provider_test" } : {}),
          ...(item.status !== undefined ? { status: item.status } : {}),
        })
      ),
    },
    sequence: 9,
  });
  return ends[0];
}

test.each([true, false])(
  "only a failed provider item can name a cause (%s)",
  (provider) => {
    for (const kind of [
      "usage_limit",
      "permission_error",
      "validation_error",
      "transport_error",
      "unknown",
      "provider_error",
      "future",
      undefined,
    ] as const) {
      const end = failedWith({ provider, kind });
      expect(end?.failure).toBe(provider ? "provider" : undefined);
      expect(end?.providerFailure).toBe(
        provider &&
          kind !== "unknown" &&
          kind !== "provider_error" &&
          kind !== "future"
          ? kind
          : undefined
      );
      expect(end?.why).toBe("Private content saying usage limit exceeded");
    }
  }
);

test("recovered or pending retries and replaced errors cannot diagnose a later failure", () => {
  const limit = { provider: true, kind: "usage_limit" };
  for (const status of ["running", "completed"]) {
    expect(failedWith({ ...limit, status })?.failure).toBeUndefined();
    expect(
      failedWith(
        { provider: true, kind: "permission_error" },
        { ...limit, status }
      )?.providerFailure
    ).toBe("permission_error");
  }
  expect(
    failedWith(limit, { provider: true, kind: "unknown" })?.providerFailure
  ).toBeUndefined();
});

test("only a failed provider usage_limit item with a validated ISO resetAt sets providerResetAt", () => {
  const utc = "2026-12-21T18:00:00Z";
  const offset = "2026-12-21T19:00:00+01:00";
  expect(
    failedWith({ provider: true, kind: "usage_limit", resetAt: utc })
      ?.providerResetAt
  ).toBe(utc);
  expect(
    failedWith({ provider: true, kind: "usage_limit", resetAt: offset })
      ?.providerResetAt
  ).toBe(offset);
  // Malformed resetAt is dropped without failing T3TurnItem parsing.
  for (const bad of ["soon", "", null, 12345, "2026-12-21T18:00:00"]) {
    const end = failedWith({
      provider: true,
      kind: "usage_limit",
      resetAt: bad,
    });
    expect(end?.providerFailure).toBe("usage_limit");
    expect(end?.providerResetAt).toBeUndefined();
  }
  // Non-provider, non-usage_limit, and running/recovered retry notices never carry providerResetAt.
  expect(
    failedWith({ provider: false, kind: "usage_limit", resetAt: utc })
      ?.providerResetAt
  ).toBeUndefined();
  expect(
    failedWith({ provider: true, kind: "transport_error", resetAt: utc })
      ?.providerResetAt
  ).toBeUndefined();
  for (const status of ["running", "completed"]) {
    expect(
      failedWith({ provider: true, kind: "usage_limit", resetAt: utc, status })
        ?.providerResetAt
    ).toBeUndefined();
  }
  // A later failed error replaces an earlier resetAt rather than carrying it forward.
  expect(
    failedWith(
      { provider: true, kind: "usage_limit", resetAt: utc },
      { provider: true, kind: "usage_limit" }
    )?.providerResetAt
  ).toBeUndefined();
  expect(
    failedWith(
      { provider: true, kind: "usage_limit", resetAt: utc },
      { provider: true, kind: "transport_error" }
    )?.providerResetAt
  ).toBeUndefined();
});

// The phone's overview of agents' work: a run's task list (T3's `todo_list` item: Claude's TodoWrite or task tools,
// Codex's plan) reaches Life as a `plan` update; one another run of the same thread wrote is never this run's.
test("a compaction in the run is told once; an earlier run's is not", () => {
  const heard: string[] = [];
  const follower = runFollowerOf("msg_test", {
    begun: () => undefined,
    ended: () => undefined,
    toolStarted: () => undefined,
    update: (u) => {
      heard.push(u.kind);
    },
    used: () => undefined,
  });
  const compaction = (runId: string) => ({
    id: `item_${runId}`,
    providerTurnId: "pturn_test",
    runId,
    status: "completed",
    type: "compaction",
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
      turnItems: [compaction("run_earlier")],
    },
    sequence: 1,
  });
  expect(heard).toEqual([]);
  follower.hear({
    event: {
      payload: compaction("run_test"),
      type: "turn-item.updated",
    },
    kind: "event",
    sequence: 2,
  });
  expect(heard).toEqual(["compacted"]);
});

test("compaction emits compacting active true while running and false on completion or failure", () => {
  const events: Array<{ active?: boolean; kind: string }> = [];
  const follower = runFollowerOf("msg_test", {
    begun: () => undefined,
    ended: () => undefined,
    toolStarted: () => undefined,
    update: (u) => {
      events.push(
        u.kind === "compacting"
          ? { active: u.active, kind: u.kind }
          : { kind: u.kind }
      );
    },
    used: () => undefined,
  });
  follower.hear({
    event: {
      payload: {
        activeAttemptId: "att_1",
        id: "run_1",
        ordinal: 1,
        startedAt: null,
        status: "running",
        threadId: "thr_1",
        userMessageId: "msg_test",
      },
      type: "run.updated",
    },
    kind: "event",
    sequence: 1,
  });
  follower.hear({
    event: {
      payload: {
        id: "cmp_1",
        providerTurnId: "pt_1",
        runId: "run_1",
        status: "running",
        type: "compaction",
      },
      type: "turn-item.updated",
    },
    kind: "event",
    sequence: 2,
  });
  follower.hear({
    event: {
      payload: {
        id: "cmp_1",
        providerTurnId: "pt_1",
        runId: "run_1",
        status: "completed",
        type: "compaction",
      },
      type: "turn-item.updated",
    },
    kind: "event",
    sequence: 3,
  });
  // Second compaction interrupted by run failure still restores compacting to false.
  follower.hear({
    event: {
      payload: {
        id: "cmp_2",
        providerTurnId: "pt_1",
        runId: "run_1",
        status: "in_progress",
        type: "compaction",
      },
      type: "turn-item.updated",
    },
    kind: "event",
    sequence: 4,
  });
  follower.hear({
    event: {
      payload: {
        activeAttemptId: "att_1",
        id: "run_1",
        ordinal: 1,
        startedAt: null,
        status: "failed",
        threadId: "thr_1",
        userMessageId: "msg_test",
      },
      type: "run.updated",
    },
    kind: "event",
    sequence: 5,
  });
  expect(events).toEqual([
    { active: true, kind: "compacting" },
    { active: false, kind: "compacting" },
    { kind: "compacted" },
    { active: true, kind: "compacting" },
    { active: false, kind: "compacting" },
  ]);
});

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

// Regression: an assistant_message item created with empty text must still register its offset (0) so subsequent
// text-delta chunks stream immediately instead of being dropped until a full turn-item.updated arrives.
test("empty-start assistant_message streams text-delta chunks from offset 0 without breaking snapshot dedup", () => {
  const chunks: string[] = [];
  const follower = runFollowerOf("msg_user", {
    begun: () => undefined,
    ended: () => undefined,
    toolStarted: () => undefined,
    update: (u) => {
      if (u.kind === "words") {
        chunks.push(u.text);
      }
    },
    used: () => undefined,
  });

  follower.hear({
    event: {
      payload: {
        activeAttemptId: "att_1",
        id: "run_1",
        ordinal: 1,
        startedAt: null,
        status: "running",
        threadId: "thr_1",
        userMessageId: "msg_user",
      },
      type: "run.updated",
    },
    kind: "event",
    sequence: 1,
  });

  // Unregistered delta before the item exists is ignored (ownership unverified).
  follower.hear({
    chunk: "ignored",
    id: "item_1",
    kind: "text-delta",
    offset: 0,
    sequence: 2,
    target: "turn-item",
  });
  expect(chunks).toEqual([]);

  // Empty-start assistant_message registers both item_1 and message_1 at offset 0.
  const emptyItem = {
    id: "item_1",
    messageId: "message_1",
    providerTurnId: "pturn_1",
    runId: "run_1",
    status: "running",
    text: "",
    type: "assistant_message",
  };
  follower.hear({
    event: { payload: emptyItem, type: "turn-item.updated" },
    kind: "event",
    sequence: 3,
  });

  // Both turn-item and message target deltas advance monotonically from offset 0.
  follower.hear({
    chunk: "```life:visual\n",
    id: "item_1",
    kind: "text-delta",
    offset: 0,
    sequence: 4,
    target: "turn-item",
  });
  follower.hear({
    chunk: '{"fallback":"ok","html":"<p>hi</p>"}',
    id: "message_1",
    kind: "text-delta",
    offset: 15,
    sequence: 5,
    target: "message",
  });

  // A stale/duplicate empty snapshot after partial output must NOT reset the published offset.
  follower.hear({
    event: { payload: emptyItem, type: "turn-item.updated" },
    kind: "event",
    sequence: 6,
  });
  follower.hear({
    chunk: "\n```",
    id: "item_1",
    kind: "text-delta",
    offset: 51,
    sequence: 7,
    target: "turn-item",
  });

  expect(chunks).toEqual([
    "```life:visual\n",
    '{"fallback":"ok","html":"<p>hi</p>"}',
    "\n```",
  ]);
});
