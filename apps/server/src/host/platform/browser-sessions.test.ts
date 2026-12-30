import { expect, test } from "bun:test";

import { runBrowserUse } from "./browser-sessions";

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
