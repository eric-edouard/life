import { z } from "zod";

import { clock } from "../../core/clock";
import { notDone, Refused } from "../../core/refused";
import { recordHandOver } from "../../memory/owner-requests/owner-request-after-answer";
import { createPageTurnState } from "./browser-page-view";
import { frontPageOf } from "./browser-session-acts";
import type { BrowserOwnerHold, OpenBrowser } from "./browser-session-store";
import {
  browserSessionStore,
  IDLE_MS,
  VERIFY_READ_LIMIT_MS,
  withReadTimeout,
} from "./browser-session-store";
import type { BrowserUse } from "./browser-use";
import type { BrowserView } from "./browser-view";
import { lookAtCaptchaView, shapeForCaptcha } from "./browser-view";
import type { VerifyCheckoutBrowser } from "./checkout-url";
import {
  readCdpCookies,
  validateCheckoutUrl,
  verifyCheckoutTiers,
} from "./checkout-url";
import { sellerOf } from "./shopping-pages";

// Owner-hold transitions (one-way checkout/page hand-over & reversible CAPTCHA hold) and checkout-tier verification
// for isolated browser sessions.

export interface VerifySessionCheckoutOptions {
  allowLoopback?: boolean;
  launch?: () => Promise<VerifyCheckoutBrowser>;
  limitMs?: number;
  readLimitMs?: number;
  settleMs?: number;
}

/**
 * Hands the headless browser over one-way to the owner (`mode: "page"`): works on Mac and Windows, locked or unlocked.
 * From this point on no agent can read or act in it (only close it), and dialogs switch to owner mode.
 */
export const handSessionToOwner = async (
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
      () => browserSessionStore.get(id) === session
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

/** Holds the page in front for him to solve its CAPTCHA, and says which card asks it. */
export const holdSessionForCaptcha = async (
  id: string,
  session: OpenBrowser,
  release: () => Promise<void>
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
    view = (
      await lookAtCaptchaView(
        hold,
        undefined,
        () => !browserSessionStore.has(id)
      )
    ).view;
  } catch (error) {
    await release();
    throw error;
  }
  if (view === undefined) {
    await release();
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

/** Reads the live checkout URL and cookies under a bounded timeout and verifies checkout handoff tiers. */
export const verifyCheckoutSession = async (
  id: string,
  session: OpenBrowser,
  use: Extract<BrowserUse, { kind: "verifyCheckout" }>,
  verifyOptions?: VerifySessionCheckoutOptions
): Promise<{ text: string }> => {
  const allowLoopback =
    verifyOptions?.allowLoopback === true || session.browser.localShop === true;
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
    if (browserSessionStore.has(id)) {
      clearTimeout(session.idle);
      session.idle = browserSessionStore.idleTimer(id, IDLE_MS);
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
};
