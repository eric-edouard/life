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

const IDLE_MS = 10 * MIN;
/** How long he has a browser handed to him. */
const HIS_MS = 30 * MIN;
const HIS_CHECK_MS = 5 * SECOND;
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
  PageTree & { isLoaded: boolean; xpathMap: Record<string, string> }
> => {
  const { document, isLoaded } = await page.evaluate(() => ({
    document: performance.timeOrigin,
    isLoaded: globalThis.document.readyState === "complete",
  }));
  const { formattedTree, xpathMap } = await page.snapshot();
  return { document, isLoaded, tree: formattedTree, xpathMap };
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

const act = async (
  { browser, shown, isShopping }: OpenBrowser,
  use: Exclude<
    BrowserUse,
    { kind: "close" | "hand" | "look" | "screenshot" | "start" }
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

const runUse = async (
  id: string,
  session: OpenBrowser,
  use: Exclude<BrowserUse, { kind: "close" | "start" }>
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  if (use.kind === "hand") {
    return await handToOwner(id, session);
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
      "this browser is closed (10 minutes without a use, or Life restarted): start again."
    );
  }
  if (session.isHis) {
    throw notDone(
      "the owner has this browser: his answer on your card says how it ended."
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
      session.idle = idleTimerOf(
        use.id,
        open.get(use.id)?.isHis === true ? HIS_MS : IDLE_MS
      );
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
      Date.parse(deadline) <= clock().getTime() + IDLE_MS
    )
  )
    throw notDone("Set the deadline within ten minutes.");
  session.isBusy = true;
  clearTimeout(session.idle);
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
        return checked;
      })(),
      () => closeSession(id),
      15000
    );
  } finally {
    session.isBusy = false;
    if (open.has(id)) session.idle = idleTimerOf(id);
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
