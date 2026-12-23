import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isMac, WINDOWS } from "../../core/platform";
import { isCodeFieldNameOf, signInOnSite } from "./site-sign-in";

/** Only macOS has codesign: on Linux the check can't finish, and Chrome is refused all the same. */
const REFUSED = isMac
  ? "Chrome failed publisher verification"
  : "couldn't finish checking that Chrome comes from Google";

const temps: string[] = [];
const makeTemp = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-site-sign-in-"));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

// Real Chrome against a made-up HTTPS site is a proof run by hand: `bun run e2e:sign-in` (scripts/e2e/site-sign-in.ts).

describe("a site sign-in's destination and browser guard", () => {
  test("never signs in to a plain http site", async () => {
    await expect(
      signInOnSite({
        password: "synthetic-Pa55",
        url: "http://example.com/login",
      })
    ).rejects.toThrow("a sign-in goes only to an https site");
  });

  test("refuses at launch on Windows while pipe inheritance is unverified", async () => {
    await expect(
      signInOnSite({
        password: "synthetic-Pa55",
        url: "https://example.com/login",
        windows: true,
      })
    ).rejects.toThrow("Life can't sign in to websites on Windows yet");
  });

  test("rejects an unsigned substitute binary before spawning Chrome", async () => {
    if (WINDOWS) {
      return;
    }
    const dir = makeTemp();
    const marker = join(dir, "ran");
    const fake = join(dir, "Google Chrome");
    writeFileSync(fake, `#!/bin/sh\necho ran > "${marker}"\n`);
    chmodSync(fake, 0o755);

    await expect(
      signInOnSite({
        chromePath: fake,
        password: "synthetic-Pa55",
        url: "https://example.com/login",
        windows: false,
      })
    ).rejects.toThrow(REFUSED);
    expect(await Bun.file(marker).exists()).toBe(false);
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
