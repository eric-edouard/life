import { expect, test } from "bun:test";

import { promptPayBahtOf } from "./promptpay";

/** A made-up EMV code asking `amount` (tag 54) in `currency` (tag 53), its merchant account PromptPay's unless `aid` says another; its CRC left out. */
const promptPay = (
  amount: string,
  currency = "764",
  aid = "A000000677010111"
) =>
  "000201010212" +
  "2937" +
  `0016${aid}` +
  "0113" +
  "0066812345678" +
  `5303${currency}` +
  `54${String(amount.length).padStart(2, "0")}${amount}` +
  "5802TH";

test("a PromptPay code's amount in baht", () => {
  expect(promptPayBahtOf(promptPay("4500.00"))).toBe(4500);
  expect(promptPayBahtOf(promptPay("4800.50"))).toBe(4800.5);
  // A bill payment's code (tag 30) is PromptPay's too.
  const bill = promptPay("4500.00").replace(
    "29370016A000000677010111",
    "30370016A000000677010112"
  );
  expect(promptPayBahtOf(bill)).toBe(4500);
});

test("a malformed code, another currency or another scheme asks nothing", () => {
  // A negative length, a partial field, a length past the end, a non-finite or empty amount, a currency of another.
  for (const payload of [
    "00-1x",
    "00020129",
    "0002010120ab",
    promptPay("nan"),
    promptPay("inf"),
    promptPay(""),
    promptPay("1e3"),
    promptPay("-4500"),
    promptPay("0.001"),
    promptPay("4500.005"),
    promptPay("0"),
    promptPay("4500.00", "702"),
    promptPay("4500.00", "764", "A000000677010199"),
    promptPay("4800.00", "764", "A000000999010111"),
    "",
  ]) {
    expect(promptPayBahtOf(payload)).toBeUndefined();
  }
});
