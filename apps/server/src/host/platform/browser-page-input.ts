import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import type { OwnerBrowserDialog } from "./browser-broker";
import {
  evaluateAcrossTargets,
  selectOptionScript,
} from "./browser-page-inspect";
import type { Send } from "./browser-pipe";
import type {
  BrowserTurnAction,
  BrowserTurnApplied,
  BrowserTurnKey,
  BrowserViewport,
} from "./browser-view";
import { dispatchDrag } from "./browser-view";

// CDP input event dispatch for full-page handed-over browser turns (`scope: "page"`).

const ACTION_SETTLE_MS = 120;
const NAV_SETTLE_MS = 180;

export const NavHistory = z.object({
  currentIndex: z.number(),
  entries: z.array(z.object({ id: z.number(), url: z.string() })),
});

/** Minimal page handle `lookAtPageView` needs (satisfied by Stagehand `Page`). */
export interface PageLike {
  pageId: string;
}

/** What `lookAtPageView` needs of the browser session. */
export interface PageTurnBrowser {
  answerDialog: (accept: boolean, promptText?: string) => Promise<void>;
  browser: {
    context: {
      activePage: () => PageLike | Promise<PageLike | undefined> | undefined;
      pages: () => PageLike[] | Promise<PageLike[]>;
    };
  };
  pendingDialog: () => OwnerBrowserDialog | undefined;
  send: Send;
}

/** Strict CDP key descriptors for the `scope: "page"` allowlist. */
const KEY_SPECS: Record<
  BrowserTurnKey,
  { code: string; key: string; text?: string; windowsVirtualKeyCode: number }
> = {
  ArrowDown: { code: "ArrowDown", key: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", key: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: {
    code: "ArrowRight",
    key: "ArrowRight",
    windowsVirtualKeyCode: 39,
  },
  ArrowUp: { code: "ArrowUp", key: "ArrowUp", windowsVirtualKeyCode: 38 },
  Backspace: { code: "Backspace", key: "Backspace", windowsVirtualKeyCode: 8 },
  Delete: { code: "Delete", key: "Delete", windowsVirtualKeyCode: 46 },
  End: { code: "End", key: "End", windowsVirtualKeyCode: 35 },
  Enter: {
    code: "Enter",
    key: "Enter",
    text: "\r",
    windowsVirtualKeyCode: 13,
  },
  Escape: { code: "Escape", key: "Escape", windowsVirtualKeyCode: 27 },
  Home: { code: "Home", key: "Home", windowsVirtualKeyCode: 36 },
  Space: { code: "Space", key: " ", text: " ", windowsVirtualKeyCode: 32 },
  Tab: { code: "Tab", key: "Tab", windowsVirtualKeyCode: 9 },
};

const isInViewport = (
  viewport: BrowserViewport,
  x: number,
  y: number
): boolean =>
  Number.isFinite(x) &&
  Number.isFinite(y) &&
  x >= 0 &&
  y >= 0 &&
  x < viewport.width &&
  y < viewport.height;

const dispatchKey = async (
  send: Send,
  session: string,
  key: BrowserTurnKey
): Promise<void> => {
  const spec = KEY_SPECS[key];
  await send(
    "Input.dispatchKeyEvent",
    {
      code: spec.code,
      key: spec.key,
      type: spec.text === undefined ? "rawKeyDown" : "keyDown",
      ...(spec.text === undefined
        ? {}
        : { text: spec.text, unmodifiedText: spec.text }),
      windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
    },
    session
  );
  await send(
    "Input.dispatchKeyEvent",
    {
      code: spec.code,
      key: spec.key,
      type: "keyUp",
      windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
    },
    session
  );
};

export const applyPageAction = async (
  browser: PageTurnBrowser,
  session: string,
  page: PageLike,
  pages: PageLike[],
  viewport: BrowserViewport,
  action: BrowserTurnAction
): Promise<{ applied: BrowserTurnApplied; needsReattach: boolean }> => {
  const { send } = browser;
  if (action.kind === "dialog") {
    if (browser.pendingDialog() === undefined) {
      return { applied: "stale", needsReattach: false };
    }
    await browser.answerDialog(action.accept, action.promptText);
    await delay(ACTION_SETTLE_MS);
    return { applied: "sent", needsReattach: false };
  }
  if (action.kind === "closeTab") {
    // Ignore stale Close window taps if the popup already closed itself so the main checkout tab stays open.
    if (pages.length <= 1) {
      return { applied: "stale", needsReattach: false };
    }
    await send("Target.closeTarget", { targetId: page.pageId });
    await delay(NAV_SETTLE_MS);
    return { applied: "sent", needsReattach: true };
  }
  if (action.kind === "back") {
    const history = NavHistory.parse(
      await send("Page.getNavigationHistory", {}, session)
    );
    const prev = history.entries[history.currentIndex - 1];
    if (prev !== undefined) {
      await send("Page.navigateToHistoryEntry", { entryId: prev.id }, session);
      await delay(NAV_SETTLE_MS);
      return { applied: "sent", needsReattach: false };
    }
    return { applied: "stale", needsReattach: false };
  }
  if (action.kind === "press") {
    if (!isInViewport(viewport, action.x, action.y)) {
      return { applied: "missed", needsReattach: false };
    }
    const at = { x: action.x, y: action.y };
    await send(
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", ...at },
      session
    );
    await send(
      "Input.dispatchMouseEvent",
      { button: "left", clickCount: 1, type: "mousePressed", ...at },
      session
    );
    await send(
      "Input.dispatchMouseEvent",
      { button: "left", clickCount: 1, type: "mouseReleased", ...at },
      session
    );
    await delay(ACTION_SETTLE_MS);
    return { applied: "sent", needsReattach: true };
  }
  if (action.kind === "drag") {
    if (
      !isInViewport(viewport, action.fromX, action.fromY) ||
      !isInViewport(viewport, action.toX, action.toY)
    ) {
      return { applied: "missed", needsReattach: false };
    }
    await dispatchDrag(
      send,
      session,
      { x: action.fromX, y: action.fromY },
      { x: action.toX, y: action.toY }
    );
    return { applied: "sent", needsReattach: true };
  }
  if (action.kind === "scroll") {
    if (!isInViewport(viewport, action.x, action.y)) {
      return { applied: "missed", needsReattach: false };
    }
    await send(
      "Input.dispatchMouseEvent",
      {
        deltaX: action.dx,
        deltaY: action.dy,
        type: "mouseWheel",
        x: action.x,
        y: action.y,
      },
      session
    );
    await delay(ACTION_SETTLE_MS);
    return { applied: "sent", needsReattach: false };
  }
  if (action.kind === "text") {
    await send("Input.insertText", { text: action.text }, session);
    await delay(ACTION_SETTLE_MS);
    return { applied: "sent", needsReattach: false };
  }
  if (action.kind === "key") {
    await dispatchKey(send, session, action.key);
    await delay(ACTION_SETTLE_MS);
    return { applied: "sent", needsReattach: false };
  }
  // action.kind === "select"
  const outcome = await evaluateAcrossTargets(
    send,
    session,
    selectOptionScript(action.index)
  );
  await delay(ACTION_SETTLE_MS);
  return {
    applied: outcome === "ok" ? "sent" : "missed",
    needsReattach: false,
  };
};
