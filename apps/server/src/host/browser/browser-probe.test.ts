import { beforeEach, expect, test } from "bun:test";

import {
  checkBrowserReadiness,
  clearBrowserReadinessCache,
} from "./browser-probe";

beforeEach(() => {
  clearBrowserReadinessCache();
});

test("checkBrowserReadiness distinguishes not_installed from missing extension", async () => {
  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => undefined,
      verifyBrowser: () => Promise.resolve("ok"),
    })
  ).toBe("not_installed");

  expect(
    await checkBrowserReadiness({
      extensionDir: () => undefined,
      findBrowser: () => "/bin/brave",
      verifyBrowser: () => Promise.resolve("ok"),
    })
  ).toBe("unavailable");
});

test("checkBrowserReadiness caches by path + mtime/size and invalidates when the binary updates in place", async () => {
  let verifyCalls = 0;
  let mtimeMs = 1000;
  let size = 500;
  const verify = () => {
    verifyCalls += 1;
    return Promise.resolve("ok" as const);
  };
  const statFile = () => ({ mtimeMs, size });

  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => "/bin/brave",
      statFile,
      verifyBrowser: verify,
    })
  ).toBe("idle");
  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => "/bin/brave",
      statFile,
      verifyBrowser: verify,
    })
  ).toBe("idle");
  expect(verifyCalls).toBe(1);

  // Same path updated in place (mtime/size changed) must invalidate cache.
  mtimeMs = 2000;
  size = 600;
  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => "/bin/brave",
      statFile,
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
      statFile: () => ({ mtimeMs: 1, size: 1 }),
      verifyBrowser: () => Promise.resolve("invalid"),
    })
  ).toBe("unavailable");

  expect(
    await checkBrowserReadiness({
      extensionDir: () => "/ext",
      findBrowser: () => "/bin/brave",
      statFile: () => ({ mtimeMs: 1, size: 1 }),
      verifyBrowser: () => Promise.resolve("timeout"),
    })
  ).toBe("unknown");
});
