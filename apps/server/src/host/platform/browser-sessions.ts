import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { BrowserContext, Page } from "@browserbasehq/stagehand";

import { clock, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import type { IsolatedBrowserSession } from "./browser-broker";
import { launchIsolatedBrowser } from "./browser-broker";
import type { BrowserUse, BrowserUseAnswer } from "./browser-use";

// Life's isolated browser, kept open between an agent's `life browser` commands: a throwaway profile with no sign-in, one
// per `start`, closed after `IDLE_MS` without a use. The agent is the one model here: it reads the page's accessibility
// tree and names an element by its id. Chrome may give that id to another element once the page changed, so an act goes on
// only while the same document still shows the element as the agent saw it.

const IDLE_MS = 10 * MIN;
const USE_LIMIT_MS = 60 * SECOND;
const SETTLE_MS = 8 * SECOND;
const POLL_MS = 250;
/** What one answer shows of a page's tree; `look --from` shows the rest. */
const TREE_CHARS = 20_000;
/** Chrome's own page for an address that didn't load. */
const ERROR_PAGE = "chrome-error:";
const TIMED_OUT = /timed out/iu;

/** What a session needs of the browser it keeps. */
type KeptBrowser = Pick<IsolatedBrowserSession, "close" | "takeDialogs"> & {
  browser: { context: Pick<BrowserContext, "activePage" | "pages"> };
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

const idleTimerOf = (id: string): ReturnType<typeof setTimeout> => {
  const timer = setTimeout(() => {
    closeSession(id).catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "browser-sessions.idle" });
    });
  }, IDLE_MS);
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
  { browser, shown }: OpenBrowser,
  use: Exclude<BrowserUse, { kind: "close" | "look" | "screenshot" | "start" }>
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
  const element = page.locator(`xpath=${xpath}`);
  if (use.kind === "click") {
    await element.click();
  } else if (use.kind === "type") {
    await element.fill(use.text);
  } else {
    await element.selectOption(use.option);
  }
};

const runUse = async (
  id: string,
  session: OpenBrowser,
  use: Exclude<BrowserUse, { kind: "close" | "start" }>
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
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
  url: string,
  launch: () => Promise<KeptBrowser>,
  limitMs?: number
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  const id = `web_${randomBytes(8).toString("hex")}`;
  let isLate = false;
  const start = async () => {
    const browser = await launch();
    if (isLate) {
      await browser.close();
      throw notDone("the browser came too late.");
    }
    open.set(id, { browser, idle: idleTimerOf(id), isBusy: false });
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
  launch: () => Promise<KeptBrowser> = launchIsolatedBrowser,
  startLimitMs?: number
): Promise<Exclude<BrowserUseAnswer, { error: string }>> => {
  if (use.kind === "start") {
    return await startSession(use.url, launch, startLimitMs);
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
        `${error.message}. The page may hang: look again, or close this browser and start a new one.`
      );
    }
    throw error;
  } finally {
    session.isBusy = false;
    if (open.has(use.id)) {
      session.idle = idleTimerOf(use.id);
    }
  }
};
