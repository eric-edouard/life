import { expect, test } from "bun:test";

import { runBrowserUse } from "./browser-sessions";

// The real browser is driven by `bun run e2e:browser-sessions`; here, what needs none.

const makeStubBrowser = (
  overrides: Partial<{
    activePage: () => Promise<never>;
    close: () => Promise<void>;
    pages: () => Promise<never[]>;
    send: () => Promise<never>;
  }> = {}
) => {
  const never = () => Promise.reject(new Error("no page"));
  return {
    answerDialog: () => Promise.resolve(),
    browser: {
      context: {
        activePage: overrides.activePage ?? never,
        pages: overrides.pages ?? (() => Promise.resolve([])),
      },
    },
    close: overrides.close ?? (() => Promise.resolve()),
    listen: () => () => undefined,
    pendingDialog: () => undefined,
    send: overrides.send ?? never,
    takeDialogs: () => [],
    takeOverDialogs: () => undefined,
  };
};

test("a browser that never opened its page is closed, and an unknown one is refused", async () => {
  let closed = 0;
  const browser = makeStubBrowser({
    close: () => {
      closed += 1;
      return Promise.resolve();
    },
  });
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
  const launched = Promise.withResolvers<ReturnType<typeof makeStubBrowser>>();
  await expect(
    runBrowserUse(
      { kind: "start", url: "https://example.com/" },
      () => launched.promise,
      20
    )
  ).rejects.toThrow("start again");
  launched.resolve(
    makeStubBrowser({
      close: () => {
        closed.resolve("closed");
        return Promise.resolve();
      },
    })
  );
  expect(await closed.promise).toBe("closed");
});
