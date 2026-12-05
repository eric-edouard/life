import { expect, spyOn, test } from "bun:test";
import { PAYMENTS_FIXTURE } from "../payments/backend-fixture";
import type { Payment } from "../payments/contract";
import {
  type AnswerBlock,
  BLOCKS,
  parseBlock,
  valueProblemOf,
} from "../records/answer-blocks";
import { paymentsOf } from "./payments-read";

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
  const backend = await import("../payments/backend");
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
    await paymentsOf({ from: "2026-11-01", to: "2026-11-30" })
  );
  expect(text).toContain("(its ref: payments-days:2026-11-01/2026-11-30)");
  const table = parseBlock({
    json: JSON.stringify(BLOCKS.table.example),
    kind: "table",
  }) as AnswerBlock;
  expect(valueProblemOf(table, text)).toBeUndefined();
  expect(
    String(await paymentsOf({ from: "2026-11-01", to: "2026-11-30", who: "x" }))
  ).not.toContain("its ref");
  spy.mockRestore();
});
