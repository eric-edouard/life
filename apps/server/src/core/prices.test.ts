import { expect, test } from "bun:test";
import { HOUR_PRICES, listUsdOf, priceOn } from "./prices";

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

test("an unpriced model is never free: priced at its runtime's dearest row that day, none for an unknown runtime or before every row", () => {
  const tokens = { cached: 0, input: 1e6, output: 1e6 };
  // claude:opus is the dearest Claude row, $4 in and $20 out per million.
  expect(listUsdOf("claude:made-up", "2026-11-21", tokens)).toBeCloseTo(24);
  expect(listUsdOf("codex:made-up", "2026-11-21", tokens)).toBeCloseTo(12);
  expect(listUsdOf("made-up:model", "2026-11-21", tokens)).toBeUndefined();
  expect(listUsdOf("claude:made-up", "2026-01-01", tokens)).toBeUndefined();
});

test("Scribe's rate by its evidenced days: $0.22 from 7 Oct, $0.20 from 11 Nov 2026, none before", () => {
  const rate = (day: string) => priceOn(HOUR_PRICES, "scribe", day)?.usdPerHour;
  expect(rate("2026-10-06")).toBeUndefined();
  expect(rate("2026-11-10")).toBe(0.22);
  expect(rate("2026-11-11")).toBe(0.2);
});
