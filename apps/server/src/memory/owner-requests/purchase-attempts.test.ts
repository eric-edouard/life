import { beforeEach, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";

import {
  readPurchases,
  recordHandOver,
  refuseRepeatPurchase,
  requireUnsettledPurchase,
} from "./purchase-attempts";
import { OWNER_REQUESTS } from "./submitted-request-events";

beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
});

const hand = {
  assignment: "asg_test",
  browser: "web_1111111111111111",
  kind: "hand",
  seller: "shop.example",
} as const;
test("a failed hand-over releases the lock, two simultaneous hand-overs leave one durable unknown", async () => {
  await expect(recordHandOver(hand, () => false)).rejects.toThrow("closed");
  expect(readPurchases().size).toBe(0);
  const results = await Promise.allSettled(
    [hand, { ...hand, browser: "web_2222222222222222" }].map((a) =>
      recordHandOver(a, () => true)
    )
  );
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(readPurchases().get(hand.browser)).toEqual({
    attempt: hand,
    outcome: "unknown",
  });
  expect(readFileSync(OWNER_REQUESTS, "utf8")).toContain("purchase-handed");
  expect(() => requireUnsettledPurchase(hand.browser, "other")).toThrow(
    "another assignment"
  );
  expect(requireUnsettledPurchase(hand.browser, hand.assignment)).toEqual(hand);
  const automatic = {
    ...hand,
    browser: "web_3333333333333333",
    assignment: "other",
    kind: "automatic",
    amount: 1234,
    currency: "EUR",
    item: "Pencil",
    lastFour: "1234",
  } as const;
  expect(() => refuseRepeatPurchase(automatic)).toThrow(hand.browser);
  expect(() =>
    refuseRepeatPurchase({ ...automatic, seller: "second.example" })
  ).not.toThrow();
});
