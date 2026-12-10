import { expect, mock, spyOn, test } from "bun:test";
import type { Payment } from "../../payments/contract";
import { PAYMENTS_FIXTURE } from "../../test-data/payments-fixture";
import type { AnswerBlock } from "../../wire/answer-blocks";
import { BLOCKS, parseBlock, valueProblemOf } from "../../wire/answer-blocks";
import { stayChunksOf } from "../people/places";
import { readPaymentDays } from "./payments-read";

// `read_payments` on a made-up money app: its ref and its per-category lines hold the catalog's example table.

const paid = (id: string, category: string, eur: number): Payment => ({
  amount: -eur,
  category,
  currency: "EUR",
  date: "2026-11-03",
  eur: -eur,
  id,
  merchant: "Test Shop",
  note: null,
  paidAt: null,
  spending: true,
});

test("unnarrowed, it names its ref, and its per-category lines hold a spending table's values", async () => {
  const backend = await import("../../payments/backend");
  const spy = spyOn(backend, "payments").mockReturnValue({
    ...PAYMENTS_FIXTURE,
    between: () =>
      Promise.resolve([
        paid("t1", "restaurants", 100),
        paid("t2", "restaurants", 83),
        paid("t3", "groceries", 56),
      ]),
  });
  const text = String(
    await readPaymentDays({ from: "2026-11-01", to: "2026-11-30" })
  );
  expect(text).toContain("(its ref: payments-days:2026-11-01/2026-11-30)");
  const table = parseBlock({
    json: JSON.stringify(BLOCKS.table.example),
    kind: "table",
  }) as AnswerBlock;
  expect(valueProblemOf(table, text)).toBeUndefined();
  expect(
    String(
      await readPaymentDays({ from: "2026-11-01", to: "2026-11-30", who: "x" })
    )
  ).not.toContain("its ref");
  spy.mockRestore();
});

test("unknown who returns without reading payments or stays", async () => {
  const backend = await import("../../payments/backend");
  const between = mock(() => Promise.resolve([]));
  const spy = spyOn(backend, "payments").mockReturnValue({
    ...PAYMENTS_FIXTURE,
    between,
  });
  try {
    const text = String(
      await readPaymentDays({
        from: "2025-01-01",
        to: "2026-12-06",
        who: "NobodyKnownAnywhere",
      })
    );
    expect(text).not.toContain("Payments ");
    expect(between).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test("stayChunksOf batches sorted days into at most 7-day spans", () => {
  expect(stayChunksOf([])).toEqual([]);
  expect(
    stayChunksOf(["2026-01-01", "2026-01-05", "2026-01-07", "2026-01-08"])
  ).toEqual([
    ["2026-01-01", "2026-01-07"],
    ["2026-01-08", "2026-01-08"],
  ]);
});
