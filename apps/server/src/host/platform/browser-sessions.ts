import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { BrowserContext, Page } from "@browserbasehq/stagehand";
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
import type { BrowserUse, BrowserUseAnswer } from "./browser-use";
import type {
  BrowserTurnAction,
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
import { hasCardField, typeCard, typeTapped } from "./card-field";
import { type CheckoutBrowser, inShop, readCheckout } from "./checkout";
import { sellerOf, type ShoppingPages } from "./shopping-pages";

// Life's isolated headless browser, kept open between an agent's `life browser` commands: a throwaway profile with no
// sign-in, one per `start`, closed after `IDLE_MS` without a use. The agent is the one model here: it reads the page's
// accessibility tree and names an element by its id. Chrome may give that id to another element once the page changed,
// so an act goes on only while the same document still shows the element as the agent saw it.
//
// Two owner holds share this lifecycle:
// - `captcha`: reversible hold while the owner solves a CAPTCHA on a card (`life browser captcha`), then the browser
//   returns to the agent.
// - `page`: one-way hand-over for checkout, bank checks, or any full page (`life browser hand`): works while the
//   computer is locked on Mac and Windows; no agent reads or acts in it ever again, and closing the card destroys it.

const IDLE_MS = 5 * MIN;
/** How long a checkout waits for him to approve its card, and so that card's longest deadline. */
const APPROVAL_MS = 10 * MIN;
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

/** What a session needs of the browser it keeps. */
type KeptBrowser = Pick<
  IsolatedBrowserSession,
  | "answerDialog"
  | "close"
  | "pendingDialog"
  | "send"
  | "takeDialogs"
  | "takeOverDialogs"
> &
  Partial<
    Pick<IsolatedBrowserSession, "guardCheckout" | "localShop" | "resumeDialogs">
  > & {
    browser: { context: Pick<BrowserContext, "activePage" | "pages"> };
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
      /** Immutable host at hand-over time (so redirects to Stripe/3DS never break card ownership checks). */
      initialSite: string;
      isLooking: boolean;
      mode: "page";
      pageState: PageTurnState;
      since: number;
    };

/** A page's tree and the document it is of (when it began, in Chrome's own fine clock). */
interface PageTree {
  document: number;
  tree: string;
}

interface OpenBrowser {
  assignment?: string;
  browser: KeptBrowser;
  earlierTotal?: string;
  idle: ReturnType<typeof setTimeout>;
  isBusy: boolean;
  /** Handed to the owner one-way: never an agent's again. */
  isHis: boolean;
  ownerHold?: BrowserOwnerHold | undefined;
  paying?: boolean;
  shopping?: ShoppingPages;
  /** What the agent last saw. */
  shown?: PageTree;
}
const open = new Map<string, OpenBrowser>();
/** Recent reason why a `mode: "page"` browser ended so the phone distinguishes timeout from unexpected close. */
const endedReasons = new Map<string, "closed" | "timedOut">();
const MAX_ENDED_REASONS = 64;

const rememberEnded = (id: string, reason: "closed" | "timedOut"): void => {
  endedReasons.delete(id);
  endedReasons.set(id, reason);
  while (endedReasons.size > MAX_ENDED_REASONS) {
    const oldest = endedReasons.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    endedReasons.delete(oldest);
  }
};

const closeSession = async (
  id: string,
  reason?: "closed" | "timedOut"
): Promise<void> => {
  const session = open.get(id);
  if (reason !== undefined && session?.ownerHold?.mode === "page") {
    rememberEnded(id, reason);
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
const frontPageOf = async (browser: KeptBrowser): Promise<Page> => {
  const { context } = browser.browser;
  const page = (await context.activePage()) ?? (await context.pages())[0];
  if (page === undefined) {
    throw notDone("the browser has no page left: start again.");
  }
  return page;
};

const readTree = async (
  page: Page
): Promise<
  PageTree & {
    isLoaded: boolean;
    urlMap: Record<string, string>;
    xpathMap: Record<string, string>;
  }
> => {
  const { document, isLoaded } = await page.evaluate(() => ({
    document: performance.timeOrigin,
    isLoaded: globalThis.document.readyState === "complete",
  }));
  const { formattedTree, urlMap, xpathMap } = await page.snapshot();
  return { document, isLoaded, tree: formattedTree, urlMap, xpathMap };
};

/** The tree once the page loaded and reads the same twice, or as it is after `SETTLE_MS`; a read torn by a navigation is tried again. */
const settledTreeOf = async (
  page: Page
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
  session: OpenBrowser,
  use: Exclude<
    BrowserUse,
    { kind: "captcha" | "close" | "hand" | "look" | "screenshot" | "start" }
  >
): Promise<void> => {
  const { assignment, browser, shown } = session;
  const page = await frontPageOf(browser);
  if (use.kind === "goto") {
    await page.goto(use.url);
    return;
  }
  if (use.kind === "back") {
    await page.goBack();
    return;
  }
  let xpath: string | null = null;
  if (use.kind !== "press") {
    const now = await readTree(page);
    xpath = now.xpathMap[use.ref] ?? null;
    const seen = lineOf(shown?.tree ?? "", use.ref);
    if (
      xpath === null ||
      seen === undefined ||
      seen !== lineOf(now.tree, use.ref) ||
      now.document !== shown?.document
    ) {
      throw notDone(`${use.ref} is no longer what you saw: look again.`);
    }
    if (isOnCaptcha(xpath, now)) {
      throw notDone(CAPTCHA_IS_HIS);
    }
  }
  if (
    assignment !== undefined &&
    (use.kind === "click" || use.kind === "press")
  ) {
    const shopping = session.shopping;
    const path = xpath;
    if (
      (shopping !== undefined && page.pageId !== shopping.frameId) ||
      (await hasCardField(browser.send, shopping?.sessions()))
    ) {
      throw notDone("Use a purchase card or hand this checkout to the owner.");
    }
    const expr = `(()=>{
        const path=${JSON.stringify(path)};
        const el=path===null?document.activeElement:document.evaluate(path,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null).singleNodeValue;
        if(!el||el instanceof HTMLIFrameElement)return false;
        const link=el.closest("a[href]");
        if(path && link instanceof HTMLAnchorElement && link.protocol===location.protocol && new URL(link.href).origin===location.origin)return link.href;
        const control=el.closest("button,[role=button],a,input")??el;
        const submit=${use.kind === "press" && use.key === "Enter"} && el.form && [...document.querySelectorAll("button,input")].find(b=>b.form===el.form && ["submit","image"].includes(b.type));
        const words=[control,submit].filter(Boolean).flatMap(b=>[b.innerText,b.getAttribute("aria-label"),b.alt,b.type==="submit"?b.value:""]).join(" ");
        return !/\\p{Sc}|\\b[A-Z]{3}\\s*\\d|\\d\\s*[A-Z]{3}\\b/u.test(words);
      })()`;
    const action =
      shopping !== undefined
        ? await inShop({ send: browser.send, shopping }, expr)
        : await page.evaluate(expr);
    if (typeof action === "string") {
      await page.goto(action);
      return;
    }
    if (action !== true) {
      throw notDone("Use a purchase card or hand this checkout to the owner.");
    }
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
  attempted = false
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
    initialSite: host,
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
  const type = isTapped ? typeTapped : typeCard;
  return await type(session.browser.send, parts, () => {
    const current = open.get(id);
    return (
      mayGoOn() &&
      current === session &&
      current.isHis &&
      current.ownerHold?.mode === "page"
    );
  });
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
    view = await lookAtCaptchaView(hold, undefined, () => !open.has(id));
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

/** Session `id`'s owner hold: mode, when it began, and the initial site it is on; undefined when it has none. */
export const ownerHoldOf = (
  id: string
): { mode: "captcha" | "page"; since: number; site: string } | undefined => {
  const hold = open.get(id)?.ownerHold;
  if (hold === undefined) {
    return undefined;
  }
  return hold.mode === "captcha"
    ? { mode: "captcha", since: hold.since, site: hold.site }
    : { mode: "page", since: hold.since, site: hold.initialSite };
};

export const isBrowserOpen = (id: string): boolean => open.has(id);

/**
 * His look at the page held in browser `id`, after his action: its view, `busy` while another look runs, `solved`
 * once a CAPTCHA clears, `timedOut` if a page turn timed out, or `gone` if closed/broken.
 */
export const lookAtOwnerBrowser = async (
  id: string,
  action: BrowserTurnAction | undefined,
  options?: { canFillCard?: boolean; viewport?: BrowserViewport | undefined }
): Promise<BrowserView | "busy" | "gone" | "solved" | "timedOut"> => {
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
      const view = await withinLimit(
        lookAtCaptchaView(hold, action, isOver),
        closeHeld
      );
      return view ?? "solved";
    }
    const view = await withinLimit(
      lookAtPageView(
        session.browser,
        hold.pageState,
        action,
        options?.viewport,
        options?.canFillCard === true
      ),
      closeHeld
    );
    if (view === undefined) {
      await closeHeld();
      return "gone";
    }
    return view;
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
    return await handToOwner(id, session);
  }
  if (use.kind === "captcha") {
    return await holdForCaptcha(id, session);
  }
  if (use.kind === "screenshot") {
    const image = await (await frontPageOf(session.browser)).screenshot();
    return { image: Buffer.from(image).toString("base64") };
  }
  if (use.kind === "look") {
    return await viewOf(id, session, use.from);
  }
  await act(session, use);
  return await viewOf(id, session);
};

/** A new browser on `url`, all of it within the limit: one that comes too late is closed, since no one knows its id. */
const startSession = async (
  { url }: Extract<BrowserUse, { kind: "start" }>,
  launch: Launch,
  limitMs?: number,
  assignment?: string
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  const id = `web_${randomBytes(8).toString("hex")}`;
  let isLate = false;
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
    });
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
  return await withinLimit(
    start(),
    async () => {
      isLate = true;
      await closeSession(id);
    },
    limitMs
  );
};

/** One use of an agent's open browser (`life browser start`, `click`, …), one at a time per session. */
export const runBrowserUse = async (
  use: BrowserUse,
  launch: Launch = launchIsolatedBrowser,
  startLimitMs?: number,
  assignment?: string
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
  session.isBusy = true;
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
    if (open.has(use.id)) {
      clearTimeout(session.idle);
      const hold = ownerHoldOf(use.id);
      if (hold === undefined) {
        session.idle = idleTimerOf(use.id, IDLE_MS);
      } else if (hold.mode === "page") {
        session.idle = idleTimerOf(use.id, HIS_MS, "timedOut");
      } else {
        session.idle = ownerHoldTimerOf(use.id);
      }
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
        const page = await frontPageOf(session.browser);
        const url = await page.url();
        sellerOf(url, session.browser.localShop === true);
        session.shopping ??= await session.browser.guardCheckout!(
          new URL(url).origin
        );
        const b = { send: session.browser.send, shopping: session.shopping };
        const now = await readTree(page);
        const pathOf = (ref: string) => {
          const path = now.xpathMap[ref];
          if (
            path === undefined ||
            page.pageId !== b.shopping.frameId ||
            now.document !== session.shown?.document ||
            lineOf(now.tree, ref) === undefined ||
            lineOf(now.tree, ref) !== lineOf(session.shown.tree, ref)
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
            handToOwner(id, session, true),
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
