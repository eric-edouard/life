import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { BrowserContext, Page } from "@browserbasehq/stagehand";
import { z } from "zod";

import { clock, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { isScreenOnPhone } from "../../core/settings";
import type { Purchase } from "../../memory/asks/needs";
import { recordHandOver } from "../../memory/owner-requests/owner-request-after-answer";
import type { IsolatedBrowserSession } from "./browser-broker";
import { launchIsolatedBrowser } from "./browser-broker";
import type { BrowserUse, BrowserUseAnswer } from "./browser-use";
import type {
  BrowserTurnAction,
  BrowserView,
  BrowserViewPage,
} from "./browser-view";
import {
  isCaptchaFocused,
  isCaptchaUrl,
  lookAtCaptchaView,
  shapeForCaptcha,
  unshapeForCaptcha,
} from "./browser-view";
import type { CardPart } from "./card-field";
import { hasCardField, typeCard, typeTapped } from "./card-field";
import { inShop, readCheckout, type CheckoutBrowser } from "./checkout";
import { hostPlatform } from "./host-platform";
import { sellerOf } from "./shopping-pages";

// Life's isolated browser, kept open between an agent's `life browser` commands: a throwaway profile with no sign-in, one
// per `start`, closed after `IDLE_MS` without a use. The agent is the one model here: it reads the page's accessibility
// tree and names an element by its id. Chrome may give that id to another element once the page changed, so an act goes on
// only while the same document still shows the element as the agent saw it. A shopping browser can be handed to the owner,
// who pays with his own hands on "See my computer": from then on no agent reads it or acts in it, since his card shows there.
// A page's CAPTCHA is his too: an agent's click, text or key never reaches one, and while he solves it from a card the
// browser is held for him (`captcha`), then the agent's again.

const IDLE_MS = 5 * MIN;
/** How long a checkout waits for him to approve its card, and so that card's longest deadline. */
const APPROVAL_MS = 10 * MIN;
/** How long he has a browser handed to him. */
const HIS_MS = 30 * MIN;
const HIS_CHECK_MS = 5 * SECOND;
/** How long a page's CAPTCHA waits on him, before the browser is the agent's again. */
const CAPTCHA_MS = 30 * MIN;
/** What the pipe says once Chrome is gone. */
const BROWSER_GONE = "Chrome closed";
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
  "shopping" | "close" | "leaveDialogs" | "send" | "takeDialogs"
> & {
  browser: { context: Pick<BrowserContext, "activePage" | "pages"> };
};

type Launch = (options: { hasWindow: boolean }) => Promise<KeptBrowser>;

/** A page held for the owner to act on (e.g. a CAPTCHA). */
interface BrowserOwnerHold extends BrowserViewPage {
  isLooking: boolean;
  /** When the hold began. */
  since: number;
  /** The site, as its card names it. */
  site: string;
}

/** A page's tree and the document it is of (when it began, in Chrome's own fine clock). */
interface PageTree {
  document: number;
  tree: string;
}

interface OpenBrowser {
  assignment?: string;
  paying?: boolean;
  earlierTotal?: string;
  browser: KeptBrowser;
  idle: ReturnType<typeof setTimeout>;
  isBusy: boolean;
  /** Handed to the owner: never an agent's again. */
  isHis: boolean;
  isShopping: boolean;
  ownerHold?: BrowserOwnerHold | undefined;
  /** What the agent last saw. */
  shown?: PageTree;
}
const open = new Map<string, OpenBrowser>();

const closeSession = async (id: string): Promise<void> => {
  const session = open.get(id);
  open.delete(id);
  clearTimeout(session?.idle);
  await session?.browser.close();
};

/** Closes every browser an agent left open: the gateway is about to stop. */
export const closeBrowserSessions = async (): Promise<void> => {
  await Promise.all([...open.keys()].map(closeSession));
};

const idleTimerOf = (
  id: string,
  ms = IDLE_MS
): ReturnType<typeof setTimeout> => {
  const timer = setTimeout(() => {
    closeSession(id).catch((error: unknown) => {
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

/**
 * Run in the page before a click is sent through it: a disabled control ignores that click, as it does a mouse's, and what
 * would open a new tab opens in this one, since a new tab brings the hidden window in front of the owner.
 */
const BEFORE_CLICK = `(() => {
  const here = (url) => { if (url) location.assign(url); return window; };
  here.real = window.open?.real ?? window.open;
  window.open = here;
  // A click lets a page open a tab for 5 s. Then it is as it was, for the owner's own clicks.
  setTimeout(() => { if (window.open === here) window.open = here.real; }, 5000);
})();
addEventListener("click", (e) => {
  const on = e.composedPath()[0];
  if (on.closest?.(":disabled")) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  const button = on.closest?.("button,input") ?? on;
  for (const el of [on.closest?.("a[target],area[target]"), button, button.form]) {
    el?.removeAttribute?.("target");
    el?.removeAttribute?.("formtarget");
  }
}, { capture: true, once: true })`;

/** Ends that early: the next click is the owner's, or Life's on Pay, where a bank may open its own window. */
const letTabsOpen = async (page: Page): Promise<void> => {
  await page.evaluate(
    "void (window.open?.real && (window.open = window.open.real))"
  );
};

/** Makes the next click sent through the page count as a mouse's, within this tab. */
const readyForSentClick = async (
  { send }: KeptBrowser,
  page: Page
): Promise<void> => {
  const { sessionId } = z.object({ sessionId: z.string() }).parse(
    await send("Target.attachToTarget", {
      flatten: true,
      targetId: page.pageId,
    })
  );
  await send(
    "Runtime.evaluate",
    { expression: BEFORE_CLICK, userGesture: true },
    sessionId
  );
  await send("Target.detachFromTarget", { sessionId });
};

const act = async (
  { browser, isShopping, shown }: OpenBrowser,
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
  if (isShopping && (use.kind === "click" || use.kind === "press")) {
    const shopping = browser.shopping;
    const path = xpath;
    if (
      !shopping ||
      page.pageId !== shopping.frameId ||
      (await hasCardField(browser.send, shopping.sessions()))
    )
      throw notDone("Use a purchase card or hand this checkout to the owner.");
    const action = await inShop(
      { shopping, send: browser.send },
      `(()=>{
        const path=${JSON.stringify(path)};
        const el=path===null?document.activeElement:document.evaluate(path,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null).singleNodeValue;
        if(!el||el instanceof HTMLIFrameElement)return false;
        const link=el.closest("a[href]");
        if(path && link instanceof HTMLAnchorElement && link.protocol===location.protocol && new URL(link.href).origin===location.origin)return link.href;
        const control=el.closest("button,[role=button],a,input")??el;
        const submit=${use.kind === "press" && use.key === "Enter"} && el.form && [...document.querySelectorAll("button,input")].find(b=>b.form===el.form && ["submit","image"].includes(b.type));
        const words=[control,submit].filter(Boolean).flatMap(b=>[b.innerText,b.getAttribute("aria-label"),b.alt,b.type==="submit"?b.value:""]).join(" ");
        return !/\\p{Sc}|\\b[A-Z]{3}\\s*\\d|\\d\\s*[A-Z]{3}\\b/u.test(words);
      })()`
    );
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
  if (use.kind === "click" && isShopping) {
    // Chrome silently drops real mouse clicks in a minimised window.
    // shortcut: a control that answers only to pointer events stays still, when a shop needs one.
    await readyForSentClick(browser, page);
    await element.sendClickEvent();
  } else if (use.kind === "click") {
    await element.click();
  } else if (use.kind === "type") {
    await element.fill(use.text);
  } else {
    await element.selectOption(use.option);
  }
};

const Targets = z.object({
  targetInfos: z.array(z.object({ targetId: z.string(), type: z.string() })),
});
const Window = z.object({
  bounds: z.object({
    height: z.number(),
    left: z.number(),
    top: z.number(),
    width: z.number(),
  }),
  windowId: z.number(),
});
const Display = z.object({
  availLeft: z.number(),
  availTop: z.number(),
  height: z.number(),
  width: z.number(),
});
/** The menu bar's most: a display whose free space starts lower is not the main one. */
const MENU_BAR_MAX = 100;

const pageIdsOf = async (browser: KeptBrowser): Promise<string[]> =>
  Targets.parse(await browser.send("Target.getTargets", {}))
    .targetInfos.filter((t) => t.type === "page")
    .map((t) => t.targetId);

/** Whether he closed its last window or quit it. One slow to answer may be at its payment: that is no close. */
const isClosedByHim = async (browser: KeptBrowser): Promise<boolean> => {
  try {
    return (await pageIdsOf(browser)).length === 0;
  } catch (error) {
    return error instanceof Error && error.message.includes(BROWSER_GONE);
  }
};

/** Closes a browser of his as soon as he is done with it: its profile holds what he typed. */
const watchHis = async (id: string, session: OpenBrowser): Promise<void> => {
  while (open.get(id) === session) {
    if (await isClosedByHim(session.browser)) {
      await closeSession(id);
      return;
    }
    await delay(HIS_CHECK_MS, undefined, { ref: false });
  }
};

/** Brings the browser in front on the owner's computer and says where it stands on the screen, for the card's `computerFocus`. */
const handToOwner = async (
  id: string,
  session: OpenBrowser,
  attempted = false
): Promise<{ text: string }> => {
  if (!session.isShopping) {
    throw notDone(
      "only a browser started with --shop can be handed over: it has a window."
    );
  }
  if (!isScreenOnPhone()) {
    throw notDone(
      "his computer's screen on his phone is off, so he couldn't pay from it: ask him to turn it on in Settings → Computer. The browser is still yours."
    );
  }
  const { send } = session.browser;
  const page = await frontPageOf(session.browser);
  const { pageId: targetId } = page;
  if (!(await pageIdsOf(session.browser)).includes(targetId)) {
    throw notDone("Life can't tell which tab is in front: look again.");
  }
  const screen = Display.parse(
    await page.evaluate(
      "(({ availLeft, availTop, height, width }) => ({ availLeft, availTop, height, width }))(screen)"
    )
  );
  const { windowId } = Window.parse(
    await send("Browser.getWindowForTarget", { targetId })
  );
  if ((await hostPlatform.readIsLocked()) !== false)
    throw notDone("Unlock your computer first.");
  const { shopping } = session.browser;
  if (
    !shopping ||
    session.assignment === undefined ||
    targetId !== shopping.frameId
  )
    throw notDone(
      "This shopping browser needs its own assignment and one shop tab."
    );
  await send(
    "Emulation.setFocusEmulationEnabled",
    { enabled: false },
    shopping.sessionId,
    2000
  );
  await letTabsOpen(page);
  const address = await page.url();
  const seller = sellerOf(address, shopping.local);
  if (!attempted)
    await recordHandOver(
      { kind: "hand", assignment: session.assignment, browser: id, seller },
      () => open.get(id) === session && isScreenOnPhone()
    );
  if (
    open.get(id) !== session ||
    !isScreenOnPhone() ||
    (await page.url()) !== address ||
    (await hostPlatform.readIsLocked()) !== false
  )
    throw notDone(
      "The hand-over stopped. Check the purchase before trying again."
    );
  shopping.hand();
  // First his, then shown: whatever fails from here, no agent reads what he types and Life answers no dialog of his.
  session.isHis = true;
  session.browser.leaveDialogs();
  watchHis(id, session).catch((error: unknown) => {
    log("run.error", { ...errorOf(error), step: "browser-sessions.his" });
  });
  try {
    await send("Browser.setWindowBounds", {
      bounds: { windowState: "normal" },
      windowId,
    });
    await send("Target.activateTarget", { targetId });
    const { bounds } = Window.parse(
      await send("Browser.getWindowForTarget", { targetId })
    );
    const { height, left, top, width } = bounds;
    // The phone shows the front window's display. Its origin is known for the main one alone, so elsewhere no focus is given.
    const isOnMain =
      screen.availLeft === 0 &&
      screen.availTop >= 0 &&
      screen.availTop < MENU_BAR_MAX &&
      left >= 0 &&
      top >= 0 &&
      left + width < screen.width &&
      top + height < screen.height;
    return {
      text: [
        "The owner has this browser now, for 30 minutes. You can only close it.",
        `Ask how it ended on this assignment with purchaseReport for ${id}.`,
        ...(isOnMain
          ? [
              `computerFocus: ${JSON.stringify({
                height: height / screen.height,
                width: width / screen.width,
                x: left / screen.width,
                y: top / screen.height,
              })}`,
            ]
          : []),
      ].join("\n"),
    };
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "browser-sessions.hand" });
    throw notDone(
      "the hand-over failed halfway, and the page may be in front of the owner: ask whether it is there and whether they paid, before you close this browser or start the purchase again."
    );
  }
};

/** Whether a browser of Life's is in his hands now, so his phone offers to fill his card there. */
export const isBrowserHis = (): boolean =>
  [...open.values()].some(({ isHis }) => isHis);

/**
 * Types his card into a browser handed to him, never one an agent still has: into the fields the page names for it, or,
 * `isTapped`, its one part into the field he tapped. Which parts the page then holds. It stops once `mayGoOn` says no.
 */
export const fillCard = async (
  parts: CardPart[],
  isTapped: boolean,
  mayGoOn: () => boolean
): Promise<CardPart["part"][]> => {
  const type = isTapped ? typeTapped : typeCard;
  const failures: unknown[] = [];
  for (const { browser, isHis } of open.values()) {
    if (isHis) {
      try {
        const filled = await type(browser.send, parts, mayGoOn);
        if (filled.length > 0) {
          return filled;
        }
      } catch (error) {
        // One he just closed: the other may be the shop's.
        failures.push(error);
      }
    }
  }
  if (failures.length > 0) {
    throw failures[0];
  }
  return [];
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

/** Ends session `id`'s owner hold: the page has its own shape back and the browser is its agent's again. */
export const releaseOwnerBrowser = async (id: string): Promise<void> => {
  const session = open.get(id);
  const hold = session?.ownerHold;
  if (session === undefined || hold === undefined) {
    return;
  }
  session.ownerHold = undefined;
  clearTimeout(session.idle);
  session.idle = idleTimerOf(id);
  await unshapeForCaptcha(hold);
  await hold.send("Target.detachFromTarget", { sessionId: hold.session });
};

/** Gives the browser back once he had his time. */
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
  session.ownerHold = {
    isLooking: false,
    send,
    session: sessionId,
    since: clock().getTime(),
    site: host,
  };
  let view: BrowserView | undefined;
  try {
    await shapeForCaptcha(session.ownerHold);
    view = await lookAtCaptchaView(
      session.ownerHold,
      undefined,
      () => !open.has(id)
    );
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
      'Ask the card now, with this need (`fetch("ask/captcha")`):',
      JSON.stringify({ browser: id, kind: "captcha", site: host }),
    ].join("\n"),
  };
};

/** Session `id`'s owner hold: when it began and the site it is on; undefined when it has none. */
export const ownerHoldOf = (
  id: string
): { since: number; site: string } | undefined => open.get(id)?.ownerHold;

export const isBrowserOpen = (id: string): boolean => open.has(id);

/**
 * His look at the page held in browser `id`, after his action: its view, `busy` while another look runs, `solved`
 * once the page shows no CAPTCHA; the hold stays until `releaseOwnerBrowser`. A browser that fails him is closed.
 */
export const lookAtOwnerBrowser = async (
  id: string,
  action: BrowserTurnAction | undefined
): Promise<BrowserView | "busy" | "gone" | "solved"> => {
  const hold = open.get(id)?.ownerHold;
  if (hold === undefined) {
    return "gone";
  }
  if (hold.isLooking) {
    return "busy";
  }
  hold.isLooking = true;
  // Once the hold ended under this look, the browser is its agent's again: the look fails alone.
  const isOver = (): boolean => open.get(id)?.ownerHold !== hold;
  const closeHeld = async (): Promise<void> => {
    if (!isOver()) {
      await closeSession(id);
    }
  };
  try {
    const view = await withinLimit(
      lookAtCaptchaView(hold, action, isOver),
      closeHeld
    );
    return view ?? "solved";
  } catch (error) {
    if (!isOver()) {
      log("run.error", { ...errorOf(error), step: "browser-sessions.captcha" });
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
  { isShopping, url }: Extract<BrowserUse, { kind: "start" }>,
  launch: Launch,
  limitMs?: number,
  assignment?: string
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  const id = `web_${randomBytes(8).toString("hex")}`;
  let isLate = false;
  const start = async () => {
    const browser = await launch({ hasWindow: isShopping === true });
    if (isLate) {
      await browser.close();
      throw notDone("the browser came too late.");
    }
    open.set(id, {
      assignment,
      browser,
      idle: idleTimerOf(id),
      isBusy: false,
      isHis: false,
      isShopping: isShopping === true,
    });
    try {
      return await runBrowserUse(
        { id, kind: "goto", url },
        launch,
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
    if (use.isShopping === true && !hostPlatform.handsBrowserToOwner) {
      throw notDone(
        "a browser can't be handed to the owner on this computer yet."
      );
    }
    if (use.isShopping === true && assignment === undefined)
      throw notDone("Start shopping from an open worker assignment.");
    return await startSession(
      use,
      launch,
      startLimitMs,
      use.isShopping === true ? assignment : undefined
    );
  }
  const session = open.get(use.id);
  if (
    session?.paying === true ||
    (session?.isShopping === true && session.assignment !== assignment)
  )
    throw notDone("This browser is unavailable.");
  if (use.kind === "close") {
    await closeSession(use.id);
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
      session.idle =
        ownerHoldOf(use.id) === undefined
          ? idleTimerOf(
              use.id,
              open.get(use.id)?.isHis === true ? HIS_MS : IDLE_MS
            )
          : ownerHoldTimerOf(use.id);
    }
  }
};

function shoppingSession(id: string, assignment: string) {
  const session = open.get(id);
  if (
    session?.isShopping !== true ||
    session.assignment !== assignment ||
    session.isHis ||
    session.isBusy ||
    session.ownerHold !== undefined ||
    session.paying === true ||
    !session.browser.shopping
  )
    throw notDone(
      "This checkout is closed, busy or belongs to another assignment."
    );
  const b = { send: session.browser.send, shopping: session.browser.shopping };
  return { b, session };
}

/** Freeze the exact button the worker saw, in the gateway process that holds the live page. */
export async function inspectPurchase(
  need: Purchase,
  assignment: string,
  deadline: string
) {
  const id = need.browser;
  const { session, b } = shoppingSession(id, assignment);
  if (
    !(
      Date.parse(deadline) > clock().getTime() &&
      Date.parse(deadline) <= clock().getTime() + APPROVAL_MS
    )
  )
    throw notDone("Set the deadline within ten minutes.");
  session.isBusy = true;
  clearTimeout(session.idle);
  let wait = IDLE_MS;
  try {
    return await withinLimit(
      (async () => {
        const page = await frontPageOf(session.browser);
        const now = await readTree(page);
        const pathOf = (ref: string) => {
          const path = now.xpathMap[ref];
          if (
            path === undefined ||
            page.pageId !== b.shopping.frameId ||
            now.document !== session.shown?.document ||
            lineOf(now.tree, ref) === undefined ||
            lineOf(now.tree, ref) !== lineOf(session.shown.tree, ref)
          )
            throw notDone("Look at this checkout again.");
          return path;
        };
        const checked = await readCheckout(
          b,
          need,
          pathOf(need.button),
          pathOf(need.row)
        );
        if (checked.checkout && session.earlierTotal !== undefined)
          checked.checkout.earlierTotal = session.earlierTotal;
        wait = APPROVAL_MS;
        return checked;
      })(),
      () => closeSession(id),
      15000
    );
  } finally {
    session.isBusy = false;
    if (open.has(id)) session.idle = idleTimerOf(id, wait);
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
  const { session, b } = shoppingSession(id, assignment);
  session.paying = true;
  clearTimeout(session.idle);
  session.browser.leaveDialogs();
  const alive = () => open.get(id) === session && session.paying === true;
  try {
    await withinLimit(
      frontPageOf(session.browser).then(letTabsOpen),
      () => closeSession(id),
      15_000
    );
    return await withinLimit(
      run(
        b,
        async () => {
          const { text } = await withinLimit(
            handToOwner(id, session, true),
            () => closeSession(id),
            15000
          );
          session.paying = false;
          session.idle = idleTimerOf(id, HIS_MS);
          return text;
        },
        alive
      ),
      () => closeSession(id),
      11 * MIN
    );
  } catch (error) {
    if (error instanceof CheckoutChanged && alive()) {
      session.browser.leaveDialogs(false);
      session.earlierTotal = error.earlierTotal;
      session.shown = undefined;
      session.paying = false;
      session.idle = idleTimerOf(id);
    }
    throw error;
  } finally {
    if (!session.isHis && session.paying) await closeSession(id);
  }
}
