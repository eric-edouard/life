import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { OwnerBrowserDialog } from "./browser-broker";
import type { PageLike, PageTurnBrowser } from "./browser-page-input";
import { applyPageAction, NavHistory } from "./browser-page-input";
import {
  evaluateAcrossTargets,
  INSPECT_FOCUSED_SCRIPT,
  InspectPayload,
} from "./browser-page-inspect";
import type { Send } from "./browser-pipe";
import type {
  BrowserTurnAction,
  BrowserTurnApplied,
  BrowserTurnFocusedField,
  BrowserTurnLook,
  BrowserTurnSelect,
  BrowserView,
  BrowserViewport,
} from "./browser-view";

// Full-page `scope: "page"` viewport and session engine for one-way handed-over browser turns (checkout, 3-D Secure
// bank checks, and any page handed to the owner while the computer is locked). Tracks the active tab and popups
// dynamically, surfaces headless JS dialogs without freezing Chrome, and keeps JPEG screenshots in memory alone.

const DEFAULT_VIEWPORT: BrowserViewport = { height: 760, width: 400 };
const MIN_WIDTH = 320;
const MAX_WIDTH = 600;
const MIN_HEIGHT = 480;
const MAX_HEIGHT = 1200;
const DEVICE_SCALE = 2;
const JPEG_QUALITY = 75;

const Attached = z.object({ sessionId: z.string() });
const Shot = z.object({ data: z.string() });

/** Per-hold active CDP session & frame cache so viewport override and Page events stay live across polls. */
export interface PageTurnState {
  activeSession?: {
    pageId: string;
    sessionId: string;
    shapeKey: string;
  };
  isPopup: boolean;
  lastView?: BrowserView | undefined;
}

export const createPageTurnState = (): PageTurnState => ({
  isPopup: false,
});

export const clampViewport = (
  viewport: BrowserViewport | undefined
): BrowserViewport => ({
  height: Math.round(
    Math.min(
      MAX_HEIGHT,
      Math.max(MIN_HEIGHT, viewport?.height ?? DEFAULT_VIEWPORT.height)
    )
  ),
  width: Math.round(
    Math.min(
      MAX_WIDTH,
      Math.max(MIN_WIDTH, viewport?.width ?? DEFAULT_VIEWPORT.width)
    )
  ),
});

const hostAndSecureOf = (url: string): { host: string; isSecure: boolean } => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return { host: parsed.host, isSecure: parsed.protocol === "https:" };
    }
    return { host: "", isSecure: false };
  } catch {
    return { host: "", isSecure: false };
  }
};

/** Resolves the front page and all open pages in `browser`; undefined when no pages remain. */
export const resolveActivePages = async (
  browser: PageTurnBrowser
): Promise<{ active: PageLike; pages: PageLike[] } | undefined> => {
  const pages = await browser.browser.context.pages();
  if (pages.length === 0) {
    return undefined;
  }
  const active = (await browser.browser.context.activePage()) ?? pages[0];
  return active === undefined ? undefined : { active, pages };
};

/** Builds a cached view carrying a pending JS dialog without blocking on screenshot/eval. */
export const dialogSnapshotOf = (
  state: PageTurnState,
  pageId: string,
  viewport: BrowserViewport,
  dialog: OwnerBrowserDialog,
  canFillCard: boolean
): BrowserView => {
  const prev = state.lastView;
  const view: BrowserView = {
    canFillCard,
    canGoBack: prev?.canGoBack ?? false,
    dialog,
    generation: prev?.generation ?? `${pageId}:dialog`,
    height: prev?.height ?? viewport.height,
    host: prev?.host ?? "",
    isPopup: state.isPopup,
    isSecure: prev?.isSecure ?? false,
    picture: prev?.picture ?? "",
    url: prev?.url ?? "",
    width: prev?.width ?? viewport.width,
  };
  state.lastView = view;
  return view;
};

/** Keeps one persistent attached CDP session on the active page so viewport override and focus survive across polls. */
export const ensurePageSession = async (
  browser: PageTurnBrowser,
  state: PageTurnState,
  page: PageLike,
  viewport: BrowserViewport
): Promise<string> => {
  const shapeKey = `${viewport.width}x${viewport.height}`;
  const existing = state.activeSession;
  if (existing !== undefined && existing.pageId === page.pageId) {
    if (existing.shapeKey !== shapeKey) {
      await browser.send(
        "Emulation.setDeviceMetricsOverride",
        {
          deviceScaleFactor: DEVICE_SCALE,
          height: viewport.height,
          mobile: true,
          width: viewport.width,
        },
        existing.sessionId
      );
      existing.shapeKey = shapeKey;
    }
    return existing.sessionId;
  }
  if (existing !== undefined) {
    state.activeSession = undefined;
    await browser
      .send("Target.detachFromTarget", { sessionId: existing.sessionId })
      .catch((error: unknown): void => {
        log("run.error", {
          ...errorOf(error),
          step: "browser-page-view.detach",
        });
      });
  }
  await browser.send("Target.activateTarget", { targetId: page.pageId });
  const { sessionId } = Attached.parse(
    await browser.send("Target.attachToTarget", {
      flatten: true,
      targetId: page.pageId,
    })
  );
  try {
    await browser.send("Page.enable", {}, sessionId);
    await browser.send("Page.bringToFront", {}, sessionId);
    await browser.send(
      "Emulation.setDeviceMetricsOverride",
      {
        deviceScaleFactor: DEVICE_SCALE,
        height: viewport.height,
        mobile: true,
        width: viewport.width,
      },
      sessionId
    );
    state.activeSession = { pageId: page.pageId, sessionId, shapeKey };
    return sessionId;
  } catch (error) {
    await browser
      .send("Target.detachFromTarget", { sessionId })
      .catch((detachErr: unknown): void => {
        log("run.error", {
          ...errorOf(detachErr),
          step: "browser-page-view.detach",
        });
      });
    throw error;
  }
};

/** Non-pixel metadata sent in `STATE` stream frames and shared with `lookAtPageView`. */
export type BrowserTurnStreamState = Omit<BrowserView, "picture"> & {
  canFillCard: boolean;
  canGoBack: boolean;
  host: string;
  isPopup: boolean;
  isSecure: boolean;
  url: string;
};

/** Captures one crisp full-res JPEG of the active viewport (`Q=75`). */
export const captureCrispPageJpeg = async (
  send: Send,
  sessionId: string
): Promise<Buffer> => {
  const { data } = Shot.parse(
    await send(
      "Page.captureScreenshot",
      { captureBeyondViewport: false, format: "jpeg", quality: JPEG_QUALITY },
      sessionId
    )
  );
  return Buffer.from(data, "base64");
};

export const readSessionMetadata = async (
  browser: PageTurnBrowser,
  sessionId: string,
  pageId: string,
  viewport: BrowserViewport,
  isPopup: boolean,
  canFillCard: boolean
): Promise<BrowserTurnStreamState> => {
  const [historyRaw, inspectedRaw] = await Promise.all([
    browser.send("Page.getNavigationHistory", {}, sessionId),
    evaluateAcrossTargets(browser.send, sessionId, INSPECT_FOCUSED_SCRIPT),
  ]);
  const history = NavHistory.parse(historyRaw);
  const url = history.entries[history.currentIndex]?.url ?? "";
  const { host, isSecure } = hostAndSecureOf(url);
  const inspected = InspectPayload.safeParse(inspectedRaw);
  const focusedField: BrowserTurnFocusedField | undefined = inspected.success
    ? inspected.data.focusedField
    : undefined;
  const select: BrowserTurnSelect | undefined = inspected.success
    ? inspected.data.select
    : undefined;
  return {
    canFillCard,
    canGoBack: history.currentIndex > 0,
    ...(focusedField === undefined ? {} : { focusedField }),
    generation: `${pageId}:${viewport.width}x${viewport.height}`,
    height: viewport.height,
    host,
    isPopup,
    isSecure,
    ...(select === undefined ? {} : { select }),
    url,
    width: viewport.width,
  };
};

/**
 * Looks at or acts on the owner's full handed-over page (`scope: "page"`): tracks active tab & popups dynamically,
 * surfaces open headless JS dialogs immediately without hanging Chrome, and returns verified top-level URL/host,
 * focused `<select>` or text field metadata, and in-memory JPEG bytes. Returns `undefined` when no pages remain.
 */
export const lookAtPageView = async (
  browser: PageTurnBrowser,
  state: PageTurnState,
  action: BrowserTurnAction | undefined,
  requestedViewport: BrowserViewport | undefined,
  canFillCard: boolean
): Promise<BrowserTurnLook | undefined> => {
  const viewport = clampViewport(requestedViewport);
  const resolved = await resolveActivePages(browser);
  if (resolved === undefined) {
    state.isPopup = false;
    return undefined;
  }

  // If a JS dialog is open and the owner hasn't answered it yet, do not call Page.captureScreenshot or
  // Runtime.evaluate (Chrome blocks them until the dialog closes); return the last picture + pending dialog at once.
  const openDialog = browser.pendingDialog();
  if (openDialog !== undefined && action?.kind !== "dialog") {
    state.isPopup =
      resolved.pages.length > 1 &&
      resolved.active.pageId !== resolved.pages[0]?.pageId;
    return {
      ...(action === undefined ? {} : { applied: "stale" }),
      view: dialogSnapshotOf(
        state,
        resolved.active.pageId,
        viewport,
        openDialog,
        canFillCard
      ),
    };
  }

  let current = resolved;
  let applied: BrowserTurnApplied | undefined;
  if (action !== undefined) {
    const session = await ensurePageSession(
      browser,
      state,
      current.active,
      viewport
    );
    const acted = await applyPageAction(
      browser,
      session,
      current.active,
      current.pages,
      viewport,
      action
    );
    applied = acted.applied;
    if (acted.needsReattach) {
      const after = await resolveActivePages(browser);
      if (after === undefined) {
        state.isPopup = false;
        state.activeSession = undefined;
        return undefined;
      }
      current = after;
    }
  }

  // If the action itself opened a JS dialog, return immediately without blocking on screenshot/eval.
  const dialogAfter = browser.pendingDialog();
  state.isPopup =
    current.pages.length > 1 &&
    current.active.pageId !== current.pages[0]?.pageId;
  if (dialogAfter !== undefined) {
    return {
      ...(applied === undefined ? {} : { applied }),
      view: dialogSnapshotOf(
        state,
        current.active.pageId,
        viewport,
        dialogAfter,
        canFillCard
      ),
    };
  }

  const session = await ensurePageSession(
    browser,
    state,
    current.active,
    viewport
  );
  const [meta, jpeg] = await Promise.all([
    readSessionMetadata(
      browser,
      session,
      current.active.pageId,
      viewport,
      state.isPopup,
      canFillCard
    ),
    captureCrispPageJpeg(browser.send, session),
  ]);
  const view: BrowserView = {
    ...meta,
    picture: jpeg.toString("base64"),
  };
  state.lastView = view;
  return { ...(applied === undefined ? {} : { applied }), view };
};
