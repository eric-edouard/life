import { expect, test } from "bun:test";

import { HOUR_PRICES, listUsdOf, OPENROUTER_DEEPSEEK, priceOn } from "./prices";

test("a price holds from its day until a later row; a day before every row has none", () => {
  const rows = [
    { from: "2026-01-01", item: "x", read: "", source: "", usdPerHour: 1 },
    { from: "2026-06-01", item: "x", read: "", source: "", usdPerHour: 2 },
  ];
  expect(priceOn(rows, "x", "2025-12-31")).toBeUndefined();
  expect(priceOn(rows, "x", "2026-05-31")?.usdPerHour).toBe(1);
  expect(priceOn(rows, "x", "2026-06-01")?.usdPerHour).toBe(2);
  expect(priceOn(rows, "y", "2026-06-01")).toBeUndefined();
});

test("tokens at list price: the cached part of the input at its own rate; an unknown model has none", () => {
  // codex:default, $2 in, $0.10 cached, $10 out per million.
  expect(
    listUsdOf("codex:default", "2026-11-21", {
      cached: 1e6,
      input: 2e6,
      output: 1e6,
    })
  ).toBeCloseTo(2 + 0.1 + 10);
});

test("an unpriced model is never free: priced at its runtime's dearest row that day, an instance with no rows at the dearest of all, none before every row", () => {
  const tokens = { cached: 0, input: 1e6, output: 1e6 };
  // claude:opus is the dearest Claude row, $4 in and $20 out per million.
  expect(listUsdOf("claude:made-up", "2026-11-21", tokens)).toBeCloseTo(24);
  expect(listUsdOf("codex:made-up", "2026-11-21", tokens)).toBeCloseTo(12);
  // A T3 instance id names no runtime's rows: an unpriced model on it costs the dearest row in force (claude:opus here).
  expect(listUsdOf("claudeAgent:made-up", "2026-11-21", tokens)).toBeCloseTo(
    24
  );
  expect(listUsdOf("claude:made-up", "2026-01-01", tokens)).toBeUndefined();
});

test("Scribe's rate by its evidenced days: $0.22 from 7 Oct, $0.20 from 11 Nov 2026, none before", () => {
  const rate = (day: string) => priceOn(HOUR_PRICES, "scribe", day)?.usdPerHour;
  expect(rate("2026-10-06")).toBeUndefined();
  expect(rate("2026-11-10")).toBe(0.22);
  expect(rate("2026-11-11")).toBe(0.2);
});

test("GPT-6.3 Astra, Ask Life's model on the embedded T3: $8 in, $0.40 cached, $40 out per million from the day it was read, the dearest Codex row since", () => {
  const tokens = { cached: 1e6, input: 2e6, output: 1e6 };
  expect(listUsdOf("codex:gpt-6.3-astra", "2026-12-18", tokens)).toBeCloseTo(
    8 + 0.4 + 40
  );
  const plain = { cached: 0, input: 1e6, output: 1e6 };
  expect(listUsdOf("codex:made-up", "2026-12-18", plain)).toBeCloseTo(48);
  // Before its row, an Astra turn is priced as any unpriced Codex model then: Sol's rate.
  expect(listUsdOf("codex:gpt-6.3-astra", "2026-12-17", plain)).toBeCloseTo(12);
});

test("Claude on the embedded T3 prices its alias and its whole slug alike: opus $4/$20, haiku $0.10/$0.50 per million", () => {
  const plain = { cached: 0, input: 1e6, output: 1e6 };
  for (const [alias, slug, usd] of [
    ["opus", "claude-opus-5-5", 24],
    ["sonnet", "claude-sonnet-5-5", 12],
    ["haiku", "claude-haiku-5-5", 0.6],
  ] as const) {
    expect(listUsdOf(`claude:${slug}`, "2026-12-18", plain)).toBeCloseTo(usd);
    expect(listUsdOf(`claude:${alias}`, "2026-12-18", plain)).toBeCloseTo(usd);
  }
  // Life's default Claude model, and Opus of the same day, each at its own price.
  expect(
    listUsdOf("claudeAgent:claude-sonnet-5-6", "2026-12-23", plain)
  ).toBeCloseTo(12);
  expect(
    listUsdOf("claudeAgent:claude-opus-5-6", "2026-12-23", plain)
  ).toBeCloseTo(24);
});

test("a Pi model on OpenRouter (`pi:<provider>/<id>`, T3's catalog slug) is priced at its OpenRouter row; Pi's default at the dearest", () => {
  const tokens = { cached: 0, input: 1e6, output: 1e6 };
  const day = "2026-12-18";
  const row = listUsdOf(OPENROUTER_DEEPSEEK, day, tokens);
  expect(row).toBeLessThan(1);
  expect(
    listUsdOf("pi:openrouter/deepseek/deepseek-v4.1-flash-1214", day, tokens)
  ).toBe(row);
  expect(listUsdOf("pi:default", day, tokens)).toBeGreaterThan(20);
  // Another provider of Pi's reads the model's own row, under any prefix.
  expect(listUsdOf("pi:anthropic/claude-haiku-5-5", day, tokens)).toBe(
    listUsdOf("claude:claude-haiku-5-5", day, tokens)
  );
  // Claude's T3 instance runs Claude's default: priced as it, never at the dearest.
  expect(listUsdOf("claudeAgent:default", day, tokens)).toBe(
    listUsdOf("claude:default", day, tokens)
  );
});
