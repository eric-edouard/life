import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isMac, WINDOWS } from "../../core/platform";
import {
  cleanupProfileAndNotify,
  isAllowedOf,
  isOwnSubmitOf,
} from "./site-browser";
import {
  confirmedSession,
  isAccountTokenInText,
  isCodeFieldNameOf,
  signInOnSite,
} from "./site-sign-in";

/** Only macOS has codesign: on Linux the check can't finish, and the browser is refused all the same. */
const REFUSED = isMac
  ? "isn’t signed by its expected publisher"
  : "couldn’t finish verifying its browser signature";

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

  test.skipIf(WINDOWS)(
    "refuses a browser that isn't Life's before starting it",
    async () => {
      const dir = makeTemp();
      const marker = join(dir, "ran");
      const fake = join(dir, "Google Chrome for Testing");
      writeFileSync(fake, `#!/bin/sh\necho ran > "${marker}"\n`);
      chmodSync(fake, 0o755);

      await expect(
        signInOnSite({
          browserPath: fake,
          password: "synthetic-Pa55",
          url: "https://example.com/login",
        })
      ).rejects.toThrow(REFUSED);
      expect(await Bun.file(marker).exists()).toBe(false);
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

describe("what a sign-in's browser may ask of a CAPTCHA company", () => {
  const ORIGIN = "https://shop.example.com";
  const ANCHOR = "https://www.google.com/recaptcha/api2/anchor?k=1";
  const requestOf = (
    url: string,
    over: { frameId?: string; method?: string; resourceType?: string } = {}
  ) => ({
    frameId: "inner",
    request: { method: over.method ?? "GET", url },
    requestId: "r1",
    resourceType: "Document",
    ...over,
  });
  const guard = { allowsCaptcha: true, topFrames: new Set(["top", "popup"]) };
  const isAllowed = (...request: Parameters<typeof requestOf>): boolean =>
    isAllowedOf(requestOf(...request), ORIGIN, guard);

  test.each([
    ANCHOR,
    "https://www.recaptcha.net/recaptcha/enterprise/bframe",
    "https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html",
    "https://hcaptcha.com/checksiteconfig",
    "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x",
  ])("%s loads in a frame and answers its own requests", (url) => {
    expect(isAllowed(url)).toBe(true);
    for (const method of ["POST", "OPTIONS"]) {
      expect(isAllowed(url, { method, resourceType: "XHR" })).toBe(true);
    }
    // Never on a sign-in he kept, nor on any other use of this browser.
    const off = { ...guard, allowsCaptcha: false };
    expect(isAllowedOf(requestOf(url), ORIGIN, off)).toBe(false);
  });

  test.each([
    ["the page itself", ANCHOR, { frameId: "top" }],
    ["a popup", ANCHOR, { frameId: "popup" }],
    ["a frame Chrome doesn't name", ANCHOR, { frameId: undefined }],
    ["a form posted into its frame", ANCHOR, { method: "POST" }],
    ["plain http", ANCHOR.replace("https", "http"), {}],
    ["another port", "https://www.google.com:8443/recaptcha/api2/anchor", {}],
    ["Google elsewhere", "https://www.google.com/search?q=recaptcha/", {}],
    ["out of its path", "https://www.google.com/recaptcha/../search", {}],
    ["a look-alike host", "https://nothcaptcha.com/x", {}],
    ["its name inside another", "https://hcaptcha.com.example.net/x", {}],
    ["a company Life doesn't know", "https://captcha.example.net/x", {}],
  ])("refuses %s", (_what, url, over) => {
    expect(isAllowed(url, over)).toBe(false);
  });

  test("only the site's own request that may carry a sign-in counts as its submit", () => {
    const own = (url: string, resourceType = "XHR", method = "POST") =>
      isOwnSubmitOf(requestOf(url, { method, resourceType }), ORIGIN);
    expect(own(`${ORIGIN}/login`)).toBe(true);
    expect(own(`${ORIGIN}/login`, "Document")).toBe(true);
    expect([
      own(ANCHOR),
      own(`${ORIGIN}/seen`, "Ping"),
      own(`${ORIGIN}/cdn-cgi/rum`),
      own(`${ORIGIN}/login`, "XHR", "GET"),
    ]).toEqual([false, false, false, false]);
  });
});

test("a submitted form needs positive session and account evidence", () => {
  const account = "a@example.test";
  const page = { ready: true, links: [], text: `Locked out ${account}` };
  expect(confirmedSession(page, account).outcome).toBe("unknown");
  const active = {
    ...page,
    text: `Profile ${account}`,
    links: [{ text: "Exit", href: "https://site.test/logout" }],
  };
  expect(confirmedSession(active, account).outcome).toBe("signedIn");
  expect(
    confirmedSession(
      { ...active, text: `Signed in as (${account}), ok` },
      account
    ).outcome
  ).toBe("signedIn");
  expect(
    confirmedSession(
      {
        ...page,
        text: `Signed in as ${account}.`,
        elements: [
          {
            label: "Sign out",
            ref: "e1",
            role: "menuitem",
            tag: "div",
          },
        ],
      },
      account
    ).outcome
  ).toBe("signedIn");
  expect(
    confirmedSession(
      {
        ...page,
        text: `Signed in as ${account}`,
        elements: [
          {
            disabled: true,
            label: "Sign out",
            ref: "e1",
            role: "menuitem",
            tag: "button",
          },
        ],
      },
      account
    ).outcome
  ).toBe("unknown");
  expect(confirmedSession(active, "other@example.test").outcome).toBe(
    "unknown"
  );
  expect(
    confirmedSession({ ...active, text: "ba@example.test" }, account).outcome
  ).toBe("unknown");
  expect(
    confirmedSession({ ...active, text: `${account}.evil` }, account).outcome
  ).toBe("unknown");
  expect(isAccountTokenInText("+a@example.test", account)).toBe(false);
  expect(isAccountTokenInText("Welcome, a@example.test!", account)).toBe(true);
  expect(isAccountTokenInText("Welcome, ba@example.test!", account)).toBe(
    false
  );
  expect(confirmedSession({ ...active, ready: false }, account).outcome).toBe(
    "unknown"
  );
});

describe("one-attempt owner-approved redirect guard", () => {
  const ORIGIN = "https://login.example.com";
  const APPROVED = "https://app.example.com";
  const guard = {
    allowsCaptcha: false,
    approvedGetOrigin: APPROVED,
    mainFrame: "top",
    topFrames: new Set(["top", "popup"]),
  };
  const req = (
    url: string,
    over: { frameId?: string; method?: string; resourceType?: string } = {}
  ) => ({
    frameId: "top",
    request: { method: over.method ?? "GET", url },
    requestId: "r1",
    resourceType: "Document",
    ...over,
  });

  test("allows only a top-level HTTPS GET Document to the exact approved origin", () => {
    expect(isAllowedOf(req(`${APPROVED}/`), ORIGIN, guard)).toBe(true);
    expect(isAllowedOf(req(`${APPROVED}/?form=data`), ORIGIN, guard)).toBe(
      false
    );
    expect(
      isAllowedOf(req(`${APPROVED}/`, { frameId: "popup" }), ORIGIN, guard)
    ).toBe(false);
    expect(
      isAllowedOf(req(`${APPROVED}/submit`, { method: "POST" }), ORIGIN, guard)
    ).toBe(false);
    expect(
      isAllowedOf(req(`${APPROVED}/frame`, { frameId: "sub" }), ORIGIN, guard)
    ).toBe(false);
    expect(
      isAllowedOf(req("http://app.example.com/dashboard"), ORIGIN, guard)
    ).toBe(false);
    expect(
      isAllowedOf(req("https://other.example.com/dashboard"), ORIGIN, guard)
    ).toBe(false);
  });
});
