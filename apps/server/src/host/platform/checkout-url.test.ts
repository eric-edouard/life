import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import type { Server } from "node:http";
import { createServer } from "node:http";

import type { VerifyCheckoutBrowser, VerifyCheckoutPage } from "./checkout-url";
import {
  MAX_CHECKOUT_URL_CHARS,
  validateCheckoutUrl,
  verifyZeroCookieCheckoutUrl,
} from "./checkout-url";

// Minimal DOM harness that executes `checkout-url.ts`'s `page.evaluate(...)` callbacks against real HTTP responses from
// a local `127.0.0.1` test server with zero cookies — keeping CI fast and Chrome-free while exercising the real
// `<details>` expansion, `aria-expanded="false"` toggle clicks, TreeWalker text extraction, and redirect handling.

const stripTags = (html: string): string =>
  html
    .replaceAll(/<script\b[\s\S]*?<\/script>/giu, " ")
    .replaceAll(/<style\b[\s\S]*?<\/style>/giu, " ")
    .replaceAll(/<noscript\b[\s\S]*?<\/noscript>/giu, " ")
    .replaceAll(/<template\b[\s\S]*?<\/template>/giu, " ")
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&euro;", "€")
    .replaceAll("&nbsp;", "\u00a0")
    .replaceAll(/\s+/gu, " ")
    .trim();

interface FakeDetails {
  open: boolean;
}

interface FakeButton {
  click: () => void;
  getAttribute: (name: string) => string | null;
  textContent: string;
}

const makeFakeButton = (
  textContent: string,
  ariaLabel: string | null,
  state: { accordionExpanded: boolean },
  onClickLabel?: (label: string) => void
): FakeButton => ({
  click: () => {
    onClickLabel?.(textContent !== "" ? textContent : (ariaLabel ?? ""));
    if (/summary/iu.test(`${textContent} ${ariaLabel ?? ""}`)) {
      state.accordionExpanded = true;
    }
  },
  getAttribute: (name: string) => {
    if (name === "aria-label") {
      return ariaLabel;
    }
    if (name === "aria-expanded") {
      return state.accordionExpanded ? "true" : "false";
    }
    return null;
  },
  textContent,
});

function makeFakeDocument(
  html: string,
  onClickLabel?: (label: string) => void
) {
  let detailsOpen = false;
  const state = { accordionExpanded: false };
  const titleMatch = /<title>([\s\S]*?)<\/title>/iu.exec(html);
  const title = titleMatch?.[1]?.trim() ?? "";

  const headingMatches = [
    ...html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/giu),
  ].map((m) => stripTags(m[1] ?? ""));

  const hasCollapsedDetails = /<details\b(?![^>]*\bopen\b)[^>]*>/iu.test(html);
  const hasPasswordInput = /<input\b[^>]*type=["']password["'][^>]*>/iu.test(
    html
  );

  // Extract lazy-rendered accordion content from `data-lazy-summary="..."` only after its toggle is clicked.
  const lazyMatch = /data-lazy-summary="([^"]*)"/iu.exec(html);
  const lazyContent = lazyMatch?.[1] ?? "";

  const buttons: FakeButton[] = [];
  for (const match of html.matchAll(
    /<button\b([^>]*)>([\s\S]*?)<\/button>/giu
  )) {
    const attrs = match[1] ?? "";
    const textContent = stripTags(match[2] ?? "");
    const ariaExpanded = /aria-expanded="([^"]*)"/iu.exec(attrs)?.[1] ?? null;
    const ariaLabel = /aria-label="([^"]*)"/iu.exec(attrs)?.[1] ?? null;
    if (ariaExpanded === "false") {
      buttons.push(makeFakeButton(textContent, ariaLabel, state, onClickLabel));
    }
  }

  const detailsList: FakeDetails[] = hasCollapsedDetails
    ? [
        {
          get open() {
            return detailsOpen;
          },
          set open(v: boolean) {
            detailsOpen = v;
          },
        },
      ]
    : [];

  // Collapsed `<details>` hides its non-<summary> body from `innerText` (matching real Shopify mobile behavior).
  const visibleHtml = () => {
    let out = html;
    if (!detailsOpen) {
      out = out.replaceAll(
        /<details\b[^>]*>[\s\S]*?<\/details>/giu,
        (block) => {
          const sum = /<summary[^>]*>([\s\S]*?)<\/summary>/iu.exec(block);
          return sum ? (sum[1] ?? "") : "";
        }
      );
    }
    return state.accordionExpanded ? `${out} ${lazyContent}` : out;
  };

  const fullHtml = () =>
    state.accordionExpanded ? `${html} ${lazyContent}` : html;

  const body = {
    get innerText() {
      return stripTags(visibleHtml());
    },
    get textContent() {
      return stripTags(fullHtml());
    },
  };

  return {
    body,
    createTreeWalker: () => {
      const nodes = [
        { parentElement: { tagName: "DIV" }, textContent: body.textContent },
      ];
      let index = 0;
      return {
        nextNode: () => {
          const next = nodes[index];
          index += 1;
          return next ?? null;
        },
      };
    },
    querySelector: (selector: string) =>
      selector === 'input[type="password"]' && hasPasswordInput ? {} : null,
    querySelectorAll: (selector: string) => {
      if (selector === "details:not([open])") {
        return detailsOpen ? [] : detailsList;
      }
      if (selector.includes('aria-expanded="false"')) {
        return buttons;
      }
      if (selector.includes("h1")) {
        return headingMatches.map((textContent) => ({ textContent }));
      }
      return [];
    },
    readyState: "complete",
    title,
  };
}

function makeHttpTestLauncher(options?: {
  onClickLabel?: (label: string) => void;
  onClose?: () => void;
}): () => Promise<VerifyCheckoutBrowser> {
  return () => {
    let currentUrl = "about:blank";
    let currentHtml = "";
    let currentDoc = makeFakeDocument("", options?.onClickLabel);

    const page: VerifyCheckoutPage = {
      evaluate: async <T>(fn: () => T): Promise<T> => {
        const g = globalThis as Record<string, unknown>;
        const prevDoc = g.document;
        const prevLoc = g.location;
        const prevNodeFilter = g.NodeFilter;
        g.document = currentDoc;
        g.location = { href: currentUrl };
        g.NodeFilter = { SHOW_TEXT: 4 };
        try {
          return await Promise.resolve(fn());
        } finally {
          g.document = prevDoc;
          g.location = prevLoc;
          g.NodeFilter = prevNodeFilter;
        }
      },
      goto: async (url: string) => {
        // Follow same-server redirects manually so tests can observe redirect to disallowed hosts without dialing them.
        let target = url;
        for (let hops = 0; hops < 5; hops += 1) {
          const res = await fetch(target, { redirect: "manual" });
          const location = res.headers.get("location");
          if (res.status >= 300 && res.status < 400 && location !== null) {
            const next = new URL(location, target).toString();
            const targetOrigin = new URL(target).origin;
            currentUrl = next;
            if (new URL(next).origin !== targetOrigin) {
              currentHtml =
                "<html><title>Redirected</title><body></body></html>";
              currentDoc = makeFakeDocument(currentHtml, options?.onClickLabel);
              return;
            }
            target = next;
            continue;
          }
          currentUrl = target;
          currentHtml = await res.text();
          currentDoc = makeFakeDocument(currentHtml, options?.onClickLabel);
          return;
        }
      },
      title: () => Promise.resolve(currentDoc.title),
      url: () => currentUrl,
    };

    return Promise.resolve({
      browser: {
        context: {
          activePage: () => Promise.resolve(page),
          pages: () => Promise.resolve([page]),
        },
      },
      close: () => {
        options?.onClose?.();
        return Promise.resolve();
      },
    });
  };
}

describe("validateCheckoutUrl", () => {
  test("accepts valid public https checkout URLs up to 2048 chars", () => {
    const valid = [
      "https://www.allbirds.com/cart/43455728681040:1",
      "https://shop.example.com/buy/43455728681040:1?discount=SAVE10",
      "https://checkout.stripe.com/c/pay/cs_test_a1b2c3#fidkdWxOYHwnPyd1",
      "https://[2606:4700:4700::1111]/checkout",
      `https://shop.example.com/cart/${"a".repeat(MAX_CHECKOUT_URL_CHARS - "https://shop.example.com/cart/".length)}`,
    ];
    for (const url of valid) {
      expect(validateCheckoutUrl(url).protocol).toBe("https:");
    }
  });

  test("rejects non-https schemes, credentials, private/loopback/.local hosts, and >2048 chars", () => {
    const rejected = [
      "",
      "not a url",
      "http://www.allbirds.com/cart/1:1",
      ["javascript", "alert(1)"].join(":"),
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "ftp://shop.example.com/cart",
      "https://user:pass@shop.example.com/cart",
      "https://token@shop.example.com/cart",
      "https://127.0.0.1/cart",
      "https://127.0.0.2:8443/cart",
      "https://localhost/cart",
      "https://pay.localhost/cart",
      "https://[::1]/cart",
      "https://[::ffff:127.0.0.1]/cart",
      "https://2130706433/cart",
      "https://0x7f000001/cart",
      "https://10.0.0.1/cart",
      "https://172.16.5.4/cart",
      "https://192.168.1.10/cart",
      "https://169.254.169.254/latest/meta-data/",
      "https://100.64.0.1/cart",
      "https://0.0.0.0/cart",
      "https://[fc00::1]/cart",
      "https://[fe80::1]/cart",
      "https://printer.local/cart",
      "https://intranet/cart",
      " https://shop.example.com/cart",
      "https://shop.example.com/cart\n",
      `https://shop.example.com/cart/${"a".repeat(MAX_CHECKOUT_URL_CHARS)}`,
    ];
    for (const url of rejected) {
      expect(() => validateCheckoutUrl(url), url).toThrow();
    }
  });

  test("allowLoopback permits local loopback test URLs while still blocking private IPs, credentials, and non-loopback http", () => {
    expect(
      validateCheckoutUrl("http://127.0.0.1:8080/cart", { allowLoopback: true })
        .host
    ).toBe("127.0.0.1:8080");
    expect(
      validateCheckoutUrl("https://localhost:8443/cart", {
        allowLoopback: true,
      }).hostname
    ).toBe("localhost");
    expect(() =>
      validateCheckoutUrl("http://shop.example.com/cart", {
        allowLoopback: true,
      })
    ).toThrow("only https");
    expect(() =>
      validateCheckoutUrl("https://192.168.1.10/cart", { allowLoopback: true })
    ).toThrow("private");
    expect(() =>
      validateCheckoutUrl("http://user:pass@127.0.0.1:8080/cart", {
        allowLoopback: true,
      })
    ).toThrow("username or password");
  });
});

describe("verifyZeroCookieCheckoutUrl", () => {
  let server: Server;
  let baseUrl: string;
  const seenCookies: (string | undefined)[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      seenCookies.push(req.headers.cookie);
      const path = req.url ?? "/";
      if (path === "/cart/43455728681040:1") {
        res.writeHead(302, { location: "/checkouts/cn/tok_shopify_1" });
        res.end();
        return;
      }
      if (path === "/checkouts/cn/tok_shopify_1") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><head><title>Checkout - Example Store</title></head><body>
          <h1>Checkout</h1>
          <a href="/login">Log in</a>
          <details class="order-summary">
            <summary>Order summary</summary>
            <div class="line-item">Men’s Wool Cruiser - Port (Size 8)</div>
            <div class="total">Total &euro;&nbsp;115.95</div>
          </details>
          <button aria-expanded="false">Pay now</button>
        </body></html>`);
        return;
      }
      if (path === "/cart/lazy-accordion") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><head><title>Checkout</title></head><body data-lazy-summary="Trail Runner Jacket €89.00">
          <h1>Checkout</h1>
          <button aria-expanded="false">Show order summary</button>
          <button aria-expanded="false">Complete order summary purchase</button>
        </body></html>`);
        return;
      }
      if (path === "/cart/empty") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><head><title>Your Cart</title></head><body>
          <h1>Your cart is empty</h1>
          <p>Continue shopping</p>
        </body></html>`);
        return;
      }
      if (path === "/cart/login-redirect") {
        res.writeHead(302, { location: "/account/login?next=/checkout" });
        res.end();
        return;
      }
      if (path === "/account/login?next=/checkout") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><head><title>Sign in</title></head><body>
          <h1>Sign in to continue</h1>
          <form><input type="email" /><input type="password" /></form>
        </body></html>`);
        return;
      }
      if (path === "/cart/wrong-total") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><head><title>Checkout</title></head><body>
          <h1>Checkout</h1>
          <details>
            <summary>Order summary</summary>
            <div>Men's Wool Cruiser - Port</div>
            <div>Qty 2 · €231.90</div>
          </details>
        </body></html>`);
        return;
      }
      if (path === "/cart/redirect-private") {
        res.writeHead(302, { location: "https://192.168.1.50/checkout" });
        res.end();
        return;
      }
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><html><head><title>404 Page Not Found</title></head><body><h1>404 Not Found</h1></body></html>"
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (addr === null || typeof addr === "string") {
      throw new Error("Expected numeric port");
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  test("verifies Shopify-style collapsed <details> Order Summary with zero cookies and never clicks Pay", async () => {
    let closed = 0;
    const clicked: string[] = [];
    seenCookies.length = 0;

    const result = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      expectedItems: ["Men's Wool Cruiser - Port"],
      expectedTotal: "€115.95",
      launch: makeHttpTestLauncher({
        onClickLabel: (label) => {
          clicked.push(label);
        },
        onClose: () => {
          closed += 1;
        },
      }),
      url: `${baseUrl}/cart/43455728681040:1`,
    });

    expect(result).toEqual({
      finalHost: new URL(baseUrl).host,
      finalUrl: `${baseUrl}/checkouts/cn/tok_shopify_1`,
      hasEmptyCartSignal: false,
      hasSignInWall: false,
      matchedItems: ["Men's Wool Cruiser - Port"],
      matchedTotal: true,
      missingItems: [],
      ok: true,
    });
    expect(seenCookies.every((c) => c === undefined)).toBe(true);
    expect(clicked).not.toContain("Pay now");
    expect(closed).toBe(1);
  });

  test("expands lazy aria-expanded Order Summary toggle while refusing buttons with purchase/complete words", async () => {
    const clicked: string[] = [];
    const result = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      expectedItems: ["Trail Runner Jacket"],
      expectedTotal: "€89.00",
      launch: makeHttpTestLauncher({
        onClickLabel: (label) => {
          clicked.push(label);
        },
      }),
      url: `${baseUrl}/cart/lazy-accordion`,
    });

    expect(result.ok).toBe(true);
    expect(result.matchedItems).toEqual(["Trail Runner Jacket"]);
    expect(result.matchedTotal).toBe(true);
    expect(clicked).toEqual(["Show order summary"]);
  });

  test("flags empty cart page with structured signal and reason", async () => {
    const result = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      expectedItems: ["Men's Wool Cruiser - Port"],
      expectedTotal: "€115.95",
      launch: makeHttpTestLauncher(),
      url: `${baseUrl}/cart/empty`,
    });

    expect(result.ok).toBe(false);
    expect(result.hasEmptyCartSignal).toBe(true);
    expect(result.hasSignInWall).toBe(false);
    expect(result.missingItems).toEqual(["Men's Wool Cruiser - Port"]);
    expect(result.matchedTotal).toBe(false);
    expect(result.reason).toContain("empty cart");
  });

  test("flags redirected login wall with structured signal and reason", async () => {
    const result = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      expectedItems: ["Men's Wool Cruiser - Port"],
      launch: makeHttpTestLauncher(),
      url: `${baseUrl}/cart/login-redirect`,
    });

    expect(result.ok).toBe(false);
    expect(result.hasSignInWall).toBe(true);
    expect(result.finalUrl).toBe(`${baseUrl}/account/login?next=/checkout`);
    expect(result.reason).toContain("sign-in");
  });

  test("flags total mismatch even when item matches, and rejects partial-digit false matches", async () => {
    const mismatch = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      expectedItems: ["Men's Wool Cruiser - Port"],
      expectedTotal: "€115.95",
      launch: makeHttpTestLauncher(),
      url: `${baseUrl}/cart/wrong-total`,
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.matchedItems).toEqual(["Men's Wool Cruiser - Port"]);
    expect(mismatch.missingItems).toEqual([]);
    expect(mismatch.matchedTotal).toBe(false);
    expect(mismatch.reason).toContain("€115.95");

    // Partial digit substring ("15.95" inside "115.95") must NOT count as a total match.
    const partial = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      expectedTotal: "15.95",
      launch: makeHttpTestLauncher(),
      url: `${baseUrl}/cart/43455728681040:1`,
    });
    expect(partial.ok).toBe(false);
    expect(partial.matchedTotal).toBe(false);
  });

  test("rejects 404 pages and redirects onto private hosts", async () => {
    const notFound = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      launch: makeHttpTestLauncher(),
      url: `${baseUrl}/cart/missing`,
    });
    expect(notFound.ok).toBe(false);
    expect(notFound.reason).toContain("error or was not found");

    const privateRedirect = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      launch: makeHttpTestLauncher(),
      url: `${baseUrl}/cart/redirect-private`,
    });
    expect(privateRedirect.ok).toBe(false);
    expect(privateRedirect.reason).toContain("disallowed URL");
  });

  test("CDP Fetch redirect guard blocks mid-chain private/loopback hops before clicking any page toggle", async () => {
    const clicked: string[] = [];
    const failedRequests: Record<string, unknown>[] = [];
    const listeners = new Map<
      string,
      Set<(params: unknown, sid?: string) => void>
    >();

    const result = await verifyZeroCookieCheckoutUrl({
      allowLoopback: false,
      expectedItems: ["Sneaker"],
      launch: () =>
        Promise.resolve({
          browser: {
            context: {
              pages: () =>
                Promise.resolve([
                  {
                    evaluate: () => {
                      clicked.push("evaluated");
                      return Promise.reject(
                        new Error("evaluate must not run on blocked redirect")
                      );
                    },
                    goto: () => {
                      // Simulate Chromium hitting a mid-chain private redirect hop before bouncing back to public.
                      for (const listener of listeners.get(
                        "Fetch.requestPaused"
                      ) ?? []) {
                        listener(
                          {
                            request: { url: "http://127.0.0.1:8080/internal" },
                            requestId: "req-private-1",
                          },
                          "sid-guard-1"
                        );
                      }
                      return Promise.resolve();
                    },
                    title: () => Promise.resolve("Checkout"),
                    url: () => "https://shop.example/checkout",
                  },
                ]),
            },
          },
          close: () => Promise.resolve(),
          listen: (event, fn) => {
            let set = listeners.get(event);
            if (set === undefined) {
              set = new Set();
              listeners.set(event, set);
            }
            set.add(fn);
            return () => {
              set.delete(fn);
            };
          },
          send: (method, params) => {
            if (method === "Target.getTargets") {
              return Promise.resolve({
                targetInfos: [{ targetId: "t-1", type: "page" }],
              });
            }
            if (method === "Target.attachToTarget") {
              return Promise.resolve({ sessionId: "sid-guard-1" });
            }
            if (method === "Fetch.failRequest") {
              failedRequests.push(params);
            }
            return Promise.resolve({});
          },
        }),
      url: "https://shop.example/cart/1:1",
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toContain("disallowed URL");
    expect(failedRequests).toEqual([
      { errorReason: "BlockedByClient", requestId: "req-private-1" },
    ]);
    expect(clicked).toEqual([]);
  });

  test("CDP Fetch redirect guard fails closed when Fetch.enable rejects, without calling goto", async () => {
    let navigated = false;
    let closed = 0;
    const result = await verifyZeroCookieCheckoutUrl({
      allowLoopback: false,
      expectedItems: ["Sneaker"],
      launch: () =>
        Promise.resolve({
          browser: {
            context: {
              pages: () =>
                Promise.resolve([
                  {
                    evaluate: () => Promise.reject(new Error("must not run")),
                    goto: () => {
                      navigated = true;
                      return Promise.resolve();
                    },
                    title: () => Promise.resolve(""),
                    url: () => "about:blank",
                  },
                ]),
            },
          },
          close: () => {
            closed += 1;
            return Promise.resolve();
          },
          listen: () => () => undefined,
          send: (method) => {
            if (method === "Target.getTargets") {
              return Promise.resolve({
                targetInfos: [{ targetId: "t-1", type: "page" }],
              });
            }
            if (method === "Target.attachToTarget") {
              return Promise.resolve({ sessionId: "sid-fail-1" });
            }
            if (method === "Fetch.enable") {
              return Promise.reject(new Error("CDP Fetch unavailable"));
            }
            return Promise.resolve({});
          },
        }),
      url: "https://shop.example/cart/1:1",
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toContain("CDP Fetch unavailable");
    expect(navigated).toBe(false);
    expect(closed).toBe(1);
  });

  test("always closes disposable browser on navigation error and late timeout", async () => {
    let closedOnError = 0;
    const failed = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      launch: () =>
        Promise.resolve({
          browser: {
            context: {
              pages: () =>
                Promise.resolve([
                  {
                    evaluate: () => Promise.reject(new Error("boom")),
                    goto: () => Promise.reject(new Error("net::ERR_FAILED")),
                    title: () => Promise.resolve(""),
                    url: () => `${baseUrl}/cart/1:1`,
                  },
                ]),
            },
          },
          close: () => {
            closedOnError += 1;
            return Promise.resolve();
          },
        }),
      url: `${baseUrl}/cart/1:1`,
    });
    expect(failed.ok).toBe(false);
    expect(closedOnError).toBe(1);

    const lateClosed = Promise.withResolvers<string>();
    const launched = Promise.withResolvers<VerifyCheckoutBrowser>();
    const timedOut = await verifyZeroCookieCheckoutUrl({
      allowLoopback: true,
      launch: () => launched.promise,
      limitMs: 20,
      url: `${baseUrl}/cart/1:1`,
    });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.reason).toContain("timed out");
    launched.resolve({
      browser: { context: { pages: () => Promise.resolve([]) } },
      close: () => {
        lateClosed.resolve("closed");
        return Promise.resolve();
      },
    });
    expect(await lateClosed.promise).toBe("closed");
  });
});
