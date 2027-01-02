import { setTimeout as delay } from "node:timers/promises";

import type { Page } from "@browserbasehq/stagehand";
import { z } from "zod";

import { clock, SECOND } from "../../core/clock";
import { notDone } from "../../core/refused";
import type { Send } from "./browser-pipe";
import type { BrowserUse } from "./browser-use";
import { isCaptchaFocused, isCaptchaUrl } from "./browser-view";

// Page tree reading and agent DOM actions (`look`, `click`, `type`, `select`, `press`, `goto`, `back`) for Life's
// isolated headless browser sessions (`browser-sessions.ts`). Keeps CAPTCHA elements and frames strictly off-limits.

const SETTLE_MS = 8 * SECOND;
const POLL_MS = 250;
/** What one answer shows of a page's tree; `look --from` shows the rest. */
const TREE_CHARS = 20_000;
/** Chrome's own page for an address that didn't load. */
const ERROR_PAGE = "chrome-error:";
const CAPTCHA_IS_HIS =
  "a CAPTCHA is the owner's to solve, never yours: `life browser captcha <id>`, then ask the card it prints.";
/** Keys that only move on: an agent may leave a CAPTCHA its focus landed in. */
const MOVES_ON = /^(?:shift\+)?tab$/iu;

/** What a session needs of the page it drives. */
export type KeptPage = Pick<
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

/** A page's tree and the document it is of (when it began, in Chrome's own fine clock). */
export interface PageTree {
  document: number;
  tree: string;
}

export interface BrowserForActs {
  browser: {
    context: {
      activePage: () => Promise<KeptPage | undefined>;
      pages: () => Promise<KeptPage[]>;
    };
  };
  send: Send;
  takeDialogs: () => string[];
}

/** The page in front: a popup the last act opened, else the one it was on. */
export const frontPageOf = async (
  browser: Pick<BrowserForActs, "browser">
): Promise<KeptPage> => {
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
export const viewOfPage = async (
  id: string,
  session: { browser: BrowserForActs; shown?: PageTree },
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

/** Runs one agent DOM/navigation action on the front page, refusing anything that lands on a CAPTCHA. */
export const actOnPage = async (
  { browser, shown }: { browser: BrowserForActs; shown?: PageTree },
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
