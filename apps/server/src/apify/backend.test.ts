import { expect, test } from "bun:test";
import { priceInForceOf } from "./backend";

test("an actor's price in force is the newest started by now, never a future one", () => {
  const infos = [
    { pricingModel: "FREE" },
    { pricingModel: "PAY_PER_EVENT", startedAt: "2026-11-01T00:00:00.000Z" },
    {
      pricingModel: "FLAT_PRICE_PER_MONTH",
      startedAt: "2027-01-01T00:00:00.000Z",
    },
  ];
  expect(
    priceInForceOf(infos, new Date("2026-12-08T00:00:00.000Z"))?.pricingModel
  ).toBe("PAY_PER_EVENT");
  expect(
    priceInForceOf(infos, new Date("2026-10-01T00:00:00.000Z"))?.pricingModel
  ).toBe("FREE");
});
