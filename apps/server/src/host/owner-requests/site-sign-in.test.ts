import { describe, expect, test } from "bun:test";

import { isCodeFieldNameOf, signInOnSite } from "./site-sign-in";

// Real Chrome against a made-up HTTPS site is a proof run by hand: `bun run e2e:sign-in` (scripts/e2e/site-sign-in.ts).

describe("a site sign-in's destination", () => {
  test("never signs in to a plain http site", async () => {
    await expect(
      signInOnSite({
        password: "synthetic-Pa55",
        url: "http://example.com/login",
      })
    ).rejects.toThrow("a sign-in goes only to an https site");
  });
});

// Regression case (19 Dec 2026 audit): any field whose name held "code" read as a one-use code field, so a good sign-in
// landing on a page with a `zipcode` input came out `codeNeeded` and its browser was refused.
test("only a one-use code's own field names read as one", () => {
  const codes = [
    "code",
    "otp",
    "app_otp",
    "totpPin",
    "2fa",
    "mfaCode",
    "one-time-code",
    "verificationCode",
    "verify_code",
    "sms-code",
    "emailcode",
    "signInCode",
    "authenticationCode",
    "twoFactorCode",
    "two_factor_code",
    "passcode",
    "tfa_code",
    "code1",
    "code-0",
    "verification",
  ];
  const others = [
    "zipcode",
    "postal_code",
    "promo_code",
    "countryCode",
    "coupon",
    "footprint",
    "username",
    "barcode",
  ];
  expect(codes.filter((n) => !isCodeFieldNameOf(n))).toEqual([]);
  expect(others.filter(isCodeFieldNameOf)).toEqual([]);
});
