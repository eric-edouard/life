import { expect, test } from "bun:test";

import { matchesPrice, safeReceipt } from "./checkout";
import { acceptsFrame, sellerOf } from "./shopping-pages";

test("the total has one currency, one amount and two minor digits", () => {
  const price = { amount: 1230, currency: "EUR" };
  for (const text of ["EUR 12.30", "12,30 €", "€12.30"])
    expect(matchesPrice(text, price)).toBe(true);
  for (const text of [
    "12.30",
    "USD 12.30",
    "EUR 12.31",
    "EUR 12.30 EUR",
    "EUR 12.30 13.00",
    "EUR 12.300",
    "EUR 1,230",
    "EUR 12.3",
    "$12.30",
    "€-12.30",
  ])
    expect(matchesPrice(text, price)).toBe(false);
  for (const currency of ["JPY", "KWD", "XXX", "ZZZ"])
    expect(matchesPrice(`${currency} 12.30`, { ...price, currency })).toBe(
      false
    );
});
test("https shops only, exact payment origins and no kept sign-in in the URL", () => {
  for (const bad of [
    "file:///tmp/checkout",
    "http://localhost",
    "http://shop.example",
    "https://user@shop.example",
    "https://js.stripe.com",
  ])
    expect(() => sellerOf(bad)).toThrow();
  expect(sellerOf("https://SHOP.example./cart")).toBe("shop.example");
  for (const origin of [
    "https://shop.example",
    "https://js.stripe.com",
    "https://hooks.stripe.com",
  ])
    expect(acceptsFrame("https://shop.example", origin)).toBe(true);
  for (const origin of [
    "http://js.stripe.com",
    "https://js.stripe.com.example",
    "https://bank.example",
    "http://127.0.0.1:1234",
  ])
    expect(acceptsFrame("https://shop.example", origin)).toBe(false);
});
test("receipt fields never repeat card values or free page text", () => {
  const parts = [
    { part: "number", value: "4242424242424242" },
    { part: "expiry", value: "09/39" },
    { part: "holder", value: "Synthetic" },
    { part: "code", value: "731" },
  ] as const;
  for (const order of ["4242-4242-4242-4242", "AB0939", "XYZ731", "Synthetic"])
    expect(safeReceipt({ order, outcome: "paid" }, [...parts])).toEqual({
      outcome: "paid",
    });
  for (const bad of [
    { order: "too long ".repeat(20), outcome: "paid" },
    { outcome: "refused" },
    { outcome: "paid", text: "Synthetic" },
  ])
    expect(safeReceipt(bad, [...parts])).toEqual({ outcome: "unknown" });
});
