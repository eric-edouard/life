import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isMac, WINDOWS } from "../../core/platform";
import { canSignInNow } from "../../memory/asks/sign-in-ready";
import {
  cleanupProfileAndNotify,
  isCodeFieldNameOf,
  signInOnSite,
} from "./site-sign-in";

/** Only macOS has codesign: on Linux the check can't finish, and Chrome is refused all the same. */
const REFUSED = isMac
  ? "Reinstall Chrome"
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

  test("respects passed windows option in default verify instead of hostPlatform.windows", async () => {
    const dir = makeTemp();
    const fake = join(dir, "chrome.exe");
    writeFileSync(fake, "not-a-signed-binary");
    chmodSync(fake, 0o755);

    // Passing the opposite platform forces the other verifier (PowerShell on macOS/Linux, codesign on Windows),
    // which is absent here and rejects with "couldn't finish checking" rather than the host platform's verifier.
    await expect(
      signInOnSite({
        chromePath: fake,
        password: "synthetic-Pa55",
        url: "https://example.com/login",
        windows: !WINDOWS,
      })
    ).rejects.toThrow("couldn't finish checking that Chrome comes from Google");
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

  test("accepts Edge-only Windows in canSignInNow and passes name Edge to verifyChrome", async () => {
    const edgeOnly = {
      env: { ProgramFiles: "C:\\Program Files" },
      exists: (path: string) => path.endsWith("msedge.exe"),
    };
    expect(canSignInNow({ ...edgeOnly, windows: true })).toBe(true);
    expect(canSignInNow({ ...edgeOnly, windows: false })).toBe(false);

    const dir = makeTemp();
    const fakeEdge = join(dir, "msedge.exe");
    writeFileSync(fakeEdge, "not-a-signed-binary");
    chmodSync(fakeEdge, 0o755);

    const verified: Array<{ name: "Chrome" | "Edge"; path: string }> = [];
    await expect(
      signInOnSite({
        findBrowser: () => ({ name: "Edge", path: fakeEdge }),
        password: "synthetic-Pa55",
        url: "https://example.com/login",
        verify: (path, name) => {
          verified.push({ name, path });
          throw new Error("stop-after-verify");
        },
        windows: true,
      })
    ).rejects.toThrow("stop-after-verify");
    expect(verified).toEqual([{ name: "Edge", path: fakeEdge }]);
  });

  test.skipIf(WINDOWS)(
    "default verifyChrome checks Microsoft publisher when Edge is discovered on Windows",
    async () => {
      const dir = makeTemp();
      const fakeEdge = join(dir, "msedge.exe");
      writeFileSync(fakeEdge, "not-a-signed-binary");
      chmodSync(fakeEdge, 0o755);

      await expect(
        signInOnSite({
          findBrowser: () => ({ name: "Edge", path: fakeEdge }),
          password: "synthetic-Pa55",
          url: "https://example.com/login",
          windows: true,
        })
      ).rejects.toThrow(
        "couldn't finish checking that Edge comes from Microsoft"
      );
    }
  );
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

describe("sign-in profile cleanup retry on Windows locks", () => {
  const codedError = (code: string, message: string): NodeJS.ErrnoException =>
    Object.assign(new Error(message), { code });

  test("retries on EBUSY and EPERM, succeeds once unlocked, and calls onClosed once", async () => {
    const errors = [
      codedError("EBUSY", "resource busy"),
      codedError("EPERM", "operation not permitted"),
    ];
    let attempts = 0;
    let closed = 0;
    const removed = await cleanupProfileAndNotify(
      "/tmp/fake-profile",
      () => {
        closed += 1;
      },
      {
        remove: () => {
          attempts += 1;
          const next = errors.shift();
          return next ? Promise.reject(next) : Promise.resolve();
        },
        retryMs: 1,
        timeoutMs: 500,
        wait: () => Promise.resolve(),
      }
    );
    expect(removed).toBe(true);
    expect(attempts).toBe(3);
    expect(closed).toBe(1);
  });

  test("stops at timeout when EBUSY persists and still calls onClosed once", async () => {
    let attempts = 0;
    let closed = 0;
    const removed = await cleanupProfileAndNotify(
      "/tmp/fake-profile",
      () => {
        closed += 1;
      },
      {
        remove: () => {
          attempts += 1;
          return Promise.reject(codedError("EBUSY", "still locked"));
        },
        retryMs: 5,
        timeoutMs: 15,
      }
    );
    expect(removed).toBe(false);
    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(closed).toBe(1);
  });

  test("does not retry non-lock errors and still calls onClosed once", async () => {
    let attempts = 0;
    let closed = 0;
    const removed = await cleanupProfileAndNotify(
      "/tmp/fake-profile",
      () => {
        closed += 1;
      },
      {
        remove: () => {
          attempts += 1;
          return Promise.reject(codedError("EACCES", "permission denied"));
        },
        retryMs: 1,
        timeoutMs: 500,
        wait: () => Promise.resolve(),
      }
    );
    expect(removed).toBe(false);
    expect(attempts).toBe(1);
    expect(closed).toBe(1);
  });
});
