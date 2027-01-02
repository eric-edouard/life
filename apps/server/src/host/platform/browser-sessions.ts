import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { BrowserContext, Page } from "@browserbasehq/stagehand";
import { z } from "zod";

import { clock, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { isScreenOnPhone } from "../../core/settings";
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
import { typeCard, typeTapped } from "./card-field";
import { hostPlatform } from "./host-platform";

// Life's isolated browser, kept open between an agent's `life browser` commands: a throwaway profile with no sign-in, one
// per `start`, closed after `IDLE_MS` without a use. The agent is the one model here: it reads the page's accessibility
// tree and names an element by its id. Chrome may give that id to another element once the page changed, so an act goes on
// only while the same document still shows the element as the agent saw it. A shopping browser can be handed to the owner,
// who pays with his own hands on "See my computer": from then on no agent reads it or acts in it, since his card shows there.
// A page's CAPTCHA is his too: an agent's click, text or key never reaches one, and while he solves it from a card the
// browser is held for him (`captcha`), then the agent's again.

const IDLE_MS = 10 * MIN;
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
  "close" | "leaveDialogs" | "send" | "takeDialogs"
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

/** Run in the page before a click is sent through it: a disabled control ignores that click, as it does a mouse's. */
const IGNORE_DISABLED = `addEventListener("click", (e) => {
  if (e.composedPath()[0].closest?.(":disabled")) { e.preventDefault(); e.stopImmediatePropagation(); }
}, { capture: true, once: true })`;

/** Makes the next click sent through the page count as a mouse's: its new tab opens, and a disabled control ignores it. */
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
    { expression: IGNORE_DISABLED, userGesture: true },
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
  session: OpenBrowser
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
  limitMs?: number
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
      browser,
      idle: idleTimerOf(id),
      isBusy: false,
      isHis: false,
      isShopping: isShopping === true,
    });
    try {
      return await runBrowserUse({ id, kind: "goto", url });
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
  startLimitMs?: number
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  if (use.kind === "start") {
    if (use.isShopping === true && !hostPlatform.handsBrowserToOwner) {
      throw notDone(
        "a browser can't be handed to the owner on this computer yet."
      );
    }
    return await startSession(use, launch, startLimitMs);
  }
  const session = open.get(use.id);
  if (use.kind === "close") {
    await closeSession(use.id);
    return { text: session === undefined ? "Already closed." : "Closed." };
  }
  if (session === undefined) {
    throw notDone(
      "this browser is closed (10 minutes without a use, or Life restarted): start again."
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
          ? idleTimerOf(use.id, use.kind === "hand" ? HIS_MS : IDLE_MS)
          : ownerHoldTimerOf(use.id);
    }
  }
};
