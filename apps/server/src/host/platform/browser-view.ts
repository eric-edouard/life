import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { Send } from "./browser-pipe";

// One CDP viewport and input engine for every moment the owner acts directly in a browser of Life's from his phone or
// Mac app. `scope: "captcha"` clips strictly to a listed CAPTCHA provider frame (`DOM.getFrameOwner`) and allows only
// hit-tested presses and drags inside that frame (`DOM.getNodeForLocation`); Life never solves, scores or skips one,
// and never hides that its browser is automated. Pictures stay in memory: never a log, a file, a model or a record.

/** The CAPTCHA companies Life knows: the exact hosts and path their widget loads from, and the page's field its answer lands in. */
const PROVIDERS = [
  {
    field: "g-recaptcha-response",
    hasHost: (host: string): boolean =>
      host === "www.google.com" || host === "www.recaptcha.net",
    path: "/recaptcha/",
  },
  {
    field: "h-captcha-response",
    hasHost: (host: string): boolean =>
      host === "hcaptcha.com" || host.endsWith(".hcaptcha.com"),
    path: "/",
  },
  {
    field: "cf-turnstile-response",
    hasHost: (host: string): boolean => host === "challenges.cloudflare.com",
    path: "/",
  },
] as const;
type Provider = (typeof PROVIDERS)[number];

/** The company whose CAPTCHA `url` belongs to, over https on its standard port alone. */
const providerOf = (url: string): Provider | undefined => {
  if (!URL.canParse(url)) {
    return undefined;
  }
  const { host, pathname, protocol } = new URL(url);
  return protocol === "https:"
    ? PROVIDERS.find((p) => p.hasHost(host) && pathname.startsWith(p.path))
    : undefined;
};

export const isCaptchaUrl = (url: string): boolean =>
  providerOf(url) !== undefined;

/** An open puzzle, not the checkbox before it: Cloudflare has the checkbox alone. */
const PUZZLE = /\/recaptcha\/(api2|enterprise)\/bframe|[#&]frame=challenge/u;
/** A badge of a CAPTCHA that asks nothing by itself. */
const BADGE = /[?&#]size=invisible|[#&]frame=checkbox-invisible/u;
/** Smaller than this, a frame shows no one a CAPTCHA. */
const MIN_SIDE = 40;

/**
 * The viewport while he solves one: a phone's width, tall enough for a whole puzzle. Its sharpness comes from the
 * picture (`PICTURE_SCALE`): at a density of 2, Chrome cuts and misplaces a frame it runs apart.
 */
const VIEWPORT = {
  deviceScaleFactor: 1,
  height: 760,
  mobile: false,
  width: 400,
};
const JPEG_QUALITY = 60;
const PICTURE_SCALE = 2;
/** Chrome drops a press on a frame in a frame for a moment after Life first looks at a new CAPTCHA box. */
const PRESS_READY_MS = 150;
/** What the page needs to show a press or drag. */
const PRESS_SETTLE_MS = 120;
/** Last CAPTCHA generation that already paid `PRESS_READY_MS` on a browser pipe, so subsequent tile taps skip it. */
const readyCaptchaGenerations = new WeakMap<Send, string>();
/** Smooth mouse steps across a drag (slider CAPTCHAs). */
const DRAG_STEPS = 10;
const DRAG_STEP_MS = 15;
/** The longest a page on its way to the next is looked at again. */
const STEADY_MS = 8000;
const POLL_MS = 400;

interface Box {
  height: number;
  width: number;
  x: number;
  y: number;
}

/** A CAPTCHA the page shows, still unsolved. */
export interface Captcha {
  box: Box;
  /** Its frame's. */
  id: string;
  /** Changes with the page's document or the box: an action on an older picture is refused. */
  key: string;
  /** Its puzzle is open, not only its checkbox. */
  isPuzzle: boolean;
}

/** Strict allowlist of non-text keys permitted in `scope: "page"` browser turns. */
export const BROWSER_TURN_KEYS = [
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "Backspace",
  "Delete",
  "End",
  "Enter",
  "Escape",
  "Home",
  "Space",
  "Tab",
] as const;
export type BrowserTurnKey = (typeof BROWSER_TURN_KEYS)[number];

/** Requested mobile viewport size in logical CSS points (`scope: "page"` only). */
export interface BrowserViewport {
  height: number;
  width: number;
}

/** A JS dialog currently blocking the handed-over page (`scope: "page"`). */
export interface BrowserTurnDialog {
  defaultPrompt?: string | undefined;
  message: string;
  type: "alert" | "beforeunload" | "confirm" | "prompt";
}

/** One option inside a focused `<select>` element (`scope: "page"`). */
export interface BrowserTurnSelectOption {
  index: number;
  isDisabled: boolean;
  isSelected: boolean;
  label: string;
}

/** Bounding box in viewport CSS points. */
export interface BrowserTurnRect {
  height: number;
  width: number;
  x: number;
  y: number;
}

/** Focused `<select>` details so native apps draw a picker sheet/popover (`scope: "page"`). */
export interface BrowserTurnSelect {
  label: string;
  options: BrowserTurnSelectOption[];
  rect: BrowserTurnRect;
}

/** Focused text input details so native apps raise the matching keyboard without a Type button (`scope: "page"`). */
export interface BrowserTurnFocusedField {
  inputType: "email" | "number" | "oneTimeCode" | "password" | "tel" | "text";
  rect: BrowserTurnRect;
}

/** Whether an owner action reached the page (`sent`), arrived after the picture changed (`stale`), or missed (`missed`). */
export type BrowserTurnApplied = "missed" | "sent" | "stale";

/** Result of one CAPTCHA or full-page look/action (`lookAtCaptchaView` / `lookAtPageView`). */
export interface BrowserTurnLook {
  applied?: BrowserTurnApplied;
  view?: BrowserView;
}

/** One picture of what he acts on, `width` by `height` in the page's own points (its pixels are twice that). */
export interface BrowserView {
  canFillCard?: boolean | undefined;
  canGoBack?: boolean | undefined;
  dialog?: BrowserTurnDialog | undefined;
  focusedField?: BrowserTurnFocusedField | undefined;
  generation: string;
  height: number;
  host?: string | undefined;
  isPopup?: boolean | undefined;
  isSecure?: boolean | undefined;
  /** JPEG, base64. */
  picture: string;
  select?: BrowserTurnSelect | undefined;
  url?: string | undefined;
  width: number;
}

/** Actions allowed on `scope: "captcha"` (strictly hit-tested press and drag inside the CAPTCHA frame). */
export type CaptchaTurnAction =
  | {
      generation: string;
      kind: "press";
      x: number;
      y: number;
    }
  | {
      fromX: number;
      fromY: number;
      generation: string;
      kind: "drag";
      toX: number;
      toY: number;
    };

/** One action the owner sends on `POST /browser-turn`; `scope: "captcha"` admits `CaptchaTurnAction` alone. */
export type BrowserTurnAction =
  | CaptchaTurnAction
  | {
      dx: number;
      dy: number;
      generation: string;
      kind: "scroll";
      x: number;
      y: number;
    }
  | { generation: string; kind: "text"; text: string }
  | { generation: string; key: BrowserTurnKey; kind: "key" }
  | { generation: string; index: number; kind: "select" }
  | {
      accept: boolean;
      generation: string;
      kind: "dialog";
      promptText?: string | undefined;
    }
  | { generation: string; kind: "back" }
  | { generation: string; kind: "closeTab" };

export const isCaptchaAction = (
  action: BrowserTurnAction
): action is CaptchaTurnAction =>
  action.kind === "press" || action.kind === "drag";

/** A page of a browser of Life's. */
export interface BrowserViewPage {
  send: Send;
  session: string;
}

interface FrameNode {
  childFrames?: FrameNode[] | undefined;
  frame: {
    id: string;
    loaderId: string;
    url: string;
    urlFragment?: string | undefined;
  };
}
const FrameNode: z.ZodType<FrameNode> = z.object({
  childFrames: z.array(z.lazy(() => FrameNode)).optional(),
  frame: z.object({
    id: z.string(),
    loaderId: z.string(),
    url: z.string(),
    urlFragment: z.string().optional(),
  }),
});
const FrameTree = z.object({ frameTree: FrameNode });
const Targets = z.object({
  targetInfos: z.array(
    z.object({ targetId: z.string(), type: z.string(), url: z.string() })
  ),
});
/** An element: a frame's own, or the one at a point. */
const PageNode = z.object({ backendNodeId: z.number() });
const Hit = PageNode.extend({ frameId: z.string() });
const Resolved = z.object({ object: z.object({ objectId: z.string() }) });
const Called = z.object({
  result: z.object({
    value: z
      .object({
        height: z.number(),
        width: z.number(),
        x: z.number(),
        y: z.number(),
      })
      .nullable(),
  }),
});
const Shot = z.object({ data: z.string() });
const Layout = z.object({
  cssVisualViewport: z.object({ pageX: z.number(), pageY: z.number() }),
});

/**
 * The frame element's box in the viewport once scrolled to, or null when no one can see it or `field`, its answer's, is
 * filled in its own document: another frame's answer says nothing about this one. In a frame of the site's own address
 * it is cut to what that frame shows. In another address's frame, or one that is scaled or turned, its place on the
 * page can't be read.
 */
const BOX_OF_FRAME = `function (field) {
  const isFilled = Array.from(Document.prototype.getElementsByName.call(this.ownerDocument, field)).some((e) => Boolean(e.value));
  if (isFilled) return null;
  const chain = [this];
  for (let w = window; w !== window.top; w = w.parent) {
    if (!w.frameElement) return null;
    chain.push(w.frameElement);
  }
  if (!chain.every((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) return null;
  const isPlain = (e) => {
    const { height, width } = e.getBoundingClientRect();
    if (e.currentCSSZoom !== 1 || Math.abs(width - e.offsetWidth) > 1 || Math.abs(height - e.offsetHeight) > 1) return false;
    for (let a = e; a; a = a.assignedSlot ?? a.parentElement ?? a.getRootNode().host) {
      const style = a.ownerDocument.defaultView.getComputedStyle(a);
      const m = new DOMMatrix(style.transform);
      if (!m.is2D || m.a !== 1 || m.b !== 0 || m.c !== 0 || m.d !== 1) return false;
      if (style.rotate !== "none" || style.scale !== "none" || style.offsetPath !== "none") return false;
    }
    return true;
  };
  if (!chain.slice(1).every(isPlain)) return null;
  const at = () => {
    let left = 0, top = 0, right = Infinity, bottom = Infinity, isWhole = true;
    chain.forEach((e, i) => {
      // Its border and padding are the site's, not the framed page's.
      const r = e.getBoundingClientRect(), view = e.ownerDocument.defaultView, style = view.getComputedStyle(e);
      const edge = (side) => parseFloat(style["border" + side + "Width"]) + parseFloat(style["padding" + side]);
      const x = r.left + edge("Left"), y = r.top + edge("Top");
      if (i === 0) {
        left = x; top = y; right = r.right - edge("Right"); bottom = r.bottom - edge("Bottom");
      } else {
        left += x; right += x; top += y; bottom += y;
      }
      const cut = [Math.max(0, left), Math.max(0, top), Math.min(view.innerWidth, right), Math.min(view.innerHeight, bottom)];
      isWhole &&= cut[0] === left && cut[1] === top && cut[2] === right && cut[3] === bottom;
      [left, top, right, bottom] = cut;
    });
    return { box: { height: bottom - top, width: right - left, x: left, y: top }, isWhole };
  };
  if (!at().isWhole) this.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
  // Whole points alone: Chrome may give the site a press on a part of one.
  const { x, y, width, height } = at().box;
  const left = Math.ceil(x), top = Math.ceil(y);
  return { height: Math.floor(y + height) - top, width: Math.floor(x + width) - left, x: left, y: top };
}`;

const nodesOf = (node: FrameNode): FrameNode[] => [
  node,
  ...(node.childFrames ?? []).flatMap(nodesOf),
];

/** Every frame the page may hold: its own process's, and the ones Chrome runs apart (the browser's other pages' too). */
const framesOf = async ({
  send,
  session,
}: BrowserViewPage): Promise<{
  document: string;
  frames: { id: string; url: string }[];
}> => {
  const [tree, targets] = await Promise.all([
    send("Page.getFrameTree", {}, session),
    // Every kind: by default Chrome leaves the frames out.
    send("Target.getTargets", { filter: [{}] }),
  ]);
  const { frameTree } = FrameTree.parse(tree);
  const { targetInfos } = Targets.parse(targets);
  return {
    document: frameTree.frame.loaderId,
    frames: [
      ...nodesOf(frameTree)
        .slice(1)
        .map(({ frame }) => ({
          id: frame.id,
          url: `${frame.url}${frame.urlFragment ?? ""}`,
        })),
      ...targetInfos
        .filter((t) => t.type === "iframe")
        .map((t) => ({ id: t.targetId, url: t.url })),
    ],
  };
};

/** Frame `id`'s box as the page shows it, or undefined when it shows none: hidden, solved, gone or another page's. */
const boxOf = async (
  { send, session }: BrowserViewPage,
  id: string,
  field: string
): Promise<Box | undefined> => {
  try {
    const { backendNodeId } = PageNode.parse(
      await send("DOM.getFrameOwner", { frameId: id }, session)
    );
    const { object } = Resolved.parse(
      await send("DOM.resolveNode", { backendNodeId }, session)
    );
    const { result } = Called.parse(
      await send(
        "Runtime.callFunctionOn",
        {
          arguments: [{ value: field }],
          functionDeclaration: BOX_OF_FRAME,
          objectId: object.objectId,
          returnByValue: true,
        },
        session
      )
    );
    const box = result.value;
    return box !== null && box.width >= MIN_SIDE && box.height >= MIN_SIDE
      ? box
      : undefined;
  } catch {
    return undefined;
  }
};

/** The CAPTCHA the page waits on, its open puzzle first; undefined when it shows none or it is solved. */
export const findCaptcha = async (
  page: BrowserViewPage
): Promise<Captcha | undefined> => {
  const { document, frames } = await framesOf(page);
  const known = frames.flatMap(({ id, url }) => {
    const provider = providerOf(url);
    return provider === undefined || BADGE.test(url)
      ? []
      : [{ id, isPuzzle: PUZZLE.test(url), provider }];
  });
  if (known.length === 0) {
    return undefined;
  }
  // One at a time: finding a box may scroll the page.
  for (const { id, isPuzzle, provider } of known.toSorted(
    (a, b) => Number(b.isPuzzle) - Number(a.isPuzzle)
  )) {
    const box = await boxOf(page, id, provider.field);
    if (box !== undefined) {
      const at = [box.x, box.y, box.width, box.height].map(Math.round);
      return { box, id, isPuzzle, key: [document, id, ...at].join(":") };
    }
  }
  return undefined;
};

/** Gives the page a phone's shape while he solves its CAPTCHA, so a puzzle is never cut off. */
export const shapeForCaptcha = async ({
  send,
  session,
}: BrowserViewPage): Promise<void> => {
  await send("Emulation.setDeviceMetricsOverride", VIEWPORT, session);
};

/** Gives the page its own shape back. */
export const unshapeForCaptcha = async ({
  send,
  session,
}: BrowserViewPage): Promise<void> => {
  await send("Emulation.clearDeviceMetricsOverride", {}, session);
};

/** The picture of `captcha`'s box alone, nothing else of the page. */
const pictureOfCaptcha = async (
  { send, session }: BrowserViewPage,
  { box, key }: Captcha
): Promise<BrowserView> => {
  // A picture is cut from the document, the box is where the viewport shows it.
  const { cssVisualViewport: at } = Layout.parse(
    await send("Page.getLayoutMetrics", {}, session)
  );
  const { data } = Shot.parse(
    await send(
      "Page.captureScreenshot",
      {
        captureBeyondViewport: false,
        clip: {
          ...box,
          scale: PICTURE_SCALE,
          x: box.x + at.pageX,
          y: box.y + at.pageY,
        },
        format: "jpeg",
        quality: JPEG_QUALITY,
      },
      session
    )
  );
  return {
    generation: key,
    height: box.height,
    picture: data,
    width: box.width,
  };
};

/** Whether `(x, y)` is a finite point inside `captcha`'s picture. */
const isInPicture = (
  { box }: Captcha,
  { x, y }: { x: number; y: number }
): boolean =>
  Number.isFinite(x) &&
  Number.isFinite(y) &&
  x >= 0 &&
  y >= 0 &&
  x < box.width &&
  y < box.height;

/** Verifies every document spot in `spots` hits `captcha`'s own frame (not site chrome covering or clipping it). */
const allHitCaptcha = async (
  { send, session }: BrowserViewPage,
  { id }: Captcha,
  spots: readonly { x: number; y: number }[]
): Promise<boolean> => {
  try {
    const [owner, tree, ...hits] = await Promise.all([
      send("DOM.getFrameOwner", { frameId: id }, session),
      send("Page.getFrameTree", {}, session),
      ...spots.map((spot) => send("DOM.getNodeForLocation", spot, session)),
    ]);
    const ownerNode = PageNode.parse(owner).backendNodeId;
    const captcha = nodesOf(FrameTree.parse(tree).frameTree).find(
      ({ frame }) => frame.id === id
    );
    const inside = captcha === undefined ? [] : nodesOf(captcha);
    return hits.every((hit) => {
      const { backendNodeId, frameId } = Hit.parse(hit);
      return (
        backendNodeId === ownerNode ||
        inside.some(({ frame }) => frame.id === frameId)
      );
    });
  } catch {
    return false;
  }
};

/** Dispatches a smooth mouse drag from `from` to `to`, guaranteeing `mouseReleased` in `finally`. */
export const dispatchDrag = async (
  send: Send,
  session: string,
  from: { x: number; y: number },
  to: { x: number; y: number }
): Promise<void> => {
  let last = from;
  await send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", ...from },
    session
  );
  await send(
    "Input.dispatchMouseEvent",
    { button: "left", clickCount: 1, type: "mousePressed", ...from },
    session
  );
  try {
    for (let step = 1; step <= DRAG_STEPS; step += 1) {
      const ratio = step / DRAG_STEPS;
      last = {
        x: from.x + (to.x - from.x) * ratio,
        y: from.y + (to.y - from.y) * ratio,
      };
      await send(
        "Input.dispatchMouseEvent",
        { button: "left", buttons: 1, type: "mouseMoved", ...last },
        session
      );
      await delay(DRAG_STEP_MS);
    }
  } finally {
    await send(
      "Input.dispatchMouseEvent",
      { button: "left", clickCount: 1, type: "mouseReleased", ...last },
      session
    ).catch((error: unknown): void => {
      log("run.error", {
        ...errorOf(error),
        step: "browser-view.drag-release",
      });
    });
  }
  await delay(PRESS_SETTLE_MS);
};

/** Sends a hit-tested press or drag inside `captcha`'s frame, returning false when hit-testing misses. */
const actOnCaptcha = async (
  page: BrowserViewPage,
  captcha: Captcha,
  action: CaptchaTurnAction
): Promise<boolean> => {
  const { box } = captcha;
  const { send, session } = page;
  if (readyCaptchaGenerations.get(send) !== captcha.key) {
    await delay(PRESS_READY_MS);
    readyCaptchaGenerations.set(send, captcha.key);
  }
  const { cssVisualViewport: view } = Layout.parse(
    await send("Page.getLayoutMetrics", {}, session)
  );
  const toSpot = (x: number, y: number) => ({
    x: Math.floor(box.x + x + view.pageX),
    y: Math.floor(box.y + y + view.pageY),
  });
  const toView = (spot: { x: number; y: number }) => ({
    x: spot.x - view.pageX,
    y: spot.y - view.pageY,
  });

  if (action.kind === "press") {
    const spot = toSpot(action.x, action.y);
    if (!(await allHitCaptcha(page, captcha, [spot]))) {
      return false;
    }
    const at = toView(spot);
    const button = { button: "left", clickCount: 1, ...at };
    await send(
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", ...at },
      session
    );
    await send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", ...button },
      session
    );
    await send(
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", ...button },
      session
    );
    await delay(PRESS_SETTLE_MS);
    return true;
  }

  // Drag: both start and end must hit the CAPTCHA frame before any mousePressed fires.
  const startSpot = toSpot(action.fromX, action.fromY);
  const endSpot = toSpot(action.toX, action.toY);
  if (!(await allHitCaptcha(page, captcha, [startSpot, endSpot]))) {
    return false;
  }
  await dispatchDrag(send, session, toView(startSpot), toView(endSpot));
  return true;
};

const isActionInPicture = (
  captcha: Captcha,
  action: CaptchaTurnAction
): boolean =>
  action.kind === "press"
    ? isInPicture(captcha, action)
    : isInPicture(captcha, { x: action.fromX, y: action.fromY }) &&
      isInPicture(captcha, { x: action.toX, y: action.toY });

/** The CAPTCHA the page still shows; none only when two looks in a row say so: a widget drawn again, or a page on its way to the next, shows none for a moment. */
const findSteadyCaptcha = async (
  page: BrowserViewPage,
  isClosed: () => boolean
): Promise<Captcha | undefined> => {
  const until = clock().getTime() + STEADY_MS;
  let hasSeenNone = false;
  for (;;) {
    try {
      const captcha = await findCaptcha(page);
      if (captcha !== undefined || hasSeenNone) {
        return captcha;
      }
      hasSeenNone = true;
    } catch (error: unknown) {
      if (isClosed() || clock().getTime() >= until) {
        throw error;
      }
      hasSeenNone = false;
    }
    await delay(POLL_MS);
  }
};

/** The CAPTCHA's picture now, after his `action` (with `applied` status) if one was sent; `view: undefined` once solved. */
export const lookAtCaptchaView = async (
  page: BrowserViewPage,
  action: BrowserTurnAction | undefined,
  isClosed: () => boolean
): Promise<BrowserTurnLook> => {
  let captcha = await findSteadyCaptcha(page, isClosed);
  let applied: BrowserTurnApplied | undefined;
  if (action !== undefined) {
    if (
      !isCaptchaAction(action) ||
      captcha === undefined ||
      captcha.key !== action.generation
    ) {
      applied = "stale";
    } else if (!isActionInPicture(captcha, action)) {
      applied = "missed";
    } else {
      const didSend = await actOnCaptcha(page, captcha, action);
      applied = didSend ? "sent" : "missed";
      if (didSend) {
        captcha = await findSteadyCaptcha(page, isClosed);
      }
    }
  }
  const view =
    captcha === undefined ? undefined : await pictureOfCaptcha(page, captcha);
  return {
    ...(applied === undefined ? {} : { applied }),
    ...(view === undefined ? {} : { view }),
  };
};

const Attached = z.object({ sessionId: z.string() });
const Focus = z.object({
  result: z.object({ value: z.tuple([z.boolean(), z.string()]) }),
});
/** Whether the page has the keyboard, and the address of the frame in it that does. */
const FOCUS = "[document.hasFocus(), document.activeElement?.src ?? '']";

/** Agent-deny guard: whether a key pressed now would go into a CAPTCHA frame. Never use as an owner-allow gate. */
export const isCaptchaFocused = async (
  send: Send,
  targetId: string
): Promise<boolean> => {
  const { targetInfos } = Targets.parse(
    await send("Target.getTargets", { filter: [{}] })
  );
  for (const target of targetInfos) {
    const isPage = target.targetId === targetId;
    if (isPage || (target.type === "iframe" && isCaptchaUrl(target.url))) {
      const { sessionId } = Attached.parse(
        await send("Target.attachToTarget", {
          flatten: true,
          targetId: target.targetId,
        })
      );
      const { result } = Focus.parse(
        await send(
          "Runtime.evaluate",
          { expression: FOCUS, returnByValue: true },
          sessionId
        )
      );
      await send("Target.detachFromTarget", { sessionId });
      const [hasFocus, frame] = result.value;
      if (isPage ? isCaptchaUrl(frame) : hasFocus) {
        return true;
      }
    }
  }
  return false;
};
