import { afterAll, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { dayNow } from "../../memory/time/zone-store";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { readSpending } from "./spending-read";

// `read_model_spending` on made-up day files of a month long past, today and the month's agents and matters mocked: the
// phone's fixture (`read_model_spending`).

const DIR = join(LIFE_STATE_DIR, "spending");
afterAll(() => {
  for (const d of ["2020-02-01", "2020-02-03"]) {
    rmSync(join(DIR, `${d}.json`), { force: true });
  }
});
const sum = { billedUsd: 0, calls: 1, equivalentUsd: 0, tokens: 0 };

test("read_model_spending: a past month's days as held, billed and equivalent apart by provider and kind, today live, unsettled Voice work counted, the top matters by tokens and id, a pi turn billed apart", async () => {
  const book = await import("../../memory/matters/matters");
  const who = await import("../../memory/people/read-people");
  const desk = await import("../../agent-service-reads/agent-service-read");
  const spending = await import("./spending");
  writeJson(join(DIR, "2020-02-01.json"), {
    byKind: [
      { ...sum, billedUsd: 0.25, kind: "night", tokens: 1000 },
      { ...sum, equivalentUsd: 1.5, kind: "agents", tokens: 500_000 },
      { ...sum, billedUsd: 0.003, kind: "web_search" },
      { ...sum, billedUsd: 0.05, kind: "apify" },
    ],
    byProvider: [
      {
        ...sum,
        basis: "billed",
        billedUsd: 0.25,
        provider: "openrouter",
        reported: true,
        tokens: 1000,
      },
      {
        ...sum,
        basis: "equivalent",
        equivalentUsd: 1.5,
        provider: "claude",
        reported: true,
        tokens: 500_000,
      },
      {
        ...sum,
        basis: "billed",
        billedUsd: 0.003,
        provider: "web_search",
        reported: true,
      },
      {
        ...sum,
        basis: "billed",
        billedUsd: 0.05,
        provider: "apify",
        reported: true,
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
        basis: "billed",
        billedUsd: 0.1,
        provider: "elevenlabs",
        reported: false,
      },
    ],
    day: "2020-02-03",
    unsettled: 1,
  });
  const live = spyOn(spending, "readDaySpends").mockResolvedValue({
    spends: [
      {
        at: "2020-02-29T10:00:00.000Z",
        basis: "billed",
        calls: 1,
        kind: "daytime",
        provider: "openrouter",
        reported: true,
        usd: 0.05,
      },
    ],
    unsettled: 0,
  });
  const read = spyOn(desk, "readAgentServiceStore").mockReturnValue({
    state: "ok",
    value: {
      matters: [["asg_000000000001", "matter_000000000001"]],
      turns: [
        {
          agent_id: "agt_000000000001",
          assignment_id: "asg_000000000001",
          // Priced on its own day: a day the price table holds (the desk read is mocked).
          ended_at: "2026-11-10T10:00:00.000Z",
          model: "claude:opus",
          runtime: "claude",
          search_usd: null,
          tokens_cached: 0,
          tokens_in: 400_000,
          tokens_out: 100_000,
        },
        {
          agent_id: "agt_000000000001",
          assignment_id: "asg_000000000001",
          // A turn on pi: billed by OpenRouter, apart from the plans' equivalent.
          cost_usd: 0.01,
          ended_at: "2026-11-10T11:00:00.000Z",
          model: "pi:flash",
          runtime: "pi",
          // Its searches: billed apart from its models, in the agent's billed.
          search_usd: 0.002,
          tokens_cached: 0,
          tokens_in: 900,
          tokens_out: 100,
        },
      ],
    },
  } as never);
  const matters = spyOn(book, "readMatterBook").mockResolvedValue([
    {
      id: "matter_000000000001",
      name: "Test shop fit-out",
      steps: [{ ref: "obs_000000000001" }],
    },
  ] as never);
  const people = spyOn(who, "readPeople").mockResolvedValue({} as never);
  try {
    const answer = await readSpending("2020-02");
    expect(answer.days.map((d) => d.day)).toEqual(["2020-02-01", "2020-02-03"]);
    expect(answer.month.amount).toBeCloseTo(0.403);
    // Agents' models, web search and Apify: a row each.
    expect(answer.byKind.map((k) => [k.kind, k.billed?.amount])).toEqual([
      ["night", 0.25],
      ["agents", undefined],
      ["web_search", 0.003],
      ["apify", 0.05],
      ["voice", 0.1],
    ]);
    expect(answer.today.amount).toBe(0.05);
    expect(answer.topMatters).toEqual([
      {
        billed: { amount: 0.012, basis: "billed", currency: "USD" },
        equivalent: { amount: 3.6, basis: "equivalent", currency: "USD" },
        id: "matter_000000000001",
        matter: "Test shop fit-out",
        reported: true,
        tokens: 501_000,
      },
    ]);
    // A day written with Voice work unsettled: the month says so (a floor).
    expect(answer.unsettled).toBe(1);
    expectWire("read_model_spending", answer, true);
    // The current month: every day from the 1st to today, each read live while the night has not rolled it up.
    const now = await readSpending();
    expect(now.days.at(-1)?.day).toBe(dayNow());
    expect(now.days.length).toBe(Number(dayNow().slice(8)));
  } finally {
    for (const spy of [live, read, matters, people]) {
      spy.mockRestore();
    }
  }
});
