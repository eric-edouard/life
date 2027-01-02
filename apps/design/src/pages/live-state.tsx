// A design state drawn live from its page: the prototype itself, brought to the state's scene by its side-panel buttons
// and cropped to the part it draws ("Open in App v4" on a kind's page). The states are docs/design/shown-kinds.json's.

import { useEffect, useRef, useState } from "react";

import type { ShownKindState } from "../../../../scripts/gen/shown-kinds";
import { urlOf } from "../catalog";
import { LocalDesignFrame } from "./parts";

const PROTOTYPE = "2026-11-23-chat-first/2026-11-25-app-v4.html";
/** The prototype's own layout width: the phone sits in it as on its page. */
const PAGE_WIDTH = 1180;
const PAGE_HEIGHT = 960;
/** How long the prototype takes to draw a click's lines (its own scenes ink in over about this). */
const STEP_MS = 1500;
/** The share of the screen's height a drawing may take. */
const FIT = 0.7;

const wait = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });
interface Box {
  height: number;
  width: number;
  x: number;
  y: number;
}

/** Where the part shows inside the phone (or the page), in the page's own pixels: its visible part only. */
function cropOf(page: Document, part?: string): Box | null {
  const root = page.querySelector("#ph") ?? page.body;
  const el =
    part !== undefined && part !== ""
      ? [...root.querySelectorAll(part)].at(-1)
      : root;
  if (!el) {
    return null;
  }
  // A part in the thread shows as far as the thread does, never under the status bar or the field.
  const thread = page.querySelector("#thread");
  const a = el.getBoundingClientRect();
  const b = (
    thread !== null && thread.contains(el) ? thread : root
  ).getBoundingClientRect();
  const x = Math.max(a.left, b.left);
  const y = Math.max(a.top, b.top);
  const width = Math.min(a.right, b.right) - x;
  const height = Math.min(a.bottom, b.bottom) - y;
  return width > 0 && height > 0 ? { height, width, x, y } : null;
}

/** Scrolls the phone's thread to the part's top. Never `scrollIntoView`: it scrolls this page's own boxes too. */
function showInThread(page: Document, part?: string) {
  const thread = page.querySelector("#thread");
  const el =
    part !== undefined && part !== ""
      ? [...page.querySelectorAll(part)].at(-1)
      : undefined;
  if (thread && el && thread.contains(el)) {
    thread.scrollTop +=
      el.getBoundingClientRect().top - thread.getBoundingClientRect().top;
  }
}

/** One variation, live: mounted while near the screen, brought to its scene, then kept cropped to its part as it moves. */
export function Live({ v }: { v: ShownKindState }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [near, setNear] = useState(false);
  const [crop, setCrop] = useState<Box | null>(null);
  // Brought to its scene in the frame mounted now; the last crop keeps the card's height while it is away.
  const [isDrawn, setIsDrawn] = useState(false);
  const src = urlOf(v.page ?? PROTOTYPE);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) {
      return undefined;
    }
    const seen = new IntersectionObserver(
      ([e]) => {
        const isIntersecting = e?.isIntersecting ?? false;
        setNear(isIntersecting);
        if (!isIntersecting) {
          setIsDrawn(false);
        }
      },
      { rootMargin: "600px" }
    );
    const sized = new ResizeObserver(([e]) =>
      setWidth(e?.contentRect.width ?? 0)
    );
    seen.observe(el);
    sized.observe(el);
    return () => {
      seen.disconnect();
      sized.disconnect();
    };
  }, []);
  useEffect(() => {
    const el = frame.current;
    if (!(near && el)) {
      return undefined;
    }
    let tick = 0;
    let stopped = false;
    const isStopped = () => stopped;
    // Not the `load` event: the page's web fonts hold it, slow or offline. Its own markup is enough to act on.
    const ready = () => {
      const page = el.contentDocument;
      return page !== null &&
        page.readyState !== "loading" &&
        page.location.href.endsWith(src)
        ? page
        : null;
    };
    const run = async () => {
      let page = ready();
      while (!(page || isStopped())) {
        await wait(200);
        page = ready();
      }
      if (!page) {
        return;
      }
      await wait(600);
      for (const click of v.scene ?? []) {
        page.querySelector<HTMLElement>(click)?.click();
        await wait(STEP_MS);
      }
      showInThread(page, v.part);
      const measure = () => {
        const now = cropOf(page, v.part);
        if (now) {
          setCrop(now);
        }
        setIsDrawn(Boolean(now));
      };
      measure();
      if (!isStopped()) {
        tick = window.setInterval(measure, 1000);
      }
    };
    void run();
    return () => {
      stopped = true;
      clearInterval(tick);
    };
  }, [near, v, src]);
  // At most its own size, the card's width, and most of the screen's height: a whole phone shows whole.
  const scale = crop
    ? Math.min(1, width / crop.width, (innerHeight * FIT) / crop.height)
    : 0;
  return (
    <div
      className="rounded-block bg-card relative overflow-clip"
      ref={box}
      style={{ height: crop ? crop.height * scale : 240 }}
    >
      {near ? (
        // The drawing's own window, centred: the page around the part never shows beside it. Clipped, never hidden: a
        // scene that focuses a field would scroll a hidden box.
        <div
          className="absolute inset-y-0 overflow-clip"
          style={{
            left: crop ? (width - crop.width * scale) / 2 : 0,
            width: crop ? crop.width * scale : "100%",
          }}
        >
          <LocalDesignFrame
            className="absolute top-0 left-0 origin-top-left transition-opacity duration-300"
            frameRef={frame}
            src={src}
            style={{
              height: PAGE_HEIGHT,
              opacity: isDrawn ? 1 : 0,
              transform: crop
                ? `scale(${scale}) translate(${-crop.x}px, ${-crop.y}px)`
                : undefined,
              width: PAGE_WIDTH,
            }}
            tabIndex={-1}
            title={v.name}
          />
        </div>
      ) : null}
    </div>
  );
}
