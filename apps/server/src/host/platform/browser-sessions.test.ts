import { expect, test } from "bun:test";

import type { Page } from "@browserbasehq/stagehand";
import { z } from "zod";

import { runBrowserUse } from "./browser-sessions";

// The real browser is driven by `bun run e2e:browser-sessions`; here, what needs none.

const makeStubBrowser = (
  overrides: Partial<{
    activePage: () => Promise<Page>;
    close: () => Promise<void>;
    pages: () => Promise<Page[]>;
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

test("hand accepts a valid https checkoutUrl, includes it in the printed need, and refuses unsafe URLs without locking the session", async () => {
  const page = z.custom<Page>().parse({
    evaluate: () => Promise.resolve({ document: 1, isLoaded: true }),
    goto: () => Promise.resolve(),
    snapshot: () =>
      Promise.resolve({
        formattedTree: "[0-1] button",
        urlMap: {},
        xpathMap: {},
      }),
    title: () => Promise.resolve("Checkout"),
    url: () => Promise.resolve("https://shop.example.com/checkout"),
  });
  let closed = 0;
  const browser = {
    ...makeStubBrowser({
      activePage: () => Promise.resolve(page),
      close: () => {
        closed += 1;
        return Promise.resolve();
      },
    }),
  };

  const started = await runBrowserUse(
    { kind: "start", url: "https://shop.example.com/checkout" },
    () => Promise.resolve(browser)
  );
  const idMatch = /^session: (web_[0-9a-f]{16})$/mu.exec(
    "text" in started ? started.text : ""
  );
  const id = idMatch?.[1];
  expect(id).toBeDefined();
  if (id === undefined) {
    return;
  }

  try {
    // Unsafe checkoutUrl is refused before one-way handover locks out the session.
    await expect(
      runBrowserUse({
        checkoutUrl: "http://127.0.0.1/cart/1:1",
        id,
        kind: "hand",
      })
    ).rejects.toThrow("only https");

    // Valid checkoutUrl succeeds and prints both `browser` and `checkoutUrl` on the `mode: "page"` need.
    const handed = await runBrowserUse({
      checkoutUrl: "https://shop.example.com/cart/123:1",
      id,
      kind: "hand",
    });
    expect("text" in handed && handed.text).toContain(
      JSON.stringify({
        browser: id,
        checkoutUrl: "https://shop.example.com/cart/123:1",
        kind: "browser",
        mode: "page",
        site: "shop.example.com",
      })
    );
  } finally {
    await runBrowserUse({ id, kind: "close" });
  }
  expect(closed).toBe(1);
});
