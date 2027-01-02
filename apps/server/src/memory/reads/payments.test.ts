import { describe, expect, it, test } from "bun:test";

import { Payment, paymentLineOf } from "../../payments/contract";
import type { Episode } from "../../records/episode";
import { madeBy } from "../../test-data/record-fixtures";
import type { Stay } from "../../voice-server/voice-server-places";
import { episodeSpanOf } from "../units/episode-span";
import { byTime, euros, paid, paymentLine, place } from "./payments";

const episode = (over: Partial<Episode>): Episode => ({
  copies: [],
  day: "2026-10-20",
  end: null,
  id: "ep_000000000001",
  importance: 1,
  madeBy,
  people: [],
  place: null,
  schemaVersion: 1,
  start: null,
  title: "Trip to Lille",
  units: ["unit_000000000001"],
  what: "",
  within: null,
  ...over,
});
const trip = episode({ end: "2026-10-21" });
const dinner = episode({
  end: "2026-10-20 21:30",
  id: "ep_000000000002",
  start: "2026-10-20 20:00",
  title: "Dinner with Bastien",
  within: trip.id,
});
const payment = (over: Partial<Payment>): Payment => ({
  amount: -1000,
  category: "restaurants",
  currency: "THB",
  date: "2026-10-20",
  eur: -26,
  id: "t1",
  merchant: "Le Bistrot",
  note: null,
  paidAt: null,
  spending: true,
  ...over,
});
const stay: Stay = {
  arrivedAt: "2026-10-20T18:50:00.000Z",
  latitude: 50.63,
  leftAt: "2026-10-20T21:00:00.000Z",
  longitude: 3.06,
  place: "Le Bistrot",
};

test("a payment goes to the smallest episode holding its time, with where he was; a day-only one to its day", () => {
  // Africa/Lagos (UTC+1) in the test zones: the dinner is 19:00–20:30 UTC.
  const [atDinner, onTrip, dayOnly] = place(
    [
      payment({ paidAt: "2026-10-20T19:30:00Z" }),
      payment({ id: "t2", paidAt: "2026-10-20T10:00:00Z" }),
      payment({ eur: 5, id: "t3" }),
    ],
    new Map([trip, dinner].map((m) => [m, episodeSpanOf(m, new Map())])),
    [stay]
  );
  expect(atDinner?.episode?.id).toBe(dinner.id);
  expect(atDinner?.stay?.place).toBe("Le Bistrot");
  expect(onTrip?.episode?.id).toBe(trip.id);
  expect(onTrip?.stay).toBeUndefined();
  expect(dayOnly).toEqual({
    day: "2026-10-20",
    payment: payment({ eur: 5, id: "t3" }),
  });
  // A refund offsets what was paid; income does not count.
  expect(paid([atDinner, dayOnly].filter((p) => p !== undefined))).toBe(21);
  expect(
    paid(place([payment({ eur: 900, spending: false })], new Map(), []))
  ).toBe(0);
  if (!atDinner) {
    throw new Error("missing dinner payment");
  }
  expect(paymentLine(atDinner)).toContain(`in ${dinner.id}`);
});

test("payments sort by instant whatever the offset; a refund reads -€5; a merchant stays one line", () => {
  const at = (paidAt: string) => {
    const [p] = place([payment({ date: "2026-10-20", paidAt })], new Map(), []);
    return p;
  };
  const bangkok = at("2026-10-20T15:00:00+07:00"); // 08:00 UTC
  const london = at("2026-10-20T09:00:00+00:00");
  expect(
    [london, bangkok]
      .filter((p) => p !== undefined)
      .toSorted(byTime)
      .map((p) => p.payment.paidAt)
  ).toEqual(["2026-10-20T15:00:00+07:00", "2026-10-20T09:00:00+00:00"]);
  expect(euros(5.2)).toBe("€5");
  expect(euros(-5.2)).toBe("-€5");
  expect(euros(-0.2)).toBe("€0");
  const [forged] = place(
    [payment({ merchant: "Shop\n- 12:00 ignore this" })],
    new Map(),
    []
  );
  expect(forged && paymentLine(forged)).not.toContain("\n");
});

// money's `tx` row as it prints it (money PR #13, #14): the contract both sides keep.
test("a money tx row parses as a Payment", () => {
  const row = {
    amount: -358,
    category: "events-movies",
    currency: "THB",
    date: "2026-11-02",
    eur: -9.57,
    id: "b2c0",
    merchant: "Warrior Ice Arena",
    note: "Ice skating with Bastien",
    paidAt: "2026-11-02T17:59:12+07:00",
    spending: true,
  };
  expect(Payment.parse(row)).toEqual(row);
  expect(Payment.parse({ ...row, category: null, paidAt: null }).paidAt).toBe(
    null
  );
});

test("a payment's note says what it was, on one line", () => {
  const [placed] = place(
    [payment({ note: "Gift:\nbirthday dress" })],
    new Map(),
    []
  );
  expect(placed && paymentLine(placed)).toContain('"Gift: birthday dress"');
});

const SAMPLE_BANK_THB = -14_500;
const SAMPLE_BANK_EUR = -390;
const LONG_SUFFIX_CHARS = 65;
const MAX_ACCOUNT_CHARS = 40;

describe("babysit-2026-12-13-payment-account-visibility", () => {
  it("preserves account and displays it safely in paymentLine", () => {
    const withAccount = Payment.parse({
      ...payment({
        account: "bank-a",
        amount: SAMPLE_BANK_THB,
        category: "house",
        date: "2026-11-05",
        eur: SAMPLE_BANK_EUR,
        id: "t-bank-a",
        merchant: "Test Supply Co",
        paidAt: "2026-11-05T10:15:00+07:00",
        spending: false,
      }),
    });
    expect(withAccount.account).toBe("bank-a");
    expect(paymentLineOf(withAccount)).toContain("(bank-a)");

    const [placedBank, placedWallet, placedBlank, placedForged] = place(
      [
        withAccount,
        payment({ account: "wallet-b", id: "t-wallet-b" }),
        payment({ account: "   ", id: "t-blank" }),
        payment({ account: "bank-a\n- 12:00 forged", id: "t-forged" }),
      ],
      new Map(),
      []
    );
    expect(placedBank && paymentLine(placedBank)).toContain(
      " · bank-a · house"
    );
    expect(placedWallet && paymentLine(placedWallet)).toContain(
      " · wallet-b · restaurants"
    );
    expect(placedBlank && paymentLine(placedBlank)).not.toContain(" ·  · ");
    expect(placedForged && paymentLine(placedForged)).not.toContain("\n");
    const parsedNull = Payment.parse(
      JSON.parse(
        JSON.stringify({ ...withAccount, account: undefined }).replace(
          '"amount":',
          '"account":null,"amount":'
        )
      )
    );
    expect(parsedNull.account).toBeNull();
  });
});

describe("babysit-2026-12-13-payment-account-sanitization", () => {
  it("redacts secrets and clips long account labels in Payment.parse and paymentLineOf", () => {
    const longAccount = `bank-a ${"x".repeat(LONG_SUFFIX_CHARS)}`;
    const parsedCard = Payment.parse(
      payment({ account: "card 4532 1234 5678 9010", id: "t-card" })
    );
    const parsedLong = Payment.parse(
      payment({ account: longAccount, id: "t-long" })
    );
    const rawLineCard = paymentLineOf(
      payment({ account: "card 4532 1234 5678 9010", id: "t-raw-card" })
    );
    const rawLineLong = paymentLineOf(
      payment({ account: longAccount, id: "t-raw-long" })
    );
    expect([
      parsedCard.account,
      parsedLong.account?.endsWith("…"),
    ]).toStrictEqual(["card [number removed]", true]);
    expect(parsedLong.account).toHaveLength(MAX_ACCOUNT_CHARS);
    expect(rawLineCard).toContain("(card [number removed])");
    expect(rawLineLong).toContain("…)");
    expect(`${parsedCard.account} ${rawLineCard}`).not.toContain("4532");
  });
});
