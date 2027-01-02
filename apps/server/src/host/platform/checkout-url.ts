import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { clock, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { validateCheckoutUrl } from "../../memory/asks/needs";
import { launchIsolatedBrowser } from "./browser-broker";
import type { Listen, Send } from "./browser-pipe";
import type { CheckoutCookie } from "./checkout-cookies";
import { cdpCookieOf, sanitizeCheckoutCookies } from "./checkout-cookies";

export type { ValidateCheckoutUrlOptions } from "../../memory/asks/needs";
export {
  MAX_CHECKOUT_URL_CHARS,
  validateCheckoutUrl,
} from "../../memory/asks/needs";
export type {
  CheckoutCookie,
  CheckoutCookieSameSite,
  SanitizeCheckoutCookiesOptions,
} from "./checkout-cookies";
export {
  MAX_CHECKOUT_COOKIES,
  MAX_CHECKOUT_COOKIES_BYTES,
  readCdpCookies,
  sanitizeCheckoutCookies,
} from "./checkout-cookies";

// Deterministic zero-cookie verification for checkout/cart URLs (Tier 1 system-browser checkout).
// Opens the candidate URL in a brand-new, empty-cookie disposable browser (never reusing personal profiles), expands
// collapsed order summaries (such as Shopify's default-collapsed mobile accordion) in read-only mode, inspects full DOM
// text, and returns structured evidence before the agent attaches `checkoutUrl` to a `mode: "page"` browser card.

const DEFAULT_LIMIT_MS = 30 * SECOND;
const DEFAULT_SETTLE_MS = 6 * SECOND;
const POLL_MS = 200;
const EXPAND_WAIT_MS = 150;
const ERROR_PAGE = "chrome-error:";

const EMPTY_CART_RE =
  /\b(?:your\s+(?:shopping\s+)?(?:cart|bag|basket)\s+is\s+(?:currently\s+)?empty|(?:cart|bag|basket)\s+is\s+empty|no\s+items?\s+in\s+(?:your\s+)?(?:cart|bag|basket)|0\s+items?\s+in\s+(?:your\s+)?(?:cart|bag|basket)|your\s+(?:cart|bag|basket)\s+has\s+no\s+items)\b/iu;

const SIGN_IN_PATH_RE =
  /^\/(?:login|log-in|signin|sign-in|password|auth\/login|account\/login|accounts\/login|users\/sign_in|customers\/login)(?:\/|$)/iu;

const SIGN_IN_HEADING_RE =
  /\b(?:sign\s+in|log\s+in|enter\s+(?:using\s+)?password|store\s+password|account\s+login|member\s+login)\b/iu;

const CHECKOUT_HEADING_RE =
  /\b(?:checkout|order\s+summary|payment|shipping|billing|your\s+cart|your\s+bag)\b/iu;

const ERROR_HEADING_RE =
  /^(?:404\b|error\s*404\b|page\s+not\s+found\b|not\s+found\b|500\b|502\b|503\b|internal\s+server\s+error\b|access\s+denied\b|just\s+a\s+moment\b|attention\s+required\b)/iu;

export interface CheckoutUrlVerification {
  finalHost: string;
  finalUrl: string;
  hasEmptyCartSignal: boolean;
  hasSignInWall: boolean;
  matchedItems: string[];
  matchedTotal: boolean;
  missingItems: string[];
  ok: boolean;
  reason?: string;
}

export interface VerifyCheckoutPage {
  evaluate: <T>(fn: () => T) => Promise<T>;
  goto: (url: string) => Promise<unknown>;
  title: () => Promise<string>;
  url: () => string | Promise<string>;
}

export interface VerifyCheckoutBrowser {
  browser: {
    context: {
      activePage?: () => Promise<VerifyCheckoutPage | undefined>;
      pages: () => Promise<VerifyCheckoutPage[]>;
    };
  };
  close: () => Promise<void>;
  listen?: Listen | undefined;
  send?: Send | undefined;
}

export interface VerifyCheckoutUrlInput {
  /** Test-only: permits local loopback (`127.0.0.1`, `::1`, `localhost`) test servers. */
  allowLoopback?: boolean;
  /** Line-item titles or variant descriptions expected in the rebuilt basket. */
  expectedItems?: readonly string[];
  /** Expected formatted total amount (e.g. `"€115.95"`, `"$42.00"`). */
  expectedTotal?: string;
  /** Optional browser launcher override for tests (defaults to `launchIsolatedBrowser`). */
  launch?: () => Promise<VerifyCheckoutBrowser>;
  /** Overall verification timeout in ms (defaults to 30 s). */
  limitMs?: number;
  /** Maximum settle wait in ms after navigation (defaults to 6 s). */
  settleMs?: number;
  /** Candidate checkout or cart permalink URL to verify with zero cookies. */
  url: string;
}

export interface VerifyCookieCheckoutUrlInput extends VerifyCheckoutUrlInput {
  /** Guest cookies to seed via CDP `Storage.setCookies` (zero localStorage/sessionStorage, zero JS). */
  cookies: readonly unknown[];
}

export type CheckoutTierVerification =
  | (CheckoutUrlVerification & {
      checkoutUrl: string;
      ok: true;
      tier: "browser";
    })
  | (CheckoutUrlVerification & {
      ok: true;
      tier: "inApp";
    })
  | (CheckoutUrlVerification & {
      ok: false;
      tier: "computer";
    });

interface PageSnapshot {
  fullText: string;
  hasPasswordInput: boolean;
  headings: string;
  title: string;
  visibleText: string;
}

const normalizeText = (raw: string): string =>
  raw
    .replaceAll(/[\u2018\u2019]/gu, "'")
    .replaceAll(/[\u201c\u201d]/gu, '"')
    .replaceAll(/[\u2013\u2014]/gu, "-")
    .replaceAll(/[\u00a0\s]+/gu, " ")
    .trim()
    .toLowerCase();

const normalizeMoney = (raw: string): string =>
  normalizeText(raw)
    .replaceAll(/([€$£฿¥])\s+(\d)/gu, "$1$2")
    .replaceAll(/(\d)\s+([€$£฿¥])/gu, "$1$2");

const escapeRegex = (raw: string): string =>
  raw.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

const matchesTotalText = (haystack: string, expectedTotal: string): boolean => {
  const needle = normalizeMoney(expectedTotal);
  if (needle === "") {
    return true;
  }
  const source = normalizeMoney(haystack);
  const startBoundary = /^\d/u.test(needle) ? "(?<!\\d)" : "";
  const endBoundary = /\d$/u.test(needle) ? "(?!\\d)" : "";
  const pattern = new RegExp(
    `${startBoundary}${escapeRegex(needle)}${endBoundary}`,
    "u"
  );
  return pattern.test(source);
};

const safeHostOf = (rawUrl: string): string => {
  try {
    return new URL(rawUrl).host;
  } catch {
    return "";
  }
};

const failedVerification = (
  finalUrl: string,
  items: readonly string[],
  reason: string
): CheckoutUrlVerification => ({
  finalHost: safeHostOf(finalUrl),
  finalUrl,
  hasEmptyCartSignal: false,
  hasSignInWall: false,
  matchedItems: [],
  matchedTotal: false,
  missingItems: [...items],
  ok: false,
  reason,
});

const analyzeCheckoutSnapshot = (
  finalUrl: string,
  snapshot: PageSnapshot,
  expectedItems: readonly string[],
  expectedTotal: string | undefined,
  allowLoopback: boolean
): CheckoutUrlVerification => {
  if (finalUrl.startsWith(ERROR_PAGE)) {
    return failedVerification(
      finalUrl,
      expectedItems,
      "checkout page did not load"
    );
  }
  let parsedFinal: URL;
  try {
    parsedFinal = validateCheckoutUrl(finalUrl, { allowLoopback });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "invalid final URL";
    return failedVerification(
      finalUrl,
      expectedItems,
      `final URL failed safety check: ${message}`
    );
  }

  const combinedText = normalizeText(
    [snapshot.title, snapshot.headings, snapshot.visibleText, snapshot.fullText]
      .filter(Boolean)
      .join(" ")
  );
  const visibleAndHeadings = normalizeText(
    [snapshot.title, snapshot.headings, snapshot.visibleText]
      .filter(Boolean)
      .join(" ")
  );
  const headingsAndTitle = normalizeText(
    [snapshot.title, snapshot.headings].filter(Boolean).join(" ")
  );

  const isErrorPage =
    ERROR_HEADING_RE.test(normalizeText(snapshot.title)) ||
    ERROR_HEADING_RE.test(normalizeText(snapshot.headings));
  const hasEmptyCartSignal = EMPTY_CART_RE.test(visibleAndHeadings);
  const hasSignInWall =
    SIGN_IN_PATH_RE.test(parsedFinal.pathname) ||
    (snapshot.hasPasswordInput &&
      SIGN_IN_HEADING_RE.test(headingsAndTitle) &&
      !CHECKOUT_HEADING_RE.test(headingsAndTitle));

  const matchedItems: string[] = [];
  const missingItems: string[] = [];
  for (const item of expectedItems) {
    if (combinedText.includes(normalizeText(item))) {
      matchedItems.push(item);
    } else {
      missingItems.push(item);
    }
  }

  const trimmedTotal = expectedTotal?.trim();
  const matchedTotal =
    trimmedTotal === undefined || trimmedTotal === ""
      ? true
      : matchesTotalText(combinedText, trimmedTotal);

  const reasons: string[] = [];
  if (isErrorPage) {
    reasons.push("page returned an error or was not found");
  }
  if (hasSignInWall) {
    reasons.push("redirected to sign-in or password wall");
  }
  if (hasEmptyCartSignal) {
    reasons.push("empty cart detected");
  }
  if (missingItems.length > 0) {
    reasons.push(`missing expected items: ${missingItems.join(", ")}`);
  }
  if (!matchedTotal) {
    reasons.push(`expected total "${trimmedTotal}" not found`);
  }

  return {
    finalHost: parsedFinal.host,
    finalUrl: parsedFinal.toString(),
    hasEmptyCartSignal,
    hasSignInWall,
    matchedItems,
    matchedTotal,
    missingItems,
    ok: reasons.length === 0,
    ...(reasons.length > 0 ? { reason: reasons.join("; ") } : {}),
  };
};

const settlePage = async (
  page: VerifyCheckoutPage,
  settleMs: number
): Promise<void> => {
  const deadline = clock().getTime() + settleMs;
  let lastKey: string | undefined;
  for (;;) {
    const state = await page
      .evaluate(() => ({
        readyState: document.readyState,
        textLen: document.body.textContent.length,
        url: globalThis.location.href,
      }))
      .catch((error: unknown): undefined => {
        if (clock().getTime() >= deadline) {
          throw error;
        }
        return undefined;
      });
    const key =
      state === undefined
        ? undefined
        : `${state.readyState}:${state.url}:${state.textLen}`;
    const isSettled =
      state?.readyState === "complete" && key !== undefined && key === lastKey;
    if (isSettled || clock().getTime() >= deadline) {
      return;
    }
    lastKey = key;
    await delay(POLL_MS);
  }
};

const expandCollapsedSummaries = async (
  page: VerifyCheckoutPage
): Promise<void> => {
  const expanded = await page
    .evaluate(() => {
      const SUMMARY_TOGGLE =
        /\b(?:order\s+summary|show\s+order|cart\s+summary|bag\s+summary|view\s+(?:order|cart|bag|items)|items?\s+in\s+(?:your\s+)?(?:cart|bag)|summary)\b/iu;
      const NEVER_CLICK =
        /\b(?:pay|checkout|place\s+order|complete|submit|buy|purchase|confirm|remove|delete|clear)\b/iu;
      let count = 0;
      for (const details of document.querySelectorAll<HTMLDetailsElement>(
        "details:not([open])"
      )) {
        details.open = true;
        count += 1;
      }
      for (const button of document.querySelectorAll<HTMLElement>(
        'button[aria-expanded="false"], [role="button"][aria-expanded="false"]'
      )) {
        const label = [
          button.textContent,
          button.getAttribute("aria-label") ?? "",
        ].join(" ");
        if (SUMMARY_TOGGLE.test(label) && !NEVER_CLICK.test(label)) {
          button.click();
          count += 1;
        }
      }
      return count;
    })
    .catch((error: unknown): number => {
      log("run.error", { ...errorOf(error), step: "checkout-url.expand" });
      return 0;
    });
  if (expanded > 0) {
    await delay(EXPAND_WAIT_MS);
  }
};

const readPageSnapshot = async (
  page: VerifyCheckoutPage
): Promise<PageSnapshot> => {
  const title = await page.title().catch((error: unknown): string => {
    log("run.error", { ...errorOf(error), step: "checkout-url.title" });
    return "";
  });
  const evaluated = await page.evaluate(() => {
    const SKIP_TAGS = new Set([
      "NOSCRIPT",
      "SCRIPT",
      "STYLE",
      "SVG",
      "TEMPLATE",
    ]);
    const chunks: string[] = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT
    );
    let node = walker.nextNode();
    while (node !== null) {
      const parentTag = node.parentElement?.tagName;
      if (parentTag === undefined || !SKIP_TAGS.has(parentTag)) {
        const text = (node.textContent ?? "").trim();
        if (text !== "") {
          chunks.push(text);
        }
      }
      node = walker.nextNode();
    }
    const headings = [...document.querySelectorAll('h1, h2, [role="heading"]')]
      .map((el) => el.textContent.trim())
      .filter(Boolean)
      .join(" ");
    const hasPasswordInput =
      document.querySelector('input[type="password"]') !== null;
    return {
      fullText: chunks.join(" "),
      hasPasswordInput,
      headings,
      title: document.title,
      visibleText: document.body.innerText,
    };
  });
  return {
    ...evaluated,
    title: evaluated.title || title,
  };
};

/**
 * Intercepts every top-level Document navigation hop over CDP (`Fetch.enable`) so Chromium never fetches a redirect
 * onto loopback, RFC1918, `.local`, or non-`https:` hosts — even mid-chain (`public -> private -> public`).
 */
const CdpTargets = z.object({
  targetInfos: z
    .array(
      z.object({
        targetId: z.string().optional(),
        type: z.string().optional(),
      })
    )
    .optional(),
});
const CdpAttach = z.object({ sessionId: z.string().optional() });
const CdpFetchPaused = z.object({
  request: z.object({ url: z.string().optional() }).optional(),
  requestId: z.string(),
});

const installDocumentRedirectGuard = async (
  launched: VerifyCheckoutBrowser,
  allowLoopback: boolean
): Promise<{ blockedUrl: () => string | undefined; stop: () => void }> => {
  if (launched.send === undefined || launched.listen === undefined) {
    return { blockedUrl: () => undefined, stop: () => undefined };
  }
  const { listen, send } = launched;
  let blocked: string | undefined;
  const targets = CdpTargets.parse(await send("Target.getTargets", {}));
  const pageTarget = targets.targetInfos?.find((t) => t.type === "page");
  if (pageTarget?.targetId === undefined) {
    throw new Error("Could not find page target for checkout redirect guard.");
  }
  const attached = CdpAttach.parse(
    await send("Target.attachToTarget", {
      flatten: true,
      targetId: pageTarget.targetId,
    })
  );
  if (attached.sessionId === undefined) {
    throw new Error(
      "Could not attach CDP session for checkout redirect guard."
    );
  }
  const sid = attached.sessionId;
  const unsub = listen("Fetch.requestPaused", (params, eventSid) => {
    if (eventSid !== sid) {
      return;
    }
    const parsedPaused = CdpFetchPaused.safeParse(params);
    if (!parsedPaused.success) {
      return;
    }
    const { request, requestId } = parsedPaused.data;
    const url = request?.url ?? "";
    let isAllowed = false;
    try {
      validateCheckoutUrl(url, { allowLoopback });
      isAllowed = true;
    } catch {
      blocked ??= url;
    }
    const call = isAllowed
      ? send("Fetch.continueRequest", { requestId }, sid)
      : send(
          "Fetch.failRequest",
          { errorReason: "BlockedByClient", requestId },
          sid
        );
    void call.catch((error: unknown) => {
      log("run.error", {
        ...errorOf(error),
        step: "checkout-url.fetch-guard",
      });
    });
  });
  try {
    await send(
      "Fetch.enable",
      { patterns: [{ resourceType: "Document" }] },
      sid
    );
  } catch (error) {
    unsub();
    throw error;
  }
  return {
    blockedUrl: () => blocked,
    stop: () => {
      unsub();
      void send("Fetch.disable", {}, sid).catch((error: unknown) => {
        log("run.error", {
          ...errorOf(error),
          step: "checkout-url.fetch-disable",
        });
      });
    },
  };
};

const frontPageOf = async (
  browser: VerifyCheckoutBrowser
): Promise<VerifyCheckoutPage> => {
  const { context } = browser.browser;
  const page = (await context.activePage?.()) ?? (await context.pages())[0];
  if (page === undefined) {
    throw new Error("Isolated browser opened no page.");
  }
  return page;
};

const verifyCheckoutInFreshBrowser = async (
  input: VerifyCheckoutUrlInput,
  parsed: URL,
  cookies: readonly CheckoutCookie[]
): Promise<CheckoutUrlVerification> => {
  const allowLoopback = input.allowLoopback === true;
  const expectedItems = (input.expectedItems ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const launch = input.launch ?? launchIsolatedBrowser;
  const limitMs = input.limitMs ?? DEFAULT_LIMIT_MS;
  const settleMs = Math.min(input.settleMs ?? DEFAULT_SETTLE_MS, limitMs);

  let session: VerifyCheckoutBrowser | undefined;
  let isTimedOut = false;
  const limit = new AbortController();

  const closeSafely = async (target?: VerifyCheckoutBrowser): Promise<void> => {
    const toClose = target ?? session;
    if (toClose === undefined) {
      return;
    }
    if (toClose === session) {
      session = undefined;
    }
    await toClose.close().catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "checkout-url.close" });
    });
  };

  const run = async (): Promise<CheckoutUrlVerification> => {
    const launched = await launch();
    if (isTimedOut) {
      await closeSafely(launched);
      return failedVerification(
        parsed.toString(),
        expectedItems,
        "timed out starting verification browser"
      );
    }
    session = launched;
    const page = await frontPageOf(launched);
    if (cookies.length > 0) {
      if (launched.send === undefined) {
        throw new Error(
          "Verification browser does not support CDP cookie seeding."
        );
      }
      await launched.send("Storage.setCookies", {
        cookies: cookies.map(cdpCookieOf),
      });
    }
    const guard = await installDocumentRedirectGuard(launched, allowLoopback);
    try {
      await page.goto(parsed.toString());
      if (guard.blockedUrl() !== undefined) {
        return failedVerification(
          guard.blockedUrl() ?? parsed.toString(),
          expectedItems,
          "redirected to a disallowed URL"
        );
      }
      await settlePage(page, settleMs);
      if (guard.blockedUrl() !== undefined) {
        return failedVerification(
          guard.blockedUrl() ?? parsed.toString(),
          expectedItems,
          "redirected to a disallowed URL"
        );
      }
      const landedUrl = await page.url();
      if (landedUrl.startsWith(ERROR_PAGE)) {
        return failedVerification(
          landedUrl,
          expectedItems,
          "page failed to load"
        );
      }
      try {
        validateCheckoutUrl(landedUrl, { allowLoopback });
      } catch {
        return failedVerification(
          landedUrl,
          expectedItems,
          "redirected to a disallowed URL"
        );
      }
      await expandCollapsedSummaries(page);
      const finalUrl = await page.url();
      const snapshot = await readPageSnapshot(page);
      return analyzeCheckoutSnapshot(
        finalUrl,
        snapshot,
        expectedItems,
        input.expectedTotal,
        allowLoopback
      );
    } finally {
      guard.stop();
    }
  };

  try {
    return await Promise.race([
      run(),
      delay(limitMs, undefined, { signal: limit.signal }).then(async () => {
        isTimedOut = true;
        await closeSafely();
        return failedVerification(
          parsed.toString(),
          expectedItems,
          "timed out loading checkout URL"
        );
      }),
    ]);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "verification failed";
    return failedVerification(
      parsed.toString(),
      expectedItems,
      `failed to verify checkout URL: ${message}`
    );
  } finally {
    limit.abort();
    await closeSafely();
  }
};

/**
 * Verifies a checkout or cart URL in a brand-new, empty-cookie isolated browser (always closed and wiped in `finally`).
 * Expands collapsed Order Summary accordions / `<details>` sections in read-only mode before checking items and total.
 */
export async function verifyZeroCookieCheckoutUrl(
  input: VerifyCheckoutUrlInput
): Promise<CheckoutUrlVerification> {
  const parsed = validateCheckoutUrl(input.url, {
    allowLoopback: input.allowLoopback === true,
  });
  return await verifyCheckoutInFreshBrowser(input, parsed, []);
}

/**
 * Verifies whether a checkout URL + sanitized guest cookies alone (no localStorage/sessionStorage, no JS injection)
 * rebuild the exact basket in a brand-new isolated browser (Tier 2 in-app WebView eligibility).
 */
export async function verifyCookieCheckoutUrl(
  input: VerifyCookieCheckoutUrlInput
): Promise<CheckoutUrlVerification> {
  const allowLoopback = input.allowLoopback === true;
  const parsed = validateCheckoutUrl(input.url, { allowLoopback });
  const sanitized = sanitizeCheckoutCookies(input.cookies, { allowLoopback });
  return await verifyCheckoutInFreshBrowser(input, parsed, sanitized);
}

/**
 * Resolves the highest verified checkout tier for an open browser's URL and cookies:
 * Tier 1 (`browser`: zero-cookie URL) -> Tier 2 (`inApp`: cookie-backed URL) -> Tier 3 (`computer`: live stream).
 * Never includes cookies in its output.
 */
export async function verifyCheckoutTiers(
  input: VerifyCookieCheckoutUrlInput
): Promise<CheckoutTierVerification> {
  const allowLoopback = input.allowLoopback === true;
  const zero = await verifyZeroCookieCheckoutUrl(input);
  if (zero.ok) {
    return {
      ...zero,
      checkoutUrl: input.url,
      ok: true,
      tier: "browser",
    };
  }
  if (input.cookies.length === 0) {
    return { ...zero, ok: false, tier: "computer" };
  }
  let sanitized: CheckoutCookie[];
  try {
    sanitized = sanitizeCheckoutCookies(input.cookies, { allowLoopback });
  } catch (error) {
    return {
      ...zero,
      ok: false,
      reason:
        error instanceof Error ? error.message : "cookies failed safety check",
      tier: "computer",
    };
  }
  const cookieBacked = await verifyCookieCheckoutUrl({
    ...input,
    cookies: sanitized,
  });
  if (cookieBacked.ok) {
    return { ...cookieBacked, ok: true, tier: "inApp" };
  }
  return { ...cookieBacked, ok: false, tier: "computer" };
}
