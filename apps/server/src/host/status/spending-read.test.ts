import { afterAll, describe, expect, test as it, spyOn } from "bun:test";
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { MatterView } from "../../memory/matters/matters";
import type { Spend } from "../../memory/runs/spends";
import { dayNow } from "../../memory/time/zone-store";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { readModelSpending, readPaidThisMonth } from "./spending-read";

// `read_model_spending` on made-up day files of a month long past, today and the month's agents and matters mocked: the
// phone's fixture (`read_model_spending`).

const DIR = join(LIFE_STATE_DIR, "spending");
afterAll(() => {
  for (const d of ["2020-02-01", "2020-02-03"]) {
    rmSync(join(DIR, `${d}.json`), { force: true });
  }
});
const sum = { billedUsd: 0, calls: 1, equivalentUsd: 0, tokens: 0 };

/** The agent service's turns, as its store holds them. */
const mockTurns = async (value: readonly Record<string, unknown>[]) => {
  const agentService =
    await import("../../agent-service-reads/agent-service-read");
  return spyOn(agentService, "readAgentServiceStore").mockReturnValue({
    state: "ok",
    value,
  });
};

it("read_model_spending: a past month's days as held, billed and equivalent apart by provider and kind, today live, unsettled Voice work counted, the top matters by tokens and id, a pi turn billed apart", async () => {
  const book = await import("../../memory/matters/matters");
  const who = await import("../../memory/people/read-people");
  const spending = await import("../health/spending");
  writeJson(join(DIR, "2020-02-01.json"), {
    byKind: [
      { ...sum, billedUsd: 0.25, kind: "night", tokens: 1000 },
      { ...sum, equivalentUsd: 1.5, kind: "agents", tokens: 500_000 },
      { ...sum, billedUsd: 0.003, kind: "web_search" },
    ],
    byProvider: [
      {
        ...sum,
        basis: "meteredUsageCost",
        billedUsd: 0.25,
        hasCompleteCostData: true,
        provider: "openrouter",
        tokens: 1000,
      },
      {
        ...sum,
        basis: "estimatedListPriceCost",
        equivalentUsd: 1.5,
        hasCompleteCostData: true,
        provider: "claude",
        tokens: 500_000,
      },
      {
        ...sum,
        basis: "meteredUsageCost",
        billedUsd: 0.003,
        hasCompleteCostData: true,
        provider: "web_search",
      },
    ],
    day: "2020-02-01",
    unsettled: 0,
  });
  writeJson(join(DIR, "2020-02-03.json"), {
    byKind: [{ ...sum, billedUsd: 0.1, kind: "voice" }],
    byProvider: [
      {
        ...sum,
        basis: "meteredUsageCost",
        billedUsd: 0.1,
        hasCompleteCostData: false,
        provider: "elevenlabs",
      },
    ],
    day: "2020-02-03",
    unsettled: 1,
  });
  const live = spyOn(spending, "readDaySpends").mockResolvedValue({
    spends: [
      {
        at: "2020-02-29T10:00:00.000Z",
        basis: "meteredUsageCost",
        calls: 1,
        hasCompleteCostData: true,
        kind: "daytime",
        provider: "openrouter",
        usd: 0.05,
      },
    ],
    unsettled: 0,
  });
  const read = await mockTurns([
    {
      agent_id: "agt_000000000001",
      assignment_id: "asg_000000000001",
      matter_id: "matter_000000000001",
      // Priced on its own day: a day the price table holds (the agent service read is mocked).
      ended_at: "2026-11-10T10:00:00.000Z",
      model: "claude:opus",
      runtime: "claude",
      tokens_cached: 0,
      tokens_in: 400_000,
      tokens_out: 100_000,
    },
    {
      agent_id: "agt_000000000001",
      assignment_id: "asg_000000000001",
      matter_id: "matter_000000000001",
      // A turn on pi: billed by OpenRouter, apart from the plans' equivalent.
      cost_usd: 0.01,
      ended_at: "2026-11-10T11:00:00.000Z",
      model: "pi:openrouter/deepseek/deepseek-v4.1-flash-1214",
      runtime: "pi",
      tokens_cached: 0,
      tokens_in: 900,
      tokens_out: 100,
    },
  ]);
  const testMatter: MatterView = {
    areas: [],
    hasOwnOpenStep: false,
    id: "matter_000000000001",
    important: false,
    lifecycle: "open",
    name: "Test shop fit-out",
    openSteps: [],
    owedTo: [],
    projects: [],
    status: "moving",
    steps: [
      {
        at: "2020-02-01T10:00:00.000Z",
        day: "2020-02-01",
        kind: "to_do",
        quote: "",
        ref: "obs_000000000001",
        text: "Test shop fit-out",
      },
    ],
    waitingOn: [],
    with: [],
  };
  const matters = spyOn(book, "readMatterBook").mockResolvedValue([testMatter]);
  const people = spyOn(who, "readPeople").mockResolvedValue(
    await who.readPeople()
  );
  try {
    const answer = await readModelSpending("2020-02");
    expect(answer.days.map((d) => d.day)).toEqual(["2020-02-01", "2020-02-03"]);
    expect(answer.month.amount).toBeCloseTo(0.353);
    // Agents' models and web search: a row each.
    expect(
      answer.byKind.map((k) => [k.kind, k.meteredUsageCost?.amount])
    ).toEqual([
      ["night", 0.25],
      ["agents", undefined],
      ["web_search", 0.003],
      ["voice", 0.1],
    ]);
    expect(answer.today.amount).toBe(0.05);
    // Life's window, on the month's last day: real charges by kind, speech an estimate apart and
    // still settling. The 27 days with no file are read live, 0.05 each.
    const paid = await readPaidThisMonth("2020-02-29");
    expect(paid.memoryUsd).toBeCloseTo(0.25 + 27 * 0.05);
    expect(paid.webSearchUsd).toBeCloseTo(0.003);
    expect(paid.speechUsd).toBeCloseTo(0.1);
    expect(paid.agentsUsd).toBe(0);
    expect(paid.paidTodayUsd).toBeCloseTo(0.05);
    expect(paid.paidUsd).toBeCloseTo(0.253 + 27 * 0.05);
    expect(paid.isSpeechFloor).toBe(true);
    expect(answer.topMatters).toEqual([
      {
        estimatedListPriceCost: {
          amount: 3.6,
          basis: "estimatedListPriceCost",
          currency: "USD",
        },
        hasCompleteCostData: true,
        id: "matter_000000000001",
        matter: "Test shop fit-out",
        meteredUsageCost: {
          amount: 0.01,
          basis: "meteredUsageCost",
          currency: "USD",
        },
        tokens: 501_000,
      },
    ]);
    // A day written with Voice work unsettled: the month says so (a floor).
    expect(answer.unsettled).toBe(1);
    // OpenRouter: what it charged for memory, and the agents' turns on it apart; no credit known, a past month has no end to guess.
    expect(answer.openRouter).toMatchObject({
      agents: { meteredUsageCost: { amount: 0.01 }, tokens: 1000 },
      memoryAndVoice: {
        hasCompleteCostData: true,
        meteredUsageCost: { amount: 0.25 },
      },
    });
    expect(answer.openRouter).not.toHaveProperty("creditLeft");
    expect(answer.openRouter?.memoryAndVoice).not.toHaveProperty("monthEnd");
    expectWire("read_model_spending", answer, true);
    // The current month: every day from the 1st to today, each read live while the night has not rolled it up.
    const now = await readModelSpending();
    expect(now.days.at(-1)?.day).toBe(dayNow());
    expect(now.days.length).toBe(Number(dayNow().slice(8)));
  } finally {
    for (const spy of [live, read, matters, people]) {
      spy.mockRestore();
    }
  }
});

const mixedRows = (isPaidFirst: boolean): Spend[] => {
  const common = {
    at: "2020-03-01T00:00:00Z",
    calls: 1,
    kind: "agents",
    provider: "unknown",
  } as const;
  const paid = {
    ...common,
    basis: "meteredUsageCost" as const,
    usd: 0.25,
    hasCompleteCostData: true,
  };
  const missing = {
    ...common,
    basis: "estimatedListPriceCost" as const,
    hasCompleteCostData: false,
  };
  return isPaidFirst ? [paid, missing] : [missing, paid];
};
describe("mixed billing bases", () => {
  it.each([true, false])(
    "unknown provider keeps its charge and unpriced usage, meteredUsageCost first %s",
    async (first) => {
      const spending = await import("../health/spending");
      const rows = mixedRows(first);
      expect(spending.spendingOf(rows).byProvider).toMatchObject([
        {
          basis: "meteredUsageCost",
          billedUsd: 0.25,
          hasCompleteCostData: false,
        },
      ]);
      const files = rows.map((row, i) => {
        const day = `2020-03-0${i + 1}`;
        const path = join(DIR, `${day}.json`);
        writeJson(path, { day, unsettled: 0, ...spending.spendingOf([row]) });
        return path;
      });
      const live = spyOn(spending, "readDaySpends").mockResolvedValue({
        spends: [],
        unsettled: 0,
      });
      try {
        const month = await readModelSpending("2020-03");
        expect(month).toMatchObject({
          month: { amount: 0.25 },
          byProvider: [
            {
              provider: "unknown",
              meteredUsageCost: { amount: 0.25 },
              hasCompleteCostData: false,
            },
          ],
        });
      } finally {
        live.mockRestore();
        await Promise.all(files.map((file) => rm(file, { force: true })));
      }
    }
  );
});

describe("OpenRouter's credit and month end", () => {
  // Made-up days: $1 of memory a day, a dearer day so far today, one agent turn on it whose charge T3 didn't report.
  const readAt = async (
    today: string,
    credits: number | null,
    since = "2020-06-01",
    agentCostUsd: number | null = null
  ) => {
    const spending = await import("../health/spending");
    const zones = await import("../../memory/time/zone-store");
    const llm = await import("../../models/llm");
    const integrations = await import("../integrations/integrations");
    const spies = [
      spyOn(zones, "dayNow").mockReturnValue(today),
      spyOn(llm, "readEngine").mockReturnValue("openrouter"),
      spyOn(integrations, "readEngineCheckFor").mockResolvedValue({
        credits,
        host: "openrouter",
        installed: true,
        keys: [],
        online: true,
        signedIn: true,
      }),
      spyOn(spending, "readDaySpends").mockImplementation((day) =>
        Promise.resolve({
          spends:
            day < since
              ? []
              : [
                  {
                    at: `${day}T10:00:00.000Z`,
                    basis: "meteredUsageCost",
                    calls: 1,
                    hasCompleteCostData: true,
                    kind: "night",
                    provider: "openrouter",
                    usd: day === today ? 3 : 1,
                  },
                ],
          unsettled: 0,
        })
      ),
      await mockTurns([
        {
          agent_id: "agt_000000000001",
          assignment_id: "asg_000000000001",
          cost_usd: agentCostUsd,
          delegated_usd: 9,
          ended_at:
            agentCostUsd === null
              ? "2026-11-10T10:00:00.000Z"
              : `${today}T10:00:00.000Z`,
          matter_id: null,
          model: "pi:openrouter/deepseek/deepseek-v4.1-flash-1214",
          runtime: "pi",
          tokens_cached: 0,
          tokens_in: 1_000_000,
          tokens_out: 0,
        },
      ]),
    ];
    try {
      return (await readModelSpending()).openRouter;
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  };

  it("from the 5th, the month end is the closed days' average over the month; the agents' estimate stays apart", async () => {
    const on = await readAt("2020-06-05", 12.5);
    expect(on?.creditLeft).toEqual({ amount: 12.5, currency: "USD" });
    expect(on?.memoryAndVoice.meteredUsageCost.amount).toBe(7);
    expect(on?.memoryAndVoice.monthEnd?.amount).toBe(30);
    expect(on?.agents).not.toHaveProperty("meteredUsageCost");
    expect(on?.agents.estimatedListPriceCost.amount).toBeGreaterThan(0);
    expect(on?.agents.estimatedListPriceCost.amount).toBeLessThan(9);
  });

  it("installed mid-month, the days before it neither thin the average nor are paid for, and the four closed days count from it", async () => {
    // From the 16th: 4 closed days at $1, then 15 days from the 16th to the 30th at that pace.
    const on = await readAt("2020-06-20", null, "2020-06-16");
    expect(on?.memoryAndVoice.monthEnd?.amount).toBe(15);
    const early = await readAt("2020-06-19", null, "2020-06-16");
    expect(early?.memoryAndVoice).not.toHaveProperty("monthEnd");
  });

  it("before the 5th there is no month end, and an unknown credit is absent, never $0", async () => {
    const on = await readAt("2020-06-04", null);
    expect(on?.memoryAndVoice).not.toHaveProperty("monthEnd");
    expect(on).not.toHaveProperty("creditLeft");
  });

  it("subtracts metered OpenRouter Pi agent turns from memoryAndVoice so agent spend is never double-counted", async () => {
    // Today has $3 in byProvider (e.g. $2.50 memory + $0.50 billed agent turn) plus $4 on days 1..4 = $7 total.
    const on = await readAt("2020-06-05", 12.5, "2020-06-01", 0.5);
    expect(on?.memoryAndVoice.meteredUsageCost.amount).toBe(6.5);
    expect(on?.agents.meteredUsageCost?.amount).toBe(0.5);
  });

  it("does not poll OpenRouter /credits or /key when OpenRouter is inactive despite historical spend rows, and caches /key when active", async () => {
    const { forgetCached } = await import("../../core/cached");
    const spending = await import("../health/spending");
    const zones = await import("../../memory/time/zone-store");
    const llm = await import("../../models/llm");
    const integrations = await import("../integrations/integrations");
    const runtimeAuth = await import("../../models/runtime-auth");
    forgetCached("openrouter key usage");
    const engineSpy = spyOn(llm, "readEngine").mockReturnValue("claude");
    const creditsSpy = spyOn(
      integrations,
      "readEngineCheckFor"
    ).mockResolvedValue({
      credits: 10,
      host: "openrouter",
      installed: true,
      keys: [],
      online: true,
      signedIn: true,
    });
    const keyUsageSpy = spyOn(
      runtimeAuth,
      "readOpenRouterKeyUsage"
    ).mockResolvedValue({ usageMonthly: 4.25 });
    const spies = [
      engineSpy,
      creditsSpy,
      keyUsageSpy,
      spyOn(zones, "dayNow").mockReturnValue("2020-06-02"),
      spyOn(spending, "readDaySpends").mockResolvedValue({
        spends: [
          {
            at: "2020-06-01T10:00:00.000Z",
            basis: "meteredUsageCost",
            calls: 1,
            hasCompleteCostData: true,
            kind: "night",
            provider: "openrouter",
            usd: 1,
          },
        ],
        unsettled: 0,
      }),
      await mockTurns([
        {
          agent_id: "agt_000000000001",
          assignment_id: "asg_000000000001",
          cost_usd: 0.25,
          ended_at: "2020-06-01T11:00:00.000Z",
          matter_id: null,
          model: "pi:openrouter/deepseek/deepseek-v4.1-flash-1214",
          runtime: "pi",
          tokens_cached: 0,
          tokens_in: 1000,
          tokens_out: 100,
        },
      ]),
    ];
    try {
      const inactive = await readModelSpending();
      expect(creditsSpy).not.toHaveBeenCalled();
      expect(keyUsageSpy).not.toHaveBeenCalled();
      expect(inactive.openRouter?.memoryAndVoice.meteredUsageCost.amount).toBe(
        1.75
      );
      expect(inactive.openRouter).not.toHaveProperty("creditLeft");
      expect(inactive.openRouter).not.toHaveProperty("totalMonthly");

      // Once OpenRouter is active, /credits and /key are fetched and /key is cached across reads.
      engineSpy.mockReturnValue("openrouter");
      const first = await readModelSpending();
      const second = await readModelSpending();
      expect(creditsSpy).toHaveBeenCalledTimes(2);
      expect(keyUsageSpy).toHaveBeenCalledTimes(1);
      expect(first.openRouter?.totalMonthly?.amount).toBe(4.25);
      expect(second.openRouter?.totalMonthly?.amount).toBe(4.25);
    } finally {
      forgetCached("openrouter key usage");
      for (const spy of spies) spy.mockRestore();
    }
  });
});
