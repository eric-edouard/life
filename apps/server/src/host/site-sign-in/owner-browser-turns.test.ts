import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Context, Next } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { MIN } from "../../core/clock";
import * as logModule from "../../core/log";
import * as signInReady from "../../memory/asks/sign-in-ready";
import {
  answerRequestForOwner,
  recordDoneSeenIfOpen,
} from "../../memory/needs-owner/answer-owner-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import * as macLink from "../connector/mac-link";
import type { Admitted } from "../http/auth";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import { undoOf } from "../owner-requests/answer-undo";
import * as pageView from "../platform/browser-page-view";
import type { BrowserTurnAction, BrowserView } from "../platform/browser-view";
import * as browserView from "../platform/browser-view";
import * as cardField from "../platform/card-field";

// Unified owner browser-turn lifecycle tests: public page CAPTCHAs, registered turns (sign-in CAPTCHAs),
// one-way full-page hand-overs (`mode: "page"`), shared per-card locking & queue, drag/press/page actions,
// `POST /browser-turn` + `POST /browser-turn/card` validation & scrubbing, and failure/withdrawal rules.

let shows: "broken" | "captcha" | "none" = "captcha";
let pageMode: "broken" | "closed" | "live" = "live";
let pageViewHost = "shop.example";
let pageIsPopup = false;
let during: () => Promise<void> = () => Promise.resolve();
let lastAction: BrowserTurnAction | undefined;
let cardFillShouldThrow: string | undefined;
const VIEW: BrowserView = {
  generation: "now",
  height: 78,
  picture: "aGk=",
  width: 304,
};
const nothing = (): Promise<void> => Promise.resolve();

void mock.module("../platform/browser-view", () => ({
  ...browserView,
  isCaptchaFocused: () => Promise.resolve(shows === "captcha"),
  lookAtCaptchaView: async (_page: unknown, action?: BrowserTurnAction) => {
    lastAction = action;
    await during();
    if (shows === "broken") {
      throw new Error("Chrome closed");
    }
    let applied: browserView.BrowserTurnApplied | undefined;
    if (action !== undefined) {
      if (action.generation === "now") {
        shows = "none";
        applied = "sent";
      } else {
        applied = "stale";
      }
    }
    return {
      ...(applied === undefined ? {} : { applied }),
      ...(shows === "captcha" ? { view: VIEW } : {}),
    };
  },
  shapeForCaptcha: nothing,
  unshapeForCaptcha: nothing,
}));

void mock.module("../platform/browser-page-view", () => ({
  ...pageView,
  lookAtPageView: async (
    _browser: unknown,
    state: pageView.PageTurnState,
    action: BrowserTurnAction | undefined,
    viewport: browserView.BrowserViewport | undefined,
    canFillCard: boolean
  ) => {
    lastAction = action;
    await during();
    if (pageMode === "broken") {
      throw new Error("Chrome crashed");
    }
    if (pageMode === "closed") {
      state.isPopup = false;
      return undefined;
    }
    state.isPopup = pageIsPopup;
    return {
      ...(action === undefined ? {} : { applied: "sent" as const }),
      view: {
        canFillCard,
        canGoBack: true,
        generation: "p-1",
        height: viewport?.height ?? 760,
        host: pageViewHost,
        isPopup: pageIsPopup,
        isSecure: true,
        picture: "cGFnZQ==",
        url: `https://${pageViewHost}/checkout`,
        width: viewport?.width ?? 400,
      },
    };
  },
}));

void mock.module("../platform/card-field", () => ({
  ...cardField,
  typeCard: (
    _send: unknown,
    parts: cardField.CardPart[],
    mayGoOn: () => boolean
  ) => {
    if (!mayGoOn()) {
      return Promise.reject(new Error("he left the screen"));
    }
    if (cardFillShouldThrow !== undefined) {
      return Promise.reject(new Error(cardFillShouldThrow));
    }
    return Promise.resolve(parts.map((p) => p.part));
  },
  typeTapped: (
    _send: unknown,
    parts: cardField.CardPart[],
    mayGoOn: () => boolean
  ) => {
    if (!mayGoOn()) {
      return Promise.reject(new Error("he left the screen"));
    }
    if (cardFillShouldThrow !== undefined) {
      return Promise.reject(new Error(cardFillShouldThrow));
    }
    return Promise.resolve(parts.map((p) => p.part));
  },
}));

const {
  closeBrowserSessions,
  closeOwnerBrowser,
  isBrowserOpen,
  isBrowserPopupOpen,
  releaseOwnerBrowser,
} = await import("../platform/browser-sessions");
const {
  closeLeftBrowserTurns,
  fillBrowserTurnCard,
  handleBrowserTurn,
  registerBrowserTurn,
  runPublicBrowserUse,
  unregisterBrowserTurn,
  withCardTurnLock,
} = await import("./owner-browser-turns");
const { browserTurnRoutes } = await import("../http/browser-turn-routes");

const TREE = "[1-1] RootWebArea\n  [1-2] button: Search\n  [1-3] div: Check";
const page = {
  click: nothing,
  evaluate: () => Promise.resolve({ document: 1, isLoaded: true }),
  goto: nothing,
  keyPress: nothing,
  locator: () => ({ click: nothing }),
  pageId: "page-1",
  snapshot: () =>
    Promise.resolve({
      formattedTree: `${TREE}\n    [2-4] checkbox: I am human`,
      urlMap: {
        "1-1": "https://example.com/",
        "2-1": "https://www.google.com/recaptcha/api2/anchor",
      },
      xpathMap: {
        "1-1": "/",
        "1-2": "/html[1]/button[1]",
        "1-3": "/html[1]/div[1]",
        "2-1": "/html[1]/div[1]/iframe[1]",
        "2-4": "/html[1]/div[1]/iframe[1]/html[1]/div[1]",
      },
    }),
  title: () => Promise.resolve("Example"),
  url: () => "https://example.com/hours",
};
const launch = z
  .custom<NonNullable<Parameters<typeof runPublicBrowserUse>[1]>>()
  .parse(() =>
    Promise.resolve({
      answerDialog: nothing,
      browser: {
        context: {
          activePage: () => Promise.resolve(page),
          pages: () => Promise.resolve([page]),
        },
      },
      close: nothing,
      listen: () => () => undefined,
      pendingDialog: () => undefined,
      send: (method: string) => {
        if (method === "Target.attachToTarget") {
          return Promise.resolve({ sessionId: "s" });
        }
        if (method === "Page.getNavigationHistory") {
          return Promise.resolve({
            currentIndex: 0,
            entries: [{ id: 1, url: `https://${pageViewHost}/checkout` }],
          });
        }
        if (method === "Page.getFrameTree") {
          return Promise.resolve({ frameTree: { frame: { id: "main" } } });
        }
        if (method === "Page.createIsolatedWorld") {
          return Promise.resolve({ executionContextId: 1 });
        }
        if (method === "Runtime.evaluate") {
          return Promise.resolve({ result: { value: null } });
        }
        if (method === "Target.getTargets") {
          return Promise.resolve({ targetInfos: [] });
        }
        if (method === "Storage.getCookies") {
          return Promise.resolve({
            cookies: [
              {
                domain: "example.com",
                httpOnly: true,
                name: "guest_cart",
                path: "/",
                secure: true,
                value: "cart_tok_99",
              },
            ],
          });
        }
        if (method === "Page.captureScreenshot") {
          return Promise.resolve({ data: "cGFnZQ==" });
        }
        return Promise.resolve({ sessionId: "s" });
      },
      takeDialogs: () => [],
      takeOverDialogs: () => undefined,
    })
  );

const wordsOf = async (
  use: Parameters<typeof runPublicBrowserUse>[0]
): Promise<string> => {
  const answer = await runPublicBrowserUse(use, launch);
  return "text" in answer ? answer.text : "";
};
const started = async (): Promise<string> =>
  /session: (\S+)/u.exec(
    await wordsOf({ kind: "start", url: "https://example.com/" })
  )?.[1] ?? "";

const asked = async (
  browser: string,
  {
    assignment = "asg_made_up",
    checkoutUrl,
    inAppCheckout,
    minutes = 29,
    mode = "captcha",
    others = [] as { kind: "link"; url: string }[],
    site = "example.com",
  }: {
    assignment?: string;
    checkoutUrl?: string;
    inAppCheckout?: true;
    minutes?: number;
    mode?: "captcha" | "page";
    others?: { kind: "link"; url: string }[];
    site?: string;
  } = {}
): Promise<string> => {
  const { id } = await submitOwnerRequest(
    "planner",
    {
      ask: mode === "captcha" ? "Solve the CAPTCHA" : "Pay at checkout",
      context: "Life is helping you on this site.",
      deadline: new Date(Date.now() + minutes * MIN).toISOString(),
      needs: [
        {
          browser,
          ...(checkoutUrl === undefined ? {} : { checkoutUrl }),
          ...(inAppCheckout === true ? { inAppCheckout: true } : {}),
          kind: "browser",
          mode,
          site,
        },
        ...others,
      ],
      onSilence: null,
      options:
        mode === "captcha"
          ? [{ id: "skip", label: "Skip this site" }]
          : [
              { id: "paid", label: "I paid" },
              { icon: "no" as const, id: "no", label: "Didn't pay" },
            ],
      question:
        mode === "captcha"
          ? "Solve it so Life can read the opening hours?"
          : "Pay €24.50 to example.com?",
      title:
        mode === "captcha"
          ? "example.com is showing a CAPTCHA"
          : "Checkout on example.com",
    },
    undefined,
    undefined,
    assignment === "" ? {} : { assignment }
  );
  return id;
};
const lookAt = async (ref: string, action?: BrowserTurnAction) =>
  await handleBrowserTurn({
    action,
    cardVersion: (await readOpenRequestForOwner(ref)).cardVersion,
    ref,
  });

const routeApp = (extra: Record<string, unknown>): Hono<Admitted> =>
  new Hono<Admitted>()
    .use(async (c: Context<Admitted>, next: Next) => {
      const auth: AuthInfo = {
        clientId: "app",
        extra,
        scopes: [],
        token: "made-up",
      };
      c.set("auth", auth);
      return await next();
    })
    .route("/", browserTurnRoutes());

beforeEach(() => {
  shows = "captcha";
  pageMode = "live";
  pageViewHost = "shop.example";
  pageIsPopup = false;
  during = nothing;
  lastAction = undefined;
  cardFillShouldThrow = undefined;
  rmSync(OWNER_REQUESTS, { force: true });
});
afterEach(async () => {
  await closeBrowserSessions();
  rmSync(OWNER_REQUESTS, { force: true });
});

test("no agent's click or key reaches a CAPTCHA, nor the click of what holds it; the rest of the page is its own", async () => {
  const id = await started();
  for (const ref of ["2-4", "1-3"]) {
    await expect(wordsOf({ id, kind: "click", ref })).rejects.toThrow(
      "owner's to solve"
    );
  }
  await expect(wordsOf({ id, key: "Space", kind: "press" })).rejects.toThrow(
    "owner's to solve"
  );
  expect(await wordsOf({ id, key: "Tab", kind: "press" })).toContain("Search");
  expect(await wordsOf({ id, kind: "click", ref: "1-2" })).toContain("Search");
});

test("a page with no CAPTCHA is not held for him", async () => {
  const id = await started();
  shows = "none";
  await expect(wordsOf({ id, kind: "captcha" })).rejects.toThrow("no CAPTCHA");
  expect(await wordsOf({ id, kind: "look" })).toContain("Search");
});

test("held for CAPTCHA, press or drag solves it, records doneSeen, and returns browser to agent; non-CAPTCHA actions refused", async () => {
  const id = await started();
  expect(await wordsOf({ id, kind: "captcha" })).toContain(
    JSON.stringify({
      browser: id,
      kind: "browser",
      mode: "captcha",
      site: "example.com",
    })
  );
  const ref = await asked(id);
  for (const use of [
    { id, kind: "look" },
    { id, kind: "screenshot" },
    { id, kind: "captcha" },
    { id, kind: "goto", url: "https://example.com/" },
  ] as const) {
    await expect(wordsOf(use)).rejects.toThrow("owner has this browser");
  }
  // Scope: captcha strictly refuses text, key, scroll, select, dialog, back, closeTab.
  for (const disallowed of [
    { generation: "now", kind: "text", text: "hi" } as const,
    { generation: "now", key: "Enter", kind: "key" } as const,
    { dx: 0, dy: 80, generation: "now", kind: "scroll", x: 10, y: 10 } as const,
    { generation: "now", index: 0, kind: "select" } as const,
    { accept: true, generation: "now", kind: "dialog" } as const,
    { generation: "now", kind: "back" } as const,
    { generation: "now", kind: "closeTab" } as const,
  ]) {
    await expect(lookAt(ref, disallowed)).rejects.toThrow(
      "not allowed on a CAPTCHA"
    );
  }
  expect(await lookAt(ref)).toMatchObject({ outcome: "waiting", view: VIEW });
  const { cardVersion } = await readOpenRequestForOwner(ref);
  const drag: BrowserTurnAction = {
    fromX: 12,
    fromY: 20,
    generation: "now",
    kind: "drag",
    toX: 220,
    toY: 20,
  };
  expect(await lookAt(ref, drag)).toMatchObject({ outcome: "solved" });
  expect(lastAction).toEqual(drag);
  const card = readSubmittedRequestById(ref);
  expect([card?.doneSeen?.state, card?.answer]).toEqual(["seen", undefined]);
  expect(await handleBrowserTurn({ cardVersion, ref })).toMatchObject({
    outcome: "solved",
  });
  expect(await wordsOf({ id, kind: "look" })).toContain("Search");
});

test("dead CAPTCHA browsers withdraw their cards; dead mode: page checkout cards stay open so payment answers are never lost", async () => {
  const broken = await started();
  await wordsOf({ id: broken, kind: "captcha" });
  const captchaCard = await asked(broken, { mode: "captcha" });
  shows = "broken";
  await expect(lookAt(captchaCard)).rejects.toThrow("timed out");

  const deadCaptcha = await asked("web_0123456789abcdef", { mode: "captcha" });
  const deadCheckout = await asked("web_fedcba9876543210", { mode: "page" });
  await closeLeftBrowserTurns();

  for (const ref of [captchaCard, deadCaptcha]) {
    const card = readSubmittedRequestById(ref);
    expect([card?.withdrawn?.why, card?.doneSeen]).toEqual([
      "the browser that showed the CAPTCHA closed",
      undefined,
    ]);
  }
  // Critical safety invariant: a dead checkout browser NEVER withdraws its payment card.
  const checkoutCard = readSubmittedRequestById(deadCheckout);
  expect(checkoutCard?.withdrawn).toBeUndefined();
  expect(await lookAt(deadCheckout)).toMatchObject({ outcome: "closed" });
  expect(readSubmittedRequestById(deadCheckout)?.withdrawn).toBeUndefined();
});

test("a look still on its way when another device solved it says solved, and leaves the agent its browser", async () => {
  const id = await started();
  await wordsOf({ id, kind: "captcha" });
  const ref = await asked(id);
  during = async () => {
    during = nothing;
    expect(await lookAt(ref)).toEqual({ outcome: "waiting", why: "" });
    await recordDoneSeenIfOpen(ref, { state: "seen" }, new Date());
    await releaseOwnerBrowser(id);
    shows = "broken";
  };
  expect(await lookAt(ref)).toMatchObject({ outcome: "solved" });
  expect(await wordsOf({ id, kind: "look" })).toContain("Search");
});

test("past its deadline a CAPTCHA card is withdrawn and the browser is the agent's again", async () => {
  const id = await started();
  await wordsOf({ id, kind: "captcha" });
  const ref = await asked(id, { minutes: 0.01 });
  await Bun.sleep(700);
  expect(await wordsOf({ id, kind: "look" })).toContain("Search");
  expect(readSubmittedRequestById(ref)?.withdrawn?.why).toBe(
    "the CAPTCHA was not solved in time"
  );
});

test("a browser card has no Undo (browser returned or destroyed)", async () => {
  for (const mode of ["captcha", "page"] as const) {
    const card = readSubmittedRequestById(
      await asked("web_0123456789abcdef", { mode })
    );
    if (card === undefined) {
      throw new Error("The card is not stored.");
    }
    const answer = {
      at: card.at,
      id: card.id,
      kind: "answered" as const,
      options: [mode === "captcha" ? "skip" : "paid"],
      schemaVersion: 3 as const,
      via: "connector" as const,
    };
    expect(undoOf({ ...card, answer, state: "answered" })).toBeNull();
  }
});

test("only a worker asks one, 30 minutes at most, and initialSite matches while redirects report live host", async () => {
  const id = await started();
  await wordsOf({ id, kind: "hand" });
  await expect(asked(id, { assignment: "", mode: "page" })).rejects.toThrow(
    "a worker's"
  );
  await expect(asked(id, { minutes: 40, mode: "page" })).rejects.toThrow(
    "30 minutes ahead"
  );
  // Handed-over browser locks agent out forever (except close).
  for (const use of [
    { id, kind: "look" },
    { id, kind: "screenshot" },
    { id, kind: "goto", url: "https://example.com/" },
  ] as const) {
    await expect(wordsOf(use)).rejects.toThrow("owner has this browser");
  }
  const wrongSite = await asked(id, { mode: "page", site: "other.example" });
  await expect(lookAt(wrongSite)).rejects.toThrow("another site");

  // Redirect to Stripe/3DS host passes initialSite check and reports live host + popup state.
  const ref = await asked(id, { mode: "page", site: "example.com" });
  pageViewHost = "checkout.stripe.com";
  pageIsPopup = true;
  const view = await handleBrowserTurn({
    canFillCard: true,
    cardVersion: (await readOpenRequestForOwner(ref)).cardVersion,
    ref,
    viewport: { height: 780, width: 390 },
  });
  expect(view).toMatchObject({
    outcome: "waiting",
    view: {
      canFillCard: true,
      host: "checkout.stripe.com",
      isPopup: true,
      isSecure: true,
    },
  });
  expect(isBrowserPopupOpen(id)).toBe(true);
  // Closing browser wipes it without withdrawing the open payment card.
  await closeOwnerBrowser(id);
  expect(isBrowserOpen(id)).toBe(false);
  expect(readSubmittedRequestById(ref)?.withdrawn).toBeUndefined();
});

test("fillBrowserTurnCard fills only open mode: page cards and scrubs every card secret from errors", async () => {
  const id = await started();
  await wordsOf({ id, kind: "hand" });
  const ref = await asked(id, { mode: "page", site: "example.com" });
  const { cardVersion } = await readOpenRequestForOwner(ref);

  const filled = await fillBrowserTurnCard({
    cardVersion,
    isTapped: false,
    mayGoOn: () => true,
    parts: [
      { part: "number", value: "4242424242424242" },
      { part: "expiry", value: "08/29" },
    ],
    ref,
  });
  expect(filled).toEqual(["number", "expiry"]);

  // Any error containing card digits must be scrubbed completely.
  cardFillShouldThrow = "failed typing 4242424242424242 / 08/29 into field";
  await expect(
    fillBrowserTurnCard({
      cardVersion,
      isTapped: false,
      mayGoOn: () => true,
      parts: [
        { part: "number", value: "4242424242424242" },
        { part: "expiry", value: "08/29" },
      ],
      ref,
    })
  ).rejects.toThrow("failed typing [redacted] / [redacted] into field");
});

test("registered turns share the per-card lock and enforce readiness checks (e.g. 1Password disconnect)", async () => {
  const { id } = await submitOwnerRequest(
    "planner",
    {
      ask: "Sign in",
      context: "Needs sign-in",
      deadline: new Date(Date.now() + 20 * MIN).toISOString(),
      onSilence: null,
      options: [
        { id: "ok", label: "Continue" },
        { id: "no", label: "Cancel" },
      ],
      question: "Continue?",
      title: "Sign in",
    },
    undefined,
    undefined,
    { assignment: "asg_made_up" }
  );
  const { cardVersion } = await readOpenRequestForOwner(id);
  let disconnected = false;
  let closedCount = 0;
  registerBrowserTurn(id, {
    cardVersion,
    checkReady: () =>
      disconnected ? "1Password was disconnected." : undefined,
    onCardClosed: () => {
      closedCount += 1;
      return Promise.resolve();
    },
    run: () => Promise.resolve({ outcome: "waiting", view: VIEW, why: "" }),
  });

  await withCardTurnLock(id, "busy", async () => {
    expect(await handleBrowserTurn({ cardVersion, ref: id })).toEqual({
      outcome: "waiting",
      why: "",
    });
  });

  disconnected = true;
  await expect(handleBrowserTurn({ cardVersion, ref: id })).rejects.toThrow(
    "1Password was disconnected."
  );
  expect(closedCount).toBe(1);
  unregisterBrowserTurn(id);
});

test("POST /browser-turn and POST /browser-turn/card enforce auth, Mac link, strict schemas, and body limits", async () => {
  const phone = routeApp({ phone: true });
  const macApp = routeApp({ macApp: true });
  const agent = routeApp({ agent: "planner" });
  const satellite = routeApp({ satellite: true });

  const post = (app: Hono<Admitted>, path: string, body: string) =>
    app.request(path, { body, method: "POST" });

  expect(
    (
      await post(
        agent,
        "/browser-turn",
        JSON.stringify({ cardVersion: "v1", ref: "dec_1" })
      )
    ).status
  ).toBe(403);
  expect(
    (
      await post(
        satellite,
        "/browser-turn",
        JSON.stringify({ cardVersion: "v1", ref: "dec_1" })
      )
    ).status
  ).toBe(403);
  expect(
    (
      await post(
        macApp,
        "/browser-turn",
        JSON.stringify({ cardVersion: "v1", ref: "dec_1" })
      )
    ).status
  ).toBe(409);

  // Rejects invalid key, NUL text, non-finite coords, unknown fields, and >8 KiB bodies on /browser-turn.
  for (const bad of [
    {
      action: { generation: "g", key: "Meta", kind: "key" },
      cardVersion: "v1",
      ref: "dec_1",
    },
    {
      action: { generation: "g", kind: "text", text: "hi\u0000there" },
      cardVersion: "v1",
      ref: "dec_1",
    },
    {
      action: { generation: "g", kind: "press", x: "10", y: 10 },
      cardVersion: "v1",
      ref: "dec_1",
    },
    { cardVersion: "v1", extra: true, ref: "dec_1" },
  ]) {
    expect(
      (await post(phone, "/browser-turn", JSON.stringify(bad))).status
    ).toBe(400);
  }
  expect((await post(phone, "/browser-turn", "x".repeat(9000))).status).toBe(
    413
  );

  // POST /browser-turn/card refuses Mac app, agent, satellite, and phone NOT over Mac link (403).
  const cardPayload = JSON.stringify({
    cardVersion: "v1",
    parts: [{ part: "number", value: "4242424242424242" }],
    ref: "dec_1",
  });
  for (const app of [macApp, agent, satellite, phone]) {
    expect((await post(app, "/browser-turn/card", cardPayload)).status).toBe(
      403
    );
  }
});

test("GET /browser-turn/stream enforces phoneOrMac auth, strict query validation, stale cardVersion refusal, revocation, and agent lockout", async () => {
  let paired = true;
  const streamApp = (
    extra: Record<string, unknown>,
    expiresAt?: number
  ): Hono<Admitted> => {
    const app = new Hono<Admitted>();
    app.use("*", (c, next) => {
      c.set("auth", {
        clientId: "test-client",
        ...(expiresAt === undefined ? {} : { expiresAt }),
        extra,
        scopes: ["life:read"],
        token: "test-token",
      });
      return next();
    });
    return app.route("/", browserTurnRoutes({ isPaired: () => paired }));
  };
  const phone = streamApp({ phone: true });
  const macApp = streamApp({ macApp: true });
  const expiredPhone = streamApp(
    { phone: true },
    Math.floor(Date.now() / 1000) - 10
  );
  const agent = streamApp({ agent: "planner" });
  const satellite = streamApp({ satellite: true });

  const get = (app: Hono<Admitted>, qs: string, signal?: AbortSignal) =>
    app.request(`/browser-turn/stream${qs}`, { method: "GET", signal });

  // Strict auth: agents and satellites refused (403).
  expect((await get(agent, "?ref=dec_1&cardVersion=v1")).status).toBe(403);
  expect((await get(satellite, "?ref=dec_1&cardVersion=v1")).status).toBe(403);

  // Strict query validation: missing fields, out-of-range dimensions, non-numeric dims, extra keys -> 400.
  for (const badQs of [
    "",
    "?ref=dec_1",
    "?cardVersion=v1",
    "?ref=dec_1&cardVersion=v1&width=279",
    "?ref=dec_1&cardVersion=v1&width=801",
    "?ref=dec_1&cardVersion=v1&height=319",
    "?ref=dec_1&cardVersion=v1&height=1601",
    "?ref=dec_1&cardVersion=v1&width=abc",
    "?ref=dec_1&cardVersion=v1&extra=1",
  ]) {
    expect((await get(phone, badQs)).status).toBe(400);
  }

  // Open a real mode: page browser turn and test stale cardVersion (409) vs live stream (200) + agent lockout intact.
  const id = await started();
  await wordsOf({ id, kind: "hand" });
  const ref = await asked(id, { mode: "page", site: "example.com" });
  const { cardVersion } = await readOpenRequestForOwner(ref);

  expect(
    (await get(phone, `?ref=${ref}&cardVersion=stale_version`)).status
  ).toBe(409);

  // CAPTCHA cards are not page streams -> 409.
  const captchaId = await started();
  await wordsOf({ id: captchaId, kind: "captcha" });
  const captchaRef = await asked(captchaId, { mode: "captcha" });
  const captchaVer = (await readOpenRequestForOwner(captchaRef)).cardVersion;
  expect(
    (await get(phone, `?ref=${captchaRef}&cardVersion=${captchaVer}`)).status
  ).toBe(409);

  // Expired token or revoked client is refused immediately (409).
  expect(
    (
      await get(
        expiredPhone,
        `?ref=${ref}&cardVersion=${encodeURIComponent(cardVersion)}`
      )
    ).status
  ).toBe(409);
  paired = false;
  expect(
    (
      await get(
        phone,
        `?ref=${ref}&cardVersion=${encodeURIComponent(cardVersion)}`
      )
    ).status
  ).toBe(409);
  paired = true;

  // Valid stream on Mac app & phone returns 200 application/octet-stream with STATE frame and preserves agent lockout.
  const ac = new AbortController();
  const res = await get(
    macApp,
    `?ref=${ref}&cardVersion=${encodeURIComponent(cardVersion)}&width=400&height=760`,
    ac.signal
  );
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/octet-stream");
  expect(res.headers.get("cache-control")).toBe("no-store");

  const reader = res.body?.getReader();
  const firstChunk = await reader?.read();
  expect(firstChunk?.done).toBe(false);
  const firstBuf = Buffer.from(firstChunk?.value ?? new Uint8Array());
  expect(firstBuf.readUInt32BE(0)).toBe(firstBuf.length - 4);
  expect(firstBuf[4]).toBe(1); // STATE frame
  expect(JSON.parse(firstBuf.subarray(5).toString("utf8"))).toMatchObject({
    canFillCard: false,
    host: "shop.example",
    width: 400,
  });

  // Agent remains completely locked out while stream is open.
  for (const use of [
    { id, kind: "look" },
    { id, kind: "screenshot" },
    { id, kind: "goto", url: "https://example.com/" },
  ] as const) {
    await expect(wordsOf(use)).rejects.toThrow("owner has this browser");
  }

  ac.abort();
  await reader?.cancel();
});

test("handed-over purchase cards serve POST /browser-turn and POST /browser-turn/card for their exact version, including worker hand-over and non-default ports", async () => {
  const startPort = async (url: string, assignment?: string) => {
    const portLaunch = z
      .custom<NonNullable<Parameters<typeof runPublicBrowserUse>[1]>>()
      .parse(() =>
        Promise.resolve({
          answerDialog: nothing,
          browser: {
            context: {
              activePage: () =>
                Promise.resolve({
                  evaluate: () =>
                    Promise.resolve({ document: 1, isLoaded: true }),
                  goto: nothing,
                  pageId: "page-1",
                  snapshot: () =>
                    Promise.resolve({
                      formattedTree: "[0-1] button: Pay",
                      urlMap: { "0-1": url },
                      xpathMap: { "0-1": "/html/body/button" },
                    }),
                  title: () => Promise.resolve("Checkout"),
                  url: () => url,
                }),
              pages: () => Promise.resolve([]),
            },
          },
          close: nothing,
          pendingDialog: () => undefined,
          send: () => Promise.resolve({}),
          takeDialogs: () => [],
          takeOverDialogs: () => undefined,
        })
      );
    const start = await runPublicBrowserUse(
      { kind: "start", url },
      portLaunch,
      undefined,
      assignment
    );
    const id = /session: (\S+)/u.exec("text" in start ? start.text : "")?.[1];
    if (id === undefined) throw new Error("missing session id");
    return id;
  };
  // 1. Worker manual `life browser hand` durably records `purchase-handed` and blocks repeat purchases at that seller.
  const workerId = await startPort(
    "https://manual.example/checkout",
    "asg_made_up"
  );
  await runPublicBrowserUse(
    { id: workerId, kind: "hand" },
    undefined,
    undefined,
    "asg_made_up"
  );
  await expect(
    submitOwnerRequest(
      "agent_service",
      {
        ask: "Pay €12.30 to manual.example for Pencil?",
        context: "Checkout ready",
        deadline: new Date(Date.now() + 9 * MIN).toISOString(),
        needs: [
          {
            amount: 1230,
            browser: workerId,
            button: "0-2",
            checkout: {
              address: "https://manual.example/checkout",
              amounts: ["€12.30"],
              button: "Pay €12.30",
              document: 1,
              orderLine: "Pencil €12.30",
              path: "/html/body/button",
              picture: "aGk=",
              rowPath: "/html/body/li",
              seller: "manual.example",
            },
            currency: "EUR",
            item: "Pencil",
            kind: "purchase",
            quantity: "1",
            row: "0-1",
            total: "€12.30",
          },
        ],
        onSilence: null,
        options: [
          { id: "pay", label: "Pay", pays: true },
          { icon: "drop", id: "no", label: "Cancel" },
        ],
        question: "Pay €12.30 to manual.example for Pencil?",
        title: "Buy Pencil",
      },
      undefined,
      undefined,
      {
        assignment: "asg_made_up",
        claim: (_s, _m, _id, _r, write) => write({ assignment: "asg_made_up" }),
        purchaseWorker: true,
      }
    )
  ).rejects.toThrow(workerId);

  // 2. A purchase card handed over from `POST /purchase` on a non-default port works on `/browser-turn` and `/browser-turn/card`.
  const id = await startPort("https://example.com:8443/checkout");
  await wordsOf({ id, kind: "hand" });
  const { id: ref } = await submitOwnerRequest(
    "agent_service",
    {
      ask: "Pay €12.30 to example.com for Pencil?",
      context: "Checkout ready",
      deadline: new Date(Date.now() + 9 * MIN).toISOString(),
      needs: [
        {
          amount: 1230,
          browser: id,
          button: "0-2",
          checkout: {
            address: "https://example.com/checkout",
            amounts: ["€12.30"],
            button: "Pay €12.30",
            document: 1,
            orderLine: "Pencil €12.30",
            path: "/html/body/button",
            picture: "aGk=",
            rowPath: "/html/body/li",
            seller: "example.com",
          },
          currency: "EUR",
          item: "Pencil",
          kind: "purchase",
          quantity: "1",
          row: "0-1",
          total: "€12.30",
        },
      ],
      onSilence: null,
      options: [
        { id: "pay", label: "Pay", pays: true },
        { icon: "drop", id: "no", label: "Cancel" },
      ],
      question: "Pay €12.30 to example.com for Pencil?",
      title: "Buy Pencil",
    },
    undefined,
    undefined,
    {
      assignment: "asg_made_up",
      claim: (_s, _m, _id, _r, write) => write({ assignment: "asg_made_up" }),
      purchaseWorker: true,
    }
  );
  const openCard = await readOpenRequestForOwner(ref);
  await answerRequestForOwner(
    openCard,
    { cardVersion: openCard.cardVersion, options: ["pay"] },
    "connector",
    {
      purchase: {
        assignment: "asg_made_up",
        browser: id,
        kind: "hand",
        seller: "example.com",
      },
    }
  );
  await expect(
    handleBrowserTurn({ cardVersion: "wrong-version", ref })
  ).rejects.toThrow("changed");
  const view = await handleBrowserTurn({
    canFillCard: true,
    cardVersion: openCard.cardVersion,
    ref,
  });
  expect(view.outcome).toBe("waiting");
  const filled = await fillBrowserTurnCard({
    cardVersion: openCard.cardVersion,
    isTapped: false,
    mayGoOn: () => true,
    parts: [{ part: "number", value: "4242424242424242" }],
    ref,
  });
  expect(filled).toEqual(["number"]);
});

test("registered sign-in CAPTCHA queues a tap behind an in-flight poll instead of dropping it", async () => {
  const { id: ref } = await submitOwnerRequest(
    "planner",
    {
      ask: "Sign in",
      context: "Sign in to example.com",
      deadline: new Date(Date.now() + 20 * MIN).toISOString(),
      onSilence: null,
      options: [
        { id: "ok", label: "Continue" },
        { id: "no", label: "Cancel" },
      ],
      question: "Sign in to example.com?",
      title: "Sign in to example.com",
    },
    undefined,
    undefined,
    { assignment: "asg_made_up" }
  );
  const { cardVersion } = await readOpenRequestForOwner(ref);
  let releasePoll!: () => void;
  const pollStarted = new Promise<void>((resolve) => {
    const gate = new Promise<void>((done) => {
      releasePoll = done;
    });
    const seen: (BrowserTurnAction | undefined)[] = [];
    registerBrowserTurn(ref, {
      cardVersion,
      onCardClosed: nothing,
      run: async (action) => {
        seen.push(action);
        if (action === undefined) {
          resolve();
          await gate;
          return { outcome: "waiting", view: VIEW, why: "" };
        }
        return { applied: "sent", outcome: "waiting", view: VIEW, why: "" };
      },
    });
  });

  const poll = handleBrowserTurn({ cardVersion, ref });
  await pollStarted;
  // A second read-only poll bounces immediately while the first poll runs.
  const overlappingPoll = await handleBrowserTurn({ cardVersion, ref });
  expect(overlappingPoll.outcome).toBe("waiting");
  expect(overlappingPoll.applied).toBeUndefined();
  // A real tap waits cleanly in the queue and executes once the cancelled poll releases.
  const tap = handleBrowserTurn({
    action: { generation: "now", kind: "press", x: 10, y: 10 },
    cardVersion,
    ref,
  });
  releasePoll();
  const [pollRes, tapRes] = await Promise.all([poll, tap]);
  expect(pollRes.outcome).toBe("waiting");
  expect(tapRes.applied).toBe("sent");
  expect(tapRes.view).toEqual(VIEW);
  unregisterBrowserTurn(ref);
});

test("POST /browser-turn/handoff enforces phone+Mac-link auth, card eligibility, keeps browser held, and emits content-free telemetry", async () => {
  let paired = true;
  const handoffApp = (extra: Record<string, unknown>): Hono<Admitted> =>
    new Hono<Admitted>()
      .use(async (c: Context<Admitted>, next: Next) => {
        c.set("auth", {
          clientId: "phone-client",
          extra,
          scopes: [],
          token: "made-up",
        });
        return await next();
      })
      .route("/", browserTurnRoutes({ isPaired: () => paired }));

  const postHandoff = (app: Hono<Admitted>, body: unknown) =>
    app.request("/browser-turn/handoff", {
      body: typeof body === "string" ? body : JSON.stringify(body),
      method: "POST",
    });

  const linkSpy = spyOn(macLink, "isOverMacLink").mockReturnValue(false);
  const logEvents: { fields?: Record<string, unknown>; kind: string }[] = [];
  const logSpy = spyOn(logModule, "log").mockImplementation((kind, fields) => {
    logEvents.push({ fields, kind });
  });
  try {
    const phone = handoffApp({ phone: true });
    const macApp = handoffApp({ macApp: true });
    const agent = handoffApp({ agent: "planner" });
    const satellite = handoffApp({ satellite: true });
    const generic = handoffApp({});

    // Without Mac link, even phone is refused (403); Mac app, agent, satellite, generic always refused (403).
    for (const app of [phone, macApp, agent, satellite, generic]) {
      expect(
        (await postHandoff(app, { cardVersion: "v1", ref: "dec_1" })).status
      ).toBe(403);
    }

    linkSpy.mockReturnValue(true);
    // Even over Mac link, Mac app / agent / satellite / generic are still refused (403).
    for (const app of [macApp, agent, satellite, generic]) {
      expect(
        (await postHandoff(app, { cardVersion: "v1", ref: "dec_1" })).status
      ).toBe(403);
    }

    // Strict schema + 1024-byte body limit.
    expect(
      (await postHandoff(phone, { cardVersion: "v1", extra: true, ref: "d" }))
        .status
    ).toBe(400);
    expect((await postHandoff(phone, "x".repeat(1200))).status).toBe(413);

    // Prepare an open `inAppCheckout` page card.
    const id = await started();
    await wordsOf({ id, inAppCheckout: true, kind: "hand" });
    const ref = await asked(id, { inAppCheckout: true, mode: "page" });
    const { cardVersion } = await readOpenRequestForOwner(ref);

    // Stale cardVersion -> 409.
    expect(
      (await postHandoff(phone, { cardVersion: "stale", ref })).status
    ).toBe(409);

    // Revoked phone -> 409.
    paired = false;
    expect((await postHandoff(phone, { cardVersion, ref })).status).toBe(409);
    paired = true;

    // Non-eligible cards are rejected (409): plain page without inAppCheckout, checkoutUrl card, CAPTCHA card, signin card, purchase card.
    const plainRef = await asked(id, { mode: "page" });
    const plainVer = (await readOpenRequestForOwner(plainRef)).cardVersion;
    expect(
      (await postHandoff(phone, { cardVersion: plainVer, ref: plainRef }))
        .status
    ).toBe(409);

    const urlRef = await asked(id, {
      checkoutUrl: "https://example.com/cart/1:1",
      mode: "page",
    });
    const urlVer = (await readOpenRequestForOwner(urlRef)).cardVersion;
    expect(
      (await postHandoff(phone, { cardVersion: urlVer, ref: urlRef })).status
    ).toBe(409);

    const captchaId = await started();
    await wordsOf({ id: captchaId, kind: "captcha" });
    const captchaRef = await asked(captchaId, { mode: "captcha" });
    const captchaVer = (await readOpenRequestForOwner(captchaRef)).cardVersion;
    expect(
      (await postHandoff(phone, { cardVersion: captchaVer, ref: captchaRef }))
        .status
    ).toBe(409);

    const signInReadySpy = spyOn(signInReady, "canSignInNow").mockReturnValue(
      true
    );
    let signInRef: string;
    try {
      signInRef = (
        await submitOwnerRequest(
          "planner",
          {
            ask: "Sign in",
            context: "Sign in",
            deadline: new Date(Date.now() + 20 * MIN).toISOString(),
            needs: [{ kind: "signin", url: "https://example.com/login" }],
            onSilence: null,
            options: [
              { id: "in", label: "Sign in", signsIn: true },
              { id: "no", label: "Skip" },
            ],
            question: "Sign in?",
            title: "Sign in",
          },
          undefined,
          undefined,
          { assignment: "asg_made_up" }
        )
      ).id;
    } finally {
      signInReadySpy.mockRestore();
    }
    const signInVer = (await readOpenRequestForOwner(signInRef)).cardVersion;
    expect(
      (await postHandoff(phone, { cardVersion: signInVer, ref: signInRef }))
        .status
    ).toBe(409);

    const { id: purchaseRef } = await submitOwnerRequest(
      "agent_service",
      {
        ask: "Pay €12.30 to example.com for Pencil?",
        context: "Checkout ready",
        deadline: new Date(Date.now() + 9 * MIN).toISOString(),
        needs: [
          {
            amount: 1230,
            browser: id,
            button: "0-2",
            checkout: {
              address: "https://example.com/checkout",
              amounts: ["€12.30"],
              button: "Pay €12.30",
              document: 1,
              orderLine: "Pencil €12.30",
              path: "/html/body/button",
              picture: "aGk=",
              rowPath: "/html/body/li",
              seller: "example.com",
            },
            currency: "EUR",
            item: "Pencil",
            kind: "purchase",
            quantity: "1",
            row: "0-1",
            total: "€12.30",
          },
        ],
        onSilence: null,
        options: [
          { id: "pay", label: "Pay", pays: true },
          { icon: "drop", id: "no", label: "Cancel" },
        ],
        question: "Pay €12.30 to example.com for Pencil?",
        title: "Buy Pencil",
      },
      undefined,
      undefined,
      {
        assignment: "asg_made_up",
        claim: (_s, _m, _id, _r, write) => write({ assignment: "asg_made_up" }),
        purchaseWorker: true,
      }
    );
    const openPurchase = await readOpenRequestForOwner(purchaseRef);
    await answerRequestForOwner(
      openPurchase,
      { cardVersion: openPurchase.cardVersion, options: ["pay"] },
      "connector",
      {
        purchase: {
          assignment: "asg_made_up",
          browser: id,
          kind: "hand",
          seller: "example.com",
        },
      }
    );
    expect(
      (
        await postHandoff(phone, {
          cardVersion: openPurchase.cardVersion,
          ref: purchaseRef,
        })
      ).status
    ).toBe(409);

    // Valid phone + Mac link handoff succeeds with no-store headers, returns URL/host/cookies, keeps browser held.
    logEvents.length = 0;
    const res = await postHandoff(phone, { cardVersion, ref });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body: unknown = await res.json();
    expect(body).toEqual({
      cookies: [
        {
          domain: "example.com",
          httpOnly: true,
          name: "guest_cart",
          path: "/",
          secure: true,
          value: "cart_tok_99",
        },
      ],
      host: "example.com",
      url: "https://example.com/hours",
    });

    // Computer browser stays open & locked out from agents for instant fallback.
    expect(isBrowserOpen(id)).toBe(true);
    await expect(wordsOf({ id, kind: "look" })).rejects.toThrow(
      "owner has this browser"
    );

    // Strictly content-free telemetry logged (no URL, host, or cookies).
    const stepLogs = logEvents.filter((e) => e.kind === "browser-turn.step");
    expect(stepLogs).toHaveLength(1);
    expect(stepLogs[0]?.fields).toMatchObject({
      action: "handoff",
      mode: "page",
      outcome: "waiting",
      shotBytes: 0,
    });
    expect(JSON.stringify(stepLogs)).not.toContain("example.com");
    expect(JSON.stringify(stepLogs)).not.toContain("cart_tok_99");
  } finally {
    linkSpy.mockRestore();
    logSpy.mockRestore();
  }
});
