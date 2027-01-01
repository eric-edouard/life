import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { clock } from "../../core/clock";
import type { Send } from "./browser-pipe";

// A site's CAPTCHA in a browser of Life's, for the owner to solve from his phone or Mac app: whether one waits, a picture
// of its box and a press inside it. Life never solves, scores or skips one, and never hides that its browser is automated.
// A picture stays in memory: never a log, a file, a model or a record (`plan/2026-12-30-life-browser.md`, "CAPTCHA from
// the phone").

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
/** Chrome drops a press on a frame in a frame for a moment after Life looked at the page. */
const PRESS_READY_MS = 150;
/** What the page needs to show a press. */
const PRESS_SETTLE_MS = 350;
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
  /** Changes with the page's document or the box: a press on an older picture is refused. */
  key: string;
  /** Its puzzle is open, not only its checkbox. */
  isPuzzle: boolean;
}

/** One picture of what he presses, `width` by `height` in the page's own points (its pixels are twice that). */
export interface CaptchaPicture {
  generation: string;
  height: number;
  /** JPEG, base64. */
  picture: string;
  width: number;
}

/** His press on the picture `generation`, in the picture's own points. */
export interface CaptchaPress {
  generation: string;
  x: number;
  y: number;
}

/** A page of a browser of Life's. */
export interface CaptchaPage {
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
}: CaptchaPage): Promise<{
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
  { send, session }: CaptchaPage,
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
  page: CaptchaPage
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
}: CaptchaPage): Promise<void> => {
  await send("Emulation.setDeviceMetricsOverride", VIEWPORT, session);
};

/** Gives the page its own shape back. */
export const unshapeForCaptcha = async ({
  send,
  session,
}: CaptchaPage): Promise<void> => {
  await send("Emulation.clearDeviceMetricsOverride", {}, session);
};

/** The picture of `captcha`'s box alone, nothing else of the page. */
const pictureOfCaptcha = async (
  { send, session }: CaptchaPage,
  { box, key }: Captcha
): Promise<CaptchaPicture> => {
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

/** Whether `x`, `y` is a point of the picture. */
const isInPicture = (
  { box }: Captcha,
  { x, y }: { x: number; y: number }
): boolean => x >= 0 && y >= 0 && x < box.width && y < box.height;

/** His press at `x`, `y` of the picture, sent only where Chrome would give it to the CAPTCHA, not to what clips or covers it. */
const pressCaptcha = async (
  { send, session }: CaptchaPage,
  { box, id }: Captcha,
  { x, y }: { x: number; y: number }
): Promise<void> => {
  await delay(PRESS_READY_MS);
  const { cssVisualViewport: view } = Layout.parse(
    await send("Page.getLayoutMetrics", {}, session)
  );
  // Chrome looks at whole points of the document only: the press goes to the very one it looked at.
  const spot = {
    x: Math.floor(box.x + x + view.pageX),
    y: Math.floor(box.y + y + view.pageY),
  };
  try {
    const [owner, hit, tree] = await Promise.all([
      send("DOM.getFrameOwner", { frameId: id }, session),
      send("DOM.getNodeForLocation", spot, session),
      send("Page.getFrameTree", {}, session),
    ]);
    // Run apart, the CAPTCHA is its frame's element. On a page of its company's own address, Chrome looks inside it.
    const captcha = nodesOf(FrameTree.parse(tree).frameTree).find(
      ({ frame }) => frame.id === id
    );
    const inside = captcha === undefined ? [] : nodesOf(captcha);
    const { backendNodeId, frameId } = Hit.parse(hit);
    if (
      backendNodeId !== PageNode.parse(owner).backendNodeId &&
      !inside.some(({ frame }) => frame.id === frameId)
    ) {
      return;
    }
  } catch {
    // The frame is gone, or nothing is there.
    return;
  }
  const at = { x: spot.x - view.pageX, y: spot.y - view.pageY };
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
};

/** The CAPTCHA the page still shows; none only when two looks in a row say so: a widget drawn again, or a page on its way to the next, shows none for a moment. */
const findSteadyCaptcha = async (
  page: CaptchaPage,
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

/** The CAPTCHA's picture now, after his `press` if it is on the picture as it still is; undefined once the page shows none. */
export const lookAtCaptcha = async (
  page: CaptchaPage,
  press: CaptchaPress | undefined,
  isClosed: () => boolean
): Promise<CaptchaPicture | undefined> => {
  let captcha = await findSteadyCaptcha(page, isClosed);
  if (
    press !== undefined &&
    captcha?.key === press.generation &&
    isInPicture(captcha, press)
  ) {
    await pressCaptcha(page, captcha, press);
    captcha = await findSteadyCaptcha(page, isClosed);
  }
  return captcha === undefined
    ? undefined
    : await pictureOfCaptcha(page, captcha);
};

const Attached = z.object({ sessionId: z.string() });
const Focus = z.object({
  result: z.object({ value: z.tuple([z.boolean(), z.string()]) }),
});
/** Whether the page has the keyboard, and the address of the frame in it that does. */
const FOCUS = "[document.hasFocus(), document.activeElement?.src ?? '']";

/** Whether a key pressed now would go into a CAPTCHA: one Chrome runs apart, or one in page `targetId` itself. */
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
