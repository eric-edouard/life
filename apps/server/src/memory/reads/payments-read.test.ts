import { describe, expect, it, mock, spyOn, test } from "bun:test";

import type { Payment } from "../../payments/contract";
import { PAYMENTS_FIXTURE } from "../../test-data/payments-fixture";
import type { AnswerBlock } from "../../wire/answer-blocks";
import { BLOCKS, parseBlock, valueProblemOf } from "../../wire/answer-blocks";
import { defaultObserverReaders } from "../matters/matter-observer-readers";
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

const BANK_EUR = 390;
const BANK_THB = -14_500;
const WALLET_EUR = 10;
const WALLET_THB = -360;
const OBSERVER_SUFFIX_CHARS = 65;
const MAX_OBSERVER_ACCOUNT_CHARS = 40;

describe("babysit-2026-12-13-payment-account-visibility", () => {
  it("readPaymentDays distinguishes same-currency payments across accounts", async () => {
    const backend = await import("../../payments/backend");
    const spy = spyOn(backend, "payments").mockReturnValue({
      ...PAYMENTS_FIXTURE,
      between: () =>
        Promise.resolve([
          {
            ...paid("t-bank", "everyday", BANK_EUR),
            account: "bank-a",
            amount: BANK_THB,
            currency: "THB",
            merchant: "Test Contractor",
          },
          {
            ...paid("t-wallet", "everyday", WALLET_EUR),
            account: "wallet-b",
            amount: WALLET_THB,
            currency: "THB",
            merchant: "Test Corner Store",
          },
        ]),
    });
    try {
      const text = await readPaymentDays({
        from: "2026-11-03",
        to: "2026-11-03",
      });
      expect(text).toContain("Test Contractor · bank-a · everyday");
      expect(text).toContain("Test Corner Store · wallet-b · everyday");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("babysit-2026-12-13-payment-account-observer-sanitization", () => {
  it("sanitizes payment account in matter observer payload and fresh lines", async () => {
    const backend = await import("../../payments/backend");
    const longSuffix = "x".repeat(OBSERVER_SUFFIX_CHARS);
    const spy = spyOn(backend, "payments").mockReturnValue({
      ...PAYMENTS_FIXTURE,
      between: () =>
        Promise.resolve([
          {
            ...paid("t-obs-card", "everyday", BANK_EUR),
            account: "card 4532 1234 5678 9010",
            merchant: "Test Observer Shop",
          },
          {
            ...paid("t-obs-long", "everyday", WALLET_EUR),
            account: `bank-a ${longSuffix}`,
            merchant: "Test Long Account Shop",
          },
        ]),
    });
    try {
      const res = await defaultObserverReaders(
        new Date("2026-11-03T12:00:00.000Z")
      ).payments({ from: "2026-11-03", kind: "payments", to: "2026-11-03" });
      const serialized = JSON.stringify(res.payload);
      const freshJson = JSON.stringify(res.fresh);
      const clipped = `bank-a ${"x".repeat(MAX_OBSERVER_ACCOUNT_CHARS - "bank-a ".length - 1)}…`;
      expect({
        clippedInFresh: freshJson.includes(`(${clipped})`),
        clippedInPayload: serialized.includes(clipped),
        leakedCard: serialized.includes("4532") || freshJson.includes("4532"),
        leakedLong:
          serialized.includes(longSuffix) || freshJson.includes(longSuffix),
        redactedInFresh: freshJson.includes("(card [number removed])"),
        redactedInPayload: serialized.includes("card [number removed]"),
        status: res.status,
      }).toStrictEqual({
        clippedInFresh: true,
        clippedInPayload: true,
        leakedCard: false,
        leakedLong: false,
        redactedInFresh: true,
        redactedInPayload: true,
        status: "ok",
      });
    } finally {
      spy.mockRestore();
    }
  });
});
