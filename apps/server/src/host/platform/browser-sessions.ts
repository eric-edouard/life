import { randomBytes } from "node:crypto";

import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone, Refused } from "../../core/refused";
import type { Purchase } from "../../memory/asks/needs";
import { launchIsolatedBrowser } from "./browser-broker";
import type { VerifySessionCheckoutOptions } from "./browser-owner-holds";
import {
  handSessionToOwner,
  holdSessionForCaptcha,
  verifyCheckoutSession,
} from "./browser-owner-holds";
import { lookAtPageView } from "./browser-page-view";
import {
  actOnPage,
  browserRefLineOf,
  frontPageOf,
  readTree,
  viewOfPage,
} from "./browser-session-acts";
import type { Launch, OpenBrowser } from "./browser-session-store";
import {
  APPROVAL_MS,
  browserSessionStore,
  CAPTCHA_MS,
  HIS_MS,
  IDLE_MS,
  VERIFY_READ_LIMIT_MS,
  withHoldCdpLock,
  withinLimit,
  withReadTimeout,
} from "./browser-session-store";
import type { BrowserTurnStream } from "./browser-turn-stream";
import { startBrowserTurnStream } from "./browser-turn-stream";
import type { BrowserUse, BrowserUseAnswer } from "./browser-use";
import type {
  BrowserTurnAction,
  BrowserTurnLook,
  BrowserViewport,
} from "./browser-view";
import {
  isCaptchaAction,
  lookAtCaptchaView,
  unshapeForCaptcha,
} from "./browser-view";
import type { CardPart } from "./card-field";
import { typeCard, typeTapped } from "./card-field";
import { type CheckoutBrowser, readCheckout } from "./checkout";
import type { CheckoutCookie } from "./checkout-url";
import {
  readCdpCookies,
  sanitizeCheckoutCookies,
  validateCheckoutUrl,
} from "./checkout-url";
import { sellerOf } from "./shopping-pages";

// Life's isolated headless browser (`life browser`): throwaway profile, no sign-in, closed after `IDLE_MS`.
// Owner holds: `captcha` (reversible CAPTCHA solve) and `page` (one-way checkout/3DS hand-over, works while locked).

const TIMED_OUT = /timed out/iu;

export interface OwnerBrowserHandoff {
  cookies: CheckoutCookie[];
  host: string;
  url: string;
}

/** Closes every browser an agent left open: the gateway is about to stop. */
export const closeBrowserSessions = async (): Promise<void> => {
  await browserSessionStore.closeAll();
};

/** Immediately closes a handed-over browser and wipes its throwaway profile (e.g. when its card is answered). */
export const closeOwnerBrowser = async (id: string): Promise<void> => {
  await browserSessionStore.close(id, "closed");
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
  const session = browserSessionStore.get(id);
  if (
    session === undefined ||
    !session.isHis ||
    session.ownerHold?.mode !== "page"
  ) {
    throw notDone("this checkout browser is no longer open.");
  }
  const hold = session.ownerHold;
  const isStillHeld = (): boolean => {
    const current = browserSessionStore.get(id);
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
  const session = browserSessionStore.get(id);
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
      const current = browserSessionStore.get(id);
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
  const hold = browserSessionStore.get(id)?.ownerHold;
  return hold?.mode === "page" && hold.pageState.isPopup;
};

/** Ends session `id`'s reversible CAPTCHA hold: the page has its own shape back and the browser is its agent's again. */
export const releaseOwnerBrowser = async (id: string): Promise<void> => {
  const session = browserSessionStore.get(id);
  const hold = session?.ownerHold;
  if (session === undefined || hold === undefined || hold.mode !== "captcha") {
    return;
  }
  session.ownerHold = undefined;
  session.lastUsedAt = clock().getTime();
  clearTimeout(session.idle);
  session.idle = browserSessionStore.idleTimer(id);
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

/** Session `id`'s owner hold: mode, start time, and initial site; undefined when none. */
export const ownerHoldOf = (
  id: string
): { mode: "captcha" | "page"; since: number; site: string } | undefined => {
  const hold = browserSessionStore.get(id)?.ownerHold;
  return hold === undefined
    ? undefined
    : {
        mode: hold.mode,
        since: hold.since,
        site: hold.mode === "captcha" ? hold.site : hold.initialSite,
      };
};

export const isBrowserOpen = (id: string): boolean =>
  browserSessionStore.has(id);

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
  const session = browserSessionStore.get(id);
  const hold = session?.ownerHold;
  if (session === undefined || hold?.mode !== "page") {
    return browserSessionStore.endedReason(id) === "timedOut"
      ? "timedOut"
      : "gone";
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
  const session = browserSessionStore.get(id);
  const hold = session?.ownerHold;
  if (session === undefined || hold === undefined) {
    return browserSessionStore.endedReason(id) === "timedOut"
      ? "timedOut"
      : "gone";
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
  const isOver = (): boolean => browserSessionStore.get(id)?.ownerHold !== hold;
  const closeHeld = async (): Promise<void> => {
    if (!isOver()) {
      await browserSessionStore.close(id, "closed");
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
    return await handSessionToOwner(id, session, {
      checkoutUrl: use.checkoutUrl,
      inAppCheckout: use.inAppCheckout,
    });
  }
  if (use.kind === "captcha") {
    return await holdSessionForCaptcha(id, session, () =>
      releaseOwnerBrowser(id)
    );
  }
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
  const unreserve = await browserSessionStore.reserveSlot();
  const id = `web_${randomBytes(8).toString("hex")}`;
  let isLate = false;
  const start = async () => {
    const browser = await launch();
    if (isLate) {
      await browser.close();
      throw notDone("the browser came too late.");
    }
    browserSessionStore.set(id, {
      ...(assignment === undefined ? {} : { assignment }),
      browser,
      idle: browserSessionStore.idleTimer(id),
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
      await browserSessionStore.close(id);
      throw error;
    }
  };
  try {
    return await withinLimit(
      start(),
      async () => {
        isLate = true;
        await browserSessionStore.close(id);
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
  const session = browserSessionStore.get(use.id);
  if (
    session?.paying === true ||
    (session?.assignment !== undefined && session.assignment !== assignment)
  ) {
    throw notDone("This browser is unavailable.");
  }
  if (use.kind === "close") {
    await browserSessionStore.close(use.id, "closed");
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
    return await verifyCheckoutSession(use.id, session, use, verifyOptions);
  }
  session.isBusy = true;
  session.lastUsedAt = clock().getTime();
  clearTimeout(session.idle);
  try {
    return await withinLimit(runUse(use.id, session, use), () =>
      browserSessionStore.close(use.id)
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
    if (browserSessionStore.has(use.id)) {
      clearTimeout(session.idle);
      const hold = ownerHoldOf(use.id);
      session.idle =
        hold === undefined
          ? browserSessionStore.idleTimer(use.id, IDLE_MS)
          : hold.mode === "page"
            ? browserSessionStore.idleTimer(use.id, HIS_MS, "timedOut")
            : ownerHoldTimerOf(use.id);
    }
  }
};

/** Freeze the exact button the worker saw, in the gateway process that holds the live page. */
export async function inspectPurchase(
  need: Purchase,
  assignment: string,
  deadline: string
) {
  const id = need.browser;
  const session = browserSessionStore.checkoutSession(id, assignment);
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
      () => browserSessionStore.close(id),
      15_000
    );
  } finally {
    session.isBusy = false;
    if (browserSessionStore.has(id)) {
      session.idle = browserSessionStore.idleTimer(id, wait);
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
  const session = browserSessionStore.checkoutSession(id, assignment);
  if (!session.shopping) {
    throw notDone("Inspect this checkout before paying.");
  }
  const b = { send: session.browser.send, shopping: session.shopping };
  session.paying = true;
  clearTimeout(session.idle);
  session.browser.takeOverDialogs();
  const alive = () =>
    browserSessionStore.get(id) === session && session.paying === true;
  try {
    return await withinLimit(
      run(
        b,
        async () => {
          const { text } = await withinLimit(
            handSessionToOwner(id, session, undefined, true),
            () => browserSessionStore.close(id),
            15_000
          );
          session.paying = false;
          session.idle = browserSessionStore.idleTimer(id, HIS_MS, "timedOut");
          return text;
        },
        alive
      ),
      () => browserSessionStore.close(id),
      11 * MIN
    );
  } catch (error) {
    if (error instanceof CheckoutChanged && alive()) {
      session.browser.resumeDialogs?.();
      session.earlierTotal = error.earlierTotal;
      session.shown = undefined;
      session.paying = false;
      session.idle = browserSessionStore.idleTimer(id);
    }
    throw error;
  } finally {
    if (!session.isHis && session.paying) {
      await browserSessionStore.close(id);
    }
  }
}
