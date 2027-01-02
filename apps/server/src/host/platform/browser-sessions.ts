import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { Page } from "@browserbasehq/stagehand";
import { z } from "zod";

import { clock, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone, Refused } from "../../core/refused";
import type { IsolatedBrowserSession } from "./browser-broker";
import { launchIsolatedBrowser } from "./browser-broker";
import type { PageTurnState } from "./browser-page-view";
import { createPageTurnState, lookAtPageView } from "./browser-page-view";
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
  isCaptchaFocused,
  isCaptchaUrl,
  lookAtCaptchaView,
  shapeForCaptcha,
  unshapeForCaptcha,
} from "./browser-view";
import type { CardPart } from "./card-field";
import { typeCard, typeTapped } from "./card-field";
import { validateCheckoutUrl } from "./checkout-url";

// Life's isolated headless browser (`life browser`): throwaway profile, no sign-in, closed after `IDLE_MS`.
// Owner holds: `captcha` (reversible CAPTCHA solve) and `page` (one-way checkout/3DS hand-over, works while locked).

const IDLE_MS = 5 * MIN;
const MAX_OPEN_BROWSERS = 3;
/** How long the owner has a browser handed to him (`mode: "page"`). */
const HIS_MS = 30 * MIN;
/** How long a page's CAPTCHA waits on him, before the browser is the agent's again. */
const CAPTCHA_MS = 30 * MIN;
const USE_LIMIT_MS = 60 * SECOND;
const SETTLE_MS = 8 * SECOND;
const POLL_MS = 250;
/** What one answer shows of a page's tree; `look --from` shows the rest. */
const TREE_CHARS = 20_000;
/** Chrome's own page for an address that didn't load. */
const ERROR_PAGE = "chrome-error:";
const TIMED_OUT = /timed out/iu;

/** What a session needs of the page it drives. */
type KeptPage = Pick<
  Page,
  | "goBack"
  | "goto"
  | "keyPress"
  | "locator"
  | "pageId"
  | "screenshot"
  | "snapshot"
  | "title"
  | "url"
> & {
  evaluate: (expression: string | (() => unknown)) => Promise<unknown>;
};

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

/** A page's tree and the document it is of (when it began, in Chrome's own fine clock). */
interface PageTree {
  document: number;
  tree: string;
}

interface OpenBrowser {
  browser: KeptBrowser;
  idle: ReturnType<typeof setTimeout>;
  isBusy: boolean;
  /** Handed to the owner one-way: never an agent's again. */
  isHis: boolean;
  lastUsedAt: number;
  ownerHold?: BrowserOwnerHold | undefined;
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

/** The page in front: a popup the last act opened, else the one it was on. */
const frontPageOf = async (browser: KeptBrowser): Promise<KeptPage> => {
  const { context } = browser.browser;
  const page = (await context.activePage()) ?? (await context.pages())[0];
  if (page === undefined) {
    throw notDone("the browser has no page left: start again.");
  }
  return page;
};

const PageDoc = z.object({ document: z.number(), isLoaded: z.boolean() });

const readTree = async (
  page: KeptPage
): Promise<
  PageTree & {
    isLoaded: boolean;
    urlMap: Record<string, string>;
    xpathMap: Record<string, string>;
  }
> => {
  const { document, isLoaded } = PageDoc.parse(
    await page.evaluate(() => ({
      document: performance.timeOrigin,
      isLoaded: globalThis.document.readyState === "complete",
    }))
  );
  const { formattedTree, urlMap, xpathMap } = await page.snapshot();
  return { document, isLoaded, tree: formattedTree, urlMap, xpathMap };
};

/** The tree once the page loaded and reads the same twice, or as it is after `SETTLE_MS`; a read torn by a navigation is tried again. */
const settledTreeOf = async (
  page: KeptPage
): Promise<PageTree & { isLoaded: boolean }> => {
  const until = clock().getTime() + SETTLE_MS;
  let last: PageTree | undefined;
  for (;;) {
    const read = await readTree(page).catch((error: unknown): undefined => {
      if (clock().getTime() >= until) {
        throw error;
      }
      return undefined;
    });
    const isSettled =
      read?.isLoaded === true &&
      read.tree === last?.tree &&
      read.document === last.document;
    if (read !== undefined && (isSettled || clock().getTime() >= until)) {
      return { ...read, isLoaded: isSettled };
    }
    last = read;
    await delay(POLL_MS);
  }
};

/** Element `ref`'s own line in `tree`. */
const lineOf = (tree: string, ref: string): string | undefined =>
  tree
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith(`[${ref}]`));

/** What the page shows, in words, from line `from` of its tree. */
const viewOf = async (
  id: string,
  session: OpenBrowser,
  from = 1
): Promise<{ text: string }> => {
  const { browser } = session;
  const page = await frontPageOf(browser);
  const { document, isLoaded, tree } = await settledTreeOf(page);
  session.shown = { document, tree };
  const [title, url] = [await page.title(), await page.url()];
  const lines = tree.split("\n");
  const shown: string[] = [];
  let size = 0;
  for (const line of lines.slice(from - 1)) {
    size += line.length + 1;
    if (size > TREE_CHARS && shown.length > 0) {
      break;
    }
    shown.push(line);
  }
  const next = from + shown.length;
  return {
    text: [
      `session: ${id}`,
      `url: ${url}`,
      `title: ${title}`,
      ...(url.startsWith(ERROR_PAGE) ? ["The page didn’t load."] : []),
      ...(isLoaded ? [] : ["Still loading: this is the page as it is now."]),
      ...browser
        .takeDialogs()
        .map((words) => `The page showed a dialog, now closed: ${words}`),
      "",
      ...shown,
      ...(next <= lines.length
        ? [
            "",
            `${lines.length - next + 1} more lines: life browser look ${id} --from ${next}`,
          ]
        : []),
    ].join("\n"),
  };
};

const CAPTCHA_IS_HIS =
  "a CAPTCHA is the owner's to solve, never yours: `life browser captcha <id>`, then ask the card it prints.";
/** Keys that only move on: an agent may leave a CAPTCHA its focus landed in. */
const MOVES_ON = /^(?:shift\+)?tab$/iu;

/** Whether an act on `xpath` would land in a CAPTCHA: one of its elements, its frame, or what holds it, whose middle it may be. */
const isOnCaptcha = (
  xpath: string,
  {
    urlMap,
    xpathMap,
  }: Pick<Awaited<ReturnType<typeof readTree>>, "urlMap" | "xpathMap">
): boolean =>
  Object.entries(urlMap).some(([ref, url]) => {
    const frame = xpathMap[ref];
    return (
      frame !== undefined &&
      isCaptchaUrl(url) &&
      (xpath === frame ||
        xpath.startsWith(frame === "/" ? frame : `${frame}/`) ||
        frame.startsWith(`${xpath}/`))
    );
  });

const act = async (
  { browser, shown }: OpenBrowser,
  use: Exclude<
    BrowserUse,
    { kind: "captcha" | "close" | "hand" | "look" | "screenshot" | "start" }
  >
): Promise<void> => {
  const page = await frontPageOf(browser);
  if (use.kind === "goto") {
    await page.goto(use.url);
    return;
  }
  if (use.kind === "back") {
    await page.goBack();
    return;
  }
  if (use.kind === "press") {
    if (
      !MOVES_ON.test(use.key) &&
      (await isCaptchaFocused(browser.send, page.pageId))
    ) {
      throw notDone(CAPTCHA_IS_HIS);
    }
    await page.keyPress(use.key);
    return;
  }
  const now = await readTree(page);
  const xpath = now.xpathMap[use.ref];
  const seen = lineOf(shown?.tree ?? "", use.ref);
  if (
    xpath === undefined ||
    seen === undefined ||
    seen !== lineOf(now.tree, use.ref) ||
    now.document !== shown?.document
  ) {
    throw notDone(`${use.ref} is no longer what you saw: look again.`);
  }
  if (isOnCaptcha(xpath, now)) {
    throw notDone(CAPTCHA_IS_HIS);
  }
  const element = page.locator(`xpath=${xpath}`);
  if (use.kind === "click") {
    await element.click();
  } else if (use.kind === "type") {
    await element.fill(use.text);
  } else {
    await element.selectOption(use.option);
  }
};

/**
 * Hands the headless browser over one-way to the owner (`mode: "page"`): works on Mac and Windows, locked or unlocked.
 * From this point on no agent can read or act in it (only close it), and dialogs switch to owner mode.
 */
const handToOwner = async (
  id: string,
  session: OpenBrowser,
  checkoutUrl?: string
): Promise<{ text: string }> => {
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
        kind: "browser",
        mode: "page",
        site: host,
      }),
    ].join("\n"),
  };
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
  use: Exclude<BrowserUse, { kind: "close" | "start" }>
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  if (use.kind === "hand") {
    return await handToOwner(id, session, use.checkoutUrl);
  }
  if (use.kind === "captcha") return await holdForCaptcha(id, session);
  if (use.kind === "screenshot") {
    const image = await (await frontPageOf(session.browser)).screenshot();
    return { image: Buffer.from(image).toString("base64") };
  }
  if (use.kind === "look") return await viewOf(id, session, use.from);
  await act(session, use);
  return await viewOf(id, session);
};

/** A new browser on `url`, all of it within the limit: one that comes too late is closed, since no one knows its id. */
const startSession = async (
  { url }: Extract<BrowserUse, { kind: "start" }>,
  launch: Launch,
  limitMs?: number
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
      browser,
      idle: idleTimerOf(id),
      isBusy: false,
      isHis: false,
      lastUsedAt: clock().getTime(),
    });
    unreserve();
    try {
      return await runBrowserUse({ id, kind: "goto", url });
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
  startLimitMs?: number
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  if (use.kind === "start") {
    return await startSession(use, launch, startLimitMs);
  }
  const session = open.get(use.id);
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
