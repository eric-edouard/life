import { expect, test } from "bun:test";

import {
  JOB_BILLERS,
  spendOfTurn,
  spendsOf,
  spendsOfLine,
  spendsOfVoice,
} from "./spends";

const AT = "2026-11-21T10:00:00.000Z";
const tokens = { cached: 0, input: 1_000_000, output: 0 };
const call = (more: Record<string, unknown>) => ({
  at: AT,
  kind: "model.run",
  reads: { whatsapp: 2 },
  run: "r1",
  tokens,
  ...more,
});

test("a routed call is billed per router, each its own dollars and tokens, the call on the last tried; a router not always priced is not reported, its dollars a floor; a line before routers by its engine's cost", () => {
  const half = { cached: 0, input: 500_000, output: 0 };
  expect(
    spendsOfLine(
      call({
        engine: "retired",
        router: "retired",
        spentByRouter: {
          retired: { costUsd: 0.1, isPriced: true, tokens: half },
          openrouter: { costUsd: 0.25, isPriced: false, tokens: half },
        },
      }),
      "night"
    )
  ).toEqual([
    {
      at: AT,
      basis: "meteredUsageCost",
      calls: 1,
      hasCompleteCostData: true,
      kind: "night",
      provider: "retired",
      reads: { whatsapp: 2 },
      run: "r1",
      tokens: half,
      usd: 0.1,
    },
    {
      at: AT,
      basis: "meteredUsageCost",
      calls: 0,
      hasCompleteCostData: false,
      kind: "night",
      provider: "openrouter",
      tokens: half,
      usd: 0.25,
    },
  ]);
  expect(
    spendsOfLine(call({ costUsd: 0.1, engine: "retired" }), "daytime")
  ).toMatchObject([
    { hasCompleteCostData: true, provider: "retired", tokens, usd: 0.1 },
  ]);
  expect(spendsOfLine(call({ engine: "openrouter" }), "daytime")).toMatchObject(
    [{ hasCompleteCostData: false }]
  );
});

test("a subscription call is its tokens at list price, never billed; a model with no price at its runtime's dearest, never free; the local models are billed at $0", () => {
  expect(
    spendsOfLine(call({ engine: "claude", model: "sonnet" }), "daytime")[0]
  ).toMatchObject({
    basis: "estimatedListPriceCost",
    equivalentUsd: 2,
    hasCompleteCostData: true,
  });
  expect(
    spendsOfLine(call({ engine: "codex", model: "made-up" }), "daytime")[0]
  ).toMatchObject({
    basis: "estimatedListPriceCost",
    hasCompleteCostData: true,
  });
  expect(
    spendsOfLine(
      call({ engine: "claude", model: "sonnet", tokens: undefined }),
      "daytime"
    )[0]
  ).toMatchObject({ hasCompleteCostData: false });
  expect(
    spendsOfLine(
      { at: AT, count: 3, kind: "model.local", model: "foundation", ms: 900 },
      "daytime"
    )
  ).toEqual([
    {
      at: AT,
      basis: "meteredUsageCost",
      calls: 3,
      hasCompleteCostData: true,
      kind: "daytime",
      ms: 900,
      provider: "apple",
      usd: 0,
    },
  ]);
  expect(spendsOfLine({ at: AT, kind: "run.start" }, "daytime")).toEqual([]);
});

test("a turn is its runtime's tokens at its model's list price, its cache reads in its input; a turn from before the column, or with no usage, has none", () => {
  const turn = {
    agent_id: "agt_000000000001",
    assignment_id: "asg_000000000001",
    cost_usd: null,
    ended_at: AT,
    model: "codex:default",
    runtime: "codex",
    tokens_cached: 0,
    tokens_in: 1_000_000,
    tokens_out: null,
  };
  // The agent service keeps cache reads apart: 100 in and 1,000 read are 1,100 in, at $2 and $0.10 a million.
  expect(
    spendOfTurn({ ...turn, tokens_cached: 1000, tokens_in: 100 }).equivalentUsd
  ).toBeCloseTo(0.0003);
  const estimate = spendOfTurn({ ...turn, model: "codex:unlisted" });
  expect(estimate.hasCompleteCostData).toBe(false);
  expect(estimate.equivalentUsd).toBeGreaterThan(0);
  const unknown = spendOfTurn({
    ...turn,
    tokens_cached: null,
    tokens_in: null,
  });
  expect(unknown.hasCompleteCostData).toBe(false);
  expect(unknown.tokens).toBeUndefined();
  expect(spendOfTurn(turn)).toMatchObject({
    agent: "agt_000000000001",
    basis: "estimatedListPriceCost",
    equivalentUsd: 2,
    hasCompleteCostData: true,
    kind: "agents",
    provider: "unknown",
  });
  expect(spendOfTurn({ ...turn, model: null })).toMatchObject({
    hasCompleteCostData: false,
    provider: "unknown",
  });
});

test("a turn that reported its billed dollars is metered; one that did not is priced at list, incomplete with no price row", () => {
  const turn = {
    agent_id: "agt_000000000001",
    assignment_id: "asg_000000000001",
    cost_usd: 0.004,
    ended_at: AT,
    model: "pi:flash",
    runtime: "pi",
    tokens_cached: 0,
    tokens_in: 1000,
    tokens_out: 10,
  };
  expect(spendOfTurn(turn)).toMatchObject({
    basis: "meteredUsageCost",
    hasCompleteCostData: true,
    provider: "unknown",
    usd: 0.004,
  });
  expect(spendOfTurn({ ...turn, cost_usd: null })).toMatchObject({
    basis: "estimatedListPriceCost",
    hasCompleteCostData: false,
  });
  expect(
    spendOfTurn({
      ...turn,
      model: "openrouter/deepseek/deepseek-v4.1-flash-1214",
    })
  ).toMatchObject({
    basis: "meteredUsageCost",
    hasCompleteCostData: true,
    provider: "openrouter",
    usd: 0.004,
  });
});

test("a call made in a processing run's step is the night's; any other the daytime's", () => {
  const runs = [
    {
      children: ["memory.extract/r1"],
      id: "memory.nightly/n1",
      step: "memory.nightly",
    },
    {
      id: "memory.extract/r1",
      processingRun: "memory.nightly/n1",
      step: "memory.extract",
    },
    { id: "memory.files/r2", step: "memory.files" },
  ] as Parameters<typeof spendsOf>[1];
  const kinds = spendsOf(
    [call({ engine: "openrouter" }), call({ engine: "openrouter", run: "r2" })],
    runs
  ).map((s) => s.kind);
  expect(kinds).toEqual(["night", "daytime"]);
});

test("Voice's spends: a settled job's Scribe seconds at the day's rate, a speech job's own work at $0, a maybe-billed send not reported; a note's seconds; its model runs at list price", () => {
  const spends = spendsOfVoice({
    jobs: [
      {
        at: AT,
        billableSeconds: 3600,
        outcome: "billed",
        seconds: 3000,
        transcriber: "scribe",
      },
      {
        at: AT,
        billableSeconds: 0,
        outcome: "billed",
        seconds: 600,
        transcriber: "speech",
      },
      {
        at: AT,
        billableSeconds: 60,
        outcome: "maybe_billed",
        seconds: 60,
        transcriber: "scribe",
      },
    ],
    modelRuns: [
      {
        at: AT,
        inputTokens: 1_000_000,
        latencyMs: 5,
        model: "claude-sonnet-5-5",
        outputTokens: 0,
        provider: "claude-code",
      },
    ],
    unsettled: 0,
    voiceNotes: [
      { at: AT, billableSeconds: 1800, route: "whole", seconds: 1800 },
      { at: AT, billableSeconds: null, route: null, seconds: null },
    ],
  });
  expect(
    spends.map((s) => [
      s.provider,
      s.basis,
      s.hasCompleteCostData,
      s.usd ?? s.equivalentUsd,
    ])
  ).toEqual([
    ["elevenlabs", "meteredUsageCost", true, 0.2],
    ["speech", "meteredUsageCost", true, 0],
    ["elevenlabs", "meteredUsageCost", false, undefined],
    ["elevenlabs", "meteredUsageCost", true, 0.1],
    ["elevenlabs", "meteredUsageCost", false, undefined],
    ["claude", "estimatedListPriceCost", true, 2],
  ]);
  expect(spends.every((s) => s.kind === "voice")).toBe(true);
});

test("the recorded route separates historical speech from MAI for the same day", () => {
  const at = "2026-12-14T00:00:00Z";
  const job = {
    at,
    billableSeconds: 3600,
    seconds: 3600,
    outcome: "billed" as const,
  };
  const note = { at, billableSeconds: 1800, seconds: 1800 };
  const spends = spendsOfVoice({
    jobs: [
      { ...job, transcriber: "speech" },
      {
        ...job,
        at: "2026-11-12T01:00:00Z",
        sentAt: at,
        transcriber: "speech-mai",
      },
      { ...job, transcriber: "mai", outcome: "maybe_billed" },
    ],
    voiceNotes: [
      { ...note, route: "turns" },
      { ...note, route: "mai-turns" },
      { ...note, route: "mai" },
    ],
    modelRuns: [],
    unsettled: 0,
  });
  expect(spends.map((s) => [s.provider, s.usd])).toEqual([
    ["speech", 0],
    ["elevenlabs", 0.2],
    ["speech", 0],
    ["openrouter", 0.1],
    ["openrouter", undefined],
    ["elevenlabs", 0.1],
    ["openrouter", 0.05],
    ["openrouter", 0.05],
  ]);
});

test("a voice note's stored route is free text: every known one keeps its price, an unrecognised one stays readable with incomplete cost", () => {
  const at = "2026-12-14T00:00:00Z";
  const routes = ["whole", "turns", "scribe", null, "mai", "made-up"];
  const spends = spendsOfVoice({
    jobs: [],
    modelRuns: [],
    unsettled: 0,
    voiceNotes: routes.map((route) => ({
      at,
      billableSeconds: 3600,
      route,
      seconds: 3600,
    })),
  });
  expect(spends.map((s) => [s.provider, s.hasCompleteCostData, s.usd])).toEqual(
    [
      ["elevenlabs", true, 0.2],
      ["elevenlabs", true, 0.2],
      ["elevenlabs", true, 0.2],
      ["elevenlabs", true, 0.2],
      ["openrouter", true, 0.1],
      ["unknown", false, undefined],
    ]
  );
});

test("a transcriber with no biller does not compile (`bun check` types this file)", () => {
  const { mai, scribe, speech } = JOB_BILLERS;
  // @ts-expect-error rejecting: `speech-mai` has no row
  const missing: typeof JOB_BILLERS = { mai, scribe, speech };
  expect(Object.keys(missing)).toHaveLength(3);
});

test("a live voice conversation is one call, each model's tokens at its own price, cached ones at theirs; a model without a price is no total", () => {
  const usage = {
    audioIn: 1_000_000,
    audioOut: 500_000,
    cachedAudioIn: 400_000,
    cachedTextIn: 0,
    model: "openai:gpt-realtime-2.1",
    textIn: 100_000,
    textOut: 0,
  };
  const line = (...models: object[]) =>
    spendsOfLine(
      { at: "2026-12-31T10:00:00Z", kind: "live-voice.spent", usage: models },
      "daytime"
    );
  // 0.6M new sound at $32, 0.4M cached at $0.40, 0.5M spoken at $64, 0.1M text at $4.
  expect(line(usage)).toMatchObject([
    {
      calls: 1,
      hasCompleteCostData: true,
      kind: "voice",
      provider: "openai",
      tokens: { cached: 400_000, input: 1_100_000, output: 500_000 },
    },
  ]);
  expect(line(usage)[0]?.usd).toBeCloseTo(51.76, 6);
  expect(line(usage, { ...usage, model: "openai:unpriced" })).toMatchObject([
    { calls: 1, hasCompleteCostData: true },
    { calls: 0, hasCompleteCostData: false },
  ]);
  expect(
    spendsOfLine({ at: AT, kind: "live-voice.spent", usage: "cut" }, "daytime")
  ).toEqual([]);
});
