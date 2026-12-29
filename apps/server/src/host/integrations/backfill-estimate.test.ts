import { expect, test } from "bun:test";

import { expectWire } from "../../test-data/connector/wire-fixture";
import { estimateHistoryForDate } from "./backfill-estimate";

test("estimateHistoryForDate awaits holdings directly, prices billed engines, omits usd on subscriptions, and reports failing sources", async () => {
  const sources = [
    {
      holding: () =>
        Promise.resolve({
          count: 10_000,
          earliest: "2025-01-01T00:00:00Z",
          noun: "messages" as const,
        }),
      name: "whatsapp",
    },
    {
      holding: () => Promise.reject(new Error("store busy")),
      label: "Apple Mail",
      name: "apple_mail",
    },
  ];

  const billed = await estimateHistoryForDate("2026-01-01", {
    engine: "openrouter",
    sources,
    today: "2026-12-29",
  });
  expect(billed.isBilled).toBe(true);
  expect(billed.usd).toBeGreaterThan(0);
  expect(billed.tokens).toBeGreaterThan(0);
  expect(billed.hours).toBeGreaterThan(0);
  expect(billed.earliest).toBe("2025-01-01");
  expect(billed.countingSources).toEqual(["Apple Mail"]);
  expect(billed.readySources).toBe(2);
  expectWire("estimate_history", billed);

  const sub = await estimateHistoryForDate("2026-01-01", {
    engine: "claude",
    sources,
    today: "2026-12-29",
  });
  expect(sub.isBilled).toBe(false);
  expect(sub.usd).toBeUndefined();
  expect(sub.tokens).toBe(billed.tokens);
});
