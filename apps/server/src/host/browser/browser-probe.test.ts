import { beforeEach, expect, test } from "bun:test";

import {
  checkBrowserReadiness,
  clearBrowserReadinessCache,
} from "./browser-probe";

beforeEach(() => {
  clearBrowserReadinessCache();
});

test("checkBrowserReadiness returns unavailable when binary or extension is missing", async () => {
  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => undefined,
      verifyBrowser: () => Promise.resolve(),
    })
  ).toBe("unavailable");

  expect(
    await checkBrowserReadiness({
      extensionDir: () => undefined,
      findBrowser: () => "/bin/brave",
      verifyBrowser: () => Promise.resolve(),
    })
  ).toBe("unavailable");
});

test("checkBrowserReadiness returns idle on verified browser and caches per path pair", async () => {
  let verifyCalls = 0;
  const verify = () => {
    verifyCalls += 1;
    return Promise.resolve();
  };

  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => "/bin/brave-v1",
      verifyBrowser: verify,
    })
  ).toBe("idle");
  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => "/bin/brave-v1",
      verifyBrowser: verify,
    })
  ).toBe("idle");
  expect(verifyCalls).toBe(1);

  // Path change invalidates cache.
  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => "/bin/brave-v2",
      verifyBrowser: verify,
    })
  ).toBe("idle");
  expect(verifyCalls).toBe(2);
});

test("checkBrowserReadiness distinguishes signature failure (unavailable) from timeout (unknown)", async () => {
  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => "/bin/brave",
      verifyBrowser: () =>
        Promise.reject(new Error("Life’s browser isn’t signed")),
    })
  ).toBe("unavailable");

  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => "/bin/brave",
      verifyBrowser: () =>
        Promise.reject(
          new Error("Life couldn’t finish verifying its browser signature")
        ),
    })
  ).toBe("unknown");
});
