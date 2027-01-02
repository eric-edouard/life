import { expect, test } from "bun:test";

import type { Page } from "@browserbasehq/stagehand";
import { z } from "zod";

import {
  closeBrowserSessions,
  exportOwnerBrowserHandoff,
  isBrowserOpen,
  runBrowserUse,
} from "./browser-sessions";
import type { VerifyCheckoutBrowser } from "./checkout-url";

// The real browser is driven by `bun run e2e:browser-sessions`; here, what needs none.

type Launch = NonNullable<Parameters<typeof runBrowserUse>[1]>;
type FakeBrowser = Awaited<ReturnType<Launch>>;
type FakePage = NonNullable<
  Awaited<ReturnType<FakeBrowser["browser"]["context"]["activePage"]>>
>;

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

function fakeBrowser(onClose?: () => void) {
  let closed = 0;
  let currentUrl = "about:blank";
  const unused = (): never => {
    throw new Error("unused in test");
  };
  const page: FakePage = {
    evaluate: () => Promise.resolve({ document: 1, isLoaded: true }),
    goBack: () => Promise.resolve(null),
    goto: (url: string) => {
      currentUrl = url;
      return Promise.resolve(null);
    },
    keyPress: () => Promise.resolve(),
    locator: unused,
    pageId: "page-1",
    screenshot: () => Promise.resolve(Buffer.alloc(0)),
    snapshot: () =>
      Promise.resolve({ formattedTree: "[1] page", urlMap: {}, xpathMap: {} }),
    title: () => Promise.resolve("Test"),
    url: () => Promise.resolve(currentUrl),
  };
  const browser: FakeBrowser = {
    answerDialog: () => Promise.resolve(),
    browser: {
      context: {
        activePage: () => Promise.resolve(page),
        pages: () => Promise.resolve([page]),
      },
    },
    close: () => {
      closed += 1;
      onClose?.();
      return Promise.resolve();
    },
    listen: () => () => undefined,
    pendingDialog: () => undefined,
    send: () => Promise.resolve({}),
    takeDialogs: () => [],
    takeOverDialogs: () => undefined,
  };
  return {
    browser,
    get closed() {
      return closed;
    },
  };
}

const sessionIdOf = (answer: { image: string } | { text: string }): string => {
  const text = "text" in answer ? answer.text : "";
  const match = /^session: (\S+)/m.exec(text);
  const id = match?.[1];
  if (id === undefined) {
    throw new Error(`missing session id in ${JSON.stringify(answer)}`);
  }
  return id;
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

test("startSession enforces MAX_OPEN_BROWSERS by evicting the oldest idle session", async () => {
  const created: ReturnType<typeof fakeBrowser>[] = [];
  const launch: Launch = () => {
    const b = fakeBrowser();
    created.push(b);
    return Promise.resolve(b.browser);
  };
  try {
    const id1 = sessionIdOf(
      await runBrowserUse({ kind: "start", url: "https://one.test/" }, launch)
    );
    await Bun.sleep(5);
    const id2 = sessionIdOf(
      await runBrowserUse({ kind: "start", url: "https://two.test/" }, launch)
    );
    await Bun.sleep(5);
    const id3 = sessionIdOf(
      await runBrowserUse({ kind: "start", url: "https://three.test/" }, launch)
    );
    await Bun.sleep(5);
    // Touch id1 so id2 becomes the oldest idle browser.
    await runBrowserUse({ id: id1, kind: "look" });

    const id4 = sessionIdOf(
      await runBrowserUse({ kind: "start", url: "https://four.test/" }, launch)
    );
    expect(isBrowserOpen(id2)).toBe(false);
    expect(created[1]?.closed).toBe(1);
    expect(isBrowserOpen(id1)).toBe(true);
    expect(isBrowserOpen(id3)).toBe(true);
    expect(isBrowserOpen(id4)).toBe(true);
  } finally {
    await closeBrowserSessions();
  }
});

test("startSession refuses a 4th browser when all 3 slots are busy", async () => {
  const releases: (() => void)[] = [];
  let launches = 0;
  const launch: Launch = () => {
    launches += 1;
    const b = fakeBrowser();
    return new Promise<FakeBrowser>((resolve) => {
      releases.push(() => resolve(b.browser));
    });
  };
  try {
    const pending = [1, 2, 3].map((n) =>
      runBrowserUse({ kind: "start", url: `https://busy-${n}.test/` }, launch)
    );
    await expect(
      runBrowserUse({ kind: "start", url: "https://fourth.test/" }, launch)
    ).rejects.toThrow("at most 3 browsers");
    expect(launches).toBe(3);
    for (const release of releases) {
      release();
    }
    await Promise.all(pending);
  } finally {
    await closeBrowserSessions();
  }
});

test("hand --in-app validates current page URL, rejects passing both flags, and prints inAppCheckout need", async () => {
  let pageUrl = "http://127.0.0.1/checkout";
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
    url: () => Promise.resolve(pageUrl),
  });
  const browser = makeStubBrowser({
    activePage: () => Promise.resolve(page),
  });
  const id = sessionIdOf(
    await runBrowserUse(
      { kind: "start", url: "https://shop.example.com/checkout" },
      () => Promise.resolve(browser)
    )
  );
  try {
    // Passing both checkoutUrl and inAppCheckout is refused without locking out the session.
    await expect(
      runBrowserUse({
        checkoutUrl: "https://shop.example.com/cart/1:1",
        id,
        inAppCheckout: true,
        kind: "hand",
      })
    ).rejects.toThrow("not both");

    // Non-https / loopback current page is refused BEFORE one-way handover locks out the session.
    await expect(
      runBrowserUse({ id, inAppCheckout: true, kind: "hand" })
    ).rejects.toThrow("only https");

    pageUrl = "https://shop.example.com/checkout";
    const handed = await runBrowserUse({
      id,
      inAppCheckout: true,
      kind: "hand",
    });
    expect("text" in handed && handed.text).toContain(
      JSON.stringify({
        browser: id,
        inAppCheckout: true,
        kind: "browser",
        mode: "page",
        site: "shop.example.com",
      })
    );
  } finally {
    await closeBrowserSessions();
  }
});

test("verifyCheckout reads URL + cookies briefly without killing the open session on timeout and resolves Tier 1 -> Tier 2 -> computer without printing cookies", async () => {
  let getCookiesDelayMs = 0;
  const sessionCookies = [
    {
      domain: "shop.example.com",
      httpOnly: true,
      name: "secret_cart_cookie",
      path: "/",
      secure: true,
      value: "SUPER_SECRET_COOKIE_VALUE",
    },
  ];
  const page = z.custom<Page>().parse({
    evaluate: () => Promise.resolve({ document: 1, isLoaded: true }),
    goto: () => Promise.resolve(),
    snapshot: () =>
      Promise.resolve({
        formattedTree: "[0-1] button: Checkout",
        urlMap: {},
        xpathMap: {},
      }),
    title: () => Promise.resolve("Checkout"),
    url: () => Promise.resolve("https://shop.example.com/checkout"),
  });
  const browser = makeStubBrowser({
    activePage: () => Promise.resolve(page),
    send: z.custom<() => Promise<never>>().parse(async (method: string) => {
      if (method === "Storage.getCookies") {
        if (getCookiesDelayMs > 0) {
          await Bun.sleep(getCookiesDelayMs);
        }
        return { cookies: sessionCookies };
      }
      return {};
    }),
  });
  const id = sessionIdOf(
    await runBrowserUse(
      { kind: "start", url: "https://shop.example.com/checkout" },
      () => Promise.resolve(browser)
    )
  );

  const makeVerifyLauncher =
    (mode: "browser" | "computer" | "inApp") =>
    (): Promise<VerifyCheckoutBrowser> => {
      let hasSeededCookie = false;
      const bodyText = () =>
        mode === "browser" || (mode === "inApp" && hasSeededCookie)
          ? "Checkout Order summary Ceramic Mug Total €29.50"
          : "Your cart is empty";
      const fakePage = {
        evaluate: <T>(fn: () => T): Promise<T> => {
          const text = bodyText();
          const g = globalThis as Record<string, unknown>;
          const prevDoc = g.document;
          const prevLoc = g.location;
          const prevNodeFilter = g.NodeFilter;
          g.document = {
            body: { innerText: text, textContent: text },
            createTreeWalker: () => {
              let done = false;
              return {
                nextNode: () => {
                  if (done) return null;
                  done = true;
                  return {
                    parentElement: { tagName: "DIV" },
                    textContent: text,
                  };
                },
              };
            },
            querySelector: () => null,
            querySelectorAll: () => [],
            readyState: "complete",
            title: "Checkout",
          };
          g.location = { href: "https://shop.example.com/checkout" };
          g.NodeFilter = { SHOW_TEXT: 4 };
          try {
            return Promise.resolve(fn());
          } finally {
            g.document = prevDoc;
            g.location = prevLoc;
            g.NodeFilter = prevNodeFilter;
          }
        },
        goto: () => Promise.resolve(),
        title: () => Promise.resolve("Checkout"),
        url: () => "https://shop.example.com/checkout",
      };
      return Promise.resolve({
        browser: {
          context: {
            activePage: () => Promise.resolve(fakePage),
            pages: () => Promise.resolve([fakePage]),
          },
        },
        close: () => Promise.resolve(),
        send: (method: string, params: Record<string, unknown>) => {
          if (
            method === "Storage.setCookies" &&
            Array.isArray(params.cookies) &&
            params.cookies.length > 0
          ) {
            hasSeededCookie = true;
          }
          return Promise.resolve({});
        },
      });
    };

  try {
    // 1. Read timeout throws notDone WITHOUT closing the live shopping browser.
    getCookiesDelayMs = 60;
    await expect(
      runBrowserUse(
        { id, kind: "verifyCheckout" },
        undefined,
        undefined,
        undefined,
        { readLimitMs: 15 }
      )
    ).rejects.toThrow("timed out");
    expect(isBrowserOpen(id)).toBe(true);
    getCookiesDelayMs = 0;

    // 2. Tier 1 (`browser`): zero-cookie succeeds, returns `checkoutUrl`, never prints cookies.
    const tier1 = await runBrowserUse(
      {
        expectedItems: ["Ceramic Mug"],
        expectedTotal: "€29.50",
        id,
        kind: "verifyCheckout",
      },
      undefined,
      undefined,
      undefined,
      { launch: makeVerifyLauncher("browser"), settleMs: 10 }
    );
    const tier1Text = "text" in tier1 ? tier1.text : "";
    expect(tier1Text).not.toContain("SUPER_SECRET_COOKIE_VALUE");
    expect(tier1Text).not.toContain("secret_cart_cookie");
    expect(JSON.parse(tier1Text)).toMatchObject({
      checkoutUrl: "https://shop.example.com/checkout",
      ok: true,
      tier: "browser",
    });

    // 3. Tier 2 (`inApp`): zero-cookie fails, cookie-backed succeeds, never prints cookies.
    const tier2 = await runBrowserUse(
      {
        expectedItems: ["Ceramic Mug"],
        expectedTotal: "€29.50",
        id,
        kind: "verifyCheckout",
      },
      undefined,
      undefined,
      undefined,
      { launch: makeVerifyLauncher("inApp"), settleMs: 10 }
    );
    const tier2Text = "text" in tier2 ? tier2.text : "";
    expect(tier2Text).not.toContain("SUPER_SECRET_COOKIE_VALUE");
    expect(tier2Text).not.toContain("secret_cart_cookie");
    expect(JSON.parse(tier2Text)).toMatchObject({
      ok: true,
      tier: "inApp",
    });

    // 4. Tier 3 (`computer`): both fail, session still stays open & usable.
    const tier3 = await runBrowserUse(
      {
        expectedItems: ["Ceramic Mug"],
        expectedTotal: "€29.50",
        id,
        kind: "verifyCheckout",
      },
      undefined,
      undefined,
      undefined,
      { launch: makeVerifyLauncher("computer"), settleMs: 10 }
    );
    const tier3Text = "text" in tier3 ? tier3.text : "";
    expect(tier3Text).not.toContain("SUPER_SECRET_COOKIE_VALUE");
    expect(JSON.parse(tier3Text)).toMatchObject({
      ok: false,
      tier: "computer",
    });
    expect(isBrowserOpen(id)).toBe(true);
    const looked = await runBrowserUse({ id, kind: "look" });
    expect("text" in looked ? looked.text : "").toContain("Checkout");
  } finally {
    await closeBrowserSessions();
  }
});

test("exportOwnerBrowserHandoff requires handed mode: page, validates URL, re-checks mayGoOn before & after cookies, and keeps browser held", async () => {
  let currentUrl = "https://shop.example.com/checkout";
  let onGetCookies: (() => void) | undefined;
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
    url: () => Promise.resolve(currentUrl),
  });
  const browser = makeStubBrowser({
    activePage: () => Promise.resolve(page),
    send: z.custom<() => Promise<never>>().parse((method: string) => {
      if (method === "Storage.getCookies") {
        onGetCookies?.();
        return Promise.resolve({
          cookies: [
            {
              domain: "shop.example.com",
              httpOnly: true,
              name: "cart",
              path: "/",
              secure: true,
              value: "guest_1",
            },
          ],
        });
      }
      return Promise.resolve({});
    }),
  });
  const id = sessionIdOf(
    await runBrowserUse(
      { kind: "start", url: "https://shop.example.com/checkout" },
      () => Promise.resolve(browser)
    )
  );
  try {
    // Refuses non-handed browser.
    await expect(exportOwnerBrowserHandoff(id, () => true)).rejects.toThrow(
      "no longer open"
    );

    await runBrowserUse({ id, inAppCheckout: true, kind: "hand" });

    // Refuses private/non-https URL even after handoff.
    currentUrl = "http://127.0.0.1/internal";
    await expect(exportOwnerBrowserHandoff(id, () => true)).rejects.toThrow(
      "only https"
    );
    currentUrl = "https://shop.example.com/checkout";

    // Refuses if mayGoOn flips false mid-Storage.getCookies.
    let allowed = true;
    onGetCookies = () => {
      allowed = false;
    };
    await expect(exportOwnerBrowserHandoff(id, () => allowed)).rejects.toThrow(
      "no longer available"
    );
    onGetCookies = undefined;

    // Succeeds and keeps the browser held and locked out from agents.
    const handoff = await exportOwnerBrowserHandoff(id, () => true);
    expect(handoff).toEqual({
      cookies: [
        {
          domain: "shop.example.com",
          httpOnly: true,
          name: "cart",
          path: "/",
          secure: true,
          value: "guest_1",
        },
      ],
      host: "shop.example.com",
      url: "https://shop.example.com/checkout",
    });
    expect(isBrowserOpen(id)).toBe(true);
    await expect(runBrowserUse({ id, kind: "look" })).rejects.toThrow(
      "owner has this browser"
    );
  } finally {
    await closeBrowserSessions();
  }
});
