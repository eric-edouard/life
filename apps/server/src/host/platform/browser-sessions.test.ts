import { expect, test } from "bun:test";

import { runBrowserUse } from "./browser-sessions";
import { hostPlatformFor } from "./host-platform";

// The real browser is driven by `bun run e2e:browser-sessions`; here, what needs none.

test("a browser that never opened its page is closed, and an unknown one is refused", async () => {
  let closed = 0;
  const browser = {
    browser: {
      context: {
        activePage: () => Promise.reject(new Error("no page")),
        pages: () => Promise.resolve([]),
      },
    },
    close: () => {
      closed += 1;
      return Promise.resolve();
    },
    leaveDialogs: () => undefined,
    send: () => Promise.reject(new Error("no page")),
    takeDialogs: () => [],
  };
  await expect(
    runBrowserUse({ kind: "start", url: "https://example.com/" }, () =>
      Promise.resolve(browser)
    )
  ).rejects.toThrow("no page");
  expect(closed).toBe(1);
  await expect(
    runBrowserUse({ id: "web_0123456789abcdef", kind: "look" })
  ).rejects.toThrow("start again");
});

test("a browser that starts too late is refused, and closed once it is there", async () => {
  const closed = Promise.withResolvers<string>();
  const launched = Promise.withResolvers<{
    browser: {
      context: {
        activePage: () => Promise<never>;
        pages: () => Promise<never>;
      };
    };
    close: () => Promise<void>;
    leaveDialogs: () => void;
    send: () => Promise<never>;
    takeDialogs: () => string[];
  }>();
  await expect(
    runBrowserUse(
      { kind: "start", url: "https://example.com/" },
      () => launched.promise,
      20
    )
  ).rejects.toThrow("start again");
  const never = () => Promise.reject(new Error("never used"));
  launched.resolve({
    browser: { context: { activePage: never, pages: never } },
    close: () => {
      closed.resolve("closed");
      return Promise.resolve();
    },
    leaveDialogs: () => undefined,
    send: never,
    takeDialogs: () => [],
  });
  expect(await closed.promise).toBe("closed");
});

test("only a computer that can leave Life's browser out of the screen's words hands it to the owner", () => {
  expect(hostPlatformFor(false).handsBrowserToOwner).toBe(true);
  expect(hostPlatformFor(true).handsBrowserToOwner).toBe(false);
});
