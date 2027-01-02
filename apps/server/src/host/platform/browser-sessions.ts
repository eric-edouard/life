import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { clock, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone, Refused } from "../../core/refused";
import type { Purchase } from "../../memory/asks/needs";
import { recordHandOver } from "../../memory/owner-requests/owner-request-after-answer";
import type { IsolatedBrowserSession } from "./browser-broker";
import { launchIsolatedBrowser } from "./browser-broker";
import type { PageTurnState } from "./browser-page-view";
import { createPageTurnState, lookAtPageView } from "./browser-page-view";
import type { KeptPage, PageTree } from "./browser-session-acts";
import {
  actOnPage,
  frontPageOf,
  browserRefLineOf,
  readTree,
  viewOfPage,
} from "./browser-session-acts";
import type { BrowserTurnStream } from "./browser-turn-stream";
import { startBrowserTurnStream } from "./browser-turn-stream";
import type { BrowserUse, BrowserUseAnswer } from "./browser-use";
import type {
  BrowserTurnAction,
  BrowserTurnLook,
  BrowserView,
  BrowserViewPage,
  BrowserViewport,
} from "./browser-view";
import {
  isCaptchaAction,
  lookAtCaptchaView,
  shapeForCaptcha,
  unshapeForCaptcha,
} from "./browser-view";
import type { CardPart } from "./card-field";
import { typeCard, typeTapped } from "./card-field";
import { type CheckoutBrowser, readCheckout } from "./checkout";
import type { CheckoutCookie, VerifyCheckoutBrowser } from "./checkout-url";
import {
  readCdpCookies,
  sanitizeCheckoutCookies,
  validateCheckoutUrl,
  verifyCheckoutTiers,
} from "./checkout-url";
import { sellerOf, type ShoppingPages } from "./shopping-pages";

// Life's isolated headless browser (`life browser`): throwaway profile, no sign-in, closed after `IDLE_MS`.
// Owner holds: `captcha` (reversible CAPTCHA solve) and `page` (one-way checkout/3DS hand-over, works while locked).

const IDLE_MS = 5 * MIN;
/** How long a checkout waits for him to approve its card, and so that card's longest deadline. */
const APPROVAL_MS = 10 * MIN;
const MAX_OPEN_BROWSERS = 3;
/** How long the owner has a browser handed to him (`mode: "page"`). */
const HIS_MS = 30 * MIN;
/** How long a page's CAPTCHA waits on him, before the browser is the agent's again. */
const CAPTCHA_MS = 30 * MIN;
const USE_LIMIT_MS = 60 * SECOND;
const VERIFY_READ_LIMIT_MS = 10 * SECOND;
const TIMED_OUT = /timed out/iu;

export interface VerifySessionCheckoutOptions {
  allowLoopback?: boolean;
  launch?: () => Promise<VerifyCheckoutBrowser>;
  limitMs?: number;
  readLimitMs?: number;
  settleMs?: number;
}

export interface OwnerBrowserHandoff {
  cookies: CheckoutCookie[];
  host: string;
  url: string;
}

/** What a session needs of the browser it keeps. */
export type KeptBrowser = Pick<
  IsolatedBrowserSession,
  | "answerDialog"
  | "close"
  | "listen"
  | "pendingDialog"
  | "send"
  | "takeDialogs"
  | "takeOverDialogs"
> &
  Partial<
    Pick<
      IsolatedBrowserSession,
      "guardCheckout" | "localShop" | "resumeDialogs"
    >
  > & {
    browser: {
      context: {
        activePage: () => Promise<KeptPage | undefined>;
        pages: () => Promise<KeptPage[]>;
      };
    };
  };

type Launch = () => Promise<KeptBrowser>;

/** A page held for the owner to act on (`captcha` reversible or `page` one-way). */
type BrowserOwnerHold =
  | (BrowserViewPage & {
      isLooking: boolean;
      mode: "captcha";
      /** When the hold began. */
      since: number;
      /** The site, as its card names it. */
      site: string;
    })
  | {
      activeStream?: BrowserTurnStream | undefined;
      cdpLock: Promise<void>;
      initialSite: string;
      isFillingCard: boolean;
      isLooking: boolean;
      mode: "page";
      pageState: PageTurnState;
      since: number;
    };

const withHoldCdpLock = <T>(
  hold: Extract<BrowserOwnerHold, { mode: "page" }>,
  fn: () => Promise<T>
): Promise<T> => {
  const run = hold.cdpLock.then(fn, fn);
  hold.cdpLock = run.then(
    () => undefined,
    () => undefined
  );
  return run;
};

interface OpenBrowser {
  assignment?: string;
  browser: KeptBrowser;
  earlierTotal?: string;
  idle: ReturnType<typeof setTimeout>;
  isBusy: boolean;
  /** Handed to the owner one-way: never an agent's again. */
  isHis: boolean;
  lastUsedAt: number;
  ownerHold?: BrowserOwnerHold | undefined;
  paying?: boolean;
  shopping?: ShoppingPages;
  /** What the agent last saw. */
  shown?: PageTree;
}
const open = new Map<string, OpenBrowser>();
let starting = 0;

const oldestIdleSessionId = (): string | undefined =>
  [...open]
    .filter(([, s]) => !s.isBusy && !s.isHis && s.ownerHold === undefined)
    .sort(([, a], [, b]) => a.lastUsedAt - b.lastUsedAt)[0]?.[0];

/** Recent reason why a `mode: "page"` browser ended so the phone distinguishes timeout from unexpected close. */
const endedReasons = new Map<string, "closed" | "timedOut">();
const MAX_ENDED_REASONS = 64;

const rememberEnded = (id: string, reason: "closed" | "timedOut"): void => {
  endedReasons.delete(id);
  endedReasons.set(id, reason);
  if (endedReasons.size > MAX_ENDED_REASONS) {
    const oldest = endedReasons.keys().next().value;
    if (oldest !== undefined) {
      endedReasons.delete(oldest);
    }
  }
};

const closeSession = async (
  id: string,
  reason?: "closed" | "timedOut"
): Promise<void> => {
  const session = open.get(id);
  if (session?.ownerHold?.mode === "page") {
    if (reason !== undefined) {
      rememberEnded(id, reason);
    }
    const stream = session.ownerHold.activeStream;
    session.ownerHold.activeStream = undefined;
    const outcome = reason === "timedOut" ? "timedOut" : "closed";
    stream?.close(
      outcome,
      `Checkout ${outcome === "timedOut" ? "timed out" : "closed"}. If you pressed Pay, check your bank before trying again.`
    );
  }
  open.delete(id);
  clearTimeout(session?.idle);
  await session?.browser.close();
};

/** Closes every browser an agent left open: the gateway is about to stop. */
export const closeBrowserSessions = async (): Promise<void> => {
  await Promise.all([...open.keys()].map((id) => closeSession(id)));
  endedReasons.clear();
};

/** Immediately closes a handed-over browser and wipes its throwaway profile (e.g. when its card is answered). */
export const closeOwnerBrowser = async (id: string): Promise<void> => {
  await closeSession(id, "closed");
};

const idleTimerOf = (
  id: string,
  ms = IDLE_MS,
  reason?: "closed" | "timedOut"
): ReturnType<typeof setTimeout> => {
  const timer = setTimeout(() => {
    closeSession(id, reason).catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "browser-sessions.idle" });
    });
  }, ms);
  timer.unref();
  return timer;
};

/**
 * Hands the headless browser over one-way to the owner (`mode: "page"`): works on Mac and Windows, locked or unlocked.
 * From this point on no agent can read or act in it (only close it), and dialogs switch to owner mode.
 */
const handToOwner = async (
  id: string,
  session: OpenBrowser,
  options?: { checkoutUrl?: string; inAppCheckout?: true },
  attempted = false
): Promise<{ text: string }> => {
  const { checkoutUrl, inAppCheckout } = options ?? {};
  if (checkoutUrl !== undefined && inAppCheckout === true) {
    throw notDone("pass either checkoutUrl or inAppCheckout, not both.");
  }
  const page = await frontPageOf(session.browser);
  const url = await page.url();
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("not web");
    }
    host = parsed.host;
  } catch {
    throw notDone(
      "this browser is not on a web page that can be handed to the owner: open the checkout page first."
    );
  }
  let validatedCheckoutUrl: string | undefined;
  if (checkoutUrl !== undefined) {
    try {
      validateCheckoutUrl(checkoutUrl);
      validatedCheckoutUrl = checkoutUrl;
    } catch (error) {
      throw notDone(
        error instanceof Error
          ? error.message
          : "checkoutUrl must be a valid public https URL."
      );
    }
  }
  if (inAppCheckout === true) {
    try {
      validateCheckoutUrl(url);
    } catch (error) {
      throw notDone(
        error instanceof Error
          ? error.message
          : "in-app checkout requires a valid public https URL."
      );
    }
  }
  if (!attempted && session.assignment !== undefined) {
    await recordHandOver(
      {
        assignment: session.assignment,
        browser: id,
        kind: "hand",
        seller: sellerOf(url, session.browser.localShop === true),
      },
      () => open.get(id) === session
    );
  }
  session.shopping?.hand();
  // One-way hand-over: no agent ever reads or acts in this browser again, and JS dialogs wait on the owner.
  session.isHis = true;
  session.browser.takeOverDialogs();
  session.ownerHold = {
    cdpLock: Promise.resolve(),
    initialSite: host,
    isFillingCard: false,
    isLooking: false,
    mode: "page",
    pageState: createPageTurnState(),
    since: clock().getTime(),
  };
  return {
    text: [
      "The owner has this browser now, for 30 minutes (works even while the computer is locked). You can only close it.",
      'Ask the card now, with this need (`fetch("ask/browser")`):',
      JSON.stringify({
        browser: id,
        ...(validatedCheckoutUrl === undefined
          ? {}
          : { checkoutUrl: validatedCheckoutUrl }),
        ...(inAppCheckout === true ? { inAppCheckout: true } : {}),
        kind: "browser",
        mode: "page",
        site: host,
      }),
    ].join("\n"),
  };
};

/** Runs `task` under a short bounded timeout without closing its browser session on failure. */
const withReadTimeout = async <T>(
  task: Promise<T>,
  limitMs: number,
  timeoutMessage: string
): Promise<T> => {
  const limit = new AbortController();
  try {
    return await Promise.race([
      task,
      delay(limitMs, undefined, { signal: limit.signal }).then(() => {
        throw notDone(timeoutMessage);
      }),
    ]);
  } finally {
    limit.abort();
  }
};

/**
 * Exports the current public `https:` URL and sanitized guest cookies of an already-handed `mode: "page"` browser
 * for isolated in-app WebView checkout. Keeps the computer browser held and locked out from agents.
 */
export const exportOwnerBrowserHandoff = async (
  id: string,
  mayGoOn: () => boolean,
  readLimitMs = VERIFY_READ_LIMIT_MS
): Promise<OwnerBrowserHandoff> => {
  if (!mayGoOn()) {
    throw notDone("this device is no longer authorized for checkout handoff.");
  }
  const session = open.get(id);
  if (
    session === undefined ||
    !session.isHis ||
    session.ownerHold?.mode !== "page"
  ) {
    throw notDone("this checkout browser is no longer open.");
  }
  const hold = session.ownerHold;
  const isStillHeld = (): boolean => {
    const current = open.get(id);
    return (
      mayGoOn() &&
      current === session &&
      current.isHis &&
      current.ownerHold === hold
    );
  };
  return await withHoldCdpLock(hold, async () => {
    if (!isStillHeld()) {
      throw notDone("this checkout browser is no longer available.");
    }
    const rawUrl = await withReadTimeout(
      (async () => await (await frontPageOf(session.browser)).url())(),
      readLimitMs,
      "timed out reading the checkout page for handoff."
    );
    let parsed: URL;
    try {
      parsed = validateCheckoutUrl(rawUrl);
    } catch (error) {
      throw notDone(
        error instanceof Error
          ? error.message
          : "this checkout page cannot be handed off."
      );
    }
    if (!isStillHeld()) {
      throw notDone("this checkout browser is no longer available.");
    }
    const rawCookies = await withReadTimeout(
      readCdpCookies(session.browser.send),
      readLimitMs,
      "timed out reading checkout cookies for handoff."
    );
    if (!isStillHeld()) {
      throw notDone("this checkout browser is no longer available.");
    }
    let cookies: CheckoutCookie[];
    try {
      cookies = sanitizeCheckoutCookies(rawCookies);
    } catch (error) {
      throw notDone(
        error instanceof Error
          ? error.message
          : "checkout cookies could not be handed off safely."
      );
    }
    return {
      cookies,
      host: parsed.host,
      url: parsed.toString(),
    };
  });
};

/**
 * Types the owner's payment card into the exact one-way handed-over browser `id` (never an agent's browser, never a
 * CAPTCHA hold). Stops immediately once `mayGoOn` returns false.
 */
export const fillOwnerBrowserCard = async (
  id: string,
  parts: CardPart[],
  isTapped: boolean,
  mayGoOn: () => boolean
): Promise<CardPart["part"][]> => {
  const session = open.get(id);
  if (
    session === undefined ||
    !session.isHis ||
    session.ownerHold?.mode !== "page"
  ) {
    throw notDone("this checkout browser is no longer open.");
  }
  const hold = session.ownerHold;
  hold.isFillingCard = true;
  try {
    const type = isTapped ? typeTapped : typeCard;
    const filled = await type(session.browser.send, parts, () => {
      const current = open.get(id);
      return (
        mayGoOn() &&
        current === session &&
        current.isHis &&
        current.ownerHold?.mode === "page"
      );
    });
    if (filled.length > 0) {
      hold.activeStream?.notifyAction();
    }
    return filled;
  } finally {
    hold.isFillingCard = false;
  }
};

/** Whether the handed-over page `id` currently has a popup/new window open in front (refuses premature card answers). */
export const isBrowserPopupOpen = (id: string): boolean => {
  const hold = open.get(id)?.ownerHold;
  return hold?.mode === "page" && hold.pageState.isPopup;
};

/** Runs `task`, or closes its browser when it takes too long: a stuck browser helps no one. */
const withinLimit = async <T>(
  task: Promise<T>,
  closeIt: () => Promise<void>,
  limitMs = USE_LIMIT_MS
): Promise<T> => {
  const limit = new AbortController();
  try {
    return await Promise.race([
      task,
      delay(limitMs, undefined, { signal: limit.signal }).then(async () => {
        await closeIt();
        throw notDone(
          "the browser stopped answering, so Life closed it: start again."
        );
      }),
    ]);
  } finally {
    limit.abort();
  }
};

/** Ends session `id`'s reversible CAPTCHA hold: the page has its own shape back and the browser is its agent's again. */
export const releaseOwnerBrowser = async (id: string): Promise<void> => {
  const session = open.get(id);
  const hold = session?.ownerHold;
  if (session === undefined || hold === undefined || hold.mode !== "captcha") {
    return;
  }
  session.ownerHold = undefined;
  session.lastUsedAt = clock().getTime();
  clearTimeout(session.idle);
  session.idle = idleTimerOf(id);
  await unshapeForCaptcha(hold);
  await hold.send("Target.detachFromTarget", { sessionId: hold.session });
};

/** Gives the CAPTCHA browser back once he had his time. */
const ownerHoldTimerOf = (id: string): ReturnType<typeof setTimeout> => {
  const timer = setTimeout(() => {
    releaseOwnerBrowser(id).catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "browser-sessions.captcha" });
    });
  }, CAPTCHA_MS);
  timer.unref();
  return timer;
};

/** Holds the page in front for him to solve its CAPTCHA, and says which card asks it. */
const holdForCaptcha = async (
  id: string,
  session: OpenBrowser
): Promise<{ text: string }> => {
  const { send } = session.browser;
  const page = await frontPageOf(session.browser);
  const { host } = new URL(await page.url());
  const { sessionId } = z.object({ sessionId: z.string() }).parse(
    await send("Target.attachToTarget", {
      flatten: true,
      targetId: page.pageId,
    })
  );
  const hold: Extract<BrowserOwnerHold, { mode: "captcha" }> = {
    isLooking: false,
    mode: "captcha",
    send,
    session: sessionId,
    since: clock().getTime(),
    site: host,
  };
  session.ownerHold = hold;
  let view: BrowserView | undefined;
  try {
    await shapeForCaptcha(hold);
    view = (await lookAtCaptchaView(hold, undefined, () => !open.has(id))).view;
  } catch (error) {
    await releaseOwnerBrowser(id);
    throw error;
  }
  if (view === undefined) {
    await releaseOwnerBrowser(id);
    throw notDone(
      "Life finds no CAPTCHA it can show the owner on this page: look again, or ask the owner to open the site on their own device."
    );
  }
  return {
    text: [
      "This browser waits for the owner to solve the CAPTCHA, for 30 minutes. Until then you can only close it.",
      'Ask the card now, with this need (`fetch("ask/browser")`):',
      JSON.stringify({
        browser: id,
        kind: "browser",
        mode: "captcha",
        site: host,
      }),
    ].join("\n"),
  };
};

/** Session `id`'s owner hold: mode, start time, and initial site; undefined when none. */
export const ownerHoldOf = (
  id: string
): { mode: "captcha" | "page"; since: number; site: string } | undefined => {
  const hold = open.get(id)?.ownerHold;
  return hold === undefined
    ? undefined
    : {
        mode: hold.mode,
        since: hold.since,
        site: hold.mode === "captcha" ? hold.site : hold.initialSite,
      };
};

export const isBrowserOpen = (id: string): boolean => open.has(id);

/**
 * Opens an adaptive binary CDP screencast stream for an open `mode: "page"` handed-over browser.
 * Replaces any prior viewer cleanly with `{ outcome: "closed", why: "Opened on another device." }`.
 */
export const openOwnerBrowserStream = (
  id: string,
  options: {
    canFillCard: boolean;
    settleMs?: number | undefined;
    signal?: AbortSignal | undefined;
    slowDrainMs?: number | undefined;
    viewport?: BrowserViewport | undefined;
  }
): BrowserTurnStream | "gone" | "timedOut" => {
  const session = open.get(id);
  const hold = session?.ownerHold;
  if (session === undefined || hold?.mode !== "page") {
    return endedReasons.get(id) === "timedOut" ? "timedOut" : "gone";
  }
  const previous = hold.activeStream;
  previous?.close("closed", "Opened on another device.");
  const stream = startBrowserTurnStream({
    ...options,
    browser: session.browser,
    isActionRunning: () => hold.isLooking || hold.isFillingCard,
    onClose: () => {
      if (hold.activeStream === stream) {
        hold.activeStream = undefined;
      }
    },
    previousStopped: previous?.stopped,
    state: hold.pageState,
    withCdpLock: (fn) => withHoldCdpLock(hold, fn),
  });
  hold.activeStream = stream;
  return stream;
};

/**
 * His look at the page held in browser `id`, after his action: its view, `busy` while another look runs, `solved`
 * once a CAPTCHA clears, `timedOut` if a page turn timed out, or `gone` if closed/broken.
 */
export const lookAtOwnerBrowser = async (
  id: string,
  action: BrowserTurnAction | undefined,
  options?: { canFillCard?: boolean; viewport?: BrowserViewport | undefined }
): Promise<BrowserTurnLook | "busy" | "gone" | "solved" | "timedOut"> => {
  const session = open.get(id);
  const hold = session?.ownerHold;
  if (session === undefined || hold === undefined) {
    return endedReasons.get(id) === "timedOut" ? "timedOut" : "gone";
  }
  if (
    hold.mode === "captcha" &&
    action !== undefined &&
    !isCaptchaAction(action)
  ) {
    throw notDone("this action is not allowed on a CAPTCHA.");
  }
  if (hold.isLooking) {
    return "busy";
  }
  hold.isLooking = true;
  const isOver = (): boolean => open.get(id)?.ownerHold !== hold;
  const closeHeld = async (): Promise<void> => {
    if (!isOver()) {
      await closeSession(id, "closed");
    }
  };
  try {
    if (hold.mode === "captcha") {
      const looked = await withinLimit(
        lookAtCaptchaView(hold, action, isOver),
        closeHeld
      );
      return looked.view === undefined ? "solved" : looked;
    }
    const looked = await withinLimit(
      withHoldCdpLock(hold, () =>
        lookAtPageView(
          session.browser,
          hold.pageState,
          action,
          options?.viewport,
          options?.canFillCard === true
        )
      ),
      closeHeld
    );
    if (looked === undefined) {
      await closeHeld();
      return "gone";
    }
    if (action !== undefined && looked.view !== undefined) {
      hold.activeStream?.notifyAction(looked.view);
    }
    return looked;
  } catch (error) {
    if (!isOver()) {
      log("run.error", {
        ...errorOf(error),
        step: `browser-sessions.${hold.mode}`,
      });
    }
    if (error instanceof Refused) {
      throw error;
    }
    await closeHeld();
    return "gone";
  } finally {
    hold.isLooking = false;
  }
};

const runUse = async (
  id: string,
  session: OpenBrowser,
  use: Exclude<BrowserUse, { kind: "close" | "start" | "verifyCheckout" }>
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  if (use.kind === "hand") {
    return await handToOwner(id, session, {
      checkoutUrl: use.checkoutUrl,
      inAppCheckout: use.inAppCheckout,
    });
  }
  if (use.kind === "captcha") return await holdForCaptcha(id, session);
  if (use.kind === "screenshot") {
    const image = await (await frontPageOf(session.browser)).screenshot();
    return { image: Buffer.from(image).toString("base64") };
  }
  if (use.kind === "look") return await viewOfPage(id, session, use.from);
  await actOnPage(session, use);
  return await viewOfPage(id, session);
};

/** A new browser on `url`, all of it within the limit: one that comes too late is closed, since no one knows its id. */
const startSession = async (
  { url }: Extract<BrowserUse, { kind: "start" }>,
  launch: Launch,
  limitMs?: number,
  assignment?: string
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  while (open.size + starting >= MAX_OPEN_BROWSERS) {
    const evictId = oldestIdleSessionId();
    if (evictId === undefined)
      throw notDone(
        `at most ${MAX_OPEN_BROWSERS} browsers can stay open at once: close one first or wait for a busy one to finish.`
      );
    await closeSession(evictId);
  }
  const id = `web_${randomBytes(8).toString("hex")}`;
  let isLate = false;
  let reserved = true;
  starting += 1;
  const unreserve = () => {
    if (!reserved) return;
    reserved = false;
    starting -= 1;
  };
  const start = async () => {
    const browser = await launch();
    if (isLate) {
      await browser.close();
      throw notDone("the browser came too late.");
    }
    open.set(id, {
      ...(assignment === undefined ? {} : { assignment }),
      browser,
      idle: idleTimerOf(id),
      isBusy: false,
      isHis: false,
      lastUsedAt: clock().getTime(),
    });
    unreserve();
    try {
      return await runBrowserUse(
        { id, kind: "goto", url },
        undefined,
        undefined,
        assignment
      );
    } catch (error) {
      await closeSession(id);
      throw error;
    }
  };
  try {
    return await withinLimit(
      start(),
      async () => {
        isLate = true;
        await closeSession(id);
      },
      limitMs
    );
  } finally {
    unreserve();
  }
};

/** One use of an agent's open browser (`life browser start`, `click`, …), one at a time per session. */
export const runBrowserUse = async (
  use: BrowserUse,
  launch: Launch = launchIsolatedBrowser,
  startLimitMs?: number,
  assignment?: string,
  verifyOptions?: VerifySessionCheckoutOptions
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  if (use.kind === "start") {
    return await startSession(use, launch, startLimitMs, assignment);
  }
  const session = open.get(use.id);
  if (
    session?.paying === true ||
    (session?.assignment !== undefined && session.assignment !== assignment)
  ) {
    throw notDone("This browser is unavailable.");
  }
  if (use.kind === "close") {
    await closeSession(use.id, "closed");
    return { text: session === undefined ? "Already closed." : "Closed." };
  }
  if (session === undefined) {
    throw notDone(
      "this browser is closed (5 minutes without a use, or Life restarted): start again."
    );
  }
  if (session.isHis) {
    throw notDone(
      "the owner has this browser: his answer on your card says how it ended."
    );
  }
  if (session.ownerHold !== undefined) {
    throw notDone(
      "the owner has this browser to solve its CAPTCHA: your card's answer wakes you. You can only close it."
    );
  }
  if (session.isBusy) {
    throw notDone("the browser is still on your last command.");
  }
  if (use.kind === "verifyCheckout") {
    const allowLoopback =
      verifyOptions?.allowLoopback === true ||
      session.browser.localShop === true;
    session.isBusy = true;
    session.lastUsedAt = clock().getTime();
    clearTimeout(session.idle);
    let currentUrl: string;
    let rawCookies: unknown[];
    try {
      const snapshot = await withReadTimeout(
        (async () => {
          const page = await frontPageOf(session.browser);
          const url = await page.url();
          validateCheckoutUrl(url, { allowLoopback });
          const cookies = await readCdpCookies(session.browser.send);
          return { cookies, url };
        })(),
        verifyOptions?.readLimitMs ?? VERIFY_READ_LIMIT_MS,
        "timed out reading checkout URL and cookies from this browser."
      );
      currentUrl = snapshot.url;
      rawCookies = snapshot.cookies;
    } catch (error) {
      if (error instanceof Refused) {
        throw error;
      }
      throw notDone(
        error instanceof Error
          ? error.message
          : "could not read checkout URL and cookies from this browser."
      );
    } finally {
      session.isBusy = false;
      session.lastUsedAt = clock().getTime();
      if (open.has(use.id)) {
        clearTimeout(session.idle);
        session.idle = idleTimerOf(use.id, IDLE_MS);
      }
    }
    const verified = await verifyCheckoutTiers({
      allowLoopback,
      cookies: rawCookies,
      expectedItems: use.expectedItems,
      expectedTotal: use.expectedTotal,
      launch: verifyOptions?.launch,
      limitMs: verifyOptions?.limitMs,
      settleMs: verifyOptions?.settleMs,
      url: currentUrl,
    });
    return { text: JSON.stringify(verified) };
  }
  session.isBusy = true;
  session.lastUsedAt = clock().getTime();
  clearTimeout(session.idle);
  try {
    return await withinLimit(runUse(use.id, session, use), () =>
      closeSession(use.id)
    );
  } catch (error) {
    if (error instanceof Error && TIMED_OUT.test(error.message)) {
      throw notDone(
        `${error.message}. The page may hang: start a new browser.`
      );
    }
    throw error;
  } finally {
    session.isBusy = false;
    session.lastUsedAt = clock().getTime();
    if (open.has(use.id)) {
      clearTimeout(session.idle);
      const hold = ownerHoldOf(use.id);
      session.idle =
        hold === undefined
          ? idleTimerOf(use.id, IDLE_MS)
          : hold.mode === "page"
            ? idleTimerOf(use.id, HIS_MS, "timedOut")
            : ownerHoldTimerOf(use.id);
    }
  }
};

function checkoutSession(id: string, assignment: string) {
  const session = open.get(id);
  if (
    session?.assignment !== assignment ||
    session.isHis ||
    session.isBusy ||
    session.ownerHold !== undefined ||
    session.paying === true ||
    !session.browser.guardCheckout
  ) {
    throw notDone(
      "This checkout is closed, busy or belongs to another assignment."
    );
  }
  return session;
}

/** Freeze the exact button the worker saw, in the gateway process that holds the live page. */
export async function inspectPurchase(
  need: Purchase,
  assignment: string,
  deadline: string
) {
  const id = need.browser;
  const session = checkoutSession(id, assignment);
  if (
    !(
      Date.parse(deadline) > clock().getTime() &&
      Date.parse(deadline) <= clock().getTime() + APPROVAL_MS
    )
  ) {
    throw notDone("Set the deadline within ten minutes.");
  }
  session.isBusy = true;
  clearTimeout(session.idle);
  let wait = IDLE_MS;
  try {
    return await withinLimit(
      (async () => {
        const guardCheckout = session.browser.guardCheckout;
        if (!guardCheckout) {
          throw notDone("This checkout browser is unavailable.");
        }
        const page = await frontPageOf(session.browser);
        const url = await page.url();
        sellerOf(url, session.browser.localShop === true);
        session.shopping ??= await guardCheckout(new URL(url).origin);
        const b = { send: session.browser.send, shopping: session.shopping };
        const now = await readTree(page);
        const pathOf = (ref: string) => {
          const path = now.xpathMap[ref];
          if (
            path === undefined ||
            page.pageId !== b.shopping.frameId ||
            session.shown === undefined ||
            now.document !== session.shown.document ||
            browserRefLineOf(now.tree, ref) === undefined ||
            browserRefLineOf(now.tree, ref) !==
              browserRefLineOf(session.shown.tree, ref)
          ) {
            throw notDone("Look at this checkout again.");
          }
          return path;
        };
        const checked = await readCheckout(
          b,
          need,
          pathOf(need.button),
          pathOf(need.row)
        );
        if (checked.checkout && session.earlierTotal !== undefined) {
          checked.checkout.earlierTotal = session.earlierTotal;
        }
        wait = APPROVAL_MS;
        return checked;
      })(),
      () => closeSession(id),
      15_000
    );
  } finally {
    session.isBusy = false;
    if (open.has(id)) {
      session.idle = idleTimerOf(id, wait);
    }
  }
}

/** Raised only after the unchanged card version was withdrawn, before any attempt. */
export class CheckoutChanged extends Error {
  readonly earlierTotal: string;
  constructor(earlierTotal: string) {
    super("Checkout changed");
    this.earlierTotal = earlierTotal;
  }
}

/** Exclusive transfer. Only an untouched form may pass to the owner's hands. */
export async function withPaymentBrowser<T>(
  id: string,
  assignment: string,
  run: (
    browser: CheckoutBrowser,
    hand: () => Promise<string>,
    alive: () => boolean
  ) => Promise<T>
) {
  const session = checkoutSession(id, assignment);
  if (!session.shopping) {
    throw notDone("Inspect this checkout before paying.");
  }
  const b = { send: session.browser.send, shopping: session.shopping };
  session.paying = true;
  clearTimeout(session.idle);
  session.browser.takeOverDialogs();
  const alive = () => open.get(id) === session && session.paying === true;
  try {
    return await withinLimit(
      run(
        b,
        async () => {
          const { text } = await withinLimit(
            handToOwner(id, session, undefined, true),
            () => closeSession(id),
            15_000
          );
          session.paying = false;
          session.idle = idleTimerOf(id, HIS_MS, "timedOut");
          return text;
        },
        alive
      ),
      () => closeSession(id),
      11 * MIN
    );
  } catch (error) {
    if (error instanceof CheckoutChanged && alive()) {
      session.browser.resumeDialogs?.();
      session.earlierTotal = error.earlierTotal;
      session.shown = undefined;
      session.paying = false;
      session.idle = idleTimerOf(id);
    }
    throw error;
  } finally {
    if (!session.isHis && session.paying) {
      await closeSession(id);
    }
  }
}
