import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { OwnerBrowserDialog } from "./browser-broker";
import type { Send } from "./browser-pipe";
import type {
  BrowserTurnAction,
  BrowserTurnApplied,
  BrowserTurnFocusedField,
  BrowserTurnKey,
  BrowserTurnLook,
  BrowserTurnSelect,
  BrowserView,
  BrowserViewport,
} from "./browser-view";
import { dispatchDrag } from "./browser-view";

// Full-page `scope: "page"` viewport and input engine for one-way handed-over browser turns (checkout, 3-D Secure bank
// checks, and any page handed to the owner while the computer is locked). Tracks the active tab and popups dynamically,
// surfaces headless JS dialogs without freezing Chrome, inspects cross-origin/OOPIF/shadow focused `<select>` and text
// inputs in isolated worlds, and keeps JPEG screenshots in memory alone.

const DEFAULT_VIEWPORT: BrowserViewport = { height: 760, width: 400 };
const MIN_WIDTH = 320;
const MAX_WIDTH = 600;
const MIN_HEIGHT = 480;
const MAX_HEIGHT = 1200;
const DEVICE_SCALE = 2;
const JPEG_QUALITY = 75;
const ACTION_SETTLE_MS = 120;
const NAV_SETTLE_MS = 180;
const INSPECT_MS = 800;

const Attached = z.object({ sessionId: z.string() });
const Shot = z.object({ data: z.string() });
const NavHistory = z.object({
  currentIndex: z.number(),
  entries: z.array(z.object({ id: z.number(), url: z.string() })),
});
const Targets = z.object({
  targetInfos: z.array(z.object({ targetId: z.string(), type: z.string() })),
});
interface FrameNode {
  childFrames?: FrameNode[];
  frame: { id: string };
}
const FrameNodeSchema: z.ZodType<FrameNode> = z.lazy(() =>
  z.object({
    childFrames: z.array(FrameNodeSchema).optional(),
    frame: z.object({ id: z.string() }),
  })
);
const FrameTree = z.object({ frameTree: FrameNodeSchema });
const MadeWorld = z.object({ executionContextId: z.number() });
const EvalResult = z.object({
  result: z.object({ value: z.unknown().optional() }),
});

const RectSchema = z.object({
  height: z.number().finite(),
  width: z.number().finite(),
  x: z.number().finite(),
  y: z.number().finite(),
});
const FocusedFieldSchema = z.object({
  inputType: z.enum([
    "email",
    "number",
    "oneTimeCode",
    "password",
    "tel",
    "text",
  ]),
  rect: RectSchema,
});
const SelectSchema = z.object({
  label: z.string(),
  options: z.array(
    z.object({
      index: z.number().int().min(0),
      isDisabled: z.boolean(),
      isSelected: z.boolean(),
      label: z.string(),
    })
  ),
  rect: RectSchema,
});
const InspectPayload = z.object({
  focusedField: FocusedFieldSchema.optional(),
  select: SelectSchema.optional(),
});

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

/** Minimal page handle `lookAtPageView` needs (satisfied by Stagehand `Page`). */
interface PageLike {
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

const flattenFrames = (node: FrameNode): string[] => [
  node.frame.id,
  ...(node.childFrames ?? []).flatMap(flattenFrames),
];

/** Runs `task` with a bounded timeout so an unresponsive third-party iframe never stalls a poll. */
const withInspectTimeout = async <T>(
  task: Promise<T>
): Promise<T | undefined> => {
  const ac = new AbortController();
  try {
    return await Promise.race([
      task.catch((error: unknown): undefined => {
        log("run.error", {
          ...errorOf(error),
          step: "browser-page-view.inspect",
        });
        return undefined;
      }),
      delay(INSPECT_MS, undefined, { signal: ac.signal }).then(
        (): undefined => undefined
      ),
    ]);
  } finally {
    ac.abort();
  }
};

/** Evaluates `expression` in isolated worlds of the active tab's frames and OOPIF iframes, returning first truthy value. */
const evaluateAcrossTargets = async (
  send: Send,
  topSession: string,
  expression: string
): Promise<unknown> => {
  const trySession = async (sessionId: string): Promise<unknown> => {
    const tree = FrameTree.safeParse(
      await withInspectTimeout(send("Page.getFrameTree", {}, sessionId))
    );
    const frameIds = tree.success ? flattenFrames(tree.data.frameTree) : [];
    for (const frameId of frameIds) {
      const world = MadeWorld.safeParse(
        await withInspectTimeout(
          send(
            "Page.createIsolatedWorld",
            { frameId, worldName: "life-browser-turn" },
            sessionId
          )
        )
      );
      if (!world.success) {
        continue;
      }
      const res = EvalResult.safeParse(
        await withInspectTimeout(
          send(
            "Runtime.evaluate",
            {
              contextId: world.data.executionContextId,
              expression,
              returnByValue: true,
            },
            sessionId
          )
        )
      );
      if (
        res.success &&
        res.data.result.value !== null &&
        res.data.result.value !== undefined
      ) {
        return res.data.result.value;
      }
    }
    return undefined;
  };

  const fromTop = await trySession(topSession);
  if (fromTop !== undefined) {
    return fromTop;
  }

  // Also check OOPIF iframe targets (e.g. Stripe / 3DS iframes).
  const targets = Targets.safeParse(
    await withInspectTimeout(send("Target.getTargets", { filter: [{}] }))
  );
  if (!targets.success) {
    return undefined;
  }
  for (const target of targets.data.targetInfos) {
    if (target.type !== "iframe") {
      continue;
    }
    const attached = Attached.safeParse(
      await withInspectTimeout(
        send("Target.attachToTarget", {
          flatten: true,
          targetId: target.targetId,
        })
      )
    );
    if (!attached.success) {
      continue;
    }
    try {
      const hit = await trySession(attached.data.sessionId);
      if (hit !== undefined) {
        return hit;
      }
    } finally {
      await send("Target.detachFromTarget", {
        sessionId: attached.data.sessionId,
      }).catch((error: unknown): void => {
        log("run.error", {
          ...errorOf(error),
          step: "browser-page-view.detach-oopif",
        });
      });
    }
  }
  return undefined;
};

/** Inspects the currently focused `<select>` or text input in a frame (piercing shadow DOM). */
const INSPECT_FOCUSED_SCRIPT = `(() => {
  if (!document.hasFocus()) return null;
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const rect = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  if (el instanceof HTMLSelectElement && !el.disabled) {
    const labelText = el.labels?.[0]?.textContent?.trim()
      || el.getAttribute("aria-label")?.trim()
      || el.getAttribute("name")?.trim()
      || "Choose an option";
    const options = Array.from(el.options).map((o, index) => ({
      index,
      isDisabled: o.disabled,
      isSelected: o.selected,
      label: (o.textContent ?? "").trim(),
    }));
    return { select: { label: labelText.slice(0, 120), options, rect } };
  }
  if (el instanceof HTMLTextAreaElement && !el.disabled && !el.readOnly) {
    return { focusedField: { inputType: "text", rect } };
  }
  if (el instanceof HTMLInputElement && !el.disabled && !el.readOnly) {
    const nonText = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);
    if (nonText.has(el.type)) return null;
    const ac = (el.getAttribute("autocomplete") ?? "").toLowerCase();
    const im = (el.getAttribute("inputmode") ?? "").toLowerCase();
    let inputType = "text";
    if (ac.includes("one-time-code")) inputType = "oneTimeCode";
    else if (el.type === "password") inputType = "password";
    else if (el.type === "email") inputType = "email";
    else if (el.type === "tel") inputType = "tel";
    else if (el.type === "number" || im === "numeric" || im === "decimal") inputType = "number";
    return { focusedField: { inputType, rect } };
  }
  return null;
})()`;

/** Mutates the focused `<select>` element to `index` if enabled, dispatching `input` and `change`. */
const selectOptionScript = (index: number): string => `(() => {
  if (!document.hasFocus()) return null;
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!(el instanceof HTMLSelectElement) || el.disabled) return null;
  const opt = el.options[${index}];
  if (!opt || opt.disabled) return "disabled";
  el.selectedIndex = ${index};
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return "selected";
})()`;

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

const applyPageAction = async (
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
